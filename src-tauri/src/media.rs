use reqwest::Client;
use sha2::{Digest, Sha256};
use std::{collections::VecDeque, path::PathBuf, time::Duration};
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
pub struct Cache {
    client: Client,
    memory: Mutex<VecDeque<(String, Vec<u8>)>>,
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
        let digest = Sha256::digest(url.as_bytes());
        let _lock = self.gates[digest[0] as usize % 32].lock().await;
        if let Some((_, v)) = self.memory.lock().await.iter().find(|(k, _)| k == &url) {
            return Ok(v.clone());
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
            b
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
        let mut memory = self.memory.lock().await;
        memory.push_back((url, bytes.clone()));
        while memory.len() > 256
            || memory.iter().map(|(_, v)| v.len()).sum::<usize>() > 16 * 1024 * 1024
        {
            memory.pop_front();
        }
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
