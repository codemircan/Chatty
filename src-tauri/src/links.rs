use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Url, header};
use scraper::{Html, Selector};
use std::{io::Cursor, net::Ipv4Addr, time::Duration};

#[derive(Default, serde::Serialize)]
pub struct Preview {
    title: String,
    description: String,
    image: Option<String>,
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
async fn fetch(mut url: Url, image_only: bool) -> Result<(Url, bool, Vec<u8>), ()> {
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
        if !image && (image_only || mime != "text/html") {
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

#[tauri::command]
pub async fn link_preview(url: String) -> Result<Preview, ()> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
    let _permit = SLOTS.try_acquire().map_err(|_| ())?;
    let (base, is_image, bytes) =
        tokio::time::timeout(Duration::from_secs(5), fetch(web_url(&url)?, false))
            .await
            .map_err(|_| ())??;
    if is_image {
        return Ok(Preview {
            image: thumbnail(bytes).await,
            ..Default::default()
        });
    }
    let (mut card, picture) = tokio::task::spawn_blocking(move || metadata(&base, &bytes))
        .await
        .map_err(|_| ())?;
    if let Some(pic) = picture
        && let Ok(Ok((_, _, img))) =
            tokio::time::timeout(Duration::from_secs(3), fetch(pic, true)).await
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
        let p = link_preview("https://example.com/".into()).await.unwrap();
        assert!(p.title.contains("Example Domain"));
    }
}
