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
        return Err(AuthError::NoEnvironment { name: of.name.to_string() }.into());
    };
    let variables = variables(root, of.dir, environment).map_err(|e| ExecError::Other(e.to_string()))?;
    let configuration = configurations(root, of.dir, environment).resolve(of.name, &variables)?;
    let ssl = env::ssl_config(root, of.dir, environment);
    Acquirer::new(ctx, &ssl).acquire(&configuration, how).await?;
    Ok(ctx.session.acquired_tokens().status_of(&configuration))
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
