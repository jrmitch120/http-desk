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
//!   variable. The latest one per configuration is kept in the Session, masked ([`acquire`]).
//!
//! The send path makes one call, [`tokens_for_send`]; the Acquire actions and what the
//! Auth editor shows are in [`actions`]; everything else is in the other submodules.

pub mod acquire;
pub mod actions;
pub mod config;
pub mod tokens;

use std::collections::HashMap;
use std::path::Path;

pub use acquire::{Acquire, Acquirer, AuthHost, OpenUrl};
pub use config::{configurations, AuthConfigurations, Configuration, ConfigurationKey, Grant};
pub use tokens::{AcquiredTokens, TokenRequestRecord, TokenStatus};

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
    #[error("Auth configuration `{name}` has \"Type\": \"{value}\", which HttpDesk doesn't support. Use \"OAuth2\".")]
    UnsupportedType { name: String, value: String },
    /// Its `Grant Type` isn't one HttpDesk acquires a token for.
    #[error("Auth configuration `{name}` has \"Grant Type\": \"{value}\", which HttpDesk doesn't support. Use \"Client Credentials\".")]
    UnsupportedGrant { name: String, value: String },
    /// A key its grant needs is missing or empty.
    #[error("Auth configuration `{name}` has no \"{key}\", which its grant needs. Add it to the configuration.")]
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
            | AuthError::Provider { name, .. }
            | AuthError::TokenRequest { name, .. }
            | AuthError::InvalidResponse { name, .. } => name,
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
            AuthError::Provider { .. } => "provider",
            AuthError::TokenRequest { .. } => "tokenRequest",
            AuthError::InvalidResponse { .. } => "invalidResponse",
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
    let tokens = configurations.names().into_iter().map(|name| {
        let token = match configurations.resolve(&name, variables) {
            Ok(configuration) => match session.acquired_tokens().valid(&configuration) {
                Some(token) => AuthToken::Held(token),
                None => AuthToken::NotHeld,
            },
            Err(problem) => AuthToken::Problem(problem),
        };
        (name, token)
    });
    AuthTokens::in_environment(environment, tokens)
}

/// The send path's one call: acquires a token for each Auth configuration in
/// `references` that has no valid one (ADR-0014), and returns what the request's
/// Resolver then reads. `references` are the ones the request makes
/// ([`crate::exec::auth_references`]); `dir` is its folder and `variables` its
/// environment's, Secrets included, which a configuration's `{{variables}}` resolve
/// from. A reference that can't be satisfied, or a failed acquisition, blocks the send.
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
            // The token this send got is the one it uses, however soon it expires.
            let token = acquirer.acquire(&configuration, Acquire::OrRefresh).await?;
            tokens.set(&reference.name, AuthToken::Held(token));
        }
    }
    Ok(tokens)
}
