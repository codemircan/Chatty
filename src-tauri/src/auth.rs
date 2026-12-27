use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::Mutex,
    time::timeout,
};

type Result<T> = std::result::Result<T, &'static str>;
const REDIRECT: &str = "http://localhost:47823/auth/callback";
const API: &str = "https://api.kick.com/public/v1";
const TOKEN: &str = "https://id.kick.com/oauth/token";
#[derive(Serialize, Deserialize, Clone)]
struct Config {
    #[serde(default)]
    moderation: bool,
    id: String,
    secret: Option<String>,
    proxy: Option<String>,
}
#[derive(Serialize, Deserialize, Clone)]
struct Saved {
    config: Config,
    refresh: String,
}
struct Session {
    uid: u64,
    saved: Saved,
    access: String,
    until: Instant,
    name: String,
}
#[derive(Default)]
pub struct Auth {
    session: Mutex<Option<Session>>,
    cancel: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}
#[derive(Serialize)]
pub struct Status {
    name: Option<String>,
    managed: bool,
}
fn client() -> Client {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap()
}
fn managed() -> Result<Option<Config>> {
    match (
        std::env::var("CHATTY_CLIENT_ID"),
        std::env::var("CHATTY_PROXY_URL"),
    ) {
        (Err(_), Err(_)) => Ok(None),
        (Ok(id), Ok(base)) if !id.is_empty() => {
            let u = Url::parse(&base).map_err(|_| "authConfig")?;
            if !(u.scheme() == "https" || u.scheme() == "http" && u.host_str() == Some("127.0.0.1"))
                || u.query().is_some()
                || u.fragment().is_some()
                || u.password().is_some()
                || !u.username().is_empty()
            {
                return Err("authConfig");
            }
            Ok(Some(Config {
                moderation: false,
                id,
                secret: None,
                proxy: Some(format!("{}/token", base.trim_end_matches('/'))),
            }))
        }
        _ => Err("authConfig"),
    }
}
fn entry() -> Result<keyring::Entry> {
    keyring::Entry::new("app.chatty.desktop", "kick-oauth-v1").map_err(|_| "vault")
}
fn persist(s: &Saved) -> Result<()> {
    let raw = serde_json::to_vec(s).map_err(|_| "vault")?;
    entry()?.set_secret(&raw).map_err(|_| "vault")
}
fn clear() -> Result<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        _ => Err("vault"),
    }
}
fn random() -> String {
    let mut bytes = Vec::new();
    for _ in 0..3 {
        bytes.extend_from_slice(uuid::Uuid::new_v4().as_bytes())
    }
    URL_SAFE_NO_PAD.encode(bytes)
}
fn authorize(moderation: bool, id: &str, state: &str, verifier: &str) -> Url {
    let mut u = Url::parse("https://id.kick.com/oauth/authorize").unwrap();
    u.query_pairs_mut().extend_pairs([
        ("client_id", id),
        ("redirect_uri", REDIRECT),
        ("response_type", "code"),
        (
            "scope",
            if moderation {
                "user:read chat:write moderation:ban moderation:chat_message:manage"
            } else {
                "user:read chat:write"
            },
        ),
        ("state", state),
        ("code_challenge_method", "S256"),
        (
            "code_challenge",
            &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier)),
        ),
    ]);
    u
}
fn parse_callback(request: &str, state: &str) -> Option<Result<String>> {
    let mut lines = request.lines();
    let path = lines
        .next()?
        .strip_prefix("GET ")?
        .split_whitespace()
        .next()?;
    if !path.starts_with("/auth/callback?")
        || !lines.any(|l| l.eq_ignore_ascii_case("Host: localhost:47823"))
    {
        return None;
    }
    let url = Url::parse(&format!("http://localhost:47823{path}")).ok()?;
    let mut pairs = url.query_pairs();
    if pairs.clone().find(|(k, _)| k == "state")?.1 != state {
        return None;
    }
    Some(
        pairs
            .find(|(k, v)| k == "code" && !v.is_empty())
            .map(|(_, v)| v.into_owned())
            .ok_or("denied"),
    )
}
async fn callback(listener: TcpListener, state: &str) -> Result<String> {
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|_| "authPort")?;
        let mut buf = [0; 8192];
        let mut used = 0;
        let read = async {
            while used < buf.len() {
                let n = stream.read(&mut buf[used..]).await.ok()?;
                if n == 0 {
                    break;
                }
                used += n;
                if buf[..used].windows(4).any(|s| s == b"\r\n\r\n") {
                    break;
                }
            }
            parse_callback(std::str::from_utf8(&buf[..used]).ok()?, state)
        };
        let result = timeout(Duration::from_secs(2), read).await.ok().flatten();
        let reply = if result.is_some() {
            "HTTP/1.1 204 No Content"
        } else {
            "HTTP/1.1 400 Bad Request"
        };
        let _ = stream
            .write_all(
                format!("{reply}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")
                    .as_bytes(),
            )
            .await;
        if let Some(out) = result {
            return out;
        }
    }
}
async fn exchange(
    c: &Client,
    config: Config,
    grant: Option<(&str, &str)>,
    refresh: &str,
) -> Result<Session> {
    let mut form = vec![("client_id", config.id.as_str())];
    if let Some(secret) = config.secret.as_deref() {
        form.push(("client_secret", secret))
    }
    if let Some((code, verifier)) = grant {
        form.extend([
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", REDIRECT),
        ]);
    } else {
        form.extend([("grant_type", "refresh_token"), ("refresh_token", refresh)])
    }
    let r = c
        .post(config.proxy.as_deref().unwrap_or(TOKEN))
        .form(&form)
        .send()
        .await
        .map_err(|_| "network")?;
    if !r.status().is_success() {
        return Err(match r.status().as_u16() {
            400 | 401 | 403 => "expired",
            429 => "limited",
            _ => "network",
        });
    }
    let v: Value = r.json().await.map_err(|_| "format")?;
    let access = v["access_token"]
        .as_str()
        .filter(|x| !x.is_empty())
        .ok_or("format")?
        .into();
    let refresh = v["refresh_token"]
        .as_str()
        .filter(|x| !x.is_empty())
        .unwrap_or(refresh);
    if refresh.is_empty() {
        return Err("format");
    }
    let ttl = v["expires_in"].as_u64().unwrap_or(3600).clamp(60, 86400);
    Ok(Session {
        uid: 0,
        access,
        saved: Saved {
            config,
            refresh: refresh.into(),
        },
        until: Instant::now() + Duration::from_secs(ttl - 30),
        name: String::new(),
    })
}
async fn identify(c: &Client, access: &str, api: &str) -> Result<(String, u64)> {
    let r = c
        .get(format!("{api}/users"))
        .bearer_auth(access)
        .send()
        .await
        .map_err(|_| "network")?;
    if !r.status().is_success() {
        return Err("authProfile");
    }
    let v: Value = r.json().await.map_err(|_| "format")?;
    let uid = v["data"][0]["user_id"]
        .as_u64()
        .filter(|n| *n > 0)
        .ok_or("authProfile")?;
    v["data"][0]["name"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| (s.to_owned(), uid))
        .ok_or("authProfile")
}
async fn install(slot: &mut Option<Session>, mut s: Session) -> Result<String> {
    persist(&s.saved)?;
    let (name, uid) = identify(&client(), &s.access, API).await?;
    s.uid = uid;
    s.name = name.clone();
    *slot = Some(s);
    Ok(name)
}
#[tauri::command]
pub async fn active_user(auth: tauri::State<'_, Auth>) -> Result<Option<String>> {
    Ok(auth.session.lock().await.as_ref().map(|s| s.name.clone()))
}
#[tauri::command]
pub async fn account(auth: tauri::State<'_, Auth>) -> Result<Status> {
    let mut slot = auth.session.lock().await;
    let cfg = managed()?;
    if slot.is_none() {
        match entry()?.get_secret() {
            Ok(raw) => {
                let saved: Saved = serde_json::from_slice(&raw).map_err(|_| "vault")?;
                if let Some(url) = &saved.config.proxy
                    && (cfg
                        .as_ref()
                        .is_none_or(|c| c.proxy.as_ref() != Some(url) || c.id != saved.config.id)
                        || saved.config.secret.is_some())
                {
                    return Err("authConfig");
                }
                let s = exchange(&client(), saved.config, None, &saved.refresh).await?;
                install(&mut slot, s).await?;
            }
            Err(keyring::Error::NoEntry) => {}
            Err(_) => return Err("vault"),
        }
    }
    Ok(Status {
        name: slot.as_ref().map(|s| s.name.clone()),
        managed: cfg.is_some(),
    })
}
#[tauri::command]
pub fn cancel_login(auth: tauri::State<Auth>) {
    if let Ok(mut guard) = auth.cancel.lock()
        && let Some(tx) = guard.take()
    {
        let _ = tx.send(());
    }
}
#[tauri::command]
pub async fn login(
    moderation: bool,
    id: String,
    secret: String,
    auth: tauri::State<'_, Auth>,
) -> Result<String> {
    let mut slot = auth.session.try_lock().map_err(|_| "authBusy")?;
    if slot.is_some() {
        return Err("authBusy");
    }
    let mut config = match managed()? {
        Some(c) => c,
        None => {
            if id.trim().is_empty() || secret.trim().is_empty() {
                return Err("authConfig");
            }
            Config {
                moderation: false,
                id: id.trim().into(),
                secret: Some(secret.trim().into()),
                proxy: None,
            }
        }
    };
    config.moderation = moderation;
    let listener = TcpListener::bind("127.0.0.1:47823")
        .await
        .map_err(|_| "authPort")?;
    let verifier = random();
    let state = random();
    let (tx, rx) = tokio::sync::oneshot::channel();
    *auth.cancel.lock().map_err(|_| "authBusy")? = Some(tx);
    open::that_detached(authorize(moderation, &config.id, &state, &verifier).as_str())
        .map_err(|_| "authBrowser")?;
    let code = tokio::select! {_=rx=>return Err("cancelled"),v=timeout(Duration::from_secs(180),callback(listener,&state))=>v.map_err(|_|"authTimeout")??};
    let s = exchange(&client(), config, Some((&code, &verifier)), "").await?;
    install(&mut slot, s).await
}
#[tauri::command]
pub async fn logout(auth: tauri::State<'_, Auth>) -> Result<()> {
    let mut slot = auth.session.lock().await;
    clear()?;
    *slot = None;
    Ok(())
}
fn reply_target(room: &super::Buffer, id: &str) -> Result<uuid::Uuid> {
    let target = uuid::Uuid::parse_str(id).map_err(|_| "staleMessage")?;
    room.messages
        .iter()
        .any(|m| m.id == id && !m.filtered && !m.is_deleted)
        .then_some(target)
        .ok_or("staleMessage")
}
async fn publish(
    c: &Client,
    api: &str,
    access: &str,
    uid: u64,
    content: &str,
    reply: Option<uuid::Uuid>,
) -> Result<String> {
    if uid == 0 || content.trim().is_empty() || content.chars().count() > 500 {
        return Err("invalidMessage");
    }
    let mut body = json!({"content":content,"type":"user","broadcaster_user_id":uid});
    if let Some(id) = reply {
        body["reply_to_message_id"] = Value::String(id.to_string());
    }
    let r = c
        .post(format!("{api}/chat"))
        .bearer_auth(access)
        .json(&body)
        .send()
        .await
        .map_err(|_| "unknownSend")?;
    match r.status().as_u16() {
        401 => return Err("expired"),
        403 => return Err("forbidden"),
        429 => return Err("limited"),
        400 | 422 => return Err("rejected"),
        200..=299 => {}
        _ => return Err("unknownSend"),
    }
    let v: Value = r.json().await.map_err(|_| "unknownSend")?;
    if v["data"]["is_sent"] != true {
        return Err("rejected");
    }
    v["data"]["message_id"]
        .as_str()
        .map(String::from)
        .ok_or("unknownSend")
}
#[tauri::command]
pub async fn send_chat(
    name: String,
    reply_to_message_id: Option<String>,
    content: String,
    auth: tauri::State<'_, Auth>,
    state: tauri::State<'_, super::State>,
) -> Result<String> {
    let mut slot = auth.session.lock().await;
    let session = slot.as_mut().ok_or("expired")?;
    let c = client();
    renew(session, &c).await?;
    let (uid, reply) = {
        let rooms = state.rooms.lock().map_err(|_| "missing")?;
        let room = rooms.get(&name).ok_or("missing")?;
        let uid = room
            .channel
            .as_ref()
            .map(|c| c.user_id)
            .filter(|id| *id > 0)
            .ok_or("missing")?;
        let reply = reply_to_message_id
            .as_deref()
            .map(|id| reply_target(room, id))
            .transpose()?;
        (uid, reply)
    };
    let result = publish(&c, API, &session.access, uid, &content, reply).await;
    if result == Err("expired") {
        session.until = Instant::now()
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pkce_and_callback() {
        let state = random();
        let verifier = random();
        let url = authorize(false, "example", &state, &verifier);
        assert_eq!(url.host_str(), Some("id.kick.com"));
        let pairs = url
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(pairs["redirect_uri"], REDIRECT);
        assert_eq!(pairs["scope"], "user:read chat:write");
        assert_eq!(pairs["code_challenge_method"], "S256");
        assert_eq!(
            pairs["code_challenge"],
            URL_SAFE_NO_PAD.encode(Sha256::digest(verifier))
        );
        let req = format!(
            "GET /auth/callback?state={state}&code=abc%2B123 HTTP/1.1\r\nHost: localhost:47823\r\n\r\n"
        );
        assert!(parse_callback(&req, "other").is_none());
        assert!(parse_callback(&req.replace("localhost", "example.com"), &state).is_none());
        assert_eq!(parse_callback(&req, &state), Some(Ok("abc+123".into())));
        assert_eq!(
            parse_callback(&req.replace("code=", "error="), &state),
            Some(Err("denied"))
        );
    }
    #[tokio::test]
    async fn loopback() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let wait = tokio::spawn(callback(listener, "expected"));
        let c = Client::builder().no_proxy().build().unwrap();
        for (state, status) in [("wrong", 400), ("expected", 204)] {
            let r = c
                .get(format!(
                    "http://{addr}/auth/callback?state={state}&code=demo"
                ))
                .header("Host", "localhost:47823")
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), status)
        }
        assert_eq!(wait.await.unwrap().unwrap(), "demo")
    }
    async fn mock(status: u16, payload: Value) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut bytes = vec![];
            let mut buf = [0; 4096];
            loop {
                let n = s.read(&mut buf).await.unwrap();
                assert!(n > 0);
                bytes.extend_from_slice(&buf[..n]);
                if let Some((head, body)) = String::from_utf8_lossy(&bytes).split_once("\r\n\r\n") {
                    let len = head
                        .to_lowercase()
                        .lines()
                        .find_map(|s| s.strip_prefix("content-length: ")?.parse::<usize>().ok())
                        .unwrap_or(0);
                    if body.len() >= len {
                        break;
                    }
                }
            }
            let body = payload.to_string();
            s.write_all(format!("HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
            String::from_utf8(bytes).unwrap()
        });
        (base, task)
    }
    #[tokio::test]
    async fn exchange_refresh_and_profile() {
        let c = Client::builder().no_proxy().build().unwrap();
        let (url, req) = mock(
            200,
            json!({"access_token":"token","refresh_token":"old","expires_in":3600}),
        )
        .await;
        let cfg = Config {
            moderation: false,
            id: "demo".into(),
            secret: None,
            proxy: Some(url),
        };
        let s = exchange(&c, cfg, Some(("code", "verifier")), "")
            .await
            .unwrap();
        let request = req.await.unwrap();
        assert!(request.contains("code_verifier=verifier"));
        assert!(!request.contains("client_secret"));
        let (url, req) = mock(
            200,
            json!({"access_token":"second","refresh_token":"rotated"}),
        )
        .await;
        let mut cfg = s.saved.config;
        cfg.proxy = Some(url);
        let s = exchange(&c, cfg, None, &s.saved.refresh).await.unwrap();
        assert!(req.await.unwrap().contains("refresh_token=old"));
        assert_eq!(s.saved.refresh, "rotated");
        let (api, req) = mock(200, json!({"data":[{"name":"Viewer","user_id":11}]})).await;
        assert_eq!(
            identify(&c, &s.access, &api).await.unwrap(),
            ("Viewer".into(), 11)
        );
        assert!(req.await.unwrap().contains("Bearer second"));
    }
    #[tokio::test]
    async fn moderation_contract() {
        let c = Client::builder().no_proxy().build().unwrap();
        let target = Target {
            owner: 42,
            user: 71,
            message: uuid::Uuid::new_v4(),
        };
        let scopes = authorize(true, "id", "state", "verifier");
        assert!(
            scopes.query_pairs().any(|(k, v)| k == "scope"
                && v.contains("moderation:ban moderation:chat_message:manage"))
        );
        for action in [Action::Timeout, Action::Ban, Action::Unban, Action::Delete] {
            let req = Request {
                action,
                actor: "mod".into(),
                user: target.user,
                message: target.message.to_string(),
                minutes: 12,
                reason: "flood".into(),
            };
            let (url, received) = mock(200, json!({})).await;
            execute(&c, &url, "local-test", &target, &req)
                .await
                .unwrap();
            let raw = received.await.unwrap();
            let (head, body) = raw.split_once("\r\n\r\n").unwrap();
            assert!(head.contains("Bearer local-test"));
            if matches!(action, Action::Delete) {
                assert!(head.starts_with(&format!("DELETE /chat/{} ", target.message)));
                continue;
            }
            let verb = if matches!(action, Action::Unban) {
                "DELETE"
            } else {
                "POST"
            };
            assert!(head.starts_with(&format!("{verb} /moderation/bans ")));
            let v: Value = serde_json::from_str(body).unwrap();
            assert_eq!(v["user_id"], 71);
            assert_eq!(v["broadcaster_user_id"], 42);
            assert_eq!(
                v.get("duration").is_some(),
                matches!(action, Action::Timeout)
            );
            if matches!(action, Action::Timeout) {
                assert_eq!(v["duration"], 12)
            }
        }
        let mut req = Request {
            action: Action::Timeout,
            actor: "mod".into(),
            user: target.user,
            message: target.message.to_string(),
            minutes: 0,
            reason: String::new(),
        };
        assert_eq!(
            execute(&c, "http://127.0.0.1", "demo", &target, &req).await,
            Err("modInvalid")
        );
        req.minutes = 2;
        let (url, received) = mock(403, json!({})).await;
        assert_eq!(
            execute(&c, &url, "demo", &target, &req).await,
            Err("modForbidden")
        );
        received.await.unwrap();
    }
    #[tokio::test]
    async fn send_reply() {
        let id = "01a2b17c-8a70-7d25-a354-4478b57a2ae5";
        let mut room = crate::Buffer::default();
        assert!(reply_target(&room, id).is_err());
        room.add(
            serde_json::from_value(
                json!({"id":id,"sender":{"username":"A"},"created_at":"now","content":"parent"}),
            )
            .unwrap(),
        );
        let parent = reply_target(&room, id).unwrap();
        let (api, req) = mock(200, json!({"data":{"is_sent":true,"message_id":"reply"}})).await;
        let c = Client::builder().no_proxy().build().unwrap();
        assert_eq!(
            publish(&c, &api, "test", 42, "answer", Some(parent))
                .await
                .unwrap(),
            "reply"
        );
        let raw = req.await.unwrap();
        let body: Value = serde_json::from_str(raw.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(
            body,
            json!({"broadcaster_user_id":42,"type":"user","content":"answer","reply_to_message_id":id})
        );
        room.messages[0].filtered = true;
        assert!(reply_target(&room, id).is_err());
        room.messages[0].filtered = false;
        room.messages[0].is_deleted = true;
        assert!(reply_target(&room, id).is_err());
    }
    #[tokio::test]
    async fn delivery() {
        let c = Client::builder().no_proxy().build().unwrap();
        let (api, req) = mock(200, json!({"data":{"is_sent":true,"message_id":"msg"}})).await;
        assert_eq!(
            publish(&c, &api, "demo", 676, " merhaba 🎉 ", None)
                .await
                .unwrap(),
            "msg"
        );
        let r = req.await.unwrap();
        assert!(r.starts_with("POST /chat "));
        assert!(r.contains("Bearer demo"));
        let data: Value = serde_json::from_str(r.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(
            data,
            json!({"type":"user","content":" merhaba 🎉 ","broadcaster_user_id":676})
        );
        for (status, expected) in [
            (401, "expired"),
            (403, "forbidden"),
            (429, "limited"),
            (500, "unknownSend"),
            (200, "rejected"),
        ] {
            let (url, req) = mock(status, json!({"data":{"is_sent":false}})).await;
            assert_eq!(
                publish(&c, &url, "demo", 1, "x", None).await.unwrap_err(),
                expected
            );
            req.await.unwrap();
        }
        for msg in ["  ", &"🎉".repeat(501)] {
            assert_eq!(
                publish(&c, "", "", 1, msg, None).await.unwrap_err(),
                "invalidMessage"
            )
        }
    }
}

#[cfg(test)]
#[test]
fn temporary_windows_vault_roundtrip() {
    let name = format!("chatty-test-{}", uuid::Uuid::new_v4());
    let item = keyring::Entry::new("app.chatty.desktop.test", &name).unwrap();
    item.set_secret(b"synthetic-refresh").unwrap();
    let saved = item.get_secret();
    item.delete_credential().unwrap();
    assert_eq!(saved.unwrap(), b"synthetic-refresh");
    assert!(matches!(item.get_secret(), Err(keyring::Error::NoEntry)));
}

async fn renew(session: &mut Session, c: &Client) -> Result<()> {
    if Instant::now() >= session.until {
        let mut next = exchange(
            c,
            session.saved.config.clone(),
            None,
            &session.saved.refresh,
        )
        .await?;
        persist(&next.saved)?;
        next.uid = session.uid;
        next.name = session.name.clone();
        *session = next
    }
    Ok(())
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Delete,
    Timeout,
    Ban,
    Unban,
}

async fn role(state: &super::State, name: &str, s: &Session) -> Result<(&'static str, u64)> {
    let owner = state
        .rooms
        .lock()
        .map_err(|_| "missing")?
        .get(name)
        .and_then(|b| b.channel.as_ref())
        .map(|c| c.user_id)
        .filter(|n| *n > 0)
        .ok_or("missing")?;
    if owner == s.uid {
        return Ok(("broadcaster", owner));
    }
    let user = super::slug(&s.name)?;
    let v: Value = super::get(&state.client, format!("{name}/users/{user}")).await?;
    if v["id"] != s.uid {
        return Err("roleUnknown");
    }
    Ok((
        if v["is_moderator"] == true {
            "moderator"
        } else {
            "viewer"
        },
        owner,
    ))
}
#[tauri::command]
pub async fn channel_role(
    name: String,
    state: tauri::State<'_, super::State>,
    auth: tauri::State<'_, Auth>,
) -> Result<&'static str> {
    let guard = auth.session.lock().await;
    let s = guard.as_ref().ok_or("expired")?;
    if !s.saved.config.moderation {
        return Ok("viewer");
    }
    Ok(role(&state, &name, s).await?.0)
}
struct Target {
    owner: u64,
    user: u64,
    message: uuid::Uuid,
}
#[derive(Deserialize)]
pub struct Request {
    actor: String,
    user: u64,
    action: Action,
    message: String,
    minutes: u32,
    reason: String,
}
async fn execute(c: &Client, api: &str, token: &str, target: &Target, req: &Request) -> Result<()> {
    let mut data = json!({"broadcaster_user_id":target.owner,"user_id":target.user});
    let url = format!("{api}/moderation/bans");
    let request = match req.action {
        Action::Delete => c.delete(format!("{api}/chat/{}", target.message)),
        Action::Unban => c.delete(url).json(&data),
        Action::Timeout | Action::Ban => {
            if req.reason.chars().count() > 100 {
                return Err("modInvalid");
            }
            if !req.reason.trim().is_empty() {
                data["reason"] = json!(req.reason)
            }
            if matches!(req.action, Action::Timeout) {
                if !(1..=10080).contains(&req.minutes) {
                    return Err("modInvalid");
                }
                data["duration"] = json!(req.minutes)
            }
            c.post(url).json(&data)
        }
    };
    let res = request
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "modUncertain")?;
    match res.status().as_u16() {
        200..=299 => Ok(()),
        401 => Err("expired"),
        403 => Err("modForbidden"),
        429 => Err("limited"),
        400..=499 => Err("modRejected"),
        _ => Err("modUncertain"),
    }
}
#[tauri::command]
pub async fn moderate(
    name: String,
    request: Request,
    auth: tauri::State<'_, Auth>,
    state: tauri::State<'_, super::State>,
) -> Result<()> {
    let mut slot = auth.session.lock().await;
    let s = slot.as_mut().ok_or("expired")?;
    if !s.saved.config.moderation {
        return Err("modForbidden");
    }
    if request.actor != s.name {
        return Err("modForbidden");
    }
    let (access, owner) = role(&state, &name, s).await?;
    if access == "viewer" {
        return Err("modForbidden");
    }
    let user = {
        let rooms = state.rooms.lock().map_err(|_| "missing")?;
        let msg = rooms
            .get(&name)
            .and_then(|b| b.messages.iter().find(|m| m.id == request.message))
            .ok_or("staleMessage")?;
        if msg.sender.id != request.user
            || msg.filtered
            || (msg.is_deleted && matches!(request.action, Action::Delete))
        {
            return Err("staleMessage");
        }
        msg.sender.id
    };
    if user == 0 || user == owner || user == s.uid {
        return Err("modForbidden");
    }
    let target = Target {
        owner,
        user,
        message: uuid::Uuid::parse_str(&request.message).map_err(|_| "staleMessage")?,
    };
    let c = client();
    renew(s, &c).await?;
    execute(&c, API, &s.access, &target, &request).await?;
    if matches!(request.action, Action::Delete)
        && let Ok(mut rooms) = state.rooms.lock()
        && let Some(b) = rooms.get_mut(&name)
    {
        b.deleted(&request.message);
        b.refresh_all();
        if let Some(m) = b.messages.iter().find(|l| l.id == request.message) {
            state.archive.record(&name, std::slice::from_ref(m));
        }
    }
    Ok(())
}
