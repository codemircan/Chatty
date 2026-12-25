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
    words: String,
    pub(crate) pattern: Option<regex::Regex>,
    running: Option<(String, watch::Sender<()>)>,
}
impl Tools {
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
pub fn tools(name: String, state: tauri::State<State>) -> Result<(String, Option<String>)> {
    let rooms = state.rooms.lock().map_err(|_| "missing")?;
    let t = &rooms.get(&name).ok_or("missing")?.tools;
    Ok((t.words.clone(), t.running.as_ref().map(|s| s.0.clone())))
}
#[tauri::command]
pub fn filter_words(
    name: String,
    words: String,
    state: tauri::State<State>,
) -> Result<Vec<String>> {
    let mut rooms = state.rooms.lock().map_err(|_| "missing")?;
    let b = rooms.get_mut(&name).ok_or("missing")?;
    b.tools.configure(words)?;
    let mut ids = vec![];
    for line in &mut b.messages {
        line.filtered = b.tools.hidden(&line.content);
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
    fn literal_filter() {
        let mut tools = Tools::default();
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
