//! Reading Auth configurations: an environment's `Security.Auth` in the shared
//! environment file, and one entry of it resolved and checked into a [`Configuration`].
//!
//! - Only the shared (public) file is read, and only a named environment: that is where
//!   JetBrains documents the convention (`docs/research/oauth-security-auth.md`).
//! - Lookup is ADR-0004's: the nearest folder whose shared file defines the selected
//!   environment supplies its configurations, whole. Nothing is borrowed from another folder.
//! - Every string value may hold `{{variables}}`, resolved from the environment alone
//!   (its Secrets included), not from the request's File variables, Global variables or
//!   prompts: a configuration that resolved differently per request would keep
//!   discarding its own Acquired token. (So would a dynamic variable that generates a
//!   new value each time; JetBrains documents none inside a configuration.)
//! - Key names are the JetBrains ones, spaces included, kept here as constants so that
//!   whatever writes a configuration spells them the same way.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use super::AuthError;
use crate::env;
use crate::vars::Resolver;

/// The environment object's key holding its security settings, and the key inside it
/// that holds the Auth configurations by name.
pub const SECURITY: &str = "Security";
pub const AUTH: &str = "Auth";

/// The keys of an Auth configuration, as JetBrains spells them.
pub const TYPE: &str = "Type";
pub const GRANT_TYPE: &str = "Grant Type";
pub const TOKEN_URL: &str = "Token URL";
pub const CLIENT_ID: &str = "Client ID";
pub const CLIENT_SECRET: &str = "Client Secret";
pub const SCOPE: &str = "Scope";

/// The values of [`TYPE`] and [`GRANT_TYPE`] read here, matched without regard to case.
pub const TYPE_OAUTH2: &str = "OAuth2";
pub const GRANT_CLIENT_CREDENTIALS: &str = "Client Credentials";

/// What an Acquired token is kept under (ADR-0014): two folders that each define a
/// `dev` environment with a configuration `api` have different keys, and so do two
/// environments of one file.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ConfigurationKey {
    /// The shared environment file that supplied the configuration.
    pub env_file: PathBuf,
    pub environment: String,
    pub name: String,
}

/// The Auth configurations a request in a folder can use with an environment selected
/// (see [`configurations`]), as written in the file.
#[derive(Debug, Clone, Default)]
pub struct AuthConfigurations {
    /// The file that supplies the environment; `None` when no shared file defines it.
    env_file: Option<PathBuf>,
    environment: String,
    /// `Security.Auth` as written: each name with its entry.
    raw: Map<String, Value>,
}

/// The Auth configurations a request in folder `dir` (inside workspace `root`) can use
/// with `environment` selected: the `Security.Auth` of that environment in the nearest
/// shared environment file that defines it (ADR-0004). None when no file defines the
/// environment or a file can't be read; the send reports the latter itself.
pub fn configurations(root: &Path, dir: &Path, environment: &str) -> AuthConfigurations {
    let chain = env::lookup_chain(root, dir);
    let definition = env::nearest_definitions(&chain, env::ENV_FILE)
        .ok()
        .and_then(|definitions| definitions.into_iter().find(|d| d.name == environment));
    let Some(definition) = definition else {
        return AuthConfigurations { environment: environment.to_string(), ..Default::default() };
    };
    AuthConfigurations {
        env_file: Some(definition.dir.join(env::ENV_FILE)),
        environment: environment.to_string(),
        raw: auth_object(&definition.obj).cloned().unwrap_or_default(),
    }
}

/// `Security.Auth` of an environment's object in the shared file, when it has one.
pub(crate) fn auth_object(environment: &Map<String, Value>) -> Option<&Map<String, Value>> {
    environment.get(SECURITY)?.get(AUTH)?.as_object()
}

impl AuthConfigurations {
    /// The names of the configurations, in file order.
    pub fn names(&self) -> Vec<String> {
        self.raw.iter().filter(|(_, entry)| entry.is_object()).map(|(name, _)| name.clone()).collect()
    }

    /// What `name`'s Acquired token is kept under.
    pub fn key(&self, name: &str) -> ConfigurationKey {
        ConfigurationKey {
            env_file: self.env_file.clone().unwrap_or_default(),
            environment: self.environment.clone(),
            name: name.to_string(),
        }
    }

    /// `name`'s entry with its `{{variables}}` resolved from `variables` (the
    /// environment's, Secrets included) and checked; `Err` says what is wrong with it.
    pub fn resolve(&self, name: &str, variables: &HashMap<String, String>) -> Result<Configuration, AuthError> {
        let Some(entry) = self.raw.get(name).and_then(Value::as_object) else {
            return Err(AuthError::NoConfiguration { name: name.to_string(), environment: self.environment.clone() });
        };
        let entry = Entry { name, entry, variables: Resolver::new(variables.clone()) };
        let kind = entry.text(TYPE).unwrap_or_default();
        if !kind.eq_ignore_ascii_case(TYPE_OAUTH2) {
            return Err(AuthError::UnsupportedType { name: name.to_string(), value: kind });
        }
        let grant = entry.text(GRANT_TYPE).unwrap_or_default();
        if !grant.eq_ignore_ascii_case(GRANT_CLIENT_CREDENTIALS) {
            return Err(AuthError::UnsupportedGrant { name: name.to_string(), value: grant });
        }
        let grant = client_credentials(&entry)?;
        let undefined = entry.variables.undefined();
        if !undefined.is_empty() {
            return Err(AuthError::UndefinedVariables {
                name: name.to_string(),
                environment: self.environment.clone(),
                variables: undefined,
            });
        }
        Ok(Configuration {
            key: self.key(name),
            grant,
            acquire_automatically: true,
            use_id_token: false,
            unsupported_keys: Vec::new(),
        })
    }
}

/// One entry of `Security.Auth` being read: its keys, resolved as they are read.
struct Entry<'a> {
    name: &'a str,
    entry: &'a Map<String, Value>,
    /// Resolves from the environment alone; it also remembers the Undefined variables it met.
    variables: Resolver,
}

impl Entry<'_> {
    /// The value of `key` with its variables resolved; `None` when it's absent or not text.
    fn text(&self, key: &str) -> Option<String> {
        self.entry.get(key).and_then(Value::as_str).map(|written| self.variables.resolve(written))
    }

    /// The value of `key`, which the grant can't do without.
    fn required(&self, key: &str) -> Result<String, AuthError> {
        self.text(key)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| AuthError::MissingKey { name: self.name.to_string(), key: key.to_string() })
    }
}

/// The keys of the client credentials grant, with the defaults: the client's ID and
/// secret, where to ask, and the scope if one is set.
fn client_credentials(entry: &Entry) -> Result<Grant, AuthError> {
    Ok(Grant::ClientCredentials {
        token_url: entry.required(TOKEN_URL)?.trim().to_string(),
        client_id: entry.required(CLIENT_ID)?,
        client_secret: entry.required(CLIENT_SECRET)?,
        scope: entry.text(SCOPE).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
    })
}

/// One Auth configuration, resolved and checked: everything acquisition needs. Two are
/// equal when every resolved value is: an Acquired token obtained with one that is no
/// longer equal to the configuration in the file is not used (ADR-0014).
#[derive(Clone, PartialEq, Eq)]
pub struct Configuration {
    pub key: ConfigurationKey,
    pub grant: Grant,
    /// Whether a send acquires a token when it has no valid one. `true`: the JetBrains default.
    pub acquire_automatically: bool,
    /// Whether `$auth.token` yields the ID token. `false`: the JetBrains default.
    pub use_id_token: bool,
    /// Keys of the entry that HttpDesk doesn't act on. They stay in the file.
    pub unsupported_keys: Vec<String>,
}

/// How a configuration's token is obtained, with the resolved values that takes.
#[derive(Clone, PartialEq, Eq)]
pub enum Grant {
    /// The client credentials grant (RFC 6749 §4.4): the client's own ID and secret.
    ClientCredentials { token_url: String, client_id: String, client_secret: String, scope: Option<String> },
}

/// By hand, so a client secret is never printed.
impl std::fmt::Debug for Configuration {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Configuration").field("key", &self.key).finish_non_exhaustive()
    }
}
