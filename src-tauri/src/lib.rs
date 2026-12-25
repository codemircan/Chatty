mod archive;
mod windows;
use tauri::Manager;
mod auth;
mod emotes;
mod live;
mod media;
mod studio;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
struct Line {
    #[serde(skip_deserializing)]
    parts: Vec<emotes::Part>,
    id: String,
    content: String,
    created_at: String,
    sender: Sender,
    #[serde(default)]
    is_deleted: bool,
    #[serde(skip_deserializing)]
    filtered: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct Sender {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    identity: Option<emotes::Identity>,
    username: String,
}
#[derive(Deserialize)]
struct Room {
    id: u64,
}
#[derive(Deserialize)]
struct Channel {
    #[serde(default)]
    user_id: u64,
    livestream: Option<serde_json::Value>,
    id: u64,
    chatroom: Room,
}
#[derive(Deserialize)]
struct History {
    data: Page,
}
#[derive(Deserialize)]
struct Page {
    messages: Vec<Line>,
}
#[derive(Default)]
struct Buffer(
    VecDeque<Line>,
    Option<Channel>,
    Option<tokio::sync::oneshot::Sender<()>>,
    emotes::Catalog,
    studio::Tools,
    windows::Views,
);
impl Buffer {
    fn add(&mut self, line: Line) {
        if self.0.iter().any(|m| m.id == line.id) {
            return;
        }
        if self.0.len() >= 1000 {
            self.0.pop_front();
        }
        self.0.push_back(line);
    }
}
struct State {
    archive: archive::Archive,
    client: Client,
    rooms: std::sync::Arc<Mutex<HashMap<String, Buffer>>>,
}
fn slug(input: &str) -> Result<String, &'static str> {
    let lower = input.trim().to_ascii_lowercase();
    let s = lower
        .trim_start_matches("https://")
        .trim_start_matches("www.")
        .trim_start_matches("kick.com/")
        .trim_end_matches('/');
    if s.is_empty()
        || s.len() > 64
        || !s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("invalid");
    }
    Ok(s.into())
}
async fn get<T: serde::de::DeserializeOwned>(
    client: &Client,
    path: String,
) -> Result<T, &'static str> {
    let r = client
        .get(format!("https://kick.com/api/v2/channels/{path}"))
        .send()
        .await
        .map_err(|_| "network")?;
    match r.status().as_u16() {
        200 => r.json().await.map_err(|_| "format"),
        404 => Err("missing"),
        403 | 429 => Err("blocked"),
        _ => Err("network"),
    }
}
async fn fetch(client: &Client, name: &str) -> Result<(Channel, Vec<Line>), &'static str> {
    let room: Channel = get(client, name.into()).await?;
    let mut page: History = get(client, format!("{}/messages", room.chatroom.id)).await?;
    page.data
        .messages
        .sort_by(|a, b| a.created_at.cmp(&b.created_at));
    Ok((room, page.data.messages))
}
#[tauri::command]
async fn recent(
    input: String,
    state: tauri::State<'_, State>,
) -> Result<(String, Vec<Line>, bool), &'static str> {
    let name = slug(&input)?;
    let (channel, lines) = fetch(&state.client, &name).await?;

    let mut rooms = state.rooms.lock().map_err(|_| "network")?;
    if rooms.len() >= 32 && !rooms.contains_key(&name) {
        return Err("limit");
    }
    let buffer = rooms.entry(name.clone()).or_default();
    let broadcasting = channel.livestream.is_some();
    buffer.1 = Some(channel);

    for mut line in lines {
        buffer.3.decorate(&mut line);
        line.filtered = buffer.4.hidden(&line.content);
        buffer.add(line)
    }
    Ok((name, buffer.0.iter().cloned().collect(), broadcasting))
}
#[tauri::command]
async fn catalog(name: String, state: tauri::State<'_, State>) -> Result<Vec<Line>, ()> {
    let uid = {
        let all = state.rooms.lock().map_err(|_| ())?;
        all.get(&name).and_then(|b| b.1.as_ref()).ok_or(())?.user_id
    };
    let catalog = emotes::load(&state.client, uid).await;
    let mut rooms = state.rooms.lock().map_err(|_| ())?;
    let buffer = rooms.get_mut(&name).ok_or(())?;
    if buffer.1.as_ref().is_none_or(|c| c.user_id != uid) {
        return Err(());
    }
    buffer.3 = catalog;
    for line in &mut buffer.0 {
        buffer.3.decorate(line)
    }
    buffer.refresh_extra();
    Ok(buffer
        .0
        .iter()
        .filter(|line| !line.parts.is_empty())
        .cloned()
        .collect())
}
#[tauri::command]
fn forget(name: String, state: tauri::State<State>) {
    if let Ok(mut rooms) = state.rooms.lock() {
        if let Some(b) = rooms.get_mut(&name) {
            b.5.primary = None;
            if b.5.empty() {
                rooms.remove(&name);
            }
        }
    }
}
#[tauri::command]
fn watch(
    name: String,
    updates: tauri::ipc::Channel<live::Update>,
    state: tauri::State<State>,
) -> Result<(), &'static str> {
    start_stream(name, updates, &state)
}
fn start_stream(
    name: String,
    updates: tauri::ipc::Channel<live::Update>,
    state: &State,
) -> Result<(), &'static str> {
    let (cancel, mut stop) = tokio::sync::oneshot::channel();
    let (channel, room) = {
        let mut rooms = state.rooms.lock().map_err(|_| "network")?;
        let b = rooms.get_mut(&name).ok_or("missing")?;
        let c = b.1.as_ref().ok_or("missing")?;
        b.5.primary = Some(updates);
        if b.2.is_some() {
            b.5.publish(&live::Update {
                status: b.5.status.unwrap_or("connecting"),
                lines: vec![],
            });
            return Ok(());
        }
        b.2 = Some(cancel);
        (c.id, c.chatroom.id)
    };
    let client = state.client.clone();
    let archive = state.archive.clone();
    let rooms = state.rooms.clone();
    tauri::async_runtime::spawn(async move {
        let run = async {
            let mut delay = 2u64;
            loop {
                let result = live::session(&client, channel, room, |mut update| {
                    delay = 2;
                    let Ok(mut all) = rooms.lock() else {
                        return false;
                    };
                    let Some(b) = all.get_mut(&name) else {
                        return false;
                    };
                    if !update.lines.is_empty() {
                        update.lines.retain_mut(|l| {
                            b.3.decorate(l);
                            l.filtered = b.4.hidden(&l.content);
                            if l.is_deleted {
                                b.deleted(&l.id);
                                return true;
                            }
                            if b.0.iter().any(|m| m.id == l.id) {
                                return false;
                            }
                            b.add(l.clone());
                            true
                        });
                        if update.lines.is_empty() {
                            return true;
                        }
                    }
                    archive.record(&name, &update.lines);
                    b.5.publish(&update);
                    true
                })
                .await;
                let Err(code) = result else { break };
                if code == "blocked" {
                    delay = 60
                }
                if let Ok(mut all) = rooms.lock()
                    && let Some(b) = all.get_mut(&name)
                {
                    b.5.publish(&live::Update {
                        status: if code == "network" { "retry" } else { code },
                        lines: vec![],
                    });
                } else {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(
                    delay * 1000 + u64::from(uuid::Uuid::new_v4().as_bytes()[0]),
                ))
                .await;
                delay = (delay * 2).min(60);
            }
        };
        tokio::select! {biased; _=&mut stop=>{},_=run=>{}}
    });
    Ok(())
}
#[tauri::command]
fn layout(app: tauri::AppHandle, data: Option<String>) -> Result<Option<String>, &'static str> {
    use tauri::Manager;
    let dir = app.path().app_config_dir().map_err(|_| "layoutError")?;
    store_layout(dir, data)
}
fn store_layout(
    dir: std::path::PathBuf,
    data: Option<String>,
) -> Result<Option<String>, &'static str> {
    use std::fs;
    let file = dir.join("layout.json");
    if let Some(raw) = data {
        if raw.len() > 524288 {
            return Err("layoutError");
        }
        fs::create_dir_all(&dir).map_err(|_| "layoutError")?;
        let tmp = dir.join("layout.tmp");
        fs::write(&tmp, raw)
            .and_then(|_| fs::rename(tmp, file))
            .map_err(|_| "layoutError")?;
        return Ok(None);
    }
    match fs::read_to_string(file) {
        Ok(raw) => Ok(Some(raw)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("layoutError"),
    }
}
#[tauri::command]
async fn asset(
    app: tauri::AppHandle,
    url: String,
    cache: tauri::State<'_, media::Cache>,
) -> Result<tauri::ipc::Response, ()> {
    use tauri::Manager;
    let dir = app.path().app_cache_dir().map_err(|_| ())?.join("emotes");
    cache.read(dir, url).await.map(tauri::ipc::Response::new)
}
#[tauri::command]
async fn cosmetics(ids: Vec<u64>, state: tauri::State<'_, State>) -> Result<serde_json::Value, ()> {
    emotes::profiles(&state.client, ids).await
}
pub fn run() {
    tauri::Builder::default()
        .manage(auth::Auth::default())
        .manage(media::Cache::default())
        .on_window_event(windows::events)
        .setup(|app| {
            let file = app.path().app_local_data_dir()?.join("archive.db");
            app.manage(State {
                archive: archive::Archive::new(file),
                client: Client::builder()
                    .user_agent("Chatty/0.1.0")
                    .timeout(std::time::Duration::from_secs(12))
                    .build()
                    .unwrap(),
                rooms: Default::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            archive::archive_settings,
            archive::search_messages,
            windows::popout,
            windows::attach_chat,
            recent,
            forget,
            watch,
            layout,
            asset,
            cosmetics,
            catalog,
            auth::account,
            auth::login,
            auth::cancel_login,
            auth::logout,
            studio::filter_words,
            studio::overlay,
            studio::tools,
            auth::channel_role,
            auth::moderate,
            auth::send_chat
        ])
        .build(tauri::generate_context!())
        .expect("Tauri startup failed")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<State>().archive.stop()
            }
        });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalize() {
        assert_eq!(slug("https://kick.com/XQC/").unwrap(), "xqc");
        assert!(slug("../bad").is_err());
    }
    #[test]
    fn bounded() {
        let mut b = Buffer::default();
        for i in 0..1002 {
            b.add(Line {
                parts: vec![],
                id: i.to_string(),
                content: String::new(),
                created_at: String::new(),
                sender: Sender {
                    id: 0,
                    identity: None,
                    username: String::new(),
                },
                is_deleted: false,
                filtered: false,
            })
        }
        assert_eq!(b.0.len(), 1000);
        assert_eq!(b.0[0].id, "2");
    }
    #[tokio::test]
    #[ignore]
    async fn kick_history() {
        assert!(
            !fetch(
                &Client::builder()
                    .user_agent("Chatty/0.1.0")
                    .build()
                    .unwrap(),
                "xqc"
            )
            .await
            .unwrap()
            .1
            .is_empty()
        );
    }
}

#[tokio::test]
#[ignore]
async fn live_ipc() {
    let state = State {
        archive: Default::default(),
        client: Client::builder()
            .user_agent("Chatty/0.1.0")
            .build()
            .unwrap(),
        rooms: Default::default(),
    };
    let name = std::env::var("CHATTY_TEST_CHANNEL").unwrap_or("blonderabbit".into());
    let channel: Channel = get(&state.client, name.clone()).await.unwrap();
    state.rooms.lock().unwrap().insert(
        name.clone(),
        Buffer(
            Default::default(),
            Some(channel),
            None,
            Default::default(),
            Default::default(),
            Default::default(),
        ),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let updates = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = body {
            let _ = tx.send(serde_json::from_str::<serde_json::Value>(&json).unwrap());
        }
        Ok(())
    });
    start_stream(name.clone(), updates, &state).unwrap();
    let run = async {
        let ack = rx.recv().await.unwrap();
        assert_eq!(ack["status"], "live");
        let batch = rx.recv().await.unwrap();
        let first = &batch["lines"][0];
        assert!(first["content"].is_string());
        let b = state.rooms.lock().unwrap().remove(&name).unwrap();
        assert_eq!(b.0.front().unwrap().id, first["id"]);
        drop(b);
        while rx.recv().await.is_some() {}
    };
    tokio::time::timeout(std::time::Duration::from_secs(45), run)
        .await
        .unwrap();
}
#[test]
fn layout_roundtrip() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    assert_eq!(store_layout(dir.clone(), None).unwrap(), None);
    for n in 1..3 {
        let raw = serde_json::json!({"version":1,"ratio":n}).to_string();
        store_layout(dir.clone(), Some(raw.clone())).unwrap();
        assert_eq!(store_layout(dir.clone(), None).unwrap(), Some(raw));
    }
    std::fs::remove_file(dir.join("layout.json")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
