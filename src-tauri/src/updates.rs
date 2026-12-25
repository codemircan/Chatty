use std::{sync::Mutex, time::Duration};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

fn expected_url(version: &str) -> String {
    format!(
        "https://github.com/codemircan/Chatty/releases/download/v{version}/Chatty_{version}_x64-setup.exe"
    )
}

#[tauri::command]
pub async fn check_update(
    window: tauri::Window,
    pending: tauri::State<'_, Pending>,
) -> Result<Option<String>, ()> {
    if window.label() != "main" {
        return Err(());
    }
    let next = window
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| ())?
        .check()
        .await
        .map_err(|_| ())?;
    if let Some(update) = &next
        && (update.download_url.as_str() != expected_url(&update.version)
            || update.signature.trim().is_empty())
    {
        return Err(());
    }
    let version = next.as_ref().map(|u| u.version.clone());
    *pending.0.lock().map_err(|_| ())? = next;
    Ok(version)
}

#[tauri::command]
pub async fn install_update(
    window: tauri::Window,
    pending: tauri::State<'_, Pending>,
    version: String,
) -> Result<(), ()> {
    if window.label() != "main" {
        return Err(());
    }
    let mut update = pending
        .0
        .lock()
        .map_err(|_| ())?
        .take()
        .filter(|u| u.version == version)
        .ok_or(())?;
    update.timeout = Some(Duration::from_secs(180));
    // The updater verifies the signature against the embedded key before installation.
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| ())
}

#[cfg(test)]
#[test]
#[ignore = "requires a signed installer staged by scripts/sign-update.ps1"]
fn signed_update_roundtrip() {
    use axum::{Json, Router, routing::get};
    let root = std::path::PathBuf::from(
        std::env::var_os("CHATTY_UPDATE_TEST_DIR").expect("missing release directory"),
    );
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(root.join("latest.json")).unwrap()).unwrap();
    let version = env!("CARGO_PKG_VERSION");
    assert_eq!(manifest["version"], version);
    assert_eq!(
        manifest["platforms"]["windows-x86_64"]["url"],
        expected_url(version)
    );
    let bytes = std::fs::read(root.join(format!("Chatty_{version}_x64-setup.exe"))).unwrap();
    let mut bad = bytes.clone();
    bad[100] ^= 1;
    let mut ctx = tauri::generate_context!();
    ctx.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(ctx)
        .unwrap();
    tauri::async_runtime::block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        let good = bytes.clone();
        let router = Router::new()
            .route("/latest.json", get(move || async move { Json(manifest) }))
            .route("/installer", get(move || async move { good }))
            .route("/corrupt", get(move || async move { bad }));
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let builder = || {
            app.handle()
                .updater_builder()
                .endpoints(vec![format!("{host}/latest.json").parse().unwrap()])
                .unwrap()
                .timeout(Duration::from_secs(15))
        };
        assert!(builder().build().unwrap().check().await.unwrap().is_none());
        // Simulate an older client. Only test downloads use loopback.
        let mut update = builder()
            .version_comparator(|_, remote| remote.version > "0.1.0".parse().unwrap())
            .build()
            .unwrap()
            .check()
            .await
            .unwrap()
            .unwrap();
        assert_eq!(update.download_url.as_str(), expected_url(version));
        update.download_url = format!("{host}/installer").parse().unwrap();
        assert!(update.download(|_, _| {}, || {}).await.unwrap() == bytes);
        update.download_url = format!("{host}/corrupt").parse().unwrap();
        assert!(matches!(
            update.download(|_, _| {}, || {}).await,
            Err(tauri_plugin_updater::Error::Minisign(_))
        ));
        update.download_url = format!("{host}/installer").parse().unwrap();
        update.version = "99.0.0".into();
        assert!(matches!(
            update.download(|_, _| {}, || {}).await,
            Err(tauri_plugin_updater::Error::SignedVersionMismatch { .. })
        ));
        server.abort();
    });
}
