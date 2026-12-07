//! The Auth editor's commands (#270): the two Acquire actions, Test (#300), the token status of an
//! Auth configuration and its latest token request (GLOSSARY "Auth configuration",
//! "Acquired token"; ADR-0014).
//!
//! The Session panel's Acquired tokens section (#312) lists every token held, discards
//! one and clears them all; it never gets a token.
//!
//! Each of the editor's commands names the configuration as the request's tab does:
//! the request's file (its folder decides which environment file supplies the
//! configuration, ADR-0004), the selected environment and the configuration's name.
//! The core does the rest
//! (`httpdesk_core::auth::actions`); nothing here is written anywhere.

use std::future::Future;
use std::path::{Path, PathBuf};

use httpdesk_core::auth::actions::{self, ConfigurationRef, HeldToken, TokenTest};
use httpdesk_core::auth::{Acquire, TokenRequestRecord, TokenStatus};
use httpdesk_core::env::EnvironmentSet;
use httpdesk_core::exec::ExecError;
use httpdesk_core::session::Session;
use tauri::{AppHandle, State};

use crate::{off_main, send_context, signing_in, AppState, CmdResult};

/// The folder a request of `file_path` reads its environment from, as a send does: its
/// file's, else the workspace root (an unsaved request).
fn folder(root: Option<&Path>, file_path: Option<&Path>) -> PathBuf {
    file_path
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .or_else(|| root.map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Runs a token request's `work` as a task `cancel_request(run_id)` can abort, and
/// returns what it gave; a cancel is the error "Token request cancelled".
async fn cancellable<T: Send + 'static>(
    state: &AppState,
    run_id: String,
    work: impl Future<Output = T> + Send + 'static,
) -> Result<T, ExecError> {
    let task = tokio::spawn(work);
    state.running.lock().unwrap().insert(run_id.clone(), task.abort_handle());
    let result = task.await;
    state.running.lock().unwrap().remove(&run_id);
    result.map_err(|e| {
        if e.is_cancelled() {
            ExecError::Other("Token request cancelled".into())
        } else {
            ExecError::Other(e.to_string())
        }
    })
}

/// "Acquire or refresh" (`force` false: a valid Acquired token is left alone) and
/// "Force acquire" (`force` true: a new one is always obtained) for Auth configuration
/// `name` of the request in `file_path`, with `environment` selected. The token request
/// goes out as a send's would, and like a tab's send it may sign the user in through
/// their browser (ADR-0013), saying so with `sign-in-waiting` events for `run_id`;
/// `cancel_request(run_id)` stops it, a sign-in's wait included. Returns the status of
/// the token then held. Like `send_request`, a failure is a classified
/// `{ kind, message, details }` object, so the editor explains it as a send would.
#[tauri::command]
pub async fn acquire_auth_token<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    run_id: String,
    file_path: Option<PathBuf>,
    environment: Option<String>,
    name: String,
    force: bool,
) -> Result<TokenStatus, ExecError> {
    // No script runs here, so whether the workspace is trusted doesn't matter.
    let ctx = send_context(&state, environment, true, signing_in(&app, &run_id));
    let dir = folder(ctx.root.as_deref(), file_path.as_deref());
    let how = if force { Acquire::Force } else { Acquire::OrRefresh };
    cancellable(&state, run_id, async move {
        let of = ConfigurationRef::in_send(&ctx, &dir, &name);
        actions::acquire(&ctx, of, how).await
    })
    .await?
}

/// Test, in the Environments window (#300): a new token for Auth configuration `name`
/// of `environment` as `set` has it (the window's edits, not saved), for the env file at
/// `file_path`, whose folder they are. Like `acquire_auth_token` with `force`, the token
/// and the request are kept in the Session as the configuration's; it may sign the user in through their browser
/// (`sign-in-waiting` events for `run_id`) and `cancel_request(run_id)` stops it. What
/// was found, a failure included, is the `TokenTest`; only a cancel is an error.
#[tauri::command]
pub async fn test_auth_configuration<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    run_id: String,
    file_path: Option<PathBuf>,
    set: EnvironmentSet,
    environment: String,
    name: String,
) -> Result<TokenTest, ExecError> {
    let ctx = send_context(&state, Some(environment.clone()), true, signing_in(&app, &run_id));
    let dir = folder(ctx.root.as_deref(), file_path.as_deref());
    cancellable(&state, run_id, async move { actions::test(&ctx, &dir, &set, &environment, &name).await }).await
}

/// What `read` finds in the Session about Auth configuration `name` of the request in
/// `file_path`, with `environment` selected. Off the main thread, since finding the
/// configuration reads the environment files.
async fn read<R: tauri::Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    file_path: Option<PathBuf>,
    environment: Option<String>,
    name: String,
    read: impl FnOnce(ConfigurationRef, &Session) -> T + Send + 'static,
) -> CmdResult<T> {
    off_main(app, move |state| {
        let root = state.root.lock().unwrap().clone();
        let dir = folder(root.as_deref(), file_path.as_deref());
        let of =
            ConfigurationRef { root: root.as_deref(), dir: &dir, environment: environment.as_deref(), name: &name };
        Ok(read(of, &state.session()))
    })
    .await
}

/// Whether the Session holds an Acquired token the next send of the request in
/// `file_path` would use for Auth configuration `name`, and when it expires. With
/// `set` (the Environments window's edits, `file_path` being the folder's env file):
/// whether it holds one for the configuration as `set` has it.
#[tauri::command]
pub async fn auth_token_status<R: tauri::Runtime>(
    app: AppHandle<R>,
    file_path: Option<PathBuf>,
    environment: Option<String>,
    name: String,
    set: Option<EnvironmentSet>,
) -> CmdResult<TokenStatus> {
    read(app, file_path, environment, name, move |of, session| match (set, of.environment) {
        (Some(set), Some(environment)) => {
            actions::token_status_in_set(of.root, of.dir, &set, environment, of.name, session)
        }
        _ => actions::token_status(of, session),
    })
    .await
}

/// The latest token request the Session keeps for Auth configuration `name` of the
/// request in `file_path`, its secrets masked: `null` when none was made in this
/// Session. Held in the Session only.
#[tauri::command]
pub async fn last_token_request<R: tauri::Runtime>(
    app: AppHandle<R>,
    file_path: Option<PathBuf>,
    environment: Option<String>,
    name: String,
) -> CmdResult<Option<TokenRequestRecord>> {
    read(app, file_path, environment, name, actions::last_token_request).await
}

/// Every Acquired token the Session holds, for the Session panel: its Auth
/// configuration, whether it has expired and whether a send uses it, never the token.
/// Off the main thread, since saying whether a send uses one reads the environment files.
#[tauri::command]
pub async fn session_acquired_tokens<R: tauri::Runtime>(app: AppHandle<R>) -> CmdResult<Vec<HeldToken>> {
    off_main(app, move |state| {
        let root = state.root.lock().unwrap().clone();
        Ok(actions::held_tokens(root.as_deref(), &state.session()))
    })
    .await
}

/// Discards the one Acquired token `session_acquired_tokens` listed as `id`, so the
/// next send that would have used it acquires another. False if it was no longer held.
#[tauri::command]
pub fn discard_acquired_token(state: State<'_, AppState>, id: u64) -> bool {
    state.session().acquired_tokens().discard(id)
}

/// Discards every Acquired token and every token request kept, as Clear session does
/// to them: a sign-in still under way keeps nothing of what it obtains.
#[tauri::command]
pub fn clear_acquired_tokens(state: State<'_, AppState>) {
    state.session().acquired_tokens().clear();
}
