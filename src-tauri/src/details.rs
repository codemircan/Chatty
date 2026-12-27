use super::*;
use serde_json::{Value, json};

fn count(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

fn profile(v: &Value, id: u64) -> Result<Value, &'static str> {
    if id == 0 || v["id"].as_u64() != Some(id) {
        return Err("missing");
    }
    let badges: Vec<_> = v["badges_v2"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|b| b["name"].as_str())
        .take(40)
        .collect();
    Ok(json!({
    "avatar":v["profile_pic"].as_str(),"joined":v["created_at"].as_str(),
    "following":v["following_since"].as_str(),"months":count(&v["subscribed_for"]),
    "owner":v["is_channel_owner"]==true,"moderator":v["is_moderator"]==true,
    "staff":v["is_staff"]==true,"badges":badges
    }))
}
#[tauri::command]
pub async fn user_info(
    name: String,
    user: String,
    id: u64,
    state: tauri::State<'_, State>,
) -> Result<Value, &'static str> {
    let name = slug(&name)?;
    let user = slug(&user)?;
    let data: Value = get(&state.client, format!("{name}/users/{user}")).await?;
    profile(&data, id)
}

fn stream(v: &Value) -> Result<Value, &'static str> {
    let live = v.get("livestream").ok_or("format")?;
    if !live.is_object() && !live.is_null() {
        return Err("format");
    }
    let room = &v["chatroom"];
    Ok(json!({
    "live":live.is_object(),"title":live["session_title"].as_str(),
    "category":live["categories"][0]["name"].as_str().or_else(||live["category"]["name"].as_str()),
    "language":live["language"].as_str(),"viewers":count(&live["viewer_count"]),
    "started":live["start_time"].as_str().or_else(||live["created_at"].as_str()),
    "followers":count(&v["followers_count"]),"verified":v["verified"].is_object()||v["verified"]==true,
    "avatar":v["user"]["profile_pic"].as_str(),"bio":v["user"]["bio"].as_str(),
    "slow":room["slow_mode"]==true,"interval":count(&room["message_interval"]),
    "subscribers":room["subscribers_mode"]==true,"emotes":room["emotes_mode"]==true,
    "followersOnly":room["followers_mode"]==true
    }))
}
#[tauri::command]
pub async fn stream_info(
    name: String,
    state: tauri::State<'_, State>,
) -> Result<Value, &'static str> {
    let data: Value = get(&state.client, slug(&name)?).await?;
    stream(&data)
}
fn modes(room: &Value, viewer: &Value) -> Value {
    let ban = &viewer["banned"];
    let end = ban["expires_at"]
        .as_str()
        .or_else(|| ban["ends_at"].as_str())
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp_millis());
    json!({"followers":room["followers_mode"]==true,"minutes":count(&room["following_min_duration"]),
 "subscribers":room["subscribers_mode"]==true,"emotes":room["emotes_mode"]==true,
 "slow":if room["slow_mode"]==true {count(&room["message_interval"])}else{None},
 "exempt":viewer["is_channel_owner"]==true||viewer["is_moderator"]==true,
 "until":end,"banned":ban==true || ban["permanent"]==true})
}
#[tauri::command]
pub async fn chat_modes(
    name: String,
    user: String,
    state: tauri::State<'_, State>,
) -> Result<Value, &'static str> {
    let name = slug(&name)?;
    let user = slug(&user)?;
    let (channel, viewer) = tokio::join!(
        get::<Value>(&state.client, name.clone()),
        get::<Value>(&state.client, format!("{name}/users/{user}"))
    );
    let channel = channel?;
    let room = &channel["chatroom"];
    if !room.is_object() {
        return Err("format");
    }
    Ok(modes(room, &viewer.unwrap_or_default()))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identity_and_fields() {
        let data =
            json!({"id":42,"badges_v2":[{"name":"VIP"}],"is_moderator":true,"extra":"private"});
        assert!(profile(&data, 43).is_err());
        let p = profile(&data, 42).unwrap();
        assert_eq!(p["badges"][0], "VIP");
        assert_eq!(p["moderator"], true);
        assert!(p.get("extra").is_none());
    }
    #[tokio::test]
    #[ignore = "requires public Kick endpoints"]
    async fn public_details() {
        let client = kick_client();
        let channel: Value = get(&client, "xqc".into()).await.unwrap();
        let info = stream(&channel).unwrap();
        assert!(info["followers"].is_number());
        let user: Value = get(&client, "xqc/users/xqc".into()).await.unwrap();
        let public = profile(&user, channel["user_id"].as_u64().unwrap()).unwrap();
        assert!(public["joined"].is_string());
        if let Some(url) = public["avatar"].as_str() {
            assert!(media::allowed(url));
        }
    }
    #[test]
    fn restrictions() {
        let m = modes(
            &json!({"followers_mode":true,"following_min_duration":60,"slow_mode":true,"message_interval":10}),
            &json!({"banned":{"expires_at":"2027-01-01T00:00:00Z"}}),
        );
        assert_eq!(m["slow"], 10);
        assert_eq!(m["minutes"], 60);
        assert!(m["until"].is_number());
        assert!(modes(&Value::Null, &Value::Null)["until"].is_null());
    }
    #[test]
    fn stream_states() {
        assert!(stream(&json!({})).is_err());
        let off = stream(&json!({"livestream":null,"followers_count":"12"})).unwrap();
        assert_eq!(off["live"], false);
        assert_eq!(off["followers"], 12);
        assert!(off["viewers"].is_null());
        let on=stream(&json!({"livestream":{"viewer_count":0,"categories":[{"name":"Games"}]},"chatroom":{"slow_mode":true}})).unwrap();
        assert_eq!(on["category"], "Games");
        assert_eq!(on["viewers"], 0);
        assert_eq!(on["slow"], true);
    }
}
