use super::*;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicI64, Ordering};
use tokio::time::{Duration, Instant, timeout};
use tokio_tungstenite::{connect_async, tungstenite::Message};

type Result<T> = std::result::Result<T, &'static str>;
#[derive(Serialize, Clone)]
pub struct Update {
    // Omitted means unchanged. Explicit null removes a previous pin.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin: Option<Option<Box<pins::Pin>>>,
    pub status: &'static str,
    pub lines: Vec<Line>,
}

async fn post(client: &Client, path: &str, body: Value) -> Result<Value> {
    let r = client
        .post(format!("https://web.kick.com/api/v1/realtime/{path}"))
        .json(&body)
        .send()
        .await
        .map_err(|_| "network")?;
    match r.status().as_u16() {
        200 => r.json().await.map_err(|_| "format"),
        401 | 403 | 429 => Err("blocked"),
        _ => Err("network"),
    }
}
fn endpoint(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "wss"
            && u.host_str()
                .is_some_and(|h| h.ends_with(".platform.kick.com"))
            && u.path() == "/connection/websocket"
            && u.port().is_none()
            && u.username().is_empty()
            && u.password().is_none()
    })
}
fn publication(frame: &Value, topic: &str) -> Option<Line> {
    let p = &frame["push"];
    let envelope = &p["pub"]["data"];
    if p["channel"] != topic {
        return None;
    }
    if envelope["event"] == r"App\Events\MessageDeletedEvent" {
        let raw = &envelope["data"];
        let v: Value = match raw.as_str() {
            Some(s) => serde_json::from_str(s).ok()?,
            None => raw.clone(),
        };
        let id = v["message"]["id"]
            .as_str()
            .or_else(|| v["message_id"].as_str())?;
        return Some(Line {
            reply: None,
            id: id.into(),
            is_deleted: true,
            filtered: false,
            ignored: false,
            regex_hit: false,
            content: String::new(),
            created_at: String::new(),
            parts: vec![],
            sender: Sender {
                id: 0,
                username: String::new(),
                identity: None,
            },
        });
    }
    if envelope["event"] != r"App\Events\ChatMessageEvent" {
        return None;
    }
    let data = &envelope["data"];
    match data.as_str() {
        Some(s) => serde_json::from_str(s).ok(),
        None => serde_json::from_value(data.clone()).ok(),
    }
}
fn long_gap(last: std::time::SystemTime, now: std::time::SystemTime) -> bool {
    now.duration_since(last)
        .is_ok_and(|d| d >= Duration::from_secs(12))
}
// Windows can pause monotonic timers during sleep. Check wall time independently of socket traffic.
pub async fn wake() {
    let mut last = std::time::SystemTime::now();
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let now = std::time::SystemTime::now();
        if long_gap(last, now) {
            return;
        }
        last = now;
    }
}
async fn recover(client: &Client, channel: u64) -> Update {
    // Subscribe first. The socket buffers messages while we read one bounded history page.
    let page = timeout(
        Duration::from_secs(5),
        get::<History>(client, format!("{channel}/messages")),
    )
    .await;
    match page {
        Ok(Ok(page)) => Update {
            status: "recovered",
            pin: Some(pins::parse(&page.data.pinned_message)),
            lines: page.data.messages,
        },
        _ => Update {
            status: "historyFailed",
            pin: None,
            lines: vec![],
        },
    }
}
pub async fn session(
    client: &Client,
    channel: u64,
    room: u64,
    reconnect: bool,
    last_frame: &AtomicI64,
    mut emit: impl FnMut(Update) -> bool,
) -> Result<()> {
    let id = uuid::Uuid::new_v4().to_string();
    let routing=post(client,&format!("channels/{channel}/chat/connection"),json!({"client":{"id":id,"type":"web"},"capabilities":{"accepted_providers":[{"provider":"centrifugo"}]}})).await?;
    let conn = &routing["data"]["connections"][0];
    let url = conn["credentials"]["url"]
        .as_str()
        .filter(|s| endpoint(s))
        .ok_or("format")?;
    if conn["provider"] != "centrifugo" {
        return Err("format");
    }
    let auth = post(client, "auth/connection", json!({"client_id":id})).await?;
    let token = auth["data"]["token"].as_str().ok_or("format")?;
    let (mut ws, _) = timeout(Duration::from_secs(12), connect_async(url))
        .await
        .map_err(|_| "network")?
        .map_err(|_| "network")?;
    let topic = format!("chatrooms.{room}.v2");
    ws.send(Message::text(
        json!({"id":1,"connect":{"token":token,"name":"chatty"}}).to_string(),
    ))
    .await
    .map_err(|_| "network")?;
    let mut subscribed = false;
    let mut pending = Vec::new();
    let mut deadline = Instant::now() + Duration::from_secs(12);
    let mut flush = Instant::now();
    loop {
        tokio::select! {
        biased;
        _=tokio::time::sleep_until(deadline)=>return Err("network"),
        _=tokio::time::sleep_until(flush),if !pending.is_empty()=>{
        if !emit(Update{status:"live",pin:None,lines:std::mem::take(&mut pending)}){return Ok(())}
        }
        msg=ws.next()=>{
        // Transport activity includes heartbeat frames even when nobody is chatting.
        if matches!(&msg, Some(Ok(Message::Text(_) | Message::Ping(_) | Message::Pong(_)))) {
            last_frame.store(chrono::Utc::now().timestamp_millis(),Ordering::Relaxed);
            if subscribed {deadline=Instant::now()+Duration::from_secs(60);}
        }
        let text=match msg{
        Some(Ok(Message::Text(t)))=>t,
        Some(Ok(Message::Ping(_)))=>{ws.flush().await.map_err(|_|"network")?;continue}
        Some(Ok(Message::Pong(_)))=>continue,
        _=>return Err("network")
        };
        for raw in text.lines(){
        let f:Value=serde_json::from_str(raw).map_err(|_|"format")?;
        if f.get("error").is_some()||f["push"].get("disconnect").is_some()||f["push"].get("unsubscribe").is_some(){return Err("network")}
        if f.as_object().is_some_and(|obj|obj.is_empty()){
        ws.send(Message::text("{}")).await.map_err(|_|"network")?;
        }else if f["id"]==1 && f["connect"].is_object(){
        ws.send(Message::text(json!({"id":2,"subscribe":{"channel":topic,"flag":1}}).to_string())).await.map_err(|_|"network")?;
        }else if f["id"]==2 && f["subscribe"].is_object(){
        subscribed=true; deadline=Instant::now()+Duration::from_secs(60);
        if reconnect && !emit(recover(client,channel).await){return Ok(())}
        if !emit(Update{status:"live",pin:None,lines:vec![]}){return Ok(())}
        }else if subscribed && let Some(pin)=pins::event(&f,&topic){
        if !pending.is_empty() && !emit(Update{status:"live",pin:None,lines:std::mem::take(&mut pending)}){return Ok(())}
        if !emit(Update{status:"live",pin:Some(pin),lines:vec![]}){return Ok(())}
        }else if subscribed && let Some(line)=publication(&f,&topic){
        if pending.is_empty(){flush=Instant::now()+Duration::from_millis(50)}
        pending.push(line);
        if pending.len()>=1000 && !emit(Update{status:"live",pin:None,lines:std::mem::take(&mut pending)}){return Ok(())}
        }
        }
        }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sleep_gap_detection() {
        let t = std::time::SystemTime::now();
        assert!(!long_gap(t, t + Duration::from_secs(3)));
        assert!(!long_gap(t, t - Duration::from_secs(30)));
        assert!(long_gap(t, t + Duration::from_secs(30)));
    }
    #[test]
    fn restrict_host() {
        assert!(endpoint(
            "wss://realtime.us-west-2.platform.kick.com/connection/websocket"
        ));
        assert!(!endpoint(
            "wss://platform.kick.com.example.org/connection/websocket"
        ));
    }
    #[tokio::test]
    #[ignore]
    async fn kick_reconnect() {
        let client = kick_client();
        let name = std::env::var("CHATTY_TEST_CHANNEL").unwrap_or("levo".into());
        let (channel, mut page, _) = fetch(&client, &name).await.unwrap();
        assert!(page.len() > 2);
        let missing = page.pop().unwrap();
        let mut b = Buffer::default();
        for line in page {
            b.add(line)
        }
        let mut acknowledged = false;
        timeout(
            Duration::from_secs(30),
            session(
                &client,
                channel.id,
                channel.chatroom.id,
                true,
                &AtomicI64::new(0),
                |u| match u.status {
                    "recovered" => {
                        b.recover(u.lines);
                        true
                    }
                    "live" => {
                        acknowledged = true;
                        false
                    }
                    _ => false,
                },
            ),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(acknowledged);
        assert_eq!(b.messages.iter().filter(|m| m.id == missing.id).count(), 1);
        assert_eq!(b.health.recovery, "overlap");
    }
    #[tokio::test]
    #[ignore]
    async fn kick_live() {
        let client = Client::builder()
            .user_agent(concat!("Chatty/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap();
        let slug = std::env::var("CHATTY_TEST_CHANNEL").unwrap_or("blonderabbit".into());
        let c: Channel = get(&client, slug).await.unwrap();
        let mut ack = false;
        let mut received = 0;
        let pulse = AtomicI64::new(0);
        timeout(
            Duration::from_secs(45),
            session(&client, c.id, c.chatroom.id, false, &pulse, |update| {
                assert!(pulse.load(Ordering::Relaxed) > 0);
                if update.lines.is_empty() {
                    ack = true;
                    println!("subscription confirmed");
                    return true;
                }
                assert!(ack);
                received += update.lines.len();
                println!("received {received} messages");
                received < 3
            }),
        )
        .await
        .expect("no live messages within 45 seconds")
        .unwrap();
        assert!(received >= 3);
    }
}

#[test]
fn deletion_event() {
    let event = json!({"push":{"channel":"chatrooms.42.v2","pub":{"data":{"event":r"App\Events\MessageDeletedEvent","data":{"message":{"id":"abc"}}}}}});
    let line = publication(&event, "chatrooms.42.v2").unwrap();
    assert_eq!(line.id, "abc");
    assert!(line.is_deleted);
    assert!(publication(&event, "chatrooms.1.v2").is_none());
}

#[test]
fn incoming_reply() {
    let meta = json!({"original_message":{"id":"01a2b17c-8a70-7d25-a354-4478b57a2ae5","content":"hidden text"},"original_sender":{"username":"Alice"}});
    for metadata in [
        meta.clone(),
        json!(meta.to_string()),
        json!("invalid"),
        Value::Null,
    ] {
        let data = json!({"id":"child","content":"OK","created_at":"today","sender":{"username":"Bob"},"metadata":metadata});
        let frame = json!({"push":{"channel":"room","pub":{"data":{"event":r"App\Events\ChatMessageEvent","data":data}}}});
        let line = publication(&frame, "room").unwrap();
        let out = serde_json::to_value(line).unwrap();
        if metadata.is_object() || metadata == json!(meta.to_string()) {
            assert_eq!(out["reply"]["username"], "Alice");
            assert_eq!(out["reply"]["id"], meta["original_message"]["id"]);
        } else {
            assert!(out.get("reply").is_none())
        }
        assert!(!out.to_string().contains("hidden text"));
    }
}
