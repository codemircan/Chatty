use tauri::{
    AppHandle, Manager,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;

pub fn reveal(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
pub fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Chatty", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Exit / Çıkış", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("chatty")
        .tooltip("Chatty")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|a, event| match event.id.as_ref() {
            "open" => reveal(a),
            "quit" => a.exit(0),
            _ => (),
        })
        .on_tray_icon_event(|t, e| {
            if matches!(
                e,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                reveal(t.app_handle())
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone())
    }
    tray.build(app)?;
    Ok(())
}
const HOTKEY: &str = "CommandOrControl+Shift+Space";
#[tauri::command]
pub fn desktop_option(window: tauri::Window, key: String, value: Option<bool>) -> Result<bool, ()> {
    let app = window.app_handle();
    if window.label() != "main" {
        return Err(());
    }
    match key.as_str() {
        "autostart" => {
            let manager = app.autolaunch();
            match value {
                Some(true) => manager.enable(),
                Some(false) => manager.disable(),
                None => Ok(()),
            }
            .map_err(|_| ())?;
            manager.is_enabled().map_err(|_| ())
        }
        "top" => {
            if let Some(v) = value {
                window.set_always_on_top(v).map_err(|_| ())?
            }
            window.is_always_on_top().map_err(|_| ())
        }
        "hotkey" => {
            let g = app.global_shortcut();
            let active = g.is_registered(HOTKEY);
            if value == Some(true) && !active {
                g.on_shortcut(HOTKEY, |a, _, event| {
                    if event.state == ShortcutState::Pressed {
                        reveal(a)
                    }
                })
                .map_err(|_| ())?
            }
            if value == Some(false) && active {
                g.unregister(HOTKEY).map_err(|_| ())?
            }
            Ok(g.is_registered(HOTKEY))
        }
        "hide" => {
            if app.tray_by_id("chatty").is_none() {
                return Err(());
            }
            window.hide().map_err(|_| ())?;
            Ok(true)
        }
        _ => Err(()),
    }
}
#[tauri::command]
pub fn desktop_alert(app: AppHandle, name: String, user: String) -> Result<(), ()> {
    let channel = super::slug(&name).map_err(|_| ())?;
    let body = if user.is_empty() {
        format!("#{channel} · LIVE")
    } else {
        format!("#{channel} · @{}", super::slug(&user).map_err(|_| ())?)
    };
    app.notification()
        .builder()
        .title("Chatty")
        .body(body)
        .show()
        .map_err(|_| ())
}
