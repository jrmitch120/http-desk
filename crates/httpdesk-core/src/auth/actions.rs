//! The explicit Acquire actions and what the Auth editor shows beside them (#270): for
//! one Auth configuration, named as a request in a folder names it with an environment
//! selected, acquire its token now, say whether one is held, and show its latest token
//! request.
//!
//! They find the configuration exactly as a send of that request would
//! ([`super::configurations`], its `{{variables}}` resolved from the folder's
//! environment), so what the editor shows is what the next send uses. Only [`acquire`]
//! and [`test`] ask anything of the identity provider; the other two read the Session.
//!
//! [`test`] is the Environments window's Test (#300): "Force acquire" for the
//! configuration as the form has it, edits not saved.
//!
//! [`held_tokens`] is the Session panel's look at every Acquired token (#312).

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::{
    configurations, Acquire, Acquirer, AuthConfigurations, AuthProblem, Configuration, ConfigurationKey,
    TokenRequestRecord, TokenStatus,
};
use crate::env::{self, EnvironmentSet};
use crate::exec::ExecError;
use crate::send::SendContext;
use crate::session::Session;

/// Which Auth configuration an action or a look is about, named as a request names it:
/// the request's folder inside the workspace, the selected environment, and the name
/// the reference writes (`AuthConfigurationRef` in `src/lib/types.ts`, whose file the
/// shell turns into the folder).
#[derive(Debug, Clone, Copy)]
pub struct ConfigurationRef<'a> {
    /// The workspace; `None` when none is open.
    pub root: Option<&'a Path>,
    /// The request's folder: it decides which environment file supplies the configuration.
    pub dir: &'a Path,
    /// The selected environment; `None` when none is.
    pub environment: Option<&'a str>,
    pub name: &'a str,
}

impl<'a> ConfigurationRef<'a> {
    /// Configuration `name` for the requests of folder `dir`, in `ctx`'s workspace and
    /// environment: the one a send of such a request from `ctx` would use.
    pub fn in_send(ctx: &'a SendContext, dir: &'a Path, name: &'a str) -> Self {
        ConfigurationRef { root: ctx.root.as_deref(), dir, environment: ctx.environment.as_deref(), name }
    }

    /// The workspace and the environment, when there are both: without either there
    /// is no configuration to find.
    fn scope(&self) -> Option<(&'a Path, &'a str)> {
        self.root.zip(self.environment)
    }
}

/// Acquires the token of the Auth configuration `of` names, in `ctx`'s Session (`of`
/// is [`ConfigurationRef::in_send`] of `ctx`): "Acquire or refresh"
/// ([`Acquire::OrRefresh`]) leaves a valid token alone, "Force acquire"
/// ([`Acquire::Force`]) always asks for a new one. The token request goes out as a
/// send's would. Returns the status of the token then held; a configuration that can't
/// be used, or a failed acquisition, is the error a send would give.
pub async fn acquire(ctx: &SendContext, of: ConfigurationRef<'_>, how: Acquire) -> Result<TokenStatus, ExecError> {
    let Some((root, environment)) = of.scope() else {
        return Err(AuthProblem::NoEnvironment.of(of.name).into());
    };
    let variables = variables(root, of.dir, environment).map_err(|e| ExecError::Other(e.to_string()))?;
    let configuration = configurations(root, of.dir, environment).resolve(of.name, &variables)?;
    let ssl = env::ssl_config(root, of.dir, environment);
    Acquirer::new(ctx, &ssl).acquire(&configuration, how).await?;
    Ok(ctx.session.acquired_tokens().status_of(&configuration))
}

/// What a [`test`] found: `TokenTest` in `src/lib/types.ts`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenTest {
    /// What came back, when the identity provider gave a token.
    pub token: Option<TestedToken>,
    /// Why no token came back: the error a send would give.
    pub error: Option<ExecError>,
    /// The test's token request, its secrets masked; `None` when nothing was asked
    /// (a configuration that can't be used, or a sign-in that never finished).
    pub request: Option<TokenRequestRecord>,
}

/// What a test's token came with. Never the token itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestedToken {
    /// When the identity provider said it expires (RFC 3339, UTC); `None` when it didn't say.
    pub expires_at: Option<String>,
    /// Whether an ID token came with it.
    pub id_token: bool,
}

/// Test: asks for a new token for Auth configuration `name` of `environment` as `set`
/// has it (the Environments window's folder `dir`, edits not saved), its
/// `{{variables}}` resolved from `set` too. A variable `set` doesn't have resolves as
/// the folder's requests get it from the saved files (a farther folder's private file,
/// say). Otherwise it is "Force acquire" ([`acquire`]): the token request goes out as a
/// send's would, an authorization code grant signs the user in through `ctx`'s
/// browser, and the token and the request are kept in `ctx`'s Session as the
/// configuration's. A send uses that token while the saved configuration resolves to
/// the values tested (ADR-0014): edits that are never saved leave a token no send uses,
/// replaced by the next acquisition.
pub async fn test(ctx: &SendContext, dir: &Path, set: &EnvironmentSet, environment: &str, name: &str) -> TokenTest {
    let configuration = match in_set(ctx.root.as_deref(), dir, set, environment, name) {
        Ok(configuration) => configuration,
        Err(e) => return TokenTest { token: None, error: Some(e.into()), request: None },
    };
    let ssl = ctx.root.as_deref().map(|root| env::ssl_config(root, dir, environment)).unwrap_or_default();
    let acquired = Acquirer::new(ctx, &ssl).acquire(&configuration, Acquire::Force).await;
    let tokens = ctx.session.acquired_tokens();
    let request = tokens.last_request(&configuration.key);
    match acquired {
        Ok(acquired) => {
            let expires_at = tokens.status_of(&configuration).expires_at;
            TokenTest {
                token: Some(TestedToken { expires_at, id_token: acquired.id_token.is_some() }),
                error: None,
                request,
            }
        }
        Err(e) => TokenTest { token: None, error: Some(e.into()), request },
    }
}

/// [`token_status`] for Auth configuration `name` of `environment` as `set` has it,
/// resolved as [`test`] resolves it (`root` being the workspace): whether `session` holds a token acquired with
/// these values (the Environments window's edits, say), which a send uses once they are saved.
pub fn token_status_in_set(
    root: Option<&Path>,
    dir: &Path,
    set: &EnvironmentSet,
    environment: &str,
    name: &str,
    session: &Session,
) -> TokenStatus {
    match in_set(root, dir, set, environment, name) {
        Ok(configuration) => session.acquired_tokens().status_of(&configuration),
        Err(_) => TokenStatus::none(),
    }
}

/// Configuration `name` of `environment` as `set` (folder `dir`'s own pair, edited) has
/// it, resolved from `set`'s variables over those the folder's requests get from the
/// saved files (ADR-0004); a Secret of either is masked.
fn in_set(
    root: Option<&Path>,
    dir: &Path,
    set: &EnvironmentSet,
    environment: &str,
    name: &str,
) -> Result<super::Configuration, super::AuthError> {
    let saved = root.and_then(|root| env::load_for(root, dir).ok()).unwrap_or_default();
    let mut variables = env::variables(&saved, Some(environment));
    variables.extend(env::variables(set, Some(environment)));
    let mut secret_names = env::secret_names(&saved, Some(environment));
    secret_names.extend(env::secret_names(set, Some(environment)));
    AuthConfigurations::of_set(dir.join(env::ENV_FILE), set, environment, secret_names).resolve(name, &variables)
}

/// Whether `session` holds an Acquired token that a send would use for the Auth
/// configuration `of` names, and until when; if not, whether one that expired can be
/// refreshed, and whether a send acquires one at all ([`TokenStatus`]). None is held
/// for a configuration that isn't there or can't be used, nor once its resolved values
/// differ from the ones the token was acquired with (ADR-0014).
pub fn token_status(of: ConfigurationRef<'_>, session: &Session) -> TokenStatus {
    let Some((root, environment)) = of.scope() else { return TokenStatus::none() };
    let Ok(variables) = variables(root, of.dir, environment) else { return TokenStatus::none() };
    match configurations(root, of.dir, environment).resolve(of.name, &variables) {
        Ok(configuration) => session.acquired_tokens().status_of(&configuration),
        Err(_) => TokenStatus::none(),
    }
}

/// One Acquired token of the Session, as the Session panel lists it: `HeldToken` in
/// `src/lib/types.ts`. Never the token itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldToken {
    /// What names it to [`super::AcquiredTokens::discard`]. Not kept across a refresh.
    pub id: u64,
    /// Its Auth configuration: the shared environment file that supplied it, the
    /// environment and the name.
    pub env_file: PathBuf,
    pub environment: String,
    pub name: String,
    /// Whether it hasn't expired.
    pub usable: bool,
    /// When it expires (RFC 3339, UTC); `None` for one that lasts for the Session.
    pub expires_at: Option<String>,
    /// Whether a refresh token is held with it: once expired, a new one is had without
    /// a sign-in.
    pub refreshable: bool,
    /// Whether it is the token a send starts from (used, or once expired refreshed or
    /// replaced): its configuration, as saved, still resolves to the values it was
    /// acquired with (ADR-0014). Not so for a token of a Test whose edits weren't
    /// saved, of values since edited, or of a configuration that is no longer there.
    pub used_by_sends: bool,
}

/// Every Acquired token `session` holds for workspace `root`, expired ones included:
/// the tokens of one Auth configuration together, those a send uses first and then
/// the others, latest first.
///
/// Whether a send uses a token is read from the files as they are now: its
/// configuration resolved as a send resolves it, for the folder of its environment
/// file and for each folder below with env files of its own (whose private file may
/// give the configuration's variables other values, ADR-0004).
pub fn held_tokens(root: Option<&Path>, session: &Session) -> Vec<HeldToken> {
    let listed = session.acquired_tokens().list();
    // Read once, and only with tokens to say it of: it walks the workspace.
    let folders = match (root, listed.is_empty()) {
        (Some(root), false) => env::folders(root).unwrap_or_default(),
        _ => Vec::new(),
    };
    let mut rows = Vec::with_capacity(listed.len());
    for of_one in listed.chunk_by(|a, b| a.configuration.key == b.configuration.key) {
        let key = &of_one[0].configuration.key;
        let saved = root.map(|root| as_saved(root, &folders, key)).unwrap_or_default();
        // Oldest first as listed: latest first here, then those a send uses before the others.
        let mut group: Vec<HeldToken> = of_one
            .iter()
            .rev()
            .map(|token| HeldToken {
                id: token.id,
                env_file: key.env_file.clone(),
                environment: key.environment.clone(),
                name: key.name.clone(),
                usable: token.usable,
                expires_at: token.expires_at.clone(),
                refreshable: token.refreshable,
                used_by_sends: saved.iter().any(|saved| saved.fingerprint() == token.configuration.fingerprint()),
            })
            .collect();
        group.sort_by_key(|row| !row.used_by_sends);
        rows.extend(group);
    }
    rows
}

/// The Auth configuration kept under `key` as the files have it now, as each folder
/// that takes it from that environment file resolves it: the file's own folder, and
/// those of `folders` (the workspace's folders with env files) below it. None when the
/// file no longer supplies it or it can't be used.
fn as_saved(root: &Path, folders: &[PathBuf], key: &ConfigurationKey) -> Vec<Configuration> {
    let Some(own) = key.env_file.parent() else { return Vec::new() };
    let below = folders.iter().map(PathBuf::as_path).filter(|dir| *dir != own && dir.starts_with(own));
    std::iter::once(own)
        .chain(below)
        .filter_map(|dir| {
            let configurations = configurations(root, dir, &key.environment);
            if configurations.key(&key.name) != *key {
                return None;
            }
            let variables = variables(root, dir, &key.environment).ok()?;
            configurations.resolve(&key.name, &variables).ok()
        })
        .collect()
}

/// The latest token request `session` keeps for the Auth configuration `of` names, its
/// secrets masked; `None` when no token has been asked for since the Session started or
/// was cleared.
pub fn last_token_request(of: ConfigurationRef<'_>, session: &Session) -> Option<TokenRequestRecord> {
    let (root, environment) = of.scope()?;
    let key = configurations(root, of.dir, environment).key(of.name);
    session.acquired_tokens().last_request(&key)
}

/// The variables an Auth configuration of `environment` resolves from, for folder `dir`:
/// the environment's, Secrets included, as a send from that folder reads them.
fn variables(root: &Path, dir: &Path, environment: &str) -> Result<HashMap<String, String>, env::EnvError> {
    Ok(env::variables(&env::load_for(root, dir)?, Some(environment)))
}
