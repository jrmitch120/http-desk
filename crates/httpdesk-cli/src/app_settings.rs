//! What the CLI reads of the app's own settings (`settings.json` in the app's config
//! folder), read-only. Settings that are missing or can't be read count as the
//! defaults: the CLI never needs the app to have run.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::report::Editor;

/// The app's bundle identifier (`src-tauri/tauri.conf.json`): the name of its config
/// folder in the OS's.
const APP_IDENTIFIER: &str = "io.github.jrmitch120.httpdesk";

/// The part of the app's `AppSettings` (`src-tauri/src/lib.rs`) the CLI reads.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// The workspaces the app has opened, most recent first.
    pub recent_workspaces: Vec<PathBuf>,
    /// The editors the user shares files with (Settings → Portability).
    #[serde(deserialize_with = "or_default")]
    pub portability_editors: PortabilityEditors,
}

/// Settings → Portability's editor switches, as the app reads them: one saved alone
/// keeps the other off, and one that isn't `true` or `false` is off.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct PortabilityEditors {
    #[serde(deserialize_with = "or_default")]
    pub rider: bool,
    #[serde(deserialize_with = "or_default")]
    pub vscode: bool,
}

impl PortabilityEditors {
    /// The editors turned on.
    pub fn on(&self) -> Vec<Editor> {
        [(self.rider, Editor::Rider), (self.vscode, Editor::Vscode)]
            .into_iter()
            .filter(|(on, _)| *on)
            .map(|(_, e)| e)
            .collect()
    }
}

/// A setting the app would read as its default (wrong type, say) is its default here
/// too, without losing the other settings.
fn or_default<'de, D: serde::Deserializer<'de>, T: serde::de::DeserializeOwned + Default>(d: D) -> Result<T, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(d)?).unwrap_or_default())
}

impl AppSettings {
    /// The app's settings, or the defaults when there are none or they can't be read.
    pub fn read() -> Self {
        config_dir()
            .and_then(|dir| std::fs::read_to_string(dir.join("settings.json")).ok())
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    /// The workspace the folder `dir` (canonical) is in: the nearest folder at or above
    /// it that the app has opened, else `dir` itself, as the app opens any folder.
    pub fn workspace_of(&self, dir: &Path) -> PathBuf {
        self.opened_workspace_of(dir).unwrap_or_else(|| dir.to_path_buf())
    }

    /// The nearest folder at or above `dir` (canonical) that the app has opened, if any.
    pub fn opened_workspace_of(&self, dir: &Path) -> Option<PathBuf> {
        let opened: Vec<PathBuf> = self.recent_workspaces.iter().filter_map(|p| dunce::canonicalize(p).ok()).collect();
        dir.ancestors().find(|a| opened.iter().any(|o| o == a)).map(Path::to_path_buf)
    }
}

/// The app's config folder, as the app finds it: `HTTPDESK_CONFIG_DIR` (portable
/// installs), else the OS's.
fn config_dir() -> Option<PathBuf> {
    std::env::var_os("HTTPDESK_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|d| d.join(APP_IDENTIFIER)))
}
