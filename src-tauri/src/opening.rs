//! "Open in default editor" for script files (#142). The shell opens the file
//! itself, after confining it to the workspace (`ScriptFiles::locate`), so the
//! webview has no permission to open paths (see `tests/capabilities.rs`).
//!
//! And links in Terminal output (#257, ADR-0012): the shell opens an `http` or
//! `https` URL in the browser itself, so the webview's own permission to open
//! URLs stays the project's GitHub pages (`capabilities/default.json`). The
//! identity provider's page of an OAuth sign-in (#273, ADR-0013) opens the same way.

use std::path::Path;
use std::sync::{Arc, RwLock};

use tauri::{AppHandle, Manager, Runtime};

/// Opens a file.
pub type OpenFn = dyn Fn(&Path) -> Result<(), String> + Send + Sync;

/// What opens a file in the user's editor: the OS, through the opener plugin the
/// app registers. Replaceable, so tests (whose app has no plugin) record what
/// would be opened instead of opening it.
#[derive(Default)]
pub struct Opener(RwLock<Option<Arc<OpenFn>>>);

impl Opener {
    #[cfg(test)]
    pub fn replace(&self, f: impl Fn(&Path) -> Result<(), String> + Send + Sync + 'static) {
        *self.0.write().unwrap() = Some(Arc::new(f));
    }

    /// Opens `path` (a `.js` file) in the app the OS edits it with. Fails if it
    /// can't, or if there is no opener plugin (and nothing replaced it).
    pub fn open<R: Runtime>(&self, app: &AppHandle<R>, path: &Path) -> Result<(), String> {
        if let Some(f) = self.0.read().unwrap().clone() {
            return f(path);
        }
        let plugin = app.try_state::<tauri_plugin_opener::Opener<R>>().ok_or("Files can't be opened here")?;
        // Windows opens a `.js` file with Windows Script Host, which runs it, so
        // it's opened in Notepad there instead.
        let with = if cfg!(windows) { Some("notepad.exe") } else { None };
        plugin.open_path(path.to_string_lossy(), with).map_err(|e| e.to_string())
    }

    /// Opens `path` in the app the OS opens it with (Open in default app, #290).
    /// The caller has checked that the OS wouldn't run it (`workspace::runs_as_program`).
    pub fn open_in_default_app<R: Runtime>(&self, app: &AppHandle<R>, path: &Path) -> Result<(), String> {
        if let Some(f) = self.0.read().unwrap().clone() {
            return f(path);
        }
        let plugin = app.try_state::<tauri_plugin_opener::Opener<R>>().ok_or("Files can't be opened here")?;
        plugin.open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
    }
}

/// Opens a URL.
pub type BrowseFn = dyn Fn(&str) -> Result<(), String> + Send + Sync;

/// What opens a link in the user's browser: the OS, through the opener plugin.
/// Replaceable like [`Opener`], so tests record what would be opened.
#[derive(Default)]
pub struct Browser(RwLock<Option<Arc<BrowseFn>>>);

impl Browser {
    #[cfg(test)]
    pub fn replace(&self, f: impl Fn(&str) -> Result<(), String> + Send + Sync + 'static) {
        *self.0.write().unwrap() = Some(Arc::new(f));
    }

    /// Opens `url` in the default browser, if it is a web address ([`is_web_url`]).
    /// Anything else is refused: Terminal output is whatever a program printed (and an
    /// `Auth URL` whatever a shared file says), and the OS would hand a `file:` or
    /// app-scheme URL to whichever app claims it.
    pub fn open<R: Runtime>(&self, app: &AppHandle<R>, url: &str) -> Result<(), String> {
        if !is_web_url(url) {
            return Err("Only http and https links can be opened".into());
        }
        if let Some(f) = self.0.read().unwrap().clone() {
            return f(url);
        }
        let plugin = app.try_state::<tauri_plugin_opener::Opener<R>>().ok_or("Links can't be opened here")?;
        plugin.open_url(url, None::<&str>).map_err(|e| e.to_string())
    }
}

/// Whether `url` is `http://` or `https://` (in any case) followed by a host, with
/// no whitespace or control character anywhere in it.
fn is_web_url(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once("://") else { return false };
    (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        && rest.starts_with(|c: char| c.is_alphanumeric() || c == '[')
        && !url.contains(|c: char| c.is_whitespace() || c.is_control())
}
