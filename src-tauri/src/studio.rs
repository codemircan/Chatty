use super::*;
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
        if let Some(m) = self.messages.iter_mut().find(|m| m.id == id) {
            self.revision = self.revision.wrapping_add(1);
            m.is_deleted = true
        }
    }
    fn snapshot(&self) -> String {
        let mut rows: Vec<_> = self
            .messages
            .iter()
            .rev()
            .filter(|m| !m.filtered && !m.is_deleted)
            .take(25)
            .map(|m| (&m.sender.username, &m.content))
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
async fn start(rooms: Arc<Rooms>, name: String) -> Result<String> {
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
    let app=Router::new().route(&path,get(||async{
 ([("cache-control","no-store"),("referrer-policy","no-referrer"),("content-security-policy","default-src 'none'; connect-src 'self' ws://127.0.0.1:*; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'")],Html(include_str!("overlay.html")))
 })).route(&format!("{path}/ws"),get(move|headers:axum::http::HeaderMap,ws:WebSocketUpgrade|async move{
 if headers.get("origin").is_none_or(|h|h!=origin.as_str()){return axum::http::StatusCode::FORBIDDEN.into_response()}
 ws.on_upgrade(move|socket|stream(socket,weak,name,rx))
 }));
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
    name: String,
    enabled: bool,
    state: tauri::State<'_, State>,
) -> Result<Option<String>> {
    if enabled {
        return start(state.rooms.clone(), name).await.map(Some);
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
        let url = start(rooms.clone(), "demo".into()).await.unwrap();
        assert!(url.starts_with("http://127.0.0.1:"));
        let c = Client::builder().no_proxy().build().unwrap();
        let html = c.get(&url).send().await.unwrap().text().await.unwrap();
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
