//! What the CLI reads of the app's own settings (`settings.json` in the app's config
//! folder), read-only. Settings that are missing or can't be read count as the
//! defaults: the CLI never needs the app to have run.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::report::Editor;

/// The app's bundle identifier (`src-tauri/tauri.conf.json`, which a test holds it
/// to): the name of its config folder in the OS's.
const APP_IDENTIFIER: &str = "io.github.jrmitch120.httpdesk";

/// The part of the app's `AppSettings` (`src-tauri/src/lib.rs`) the CLI reads. Its
/// defaults are the app's: both are held to `tests/app-settings-defaults.json`.
#[derive(Debug, Default, PartialEq, Deserialize)]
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
#[derive(Debug, Default, PartialEq, Deserialize)]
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

    /// The nearest folder at or above `dir` (canonical) that the app has opened, if any.
    pub fn opened_workspace_of(&self, dir: &Path) -> Option<PathBuf> {
        let opened: Vec<PathBuf> = self.recent_workspaces.iter().filter_map(|p| dunce::canonicalize(p).ok()).collect();
        dir.ancestors().find(|a| opened.iter().any(|o| o == a)).map(Path::to_path_buf)
    }
}

/// The app's config folder, as the app finds it: `HTTPDESK_CONFIG_DIR` (a folder the
/// user chooses for everything the app keeps), else the OS's.
fn config_dir() -> Option<PathBuf> {
    std::env::var_os("HTTPDESK_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|d| d.join(APP_IDENTIFIER)))
}

/// What the CLI copies from the app, held to the app's own sources.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_identifier_is_the_apps() {
        let conf = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../src-tauri/tauri.conf.json"));
        let conf: serde_json::Value = serde_json::from_str(conf).unwrap();
        assert_eq!(conf["identifier"], APP_IDENTIFIER);
    }

    /// `tests/app-settings-defaults.json` holds the app's defaults for the settings the
    /// CLI reads; src-tauri's `the_settings_the_cli_reads_default_as_the_cli_has_them`
    /// holds the app's `AppSettings::default()` to it. With no settings, the CLI must
    /// read the same.
    #[test]
    fn with_no_settings_the_cli_reads_the_apps_defaults() {
        let defaults = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/app-settings-defaults.json"));
        assert_eq!(serde_json::from_str::<AppSettings>(defaults).unwrap(), AppSettings::default());
    }
}
