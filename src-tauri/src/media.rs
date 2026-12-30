use reqwest::Client;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio::{
    fs,
    sync::{Mutex, Semaphore},
};
const MAX: usize = 4 * 1024 * 1024;
pub fn allowed(s: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(s) else {
        return false;
    };
    if s.len() > 512
        || u.scheme() != "https"
        || u.port().is_some()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return false;
    }
    let path = u.path();
    match u.host_str().unwrap_or_default() {
        "files.kick.com" => {
            path.starts_with("/emotes/")
                || (path.starts_with("/images/user/") && path.contains("/profile_image/"))
        }
        "ext.cdn.kick.com" => path.starts_with("/chat/badges/"),
        "cdn.7tv.app" => ["/emote/", "/badge/", "/paint/"]
            .iter()
            .any(|prefix| path.starts_with(prefix)),
        "cdn.frankerfacez.com" | "cdn.betterttv.net" => path.starts_with("/emote/"),
        _ => false,
    }
}
fn image(b: &[u8]) -> bool {
    b.len() <= MAX
        && (b.starts_with(b"\x89PNG\r\n\x1a\n")
            || b.starts_with(b"GIF89a")
            || b.starts_with(b"GIF87a")
            || b.starts_with(b"\xff\xd8\xff")
            || (b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP")))
}
const MEMORY_LIMIT: usize = 2 * 1024 * 1024;
const ITEM_LIMIT: usize = 192;
const BADGE_EDGE: u32 = 64;
static BADGE_JOBS: Semaphore = Semaphore::const_new(2);

// Kick chat badges are displayed at 18 CSS pixels. Some source PNGs exceed
// 3,000 pixels per side. Decode one row at a time instead of allocating an
// entire RGBA frame, and average premultiplied colors to avoid dark edges.
fn compact_badge(data: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(data));
    decoder.set_limits(png::Limits {
        bytes: 2 * 1024 * 1024,
    });
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_ignore_text_chunk(true);
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    let (w, h) = (info.width, info.height);
    let edge = w.max(h);
    if !(BADGE_EDGE + 1..=4096).contains(&edge)
        || info.interlaced
        || info.animation_control.is_some()
    {
        return None;
    }
    let channels = match reader.output_color_type().0 {
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        _ => return None,
    };
    let scale = |n: u32| ((n * BADGE_EDGE + edge / 2) / edge).max(1);
    let (width, height) = (scale(w), scale(h));
    let columns: Vec<_> = (0..w).map(|x| (x * width / w) as usize).collect();
    let mut sums = vec![[0_u64; 5]; (width * height) as usize];
    for y in 0..h {
        let row = reader.next_row().ok()??;
        let start = (y * height / h * width) as usize;
        for (&x, pixel) in columns.iter().zip(row.data().chunks_exact(channels)) {
            let acc = &mut sums[start + x];
            let alpha = u64::from(pixel.get(3).copied().unwrap_or(255));
            for c in 0..3 {
                acc[c] += u64::from(pixel[c]) * alpha;
            }
            acc[3] += alpha;
            acc[4] += 1;
        }
    }
    reader.finish().ok()?;
    let mut rgba = Vec::with_capacity(sums.len() * 4);
    for [r, g, b, a, count] in sums {
        let color = |total| ((total + a / 2) / a.max(1)) as u8;
        rgba.extend([
            color(r),
            color(g),
            color(b),
            ((a + count / 2) / count) as u8,
        ]);
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
    Some(bytes)
}

async fn display_bytes(url: &str, data: Vec<u8>) -> Result<Vec<u8>, ()> {
    if !url.starts_with("https://ext.cdn.kick.com/chat/badges/")
        || !data.starts_with(b"\x89PNG\r\n\x1a\n")
        || data.len() < 24
    {
        return Ok(data);
    }
    let width = u32::from_be_bytes(data[16..20].try_into().map_err(|_| ())?);
    let height = u32::from_be_bytes(data[20..24].try_into().map_err(|_| ())?);
    if width.max(height) <= BADGE_EDGE {
        return Ok(data);
    }
    let permit = BADGE_JOBS.acquire().await.map_err(|_| ())?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        compact_badge(&data).unwrap_or(data)
    })
    .await
    .map_err(|_| ())
}

#[derive(Default)]
struct Images {
    entries: HashMap<String, (Vec<u8>, Instant)>,
    bytes: usize,
}

impl Images {
    fn get(&mut self, url: &str) -> Option<Vec<u8>> {
        let (bytes, accessed) = self.entries.get_mut(url)?;
        *accessed = Instant::now();
        Some(bytes.clone())
    }

    fn insert(&mut self, url: String, data: &[u8]) {
        // Large animations can be read from disk instead of retaining a
        // second copy alongside WebView2's blob.
        if data.len() > MEMORY_LIMIT / 2 {
            return;
        }
        if let Some((previous, _)) = self.entries.remove(&url) {
            self.bytes -= previous.len();
        }
        while self.entries.len() >= ITEM_LIMIT || self.bytes + data.len() > MEMORY_LIMIT {
            let Some(key) = self
                .entries
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(key, _)| key.clone())
            else {
                return;
            };
            if let Some((old, _)) = self.entries.remove(&key) {
                self.bytes -= old.len();
            }
        }
        self.bytes += data.len();
        self.entries.insert(url, (data.to_vec(), Instant::now()));
    }
}

pub struct Cache {
    client: Client,
    memory: Mutex<Images>,
    gates: [Mutex<()>; 32],
    slots: Semaphore,
    cleanup: Mutex<Option<std::time::Instant>>,
}
impl Default for Cache {
    fn default() -> Self {
        Self {
            client: Client::builder()
                .user_agent(concat!("Chatty/", env!("CARGO_PKG_VERSION")))
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap(),
            memory: Default::default(),
            gates: Default::default(),
            slots: Semaphore::new(6),
            cleanup: Default::default(),
        }
    }
}
impl Cache {
    pub async fn read(&self, dir: PathBuf, url: String) -> Result<Vec<u8>, ()> {
        if !allowed(&url) {
            return Err(());
        }
        if let Some(bytes) = self.memory.lock().await.get(&url) {
            return Ok(bytes);
        }
        let digest = Sha256::digest(url.as_bytes());
        let _lock = self.gates[digest[0] as usize % 32].lock().await;
        // Another request may have populated the cache while we waited.
        if let Some(bytes) = self.memory.lock().await.get(&url) {
            return Ok(bytes);
        }
        let file = dir.join(format!("{digest:x}.img"));
        let cached = if let Ok(meta) = fs::metadata(&file).await
            && meta.len() <= MAX as u64
            && meta
                .modified()
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|a| a.as_secs() < 604800)
        {
            fs::read(&file).await.ok().filter(|b| image(b))
        } else {
            None
        };
        let bytes = if let Some(b) = cached {
            display_bytes(&url, b).await?
        } else {
            let _permit = self.slots.acquire().await.map_err(|_| ())?;
            let mut response = self.client.get(&url).send().await.map_err(|_| ())?;
            if !response.status().is_success() {
                return Err(());
            }
            let mut b = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
                if b.len() + chunk.len() > MAX {
                    return Err(());
                }
                b.extend_from_slice(&chunk)
            }
            if !image(&b) {
                return Err(());
            }
            let b = display_bytes(&url, b).await?;
            if fs::create_dir_all(&dir).await.is_ok() {
                let tmp = file.with_extension("tmp");
                if fs::write(&tmp, &b).await.is_ok() {
                    let _ = fs::rename(tmp, file).await;
                }
                let mut last = self.cleanup.lock().await;
                if last.is_none_or(|t| t.elapsed().as_secs() > 60) {
                    *last = Some(std::time::Instant::now());
                    tokio::task::spawn_blocking(move || trim(dir));
                }
            }
            b
        };
        self.memory.lock().await.insert(url, &bytes);
        Ok(bytes)
    }
}
fn trim(dir: PathBuf) {
    let Ok(files) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<_> = files
        .flatten()
        .filter_map(|f| {
            let p = f.path();
            if p.extension()? != "img" {
                return None;
            }
            let m = f.metadata().ok()?;
            Some((m.modified().ok()?, m.len(), p))
        })
        .collect();
    files.sort_unstable_by_key(|v| std::cmp::Reverse(v.0));
    let mut size = 0;
    for (t, n, p) in files {
        size += n;
        if size > 128 * 1024 * 1024 || t.elapsed().is_ok_and(|a| a.as_secs() > 604800) {
            let _ = std::fs::remove_file(p);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn large_badges_preserve_aspect_ratio_and_alpha_without_changing_other_assets() {
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, 384, 192);
        encoder.set_color(png::ColorType::Rgba);
        // A transparent red texel must not tint its opaque blue neighbour.
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[255, 0, 0, 0, 0, 0, 255, 255].repeat(384 * 192 / 2))
            .unwrap();
        let badge = "https://ext.cdn.kick.com/chat/badges/test.png";
        let small = display_bytes(badge, png.clone()).await.unwrap();
        let decoded = image::load_from_memory(&small).unwrap().into_rgba8();
        assert_eq!(decoded.dimensions(), (64, 32));
        assert!(decoded.pixels().all(|p| p.0 == [0, 0, 255, 128]));
        assert_eq!(display_bytes(badge, small.clone()).await.unwrap(), small);
        assert_eq!(
            display_bytes("https://files.kick.com/emotes/7/fullsize", png.clone())
                .await
                .unwrap(),
            png
        );
        assert!(compact_badge(&png[..32]).is_none());
    }

    #[test]
    fn animated_png_is_not_flattened() {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 128, 128);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_animated(2, 0).unwrap();
        {
            let mut writer = encoder.write_header().unwrap();
            for color in [0, 255] {
                writer
                    .write_image_data(&vec![color; 128 * 128 * 4])
                    .unwrap();
            }
        }
        assert!(compact_badge(&bytes).is_none());
    }

    #[test]
    fn memory_evicts_cold_images_and_accounts_for_replacements() {
        let mut images = Images::default();
        let block = vec![1; MEMORY_LIMIT / 2];
        images.insert("a".into(), &block);
        images.insert("b".into(), &block);
        images.entries.get_mut("b").unwrap().1 -= Duration::from_secs(1);
        assert!(images.get("a").is_some());
        images.insert("c".into(), &[2]);
        assert!(images.get("b").is_none());
        assert_eq!(images.bytes, block.len() + 1);
        images.insert("large".into(), &vec![0; MEMORY_LIMIT]);
        assert!(images.get("large").is_none());
        images.insert("a".into(), &[3]);
        assert_eq!(images.bytes, 2);
        for i in 0..ITEM_LIMIT {
            images.insert(i.to_string(), &[4]);
        }
        assert_eq!(images.entries.len(), ITEM_LIMIT);
        assert_eq!(images.bytes, ITEM_LIMIT);
    }
}
