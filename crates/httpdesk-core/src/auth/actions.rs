//! The explicit Acquire actions and what the Auth editor shows beside them (#270): for
//! one Auth configuration, named as a request in a folder names it with an environment
//! selected, acquire its token now, say whether one is held, and show its latest token
//! request.
//!
//! They find the configuration exactly as a send of that request would
//! ([`super::configurations`], its `{{variables}}` resolved from the folder's
//! environment), so what the editor shows is what the next send uses. Only [`acquire`]
//! asks anything of the identity provider; the other two read the Session.

use std::collections::HashMap;
use std::path::Path;

use super::{configurations, Acquire, Acquirer, AuthError, TokenRequestRecord, TokenStatus};
use crate::env;
use crate::exec::ExecError;
use crate::send::SendContext;
use crate::session::Session;

/// Acquires the token of Auth configuration `name` for the requests of folder `dir`, in
/// `ctx`'s environment and Session: "Acquire or refresh" ([`Acquire::OrRefresh`]) leaves
/// a valid token alone, "Force acquire" ([`Acquire::Force`]) always asks for a new one.
/// The token request goes out as a send's would. Returns the status of the token then
/// held; a configuration that can't be used, or a failed acquisition, is the error a
/// send would give.
pub async fn acquire(ctx: &SendContext, dir: &Path, name: &str, how: Acquire) -> Result<TokenStatus, ExecError> {
    let (Some(root), Some(environment)) = (ctx.root.as_deref(), ctx.environment.as_deref()) else {
        return Err(AuthError::NoEnvironment { name: name.to_string() }.into());
    };
    let variables = variables(root, dir, environment).map_err(|e| ExecError::Other(e.to_string()))?;
    let configuration = configurations(root, dir, environment).resolve(name, &variables)?;
    let ssl = env::ssl_config(root, dir, environment);
    Acquirer::new(ctx, &ssl).acquire(&configuration, how).await?;
    Ok(ctx.session.acquired_tokens().status_of(&configuration))
}

/// Whether `session` holds an Acquired token that a send from folder `dir` with
/// `environment` selected would use for Auth configuration `name`, and until when; if
/// not, whether one that expired can be refreshed, and whether a send acquires one at
/// all ([`TokenStatus`]). None is held for a configuration that isn't there or can't be
/// used, nor once its resolved values differ from the ones the token was acquired with
/// (ADR-0014).
pub fn token_status(
    root: Option<&Path>,
    dir: &Path,
    environment: Option<&str>,
    name: &str,
    session: &Session,
) -> TokenStatus {
    let (Some(root), Some(environment)) = (root, environment) else { return TokenStatus::none() };
    let Ok(variables) = variables(root, dir, environment) else { return TokenStatus::none() };
    match configurations(root, dir, environment).resolve(name, &variables) {
        Ok(configuration) => session.acquired_tokens().status_of(&configuration),
        Err(_) => TokenStatus::none(),
    }
}

/// The latest token request `session` keeps for Auth configuration `name` as folder
/// `dir` gets it with `environment` selected, its secrets masked; `None` when no token
/// has been asked for since the Session started or was cleared.
pub fn last_token_request(
    root: Option<&Path>,
    dir: &Path,
    environment: Option<&str>,
    name: &str,
    session: &Session,
) -> Option<TokenRequestRecord> {
    let key = configurations(root?, dir, environment?).key(name);
    session.acquired_tokens().last_request(&key)
}

/// The variables an Auth configuration of `environment` resolves from, for folder `dir`:
/// the environment's, Secrets included, as a send from that folder reads them.
fn variables(root: &Path, dir: &Path, environment: &str) -> Result<HashMap<String, String>, env::EnvError> {
    Ok(env::variables(&env::load_for(root, dir)?, Some(environment)))
}
