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
fn authorize(id: &str, state: &str, verifier: &str) -> Url {
    let mut u = Url::parse("https://id.kick.com/oauth/authorize").unwrap();
    u.query_pairs_mut().extend_pairs([
        ("client_id", id),
        ("redirect_uri", REDIRECT),
        ("response_type", "code"),
        ("scope", "user:read chat:write"),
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
        access,
        saved: Saved {
            config,
            refresh: refresh.into(),
        },
        until: Instant::now() + Duration::from_secs(ttl - 30),
        name: String::new(),
    })
}
async fn identify(c: &Client, access: &str, api: &str) -> Result<String> {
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
    v["data"][0]["name"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(String::from)
        .ok_or("authProfile")
}
async fn install(slot: &mut Option<Session>, mut s: Session) -> Result<String> {
    persist(&s.saved)?;
    let name = identify(&client(), &s.access, API).await?;
    s.name = name.clone();
    *slot = Some(s);
    Ok(name)
}
#[tauri::command]
pub async fn account(auth: tauri::State<'_, Auth>) -> Result<Status> {
    let mut slot = auth.session.lock().await;
    let cfg = managed()?;
    if slot.is_none() {
        match entry()?.get_secret() {
            Ok(raw) => {
                let saved: Saved = serde_json::from_slice(&raw).map_err(|_| "vault")?;
                if let Some(url) = &saved.config.proxy {
                    if cfg
                        .as_ref()
                        .is_none_or(|c| c.proxy.as_ref() != Some(url) || c.id != saved.config.id)
                        || saved.config.secret.is_some()
                    {
                        return Err("authConfig");
                    }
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
    if let Ok(mut guard) = auth.cancel.lock() {
        if let Some(tx) = guard.take() {
            let _ = tx.send(());
        }
    }
}
#[tauri::command]
pub async fn login(id: String, secret: String, auth: tauri::State<'_, Auth>) -> Result<String> {
    let mut slot = auth.session.try_lock().map_err(|_| "authBusy")?;
    if slot.is_some() {
        return Err("authBusy");
    }
    let config = match managed()? {
        Some(c) => c,
        None => {
            if id.trim().is_empty() || secret.trim().is_empty() {
                return Err("authConfig");
            }
            Config {
                id: id.trim().into(),
                secret: Some(secret.trim().into()),
                proxy: None,
            }
        }
    };
    let listener = TcpListener::bind("127.0.0.1:47823")
        .await
        .map_err(|_| "authPort")?;
    let verifier = random();
    let state = random();
    let (tx, rx) = tokio::sync::oneshot::channel();
    *auth.cancel.lock().map_err(|_| "authBusy")? = Some(tx);
    open::that_detached(authorize(&config.id, &state, &verifier).as_str())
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
async fn publish(c: &Client, api: &str, access: &str, uid: u64, content: &str) -> Result<String> {
    if uid == 0 || content.trim().is_empty() || content.chars().count() > 500 {
        return Err("invalidMessage");
    }
    let r = c
        .post(format!("{api}/chat"))
        .bearer_auth(access)
        .json(&json!({"content":content,"type":"user","broadcaster_user_id":uid}))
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
    content: String,
    auth: tauri::State<'_, Auth>,
    state: tauri::State<'_, super::State>,
) -> Result<String> {
    let uid = state
        .rooms
        .lock()
        .map_err(|_| "missing")?
        .get(&name)
        .and_then(|b| b.1.as_ref())
        .map(|c| c.user_id)
        .filter(|id| *id > 0)
        .ok_or("missing")?;
    let mut slot = auth.session.lock().await;
    let session = slot.as_mut().ok_or("expired")?;
    let c = client();
    if Instant::now() >= session.until {
        let mut next = exchange(
            &c,
            session.saved.config.clone(),
            None,
            &session.saved.refresh,
        )
        .await?;
        persist(&next.saved)?;
        next.name = session.name.clone();
        *session = next
    }
    let result = publish(&c, API, &session.access, uid, &content).await;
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
        let url = authorize("example", &state, &verifier);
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
        let (api, req) = mock(200, json!({"data":[{"name":"Viewer"}]})).await;
        assert_eq!(identify(&c, &s.access, &api).await.unwrap(), "Viewer");
        assert!(req.await.unwrap().contains("Bearer second"));
    }
    #[tokio::test]
    async fn delivery() {
        let c = Client::builder().no_proxy().build().unwrap();
        let (api, req) = mock(200, json!({"data":{"is_sent":true,"message_id":"msg"}})).await;
        assert_eq!(
            publish(&c, &api, "demo", 676, " merhaba 🎉 ")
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
                publish(&c, &url, "demo", 1, "x").await.unwrap_err(),
                expected
            );
            req.await.unwrap();
        }
        for msg in ["  ", &"🎉".repeat(501)] {
            assert_eq!(
                publish(&c, "", "", 1, msg).await.unwrap_err(),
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
