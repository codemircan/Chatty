use super::*;
use serde_json::{Value, json};
use std::{
    sync::{Arc, LazyLock},
    time::Duration,
};
use tokio::sync::OnceCell;

#[derive(Clone, Serialize)]
pub struct Part {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub overlay: bool,
    pub text: String,
    pub url: Option<String>,
    pub source: &'static str,
}
#[derive(Default, Clone, Deserialize, Serialize)]
pub struct Identity {
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    badges_v2: Vec<Badge>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Badge {
    name: String,
    image_url: Option<String>,
    selected: Option<bool>,
}
type Codes = HashMap<String, (&'static str, String, bool)>;
#[derive(Default, Clone)]
pub struct Catalog {
    global: Arc<Codes>,
    local: Codes,
}
static GLOBAL: OnceCell<Arc<Codes>> = OnceCell::const_new();
static TOKENS: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"\[emote:([0-9]{1,20})(?::([^\]\r\n]{1,128}))?\]|[^\s\[]+|\[").unwrap()
});

async fn json_get<T: serde::de::DeserializeOwned + Default>(c: &Client, url: &str) -> T {
    let Ok(res) = c.get(url).timeout(Duration::from_secs(5)).send().await else {
        return T::default();
    };
    if !res.status().is_success() {
        return T::default();
    }
    res.json().await.unwrap_or_default()
}
fn insert(map: &mut Codes, source: &'static str, name: &Value, url: String) {
    if let Some(n) = name.as_str().filter(|n| !n.is_empty() && n.len() <= 128)
        && crate::media::allowed(&url)
    {
        map.insert(n.into(), (source, url, false));
    }
}
// Ignore owner profiles, image variants and other large metadata while parsing.
#[derive(Default, Deserialize)]
struct SevenUser {
    emote_set: Option<SevenSet>,
}
#[derive(Default, Deserialize)]
struct SevenSet {
    #[serde(default)]
    emotes: Vec<SevenEmote>,
}
#[derive(Deserialize)]
struct SevenEmote {
    name: Option<String>,
    flags: Option<u64>,
    data: Option<SevenData>,
}
#[derive(Deserialize)]
struct SevenData {
    flags: Option<u64>,
    host: Option<SevenHost>,
}
#[derive(Deserialize)]
struct SevenHost {
    url: Option<String>,
}
fn seven(map: &mut Codes, set: SevenSet) {
    for e in set.emotes {
        let (Some(name), Some(data)) = (e.name, e.data) else {
            continue;
        };
        let Some(host) = data.host.and_then(|h| h.url) else {
            continue;
        };
        let url = format!("https:{host}/2x.webp");
        if !name.is_empty() && name.len() <= 128 && crate::media::allowed(&url) {
            let overlay = e.flags.unwrap_or(0) & 1 != 0 || data.flags.unwrap_or(0) & 256 != 0;
            map.insert(name, ("7TV", url, overlay));
        }
    }
}
async fn globals(c: &Client) -> Codes {
    let (tv, bttv, ffz) = tokio::join!(
        json_get(c, "https://7tv.io/v3/emote-sets/global"),
        json_get::<Value>(c, "https://api.betterttv.net/3/cached/emotes/global"),
        json_get::<Value>(c, "https://api.frankerfacez.com/v1/set/global")
    );
    let mut map = Codes::new();
    for id in ffz["default_sets"].as_array().into_iter().flatten() {
        for e in ffz["sets"][id.to_string()]["emoticons"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(url) = [
                &e["animated"]["2"],
                &e["animated"]["1"],
                &e["urls"]["2"],
                &e["urls"]["1"],
            ]
            .into_iter()
            .find_map(Value::as_str)
            {
                insert(&mut map, "FFZ", &e["name"], url.to_string());
            }
        }
    }
    for e in bttv.as_array().into_iter().flatten() {
        if let Some(id) = e["id"].as_str() {
            insert(
                &mut map,
                "BTTV",
                &e["code"],
                format!("https://cdn.betterttv.net/emote/{id}/2x"),
            )
        }
    }
    seven(&mut map, tv);
    map
}
pub async fn load(c: &Client, user: u64) -> Catalog {
    let url = format!("https://7tv.io/v3/users/kick/{user}");
    let (global, tv) = tokio::join!(
        GLOBAL.get_or_init(|| async { Arc::new(globals(c).await) }),
        json_get::<SevenUser>(c, &url)
    );
    let mut local = Codes::new();
    if let Some(set) = tv.emote_set {
        seven(&mut local, set);
    }
    Catalog {
        global: global.clone(),
        local,
    }
}
impl Catalog {
    pub fn global_only() -> Self {
        Self {
            global: GLOBAL.get().cloned().unwrap_or_default(),
            local: Codes::default(),
        }
    }
    pub fn decorate(&self, line: &mut Line) {
        if let Some(identity) = &mut line.sender.identity {
            identity.badges_v2.retain(|b| {
                b.selected != Some(false)
                    && b.image_url.as_deref().is_some_and(crate::media::allowed)
            });
            identity.badges_v2.truncate(6);
            identity.color = identity.color.take().filter(|c| {
                c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
            });
        }
        line.parts = self.parts(&line.content);
    }
    pub fn parts(&self, s: &str) -> Vec<Part> {
        if !s.contains("[emote:")
            && !s
                .split_whitespace()
                .any(|word| self.local.contains_key(word) || self.global.contains_key(word))
        {
            return Vec::new();
        }
        let mut start = 0;
        let mut parts = Vec::new();
        for cap in TOKENS.captures_iter(s) {
            let m = cap.get(0).unwrap();
            let (source, url, text, overlay) = if let Some(id) = cap.get(1) {
                (
                    "Kick",
                    format!("https://files.kick.com/emotes/{}/fullsize", id.as_str()),
                    cap.get(2).map_or_else(
                        || format!("Emote {}", id.as_str()),
                        |name| name.as_str().to_owned(),
                    ),
                    false,
                )
            } else if (m.start() == 0 || s[..m.start()].ends_with(char::is_whitespace))
                && (m.end() == s.len() || s[m.end()..].starts_with(char::is_whitespace))
                && let Some((source, url, overlay)) = self
                    .local
                    .get(m.as_str())
                    .or_else(|| self.global.get(m.as_str()))
            {
                (*source, url.clone(), m.as_str().to_string(), *overlay)
            } else {
                continue;
            };
            if start < m.start() {
                parts.push(Part {
                    text: s[start..m.start()].into(),
                    url: None,
                    overlay: false,
                    source: "",
                })
            }
            parts.push(Part {
                text,
                url: Some(url),
                overlay,
                source,
            });
            start = m.end();
            if parts.len() >= 160 {
                break;
            }
        }
        if start > 0 && start < s.len() {
            parts.push(Part {
                text: s[start..].into(),
                url: None,
                overlay: false,
                source: "",
            })
        }
        parts
    }
}

fn kick_items(data: &Value) -> Vec<Value> {
    let mut items = Vec::new();
    for group in data.as_array().into_iter().flatten() {
        for e in group["emotes"].as_array().into_iter().flatten() {
            let (Some(id), Some(name)) = (e["id"].as_u64(), e["name"].as_str()) else {
                continue;
            };
            if name.is_empty()
                || name.len() > 128
                || name.chars().any(|c| c.is_control() || c == '[' || c == ']')
            {
                continue;
            }
            items.push(json!({"name":name,"source":"Kick","channel":e["channel_id"].is_number(),"sub":e["subscribers_only"]==true,"code":format!("[emote:{id}:{name}]"),"url":format!("https://files.kick.com/emotes/{id}/fullsize")}));
        }
    }
    items
}
#[tauri::command]
pub async fn picker_items(
    name: String,
    state: tauri::State<'_, State>,
) -> Result<Vec<Value>, &'static str> {
    let name = slug(&name)?;
    let data = json_get(&state.client, &format!("https://kick.com/emotes/{name}")).await;
    let mut items = kick_items(&data);
    let rooms = state.rooms.lock().map_err(|_| "network")?;
    let cat = &rooms.get(&name).ok_or("missing")?.catalog;
    for (n, (source, url, overlay)) in cat.local.iter().chain(
        cat.global
            .iter()
            .filter(|(n, _)| !cat.local.contains_key(*n)),
    ) {
        if n.starts_with(['/', '!']) || n.contains(char::is_whitespace) {
            continue;
        }
        items.push(json!({"name":n,"source":source,"code":n,"url":url,"channel":cat.local.contains_key(n),"overlay":overlay}));
    }
    Ok(items)
}
static PAINTS: OnceCell<HashMap<String, String>> = OnceCell::const_new();
async fn gql(c: &Client, query: String) -> Result<Value, ()> {
    c.post("https://7tv.io/v3/gql")
        .json(&json!({"query":query}))
        .send()
        .await
        .map_err(|_| ())?
        .error_for_status()
        .map_err(|_| ())?
        .json()
        .await
        .map_err(|_| ())
}
fn paint(p: &Value) -> Option<String> {
    if p["function"] == "URL" {
        return p["image_url"]
            .as_str()
            .filter(|s| crate::media::allowed(s))
            .map(String::from);
    }
    let mut colors = vec![];
    for s in p["stops"].as_array()?.iter().take(32) {
        colors.push(format!(
            "#{:08x} {}%",
            s["color"].as_i64()? as u32,
            s["at"].as_f64()?.clamp(0., 1.) * 100.
        ));
    }
    if colors.len() < 2 {
        return None;
    }
    let kind = if p["function"] == "RADIAL_GRADIENT" {
        "radial-gradient(circle".to_string()
    } else {
        format!("linear-gradient({}deg", p["angle"].as_i64().unwrap_or(0))
    };
    Some(format!("{kind},{})", colors.join(",")))
}
async fn paints(c: &Client) -> Result<HashMap<String, String>, ()> {
    let v = gql(
        c,
        "{cosmetics{paints{id function image_url angle stops{at color}}}}".into(),
    )
    .await?;
    Ok(v["data"]["cosmetics"]["paints"]
        .as_array()
        .ok_or(())?
        .iter()
        .filter_map(|p| Some((p["id"].as_str()?.into(), paint(p)?)))
        .collect())
}
pub async fn profiles(c: &Client, ids: Vec<u64>) -> Result<Value, ()> {
    if ids.is_empty() || ids.len() > 20 {
        return Err(());
    }
    let fields = ids
        .iter()
        .map(|id| {
            format!(
                r#"u{id}:userByConnection(platform:KICK,id:"{id}"){{style{{paint_id badge_id}}}}"#
            )
        })
        .collect::<Vec<_>>()
        .join(" ");
    let (styles, palette) = tokio::try_join!(
        gql(c, format!("{{{fields}}}")),
        PAINTS.get_or_try_init(|| paints(c))
    )?;
    let mut result = json!({});
    for id in ids {
        let s = &styles["data"][format!("u{id}")]["style"];
        let badge = s["badge_id"]
            .as_str()
            .map(|b| format!("https://cdn.7tv.app/badge/{b}/2x.webp"));
        let paint = s["paint_id"].as_str().and_then(|key| palette.get(key));
        result[id.to_string()] = json!({"badge":badge,"paint":paint});
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn line(content: &str) -> Line {
        serde_json::from_value(
            json!({"id":"1","created_at":"","content":content,"sender":{"username":"demo"}}),
        )
        .unwrap()
    }
    #[test]
    fn id_only_kick_emote() {
        let mut l = line("hi [emote:282882][emote:123:wave]!");
        Catalog::default().decorate(&mut l);
        assert_eq!(
            l.parts[1].url.as_deref(),
            Some("https://files.kick.com/emotes/282882/fullsize")
        );
        assert_eq!(l.parts[1].text, "Emote 282882");
        assert_eq!(l.parts[2].text, "wave");
        assert_eq!(l.parts[3].text, "!");
    }

    #[test]
    fn picker_and_overlay() {
        let items = kick_items(
            &json!([{"emotes":[{"id":77,"name":"Wave","channel_id":1,"subscribers_only":true},{"id":1,"name":"]bad"}]}]),
        );
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["code"], "[emote:77:Wave]");
        assert_eq!(items[0]["sub"], true);
        let mut cat = Catalog::default();
        seven(
            &mut cat.local,
            serde_json::from_value(json!({"emotes":[{"name":"hat","flags":1,"data":{"host":{"url":"//cdn.7tv.app/emote/a"}}}]})).unwrap(),
        );
        assert!(cat.parts("hat")[0].overlay);
    }
    #[test]
    fn tokenize() {
        let mut cat = Catalog::default();
        cat.local
            .insert("Hey".into(), ("7TV", "test".into(), false));
        let mut l = line("🎉[emote:123:wave][emote:34:ok] Hey Hey! someHey");
        cat.decorate(&mut l);
        assert_eq!(l.parts.iter().filter(|p| p.url.is_some()).count(), 3);
        assert_eq!(l.parts.last().unwrap().text, " Hey! someHey");
        assert!(!crate::media::allowed("https://cdn.7tv.app.fake/emote/a"));
        assert!(!crate::media::allowed("http://localhost/emote/a"));
    }
    #[test]
    fn gradient() {
        assert_eq!(paint(&json!({"function":"LINEAR_GRADIENT","angle":60,"stops":[{"at":0,"color":-1},{"at":1,"color":255}]})).unwrap(),"linear-gradient(60deg,#ffffffff 0%,#000000ff 100%)");
    }
    #[tokio::test]
    #[ignore]
    async fn provider_assets() {
        let client = Client::builder()
            .user_agent(concat!("Chatty/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap();
        let items = kick_items(&json_get(&client, "https://kick.com/emotes/levo").await);
        assert!(items.iter().any(|e| e["channel"] == true));
        let cat = load(&client, 676).await;
        println!("channel {}", cat.local.len());
        let mut urls = vec![(
            "Kick",
            "https://files.kick.com/emotes/5747912/fullsize".to_string(),
        )];
        for provider in ["7TV", "BTTV", "FFZ"] {
            let mut entries: Vec<_> = cat
                .global
                .values()
                .filter(|(p, _, _)| *p == provider)
                .collect();
            println!("{provider} {}", entries.len());
            entries.sort();
            urls.push((provider, entries[0].1.clone()));
        }
        assert!(!cat.local.is_empty());
        let profile = profiles(&client, vec![676, 1]).await.unwrap();
        assert!(profile["676"]["paint"].is_string());
        urls.push(("badge", profile["676"]["badge"].as_str().unwrap().into()));
        if let Some(p) = profile["676"]["paint"]
            .as_str()
            .filter(|s| s.starts_with("https"))
        {
            urls.push(("paint", p.into()))
        }
        let cache = crate::media::Cache::default();
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        for (provider, url) in urls {
            let b = cache
                .read(dir.clone(), url.clone())
                .await
                .unwrap_or_else(|_| panic!("{provider} failed {url}"));
            println!("{provider} {} bytes", b.len());
            assert_eq!(cache.read(dir.clone(), url.clone()).await.unwrap(), b);
            assert_eq!(
                crate::media::Cache::default()
                    .read(dir.clone(), url)
                    .await
                    .unwrap(),
                b
            )
        }
        for f in std::fs::read_dir(&dir).unwrap() {
            std::fs::remove_file(f.unwrap().path()).unwrap()
        }
        std::fs::remove_dir(dir).unwrap();
    }
}
