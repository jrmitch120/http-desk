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
//! - A dynamic variable that reads a value from this computer (`$processEnv`, `$env.`,
//!   `$dotenv`) is not resolved inside a configuration, directly or through a variable:
//!   the shared file of a repository someone cloned could otherwise send such a value
//!   to a `Token URL` of its own choosing on any send (#266, user story 40). It is
//!   reported, naming the key, and nothing is sent.
//! - What is wrong with a configuration is found when it is used, never when the file is
//!   read: each problem is an [`AuthError`] that blocks the send. Keys HttpDesk doesn't
//!   act on are no problem: they are listed ([`Configuration::unsupported_keys`]) for
//!   the request that uses the configuration to be told, and stay in the file.
//! - Key names are the JetBrains ones, spaces included, kept here as constants so that
//!   whatever writes a configuration spells them the same way.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use super::{AuthError, AuthProblem};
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
pub const AUTH_URL: &str = "Auth URL";
pub const REDIRECT_URL: &str = "Redirect URL";
pub const PKCE: &str = "PKCE";
pub const CUSTOM_REQUEST_PARAMETERS: &str = "Custom Request Parameters";
pub const CLIENT_CREDENTIALS: &str = "Client Credentials";
pub const ACQUIRE_AUTOMATICALLY: &str = "Acquire Automatically";
pub const USE_ID_TOKEN: &str = "Use ID Token";

/// The keys of a `Mock` configuration: the tokens it stands in with.
pub const TOKEN: &str = "Token";
pub const ID_TOKEN: &str = "ID Token";

/// Every key HttpDesk acts on (#266, "Reading Auth configurations"), whatever the
/// `Type` or grant: a key of another grant is no surprise in a configuration whose
/// `Type` or `Grant Type` is switched back and forth. Any other key is reported when
/// the configuration is used.
const SUPPORTED_KEYS: &[&str] = &[
    TYPE,
    GRANT_TYPE,
    TOKEN_URL,
    CLIENT_ID,
    CLIENT_SECRET,
    CLIENT_CREDENTIALS,
    SCOPE,
    ACQUIRE_AUTOMATICALLY,
    CUSTOM_REQUEST_PARAMETERS,
    AUTH_URL,
    REDIRECT_URL,
    PKCE,
    USE_ID_TOKEN,
    TOKEN,
    ID_TOKEN,
];

/// The keys of the object form of [`PKCE`].
pub const CODE_CHALLENGE_METHOD: &str = "Code Challenge Method";
pub const CODE_VERIFIER: &str = "Code Verifier";

/// The keys of the object form of one of the [`CUSTOM_REQUEST_PARAMETERS`].
pub const VALUE: &str = "Value";
pub const USE: &str = "Use";

/// The values of [`TYPE`] and [`GRANT_TYPE`] read here, matched without regard to case.
pub const TYPE_OAUTH2: &str = "OAuth2";
pub const TYPE_MOCK: &str = "Mock";
pub const GRANT_CLIENT_CREDENTIALS: &str = "Client Credentials";
pub const GRANT_AUTHORIZATION_CODE: &str = "Authorization Code";

/// The values of [`CODE_CHALLENGE_METHOD`], matched without regard to case. `S256` is
/// RFC 7636's name for what JetBrains documents as `SHA-256`; both are read.
pub const METHOD_SHA_256: &str = "SHA-256";
pub const METHOD_S256: &str = "S256";
pub const METHOD_PLAIN: &str = "plain";

/// The values of [`CLIENT_CREDENTIALS`], matched without regard to case.
pub const CREDENTIALS_BASIC: &str = "basic";
pub const CREDENTIALS_IN_BODY: &str = "in body";
pub const CREDENTIALS_NONE: &str = "none";

/// The values of [`USE`], matched without regard to case.
pub const USE_EVERYWHERE: &str = "Everywhere";
pub const USE_IN_AUTH_REQUEST: &str = "In Auth Request";
pub const USE_IN_TOKEN_REQUEST: &str = "In Token Request";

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
    /// The names of the environment's variables that are Secrets for this folder: a
    /// value one of them supplied is masked wherever a token request is shown.
    secret_names: HashSet<String>,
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
    let raw = auth_object(&definition.obj).cloned().unwrap_or_default();
    // Read only when there is a configuration to mask for: most environments have none.
    let secret_names = match raw.is_empty() {
        true => HashSet::new(),
        false => env::load_for(root, dir).map(|set| env::secret_names(&set, Some(environment))).unwrap_or_default(),
    };
    AuthConfigurations {
        env_file: Some(definition.dir.join(env::ENV_FILE)),
        environment: environment.to_string(),
        raw,
        secret_names,
    }
}

/// `Security.Auth` of an environment's object in the shared file, when it has one.
pub(crate) fn auth_object(environment: &Map<String, Value>) -> Option<&Map<String, Value>> {
    environment.get(SECURITY)?.get(AUTH)?.as_object()
}

impl AuthConfigurations {
    /// The Auth configurations of `environment` as `set` has them (a folder's own pair
    /// of env files as the Environments window holds it, edits not saved), as though
    /// `env_file` supplied them: what Test resolves against (#300). `secret_names` are
    /// the variables whose values are masked.
    pub fn of_set(
        env_file: PathBuf,
        set: &env::EnvironmentSet,
        environment: &str,
        secret_names: HashSet<String>,
    ) -> Self {
        let raw = set
            .environments
            .iter()
            .find(|e| e.name == environment)
            .map(|e| e.auth_configurations.iter().map(|c| (c.name.clone(), Value::Object(c.value.clone()))).collect())
            .unwrap_or_default();
        AuthConfigurations { env_file: Some(env_file), environment: environment.to_string(), raw, secret_names }
    }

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
            return Err(AuthProblem::NoConfiguration { environment: self.environment.clone() }.of(name));
        };
        let resolver = Resolver::new(variables.clone()).without_reading();
        let (resolved, refused_in) = (RefCell::new(Vec::new()), RefCell::new(None));
        let entry = Entry { name, entry, variables: resolver, resolved, refused_in };
        let grant = entry.grant();
        // First, whatever else is wrong: nothing of this computer's goes into a configuration.
        if let Some((key, variable)) = entry.refused_in.take() {
            return Err(AuthProblem::ReadsOutside { key, variable }.of(name));
        }
        let grant = grant?;
        let acquire_automatically = acquire_automatically(&entry)?;
        let undefined = entry.variables.undefined();
        if !undefined.is_empty() {
            let environment = self.environment.clone();
            return Err(AuthProblem::UndefinedVariables { environment, variables: undefined }.of(name));
        }
        // A Secret whose value went into one of the configuration's values. (One that
        // merely equals part of a value is masked too: too much, never too little.)
        // Without the white space around it, which a `Token URL` or `Scope` that is
        // the Secret loses before it is sent: the value is then found either way.
        let resolved = entry.resolved.take();
        let mut secret_values: Vec<String> = self
            .secret_names
            .iter()
            .filter_map(|secret| variables.get(secret))
            .map(|value| value.trim())
            .filter(|value| !value.is_empty() && resolved.iter().any(|text| text.contains(value)))
            .map(str::to_string)
            .collect();
        secret_values.sort();
        secret_values.dedup();
        Ok(Configuration {
            key: self.key(name),
            grant,
            secret_values,
            acquire_automatically,
            use_id_token: entry.entry.get(USE_ID_TOKEN) == Some(&Value::Bool(true)),
            unsupported_keys: entry
                .entry
                .keys()
                .filter(|key| !SUPPORTED_KEYS.contains(&key.as_str()))
                .cloned()
                .collect(),
        })
    }
}

/// `Acquire Automatically`: a boolean, on when the key is absent (the JetBrains default).
/// Anything else in its place (the text `"false"`, a number) is reported, never read as
/// either: a send that acquired a token the file meant to withhold, or withheld one it
/// meant to acquire, would be a guess.
fn acquire_automatically(entry: &Entry) -> Result<bool, AuthError> {
    match entry.entry.get(ACQUIRE_AUTOMATICALLY) {
        None => Ok(true),
        Some(Value::Bool(on)) => Ok(*on),
        Some(other) => {
            let written = other.as_str().map(str::to_string).unwrap_or_else(|| other.to_string());
            Err(entry.unsupported_value(ACQUIRE_AUTOMATICALLY, written, "true or false".to_string()))
        }
    }
}

/// One entry of `Security.Auth` being read: its keys, resolved as they are read.
struct Entry<'a> {
    name: &'a str,
    entry: &'a Map<String, Value>,
    /// Resolves from the environment alone; it also remembers the Undefined variables it met.
    variables: Resolver,
    /// Every value read so far, resolved: what tells which Secrets the configuration used.
    resolved: RefCell<Vec<String>>,
    /// The first key whose value uses a dynamic variable that isn't read here (see the
    /// module docs), with that variable as written.
    refused_in: RefCell<Option<(String, String)>>,
}

impl Entry<'_> {
    /// How the configuration's token is obtained, by its `Type` and `Grant Type`
    /// (matched without regard to case), with the keys that takes.
    fn grant(&self) -> Result<Grant, AuthError> {
        let kind = self.required(TYPE)?;
        if kind.eq_ignore_ascii_case(TYPE_MOCK) {
            return mock(self);
        }
        if !kind.eq_ignore_ascii_case(TYPE_OAUTH2) {
            return Err(AuthProblem::UnsupportedType { value: kind }.of(self.name));
        }
        let grant = self.required(GRANT_TYPE)?;
        if grant.eq_ignore_ascii_case(GRANT_CLIENT_CREDENTIALS) {
            client_credentials(self)
        } else if grant.eq_ignore_ascii_case(GRANT_AUTHORIZATION_CODE) {
            authorization_code(self)
        } else {
            Err(AuthProblem::UnsupportedGrant { value: grant }.of(self.name))
        }
    }

    /// `written`, the text at `key` (a path of keys, for a nested one), with its
    /// variables resolved. Every value goes through here, so that `resolved` misses
    /// none, and neither does the refusal to read from this computer.
    fn resolve(&self, key: &str, written: &str) -> String {
        let before = self.variables.refused().len();
        let resolved = self.variables.resolve(written);
        if let Some(variable) = self.variables.refused().get(before) {
            self.refused_in.borrow_mut().get_or_insert_with(|| (key.to_string(), format!("{{{{{variable}}}}}")));
        }
        self.resolved.borrow_mut().push(resolved.clone());
        resolved
    }

    /// The value of `key` with its variables resolved; `None` when it's absent or not text.
    fn text(&self, key: &str) -> Option<String> {
        self.entry.get(key).and_then(Value::as_str).map(|written| self.resolve(key, written))
    }

    /// The value of `key`, which the configuration can't do without.
    fn required(&self, key: &str) -> Result<String, AuthError> {
        self.text(key)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| AuthProblem::MissingKey { key: key.to_string() }.of(self.name))
    }

    /// `key` (a path of keys, for a nested one) holds `value`, which isn't one of the
    /// values it can have: `allowed` lists those, as a phrase.
    fn unsupported_value(&self, key: &str, value: String, allowed: String) -> AuthError {
        AuthProblem::UnsupportedValue { key: key.to_string(), value, allowed }.of(self.name)
    }
}

/// The keys of a `Mock` configuration (the research note): `Token` stands in for the
/// access token and `ID Token`, if there is one, for the ID token. Nothing is asked of
/// an identity provider.
fn mock(entry: &Entry) -> Result<Grant, AuthError> {
    Ok(Grant::Mock { token: entry.required(TOKEN)?, id_token: entry.text(ID_TOKEN).filter(|token| !token.is_empty()) })
}

/// The keys of the client credentials grant, with the defaults: where to ask, the
/// client's ID and secret and where they go, the scope if one is set, and the custom
/// parameters. The `Token URL` and the `Client ID` are always needed; the secret is
/// too, unless `Client Credentials` is `none`: nothing would send it.
fn client_credentials(entry: &Entry) -> Result<Grant, AuthError> {
    let token_url = entry.required(TOKEN_URL)?.trim().to_string();
    let client_id = entry.required(CLIENT_ID)?;
    let credentials = placement(entry)?;
    let client_secret = match credentials {
        Placement::None => entry.text(CLIENT_SECRET).filter(|secret| !secret.is_empty()),
        Placement::Basic | Placement::InBody => Some(entry.required(CLIENT_SECRET)?),
    };
    let (scope, parameters) = (scope(entry), custom_parameters(entry)?);
    Ok(Grant::ClientCredentials(TokenEndpoint { token_url, client_id, client_secret, credentials, scope, parameters }))
}

/// `Scope`, trimmed; `None` when it is absent or empty: none is then asked for.
fn scope(entry: &Entry) -> Option<String> {
    entry.text(SCOPE).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// `Client Credentials`: where the token request carries the client's ID and secret.
/// HTTP Basic when the key is absent, as in JetBrains.
fn placement(entry: &Entry) -> Result<Placement, AuthError> {
    // Trimmed, as the Environments modal's form reads it (`choiceOf`).
    match entry.text(CLIENT_CREDENTIALS).map(|p| p.trim().to_string()) {
        None => Ok(Placement::Basic),
        Some(p) if p.eq_ignore_ascii_case(CREDENTIALS_BASIC) => Ok(Placement::Basic),
        Some(p) if p.eq_ignore_ascii_case(CREDENTIALS_IN_BODY) => Ok(Placement::InBody),
        Some(p) if p.eq_ignore_ascii_case(CREDENTIALS_NONE) => Ok(Placement::None),
        Some(value) => {
            let allowed = format!("\"{CREDENTIALS_BASIC}\", \"{CREDENTIALS_IN_BODY}\" or \"{CREDENTIALS_NONE}\"");
            Err(entry.unsupported_value(CLIENT_CREDENTIALS, value, allowed))
        }
    }
}

/// The keys of the authorization code grant (RFC 6749 §4.1), with HttpDesk's defaults:
/// PKCE unless it's turned off, and a public client when there is no client secret.
fn authorization_code(entry: &Entry) -> Result<Grant, AuthError> {
    // Read in the order the form shows them: the first key missing is the one reported.
    let auth_url = entry.required(AUTH_URL)?.trim().to_string();
    let token_url = entry.required(TOKEN_URL)?.trim().to_string();
    let redirect = redirect(entry)?;
    let client_id = entry.required(CLIENT_ID)?;
    // Required only for client credentials (the research note): without one this is
    // a public client.
    let client_secret = entry.text(CLIENT_SECRET).filter(|secret| !secret.is_empty());
    let credentials = placement(entry)?;
    let scope = scope(entry);
    let pkce = pkce(entry)?;
    let parameters = custom_parameters(entry)?;
    let token = TokenEndpoint { token_url, client_id, client_secret, credentials, scope, parameters };
    Ok(Grant::AuthorizationCode(AuthorizationCode { auth_url, redirect, pkce, token }))
}

/// The `Redirect URL`, which must be one HttpDesk can listen on (ADR-0013):
/// `http://localhost:port/…` or `http://127.0.0.1:port/…`.
fn redirect(entry: &Entry) -> Result<Redirect, AuthError> {
    let written = entry.required(REDIRECT_URL)?.trim().to_string();
    let refused = || AuthProblem::RedirectNotLoopback { url: written.clone() }.of(entry.name);
    let url = url::Url::parse(&written).map_err(|_| refused())?;
    let host = url.host_str().filter(|host| matches!(*host, "localhost" | "127.0.0.1")).ok_or_else(refused)?;
    // The port has to be written: the listener binds exactly the one registered with
    // the identity provider. The parser drops a written `:80`, the scheme's default,
    // so that one is read from the text.
    let port = url.port().or_else(|| written_port(&written)).filter(|port| *port != 0);
    match port {
        Some(port) if url.scheme() == "http" && url.username().is_empty() && url.password().is_none() => {
            Ok(Redirect { host: host.to_string(), port, path: url.path().to_string(), url: written })
        }
        _ => Err(refused()),
    }
}

/// The port written in the authority of `url` (`scheme://host:port`, RFC 3986 §3.2):
/// what follows the last colon of the text between `//` and the path, query or
/// fragment. `None` when none is written there, wherever else the text has one.
fn written_port(url: &str) -> Option<u16> {
    let (_, after_scheme) = url.split_once("://")?;
    // A backslash ends the authority of an `http` URL too, as the parser reads it.
    let authority = after_scheme.split(['/', '?', '#', '\\']).next()?;
    let (host, port) = authority.rsplit_once(':')?;
    // Not the colon of user information, which is refused anyway.
    (!host.contains('@') && !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit())).then(|| port.parse().ok())?
}

/// `PKCE`: on with SHA-256 and a generated verifier when the key is absent or `true`
/// (a deliberate departure from JetBrains, where it is off unless set); off only for
/// `false`; the object form chooses the method and may give the verifier.
fn pkce(entry: &Entry) -> Result<Option<Pkce>, AuthError> {
    let settings = match entry.entry.get(PKCE) {
        Some(Value::Bool(false)) => return Ok(None),
        Some(Value::Object(settings)) => settings,
        _ => return Ok(Some(Pkce { method: ChallengeMethod::S256, verifier: None })),
    };
    let method_key = format!("{PKCE}.{CODE_CHALLENGE_METHOD}");
    let method =
        match settings.get(CODE_CHALLENGE_METHOD).and_then(Value::as_str).map(|m| entry.resolve(&method_key, m)) {
            None => ChallengeMethod::S256,
            Some(m) if m.eq_ignore_ascii_case(METHOD_SHA_256) || m.eq_ignore_ascii_case(METHOD_S256) => {
                ChallengeMethod::S256
            }
            Some(m) if m.eq_ignore_ascii_case(METHOD_PLAIN) => ChallengeMethod::Plain,
            Some(value) => {
                let allowed = format!("\"{METHOD_SHA_256}\", \"{METHOD_S256}\" or \"{METHOD_PLAIN}\"");
                return Err(entry.unsupported_value(&method_key, value, allowed));
            }
        };
    let verifier_key = format!("{PKCE}.{CODE_VERIFIER}");
    let verifier = settings.get(CODE_VERIFIER).and_then(Value::as_str).map(|v| entry.resolve(&verifier_key, v));
    Ok(Some(Pkce { method, verifier: verifier.filter(|v| !v.is_empty()) }))
}

/// `Custom Request Parameters`: each name with a string, an array (the parameter then
/// goes once per element) or an object with `Value` and `Use`. A parameter with no
/// `Use` goes to both requests (client credentials has only the token request). A value that is none of these is left out.
fn custom_parameters(entry: &Entry) -> Result<Vec<CustomParameter>, AuthError> {
    let Some(written) = entry.entry.get(CUSTOM_REQUEST_PARAMETERS).and_then(Value::as_object) else {
        return Ok(Vec::new());
    };
    let mut parameters = Vec::new();
    for (name, value) in written {
        let key = format!("{CUSTOM_REQUEST_PARAMETERS}.{name}");
        let (value, to) = match value {
            Value::Object(restricted) => {
                let use_key = format!("{key}.{USE}");
                let to = match restricted.get(USE).and_then(Value::as_str).map(|u| entry.resolve(&use_key, u)) {
                    None => Use::Everywhere,
                    Some(u) if u.eq_ignore_ascii_case(USE_EVERYWHERE) => Use::Everywhere,
                    Some(u) if u.eq_ignore_ascii_case(USE_IN_AUTH_REQUEST) => Use::InAuthRequest,
                    Some(u) if u.eq_ignore_ascii_case(USE_IN_TOKEN_REQUEST) => Use::InTokenRequest,
                    Some(value) => {
                        let allowed =
                            format!("\"{USE_EVERYWHERE}\", \"{USE_IN_AUTH_REQUEST}\" or \"{USE_IN_TOKEN_REQUEST}\"");
                        return Err(entry.unsupported_value(&use_key, value, allowed));
                    }
                };
                (restricted.get(VALUE).unwrap_or(&Value::Null), to)
            }
            other => (other, Use::Everywhere),
        };
        let values: Vec<&Value> = match value {
            Value::Array(values) => values.iter().collect(),
            one => vec![one],
        };
        for value in values.into_iter().filter_map(Value::as_str) {
            let value = entry.resolve(&key, value);
            parameters.push(CustomParameter { name: name.clone(), value, to });
        }
    }
    Ok(parameters)
}

/// One Auth configuration, resolved and checked: everything acquisition needs. An
/// Acquired token is held for its [`Fingerprint`]: one obtained with values the
/// configuration in the file no longer resolves to is not used (ADR-0014).
#[derive(Clone, PartialEq, Eq)]
pub struct Configuration {
    pub key: ConfigurationKey,
    pub grant: Grant,
    /// The values of the environment's Secrets that went into the configuration's
    /// values, sorted: masked wherever its token request or the error of it is shown.
    pub secret_values: Vec<String>,
    /// Whether a send acquires a token when it has no valid one. `true`: the JetBrains default.
    pub acquire_automatically: bool,
    /// Whether `$auth.token` yields the ID token. `false`: the JetBrains default.
    pub use_id_token: bool,
    /// Keys of the entry that HttpDesk doesn't act on, in file order. They stay in the
    /// file; a request that uses the configuration is told.
    pub unsupported_keys: Vec<String>,
}

/// What decides which token a configuration gets, its `{{variables}}` resolved: the
/// grant with every value it is asked with (URLs, client ID and secret, how the client
/// credentials are sent, scope, PKCE, Custom Request Parameters; a Mock's tokens) and
/// whether `$auth.token` yields the ID token. Not its name or file (the
/// [`ConfigurationKey`] has those), nor `Acquire Automatically`, keys HttpDesk doesn't
/// act on or which values were Secrets: none of them changes the token. The Session
/// holds a token per fingerprint (ADR-0014), in memory only.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Fingerprint<'a> {
    grant: &'a Grant,
    use_id_token: bool,
}

impl Configuration {
    /// What decides which token it gets (see [`Fingerprint`]).
    pub fn fingerprint(&self) -> Fingerprint<'_> {
        Fingerprint { grant: &self.grant, use_id_token: self.use_id_token }
    }
}

/// How a configuration's token is obtained, with the resolved values that takes.
#[derive(Clone, PartialEq, Eq)]
pub enum Grant {
    /// The client credentials grant (RFC 6749 §4.4): the client's own ID and secret.
    ClientCredentials(TokenEndpoint),
    /// The authorization code grant (RFC 6749 §4.1): the user signs in (ADR-0013).
    AuthorizationCode(AuthorizationCode),
    /// `"Type": "Mock"`: no grant at all. The configuration's own `Token` and `ID
    /// Token` stand in for what an identity provider would give.
    Mock { token: String, id_token: Option<String> },
}

/// What the token request of either grant is made from: where the token is asked for,
/// which client asks and how it says so, and what else goes with the request.
#[derive(Clone, PartialEq, Eq)]
pub struct TokenEndpoint {
    /// Where the token is asked for (and, for authorization code, the code exchanged).
    pub token_url: String,
    pub client_id: String,
    /// `None`: none is written. For authorization code that is a public client, which
    /// authenticates with its ID alone (and PKCE); client credentials has none only
    /// when `credentials` leaves the client's ID and secret out.
    pub client_secret: Option<String>,
    /// Where a client with a secret puts its ID and secret in the token request. A
    /// public client's ID goes in the body whatever this says.
    pub credentials: Placement,
    pub scope: Option<String>,
    /// The `Custom Request Parameters`, in file order.
    pub parameters: Vec<CustomParameter>,
}

/// The resolved values of an authorization-code configuration.
#[derive(Clone, PartialEq, Eq)]
pub struct AuthorizationCode {
    /// Where the browser is sent for the user to sign in.
    pub auth_url: String,
    pub redirect: Redirect,
    /// `None`: PKCE is turned off (`"PKCE": false`).
    pub pkce: Option<Pkce>,
    /// Where the code the redirect brings is exchanged for the token, and by which client.
    pub token: TokenEndpoint,
}

/// Where a token request carries the client's ID and secret: `Client Credentials`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placement {
    /// An HTTP Basic `Authorization` header (RFC 6749 §2.3.1).
    Basic,
    /// The `client_id` and `client_secret` fields of the form body.
    InBody,
    /// Nowhere: the client is known to the identity provider some other way.
    None,
}

/// A `Redirect URL` HttpDesk can receive the redirect on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Redirect {
    /// As written: the `redirect_uri` the identity provider is given, which it
    /// compares with the registered one character by character.
    pub url: String,
    /// `localhost` or `127.0.0.1`.
    pub host: String,
    /// The port the listener binds. No other is tried.
    pub port: u16,
    /// The only path a callback is accepted on.
    pub path: String,
}

/// How a sign-in proves, at the token request, that it started the authorization
/// request (RFC 7636).
#[derive(Clone, PartialEq, Eq)]
pub struct Pkce {
    pub method: ChallengeMethod,
    /// The configuration's `Code Verifier`; `None`: one is generated for each sign-in.
    pub verifier: Option<String>,
}

/// How the code challenge is made from the code verifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChallengeMethod {
    /// The SHA-256 hash of the verifier: `S256` on the wire.
    S256,
    /// The verifier itself.
    Plain,
}

/// One of the `Custom Request Parameters`, with the requests it goes to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomParameter {
    pub name: String,
    pub value: String,
    pub to: Use,
}

/// Which requests to the identity provider a custom parameter goes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Use {
    Everywhere,
    /// The authorization request only: the URL the browser opens.
    InAuthRequest,
    /// The token request only.
    InTokenRequest,
}

impl Use {
    /// Whether a parameter with this `Use` goes in the authorization request.
    pub fn in_auth_request(self) -> bool {
        self != Use::InTokenRequest
    }

    /// Whether a parameter with this `Use` goes in the token request.
    pub fn in_token_request(self) -> bool {
        self != Use::InAuthRequest
    }
}

/// By hand, so a client secret is never printed.
impl std::fmt::Debug for Configuration {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Configuration").field("key", &self.key).finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_port_of_a_redirect_url_is_the_one_written_in_its_authority_and_nowhere_else() {
        // What the URL parser leaves out: the default port, when it is written.
        assert_eq!(written_port("http://localhost:80/callback"), Some(80));
        assert_eq!(written_port("http://127.0.0.1:80"), Some(80));
        assert_eq!(written_port("http://localhost:80?next=/"), Some(80));
        assert_eq!(written_port("http://localhost/callback?next=//localhost:80/"), None);
        assert_eq!(written_port("http://localhost/a//localhost:80"), None);
        assert_eq!(written_port("http://localhost#//localhost:80"), None);
        assert_eq!(written_port("http://localhost\\//localhost:80"), None);
        assert_eq!(written_port("http://localhost:/callback"), None);
        assert_eq!(written_port("http://localhost:99999/callback"), None);
        assert_eq!(written_port("localhost:80"), None);
    }

    /// Configuration `api`, of the authorization code grant, with `url` as its `Redirect URL`.
    fn with_redirect(url: &str) -> Result<Configuration, AuthError> {
        let auth = serde_json::json!({ "api": {
            "Type": "OAuth2",
            "Grant Type": "Authorization Code",
            "Auth URL": "https://id.example.com/authorize",
            "Token URL": "https://id.example.com/token",
            "Client ID": "desk",
            "Redirect URL": url,
        } });
        let configurations = AuthConfigurations { raw: auth.as_object().unwrap().clone(), ..Default::default() };
        configurations.resolve("api", &HashMap::new())
    }

    /// The same URLs as "agrees with the core about every Redirect URL" in
    /// `src/lib/authConfiguration.test.ts`: the form flags exactly what is refused here.
    #[test]
    fn a_redirect_url_is_one_httpdesk_can_listen_on_or_refused() {
        let listenable = [
            ("http://localhost:8765/callback", "localhost", 8765),
            ("http://127.0.0.1:12345", "127.0.0.1", 12345),
            ("http://localhost:80/", "localhost", 80),
            ("http://127.0.0.1:80", "127.0.0.1", 80),
            (" http://LOCALHOST:8765/a?b=c ", "localhost", 8765),
            ("http://localhost:65535", "localhost", 65535),
        ];
        for (url, host, port) in listenable {
            let Ok(Configuration { grant: Grant::AuthorizationCode(grant), .. }) = with_redirect(url) else {
                panic!("{url} was refused");
            };
            assert_eq!((grant.redirect.host.as_str(), grant.redirect.port), (host, port), "{url}");
            assert_eq!(grant.redirect.url, url.trim());
        }
        let refused = [
            "http://localhost/callback",
            "http://localhost:/callback",
            "http://localhost:0/callback",
            "http://localhost:65536/callback",
            "http://localhost/callback?next=//localhost:80/",
            "http://localhost/callback#//localhost:80",
            "http://localhost/a//localhost:80/b",
            "http://127.0.0.1?to=http://127.0.0.1:80",
            "http://localhost\\:80",
            "http://localhost\\//localhost:80",
            "http://user@localhost:80/callback",
            "http://user@localhost:8765/callback",
            "http://:pw@localhost:8765/callback",
            "http://@localhost:80/callback",
            "https://localhost:8765/callback",
            "http://app.example.com:8765/callback",
            "http://[::1]:8765/callback",
            "http://0.0.0.0:8765/callback",
            "localhost:8765",
        ];
        for url in refused {
            let expected = AuthProblem::RedirectNotLoopback { url: url.to_string() }.of("api");
            assert_eq!(with_redirect(url).err(), Some(expected), "{url}");
        }
        // No `Redirect URL` at all is a missing key, as the form's "is required".
        let missing = AuthProblem::MissingKey { key: REDIRECT_URL.to_string() }.of("api");
        assert_eq!(with_redirect("").err(), Some(missing));
    }
}
