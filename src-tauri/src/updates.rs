use crate::State;
use semver::Version;

const LATEST: &str = "https://api.github.com/repos/codemircan/Chatty/releases/latest";
const RELEASES: &str = "https://github.com/codemircan/Chatty/releases/latest";

fn newer(tag: &str, current: &str) -> Result<Option<String>, ()> {
    let release = Version::parse(tag.trim_start_matches('v')).map_err(|_| ())?;
    let installed = Version::parse(current).map_err(|_| ())?;
    Ok(
        (release.pre.is_empty() && release.cmp_precedence(&installed).is_gt())
            .then(|| release.to_string()),
    )
}

#[derive(serde::Deserialize)]
struct Release {
    tag_name: String,
}

#[tauri::command]
pub async fn check_update(state: tauri::State<'_, State>) -> Result<Option<String>, ()> {
    let release = state
        .client
        .get(LATEST)
        .send()
        .await
        .map_err(|_| ())?
        .error_for_status()
        .map_err(|_| ())?
        .json::<Release>()
        .await
        .map_err(|_| ())?;
    newer(&release.tag_name, env!("CARGO_PKG_VERSION"))
}

#[tauri::command]
pub fn open_releases() -> Result<(), ()> {
    open::that(RELEASES).map_err(|_| ())
}

#[test]
fn stable_release_notifications() {
    assert_eq!(newer("v0.1.10", "0.1.9"), Ok(Some("0.1.10".into())));
    for tag in ["0.1.2", "v0.1.1", "v0.1.3-beta.1", "v0.1.2+build"] {
        assert_eq!(newer(tag, "0.1.2"), Ok(None));
    }
    assert!(newer("invalid", "0.1.2").is_err());
}
