use super::*;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, ipc::Channel as Sink};
#[derive(Default)]
pub struct Views {
    pub primary: Option<Sink<live::Update>>,
    pub extra: HashMap<String, Option<Sink<live::Update>>>,
    pub status: Option<&'static str>,
}
impl Views {
    pub fn targets(&mut self, status: &'static str) -> Vec<Sink<live::Update>> {
        self.status = Some(status);
        self.primary
            .iter()
            .chain(self.extra.values().flatten())
            .cloned()
            .collect()
    }
    pub fn publish(&mut self, u: &live::Update) {
        deliver(self.targets(u.status), u.clone())
    }
    pub fn empty(&self) -> bool {
        self.primary.is_none() && self.extra.is_empty()
    }
}
pub fn deliver(mut targets: Vec<Sink<live::Update>>, update: live::Update) {
    if let Some(last) = targets.pop() {
        for listener in targets {
            let _ = listener.send(update.clone());
        }
        let _ = last.send(update);
    }
}
impl Buffer {
    pub fn refresh_all(&self) {
        if let Some(listener) = &self.views.primary {
            let _ = listener.send(live::Update {
                status: "snapshot",
                pin: Some(self.visible_pin()),
                lines: self.messages.iter().cloned().collect(),
            });
        }
        self.refresh_extra();
    }
    pub fn refresh_extra(&self) {
        for listener in self.views.extra.values().flatten() {
            let _ = listener.send(live::Update {
                status: "snapshot",
                pin: Some(self.visible_pin()),
                lines: self.messages.iter().cloned().collect(),
            });
        }
    }
}
pub fn release(state: &State, label: &str) {
    if let Ok(mut rooms) = state.rooms.lock() {
        rooms.retain(|_, b| b.views.extra.remove(label).is_none() || !b.views.empty());
    }
}
#[tauri::command]
pub async fn popout(
    app: tauri::AppHandle,
    state: tauri::State<'_, State>,
    name: String,
) -> Result<(), &'static str> {
    let name = slug(&name)?;
    let label = format!("chat-{}", uuid::Uuid::new_v4());
    {
        let mut rooms = state.rooms.lock().map_err(|_| "windowError")?;
        let b = rooms.get_mut(&name).ok_or("missing")?;
        if b.views.extra.len() >= 8 {
            return Err("windowLimit");
        }
        b.views.extra.insert(label.clone(), None);
    }
    let view = WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App(format!("index.html?chat={name}").into()),
    )
    .decorations(false)
    .visible(!cfg!(test))
    .title(format!("Chatty · {name}"))
    .inner_size(440., 680.)
    .min_inner_size(290., 250.)
    .disable_drag_drop_handler()
    .build();
    if view.is_err() {
        release(&state, &label);
        return Err("windowError");
    }
    Ok(())
}
#[tauri::command]
pub fn attach_chat(
    window: tauri::Window,
    state: tauri::State<State>,
    name: String,
    updates: Sink<live::Update>,
) -> Result<(), &'static str> {
    let mut rooms = state.rooms.lock().map_err(|_| "windowError")?;
    let b = rooms.get_mut(&name).ok_or("missing")?;
    let pin = Some(b.visible_pin());
    let slot = b.views.extra.get_mut(window.label()).ok_or("windowError")?;
    updates
        .send(live::Update {
            status: "snapshot",
            pin,
            lines: b.messages.iter().cloned().collect(),
        })
        .map_err(|_| "windowError")?;
    updates
        .send(live::Update {
            status: b.views.status.unwrap_or("connecting"),
            pin: None,
            lines: vec![],
        })
        .map_err(|_| "windowError")?;
    *slot = Some(updates);
    Ok(())
}
pub fn events(window: &tauri::Window, event: &tauri::WindowEvent) {
    if matches!(event, tauri::WindowEvent::Destroyed) {
        if window.label() == "main" {
            window.app_handle().exit(0)
        } else {
            release(&window.state::<State>(), window.label())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn shared_stream_lifetime() {
        let state = State {
            rooms: Default::default(),
            filters: Default::default(),
            archive: Default::default(),
            client: Client::new(),
        };
        let mut b = Buffer {
            channel: Some(Channel {
                user_id: 1,
                livestream: None,
                id: 1,
                chatroom: Room { id: 1 },
            }),
            ..Default::default()
        };
        let (cancel, mut stop) = tokio::sync::oneshot::channel();
        b.cancel = Some(cancel);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        b.views.extra.insert(
            "chat-a".into(),
            Some(Sink::new(move |body| {
                tx.send(body).unwrap();
                Ok(())
            })),
        );
        state.rooms.lock().unwrap().insert("one".into(), b);
        start_stream("one".into(), Sink::new(|_| Ok(())), &state).unwrap();
        assert!(matches!(
            stop.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty)
        ));
        assert!(rx.try_recv().is_ok());
        {
            let mut all = state.rooms.lock().unwrap();
            let room = all.get_mut("one").unwrap();
            room.views.primary = None;
            assert!(!room.views.empty());
            room.views.publish(&live::Update {
                status: "live",
                pin: None,
                lines: vec![],
            });
        }
        assert!(rx.try_recv().is_ok());
        release(&state, "chat-a");
        assert!(state.rooms.lock().unwrap().is_empty());
        assert!(stop.await.is_err())
    }
}

#[cfg(all(test, target_os = "windows"))]
#[test]
#[ignore = "requires the local Vite preview on port 1420 and WebView2"]
fn native_popout() {
    let mut ctx = tauri::generate_context!();
    ctx.config_mut().app.windows.clear();
    let state = State {
        rooms: Default::default(),
        filters: Default::default(),
        archive: Default::default(),
        client: Client::new(),
    };
    state
        .rooms
        .lock()
        .unwrap()
        .insert("sample".into(), Buffer::default());
    let app = tauri::Builder::default()
        .any_thread()
        .manage(state)
        .invoke_handler(tauri::generate_handler![attach_chat])
        .setup(|a| {
            let handle = a.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = handle.state::<State>();
                if popout(handle.clone(), state.clone(), "sample".into())
                    .await
                    .is_err()
                {
                    handle.exit(2);
                    return;
                }
                for _ in 0..120 {
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    let subscribed = state
                        .rooms
                        .lock()
                        .unwrap()
                        .get("sample")
                        .is_some_and(|b| b.views.extra.values().any(Option::is_some));
                    if subscribed {
                        let Some(view) = handle.webview_windows().into_values().next() else {
                            handle.exit(4);
                            return;
                        };
                        if view.is_decorated().unwrap_or(true)
                            || view
                                .eval("document.querySelector('.windowControls .quit').click()")
                                .is_err()
                        {
                            handle.exit(5);
                            return;
                        }
                        for _ in 0..40 {
                            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                            if handle.webview_windows().is_empty() {
                                handle.exit(0);
                                return;
                            }
                        }
                        handle.exit(6);
                        return;
                    }
                }
                handle.exit(3)
            });
            Ok(())
        })
        .build(ctx)
        .unwrap();
    assert_eq!(app.run_return(|_, _| {}), 0);
}
