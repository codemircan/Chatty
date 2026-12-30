mod archive;
mod desktop;
mod details;
mod updates;
mod windows;
use tauri::Manager;
mod auth;
mod emotes;
mod links;
mod live;
mod media;
mod pins;
mod recovery;
mod studio;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
struct Line {
    #[serde(
        default,
        rename(deserialize = "metadata"),
        deserialize_with = "read_reply",
        skip_serializing_if = "Option::is_none"
    )]
    reply: Option<Reply>,
    #[serde(skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    parts: Vec<emotes::Part>,
    id: String,
    content: String,
    created_at: String,
    sender: Sender,
    #[serde(default)]
    is_deleted: bool,
    #[serde(skip_deserializing)]
    filtered: bool,
    #[serde(skip_deserializing)]
    ignored: bool,
    #[serde(skip_deserializing)]
    regex_hit: bool,
}
#[derive(Clone, Serialize)]
struct Reply {
    id: String,
    username: String,
}

// History can contain encoded JSON while live events can contain an object.
// Never retain a second copy of the parent's potentially moderated text.
fn read_reply<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Reply>, D::Error> {
    let raw = serde_json::Value::deserialize(d)?;
    let parsed;
    let meta = if let Some(s) = raw.as_str() {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(s) else {
            return Ok(None);
        };
        parsed = value;
        &parsed
    } else {
        &raw
    };
    let id = meta["original_message"]["id"].as_str();
    let username = meta["original_sender"]["username"].as_str();
    Ok(match (id, username) {
        (Some(id), Some(user))
            if !user.is_empty() && user.len() <= 128 && uuid::Uuid::parse_str(id).is_ok() =>
        {
            Some(Reply {
                id: id.into(),
                username: user.into(),
            })
        }
        _ => None,
    })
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
    #[serde(default)]
    pinned_message: serde_json::Value,
    messages: Vec<Line>,
}
#[derive(Default)]
struct Buffer {
    pinned: Option<Box<pins::Pin>>,
    pin_revision: u64,
    messages: VecDeque<Line>,
    ids: std::collections::HashSet<String>,
    channel: Option<Channel>,
    cancel: Option<tokio::sync::oneshot::Sender<()>>,
    catalog: emotes::Catalog,
    tools: studio::Tools,
    views: windows::Views,
    revision: u64,
    health: recovery::Health,
}
impl Buffer {
    fn add(&mut self, line: Line) {
        if !self.ids.insert(line.id.clone()) {
            return;
        }
        if self.messages.len() >= 1000
            && let Some(old) = self.messages.pop_front()
        {
            self.ids.remove(&old.id);
        }
        self.revision = self.revision.wrapping_add(1);
        self.messages.push_back(line);
    }
}
struct State {
    filters: Mutex<studio::Store>,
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
async fn fetch(
    client: &Client,
    name: &str,
) -> Result<(Channel, Vec<Line>, Option<Box<pins::Pin>>), &'static str> {
    let room: Channel = get(client, name.into()).await?;
    let mut page: History = get(client, history_path(&room)).await?;
    page.data
        .messages
        .sort_by(|a, b| a.created_at.cmp(&b.created_at));
    Ok((
        room,
        page.data.messages,
        pins::parse(&page.data.pinned_message),
    ))
}
fn history_path(channel: &Channel) -> String {
    // REST history uses the channel ID. Only the live topic uses the chatroom ID.
    format!("{}/messages", channel.id)
}
#[tauri::command]
async fn recent(
    input: String,
    state: tauri::State<'_, State>,
) -> Result<(String, Vec<Line>, bool), &'static str> {
    let name = slug(&input)?;
    let revision = state
        .rooms
        .lock()
        .map_err(|_| "network")?
        .get(&name)
        .map_or(0, |b| b.pin_revision);
    let (channel, lines, pin) = fetch(&state.client, &name).await?;

    let mut rooms = state.rooms.lock().map_err(|_| "network")?;
    if rooms.len() >= 32 && !rooms.contains_key(&name) {
        return Err("limit");
    }
    let buffer = rooms.entry(name.clone()).or_default();
    if let Some(rules) = state
        .filters
        .lock()
        .map_err(|_| "rulesError")?
        .channels
        .get(&name)
    {
        buffer.tools.restore(rules.clone());
    }
    let broadcasting = channel.livestream.is_some();
    buffer.channel = Some(channel);

    for mut line in lines {
        buffer.catalog.decorate(&mut line);
        buffer.tools.apply(&mut line);
        buffer.add(line)
    }
    if buffer.pin_revision == revision {
        buffer.set_pin(pin);
        buffer.publish_pin();
    }
    Ok((
        name,
        buffer.messages.iter().cloned().collect(),
        broadcasting,
    ))
}
#[tauri::command]
async fn catalog(name: String, state: tauri::State<'_, State>) -> Result<Vec<Line>, ()> {
    let uid = {
        let all = state.rooms.lock().map_err(|_| ())?;
        all.get(&name)
            .and_then(|b| b.channel.as_ref())
            .ok_or(())?
            .user_id
    };
    let catalog = emotes::load(&state.client, uid).await;
    let mut rooms = state.rooms.lock().map_err(|_| ())?;
    let buffer = rooms.get_mut(&name).ok_or(())?;
    if buffer.channel.as_ref().is_none_or(|c| c.user_id != uid) {
        return Err(());
    }
    buffer.catalog = catalog;
    for line in &mut buffer.messages {
        buffer.catalog.decorate(line)
    }
    buffer.revision = buffer.revision.wrapping_add(1);
    buffer.refresh_extra();
    if buffer.pinned.is_some() {
        buffer.publish_pin();
    }
    Ok(buffer
        .messages
        .iter()
        .filter(|line| !line.parts.is_empty())
        .cloned()
        .collect())
}
#[tauri::command]
fn forget(name: String, state: tauri::State<State>) {
    if let Ok(mut rooms) = state.rooms.lock()
        && let Some(b) = rooms.get_mut(&name)
    {
        b.views.primary = None;
        if b.views.empty() {
            rooms.remove(&name);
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
    let (channel, room, last_frame) = {
        let mut rooms = state.rooms.lock().map_err(|_| "network")?;
        let b = rooms.get_mut(&name).ok_or("missing")?;
        b.views.primary = Some(updates);
        if b.pinned.is_some() && b.cancel.is_none() {
            b.publish_pin();
        }
        let c = b.channel.as_ref().ok_or("missing")?;
        if b.cancel.is_some() {
            b.views.publish(&live::Update {
                pin: Some(b.visible_pin()),
                status: b.views.status.unwrap_or("connecting"),
                lines: vec![],
            });
            return Ok(());
        }
        b.cancel = Some(cancel);
        (c.id, c.chatroom.id, b.health.last_frame.clone())
    };
    let client = state.client.clone();
    let archive = state.archive.clone();
    let rooms = state.rooms.clone();
    tauri::async_runtime::spawn(async move {
        let run = async {
            let mut delay = 2u64;
            let mut reconnect = false;
            loop {
                let session = live::session(
                    &client,
                    channel,
                    room,
                    reconnect,
                    &last_frame,
                    |mut update| {
                        delay = 2;
                        let Ok(mut all) = rooms.lock() else {
                            return false;
                        };
                        let Some(b) = all.get_mut(&name) else {
                            return false;
                        };
                        if update.status == "historyFailed" {
                            b.health.recovery = "failed";
                            return true;
                        }
                        if let Some(pin) = update.pin.take() {
                            b.set_pin(pin);
                            update.pin = Some(b.visible_pin());
                        }
                        if update.status == "recovered" {
                            let fresh = b.recover(update.lines);
                            if !fresh.is_empty() {
                                archive.record(&name, &fresh);
                                b.refresh_all();
                            } else {
                                b.publish_pin();
                            }
                            return true;
                        }
                        if !update.lines.is_empty() {
                            let revision = b.pin_revision;
                            update.lines.retain_mut(|l| {
                                if l.is_deleted {
                                    b.deleted(&l.id);
                                    return true;
                                }
                                if b.ids.contains(&l.id) {
                                    return false;
                                }
                                b.catalog.decorate(l);
                                b.tools.apply(l);
                                b.add(l.clone());
                                true
                            });
                            if revision != b.pin_revision {
                                update.pin = Some(b.visible_pin());
                            }
                            if update.lines.is_empty() && update.pin.is_none() {
                                return true;
                            }
                        }
                        if !update.lines.is_empty() {
                            b.health.last_event = Some(chrono::Utc::now().timestamp_millis());
                        }
                        let targets = b.views.targets(update.status);
                        drop(all);
                        archive.record(&name, &update.lines);
                        windows::deliver(targets, update);
                        true
                    },
                );
                let result = tokio::select! {biased;
                  _=live::wake()=>Err("resume"),
                  result=session=>result
                };
                let Err(code) = result else { break };
                reconnect = true;
                if code == "blocked" {
                    delay = 60
                }
                if let Ok(mut all) = rooms.lock()
                    && let Some(b) = all.get_mut(&name)
                {
                    b.health.disconnects += 1;
                    b.health.last_error = Some(code);
                    b.health.recovery = "pending";
                    b.views.publish(&live::Update {
                        pin: None,
                        status: if matches!(code, "network" | "resume") {
                            "retry"
                        } else {
                            code
                        },
                        lines: vec![],
                    });
                } else {
                    break;
                }
                if code == "resume" {
                    delay = 2;
                    continue;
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
    cache: tauri::State<'_, std::sync::Arc<media::Cache>>,
) -> Result<tauri::ipc::Response, ()> {
    use tauri::Manager;
    let dir = app.path().app_cache_dir().map_err(|_| ())?.join("emotes");
    cache.read(dir, url).await.map(tauri::ipc::Response::new)
}
#[tauri::command]
async fn cosmetics(ids: Vec<u64>, state: tauri::State<'_, State>) -> Result<serde_json::Value, ()> {
    emotes::profiles(&state.client, ids).await
}
fn kick_client() -> Client {
    Client::builder()
        .user_agent(concat!("Chatty/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .unwrap()
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            desktop::reveal(app)
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .args(["--background"])
                .build(),
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == "main")
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .manage(auth::Auth::default())
        .manage(std::sync::Arc::new(media::Cache::default()))
        .on_window_event(windows::events)
        .setup(|app| {
            if desktop::tray(app.handle()).is_ok()
                && std::env::args().any(|v| v == "--background")
                && let Some(w) = app.get_webview_window("main")
            {
                let _ = w.hide();
            }
            let file = app.path().app_local_data_dir()?.join("archive.db");
            app.manage(State {
                filters: Mutex::new(studio::Store::open(file.with_file_name("filters.json"))?),
                archive: archive::Archive::new(file),
                client: kick_client(),
                rooms: Default::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop::desktop_alert,
            desktop::desktop_option,
            recovery::diagnostics,
            links::link_preview,
            links::open_chat_link,
            updates::check_update,
            updates::open_releases,
            archive::archive_channel,
            archive::archive_settings,
            archive::search_messages,
            windows::popout,
            windows::attach_chat,
            emotes::picker_items,
            details::chat_modes,
            details::user_info,
            details::stream_info,
            recent,
            forget,
            watch,
            layout,
            asset,
            cosmetics,
            catalog,
            auth::active_user,
            auth::account,
            auth::login,
            auth::cancel_login,
            auth::logout,
            studio::regex_highlight,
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
                reply: None,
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
                ignored: false,
                regex_hit: false,
            })
        }
        assert_eq!(b.messages.len(), 1000);
        assert_eq!(b.messages[0].id, "2");
        assert_eq!(b.ids.len(), 1000);
        assert!(!b.ids.contains("1"));
        let mut row = b.messages[0].clone();
        let version = b.revision;
        b.add(row.clone());
        assert_eq!(b.revision, version);
        row.id = "1".into();
        b.add(row);
        assert_eq!(b.ids.len(), 1000);
        assert!(b.ids.contains("1"));
        assert!(!b.ids.contains("2"));
    }
    #[test]
    fn history_uses_channel_id_when_room_differs() {
        let channel: Channel =
            serde_json::from_str(r#"{"id":25194447,"chatroom":{"id":24906135}}"#).unwrap();
        assert_eq!(history_path(&channel), "25194447/messages");
    }
    #[tokio::test]
    #[ignore]
    async fn kick_history() {
        let slug = std::env::var("CHATTY_TEST_CHANNEL").unwrap_or("xqc".into());
        assert!(
            !fetch(
                &Client::builder()
                    .user_agent(concat!("Chatty/", env!("CARGO_PKG_VERSION")))
                    .build()
                    .unwrap(),
                &slug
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
        filters: Default::default(),
        archive: Default::default(),
        client: Client::builder()
            .user_agent(concat!("Chatty/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap(),
        rooms: Default::default(),
    };
    let name = std::env::var("CHATTY_TEST_CHANNEL").unwrap_or("blonderabbit".into());
    let channel: Channel = get(&state.client, name.clone()).await.unwrap();
    state.rooms.lock().unwrap().insert(
        name.clone(),
        Buffer {
            channel: Some(channel),
            ..Default::default()
        },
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
        assert_eq!(b.messages.front().unwrap().id, first["id"]);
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
