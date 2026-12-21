//! Tauri shell: thin commands over `httpdesk-core`, plus the workspace file
//! watcher. All domain logic lives in the core crate.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use httpdesk_core::auth::AuthHost;
use httpdesk_core::body_format::{self, BodyKind, FormatMode};
use httpdesk_core::cookies::StoredCookie;
use httpdesk_core::env::{self, EnvironmentSet, SaveReport};
use httpdesk_core::exec::{self, ExecError, ExecSettings, HttpResponse};
use httpdesk_core::json_filter::{FilterResult, JsonDocument, Shape};
use httpdesk_core::openapi::{update, GenerateOptions, OpenApiDoc, SpecSummary};
use httpdesk_core::run::{self, RequestReport, RunEvent};
use httpdesk_core::script::ScriptFiles;
use httpdesk_core::send::{self, Outgoing, Scripts, SendContext, Sent};
use httpdesk_core::servers::{NewServer, Sender};
use httpdesk_core::session::Session;
use httpdesk_core::workspace::{self, SearchHit, TreeNode, Usage};
use httpdesk_core::{HttpFile, Request, Variable};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

mod agent_instructions;
mod auth;
mod bodies;
mod cli;
mod confine;
mod copying;
mod deleting;
mod history;
mod json_docs;
mod layout;
mod live;
mod menu;
mod menu_theme;
mod opening;
mod paths;
mod quit;
mod self_writes;
mod terminals;
mod theme;
mod watcher;
mod window_state;
use bodies::{KeptBodies, KeptBody};
use copying::Clipboard;
use deleting::{DeleteOutcome, RestoreOutcome, Trash};
use json_docs::JsonDocs;
use opening::{Browser, Opener};
use self_writes::SelfWrites;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Runs a slow command body on the blocking pool, so a big workspace or a
/// large write never freezes the window (sync commands run on the main thread).
async fn off_main<R: tauri::Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    f: impl FnOnce(&AppState) -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<AppState>())).await.map_err(err)?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct AppSettings {
    exec: ExecSettings,
    recent_workspaces: Vec<PathBuf>,
    /// Last selected environment per workspace.
    environments: HashMap<String, String>,
    /// Per workspace, then per environment name: settings that aren't variables
    /// (production, colour), kept here so the env files only hold variables.
    environment_settings: HashMap<String, HashMap<String, EnvironmentSettings>>,
    /// "system" (follow the OS appearance), "light" or "dark".
    theme: String,
    layout: String,
    /// Look for a new release on startup.
    check_updates: bool,
    /// Show param/header descriptions under each row.
    show_descriptions: bool,
    /// The Preview tabs switch (Settings → General): while off, every navigation opens a
    /// kept tab. On by default, also for settings saved before it existed.
    #[serde(deserialize_with = "on_unless_false")]
    preview_tabs: bool,
    /// "Let programs in Terminals use HttpDesk" (Settings → General, ADR-0016): while off,
    /// the app has no socket and Terminals get neither `HTTPDESK_SOCKET` nor `HTTPDESK_TOKEN`.
    /// On by default, also for settings saved before it existed.
    #[serde(deserialize_with = "on_unless_false")]
    terminal_access: bool,
    /// Sidebar width in px. A float, so no value the frontend writes fails to load.
    sidebar_width: f64,
    /// The sidebar is collapsed to its rail (View → Show Sidebar). Its width is kept meanwhile.
    #[serde(deserialize_with = "or_default")]
    sidebar_hidden: bool,
    /// The Show all files switch (Settings → General, and the Explorer's toolbar): while on,
    /// the Explorer lists every file outside ignored folders, not only Request files. Off
    /// unless saved `true`; for every workspace.
    #[serde(deserialize_with = "or_default")]
    show_all_files: bool,
    /// The switch in Settings → Requests, "New requests take the file's shared authorization
    /// and headers": while off, a blank request added to a Request file starts blank. On by
    /// default, also for settings saved before it existed; for every workspace, never in one.
    #[serde(deserialize_with = "on_unless_false")]
    new_requests_take_shared: bool,
    /// The zoom of the whole interface, `1.0` being 100% (View → Zoom In / Zoom Out / Actual Size).
    /// Applied before the first paint (theme.rs). Out of range, or not a number: 100%.
    #[serde(deserialize_with = "zoom_or_default")]
    zoom: f64,
    /// The request pane's share of the request/response split, per layout.
    split_ratio: SplitRatio,
    /// Height in px of the panel area below the requests (the Session panel).
    #[serde(deserialize_with = "or_default")]
    panel_height: f64,
    /// Show the resolved preview under the URL bar.
    show_resolved: bool,
    /// Show the request's `.http` source in place of its sections.
    #[serde(deserialize_with = "or_default")]
    show_source: bool,
    /// The editors the user shares `.http` files with (Settings → Portability): Portability
    /// notes show only for those turned on. Both off by default; kept here, never in the workspace.
    #[serde(deserialize_with = "or_default")]
    portability_editors: PortabilityEditors,
    /// Show the Portability notes of the editors turned on as warnings rather than notes
    /// (Settings → Portability). Off by default; kept here, never in the workspace.
    #[serde(deserialize_with = "or_default")]
    portability_warnings: bool,
    /// How the Environments modal shows variables.
    #[serde(deserialize_with = "or_default")]
    env_view: EnvView,
    /// Per workspace: the Environments matrix's column widths, as the user resized them.
    #[serde(deserialize_with = "or_default")]
    env_matrix_widths: HashMap<String, MatrixWidths>,
    /// Per workspace: the Environment order, environment names in the user's order. Only the
    /// window reads it; the env files and the CLI keep their own (first-found) order.
    #[serde(deserialize_with = "or_default")]
    env_order: HashMap<String, Vec<String>>,
    /// Trusted workspaces, by canonical root path: the only ones whose scripts run.
    /// Only the shell changes this (`trust_workspace`, `revoke_workspace_trust`):
    /// `save_settings` keeps it as is, so a page saving an older copy can't undo either.
    #[serde(deserialize_with = "or_default")]
    trusted_workspaces: Vec<String>,
    /// Per workspace: the Runner's options, as last set in its panel.
    #[serde(deserialize_with = "or_default")]
    runner_options: HashMap<String, RunnerOptions>,
    /// The workspaces whose Terminal panel hint about Agent instructions was dismissed, by
    /// root as the page names it: kept here, never in the workspace (#364).
    #[serde(deserialize_with = "or_default")]
    agent_hint_dismissed: Vec<String>,
    /// The Agent command (Settings → General, ADR-0018): the command line Ask agent types
    /// into a new Terminal's shell, `{prompt}` where the prompt goes. None until chosen.
    #[serde(deserialize_with = "or_default")]
    agent_command: Option<String>,
    /// History's settings (Settings → History), for every workspace.
    #[serde(deserialize_with = "or_default")]
    history: HistorySettings,
}

/// History's settings (see `AppSettings::history`); `history` in the settings file,
/// `HistorySettings` in src/lib/types.ts.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct HistorySettings {
    /// The History switch: while off, no send is recorded. On by default.
    enabled: bool,
    /// Retention: the most entries each request keeps, in its workspace.
    max_per_request: u32,
    /// Retention: how many days an entry is kept.
    max_age_days: u32,
    /// Retention: the most megabytes all History takes, every workspace together;
    /// the oldest entries go first.
    max_size_mb: u32,
}

/// Retention's defaults (`HISTORY_RETENTION` in src/lib/history.svelte.ts;
/// src/lib/history.test.ts checks they agree).
const MAX_PER_REQUEST: u32 = 50;
const MAX_AGE_DAYS: u32 = 30;
const MAX_SIZE_MB: u32 = 200;

impl Default for HistorySettings {
    fn default() -> Self {
        HistorySettings {
            enabled: true,
            max_per_request: MAX_PER_REQUEST,
            max_age_days: MAX_AGE_DAYS,
            max_size_mb: MAX_SIZE_MB,
        }
    }
}

impl HistorySettings {
    /// What History keeps, by these settings (each limit at least 1).
    fn retention(&self) -> history::Retention {
        history::Retention {
            per_request: self.max_per_request.max(1),
            max_age_days: self.max_age_days.max(1),
            max_size: u64::from(self.max_size_mb.max(1)) * 1024 * 1024,
        }
    }
}

/// Settings → Portability's editor switches (see `AppSettings::portability_editors`), keyed
/// as `EditorName` in src/lib/checks.ts. A switch saved alone keeps the other off.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct PortabilityEditors {
    /// Notes for lines that behave differently in VS Code REST Client.
    #[serde(deserialize_with = "or_default")]
    vscode: bool,
    /// Notes for lines that behave differently in Rider.
    #[serde(deserialize_with = "or_default")]
    rider: bool,
}

/// The Runner's options in one workspace (see `AppSettings::runner_options`). The
/// webview sends them with each run (`RunOptions`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RunnerOptions {
    /// Wait between requests, ms.
    delay_ms: u64,
    /// End a run at its first failure.
    stop_on_failure: bool,
}

/// Column widths of the Environments matrix in one workspace, px. Columns not
/// listed keep their default width.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct MatrixWidths {
    /// The Variable column.
    variable: Option<f64>,
    /// By column: `$shared` for the shared variables, else the environment's name.
    columns: HashMap<String, f64>,
}

/// How the Environments modal shows variables (`envView` in the settings file).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum EnvView {
    /// One environment at a time.
    #[default]
    List,
    /// Every environment side by side.
    Matrix,
}

/// Reads a settings field, taking the default for a value this version doesn't know
/// (a hand-edited file, or a newer version's), so one odd field doesn't drop the rest.
fn or_default<'de, D: serde::Deserializer<'de>, T: serde::de::DeserializeOwned + Default>(d: D) -> Result<T, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(d)?).unwrap_or_default())
}

/// Reads a switch that is on unless saved as `false`, as the frontend reads it: anything
/// else in a hand-edited settings file leaves it on.
fn on_unless_false<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    Ok(serde_json::Value::deserialize(d)? != serde_json::Value::Bool(false))
}

/// The zoom range, the lowest and highest of the frontend's levels (`ZOOM_LEVELS`
/// in src/lib/zoom.ts; src/lib/zoom.test.ts checks they agree).
const MIN_ZOOM: f64 = 0.5;
const MAX_ZOOM: f64 = 1.5;

/// Reads `zoom`, taking 100% for anything but a number in the zoom range, as the
/// frontend's `zoomOf` does. A value between two levels is kept as written.
fn zoom_or_default<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    let zoom = serde_json::Value::deserialize(d)?.as_f64().unwrap_or(1.0);
    Ok(if (MIN_ZOOM..=MAX_ZOOM).contains(&zoom) { zoom } else { 1.0 })
}

/// Settings of one environment (see `AppSettings::environment_settings`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct EnvironmentSettings {
    /// Sending anything but GET, HEAD or OPTIONS asks for confirmation first.
    production: bool,
    /// A colour name from the frontend's palette (src/lib/envColors.ts), or none.
    color: Option<String>,
}

/// Defaults must match `SIDEBAR`/`SPLIT`/`PANEL` in src/lib/panes.ts (src/lib/panes.test.ts checks).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct SplitRatio {
    horizontal: f64,
    vertical: f64,
}

impl Default for SplitRatio {
    fn default() -> Self {
        SplitRatio { horizontal: 0.5, vertical: 0.5 }
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        AppSettings {
            exec: ExecSettings::default(),
            recent_workspaces: vec![],
            environments: HashMap::new(),
            environment_settings: HashMap::new(),
            theme: "system".into(),
            layout: "horizontal".into(),
            check_updates: true,
            show_descriptions: true,
            preview_tabs: true,
            terminal_access: true,
            sidebar_width: 280.0,
            sidebar_hidden: false,
            show_all_files: false,
            new_requests_take_shared: true,
            zoom: 1.0,
            split_ratio: SplitRatio::default(),
            panel_height: 260.0,
            show_resolved: false,
            show_source: false,
            portability_editors: PortabilityEditors::default(),
            portability_warnings: false,
            env_view: EnvView::List,
            env_matrix_widths: HashMap::new(),
            env_order: HashMap::new(),
            trusted_workspaces: Vec::new(),
            runner_options: HashMap::new(),
            agent_hint_dismissed: Vec::new(),
            agent_command: None,
            history: HistorySettings::default(),
        }
    }
}

#[derive(Default)]
struct AppState {
    root: Mutex<Option<PathBuf>>,
    watcher: Mutex<Option<watcher::Watcher>>,
    /// What our own file operations left on disk, to ignore their watcher events.
    self_writes: SelfWrites,
    trash: Trash,
    /// Where Copy body writes (the OS clipboard; tests replace it).
    clipboard: Clipboard,
    /// What opens script files in the default editor (the OS; tests replace it).
    opener: Opener,
    /// What opens a Terminal's links in the browser (the OS; tests replace it).
    browser: Browser,
    running: Mutex<HashMap<String, tokio::task::AbortHandle>>,
    /// The request each finished Terminal send put on the wire, masked, by run id,
    /// until the page takes it (`masked_sent_request`) or reloads.
    masked_sent: Mutex<HashMap<String, exec::SentRequest>>,
    /// Why each failed send from a tab failed (a `SendError`), masked as History masks
    /// it, by run id, until the page takes it (`masked_send_error`) or reloads.
    masked_errors: Mutex<HashMap<String, httpdesk_core::history::MaskedSendError>>,
    /// Runs under way, by run id, to stop them (`cancel_request`).
    runs: Mutex<HashMap<String, run::Cancel>>,
    /// Idle HTTP clients, so a send can reuse a connection an earlier one left open.
    clients: exec::ClientPool,
    /// The open workspace's Session, in memory only. Opening a workspace replaces it.
    session: Mutex<Arc<Session>>,
    /// Response bodies by response id, kept until released (see bodies.rs).
    bodies: Mutex<KeptBodies>,
    /// Recent bodies parsed as JSON, by response id (for the filter bar).
    json_docs: Mutex<JsonDocs>,
    /// Every workspace's History, on disk in the config folder (see history.rs).
    history: history::History,
    specs: Mutex<HashMap<String, OpenApiDoc>>,
    settings: Mutex<AppSettings>,
    /// The open workspace's Terminals (see terminals.rs).
    terminals: terminals::Terminals,
    /// The socket programs in Terminals reach the app by (see live.rs, ADR-0016).
    live: live::Server,
    /// Whether an open file has unsaved edits (reported by the frontend), so a
    /// logout asks first. See quit.rs.
    unsaved: AtomicBool,
    /// How long to wait between recording an env file and writing it, so tests can make
    /// writing outlast the watcher's debounce.
    #[cfg(test)]
    env_write_delay: Mutex<std::time::Duration>,
    /// The window themes `set_window_theme` set, oldest first (`None`: follows the OS):
    /// the mock runtime's window forgets its theme.
    #[cfg(test)]
    window_themes: Mutex<Vec<Option<tauri::Theme>>>,
}

impl AppState {
    fn root(&self) -> CmdResult<PathBuf> {
        self.root.lock().unwrap().clone().ok_or_else(|| "No workspace is open".to_string())
    }

    /// How the Explorer's tree lists the workspace, from the Show all files switch.
    fn tree_options(&self) -> workspace::TreeOptions {
        workspace::TreeOptions { all_files: self.settings.lock().unwrap().show_all_files }
    }

    /// The open workspace's Session. A send keeps the one it started with, so it can't
    /// reach the next workspace's Session if that opens while it's in flight.
    fn session(&self) -> Arc<Session> {
        self.session.lock().unwrap().clone()
    }

    fn write_file(&self, path: &Path, text: &str) -> CmdResult<()> {
        self.self_writes.writing(path, text.as_bytes());
        workspace::write_atomic(path, text.as_bytes()).map_err(|e| format!("Could not write {}: {e}", path.display()))
    }

    /// The hook `env` saves call before writing each env file: records the file's exact
    /// bytes, so the watcher never reports the write, however long it takes.
    fn recording_env_writes(&self) -> impl FnMut(&Path, &[u8]) + '_ {
        move |path, bytes| {
            self.self_writes.writing(path, bytes);
            #[cfg(test)]
            {
                let delay = *self.env_write_delay.lock().unwrap();
                std::thread::sleep(delay);
            }
        }
    }
}

/// Managed state that gives one app instance its own config folder. The IPC tests
/// use it because `HTTPDESK_CONFIG_DIR` is shared by every app in the process.
#[cfg(test)]
struct ConfigDir(PathBuf);

/// The folder for everything the app keeps (settings, Layouts, History): the test's
/// `ConfigDir`, else `HTTPDESK_CONFIG_DIR` (a folder the user chooses), else the OS's.
fn config_dir<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(dir) = app.try_state::<ConfigDir>() {
        return Some(dir.0.clone());
    }
    config_dir_override().or_else(|| app.path().app_config_dir().ok())
}

fn settings_path<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    Some(config_dir(app)?.join("settings.json"))
}

/// Where every workspace's History is kept (ADR-0009): never in a workspace.
fn history_path<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    Some(config_dir(app)?.join(history::FILE_NAME))
}

/// The config folder `HTTPDESK_CONFIG_DIR` sets, if any.
fn config_dir_override() -> Option<PathBuf> {
    std::env::var_os("HTTPDESK_CONFIG_DIR").map(PathBuf::from)
}

fn persist_settings<R: tauri::Runtime>(app: &AppHandle<R>, settings: &AppSettings) -> CmdResult<()> {
    let Some(path) = settings_path(app) else { return Ok(()) };
    write_settings(&path, settings).map_err(|e| format!("Could not save settings to {}: {e}", path.display()))
}

/// Recents in the form `open_workspace` now stores (older versions saved
/// `\\?\C:\…` on Windows), without the duplicates that leaves.
fn simplified_recents(recents: &[PathBuf]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for p in recents.iter().map(|p| paths::simplified(p)) {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

/// Atomic, so a crash mid-save can't leave a truncated file that resets every setting.
fn write_settings(path: &Path, settings: &AppSettings) -> std::io::Result<()> {
    workspace::write_atomic(path, serde_json::to_string_pretty(settings).unwrap().as_bytes())
}

// ------------------------------------------------------------------ workspace

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceInfo {
    root: PathBuf,
    tree: TreeNode,
    /// Opening added the private env file to the workspace `.gitignore`.
    gitignore_updated: bool,
}

#[tauri::command]
async fn open_workspace<R: tauri::Runtime>(app: AppHandle<R>, path: PathBuf) -> CmdResult<WorkspaceInfo> {
    off_main(app.clone(), move |state| open_workspace_blocking(&app, state, path)).await
}

fn open_workspace_blocking<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    path: PathBuf,
) -> CmdResult<WorkspaceInfo> {
    let root = paths::canonicalize(&path).map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    if !root.is_dir() {
        return Err(format!("{} is not a directory", root.display()));
    }
    let tree = workspace::tree(&root, state.tree_options()).map_err(err)?;
    let watcher = watcher::start(app, state.self_writes.clone(), &root)?;
    *state.watcher.lock().unwrap() = Some(watcher);
    *state.root.lock().unwrap() = Some(root.clone());
    // A new workspace starts with nothing remembered from the last one.
    *state.session.lock().unwrap() = Arc::default();
    // The last workspace's Terminals end with it (ADR-0012), whatever the page does.
    state.terminals.close_all();
    // Covers private env files created before HttpDesk handled workspaces inside a repo.
    let gitignore_updated = env::ensure_gitignored(&root).unwrap_or(false);

    let mut settings = state.settings.lock().unwrap();
    settings.recent_workspaces.retain(|p| p != &root);
    settings.recent_workspaces.insert(0, root.clone());
    settings.recent_workspaces.truncate(10);
    // The workspace is open either way; a lost recents entry isn't worth failing for.
    let _ = persist_settings(app, &settings);
    Ok(WorkspaceInfo { root, tree, gitignore_updated })
}

#[tauri::command]
async fn get_tree<R: tauri::Runtime>(app: AppHandle<R>) -> CmdResult<TreeNode> {
    off_main(app, |state| workspace::tree(&state.root()?, state.tree_options()).map_err(err)).await
}

#[tauri::command]
async fn search_requests<R: tauri::Runtime>(app: AppHandle<R>, query: String) -> CmdResult<Vec<SearchHit>> {
    off_main(app, move |state| Ok(workspace::search(&state.root()?, &query))).await
}

/// A document as the app has it, unsaved edits included.
#[derive(Debug, Deserialize)]
struct OpenDoc {
    path: PathBuf,
    file: HttpFile,
}

/// Find usages: every `{{name}}` reference in the workspace's `.http` files and
/// env files. `open` documents are searched as given instead of from disk.
#[tauri::command]
async fn find_usages<R: tauri::Runtime>(app: AppHandle<R>, name: String, open: Vec<OpenDoc>) -> CmdResult<Vec<Usage>> {
    let open: Vec<_> = open.into_iter().map(|d| (d.path, d.file)).collect();
    off_main(app, move |state| Ok(workspace::usages(&state.root()?, &name, &open))).await
}

/// A document as the app has it for the Problems panel: the text of its file view
/// (which may not parse), or else its file, unsaved edits included.
#[derive(Debug, Deserialize)]
struct OpenText {
    path: PathBuf,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    file: Option<HttpFile>,
}

impl OpenText {
    fn text(self) -> Option<(PathBuf, String)> {
        let text = self.text.or_else(|| self.file.map(|f| httpdesk_core::serialize(&f)))?;
        Some((self.path, text))
    }
}

/// The Problems panel: every `.http` file in the workspace with problems or lines that
/// behave differently in VS Code or Rider, by line in the file. `open` documents are
/// read as given instead of from disk. Parsing happens on the blocking pool.
#[tauri::command]
async fn workspace_problems<R: tauri::Runtime>(
    app: AppHandle<R>,
    open: Vec<OpenText>,
) -> CmdResult<Vec<workspace::FileProblems>> {
    let open: Vec<_> = open.into_iter().filter_map(OpenText::text).collect();
    off_main(app, move |state| Ok(workspace::problems(&state.root()?, &open))).await
}

/// [`workspace_problems`] of one file, after an edit (`text` or `file`: as the app has
/// it) or a change on disk (neither: read from disk). None if it isn't there.
#[tauri::command]
async fn file_problems<R: tauri::Runtime>(
    app: AppHandle<R>,
    path: PathBuf,
    text: Option<String>,
    file: Option<HttpFile>,
) -> CmdResult<Option<workspace::FileProblems>> {
    off_main(app, move |state| {
        let path = state.confine_entry(&path)?;
        let text = match (OpenText { path: path.clone(), text, file }).text() {
            Some((_, text)) => text,
            None => match std::fs::read_to_string(&path) {
                Ok(text) => text,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
            },
        };
        Ok(Some(workspace::file_problems(&path, &text)))
    })
    .await
}

// ------------------------------------------------------------------ files

#[tauri::command]
fn read_http_file(state: State<'_, AppState>, path: PathBuf) -> CmdResult<HttpFile> {
    let path = state.confine_entry(&path)?;
    let text = std::fs::read_to_string(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    Ok(httpdesk_core::parse(&text))
}

/// Serializes and writes the file, returning it re-parsed (fresh `raw` snapshots).
#[tauri::command]
fn save_http_file(state: State<'_, AppState>, path: PathBuf, file: HttpFile) -> CmdResult<HttpFile> {
    let path = state.confine_write(&path)?;
    let text = httpdesk_core::try_serialize(&file).map_err(err)?;
    state.write_file(&path, &text)?;
    Ok(httpdesk_core::parse(&text))
}

/// A request's Source view text: the text before it and its block, as written
/// where the request still matches it, else rendered. [`parse_request`] reads it back.
#[tauri::command]
async fn request_source(request: Request) -> String {
    httpdesk_core::request_source(&request)
}

/// The constructs in `request`'s source (as [`request_source`] gives it, so lines
/// match) and how VS Code and Rider treat each: the Source view's gutter markers and
/// the check strip's portability note.
#[tauri::command]
async fn request_portability(request: Request) -> Vec<httpdesk_core::portability::PortabilityMark> {
    httpdesk_core::portability::request_portability(&request)
}

// The text commands below are `async` so they run off the main thread: a whole
// file's text (the file view's, read after each pause in typing) takes long enough
// to read that the window would otherwise wait on it.

/// The constructs in `text` (a Source view's typed text, which may not read as a
/// request) and how VS Code and Rider treat each, as [`request_portability`] gives them.
#[tauri::command]
async fn portability_text(text: String) -> Vec<httpdesk_core::portability::PortabilityMark> {
    httpdesk_core::portability::portability(&text)
}

/// The first request in `text` (a Source view's, a History entry's source text) and
/// the problems found reading it; no request when the text has no request line.
#[tauri::command]
async fn parse_request(text: String) -> httpdesk_core::ParsedRequest {
    httpdesk_core::parse_request(&text)
}

/// A file view's text read as a whole `.http` file, with the problems found reading
/// it. [`file_text`] writes the file back as this text, byte for byte.
#[tauri::command]
async fn parse_file_text(text: String) -> httpdesk_core::ParsedFile {
    httpdesk_core::parse_with_problems(&text)
}

/// A whole file's text, as saving would write it (untouched requests as written).
#[tauri::command]
async fn file_text(file: HttpFile) -> String {
    httpdesk_core::serialize(&file)
}

/// What reading `request`'s source finds: its problems, and the files its body is
/// read from (`httpdesk_core::request_problems`), for the check strip and the Source
/// view's underlines.
#[tauri::command]
async fn request_problems(request: Request) -> httpdesk_core::RequestProblems {
    httpdesk_core::request_problems(&request)
}

/// Whether body file `path` (as written after `<`, variables resolved) exists, found as
/// a send finds it: relative to the folder of `.http` file `file`, a workspace file.
#[tauri::command]
fn body_file_exists(state: State<'_, AppState>, file: PathBuf, path: String) -> CmdResult<bool> {
    let file = state.confine_entry(&file)?;
    let dir = file.parent().unwrap_or(&file);
    Ok(httpdesk_core::exec::body_file_path(dir, &path).is_file())
}

#[tauri::command]
fn create_file(state: State<'_, AppState>, path: PathBuf, content: String) -> CmdResult<()> {
    let path = state.confine_write(&path)?;
    if path.exists() {
        return Err(format!("{} already exists", path.display()));
    }
    state.write_file(&path, &content)
}

#[tauri::command]
fn create_dir(state: State<'_, AppState>, path: PathBuf) -> CmdResult<()> {
    let path = state.confine_entry(&path)?;
    if path.exists() {
        return Err(format!("{} already exists", path.display()));
    }
    state.self_writes.creating_dir(&path);
    std::fs::create_dir_all(&path).map_err(err)
}

#[tauri::command]
fn rename_path(state: State<'_, AppState>, from: PathBuf, to: PathBuf) -> CmdResult<()> {
    let (from, to) = (state.confine_entry(&from)?, state.confine_entry(&to)?);
    if to.exists() && !confine::is_case_only_rename(&from, &to) {
        return Err(format!("{} already exists", to.display()));
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(err)?;
    }
    state.self_writes.moving(&from, &to);
    std::fs::rename(&from, &to).map_err(|e| format!("Could not move {}: {e}", from.display()))
}

/// Moves a file or folder to the OS trash. Never unlinks: if the trash is
/// unavailable it says so, and the UI asks before calling `delete_permanently`.
#[tauri::command]
async fn delete_path<R: tauri::Runtime>(app: AppHandle<R>, path: PathBuf) -> CmdResult<DeleteOutcome> {
    off_main(app, move |state| {
        let path = state.confine_entry(&path)?;
        state.self_writes.removing(&path);
        deleting::to_trash(&*state.trash.get(), &path)
    })
    .await
}

/// Undo of a Delete: moves trash item `item` (as `delete_path` reported it) back to
/// `path`, where it was. Never over anything there: it reports `pathTaken` instead.
#[tauri::command]
async fn restore_from_trash<R: tauri::Runtime>(
    app: AppHandle<R>,
    item: String,
    path: PathBuf,
) -> CmdResult<RestoreOutcome> {
    off_main(app, move |state| {
        let path = state.confine_entry(&path)?;
        state.self_writes.restoring(&path);
        deleting::restore(&*state.trash.get(), &item, &path)
    })
    .await
}

/// Unlinks a file or folder. Only called after the user confirms it.
#[tauri::command]
async fn delete_permanently<R: tauri::Runtime>(app: AppHandle<R>, path: PathBuf) -> CmdResult<()> {
    off_main(app, move |state| {
        let path = state.confine_entry(&path)?;
        state.self_writes.removing(&path);
        deleting::delete_permanently(&path)
    })
    .await
}

/// What File → Add Agent Instructions… would write in the workspace folder (ADR-0017).
#[tauri::command]
async fn agent_instructions_plan<R: tauri::Runtime>(app: AppHandle<R>) -> CmdResult<agent_instructions::Plan> {
    off_main(app, |state| agent_instructions::plan(&state.root()?)).await
}

/// Writes the Agent instructions the user confirmed, `plan`, refused if the workspace
/// folder's files no longer give that plan. Only ever called from that confirmation.
#[tauri::command]
async fn add_agent_instructions<R: tauri::Runtime>(app: AppHandle<R>, plan: agent_instructions::Plan) -> CmdResult<()> {
    off_main(app, move |state| agent_instructions::apply(&state.root()?, &plan)).await
}

#[tauri::command]
fn path_exists(path: PathBuf) -> bool {
    path.exists()
}

// ------------------------------------------------------------------ environments

/// The workspace folder `dir` names (relative to the root, `/`-separated; the root when
/// missing or empty), confined to the workspace.
fn env_folder(state: &AppState, dir: Option<&str>) -> CmdResult<PathBuf> {
    let root = state.root()?;
    let Some(dir) = dir.filter(|d| !d.is_empty()) else { return Ok(root) };
    let path = state.confine(&dir.split('/').collect::<PathBuf>())?;
    if !path.is_dir() {
        return Err(format!("{dir} is not a folder of the workspace"));
    }
    Ok(path)
}

/// The environments in folder `dir`'s own pair of files (the root's by default): what
/// the Environments modal edits.
#[tauri::command]
fn load_environments(state: State<'_, AppState>, dir: Option<String>) -> CmdResult<EnvironmentSet> {
    env::load(&env_folder(&state, dir.as_deref())?).map_err(err)
}

/// The environments of the requests in each folder below the root that has env files
/// (ADR-0004); a request uses its nearest folder's, or the root's (`load_environments`).
#[tauri::command]
async fn load_folder_environments<R: tauri::Runtime>(app: AppHandle<R>) -> CmdResult<Vec<env::FolderEnvironments>> {
    off_main(app, |state| env::load_folders(&state.root()?).map_err(err)).await
}

/// Saves `set` as folder `dir`'s own pair of files (the root's by default).
#[tauri::command]
fn save_environments(state: State<'_, AppState>, set: EnvironmentSet, dir: Option<String>) -> CmdResult<SaveReport> {
    let root = state.root()?;
    let folder = env_folder(&state, dir.as_deref())?;
    env::save_folder(&root, &folder, &set, state.recording_env_writes()).map_err(err)
}

// ------------------------------------------------------------------ execution

/// Payload of the `send-progress` event: body bytes received so far on the
/// wire for an in-flight send. Emitted at most ~10 times a second (see
/// `exec::PROGRESS_INTERVAL`) and never after the send returns.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SendProgress {
    run_id: String,
    received: usize,
}

/// Payload of the `sign-in-waiting` event: the send `run_id` is waiting for the user to
/// sign in at identity provider `host` in their browser (ADR-0013), or with no `host`
/// has stopped waiting. A send that never needs a sign-in emits none.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SignInWaiting {
    run_id: String,
    host: Option<String>,
}

/// What a tab's send `run_id` may do to get an Auth configuration's token: open the
/// identity provider's page in the user's browser, and tell the page it is waiting on
/// the sign-in. A Run gets [`AuthHost::default`] instead, which opens nothing.
fn signing_in<R: tauri::Runtime>(app: &AppHandle<R>, run_id: &str) -> AuthHost {
    let (opener, emitter, run_id) = (app.clone(), app.clone(), run_id.to_string());
    AuthHost {
        open_url: Some(Arc::new(move |url: &str| opener.state::<AppState>().browser.open(&opener, url))),
        on_sign_in: Some(Arc::new(move |host: Option<&str>| {
            let waiting = SignInWaiting { run_id: run_id.clone(), host: host.map(str::to_string) };
            let _ = emitter.emit("sign-in-waiting", waiting);
        })),
        ..AuthHost::default()
    }
}

/// What sends and runs share: the open workspace and its settings, whether its scripts
/// run (trusted, or skipped by the user's choice), the selected environment, and the
/// Session they start in, which they keep even if another workspace opens meanwhile.
/// `auth` is what acquiring a token may do: sign the user in, for a tab's send only.
fn send_context(state: &AppState, environment: Option<String>, skip_scripts: bool, auth: AuthHost) -> SendContext {
    let root = state.root.lock().unwrap().clone();
    let (settings, trusted) = {
        let s = state.settings.lock().unwrap();
        let trusted = root.as_ref().is_some_and(|r| s.trusted_workspaces.contains(&r.to_string_lossy().into_owned()));
        (s.exec.clone(), trusted)
    };
    let scripts = match (skip_scripts, trusted) {
        (true, _) => Scripts::Skip,
        (false, true) => Scripts::Run,
        (false, false) => Scripts::Untrusted,
    };
    SendContext {
        root,
        environment,
        settings,
        scripts,
        session: state.session(),
        clients: state.clients.clone(),
        auth,
        sender: Sender::User,
    }
}

/// Keeps a send's body for the viewer, by response id, until it's released (ADR-0006).
fn keep_body(state: &AppState, sent: &Sent) {
    let response = &sent.response;
    let body =
        KeptBody { bytes: sent.body.clone(), content_type: response.content_type.clone(), kind: response.body_kind };
    state.bodies.lock().unwrap().push(response.id.clone(), body);
}

/// The resolved preview: what `send_request` would send, without sending it (see
/// `exec::preview`). Off the main thread, since it reads the environment files.
#[tauri::command]
async fn preview_request<R: tauri::Runtime>(
    app: AppHandle<R>,
    request: Request,
    file_path: Option<PathBuf>,
    file_variables: Vec<Variable>,
    environment: Option<String>,
    request_key: Option<String>,
    request_names: Option<Vec<String>>,
) -> CmdResult<exec::RequestPreview> {
    off_main(app, move |state| {
        let root = state.root.lock().unwrap().clone();
        let out = Outgoing {
            request,
            file_path,
            file_variables,
            request_names: request_names.unwrap_or_default(),
            request_key,
        };
        let scope = send::scope(root.as_deref(), environment.as_deref(), &state.session(), &out).map_err(err)?;
        let mut preview = exec::preview(&out.request, scope.resolver);
        preview.warnings.splice(0..0, scope.env_warning);
        Ok(preview)
    })
    .await
}

/// Whether a Terminal send of this request would stop at a server the Session's values
/// it uses (Prompt answers, Acquired tokens) haven't gone to (`send::new_server`,
/// ADR-0016): the server and what would go there, or null. The page asks the user before
/// the send, and sends with `allowedServer` once they allow it. Off the main thread,
/// since it reads the environment files.
#[tauri::command]
async fn new_server<R: tauri::Runtime>(
    app: AppHandle<R>,
    request: Request,
    file_path: Option<PathBuf>,
    file_variables: Vec<Variable>,
    environment: Option<String>,
    request_key: Option<String>,
    request_names: Option<Vec<String>>,
) -> CmdResult<Option<NewServer>> {
    off_main(app, move |state| {
        let root = state.root.lock().unwrap().clone();
        let out = Outgoing {
            request,
            file_path,
            file_variables,
            request_names: request_names.unwrap_or_default(),
            request_key,
        };
        let terminal = Sender::Terminal { allowed_server: None };
        Ok(send::new_server(root.as_deref(), environment.as_deref(), &state.session(), &out, &terminal))
    })
    .await
}

/// Notes in the Session that the values only it holds which a send of `request` uses
/// (Prompt answers, Acquired tokens) may go to server `origin`, as the user allowed
/// before a Terminal run (`send::allow_server`, ADR-0016). Nothing when the request no
/// longer goes there. Off the main thread, since it reads the environment files.
// Each argument is a field of the IPC call (`RequestArgs` in src/lib/api.ts, and `origin`).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn allow_server<R: tauri::Runtime>(
    app: AppHandle<R>,
    request: Request,
    file_path: Option<PathBuf>,
    file_variables: Vec<Variable>,
    environment: Option<String>,
    request_key: Option<String>,
    request_names: Option<Vec<String>>,
    origin: String,
) -> CmdResult<()> {
    off_main(app, move |state| {
        let root = state.root.lock().unwrap().clone();
        let out = Outgoing {
            request,
            file_path,
            file_variables,
            request_names: request_names.unwrap_or_default(),
            request_key,
        };
        send::allow_server(root.as_deref(), environment.as_deref(), &state.session(), &out, &origin);
        Ok(())
    })
    .await
}

/// Sends one request from a tab the way every send goes (`send::send`, shared with
/// runs), keeps its body for the viewer, and records it in History once it has
/// finished, however it ended, if anything went out (a user's Run's sends aren't
/// recorded; a Terminal run's are, by `run_requests`), unless it's marked `# @no-log` or the History switch is off then.
/// Unlike other commands, a failed send is a classified `{ kind, message, details }`
/// object (see `ExecError`), so the viewer can explain it and offer the fix.
// Each argument is a field of the IPC call (`RequestArgs` in src/lib/api.ts).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn send_request<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    run_id: String,
    request: Request,
    file_path: Option<PathBuf>,
    file_variables: Vec<Variable>,
    environment: Option<String>,
    request_key: Option<String>,
    request_names: Option<Vec<String>>,
    skip_scripts: Option<bool>,
    // The Terminal a Terminal send was made for (ADR-0016): the page says so when it
    // sends what a Terminal's `httpdesk send` asked for, with the Terminal number its
    // tab shows (the page's, not the shell's id for it) and its Terminal name then. History marks the entry
    // with it; the page is trusted with it, as with everything it sends.
    origin: Option<history::Origin>,
    // For a Terminal send: the server (origin) the user just allowed it to take the
    // Session's values to, after `new_server` named it (ADR-0016, `servers`).
    allowed_server: Option<String>,
) -> Result<HttpResponse, ExecError> {
    let mut ctx = send_context(&state, environment, skip_scripts.unwrap_or(false), signing_in(&app, &run_id));
    if origin.is_some() {
        ctx.sender = Sender::Terminal { allowed_server };
    }
    let out =
        Outgoing { request, file_path, file_variables, request_names: request_names.unwrap_or_default(), request_key };
    let (progress_id, emitter) = (run_id.clone(), app.clone());
    let on_progress = move |received| {
        let _ = emitter.emit("send-progress", SendProgress { run_id: progress_id.clone(), received });
    };
    // Recorded only with the History switch on now and when the send finishes.
    let pending = history::Pending::begin(ctx.root.as_deref(), &out)
        .filter(|_| state.settings.lock().unwrap().history.enabled)
        .map(|p| p.from_terminal(origin.clone()));
    // Any send from a tab notes what to mask, recorded or not: a Terminal send's request
    // goes back masked, and a failed send's reason is told outside the window masked. A
    // Terminal send keeps its body as a recorded one does, so that it is masked whole
    // before it is cut (`history::masked_request`).
    let attempt = Arc::new(match pending.is_some() || origin.is_some() {
        true => send::Attempt::for_history(),
        false => send::Attempt::masking(),
    });
    let task = {
        let attempt = attempt.clone();
        tokio::spawn(async move { send::send_attempt(&ctx, out, on_progress, &attempt).await })
    };
    state.running.lock().unwrap().insert(run_id.clone(), task.abort_handle());
    let result = task.await;
    state.running.lock().unwrap().remove(&run_id);

    let finished = match &result {
        Ok(Ok(sent)) => Some(history::Finished::Sent(sent)),
        Ok(Err(e)) => Some(history::Finished::Failed(e)),
        Err(e) if e.is_cancelled() => Some(history::Finished::Cancelled),
        Err(_) => None,
    };
    if origin.is_some() {
        let sent = result.as_ref().ok().and_then(|sent| sent.as_ref().ok());
        if let Some(request) = httpdesk_core::history::masked_request(&attempt, sent) {
            state.masked_sent.lock().unwrap().insert(run_id.clone(), request);
        }
    }
    let masked_error = match &result {
        Ok(Err(e)) => httpdesk_core::history::masked_error(&attempt, e),
        Err(e) if !e.is_cancelled() => httpdesk_core::history::masked_error(&attempt, &ExecError::Other(e.to_string())),
        _ => None,
    };
    if let Some(error) = masked_error {
        state.masked_errors.lock().unwrap().insert(run_id.clone(), error);
    }
    let (recording, retention) = {
        let settings = state.settings.lock().unwrap();
        (settings.history.enabled, settings.history.retention())
    };
    if let Some(entry) = pending.filter(|_| recording).zip(finished).and_then(|(p, f)| p.finish(&attempt, f)) {
        state.history.record(entry, retention);
    }

    match result {
        Ok(Ok(sent)) => {
            keep_body(&state, &sent);
            Ok(sent.response)
        }
        Ok(Err(e)) => Err(e),
        Err(e) if e.is_cancelled() => Err(ExecError::Other("Request cancelled".into())),
        Err(e) => Err(ExecError::Other(e.to_string())),
    }
}

/// The request Terminal send `run_id` put on the wire, masked as History masks it
/// (`history::masked_request`), for the page to hand the Terminal's program: handed
/// over once. Null for a send that wasn't a Terminal's, or put nothing on the wire.
#[tauri::command]
fn masked_sent_request(state: State<'_, AppState>, run_id: String) -> Option<exec::SentRequest> {
    state.masked_sent.lock().unwrap().remove(&run_id)
}

/// Why send `run_id` from a tab failed, as the `SendError` it failed with, masked as
/// History masks it (`history::masked_error`): what the page tells a Terminal's program
/// (`httpdesk send`, `httpdesk response`), the window showing the error as it is.
/// Handed over once. Null for a send that didn't fail, or was cancelled.
#[tauri::command]
fn masked_send_error(state: State<'_, AppState>, run_id: String) -> Option<httpdesk_core::history::MaskedSendError> {
    state.masked_errors.lock().unwrap().remove(&run_id)
}

/// What a Run sends: its requests in order (each as the webview's `RequestArgs`
/// without the environment: from its open tab's edits, or its file on disk), and the
/// environment they're all sent with. A Run file, folder or selection differ only in
/// which requests the webview lists.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunSelection {
    requests: Vec<Outgoing>,
    environment: Option<String>,
}

/// How a Run goes. `skip_scripts`: the user chose to run without scripts (as "Send
/// without scripts"). `delay_ms`: the wait between requests. `stop_on_failure`: end
/// the run at the first request that fails (see `run::RunOptions`).
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct RunOptions {
    skip_scripts: bool,
    delay_ms: u64,
    stop_on_failure: bool,
}

/// Payload of the `run-progress` event: what happened to request `index` of run `run_id`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RunProgress {
    run_id: String,
    index: usize,
    #[serde(flatten)]
    state: RunProgressState,
}

/// One request's progress in a Run (see `run::RunEvent`): `sending`, then `sent` (with
/// the response, its body kept for the viewer), `failed` (blocked or no response) or
/// `cancelled` (stopped while sending). `failed` is GLOSSARY's: a 4xx or 5xx alone isn't.
/// A `sent` of a Terminal run carries its request as sent and a `failed` why it
/// failed, each masked as History masks it, for the page to tell a Terminal's program
/// (`httpdesk response`, a Terminal run's rows), as `masked_sent_request` and
/// `masked_send_error` give a send's.
#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
enum RunProgressState {
    Sending,
    #[serde(rename_all = "camelCase")]
    Sent {
        response: Box<HttpResponse>,
        failed: bool,
        sent_request: Option<exec::SentRequest>,
    },
    #[serde(rename_all = "camelCase")]
    Failed {
        error: serde_json::Value,
        masked_error: Option<httpdesk_core::history::MaskedSendError>,
    },
    Cancelled,
}

/// What `run_requests` returns once a Run ends: whether it was stopped, and each of
/// its requests as an export shows it (`run::RequestReport`: no response body, no
/// Secret value), those it never reached included.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunSummary {
    cancelled: bool,
    requests: Vec<RequestReport>,
}

/// Runs `selection` (GLOSSARY "Run"): sends each request in order through the same flow
/// as `send_request`, carrying the Session from each to the next, and reports each
/// one's progress as `run-progress` events. `cancel_request(run_id)` stops it, the
/// request in flight included. The Production confirmation and the prompts happen in
/// the webview before it starts.
#[tauri::command]
async fn run_requests<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    run_id: String,
    selection: RunSelection,
    options: Option<RunOptions>,
    // The Terminal a Terminal run was started for (`httpdesk run`, ADR-0016), as for
    // `send_request`. Its sends are a Terminal's, not the user's: one that would take a
    // value only the Session holds to a new server is a blocked send (`NewServer`), and
    // each is recorded in History marked with it, as a Terminal send is.
    origin: Option<history::Origin>,
) -> CmdResult<RunSummary> {
    let options = options.unwrap_or_default();
    // A Run never waits for the user: a request that would need a sign-in is a blocked send.
    let mut ctx = send_context(&state, selection.environment, options.skip_scripts, AuthHost::default());
    if origin.is_some() {
        ctx.sender = Sender::Terminal { allowed_server: None };
    }
    let cancel = run::Cancel::default();
    state.runs.lock().unwrap().insert(run_id.clone(), cancel.clone());
    let run_options = run::RunOptions {
        delay: std::time::Duration::from_millis(options.delay_ms),
        stop_on_failure: options.stop_on_failure,
    };
    let on_event = |index, event| {
        let state = match event {
            RunEvent::Sending => RunProgressState::Sending,
            RunEvent::Sent { sent, failed, masked_request } => {
                keep_body(&app.state::<AppState>(), &sent);
                RunProgressState::Sent { response: Box::new(sent.response), failed, sent_request: masked_request }
            }
            RunEvent::Failed { error, masked } => RunProgressState::Failed {
                error: serde_json::to_value(&error).unwrap_or_default(),
                masked_error: masked,
            },
            RunEvent::Cancelled => RunProgressState::Cancelled,
        };
        let _ = app.emit("run-progress", RunProgress { run_id: run_id.clone(), index, state });
    };
    let report = match origin {
        // A Terminal run's sends are recorded in History, as a Terminal send's are; a
        // user's Run records nothing.
        Some(origin) => {
            let history_on = || state.settings.lock().unwrap().history.enabled;
            let mut record = |entry| {
                let retention = state.settings.lock().unwrap().history.retention();
                state.history.record(entry, retention);
            };
            let terminal = run::TerminalRun { origin, history_on: &history_on, record: &mut record };
            run::run_from_terminal(&ctx, selection.requests, run_options, &cancel, terminal, on_event).await
        }
        None => run::run(&ctx, selection.requests, run_options, &cancel, on_event).await,
    };
    state.runs.lock().unwrap().remove(&run_id);
    Ok(RunSummary { cancelled: report.cancelled, requests: report.requests })
}

/// The formats a Run's results export as.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum ExportFormat {
    Junit,
    Json,
}

/// Writes a Run's results (`run_requests`' `requests`) to `path`, which the user picked
/// in the save dialog, as JUnit XML or JSON. Not confined to the workspace, like a
/// saved response body.
#[tauri::command]
async fn export_run<R: tauri::Runtime>(
    app: AppHandle<R>,
    requests: Vec<RequestReport>,
    format: ExportFormat,
    path: PathBuf,
) -> CmdResult<()> {
    off_main(app, move |state| {
        let text = match format {
            ExportFormat::Junit => run::export::junit(&requests),
            ExportFormat::Json => run::export::json(&requests),
        };
        state.write_file(&path, &text)
    })
    .await
}

/// Where the scripts of a request in `file_path` read their files from: its
/// folder (the root for a request in no file), inside the open workspace.
fn script_files(state: &AppState, file_path: Option<&Path>) -> CmdResult<ScriptFiles> {
    let root = state.root()?;
    let dir = file_path.and_then(Path::parent).map_or_else(|| root.clone(), Path::to_path_buf);
    Ok(ScriptFiles::new(Some(&root), &dir))
}

/// The Scripts editor's check of a script file reference (`path`, as a request in
/// `file_path` writes it): an error says why it can't run (missing, not a file,
/// outside the workspace).
#[tauri::command]
async fn check_script_file<R: tauri::Runtime>(
    app: AppHandle<R>,
    file_path: Option<PathBuf>,
    path: String,
) -> CmdResult<()> {
    off_main(app, move |state| script_files(state, file_path.as_deref())?.locate(&path).map(drop)).await
}

/// Opens a link from Terminal output in the default browser (ADR-0012). Only an
/// `http` or `https` URL: see `opening.rs`.
#[tauri::command]
async fn open_terminal_link<R: tauri::Runtime>(app: AppHandle<R>, url: String) -> CmdResult<()> {
    let handle = app.clone();
    off_main(app, move |state| state.browser.open(&handle, &url)).await
}

/// Open in default app (#290) for a file the Explorer lists: only an existing file
/// inside the workspace, and never one the OS would run (`workspace::runs_as_program`),
/// whatever the page asks. The webview itself can't open paths.
#[tauri::command]
async fn open_in_default_app<R: tauri::Runtime>(app: AppHandle<R>, path: PathBuf) -> CmdResult<()> {
    let handle = app.clone();
    off_main(app, move |state| {
        let path = state.confine_entry(&path)?;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !path.is_file() {
            return Err(format!("{name} isn't a file"));
        }
        if workspace::runs_as_program(&path) {
            return Err(format!("{name} would run as a program, so HttpDesk doesn't open it"));
        }
        state.opener.open_in_default_app(&handle, &paths::simplified(&path))
    })
    .await
}

/// "Open in default editor" for a script file reference, checked like
/// `check_script_file`. Only a `.js` file is opened: the default app for other
/// kinds (`.command`, `.app`, …) may run them.
#[tauri::command]
async fn open_script_file<R: tauri::Runtime>(
    app: AppHandle<R>,
    file_path: Option<PathBuf>,
    path: String,
) -> CmdResult<()> {
    let handle = app.clone();
    off_main(app, move |state| {
        let target = script_files(state, file_path.as_deref())?.locate(&path)?;
        if !target.extension().is_some_and(|e| e.eq_ignore_ascii_case("js")) {
            return Err("Only .js script files can be opened from HttpDesk".into());
        }
        state.opener.open(&handle, &paths::simplified(&target))
    })
    .await
}

/// The Prompt variable answers the Session holds for a request, by name. The
/// request key is the webview's key for the request (`_key`).
#[tauri::command]
fn prompt_answers(state: State<'_, AppState>, request_key: String) -> HashMap<String, String> {
    state.session().prompt_answers().get(&request_key)
}

/// Remembers answers to a request's Prompt variables in the Session, alongside any it
/// already holds, for its next sends. Kept in memory only.
#[tauri::command]
fn answer_prompts(state: State<'_, AppState>, request_key: String, answers: HashMap<String, String>) {
    state.session().prompt_answers().answer(&request_key, answers);
}

/// Forgets a request's Prompt variable answers, so its next send asks again.
#[tauri::command]
fn forget_prompt_answers(state: State<'_, AppState>, request_key: String) {
    state.session().prompt_answers().forget(&request_key);
}

/// The Session panel's Named exchanges: each named request with a latest exchange,
/// by file, then name, with its status and when it arrived.
#[tauri::command]
fn named_exchanges(state: State<'_, AppState>) -> Vec<httpdesk_core::exchange::NamedExchange> {
    state.session().exchanges().list()
}

/// Forgets the latest exchange of the request named `name` in `file_path`, so its
/// Request variables read as unsent. False if there was none.
#[tauri::command]
fn remove_named_exchange(state: State<'_, AppState>, file_path: PathBuf, name: String) -> bool {
    state.session().exchanges().remove(&file_path, &name)
}

/// Forgets every named request's latest exchange.
#[tauri::command]
fn clear_named_exchanges(state: State<'_, AppState>) {
    state.session().exchanges().clear();
}

/// Shows the latest exchange of the request named `name` in `file_path` again: its
/// response as the viewer showed it, under a new id whose body (the exchange's own,
/// not copied) is kept like any response's until released (ADR-0006). A tab showing
/// the original response keeps it, and releasing either leaves the other.
#[tauri::command]
fn open_exchange(state: State<'_, AppState>, file_path: PathBuf, name: String) -> CmdResult<HttpResponse> {
    let exchange = state
        .session()
        .exchanges()
        .latest(&file_path, &name)
        .ok_or_else(|| format!("`{name}` has no exchange in this Session"))?;
    let reopened = Sent { response: exchange.reopened(), body: exchange.response_body.clone() };
    keep_body(&state, &reopened);
    Ok(reopened.response)
}

/// The open workspace's History entries that `query` asks for, newest first.
#[tauri::command]
async fn list_history(
    state: State<'_, AppState>,
    query: history::Query,
) -> CmdResult<Vec<httpdesk_core::history::Summary>> {
    let root = state.root()?;
    state.history.read(move |store| store.list(&root, &query)).await
}

/// History entry `id` of the open workspace, whole, to show read-only. Its response
/// is a response of its own, under a new id whose body is kept like any response's
/// until released (ADR-0006).
#[tauri::command]
async fn open_history_entry(state: State<'_, AppState>, id: i64) -> CmdResult<httpdesk_core::history::Entry> {
    let root = state.root()?;
    let entry = state
        .history
        .read(move |store| store.get(&root, id))
        .await?
        .ok_or_else(|| "This History entry no longer exists".to_string())?;
    if let (Some(response), Some(body)) = (&entry.response, &entry.body) {
        keep_body(&state, &Sent { response: response.clone(), body: body.clone() });
    }
    Ok(entry)
}

/// Where History is kept on disk, for Settings to show; null when the app has no
/// config folder.
#[tauri::command]
fn history_location(state: State<'_, AppState>) -> Option<PathBuf> {
    state.history.location()
}

/// Deletes History entry `id` of the open workspace, from disk too. Opened, it stays
/// readable until released (ADR-0006).
#[tauri::command]
async fn delete_history_entry(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let root = state.root()?;
    state.history.read(move |store| store.delete(&root, id)).await
}

/// Deletes the open workspace's History (the History view's Clear workspace
/// history), from disk too. Entries open in a viewer stay until released.
#[tauri::command]
async fn clear_workspace_history(state: State<'_, AppState>) -> CmdResult<()> {
    let root = state.root()?;
    state.history.read(move |store| store.clear_workspace(&root)).await
}

/// Deletes every workspace's History (Settings → Clear all history, or turning
/// History off with Delete). Entries open in a viewer stay until released.
#[tauri::command]
async fn clear_all_history(state: State<'_, AppState>) -> CmdResult<()> {
    state.history.read(|store| store.clear_all()).await
}

/// What Request variable `reference` (trimmed, without braces) of a request in
/// `file_path` reads now, for its hover: unsent, its value and the exchange it comes
/// from, or why it matches nothing. Null when it isn't a Request variable. Off the
/// main thread, since it may parse a body.
#[tauri::command]
async fn request_variable<R: tauri::Runtime>(
    app: AppHandle<R>,
    file_path: PathBuf,
    reference: String,
) -> CmdResult<Option<httpdesk_core::exchange::Reading>> {
    off_main(app, move |state| Ok(state.session().exchanges().read(&file_path, &reference))).await
}

/// The shape of the latest exchange of the request named `name` in `file_path`, in the
/// Session: its status, when it arrived, and each side's header names and JSON keys,
/// which its Request variables' paths complete from. Null when it hasn't been sent.
/// Off the main thread, since it parses the bodies.
#[tauri::command]
async fn exchange_shape<R: tauri::Runtime>(
    app: AppHandle<R>,
    file_path: PathBuf,
    name: String,
) -> CmdResult<Option<httpdesk_core::exchange::ExchangeShape>> {
    off_main(app, move |state| Ok(state.session().exchanges().latest(&file_path, &name).map(|e| e.shape()))).await
}

/// The cookies in the Session's jar, for the Session panel: unexpired ones, by
/// domain, then path, then name.
#[tauri::command]
fn session_cookies(state: State<'_, AppState>) -> Vec<StoredCookie> {
    state.session().cookies().list()
}

/// Deletes one cookie from the Session's jar, so later sends don't carry it.
/// False if there was no such cookie.
#[tauri::command]
fn delete_cookie(state: State<'_, AppState>, domain: String, path: String, name: String) -> bool {
    state.session().cookies().remove(&domain, &path, &name)
}

/// Deletes every cookie in the Session's jar.
#[tauri::command]
fn clear_cookies(state: State<'_, AppState>) {
    state.session().cookies().clear();
}

/// A Global variable, as the Session panel lists it.
#[derive(Serialize)]
struct GlobalVariable {
    name: String,
    value: String,
}

/// The Session's Global variables, for the Session panel and the editor's variable
/// checks: by name.
#[tauri::command]
fn session_globals(state: State<'_, AppState>) -> Vec<GlobalVariable> {
    state.session().globals().list().into_iter().map(|(name, value)| GlobalVariable { name, value }).collect()
}

/// Deletes one Global variable, so later sends don't use it. False if it wasn't set.
#[tauri::command]
fn delete_global(state: State<'_, AppState>, name: String) -> bool {
    state.session().globals().remove(&name)
}

/// Deletes every Global variable.
#[tauri::command]
fn clear_globals(state: State<'_, AppState>) {
    state.session().globals().clear();
}

/// Empties the whole Session (Clear session): every section, cookies, Global
/// variables and prompt answers included.
#[tauri::command]
fn clear_session(state: State<'_, AppState>) {
    state.session().clear();
}

#[tauri::command]
/// Cancels the send or stops the Run with this id (a Run's request in flight included).
fn cancel_request(state: State<'_, AppState>, run_id: String) {
    if let Some(handle) = state.running.lock().unwrap().remove(&run_id) {
        handle.abort();
    }
    if let Some(cancel) = state.runs.lock().unwrap().remove(&run_id) {
        cancel.cancel();
    }
}

/// The error for a response id whose body has been released (or never stored).
const RESPONSE_GONE: &str = "Response is no longer available";

/// Drops response `response_id`'s body and everything cached from it (its parsed
/// JSON and key completion). The webview calls it once no tab shows the response:
/// its tab closed, got a newer response, or closed with the workspace.
#[tauri::command]
fn release_response(state: State<'_, AppState>, response_id: String) {
    drop_kept(&state, Some(&response_id));
}

/// A page load (including a reload): no tab can still refer to a kept body, so
/// they all go, with everything cached from them. The Terminals the last page
/// started end too: nothing shows them any more.
fn page_loaded(state: &AppState) {
    drop_kept(state, None);
    state.terminals.close_all();
    state.masked_sent.lock().unwrap().clear();
    state.masked_errors.lock().unwrap().clear();
    // Nor does anything answer the commands the last page was forwarded.
    state.live.page_gone();
}

/// Drops response `response_id`'s kept body, or every kept body (`None`), with
/// everything cached from them (parsed JSON and key completion).
fn drop_kept(state: &AppState, response_id: Option<&str>) {
    // Bodies before parsed documents, the order `json_doc` locks them in.
    let mut bodies = state.bodies.lock().unwrap();
    let mut json_docs = state.json_docs.lock().unwrap();
    match response_id {
        Some(id) => {
            bodies.remove(id);
            json_docs.remove(id);
        }
        None => {
            bodies.clear();
            json_docs.clear();
        }
    }
}

/// The kept body of `response_id` (with its content type and kind), or [`RESPONSE_GONE`].
fn kept_body(state: &AppState, response_id: &str) -> CmdResult<KeptBody> {
    state.bodies.lock().unwrap().get(response_id).ok_or_else(|| RESPONSE_GONE.to_string())
}

#[tauri::command]
async fn save_response_body<R: tauri::Runtime>(app: AppHandle<R>, response_id: String, path: PathBuf) -> CmdResult<()> {
    off_main(app, move |state| {
        let body = kept_body(state, &response_id)?;
        std::fs::write(&path, &body.bytes).map_err(err)
    })
    .await
}

/// Copy body: puts the kept body of `response_id` on the clipboard, text as
/// text and binary as base64, on the blocking pool, so a body of any size is
/// copied without the webview holding it. Rejects when the body has been
/// released or the clipboard can't be written.
#[tauri::command]
async fn copy_response_body<R: tauri::Runtime>(app: AppHandle<R>, response_id: String) -> CmdResult<()> {
    let handle = app.clone();
    off_main(app, move |state| {
        let body = kept_body(state, &response_id)?;
        state.clipboard.write(&handle, body.clipboard_text())
    })
    .await
}

/// Beautify and Minify: re-lays out a request body without changing any token
/// (`body_format`). On the blocking pool, since bodies can be large.
#[tauri::command]
async fn format_body(text: String, kind: BodyKind, mode: FormatMode) -> CmdResult<String> {
    tauri::async_runtime::spawn_blocking(move || body_format::format_body(&text, kind, mode).map_err(err))
        .await
        .map_err(err)?
}

/// The Hex view of a binary response: a dump of the start of the kept body
/// (`body_format::hexdump`), so it works even for bodies too big to send to
/// the UI as base64.
#[tauri::command]
async fn hexdump<R: tauri::Runtime>(app: AppHandle<R>, response_id: String) -> CmdResult<String> {
    off_main(app, move |state| {
        let body = kept_body(state, &response_id)?;
        Ok(body_format::hexdump(&body.bytes))
    })
    .await
}

/// The kept body of `response_id` parsed as JSON, parsed on first use and
/// then kept (see `json_docs`). The lock isn't held while parsing, so a large
/// body doesn't hold up queries on other responses.
fn json_doc(state: &AppState, response_id: &str) -> CmdResult<Arc<JsonDocument>> {
    if let Some(parsed) = state.json_docs.lock().unwrap().get(response_id) {
        return parsed;
    }
    // Decoded the way Raw shows it (its charset, else UTF-8).
    let text = kept_body(state, response_id)?.text().ok_or("The body isn't text")?;
    let parsed = JsonDocument::parse(&text).map(Arc::new).map_err(err);
    // Not kept if the body was released while parsing, or it would never go.
    let bodies = state.bodies.lock().unwrap();
    if bodies.contains(response_id) {
        state.json_docs.lock().unwrap().insert(response_id.to_owned(), parsed.clone());
    }
    parsed
}

/// The filter bar: evaluates a JSONPath expression against a kept response
/// body, returning the match count and the matches as lossless pretty JSON.
#[tauri::command]
async fn filter_response<R: tauri::Runtime>(
    app: AppHandle<R>,
    response_id: String,
    expression: String,
) -> CmdResult<FilterResult> {
    off_main(app, move |state| json_doc(state, &response_id)?.filter(&expression).map_err(err)).await
}

/// Which form of a kept body [`response_body`] sends.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum BodyFetchView {
    /// The body as text, decoded from its declared charset.
    Raw,
    /// The Pretty view's text: the body as JSON or XML laid out by the lossless
    /// formatter, so numbers and strings stay exactly as the server sent them.
    Pretty,
    /// The body's bytes exactly as stored (after Content-Encoding is undone).
    Bytes,
    /// The text Compare diffs (`body_format::compare_text`): JSON laid out with
    /// its keys sorted, XML as Pretty, anything else as Raw.
    Compare,
}

/// A kept body for the viewer, by response id, as raw bytes (an
/// `ArrayBuffer` in the webview, not a JSON string): text as UTF-8. Decoding
/// and formatting run on the blocking pool. Rejects when the body has been
/// released, isn't text (its kind is binary), or (for Pretty) isn't JSON or
/// XML or doesn't parse, which reports "isn't JSON or XML" either way; the
/// viewer shows the raw text instead of a Pretty one it can't have.
#[tauri::command]
async fn response_body<R: tauri::Runtime>(
    app: AppHandle<R>,
    response_id: String,
    view: BodyFetchView,
) -> CmdResult<tauri::ipc::Response> {
    off_main(app, move |state| {
        let body = kept_body(state, &response_id)?;
        let text = || body.text().ok_or("Response body isn't text");
        let bytes = match view {
            BodyFetchView::Raw => text()?.into_bytes(),
            BodyFetchView::Pretty => body_format::pretty_response(body.content_type.as_deref(), &text()?)
                .and_then(Result::ok)
                .ok_or("Response body isn't JSON or XML")?
                .into_bytes(),
            BodyFetchView::Bytes => body.bytes.to_vec(),
            BodyFetchView::Compare => body_format::compare_text(body.content_type.as_deref(), &text()?).into_bytes(),
        };
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

/// Key completion for the filter bar: the keys reachable at each place in a
/// stored JSON response body. Built once per parsed document and kept with it,
/// so the frontend fetches it once per response and completes locally.
#[tauri::command]
async fn response_shape<R: tauri::Runtime>(app: AppHandle<R>, response_id: String) -> CmdResult<Shape> {
    off_main(app, move |state| Ok(json_doc(state, &response_id)?.shape().clone())).await
}

// ------------------------------------------------------------------ settings

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn save_settings<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> CmdResult<()> {
    let mut current = state.settings.lock().unwrap();
    let settings = AppSettings { trusted_workspaces: current.trusted_workspaces.clone(), ..settings };
    // Applied either way: the UI already shows the new values for this session.
    let saved = persist_settings(&app, &settings);
    let retention = settings.history.retention();
    if retention != current.history.retention() {
        state.history.trim(retention);
    }
    let access = (current.terminal_access != settings.terminal_access).then_some(settings.terminal_access);
    *current = settings;
    drop(current);
    match access {
        // Terminals started from now on can use the app.
        Some(true) => live::start(&app),
        // At once: Terminals already open lose the app too, and don't get it back. The socket
        // closes first, so a Terminal starting meanwhile either has no address or loses its token.
        Some(false) => {
            state.live.stop();
            state.terminals.end_access();
        }
        None => {}
    }
    saved
}

/// Makes the open workspace a Trusted workspace, so its scripts run, and
/// returns every Trusted workspace. Stored in the app settings, never in the workspace.
#[tauri::command]
fn trust_workspace<R: tauri::Runtime>(app: AppHandle<R>, state: State<'_, AppState>) -> CmdResult<Vec<String>> {
    let root = state.root()?.to_string_lossy().into_owned();
    update_trust(&app, &state, |trusted| {
        if !trusted.contains(&root) {
            trusted.push(root);
        }
    })
}

/// Stops trusting the workspace at `path` (as `trustedWorkspaces` lists it) and
/// returns the Trusted workspaces left.
#[tauri::command]
fn revoke_workspace_trust<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    path: String,
) -> CmdResult<Vec<String>> {
    update_trust(&app, &state, |trusted| trusted.retain(|p| *p != path))
}

fn update_trust<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    change: impl FnOnce(&mut Vec<String>),
) -> CmdResult<Vec<String>> {
    let mut settings = state.settings.lock().unwrap();
    change(&mut settings.trusted_workspaces);
    persist_settings(app, &settings)?;
    Ok(settings.trusted_workspaces.clone())
}

#[tauri::command]
fn set_unsaved(state: State<'_, AppState>, unsaved: bool) {
    state.unsaved.store(unsaved, Ordering::Relaxed);
}

// ------------------------------------------------------------------ about

/// Which HttpDesk this is, for About HttpDesk and Report an Issue.
#[derive(Serialize)]
struct AppInfo {
    version: String,
    /// Rust's name for the OS: "macos", "windows", "linux".
    os: &'static str,
    /// Rust's name for the CPU architecture: "aarch64", "x86_64".
    arch: &'static str,
    /// Whether this is the Standalone build: built with the `standalone` feature,
    /// never detected at run time.
    standalone: bool,
}

#[tauri::command]
fn app_info<R: tauri::Runtime>(app: AppHandle<R>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        standalone: cfg!(feature = "standalone"),
    }
}

// ------------------------------------------------------------------ OpenAPI

#[tauri::command]
async fn openapi_load(state: State<'_, AppState>, source: String) -> CmdResult<SpecSummary> {
    let source = source.trim().to_string();
    let doc = if update::is_url(&source) {
        OpenApiDoc::load_url(&source).await.map_err(err)?
    } else {
        let path = PathBuf::from(&source);
        tokio::task::spawn_blocking(move || OpenApiDoc::load_file(&path)).await.map_err(err)?.map_err(err)?
    };
    let summary = doc.summary();
    state.specs.lock().unwrap().insert(source, doc);
    Ok(summary)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GenerateReport {
    /// Files that would be / were written.
    files: Vec<PathBuf>,
    /// Target files that already exist, the import record among them (never any for an
    /// update, which keeps them).
    conflicts: Vec<PathBuf>,
    written: bool,
    /// The environments written to; for an update, those it adds something to.
    environments: Vec<String>,
    /// Those of [`Self::environments`] the workspace doesn't have yet: the ones the
    /// import creates, which the Output panel's summary names.
    new_environments: Vec<String>,
    env_dir: PathBuf,
    gitignore_updated: bool,
    warnings: Vec<String>,
    /// What an Update import does (ADR-0019), for its review step; `None` for a
    /// Generate or a Replace.
    #[serde(skip_serializing_if = "Option::is_none")]
    update: Option<UpdateReport>,
}

/// An update's plan, as the review step shows it: the requests by what happens to
/// them, and what the environments gain.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateReport {
    updated: Vec<String>,
    added: Vec<update::PlannedRequest>,
    removals: Vec<update::Removal>,
    kept: Vec<String>,
    /// The parts both the user and the spec changed: each is kept as the user's.
    conflicts: Vec<update::Conflict>,
    environments: Vec<update::EnvironmentAddition>,
    /// The server URLs the spec changed: each changes its environment only if ticked.
    server_urls: Vec<update::ServerUrlChange>,
    /// Those of the files it writes that aren't there yet; it rewrites the others.
    new_files: Vec<PathBuf>,
    /// The title of each request named above, by `# @name`.
    titles: std::collections::BTreeMap<String, String>,
}

/// What `openapi_generate` does with the Output folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum ImportMode {
    /// Writes the generated files, over those that exist only with `overwrite`
    /// (Replace), and the import record.
    #[default]
    Generate,
    /// Update import: brings the folder's import up to date, keeping the user's changes.
    Update,
}

// Each argument is a field of the IPC call (`openapiGenerate` in src/lib/api.ts); `GenerateRequest` groups them.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn openapi_generate<R: tauri::Runtime>(
    app: AppHandle<R>,
    source: String,
    options: GenerateOptions,
    output_dir: PathBuf,
    mode: Option<ImportMode>,
    choices: Option<update::UpdateChoices>,
    overwrite: bool,
    dry_run: bool,
) -> CmdResult<GenerateReport> {
    let request = GenerateRequest {
        source,
        options,
        output_dir,
        mode: mode.unwrap_or_default(),
        choices: choices.unwrap_or_default(),
        overwrite,
        dry_run,
    };
    off_main(app, move |state| match request.mode {
        ImportMode::Generate => openapi_generate_blocking(state, &request),
        ImportMode::Update => openapi_update_blocking(state, &request),
    })
    .await
}

/// The arguments of `openapi_generate`.
struct GenerateRequest {
    /// The loaded specification (as passed to `openapi_load`).
    source: String,
    options: GenerateOptions,
    output_dir: PathBuf,
    mode: ImportMode,
    /// The choices made in an update's review step.
    choices: update::UpdateChoices,
    /// Replace files that already exist; otherwise they are only reported.
    overwrite: bool,
    /// Report what would be written without writing anything.
    dry_run: bool,
}

/// The loaded specification's source as an import record keeps it: relative to the
/// workspace when the file is inside it (ADR-0019).
fn recorded_source(source: &str, root: &Path) -> String {
    let source = source.trim();
    if update::is_url(source) {
        return source.to_string();
    }
    // As the workspace root is, so a spec reached through a symlink still reads as inside.
    let path = paths::canonicalize(Path::new(source)).unwrap_or_else(|_| PathBuf::from(source));
    update::recorded_source(&path.to_string_lossy(), root)
}

/// The OpenAPI import in `dir`, as it is on disk: its record, if it has one, and the
/// Request files directly in it (not in its subfolders), by name.
fn read_import(dir: &Path) -> CmdResult<(Option<update::ImportRecord>, Vec<update::ImportFile>)> {
    let record = match std::fs::read_to_string(dir.join(update::RECORD_FILE_NAME)) {
        Ok(text) => Some(update::ImportRecord::parse(&text).map_err(err)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Could not read {}: {e}", update::RECORD_FILE_NAME)),
    };
    let mut files = Vec::new();
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((record, files)),
        Err(e) => return Err(format!("Could not read {}: {e}", dir.display())),
    };
    for entry in entries {
        let path = entry.map_err(err)?.path();
        if path.is_file() && workspace::is_http_file(&path) {
            let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let text = std::fs::read_to_string(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
            files.push(update::ImportFile { name, text });
        }
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok((record, files))
}

/// The OpenAPI import the Output folder holds, read against the loaded specification
/// (`null` when it holds none): what switches the Import wizard to update mode, with the
/// operations to start from and the recorded title to compare.
#[tauri::command]
async fn openapi_import_status<R: tauri::Runtime>(
    app: AppHandle<R>,
    source: String,
    output_dir: PathBuf,
) -> CmdResult<Option<update::ImportStatus>> {
    off_main(app, move |state| {
        let output_dir = state.confine(&output_dir)?;
        let (record, files) = read_import(&output_dir)?;
        let specs = state.specs.lock().unwrap();
        let doc = specs.get(source.trim()).ok_or("Load the specification first")?;
        Ok(update::status(doc, record.as_ref(), &files))
    })
    .await
}

/// Each path as the commands that write resolve it ([`confine::within`]: relative to the
/// workspace, its folders' symlinks resolved), or `null` outside the workspace: how the
/// window matches its open documents to the files a command names, which are resolved.
#[tauri::command]
fn resolve_paths(state: State<'_, AppState>, paths: Vec<PathBuf>) -> Vec<Option<PathBuf>> {
    paths.iter().map(|p| state.confine(p).ok()).collect()
}

/// The spec source recorded for the import in `dir`, as a source to load (`null` when
/// `dir` holds no import record): where Update import… in the Explorer loads the spec from.
#[tauri::command]
async fn openapi_import_source<R: tauri::Runtime>(app: AppHandle<R>, dir: PathBuf) -> CmdResult<Option<String>> {
    off_main(app, move |state| {
        let dir = state.confine(&dir)?;
        let record = match std::fs::read_to_string(dir.join(update::RECORD_FILE_NAME)) {
            Ok(text) => update::ImportRecord::parse(&text).map_err(err)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("Could not read {}: {e}", update::RECORD_FILE_NAME)),
        };
        Ok(Some(update::resolve_source(&record.source, &state.root()?)))
    })
    .await
}

fn openapi_generate_blocking(state: &AppState, request: &GenerateRequest) -> CmdResult<GenerateReport> {
    let GenerateRequest { source, options, output_dir, overwrite, dry_run, .. } = request;
    let (overwrite, dry_run) = (*overwrite, *dry_run);
    // Output is confined to the workspace, so environments always go to its root.
    let env_dir = state.root()?;
    let output_dir = state.confine(output_dir)?;
    // A Replace keeps the names the import it writes over gave its environments, as Update
    // import does (a record that can't be read names nothing: it is written over).
    let replaced = std::fs::read_to_string(output_dir.join(update::RECORD_FILE_NAME))
        .ok()
        .and_then(|text| update::ImportRecord::parse(&text).ok());
    let (output, record) = {
        let specs = state.specs.lock().unwrap();
        let doc = specs.get(source.trim()).ok_or("Load the specification first")?;
        let mut output = doc.generate(options);
        if let Some(old) = &replaced {
            update::keep_recorded_names(&mut output.environments, old, options.base_url_variable_name());
        }
        let record = update::ImportRecord::of_generation(doc, options, &recorded_source(source, &env_dir), &output);
        (output, record)
    };
    let files = output
        .files
        .iter()
        .map(|f| state.confine_write(&output_dir.join(&f.relative_path)))
        .collect::<CmdResult<Vec<_>>>()?;
    let record_path = state.confine_write(&output_dir.join(update::RECORD_FILE_NAME))?;
    // An import's record is written over too: a Replace is confirmed even when its files are new (another grouping).
    let conflicts: Vec<PathBuf> = files.iter().chain([&record_path]).filter(|p| p.exists()).cloned().collect();
    // Unreadable env files fail the write, not the dry run's summary.
    let existing = env::load(&env_dir).unwrap_or_default();
    let mut report = GenerateReport {
        files,
        conflicts,
        written: false,
        environments: output.environments.iter().map(|e| e.name.clone()).collect(),
        new_environments: output
            .environments
            .iter()
            .filter(|e| !existing.environments.iter().any(|x| x.name == e.name))
            .map(|e| e.name.clone())
            .collect(),
        env_dir: env_dir.clone(),
        gitignore_updated: false,
        warnings: output.warnings.clone(),
        update: None,
    };
    if dry_run || (!overwrite && !report.conflicts.is_empty()) {
        return Ok(report);
    }

    // Serialize everything first so a refused file leaves nothing half-written.
    let texts = output
        .files
        .iter()
        .map(|g| httpdesk_core::try_serialize(&g.file).map_err(err))
        .collect::<CmdResult<Vec<_>>>()?;
    std::fs::create_dir_all(&output_dir).map_err(err)?;
    for (text, path) in texts.iter().zip(&report.files) {
        state.write_file(path, text)?;
    }
    state.write_file(&record_path, &record.to_json())?;
    report.gitignore_updated = merge_environments(state, &env_dir, &output.environments)?;
    report.written = true;
    Ok(report)
}

/// Adds the generated environments to the workspace's (never changing what one has)
/// and saves them, once. Returns whether `.gitignore` was updated.
fn merge_environments(
    state: &AppState,
    env_dir: &Path,
    environments: &[httpdesk_core::openapi::GeneratedEnvironment],
) -> CmdResult<bool> {
    if environments.is_empty() {
        return Ok(false);
    }
    // Merged first and saved once, so each env file is written (and recorded) once.
    let mut set = env::load(env_dir).map_err(err)?;
    for e in environments {
        e.merge_into(&mut set);
    }
    let saved = env::save_folder(env_dir, env_dir, &set, state.recording_env_writes()).map_err(err)?;
    Ok(saved.gitignore_updated)
}

/// Update import (ADR-0019): plans the update of the import in the Output folder
/// from what is on disk now, and, unless this is the dry run the review step shows,
/// writes the files it changes, the record and the environment additions.
fn openapi_update_blocking(state: &AppState, request: &GenerateRequest) -> CmdResult<GenerateReport> {
    let GenerateRequest { source, options, output_dir, choices, dry_run, .. } = request;
    let env_dir = state.root()?;
    let output_dir = state.confine(output_dir)?;
    let record_path = state.confine_write(&output_dir.join(update::RECORD_FILE_NAME))?;
    let (record, files) = read_import(&output_dir)?;
    let environments = env::load(&env_dir).map_err(err)?;
    let plan = {
        let specs = state.specs.lock().unwrap();
        let doc = specs.get(source.trim()).ok_or("Load the specification first")?;
        update::plan(&update::UpdateInput {
            doc,
            options,
            source: &recorded_source(source, &env_dir),
            record: record.as_ref(),
            files: &files,
            environments: &environments,
        })
    };
    let outcome = plan.apply(choices);
    let paths =
        outcome.files.iter().map(|f| state.confine_write(&output_dir.join(&f.name))).collect::<CmdResult<Vec<_>>>()?;
    let mut report = GenerateReport {
        files: paths.clone(),
        conflicts: Vec::new(),
        written: false,
        environments: plan.environments.iter().map(|e| e.name.clone()).collect(),
        new_environments: plan.environments.iter().filter(|e| e.created).map(|e| e.name.clone()).collect(),
        env_dir: env_dir.clone(),
        gitignore_updated: false,
        warnings: plan.warnings.clone(),
        update: Some(UpdateReport {
            // With the user's choices made, so a write reports what it did (a dry run's are the defaults).
            updated: outcome.updated.clone(),
            added: plan.added,
            removals: plan.removals,
            kept: outcome.kept.clone(),
            conflicts: plan.conflicts,
            environments: plan.environments,
            server_urls: plan.server_urls,
            new_files: paths.iter().filter(|p| !p.exists()).cloned().collect(),
            titles: plan.titles,
        }),
    };
    if *dry_run {
        return Ok(report);
    }
    std::fs::create_dir_all(&output_dir).map_err(err)?;
    for (file, path) in outcome.files.iter().zip(&report.files) {
        state.write_file(path, &file.text)?;
    }
    state.write_file(&record_path, &outcome.record.to_json())?;
    if outcome.changes_environments() {
        // Merged first and saved once, so each env file is written (and recorded) once.
        let mut set = env::load(&env_dir).map_err(err)?;
        outcome.write_environments(&mut set);
        let saved = env::save_folder(&env_dir, &env_dir, &set, state.recording_env_writes()).map_err(err)?;
        report.gitignore_updated = saved.gitignore_updated;
    }
    report.written = true;
    Ok(report)
}

// ------------------------------------------------------------------ entry point

/// Reads settings.json into the app state (keeping the defaults if it's missing or unreadable).
fn load_settings<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(text) = settings_path(app).and_then(|p| std::fs::read_to_string(p).ok()) {
        if let Ok(mut s) = serde_json::from_str::<AppSettings>(&text) {
            s.recent_workspaces = simplified_recents(&s.recent_workspaces);
            *app.state::<AppState>().settings.lock().unwrap() = s;
        }
    }
}

/// Locates History in the config folder, then applies its retention, so entries past
/// the age limit go even if nothing is sent. Only when there's History to trim: it
/// doesn't create the store.
fn start_history<R: tauri::Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    state.history.locate(history_path(app));
    if state.history.location().is_some_and(|p| p.exists()) {
        let retention = state.settings.lock().unwrap().history.retention();
        state.history.trim(retention);
    }
}

/// Runs at setup once settings are loaded.
type AfterSetup<R> = fn(&tauri::App<R>) -> tauri::Result<()>;

/// Registers state and commands and loads settings at setup, then runs
/// `after_setup` (shared by the app and the IPC tests).
fn with_commands<R: tauri::Runtime>(builder: tauri::Builder<R>, after_setup: AfterSetup<R>) -> tauri::Builder<R> {
    builder
        .manage(AppState::default())
        .manage(menu::NativeMenu::<R>::new())
        .on_menu_event(|app, event| menu::clicked(app, event.id().as_ref()))
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                page_loaded(&webview.state::<AppState>());
            }
        })
        .setup(move |app| {
            load_settings(app.handle());
            start_history(app.handle());
            live::start(app.handle());
            Ok(after_setup(app)?)
        })
        .invoke_handler(tauri::generate_handler![
            open_workspace,
            get_tree,
            search_requests,
            find_usages,
            workspace_problems,
            file_problems,
            read_http_file,
            save_http_file,
            request_source,
            request_portability,
            portability_text,
            parse_request,
            parse_file_text,
            file_text,
            request_problems,
            body_file_exists,
            create_file,
            create_dir,
            rename_path,
            delete_path,
            restore_from_trash,
            delete_permanently,
            path_exists,
            agent_instructions_plan,
            add_agent_instructions,
            load_environments,
            load_folder_environments,
            save_environments,
            send_request,
            masked_sent_request,
            masked_send_error,
            run_requests,
            export_run,
            check_script_file,
            open_script_file,
            open_in_default_app,
            open_terminal_link,
            preview_request,
            new_server,
            allow_server,
            cancel_request,
            prompt_answers,
            answer_prompts,
            forget_prompt_answers,
            named_exchanges,
            remove_named_exchange,
            clear_named_exchanges,
            open_exchange,
            list_history,
            open_history_entry,
            clear_all_history,
            delete_history_entry,
            clear_workspace_history,
            history_location,
            request_variable,
            exchange_shape,
            session_cookies,
            delete_cookie,
            clear_cookies,
            session_globals,
            delete_global,
            clear_globals,
            clear_session,
            save_response_body,
            copy_response_body,
            release_response,
            format_body,
            hexdump,
            filter_response,
            response_body,
            response_shape,
            get_settings,
            save_settings,
            trust_workspace,
            revoke_workspace_trust,
            set_unsaved,
            theme::set_window_theme,
            app_info,
            openapi_load,
            openapi_generate,
            openapi_import_status,
            openapi_import_source,
            resolve_paths,
            menu::set_menu,
            menu::set_menu_state,
            layout::load_layout,
            layout::save_layout,
            auth::acquire_auth_token,
            auth::test_auth_configuration,
            auth::auth_token_status,
            auth::last_token_request,
            auth::session_acquired_tokens,
            auth::discard_acquired_token,
            auth::clear_acquired_tokens,
            terminals::terminal_start,
            terminals::terminal_start_agent,
            terminals::terminal_write,
            terminals::terminal_ack,
            terminals::terminal_resize,
            terminals::terminal_close,
            terminals::terminal_foreground,
            live::terminal_command_accepted,
            live::terminal_command_reply,
            live::terminal_access_problem,
        ])
}

/// For the shell's tests that can't run on libtest's threads (src-tauri/tests).
#[doc(hidden)]
pub mod test_support {
    /// The app's state and commands on `builder`, without a main window.
    pub fn with_commands<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
        super::with_commands(builder, |_| Ok(()))
    }

    /// What a click on native menu item `id` does.
    pub fn menu_clicked<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str) {
        super::menu::clicked(app, id)
    }
}

/// What the app does on an event of its run loop, on any runtime.
fn on_run_event<R: tauri::Runtime>(app: &AppHandle<R>, event: &tauri::RunEvent) {
    // No shell the app started outlives it (ADR-0012).
    if let tauri::RunEvent::Exit = event {
        let state = app.state::<AppState>();
        state.terminals.close_all();
        // Nor does its socket: the file goes with the app.
        state.live.stop();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    with_commands(
        tauri::Builder::default()
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_clipboard_manager::init())
            .plugin(tauri_plugin_opener::init())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .plugin(window_state::plugin(config_dir_override())),
        theme::create_main_window,
    )
    .build(tauri::generate_context!())
    .expect("error while building HttpDesk")
    .run(|app, event| {
        // After setup, on the main thread, with tao's app delegate in place.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Ready = event {
            quit::install(app);
        }
        on_run_event(app, &event);
    });
}

#[cfg(test)]
mod ipc_tests;

#[cfg(test)]
mod tests {
    /// The `httpdesk` CLI reads some of these settings (crates/httpdesk-cli/src/app_settings.rs)
    /// and holds its own defaults for them to `app-settings-defaults.json`; this holds the
    /// app's defaults to the same file, so the two can't drift apart.
    #[test]
    fn the_settings_the_cli_reads_default_as_the_cli_has_them() {
        let cli = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../crates/httpdesk-cli/tests/app-settings-defaults.json"
        ));
        let cli: serde_json::Value = serde_json::from_str(cli).unwrap();
        let app = serde_json::to_value(super::AppSettings::default()).unwrap();
        for (key, value) in cli.as_object().unwrap() {
            assert_eq!(&app[key], value, "{key}");
        }
    }
}
