use super::*;
use chrono::DateTime;
use rusqlite::{Connection, params};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
    },
    time::Duration,
};
use tokio::sync::oneshot;
type Result<T> = std::result::Result<T, &'static str>;
const ERROR: &str = "archiveError";
#[derive(Serialize, Deserialize, Copy, Clone, Debug)]
pub struct Settings {
    pub enabled: bool,
    pub days: u32,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            days: 30,
        }
    }
}
#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct Query {
    pub archive: bool,
    has: String,
    #[serde(skip)]
    hidden: HashMap<String, studio::Rules>,
    channel: String,
    user: String,
    text: String,
    after: Option<i64>,
    before: Option<i64>,
    offset: usize,
}
impl Query {
    fn normalize(&mut self) -> Result<()> {
        if !matches!(self.has.as_str(), "" | "link" | "emote")
            || self.offset > 1_000_000
            || self.text.len() > 4096
            || self.after.zip(self.before).is_some_and(|(a, b)| a >= b)
        {
            return Err("invalidRange");
        }
        for v in [&mut self.channel, &mut self.user, &mut self.text] {
            *v = v.trim().to_lowercase()
        }
        Ok(())
    }
    fn matches(&self, r: &Row) -> bool {
        (match self.has.as_str() {
            "link" => {
                r.text.to_lowercase().contains("http://")
                    || r.text.to_lowercase().contains("https://")
            }
            "emote" => r.text.contains("[emote:"),
            _ => true,
        }) && (self.channel.is_empty() || r.channel == self.channel)
            && (self.user.is_empty() || r.user.to_lowercase() == self.user)
            && r.text.to_lowercase().contains(&self.text)
            && self.after.is_none_or(|t| r.time >= t)
            && self.before.is_none_or(|t| r.time < t)
    }
}
#[derive(Serialize, Clone)]
pub struct Row {
    pub channel: String,
    id: String,
    user: String,
    pub text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    parts: Vec<emotes::Part>,
    time: i64,
}
impl Row {
    fn from(name: &str, l: &Line) -> Option<Self> {
        if l.filtered || l.is_deleted {
            return None;
        }
        let time = DateTime::parse_from_rfc3339(&l.created_at)
            .ok()?
            .timestamp_millis();
        Some(Self {
            channel: name.into(),
            id: l.id.clone(),
            user: l.sender.username.clone(),
            text: l.content.clone(),
            parts: vec![],
            time,
        })
    }
}
enum Job {
    Channel(String, String, oneshot::Sender<Result<ChannelStats>>),
    Write(Vec<Row>, Vec<(String, String)>),
    Config(Option<Settings>, oneshot::Sender<Result<Settings>>),
    Search(Query, oneshot::Sender<Result<Vec<Row>>>),
    Quit,
}
struct Worker {
    tx: SyncSender<Job>,
    enabled: AtomicBool,
    failed: AtomicBool,
    thread: Mutex<Option<std::thread::JoinHandle<()>>>,
}
#[derive(Clone, Default)]
pub struct Archive(Option<Arc<Worker>>);
impl Worker {
    fn stop(&self) {
        if let Some(handle) = self.thread.lock().unwrap().take() {
            let _ = self.tx.send(Job::Quit);
            let _ = handle.join();
        }
    }
}
impl Archive {
    pub fn new(path: PathBuf) -> Self {
        let (tx, rx) = mpsc::sync_channel(128);
        let worker = Arc::new(Worker {
            tx,
            enabled: AtomicBool::new(false),
            failed: AtomicBool::new(false),
            thread: Mutex::new(None),
        });
        let weak = Arc::downgrade(&worker);
        let (init, ready) = mpsc::channel();
        let handle = std::thread::spawn(move || {
            let mut db = None;
            let mut config = Settings::default();
            let mut fault = false;
            if path.exists() {
                match open(&path).and_then(|c| {
                    let settings = read(&c)?;
                    prune(&c, settings.days)?;
                    Ok((c, settings))
                }) {
                    Ok((c, settings)) => {
                        db = Some(c);
                        config = settings
                    }
                    Err(_) => fault = true,
                }
            }
            let _ = init.send((config.enabled, fault));
            let mut last = std::time::Instant::now();
            loop {
                if last.elapsed() >= Duration::from_secs(3600) {
                    if let Some(c) = &db
                        && prune(c, config.days).is_err()
                    {
                        fault = true
                    }
                    last = std::time::Instant::now()
                }
                let job = match rx.recv_timeout(Duration::from_secs(60)) {
                    Ok(j) => j,
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(_) => break,
                };
                match job {
                    Job::Quit => break,
                    Job::Channel(name, action, reply) => {
                        let _ = reply.send(if let Some(c) = &db {
                            channel_stats(c, &name, &action)
                        } else if action == "read" {
                            Ok(ChannelStats::default())
                        } else {
                            Err(ERROR)
                        });
                    }
                    Job::Write(rows, deletions) => {
                        if let Some(c) = db.as_mut()
                            && write(c, &rows, &deletions, config).is_err()
                        {
                            fault = true
                        }
                    }
                    Job::Config(change, reply) => {
                        let result = (|| {
                            if let Some(next) = change {
                                if !(1..=3650).contains(&next.days) {
                                    return Err("invalidRange");
                                }
                                if db.is_none() && next.enabled {
                                    db = Some(open(&path)?)
                                }
                                if let Some(c) = &mut db {
                                    let tr = c.transaction().map_err(|_| ERROR)?;
                                    tr.execute(
                                        "UPDATE settings SET enabled=?,days=?",
                                        params![next.enabled, next.days],
                                    )
                                    .map_err(|_| ERROR)?;
                                    prune(&tr, next.days)?;
                                    tr.commit().map_err(|_| ERROR)?;
                                }
                                config = next;
                                fault = false;
                                if let Some(w) = weak.upgrade() {
                                    w.enabled.store(next.enabled, Ordering::Release);
                                    w.failed.store(false, Ordering::Release)
                                }
                            }
                            if fault
                                || weak
                                    .upgrade()
                                    .is_some_and(|w| w.failed.load(Ordering::Acquire))
                            {
                                return Err(ERROR);
                            }
                            Ok(config)
                        })();
                        let _ = reply.send(result);
                    }
                    Job::Search(q, reply) => {
                        let _ = reply.send(if fault {
                            Err(ERROR)
                        } else if let Some(c) = &db {
                            search_db(c, &q, config.days)
                        } else {
                            Ok(vec![])
                        });
                    }
                }
            }
        });
        let (active, bad) = ready.recv().unwrap_or((false, true));
        worker.enabled.store(active, Ordering::Release);
        worker.failed.store(bad, Ordering::Release);
        *worker.thread.lock().unwrap() = Some(handle);
        Self(Some(worker))
    }
    pub fn stop(&self) {
        if let Some(w) = &self.0 {
            w.stop()
        }
    }
    fn queue(&self, job: Job) -> Result<()> {
        self.0
            .as_ref()
            .ok_or(ERROR)?
            .tx
            .try_send(job)
            .map_err(|_| ERROR)
    }
    pub fn record(&self, name: &str, lines: &[Line]) {
        let Some(w) = &self.0 else { return };
        let enabled = w.enabled.load(Ordering::Acquire);
        let mut rows = vec![];
        let mut deleted = vec![];
        for l in lines {
            if l.is_deleted {
                deleted.push((name.into(), l.id.clone()))
            } else if enabled && let Some(row) = Row::from(name, l) {
                rows.push(row)
            }
        }
        if (!rows.is_empty() || !deleted.is_empty())
            && self.queue(Job::Write(rows, deleted)).is_err()
        {
            w.failed.store(true, Ordering::Release)
        }
    }
    async fn config(&self, value: Option<Settings>) -> Result<Settings> {
        let (tx, rx) = oneshot::channel();
        self.queue(Job::Config(value, tx))?;
        rx.await.map_err(|_| ERROR)?
    }
    async fn search(&self, q: Query) -> Result<Vec<Row>> {
        let (tx, rx) = oneshot::channel();
        self.queue(Job::Search(q, tx))?;
        rx.await.map_err(|_| ERROR)?
    }
}
fn open(path: &Path) -> Result<Connection> {
    std::fs::create_dir_all(path.parent().ok_or(ERROR)?).map_err(|_| ERROR)?;
    let c = Connection::open(path).map_err(|_| ERROR)?;
    c.execute_batch("PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS archive_exclusions(channel TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL,days INTEGER NOT NULL);
 INSERT OR IGNORE INTO settings VALUES(1,0,30);
 CREATE TABLE IF NOT EXISTS messages(channel TEXT,id TEXT,user TEXT,author TEXT,body TEXT,folded TEXT,ts INTEGER,PRIMARY KEY(channel,id));
 CREATE INDEX IF NOT EXISTS timeline ON messages(ts DESC);
 CREATE INDEX IF NOT EXISTS by_channel ON messages(channel,ts DESC);
 CREATE INDEX IF NOT EXISTS by_user ON messages(author,ts DESC);").map_err(|_|ERROR)?;
    // Index the existing folded column without storing a second message body.
    if !c.table_exists(None, "message_fts").map_err(|_| ERROR)? {
        c.execute_batch("BEGIN IMMEDIATE;
 CREATE VIRTUAL TABLE message_fts USING fts5(folded, content='messages',content_rowid='rowid',tokenize='trigram case_sensitive 1');
 CREATE TRIGGER msg_insert AFTER INSERT ON messages BEGIN INSERT INTO message_fts(rowid,folded) VALUES(new.rowid,new.folded); END;
 CREATE TRIGGER msg_remove AFTER DELETE ON messages BEGIN INSERT INTO message_fts(message_fts,rowid,folded) VALUES('delete',old.rowid,old.folded); END;
 INSERT INTO message_fts(message_fts) VALUES('rebuild');
 COMMIT;").map_err(|_|ERROR)?;
    }
    Ok(c)
}
fn read(c: &Connection) -> Result<Settings> {
    c.query_row("SELECT enabled,days FROM settings WHERE id=1", [], |r| {
        Ok(Settings {
            enabled: r.get(0)?,
            days: r.get(1)?,
        })
    })
    .map_err(|_| ERROR)
}
fn cutoff(days: u32) -> i64 {
    chrono::Utc::now().timestamp_millis() - 86400000 * i64::from(days)
}
fn prune(c: &Connection, days: u32) -> Result<()> {
    c.execute("DELETE FROM messages WHERE ts < ?", [cutoff(days)])
        .map_err(|_| ERROR)?;
    Ok(())
}
fn write(
    c: &mut Connection,
    rows: &[Row],
    deleted: &[(String, String)],
    config: Settings,
) -> Result<()> {
    let tr = c.transaction().map_err(|_| ERROR)?;
    if config.enabled {
        let mut insert = tr
            .prepare_cached("INSERT OR IGNORE INTO messages SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE NOT EXISTS(SELECT 1 FROM archive_exclusions WHERE channel=?1)")
            .map_err(|_| ERROR)?;
        let min = cutoff(config.days);
        for r in rows.iter().filter(|r| r.time >= min) {
            insert
                .execute(params![
                    r.channel,
                    r.id,
                    r.user,
                    r.user.to_lowercase(),
                    r.text,
                    r.text.to_lowercase(),
                    r.time
                ])
                .map_err(|_| ERROR)?;
        }
    }
    for (channel, id) in deleted {
        tr.execute(
            "DELETE FROM messages WHERE channel=? AND id=?",
            params![channel, id],
        )
        .map_err(|_| ERROR)?;
    }
    tr.commit().map_err(|_| ERROR)
}
fn search_db(c: &Connection, q: &Query, days: u32) -> Result<Vec<Row>> {
    let mut sql="SELECT channel,id,user,body,ts FROM messages WHERE ts>=?1 AND ts<?2 AND instr(folded,?3)>0".to_string();
    if q.text.chars().count() >= 3 && !q.text.contains('\0') {
        sql.push_str(r#" AND rowid IN (SELECT rowid FROM message_fts WHERE message_fts MATCH ('"' || replace(?3,'"','""') || '"'))"#);
    }
    match q.has.as_str() {
        "link" => sql.push_str(" AND (instr(folded,'http://')>0 OR instr(folded,'https://')>0)"),
        "emote" => sql.push_str(" AND instr(body,'[emote:')>0"),
        _ => (),
    }
    if !q.channel.is_empty() {
        sql.push_str(" AND channel=?4")
    }
    if !q.user.is_empty() {
        sql.push_str(" AND author=?5")
    }
    sql.push_str(" ORDER BY ts DESC,channel,id LIMIT ?6 OFFSET ?7");
    let mut stmt = c.prepare(&sql).map_err(|_| ERROR)?;
    let args = params![
        q.after.unwrap_or(0).max(cutoff(days)),
        q.before.unwrap_or(i64::MAX),
        q.text,
        q.channel,
        q.user,
        if q.hidden.is_empty() { 51i64 } else { -1i64 },
        if q.hidden.is_empty() {
            q.offset as i64
        } else {
            0i64
        }
    ];
    let rows = stmt
        .query_map(args, |r| {
            Ok(Row {
                channel: r.get(0)?,
                id: r.get(1)?,
                user: r.get(2)?,
                text: r.get(3)?,
                parts: vec![],
                time: r.get(4)?,
            })
        })
        .map_err(|_| ERROR)?;
    rows.filter(|row| {
        row.as_ref().map_or(true, |r| {
            !q.hidden
                .get(&r.channel)
                .is_some_and(|p| p.blocks(&r.user, &r.text))
        })
    })
    .skip(if q.hidden.is_empty() { 0 } else { q.offset })
    .take(51)
    .collect::<rusqlite::Result<Vec<_>>>()
    .map_err(|_| ERROR)
}
#[derive(Default, Serialize)]
pub struct ChannelStats {
    count: i64,
    bytes: i64,
    excluded: bool,
}
fn channel_stats(c: &Connection, name: &str, action: &str) -> Result<ChannelStats> {
    match action {
        "exclude" => c.execute("INSERT OR IGNORE INTO archive_exclusions VALUES(?)", [name]),
        "include" => c.execute("DELETE FROM archive_exclusions WHERE channel=?", [name]),
        "clear" => c.execute("DELETE FROM messages WHERE channel=?", [name]),
        "read" => Ok(0),
        _ => return Err(ERROR),
    }
    .map_err(|_| ERROR)?;
    c.query_row("SELECT (SELECT count(*) FROM messages WHERE channel=?1),(SELECT page_count FROM pragma_page_count)*(SELECT page_size FROM pragma_page_size),EXISTS(SELECT 1 FROM archive_exclusions WHERE channel=?1)",[name],|r|Ok(ChannelStats{count:r.get(0)?,bytes:r.get(1)?,excluded:r.get(2)?})).map_err(|_|ERROR)
}
#[tauri::command]
pub async fn archive_channel(
    state: tauri::State<'_, State>,
    name: String,
    action: String,
) -> Result<ChannelStats> {
    let (tx, rx) = oneshot::channel();
    state
        .archive
        .queue(Job::Channel(slug(&name)?, action, tx))?;
    rx.await.map_err(|_| ERROR)?
}
#[tauri::command]
pub async fn archive_settings(
    state: tauri::State<'_, State>,
    change: Option<Settings>,
) -> Result<Settings> {
    state.archive.config(change).await
}
#[tauri::command]
pub async fn search_messages(state: tauri::State<'_, State>, query: Query) -> Result<Vec<Row>> {
    let mut rows = search_rows(&state, query).await?;
    let fallback = emotes::Catalog::global_only();
    let rooms = state.rooms.lock().map_err(|_| ERROR)?;
    for row in &mut rows {
        let catalog = rooms.get(&row.channel).map_or(&fallback, |b| &b.catalog);
        row.parts = catalog.parts(&row.text);
    }
    Ok(rows)
}
async fn search_rows(state: &State, mut query: Query) -> Result<Vec<Row>> {
    query.normalize()?;
    if query.archive {
        query.hidden = state.filters.lock().map_err(|_| ERROR)?.channels.clone();
        return state.archive.search(query).await;
    }
    let mut rows = vec![];
    {
        let rooms = state.rooms.lock().map_err(|_| ERROR)?;
        for (name, b) in rooms.iter() {
            if query.channel.is_empty() || query.channel == *name {
                rows.extend(b.messages.iter().filter_map(|l| Row::from(name, l)))
            }
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        rows.retain(|r| query.matches(r));
        rows.sort_unstable_by(|a, b| {
            b.time
                .cmp(&a.time)
                .then(a.channel.cmp(&b.channel))
                .then(a.id.cmp(&b.id))
        });
        rows.into_iter().skip(query.offset).take(51).collect()
    })
    .await
    .map_err(|_| ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn line(i: i32, days: i64) -> Line {
        serde_json::from_value(serde_json::json!({"id":i.to_string(),"sender":{"username":"Alice"},"content":format!("Türkçe 🎉 {i}"),"created_at":(chrono::Utc::now()-chrono::Duration::days(days)).to_rfc3339()})).unwrap()
    }
    #[tokio::test]
    async fn opt_in_dedup_expiry_and_restart() {
        let file = std::env::temp_dir().join(format!("{}.db", uuid::Uuid::new_v4()));
        let a = Archive::new(file.clone());
        let msg = line(1, 0);
        a.record("one", std::slice::from_ref(&msg));
        assert!(!a.config(None).await.unwrap().enabled);
        assert!(!file.exists());
        assert!(
            a.config(Some(Settings {
                enabled: true,
                days: 0
            }))
            .await
            .is_err()
        );
        a.config(Some(Settings {
            enabled: true,
            days: 30,
        }))
        .await
        .unwrap();
        let mut hidden = line(4, 0);
        hidden.filtered = true;
        a.record(
            "one",
            &[msg.clone(), msg.clone(), line(2, 5), line(3, 31), hidden],
        );
        a.record("two", std::slice::from_ref(&msg));
        assert_eq!(a.search(Query::default()).await.unwrap().len(), 3);
        a.stop();
        let a = Archive::new(file.clone());
        assert!(a.config(None).await.unwrap().enabled);
        let mut q = Query {
            user: "ALICE".into(),
            channel: "ONE".into(),
            text: "TÜRKÇE 🎉".into(),
            ..Default::default()
        };
        q.normalize().unwrap();
        assert_eq!(a.search(q.clone()).await.unwrap().len(), 2);
        q.after = Some(cutoff(2));
        assert_eq!(a.search(q.clone()).await.unwrap().len(), 1);
        q.text = "' OR 1=1 --".into();
        assert!(a.search(q).await.unwrap().is_empty());
        a.config(Some(Settings {
            enabled: false,
            days: 2,
        }))
        .await
        .unwrap();
        a.record("one", &[line(10, 0)]);
        assert_eq!(a.search(Query::default()).await.unwrap().len(), 2);
        let mut deleted = msg;
        deleted.is_deleted = true;
        a.record("one", &[deleted]);
        a.stop();
        let c = Connection::open(&file).unwrap();
        assert_eq!(
            c.query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert!(!read(&c).unwrap().enabled);
        drop(c);
        std::fs::remove_file(file).unwrap()
    }
    #[test]
    fn fts_migration_and_deletion() {
        let file = std::env::temp_dir().join(format!("chatty-{}.db", uuid::Uuid::new_v4()));
        let mut db = Connection::open(&file).unwrap();
        db.execute_batch("CREATE TABLE IF NOT EXISTS archive_exclusions(channel TEXT PRIMARY KEY);CREATE TABLE messages(channel TEXT,id TEXT,user TEXT,author TEXT,body TEXT,folded TEXT,ts INTEGER,PRIMARY KEY(channel,id))").unwrap();
        let mut l = line(1, 0);
        l.content = "HELLO https://example.com 🎉".into();
        let config = Settings {
            enabled: true,
            days: 3,
        };
        write(&mut db, &[Row::from("one", &l).unwrap()], &[], config).unwrap();
        drop(db);
        let mut db = open(&file).unwrap();
        assert_eq!(channel_stats(&db, "one", "read").unwrap().count, 1);
        assert!(channel_stats(&db, "one", "exclude").unwrap().excluded);
        write(
            &mut db,
            &[Row::from("one", &line(99, 0)).unwrap()],
            &[],
            config,
        )
        .unwrap();
        assert_eq!(channel_stats(&db, "one", "include").unwrap().count, 1);
        let mut q = Query {
            text: "ell".into(),
            has: "link".into(),
            ..Default::default()
        };
        assert_eq!(search_db(&db, &q, 3).unwrap().len(), 1);
        q.has = "emote".into();
        assert!(search_db(&db, &q, 3).unwrap().is_empty());
        q.has.clear();
        write(&mut db, &[], &[("one".into(), l.id)], config).unwrap();
        assert!(search_db(&db, &q, 3).unwrap().is_empty());
        drop(db);
        std::fs::remove_file(file).unwrap();
    }
    #[test]
    fn pagination_and_search_parity() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE archive_exclusions(channel TEXT PRIMARY KEY);CREATE TABLE messages(channel TEXT,id TEXT,user TEXT,author TEXT,body TEXT,folded TEXT,ts INTEGER,PRIMARY KEY(channel,id))").unwrap();
        let rows: Vec<_> = (0..80)
            .map(|i| Row::from("one", &line(i, 0)).unwrap())
            .collect();
        write(
            &mut db,
            &rows,
            &[],
            Settings {
                enabled: true,
                days: 3,
            },
        )
        .unwrap();
        let mut q = Query {
            user: "alice".into(),
            ..Default::default()
        };
        let first = search_db(&db, &q, 3).unwrap();
        assert_eq!(first.len(), 51);
        q.offset = 50;
        let next = search_db(&db, &q, 3).unwrap();
        assert_eq!(next.len(), 30);
        assert_eq!(first[50].id, next[0].id);
        assert!(next.iter().all(|r| q.matches(r)));
        q.offset = 0;
        q.hidden.insert(
            "one".into(),
            studio::Rules::new("🎉 0\n🎉 1\n🎉 2".into(), String::new()).unwrap(),
        );
        let filtered = search_db(&db, &q, 3).unwrap();
        assert_eq!(filtered.len(), 51);
        assert!(
            filtered
                .iter()
                .all(|r| !q.hidden["one"].blocks(&r.user, &r.text))
        );
        q.offset = 50;
        assert_eq!(search_db(&db, &q, 3).unwrap().len(), 7);
        q.after = Some(100);
        q.before = Some(1);
        assert!(q.normalize().is_err());
    }
}
