//! Auth configurations and Acquired tokens (GLOSSARY; ADR-0013, ADR-0014, #266): the
//! JetBrains `Security.Auth` convention, by which a request written with
//! `{{$auth.token("name")}}` is sent with a token HttpDesk obtained itself.
//!
//! The rules every part of this module keeps:
//! - only a send (and, later, the explicit Acquire actions) acquires. The Resolver
//!   never does: it reads the tokens it was given ([`crate::vars::AuthTokens`]), so a
//!   preview can't cause a token request;
//! - an Auth configuration is read only from a named environment of the *shared*
//!   environment file, found by ADR-0004's lookup for the request's folder ([`config`]);
//! - an Acquired token is kept in the Session under the environment file that supplied
//!   its configuration, the environment name and the configuration name
//!   ([`ConfigurationKey`]), and is never written to disk ([`tokens`]);
//! - a token request is not an Exchange: it never reaches History or a Request
//!   variable. The latest one per configuration is kept in the Session, masked ([`acquire`]);
//! - the ID token and the refresh token that come with an access token are part of the
//!   Acquired token: held, masked and cleared with it, and never written to disk.
//!
//! The send path makes one call, [`tokens_for_send`]; the Acquire actions and what the
//! Auth editor shows are in [`actions`]; everything else is in the other submodules.

pub mod acquire;
pub mod actions;
pub mod config;
pub mod sign_in;
pub mod tokens;

use std::collections::HashMap;
use std::path::Path;

pub use acquire::{Acquire, Acquirer, AuthHost, OpenUrl, SignInObserver};
pub use config::{configurations, AuthConfigurations, Configuration, ConfigurationKey, Grant};
pub use tokens::{Acquired, AcquiredTokens, TokenRequestRecord, TokenStatus};

use crate::env;
use crate::exec::ExecError;
use crate::send::SendContext;
use crate::session::Session;
use crate::vars::{AuthReference, AuthToken, AuthTokens};

/// Why a request's `{{$auth.…}}` reference can't be satisfied, or its token couldn't
/// be acquired. Each blocks the send (`ExecError::Auth`): nothing goes out without the
/// token. `name` is always the Auth configuration's name, as the request wrote it.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AuthError {
    /// A reference was used with no environment selected: Auth configurations belong to one.
    #[error("This request uses Auth configuration `{name}`, and no environment is selected. Choose the environment that defines it.")]
    NoEnvironment { name: String },
    /// The selected environment, as the request's folder gets it, has no such configuration.
    #[error("There is no Auth configuration `{name}` in environment `{environment}`. Add it under that environment's Security.Auth in http-client.env.json.")]
    NoConfiguration { name: String, environment: String },
    /// Its `Type` isn't one HttpDesk acquires a token for.
    #[error("Auth configuration `{name}` has \"Type\": \"{value}\", which HttpDesk doesn't support. Use \"OAuth2\" or \"Mock\".")]
    UnsupportedType { name: String, value: String },
    /// Its `Grant Type` isn't one HttpDesk acquires a token for.
    #[error("Auth configuration `{name}` has \"Grant Type\": \"{value}\", which HttpDesk doesn't support. Use \"Client Credentials\" or \"Authorization Code\".")]
    UnsupportedGrant { name: String, value: String },
    /// A key it can't do without (its `Type`, its `Grant Type`, or one its grant or a
    /// `Mock` needs) is missing or empty.
    #[error("Auth configuration `{name}` has no \"{key}\", which it needs. Add it to the configuration.")]
    MissingKey { name: String, key: String },
    /// Its values use variables the environment doesn't define (a client secret that
    /// isn't in the private environment file, typically). Nothing is sent to the
    /// identity provider with a `{{name}}` left in it.
    #[error("Auth configuration `{name}` uses undefined variables: {}. Define them in environment `{environment}` (a client secret belongs in http-client.private.env.json).", variables.join(", "))]
    UndefinedVariables { name: String, environment: String, variables: Vec<String> },
    /// The request was resolved without an Acquired token for the reference: nothing
    /// acquired one before it.
    #[error("There is no Acquired token for Auth configuration `{name}`. Send the request to acquire one.")]
    NotAcquired { name: String },
    /// Its `Acquire Automatically` is `false` and no valid Acquired token is held: a
    /// send doesn't acquire one for it. The explicit Acquire actions do.
    #[error("Auth configuration `{name}` has \"Acquire Automatically\": false, and there is no valid Acquired token for it. Acquire one, then send again.")]
    AutomaticAcquisitionOff { name: String },
    /// The identity provider refused the token request. `body` is what it answered.
    #[error("The identity provider refused the token request for Auth configuration `{name}` ({status}):\n{body}")]
    Provider { name: String, status: u16, body: String },
    /// The token request got no answer: the network, TLS or the `Token URL` failed.
    #[error("The token request for Auth configuration `{name}` to {url} failed: {message}")]
    TokenRequest { name: String, url: String, message: String },
    /// The identity provider answered with success but no usable token.
    #[error(
        "The identity provider's answer to the token request for Auth configuration `{name}` has no token: {reason}"
    )]
    InvalidResponse { name: String, reason: String },
    /// A key holds a value that isn't one of those it can have. `key` is the path to
    /// it inside the configuration, and `allowed` lists the values, as a phrase.
    #[error("Auth configuration `{name}` has \"{key}\": \"{value}\", which HttpDesk doesn't support. Use {allowed}.")]
    UnsupportedValue { name: String, key: String, value: String, allowed: String },
    /// Its `Redirect URL` isn't one HttpDesk can listen on (ADR-0013).
    #[error("Auth configuration `{name}` has \"Redirect URL\": \"{url}\", which HttpDesk can't receive the sign-in on. Rider shows the sign-in in a browser of its own and intercepts the redirect, so any URL works there. HttpDesk signs you in in your own browser and listens for the redirect on this computer, so the URL must be http://localhost:port/… or http://127.0.0.1:port/…. Register one with the identity provider and use it here.")]
    RedirectNotLoopback { name: String, url: String },
    /// The token needs the user to sign in, and this send may not open a browser: it
    /// is part of a Run, which never waits for the user.
    #[error("Auth configuration `{name}` needs you to sign in, which a Run doesn't wait for. Sign in first by sending a request that uses it, then start the Run again.")]
    SignInNeeded { name: String },
    /// The port of its `Redirect URL` couldn't be listened on (`in_use`: because
    /// something else is). No other port is tried: the identity provider accepts only
    /// the registered one.
    #[error("The sign-in for Auth configuration `{name}` couldn't listen on port {port} of this computer, the one in its \"Redirect URL\": {message}. Close what is using the port, or register another Redirect URL with the identity provider.")]
    PortUnavailable { name: String, port: u16, in_use: bool, message: String },
    /// The browser couldn't be opened on the identity provider's page.
    #[error("The browser couldn't be opened to sign in for Auth configuration `{name}`: {message}")]
    BrowserNotOpened { name: String, message: String },
    /// Nobody finished signing in before the sign-in gave up waiting.
    #[error("The sign-in for Auth configuration `{name}` at {host} wasn't finished within {}, so HttpDesk stopped waiting. Send the request again to sign in.", sign_in::duration_text(*waited))]
    SignInTimedOut { name: String, host: String, waited: std::time::Duration },
    /// The identity provider redirected back with an error instead of a code
    /// (RFC 6749 §4.1.2.1). `error` is its code and `description` what it said, if anything.
    #[error("The identity provider refused the sign-in for Auth configuration `{name}`: {error}{}", description.as_deref().map(|d| format!("\n{d}")).unwrap_or_default())]
    SignInRefused { name: String, error: String, description: Option<String> },
    /// Its `key` (a path of keys, for a nested one) uses `variable`, a dynamic variable
    /// that reads a value from this computer, directly or through a variable of the
    /// environment. Nothing of the kind is resolved inside an Auth configuration, so
    /// that an environment file can't have such a value sent to its `Token URL`.
    #[error("Auth configuration `{name}` uses {variable} in \"{key}\". HttpDesk doesn't resolve a variable that reads from this computer ($processEnv, $env., $dotenv) inside an Auth configuration: an environment file could otherwise send a value of yours to the identity provider it names. Put the value in the environment instead (a Secret belongs in http-client.private.env.json).")]
    ReadsOutside { name: String, key: String, variable: String },
    /// The request reads its ID token (`$auth.idToken`, or `$auth.token` with `"Use ID
    /// Token": true`) and there is none: a `Mock` without an `ID Token`, or a token
    /// that came without one.
    #[error(
        "There is no ID token for Auth configuration `{name}`. An identity provider gives one with the token when the configuration's \"Scope\" includes openid; a \"Mock\" configuration gives one in its \"ID Token\"."
    )]
    NoIdToken { name: String },
    /// The Session was cleared while the token was being acquired (during a sign-in,
    /// typically): what the identity provider gave is not kept, and the send is not
    /// made with a token the Session doesn't hold.
    #[error("The Session was cleared while a token for Auth configuration `{name}` was being acquired, so the token wasn't kept. Send the request again to acquire one.")]
    SessionCleared { name: String },
}

impl AuthError {
    /// The Auth configuration it is about, as the request wrote its name.
    pub fn name(&self) -> &str {
        match self {
            AuthError::NoEnvironment { name }
            | AuthError::NoConfiguration { name, .. }
            | AuthError::UnsupportedType { name, .. }
            | AuthError::UnsupportedGrant { name, .. }
            | AuthError::MissingKey { name, .. }
            | AuthError::UndefinedVariables { name, .. }
            | AuthError::NotAcquired { name }
            | AuthError::AutomaticAcquisitionOff { name }
            | AuthError::Provider { name, .. }
            | AuthError::TokenRequest { name, .. }
            | AuthError::InvalidResponse { name, .. }
            | AuthError::UnsupportedValue { name, .. }
            | AuthError::RedirectNotLoopback { name, .. }
            | AuthError::SignInNeeded { name }
            | AuthError::PortUnavailable { name, .. }
            | AuthError::BrowserNotOpened { name, .. }
            | AuthError::SignInTimedOut { name, .. }
            | AuthError::SignInRefused { name, .. }
            | AuthError::ReadsOutside { name, .. }
            | AuthError::NoIdToken { name }
            | AuthError::SessionCleared { name } => name,
        }
    }

    /// Which problem it is, as the UI knows it: `AuthErrorDetails["reason"]` in
    /// `src/lib/authErrors.ts`, which picks the heading, hint and fix-it button by it.
    pub fn reason(&self) -> &'static str {
        match self {
            AuthError::NoEnvironment { .. } => "noEnvironment",
            AuthError::NoConfiguration { .. } => "noConfiguration",
            AuthError::UnsupportedType { .. } => "unsupportedType",
            AuthError::UnsupportedGrant { .. } => "unsupportedGrant",
            AuthError::MissingKey { .. } => "missingKey",
            AuthError::UndefinedVariables { .. } => "undefinedVariables",
            AuthError::NotAcquired { .. } => "notAcquired",
            AuthError::AutomaticAcquisitionOff { .. } => "automaticAcquisitionOff",
            AuthError::Provider { .. } => "provider",
            AuthError::TokenRequest { .. } => "tokenRequest",
            AuthError::InvalidResponse { .. } => "invalidResponse",
            AuthError::UnsupportedValue { .. } => "unsupportedValue",
            AuthError::RedirectNotLoopback { .. } => "redirectNotLoopback",
            AuthError::SignInNeeded { .. } => "signInNeeded",
            AuthError::PortUnavailable { .. } => "portUnavailable",
            AuthError::BrowserNotOpened { .. } => "browserNotOpened",
            AuthError::SignInTimedOut { .. } => "signInTimedOut",
            AuthError::SignInRefused { .. } => "signInRefused",
            AuthError::ReadsOutside { .. } => "readsOutside",
            AuthError::NoIdToken { .. } => "noIdToken",
            AuthError::SessionCleared { .. } => "sessionCleared",
        }
    }

    /// The structured facts of the send error: the configuration's `name`, the
    /// `reason`, and what that reason adds (`AuthErrorDetails` in `src/lib/authErrors.ts`).
    pub fn details(&self) -> serde_json::Value {
        use serde_json::json;
        let mut details = json!({ "name": self.name(), "reason": self.reason() });
        let more = match self {
            AuthError::NoConfiguration { environment, .. } => json!({ "environment": environment }),
            AuthError::UnsupportedType { value, .. } | AuthError::UnsupportedGrant { value, .. } => {
                json!({ "value": value })
            }
            AuthError::MissingKey { key, .. } => json!({ "key": key }),
            AuthError::UndefinedVariables { environment, variables, .. } => {
                json!({ "environment": environment, "variables": variables })
            }
            AuthError::Provider { status, body, .. } => json!({ "status": status, "body": body }),
            AuthError::TokenRequest { url, .. } => json!({ "url": url }),
            AuthError::NoEnvironment { .. } | AuthError::NotAcquired { .. } | AuthError::InvalidResponse { .. } => {
                json!({})
            }
            AuthError::UnsupportedValue { key, value, .. } => json!({ "key": key, "value": value }),
            AuthError::RedirectNotLoopback { url, .. } => json!({ "url": url }),
            AuthError::PortUnavailable { port, in_use, .. } => json!({ "port": port, "inUse": in_use }),
            AuthError::SignInTimedOut { host, .. } => json!({ "host": host }),
            AuthError::SignInRefused { error, description, .. } => {
                json!({ "error": error, "description": description })
            }
            AuthError::SignInNeeded { .. }
            | AuthError::BrowserNotOpened { .. }
            | AuthError::AutomaticAcquisitionOff { .. }
            | AuthError::NoIdToken { .. }
            | AuthError::SessionCleared { .. } => json!({}),
            AuthError::ReadsOutside { key, variable, .. } => json!({ "key": key, "variable": variable }),
        };
        if let (Some(details), serde_json::Value::Object(more)) = (details.as_object_mut(), more) {
            details.extend(more);
        }
        details
    }
}

/// The Acquired tokens a request in folder `dir` can read with `environment` selected,
/// as the Session holds them now: for each Auth configuration in scope, its valid token
/// or that there is none. Nothing is acquired. What a preview's Resolver is given, and
/// a send's before it acquires.
pub fn held_tokens(
    root: Option<&Path>,
    dir: &Path,
    environment: Option<&str>,
    variables: &HashMap<String, String>,
    session: &Session,
) -> AuthTokens {
    let (Some(root), Some(environment)) = (root, environment) else { return AuthTokens::default() };
    let configurations = configurations(root, dir, environment);
    let mut tokens = AuthTokens::in_environment(environment, []);
    for name in configurations.names() {
        match configurations.resolve(&name, variables) {
            Ok(configuration) => {
                let held = session.acquired_tokens().valid(&configuration);
                let (token, id_token) = read(&configuration, held);
                tokens.set(&name, token);
                tokens.set_id_token(&name, id_token);
                if let Some(notice) = unsupported_keys_notice(&configuration) {
                    tokens.notice(&name, notice);
                }
            }
            Err(problem) => tokens.set(&name, AuthToken::Problem(problem)),
        }
    }
    tokens
}

/// What `$auth.token` and `$auth.idToken` read for `configuration` of `acquired`, its
/// Acquired token if it has a valid one: with `"Use ID Token": true` the former reads
/// the ID token too. A token that came with no ID token is a problem for whichever
/// reads that.
fn read(configuration: &Configuration, acquired: Option<Acquired>) -> (AuthToken, AuthToken) {
    let Some(Acquired { access_token, id_token }) = acquired else { return (AuthToken::NotHeld, AuthToken::NotHeld) };
    let no_id_token = || AuthToken::Problem(AuthError::NoIdToken { name: configuration.key.name.clone() });
    let id_token = id_token.map(AuthToken::Held).unwrap_or_else(no_id_token);
    let token = if configuration.use_id_token { id_token.clone() } else { AuthToken::Held(access_token) };
    (token, id_token)
}

/// What a request that uses `configuration` is told about the keys of it that HttpDesk
/// doesn't act on, when it has some. They are no reason not to send: Rider acts on
/// some of them, and they stay in the file.
fn unsupported_keys_notice(configuration: &Configuration) -> Option<String> {
    let keys = &configuration.unsupported_keys;
    let quoted: Vec<String> = keys.iter().map(|key| format!("\"{key}\"")).collect();
    (!keys.is_empty()).then(|| {
        format!(
            "Auth configuration `{}` has {} HttpDesk doesn't act on: {}. {} kept in the environment file and ignored.",
            configuration.key.name,
            if keys.len() == 1 { "a key" } else { "keys" },
            quoted.join(", "),
            if keys.len() == 1 { "It is" } else { "They are" },
        )
    })
}

/// The send path's one call: acquires a token for each Auth configuration in
/// `references` that has no valid one (ADR-0014; by its refresh token when one is held,
/// so the user isn't asked to sign in again), and returns what the request's
/// Resolver then reads. `references` are the ones the request makes
/// ([`crate::exec::auth_references`]); `dir` is its folder and `variables` its
/// environment's, Secrets included, which a configuration's `{{variables}}` resolve
/// from. A reference that can't be satisfied, or a failed acquisition, blocks the send;
/// so does one whose configuration has `"Acquire Automatically": false` and no valid
/// token, which only the explicit Acquire actions get.
pub async fn tokens_for_send(
    ctx: &SendContext,
    dir: &Path,
    variables: &HashMap<String, String>,
    references: &[AuthReference],
) -> Result<AuthTokens, ExecError> {
    let (root, environment) = (ctx.root.as_deref(), ctx.environment.as_deref());
    let mut tokens = held_tokens(root, dir, environment, variables, &ctx.session);
    // With no environment there is nothing to acquire: the Resolver reports each reference.
    if let (false, Some(root), Some(environment)) = (references.is_empty(), root, environment) {
        let configurations = configurations(root, dir, environment);
        // The token request goes out as a send from this environment would (TLS included).
        let ssl = env::ssl_config(root, dir, environment);
        let acquirer = Acquirer::new(ctx, &ssl);
        for reference in references {
            let configuration = configurations.resolve(&reference.name, variables)?;
            if !configuration.acquire_automatically {
                // What `held_tokens` found is all this send may use.
                if ctx.session.acquired_tokens().valid(&configuration).is_none() {
                    return Err(AuthError::AutomaticAcquisitionOff { name: reference.name.clone() }.into());
                }
                continue;
            }
            // The tokens this send got are the ones it uses, however soon they expire.
            let acquired = acquirer.acquire(&configuration, Acquire::OrRefresh).await?;
            let (token, id_token) = read(&configuration, Some(acquired));
            tokens.set(&reference.name, token);
            tokens.set_id_token(&reference.name, id_token);
        }
    }
    Ok(tokens)
}
