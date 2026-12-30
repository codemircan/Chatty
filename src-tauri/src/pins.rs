use super::*;
use serde_json::Value;

#[derive(Clone, Serialize)]
pub struct Pin {
    pub message: Line,
    pinned_by: Option<String>,
}

// A pin can refer to a message older than the chat buffer. Keep only one
// independent copy per room and never insert it into chat or the archive.
pub fn parse(value: &Value) -> Option<Box<Pin>> {
    let pin = value
        .get("pinned_message")
        .or_else(|| value.get("pinnedMessage"))
        .unwrap_or(value);
    let raw = pin.get("message").unwrap_or(pin);
    let message: Line = serde_json::from_value(raw.clone()).ok()?;
    if message.id.is_empty() || message.is_deleted || message.sender.username.is_empty() {
        return None;
    }
    let by = pin
        .get("pinned_by")
        .or_else(|| pin.get("pinnedBy"))
        .or_else(|| value.get("pinned_by"));
    let pinned_by = by
        .and_then(|u| u["username"].as_str().or_else(|| u.as_str()))
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(str::to_owned);
    Some(Box::new(Pin { message, pinned_by }))
}

pub fn event(frame: &Value, topic: &str) -> Option<Option<Box<Pin>>> {
    let push = &frame["push"];
    if push["channel"] != topic {
        return None;
    }
    let envelope = &push["pub"]["data"];
    match envelope["event"].as_str()? {
        r"App\Events\PinnedMessageDeletedEvent" => Some(None),
        r"App\Events\PinnedMessageCreatedEvent" => {
            let data = &envelope["data"];
            let decoded;
            let value = if let Some(raw) = data.as_str() {
                decoded = serde_json::from_str(raw).ok()?;
                &decoded
            } else {
                data
            };
            parse(value).map(Some)
        }
        _ => None,
    }
}

impl Buffer {
    pub fn set_pin(&mut self, pin: Option<Box<Pin>>) {
        self.pin_revision = self.pin_revision.wrapping_add(1);
        self.pinned = pin.filter(|p| {
            !self
                .messages
                .iter()
                .any(|m| m.id == p.message.id && m.is_deleted)
        });
    }
    pub fn visible_pin(&self) -> Option<Box<Pin>> {
        let mut p = self.pinned.clone()?;
        self.tools.apply(&mut p.message);
        if p.message.filtered || p.message.is_deleted || p.message.ignored {
            return None;
        }
        self.catalog.decorate(&mut p.message);
        Some(p)
    }
    pub fn publish_pin(&mut self) {
        if self.views.empty() {
            return;
        }
        self.views.publish(&live::Update {
            status: self.views.status.unwrap_or("connecting"),
            lines: vec![],
            pin: Some(self.visible_pin()),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        json!({"message":{"id":"a","content":"hello [emote:282882:Test]","sender":{"username":"viewer"},"created_at":"2026-12-29T11:10:36Z"},"duration":0,"pinned_by":{"username":"moderator"}})
    }

    #[test]
    fn history_and_live_pin_shapes() {
        let history: History =
            serde_json::from_value(json!({"data":{"messages":[],"pinned_message":fixture()}}))
                .unwrap();
        let p = parse(&history.data.pinned_message).unwrap();
        assert_eq!(p.pinned_by.as_deref(), Some("moderator"));
        assert_eq!(p.message.sender.username, "viewer");
        let frame = |name: &str, data: Value| json!({"push":{"channel":"chatrooms.1.v2","pub":{"data":{"event":name,"data":data}}}});
        for data in [
            fixture(),
            json!(fixture().to_string()),
            json!({"pinnedMessage":fixture()}),
        ] {
            let f = frame(r"App\Events\PinnedMessageCreatedEvent", data);
            assert!(event(&f, "other").is_none());
            assert_eq!(
                event(&f, "chatrooms.1.v2").unwrap().unwrap().message.id,
                "a"
            );
        }
        assert!(
            event(
                &frame(r"App\Events\PinnedMessageDeletedEvent", Value::Null),
                "chatrooms.1.v2"
            )
            .unwrap()
            .is_none()
        );
        assert!(
            event(
                &frame(r"App\Events\PinnedMessageCreatedEvent", json!("invalid")),
                "chatrooms.1.v2"
            )
            .is_none()
        );
    }

    #[test]
    fn pin_outside_buffer_respects_moderation() {
        let mut room = Buffer::default();
        room.set_pin(parse(&fixture()));
        assert!(room.messages.is_empty());
        assert!(!room.visible_pin().unwrap().message.parts.is_empty());
        room.tools
            .restore(studio::Rules::new("".into(), "viewer".into()).unwrap());
        assert!(room.visible_pin().is_none());
        room.tools.restore(Default::default());
        room.deleted("other");
        assert!(room.visible_pin().is_some());
        room.deleted("a");
        assert!(room.visible_pin().is_none());
        let mut update = live::Update {
            status: "live",
            lines: vec![],
            pin: None,
        };
        assert!(serde_json::to_value(&update).unwrap().get("pin").is_none());
        update.pin = Some(None);
        assert_eq!(
            serde_json::to_value(update).unwrap().get("pin"),
            Some(&Value::Null)
        );
    }

    #[tokio::test]
    #[ignore = "requires a Kick channel with a currently pinned message"]
    async fn live_history_pin() {
        let name = std::env::var("CHATTY_TEST_CHANNEL").expect("select a channel with a pin");
        let (channel, _, pin) = fetch(&kick_client(), &name).await.unwrap();
        let mut b = Buffer {
            channel: Some(channel),
            ..Default::default()
        };
        b.set_pin(pin);
        let pin = b.visible_pin().expect("no current pin");
        assert!(!pin.message.content.is_empty());
        assert!(pin.pinned_by.is_some());
    }
}
