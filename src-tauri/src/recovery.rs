use super::*;
use chrono::DateTime;

#[derive(Clone, Serialize)]
pub struct Health {
    #[serde(skip)]
    pub last_frame: std::sync::Arc<std::sync::atomic::AtomicI64>,
    pub disconnects: u64,
    pub recovered: u64,
    pub last_error: Option<&'static str>,
    pub last_event: Option<i64>,
    pub recovery: &'static str,
    #[serde(skip)]
    opened: i64,
}
impl Default for Health {
    fn default() -> Self {
        Self {
            last_frame: Default::default(),
            disconnects: 0,
            recovered: 0,
            last_error: None,
            last_event: None,
            recovery: "none",
            opened: chrono::Utc::now().timestamp_millis(),
        }
    }
}
#[derive(Serialize)]
pub struct Diagnostic {
    name: String,
    status: &'static str,
    buffered: usize,
    last_frame: i64,
    #[serde(flatten)]
    health: Health,
}
#[tauri::command]
pub fn diagnostics(state: tauri::State<State>) -> Result<Vec<Diagnostic>, ()> {
    let rooms = state.rooms.lock().map_err(|_| ())?;
    let mut rows: Vec<_> = rooms
        .iter()
        .map(|(name, b)| Diagnostic {
            name: name.clone(),
            status: b.views.status.unwrap_or("connecting"),
            buffered: b.messages.len(),
            last_frame: b
                .health
                .last_frame
                .load(std::sync::atomic::Ordering::Relaxed),
            health: b.health.clone(),
        })
        .collect();
    rows.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(rows)
}

fn timestamp(line: &Line) -> Option<i64> {
    DateTime::parse_from_rfc3339(&line.created_at)
        .ok()
        .map(|dt| dt.timestamp_millis())
}
impl Buffer {
    pub fn recover(&mut self, mut page: Vec<Line>) -> Vec<Line> {
        let watermark = self
            .messages
            .iter()
            .rev()
            .find_map(timestamp)
            .unwrap_or(self.health.opened);
        let overlap = page.iter().any(|m| self.ids.contains(&m.id));
        self.health.recovery = if overlap { "overlap" } else { "unverified" };
        page.sort_by_key(timestamp);
        let mut fresh = vec![];
        for mut line in page {
            if line.is_deleted {
                self.deleted(&line.id);
                fresh.push(line);
                continue;
            }
            if self.ids.contains(&line.id) || timestamp(&line).is_none_or(|at| at < watermark) {
                continue;
            }
            self.catalog.decorate(&mut line);
            self.tools.apply(&mut line);
            self.add(line.clone());
            self.health.recovered += 1;
            fresh.push(line);
        }
        fresh
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn msg(n: u32) -> Line {
        serde_json::from_value(serde_json::json!({"id":n.to_string(),"created_at":format!("2026-01-01T00:00:{n:02}Z"),"content":"[emote:282882]","sender":{"username":"Viewer"}})).unwrap()
    }
    #[test]
    fn recovery_orders_deduplicates_and_keeps_deletions() {
        let mut b = Buffer::default();
        b.add(msg(2));
        b.deleted("2");
        let recovered = b.recover(vec![msg(4), msg(2), msg(1), msg(3), msg(4)]);
        assert_eq!(recovered.len(), 2);
        assert_eq!(recovered[0].id, "3");
        assert!(recovered[0].parts[0].url.is_some());
        assert!(b.messages[0].is_deleted);
        assert_eq!(b.health.recovery, "overlap");
        assert!(b.recover(vec![msg(3), msg(4)]).is_empty());
        assert_eq!(b.health.recovered, 2);
        assert_eq!(b.messages.len(), 3);
    }
    #[test]
    fn missing_overlap_is_reported() {
        let mut b = Buffer::default();
        b.add(msg(1));
        b.recover(vec![msg(9)]);
        assert_eq!(b.health.recovery, "unverified");
        assert_eq!(b.health.recovered, 1);
    }
}
