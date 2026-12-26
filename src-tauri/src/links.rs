use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Url, header};
use scraper::{Html, Selector};
use std::{io::Cursor, net::Ipv4Addr, time::Duration};

#[derive(Default, serde::Serialize)]
pub struct Preview {
    title: String,
    description: String,
    image: Option<String>,
    video: bool,
    duration: Option<u64>,
}

fn web_url(input: &str) -> Result<Url, ()> {
    let url = Url::parse(input).map_err(|_| ())?;
    let host = url.domain().ok_or(())?.trim_end_matches('.');
    if input.len() > 2048
        || !matches!(url.scheme(), "http" | "https")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !host.contains('.')
        || [".local", ".localhost", ".internal", ".home.arpa"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
    {
        return Err(());
    }
    Ok(url)
}

fn public(ip: Ipv4Addr) -> bool {
    !matches!(
        ip.octets(),
        [0 | 10 | 127, ..]
            | [100, 64..=127, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 0, 0 | 2, _]
            | [192, 88, 99, _]
            | [192, 168, ..]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _]
            | [224..=255, ..]
    )
}

// Pin every request, including redirects and preview images, to a validated public address.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Page,
    Image,
    Json,
}
async fn fetch(mut url: Url, kind: Kind) -> Result<(Url, bool, Vec<u8>), ()> {
    for _ in 0..4 {
        url = web_url(url.as_str())?;
        let host = url.domain().ok_or(())?;
        let addr = tokio::net::lookup_host((host, url.port_or_known_default().ok_or(())?))
            .await
            .map_err(|_| ())?
            .find(|a| matches!(a.ip(),std::net::IpAddr::V4(v) if public(v)))
            .ok_or(())?;
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve(host, addr)
            .user_agent("Chatty-LinkPreview")
            .build()
            .map_err(|_| ())?;
        let mut r = client.get(url.clone()).send().await.map_err(|_| ())?;
        if r.status().is_redirection() {
            if kind == Kind::Json {
                return Err(());
            }
            let next = url
                .join(
                    r.headers()
                        .get(header::LOCATION)
                        .ok_or(())?
                        .to_str()
                        .map_err(|_| ())?,
                )
                .map_err(|_| ())?;
            if url.scheme() == "https" && next.scheme() != "https" {
                return Err(());
            }
            url = next;
            continue;
        }
        if !r.status().is_success() {
            return Err(());
        }
        let mime = r
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let image = matches!(
            mime.as_str(),
            "image/jpeg" | "image/png" | "image/webp" | "image/gif"
        );
        if !match kind {
            Kind::Json => mime == "application/json",
            Kind::Image => image,
            Kind::Page => image || mime == "text/html",
        } {
            return Err(());
        }
        let limit = if image { 3 * 1024 * 1024 } else { 192 * 1024 };
        let mut bytes = Vec::new();
        while let Some(chunk) = r.chunk().await.map_err(|_| ())? {
            let n = chunk.len().min(limit - bytes.len());
            bytes.extend_from_slice(&chunk[..n]);
            if bytes.len() == limit {
                break;
            }
        }
        return Ok((url, image, bytes));
    }
    Err(())
}

fn metadata(base: &Url, bytes: &[u8]) -> (Preview, Option<Url>) {
    let doc = Html::parse_document(&String::from_utf8_lossy(bytes));
    let mut data = Preview::default();
    let mut picture = None;
    let clean = |v: &str, n| {
        v.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(n)
            .collect::<String>()
    };
    for el in doc.select(&Selector::parse("meta[content]").unwrap()) {
        let key = el
            .attr("property")
            .or_else(|| el.attr("name"))
            .unwrap_or("");
        let value = el.attr("content").unwrap_or("");
        match key {
            "og:title" | "twitter:title" if data.title.is_empty() => data.title = clean(value, 140),
            "description" | "og:description" | "twitter:description"
                if data.description.is_empty() =>
            {
                data.description = clean(value, 260)
            }
            "og:image" | "twitter:image" if picture.is_none() => {
                picture = base.join(value).ok().filter(|u| u.scheme() == "https")
            }
            _ => {}
        }
    }
    if data.title.is_empty()
        && let Some(t) = doc.select(&Selector::parse("title").unwrap()).next()
    {
        data.title = clean(&t.text().collect::<String>(), 140);
    }
    (data, picture)
}

async fn thumbnail(bytes: Vec<u8>) -> Option<String> {
    tokio::task::spawn_blocking(move || {
        let reader = image::ImageReader::new(Cursor::new(&bytes))
            .with_guessed_format()
            .ok()?;
        let (w, h) = reader.into_dimensions().ok()?;
        if w > 4096 || h > 4096 || w * h > 8_000_000 {
            return None;
        }
        let thumb = image::load_from_memory(&bytes)
            .ok()?
            .thumbnail(480, 240)
            .to_rgb8();
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82)
            .encode_image(&thumb)
            .ok()?;
        Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(out)))
    })
    .await
    .ok()
    .flatten()
}

fn youtube_id(url: &Url) -> Option<String> {
    let host = url.domain()?.strip_prefix("www.").unwrap_or(url.domain()?);
    let mut path = url.path_segments()?;
    let first = path.next()?;
    let id = match (host, first) {
        ("youtu.be", id) => id.to_owned(),
        ("youtube.com" | "m.youtube.com" | "music.youtube.com", "watch") => url
            .query_pairs()
            .find(|(key, _)| key == "v")?
            .1
            .into_owned(),
        ("youtube.com" | "m.youtube.com", "shorts" | "live" | "embed")
        | ("youtube-nocookie.com", "embed") => path.next()?.to_owned(),
        _ => return None,
    };
    (id.len() == 11
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')))
    .then_some(id)
}

async fn youtube_preview(id: &str) -> Result<(Preview, Option<Url>), ()> {
    // Only the video ID is needed. Never forward share tokens, timestamps or playlist parameters.
    let mut endpoint = web_url("https://www.youtube.com/oembed")?;
    endpoint
        .query_pairs_mut()
        .append_pair("url", &format!("https://www.youtube.com/watch?v={id}"))
        .append_pair("format", "json");
    let data = json_request(endpoint.into()).await.ok_or(())?;
    let title = data["title"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(())?;
    let card = Preview {
        title: title.chars().take(160).collect(),
        description: data["author_name"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(100)
            .collect(),
        video: true,
        ..Default::default()
    };
    let cover = web_url(&format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))?;
    Ok((card, Some(cover)))
}

fn post_id(url: &Url) -> Option<&str> {
    let host = url.domain()?.trim_start_matches("www.");
    if !matches!(
        host,
        "x.com" | "twitter.com" | "mobile.twitter.com" | "mobile.x.com"
    ) {
        return None;
    }
    let path: Vec<_> = url.path_segments()?.collect();
    let id = match path.as_slice() {
        ["i", "web", "status", id, ..] | [_, "status", id, ..] => *id,
        _ => return None,
    };
    (id.len() <= 20 && id.bytes().all(|c| c.is_ascii_digit()) && id.parse::<u64>().ok()? > 0)
        .then_some(id)
}
async fn json_request(url: String) -> Option<serde_json::Value> {
    let (_, _, bytes) = fetch(web_url(&url).ok()?, Kind::Json).await.ok()?;
    serde_json::from_slice(&bytes).ok()
}
fn embed(v: &serde_json::Value) -> Option<(Preview, bool)> {
    let doc = Html::parse_fragment(v["html"].as_str()?);
    let p = doc.select(&Selector::parse("blockquote p").ok()?).next()?;
    let has_media = p
        .select(&Selector::parse("a").ok()?)
        .any(|a| a.text().any(|text| text.starts_with("pic.twitter.com/")));
    let description = p
        .text()
        .filter(|part| !part.starts_with("pic.twitter.com/"))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(500)
        .collect();
    let author = v["author_name"]
        .as_str()?
        .chars()
        .take(80)
        .collect::<String>();
    let title = if let Some(user) = v["author_url"]
        .as_str()
        .and_then(|s| s.rsplit('/').next())
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 32
                && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
        }) {
        format!("{author} (@{user})")
    } else {
        author
    };
    Some((
        Preview {
            title,
            description,
            ..Default::default()
        },
        has_media,
    ))
}
fn post_media(card: &mut Preview, id: &str, data: &serde_json::Value) -> Option<Url> {
    let tweet = &data["tweet"];
    if tweet["id"].as_str() != Some(id) {
        return None;
    }
    let media = &tweet["media"]["all"][0];
    let pic = match media["type"].as_str()? {
        "video" | "gif" => {
            card.video = true;
            card.duration = media["duration"]
                .as_f64()
                .filter(|n| *n > 0.0 && *n < 86400.0)
                .map(|n| n.round() as u64);
            &media["thumbnail_url"]
        }
        "photo" => &media["url"],
        _ => return None,
    };
    let url = web_url(pic.as_str()?).ok()?;
    (url.scheme() == "https" && url.domain() == Some("pbs.twimg.com")).then_some(url)
}
async fn post_preview(id: &str, x_media: bool) -> Result<(Preview, Option<Url>), ()> {
    let data = json_request(format!(
        "https://publish.x.com/oembed?url=https://twitter.com/i/status/{id}&omit_script=true"
    ))
    .await
    .ok_or(())?;
    let (mut card, has_media) = embed(&data).ok_or(())?;
    let mut picture = None;
    if has_media
        && x_media
        && let Ok(Some(data)) = tokio::time::timeout(
            Duration::from_secs(4),
            json_request(format!("https://api.fxtwitter.com/status/{id}")),
        )
        .await
    {
        picture = post_media(&mut card, id, &data);
    }
    Ok((card, picture))
}
#[tauri::command]
pub async fn link_preview(url: String, x_media: Option<bool>) -> Result<Preview, ()> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
    let _permit = SLOTS.try_acquire().map_err(|_| ())?;
    let url = web_url(&url)?;
    let (mut card, picture) = if let Some(id) = youtube_id(&url) {
        tokio::time::timeout(Duration::from_secs(6), youtube_preview(&id))
            .await
            .map_err(|_| ())??
    } else if let Some(id) = post_id(&url) {
        tokio::time::timeout(
            Duration::from_secs(10),
            post_preview(id, x_media.unwrap_or(false)),
        )
        .await
        .map_err(|_| ())??
    } else {
        let (base, is_image, bytes) =
            tokio::time::timeout(Duration::from_secs(5), fetch(url, Kind::Page))
                .await
                .map_err(|_| ())??;
        if is_image {
            return Ok(Preview {
                image: thumbnail(bytes).await,
                ..Default::default()
            });
        }
        tokio::task::spawn_blocking(move || metadata(&base, &bytes))
            .await
            .map_err(|_| ())?
    };
    if let Some(pic) = picture
        && let Ok(Ok((_, _, img))) =
            tokio::time::timeout(Duration::from_secs(3), fetch(pic, Kind::Image)).await
    {
        card.image = thumbnail(img).await;
    }
    Ok(card)
}

#[tauri::command]
pub fn open_chat_link(url: String) -> Result<(), ()> {
    open::that(web_url(&url)?.as_str()).map_err(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn youtube_urls() {
        for u in [
            "https://youtu.be/aB_9-xYt123?si=share&t=12",
            "https://www.youtube.com/watch?list=abc&v=aB_9-xYt123",
            "https://youtube.com/shorts/aB_9-xYt123",
            "https://m.youtube.com/live/aB_9-xYt123",
            "https://www.youtube-nocookie.com/embed/aB_9-xYt123",
        ] {
            assert_eq!(
                youtube_id(&web_url(u).unwrap()).as_deref(),
                Some("aB_9-xYt123")
            );
        }
        for u in [
            "https://youtu.be.evil.com/aB_9-xYt123",
            "https://youtu.be/123",
            "https://youtube.com/watch?v=aB_9-xYt12%2F",
            "https://youtube.com/playlist?list=aB_9-xYt123",
        ] {
            assert!(youtube_id(&web_url(u).unwrap()).is_none());
        }
    }
    #[tokio::test]
    #[ignore = "requires public YouTube video"]
    async fn youtube_live() {
        let card = link_preview("https://youtu.be/jNQXAC9IVRw?si=test&t=2".into(), None)
            .await
            .unwrap();
        assert!(card.video && !card.title.is_empty() && !card.description.is_empty());
        assert!(card.image.is_some());
    }
    #[test]
    fn x_post() {
        let url = web_url("https://x.com/a/status/123/video/1?s=20").unwrap();
        assert_eq!(post_id(&url), Some("123"));
        for u in [
            "https://x.com.evil.com/a/status/123",
            "https://x.com/a/status/a",
            "https://x.com/a",
        ] {
            assert!(post_id(&web_url(u).unwrap()).is_none());
        }
        let (mut c,media)=embed(&serde_json::json!({"author_name":"Test","author_url":"https://x.com/test","html":"<blockquote><p>Hi &amp; bye <a>pic.twitter.com/a</a></p></blockquote><script>bad()</script>"})).unwrap();
        assert!(media);
        assert_eq!(c.description, "Hi & bye");
        let data = serde_json::json!({"tweet":{"id":"123","media":{"all":[{"type":"video","duration":46.2,"thumbnail_url":"https://pbs.twimg.com/thumb.jpg"}]}}});
        assert!(post_media(&mut c, "456", &data).is_none());
        assert!(post_media(&mut c, "123", &data).is_some());
        assert!(c.video);
        assert_eq!(c.duration, Some(46));
        let mut bad = data;
        bad["tweet"]["media"]["all"][0]["thumbnail_url"] =
            serde_json::json!("https://example.org/fake.jpg");
        assert!(post_media(&mut c, "123", &bad).is_none());
    }
    #[tokio::test]
    #[ignore = "requires public X video and FxTwitter"]
    async fn x_live() {
        let Ok(id) = std::env::var("CHATTY_TEST_X_ID") else {
            return;
        };
        let card = link_preview(format!("https://x.com/i/status/{id}"), Some(true))
            .await
            .unwrap();
        assert!(!card.description.is_empty());
        assert!(card.video);
        assert!(card.duration.is_some());
        assert!(card.image.is_some());
    }
    #[test]
    fn private_targets() {
        for url in [
            "file:///tmp/a",
            "javascript:alert(0)",
            "http://127.1",
            "https://[::1]",
            "http://a.local",
            "https://user@example.org",
            "http://example.org:9000",
        ] {
            assert!(web_url(url).is_err())
        }
        for ip in [
            "127.0.0.1",
            "169.254.169.254",
            "10.2.3.4",
            "192.168.1.1",
            "172.16.1.1",
            "100.64.1.1",
            "224.0.0.1",
        ] {
            assert!(!public(ip.parse().unwrap()))
        }
        assert!(public([8, 8, 8, 8].into()));
    }
    #[test]
    fn preview_metadata() {
        let base = web_url("https://example.org/posts/one").unwrap();
        let (card,img)=metadata(&base,br#"<title>Test &amp; preview</title><meta property="og:image" content="/photo.png"><meta name="description" content="First   line">"#);
        assert_eq!(card.title, "Test & preview");
        assert_eq!(card.description, "First line");
        assert_eq!(img.unwrap().as_str(), "https://example.org/photo.png");
    }
    #[tokio::test]
    async fn images() {
        assert!(
            thumbnail(include_bytes!("../icons/128x128.png").to_vec())
                .await
                .unwrap()
                .starts_with("data:image/jpeg;base64,")
        );
        assert!(thumbnail(b"<svg/>".to_vec()).await.is_none());
    }
    #[tokio::test]
    #[ignore = "requires internet access"]
    async fn preview_live() {
        let p = link_preview("https://example.com/".into(), None)
            .await
            .unwrap();
        assert!(p.title.contains("Example Domain"));
    }
}
