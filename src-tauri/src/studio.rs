use super::*;
use base64::Engine;
use sha2::{Digest, Sha256};
#[derive(Clone)]
struct Images {
    cache: Arc<media::Cache>,
    dir: std::path::PathBuf,
}
fn image_key(url: &str) -> String {
    format!("{:x}", Sha256::digest(url.as_bytes()))
}
async fn overlay_html() -> impl IntoResponse {
    let html = include_str!("overlay.html").replace("\r\n", "\n");
    let script = html
        .split_once("<script>")
        .unwrap()
        .1
        .split_once("</script>")
        .unwrap()
        .0;
    let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(script));
    (
        [
            ("cache-control", "no-store".to_owned()),
            ("referrer-policy", "no-referrer".to_owned()),
            (
                "content-security-policy",
                format!(
                    "default-src 'none'; img-src 'self'; connect-src 'self' ws://127.0.0.1:*; script-src 'sha256-{hash}'; style-src 'unsafe-inline'; frame-ancestors 'none'"
                ),
            ),
        ],
        Html(html),
    )
}
async fn overlay_image(
    rooms: Weak<Rooms>,
    name: String,
    images: Images,
    key: String,
) -> std::result::Result<impl IntoResponse, axum::http::StatusCode> {
    use axum::http::StatusCode;
    let url = rooms
        .upgrade()
        .and_then(|all| {
            let guard = all.lock().ok()?;
            let room = guard.get(&name)?;
            room.visible_rows()
                .flat_map(|m| &m.parts)
                .filter_map(|p| p.url.as_ref())
                .find(|u| image_key(u) == key)
                .cloned()
        })
        .ok_or(StatusCode::NOT_FOUND)?;
    let bytes = images
        .cache
        .read(images.dir, url)
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;
    let mime = if bytes.starts_with(b"GIF") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF") {
        "image/webp"
    } else if bytes.starts_with(b"\xff\xd8") {
        "image/jpeg"
    } else {
        "image/png"
    };
    Ok((
        [
            ("content-type", mime),
            ("x-content-type-options", "nosniff"),
            ("cache-control", "private, max-age=3600"),
        ],
        bytes,
    ))
}

use axum::{
    Router,
    extract::{
        WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    response::{Html, IntoResponse},
    routing::get,
};
use std::sync::{Arc, Weak};
use tokio::sync::watch;
type Rooms = Mutex<HashMap<String, Buffer>>;
type Result<T> = std::result::Result<T, &'static str>;
#[derive(Default)]
pub struct Tools {
    rules: Rules,
    highlight: Option<regex::Regex>,
    running: Option<(String, watch::Sender<()>)>,
}
#[derive(Clone, Default)]
pub struct Rules {
    ignored: std::collections::HashSet<String>,
    words: String,
    pattern: Option<regex::Regex>,
}
#[derive(Default)]
pub struct Store {
    path: std::path::PathBuf,
    pub channels: HashMap<String, Rules>,
}
impl Store {
    pub fn open(path: std::path::PathBuf) -> std::io::Result<Self> {
        let mut store = Self {
            path,
            ..Default::default()
        };
        if store.path.try_exists()? {
            let values: HashMap<String, (String, String)> =
                serde_json::from_slice(&std::fs::read(&store.path)?)?;
            for (name, (words, users)) in values {
                let rules = Rules::new(words, users).map_err(std::io::Error::other)?;
                store.channels.insert(name, rules);
            }
        }
        Ok(store)
    }
    fn save(&mut self, name: &str, rules: &Rules) -> Result<()> {
        let mut values: HashMap<_, _> = self
            .channels
            .iter()
            .map(|(n, r)| (n.as_str(), (&r.words, r.users())))
            .collect();
        values.remove(name);
        if !rules.words.trim().is_empty() || !rules.ignored.is_empty() {
            values.insert(name, (&rules.words, rules.users()));
        }
        let bytes = serde_json::to_vec(&values).map_err(|_| "rulesError")?;
        let temp = self.path.with_extension("tmp");
        std::fs::create_dir_all(self.path.parent().ok_or("rulesError")?)
            .and_then(|_| std::fs::write(&temp, bytes))
            .and_then(|_| std::fs::rename(temp, &self.path))
            .map_err(|_| "rulesError")?;
        if values.contains_key(name) {
            self.channels.insert(name.into(), rules.clone());
        } else {
            self.channels.remove(name);
        }
        Ok(())
    }
}
impl Tools {
    pub fn restore(&mut self, rules: Rules) {
        self.rules = rules;
    }
    pub fn apply(&self, line: &mut Line) {
        line.regex_hit = self
            .highlight
            .as_ref()
            .is_some_and(|re| re.is_match(&line.content));
        line.ignored = self.rules.ignores(&line.sender.username);
        line.filtered = line.ignored || self.rules.hidden(&line.content);
    }
}
impl Rules {
    pub fn new(words: String, users: String) -> Result<Self> {
        if users.len() > 4096 {
            return Err("wordsLong");
        }
        let mut r = Self::default();
        r.configure(words)?;
        r.ignored = users
            .split([',', '\n'])
            .map(|s| s.trim().trim_start_matches('@').to_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        if r.users().len() > 4096 {
            return Err("wordsLong");
        }
        Ok(r)
    }
    fn users(&self) -> String {
        let mut names: Vec<_> = self.ignored.iter().cloned().collect();
        names.sort();
        names.join(", ")
    }
    fn ignores(&self, user: &str) -> bool {
        !self.ignored.is_empty() && self.ignored.contains(&user.to_lowercase())
    }
    pub fn blocks(&self, user: &str, text: &str) -> bool {
        self.hidden(text) || self.ignores(user)
    }

    pub fn hidden(&self, s: &str) -> bool {
        self.pattern.as_ref().is_some_and(|p| p.is_match(s))
    }
    fn configure(&mut self, raw: String) -> Result<()> {
        if raw.len() > 4096 {
            return Err("wordsLong");
        }
        let terms: Vec<_> = raw
            .lines()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(regex::escape)
            .collect();
        self.pattern = if terms.is_empty() {
            None
        } else {
            Some(
                regex::RegexBuilder::new(&terms.join("|"))
                    .case_insensitive(true)
                    .build()
                    .map_err(|_| "wordsLong")?,
            )
        };
        self.words = raw;
        Ok(())
    }
}
impl Buffer {
    pub fn deleted(&mut self, id: &str) {
        if self.pinned.as_ref().is_some_and(|p| p.message.id == id) {
            self.set_pin(None);
        }
        if let Some(m) = self.messages.iter_mut().find(|m| m.id == id) {
            self.revision = self.revision.wrapping_add(1);
            m.is_deleted = true
        }
    }
    fn visible_rows(&self) -> impl Iterator<Item = &Line> {
        self.messages
            .iter()
            .rev()
            .filter(|m| !m.filtered && !m.is_deleted)
            .take(25)
    }
    fn snapshot(&self) -> String {
        let mut rows: Vec<_> = self
            .visible_rows()
            .map(|m| {
                let body = if m.parts.is_empty() {
                    serde_json::json!(&m.content)
                } else {
                    serde_json::Value::Array(
                        m.parts
                            .iter()
                            .map(|p| {
                                serde_json::json!([
                                    p.text,
                                    p.url.as_deref().map(image_key),
                                    p.overlay
                                ])
                            })
                            .collect(),
                    )
                };
                (&m.sender.username, body)
            })
            .collect();
        rows.reverse();
        serde_json::to_string(&rows).unwrap()
    }
}
#[tauri::command]
pub fn tools(name: String, state: tauri::State<State>) -> Result<(String, Option<String>, String)> {
    let rooms = state.rooms.lock().map_err(|_| "missing")?;
    let t = &rooms.get(&name).ok_or("missing")?.tools;
    Ok((
        t.rules.words.clone(),
        t.running.as_ref().map(|s| s.0.clone()),
        t.rules.users(),
    ))
}
fn compile_highlight(pattern: &str) -> Result<Option<regex::Regex>> {
    if pattern.trim().is_empty() {
        return Ok(None);
    }
    if pattern.len() > 512 {
        return Err("invalidPattern");
    }
    regex::RegexBuilder::new(pattern)
        .case_insensitive(true)
        .size_limit(256 * 1024)
        .build()
        .map(Some)
        .map_err(|_| "invalidPattern")
}
#[tauri::command]
pub fn regex_highlight(name: String, pattern: String, state: tauri::State<State>) -> Result<()> {
    let re = compile_highlight(&pattern)?;
    let mut rooms = state.rooms.lock().map_err(|_| "missing")?;
    let b = rooms.get_mut(&name).ok_or("missing")?;
    b.tools.highlight = re;
    for line in &mut b.messages {
        b.tools.apply(line)
    }
    b.refresh_all();
    Ok(())
}
#[tauri::command]
pub fn filter_words(
    name: String,
    words: String,
    ignored: String,
    state: tauri::State<State>,
) -> Result<Vec<String>> {
    let mut rooms = state.rooms.lock().map_err(|_| "missing")?;
    let b = rooms.get_mut(&name).ok_or("missing")?;
    let rules = Rules::new(words, ignored)?;
    state
        .filters
        .lock()
        .map_err(|_| "rulesError")?
        .save(&name, &rules)?;
    b.tools.restore(rules);
    let mut ids = vec![];
    for line in &mut b.messages {
        b.tools.apply(line);
        if line.filtered {
            ids.push(line.id.clone())
        }
    }
    b.revision = b.revision.wrapping_add(1);
    b.refresh_all();
    Ok(ids)
}
async fn stream(
    mut socket: WebSocket,
    rooms: Weak<Rooms>,
    name: String,
    mut end: watch::Receiver<()>,
) {
    let mut last = None;
    let mut timer = tokio::time::interval(std::time::Duration::from_millis(150));
    loop {
        tokio::select! {biased;
        _=end.changed()=>break,
        incoming=socket.recv()=>if !matches!(incoming,Some(Ok(Message::Ping(_)|Message::Pong(_)))){break},
        _=timer.tick()=>{
        let Some(frame)=rooms.upgrade().and_then(|r|r.lock().ok()?.get(&name).map(|b| (Some(b.revision)!=last).then(|| (b.revision,b.snapshot()))))else{break};
        if let Some((revision,rows))=frame{
        if !matches!(tokio::time::timeout(std::time::Duration::from_secs(2),socket.send(Message::Text(rows.into()))).await,Ok(Ok(()))){break}
        last=Some(revision)
        }
        }
        }
    }
}
async fn start(rooms: Arc<Rooms>, name: String, images: Images) -> Result<String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "obsError")?;
    let addr = listener.local_addr().map_err(|_| "obsError")?;
    let path = format!("/{}", uuid::Uuid::new_v4());
    let url = format!("http://{addr}{path}");
    let (stop, mut shutdown) = watch::channel(());
    {
        let mut locked = rooms.lock().map_err(|_| "missing")?;
        let b = locked.get_mut(&name).ok_or("missing")?;
        if let Some((old, _)) = &b.tools.running {
            return Ok(old.clone());
        }
        b.tools.running = Some((url.clone(), stop));
    }
    let weak = Arc::downgrade(&rooms);
    let rx = shutdown.clone();
    let origin = format!("http://{addr}");
    let assets = weak.clone();
    let owner = name.clone();
    let app = Router::new()
        .route(&path, get(overlay_html))
        .route(
            &format!("{path}/image/{{key}}"),
            get(
                move |axum::extract::Path(key): axum::extract::Path<String>| {
                    overlay_image(assets, owner, images, key)
                },
            ),
        )
        .route(
            &format!("{path}/ws"),
            get(
                move |headers: axum::http::HeaderMap, ws: WebSocketUpgrade| async move {
                    if headers.get("origin").is_none_or(|h| h != origin.as_str()) {
                        return axum::http::StatusCode::FORBIDDEN.into_response();
                    }
                    ws.on_upgrade(move |socket| stream(socket, weak, name, rx))
                },
            ),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = shutdown.changed().await;
            })
            .await;
    });
    Ok(url)
}
#[tauri::command]
pub async fn overlay(
    app: tauri::AppHandle,
    name: String,
    enabled: bool,
    state: tauri::State<'_, State>,
) -> Result<Option<String>> {
    if enabled {
        let images = Images {
            cache: app.state::<Arc<media::Cache>>().inner().clone(),
            dir: app
                .path()
                .app_cache_dir()
                .map_err(|_| "obsError")?
                .join("emotes"),
        };
        return start(state.rooms.clone(), name, images).await.map(Some);
    }
    let mut rooms = state.rooms.lock().map_err(|_| "missing")?;
    rooms.get_mut(&name).ok_or("missing")?.tools.running = None;
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;
    use tokio_tungstenite::{connect_async, tungstenite::client::IntoClientRequest};
    fn line(id: &str, text: &str) -> Line {
        serde_json::from_value(serde_json::json!({"id":id,"content":text,"sender":{"username":"Demo"},"created_at":""})).unwrap()
    }
    #[test]
    fn regex_rules() {
        assert!(compile_highlight("[").is_err());
        assert!(
            compile_highlight("hello [0-9]+")
                .unwrap()
                .unwrap()
                .is_match("Hello 10")
        );
        assert!(compile_highlight("").unwrap().is_none());
    }
    #[test]
    fn persistent_channel_rules() {
        let path = std::env::temp_dir().join(format!("chatty-rules-{}.json", std::process::id()));
        let mut store = Store::open(path.clone()).unwrap();
        let rules = Rules::new("a+b".into(), "@DeMo, spam".into()).unwrap();
        store.save("one", &rules).unwrap();
        let mut store = Store::open(path.clone()).unwrap();
        assert!(!store.channels.contains_key("two"));
        let mut b = Buffer::default();
        b.tools.restore(store.channels["one"].clone());
        let mut msg = line("1", "hello");
        b.tools.apply(&mut msg);
        assert!(msg.filtered && msg.ignored);
        b.add(msg);
        assert_eq!(b.snapshot(), "[]");
        assert!(rules.blocks("other", "A+B"));
        assert!(!rules.blocks("Demo2", "hello"));
        store.save("one", &Rules::default()).unwrap();
        assert!(Store::open(path.clone()).unwrap().channels.is_empty());
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn literal_filter() {
        let mut tools = Rules::default();
        tools.configure("İstanbul\na+b\nSPAM".into()).unwrap();
        assert!(tools.hidden("A+B"));
        assert!(!tools.hidden("aaab"));
        assert!(tools.hidden("spam!"));
        assert!(tools.configure("a".repeat(4097)).is_err());
        tools.configure(String::new()).unwrap();
        assert!(!tools.hidden("spam"));
    }
    #[tokio::test]
    async fn overlay_emotes_use_only_local_keys() {
        let mut b = Buffer::default();
        let mut message = line("a", "hi [emote:282882]");
        b.catalog.decorate(&mut message);
        b.add(message);
        let data = b.snapshot();
        assert!(!data.contains("https://"));
        let rows: serde_json::Value = serde_json::from_str(&data).unwrap();
        assert_eq!(
            rows[0][1][1][1],
            image_key("https://files.kick.com/emotes/282882/fullsize")
        );
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let key = rows[0][1][1][1].as_str().unwrap();
        let file = dir.join(format!("{key}.img"));
        let bytes = base64::engine::general_purpose::STANDARD
            .decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")
            .unwrap();
        std::fs::write(&file, &bytes).unwrap();
        let rooms = Arc::new(Mutex::new(HashMap::from([("demo".to_string(), b)])));
        let url = start(
            rooms.clone(),
            "demo".into(),
            Images {
                cache: Arc::default(),
                dir: dir.clone(),
            },
        )
        .await
        .unwrap();
        let c = Client::builder().no_proxy().build().unwrap();
        let path = format!("{url}/image/{key}");
        let result = c.get(&path).send().await.unwrap();
        assert_eq!(result.headers()["content-type"], "image/gif");
        assert_eq!(result.bytes().await.unwrap().as_ref(), bytes);
        rooms.lock().unwrap().get_mut("demo").unwrap().deleted("a");
        assert_eq!(c.get(path).send().await.unwrap().status().as_u16(), 404);
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
    #[tokio::test]
    async fn overlay_roundtrip() {
        let mut b = Buffer::default();
        b.add(line("a", "hello 🎉"));
        b.add(line("b", "secret"));
        b.messages[1].filtered = true;
        b.add(line("c", "deleted"));
        b.deleted("c");
        assert_eq!(b.messages.len(), 3);
        assert!(b.messages[2].is_deleted);
        let rooms = Arc::new(Mutex::new(HashMap::from([("demo".to_string(), b)])));
        let url = start(
            rooms.clone(),
            "demo".into(),
            Images {
                cache: Arc::default(),
                dir: std::env::temp_dir(),
            },
        )
        .await
        .unwrap();
        assert!(url.starts_with("http://127.0.0.1:"));
        let c = Client::builder().no_proxy().build().unwrap();
        let response = c.get(&url).send().await.unwrap();
        let policy = response.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .to_owned();
        let html = response.text().await.unwrap();
        let script = html
            .split_once("<script>")
            .unwrap()
            .1
            .split_once("</script>")
            .unwrap()
            .0;
        let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(script));
        assert!(policy.contains(&format!("script-src 'sha256-{hash}'")));
        assert_eq!(
            c.get(format!("{url}/image/invalid"))
                .send()
                .await
                .unwrap()
                .status()
                .as_u16(),
            404
        );
        assert!(html.contains("textContent"));
        let ws = format!("{}/ws", url.replace("http:", "ws:"));
        assert!(connect_async(&ws).await.is_err());
        let mut req = ws.into_client_request().unwrap();
        req.headers_mut()
            .insert("origin", url.rsplit_once('/').unwrap().0.parse().unwrap());
        let (mut socket, _) = connect_async(req).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            let first = socket.next().await.unwrap().unwrap().into_text().unwrap();
            assert_eq!(first.as_str(), r#"[["Demo","hello 🎉"]]"#);
            rooms.lock().unwrap().get_mut("demo").unwrap().deleted("a");
            assert_eq!(
                socket
                    .next()
                    .await
                    .unwrap()
                    .unwrap()
                    .into_text()
                    .unwrap()
                    .as_str(),
                "[]"
            );
            rooms.lock().unwrap().remove("demo");
            assert!(!matches!(
                socket.next().await,
                Some(Ok(tokio_tungstenite::tungstenite::Message::Text(_)))
            ));
        })
        .await
        .unwrap();
    }
}
