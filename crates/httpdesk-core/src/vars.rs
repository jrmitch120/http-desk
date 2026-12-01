//! `{{variable}}` substitution, including the common dynamic variables of the
//! JetBrains HTTP Client (`$uuid`, `$timestamp`, `$random.integer()`, …) and
//! VS Code REST Client (`$guid`, `$randomInt`, `$datetime`, `$processEnv`, …).

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};

use chrono::{Duration, Local, Utc};

use crate::auth::AuthError;
use crate::exchange::{self, NamedExchanges, UnmatchedPath};
use crate::model::{Prompt, Variable};

/// Every dynamic variable the resolver knows, without the `$`; `env.` takes a
/// name after it. Anything else after `$` is an Undefined variable. Autocomplete's
/// list (`dynamic-variables.json`, with descriptions and argument hints) must name
/// exactly these, in this order: a test checks.
pub const DYNAMIC_VARIABLES: &[&str] = &[
    "uuid",
    "guid",
    "random.uuid",
    "timestamp",
    "isoTimestamp",
    "randomInt",
    "random.integer",
    "random.float",
    "random.alphabetic",
    "random.alphanumeric",
    "random.hexadecimal",
    "random.email",
    "datetime",
    "localDatetime",
    "processEnv",
    "dotenv",
    "env.",
    AUTH_TOKEN,
    AUTH_ID_TOKEN,
];

/// `$auth.token("name")`: the Acquired token of Auth configuration `name` (see
/// [`Resolver::with_auth_tokens`]).
const AUTH_TOKEN: &str = "auth.token";

/// `$auth.idToken("name")`: the ID token of Auth configuration `name`, read the same way.
const AUTH_ID_TOKEN: &str = "auth.idToken";

/// Which token `$name` reads, when it is one of the `$auth.` variables.
fn auth_member(name: &str) -> Option<AuthMember> {
    match name {
        AUTH_TOKEN => Some(AuthMember::Token),
        AUTH_ID_TOKEN => Some(AuthMember::IdToken),
        _ => None,
    }
}

fn is_dynamic(name: &str) -> bool {
    DYNAMIC_VARIABLES.iter().any(|d| {
        if d.ends_with('.') {
            name.len() > d.len() && name.starts_with(d)
        } else {
            name == *d
        }
    })
}

pub(crate) use httpdesk_text::vars::{segments, Segment};

/// The `{{…}}` references in `text`: the byte range of each, braces included,
/// with its trimmed name (as [`segments`] reads them).
pub(crate) fn references(text: &str) -> impl Iterator<Item = (std::ops::Range<usize>, &str)> {
    segments(text).into_iter().filter_map(move |s| match s {
        Segment::Reference { whole, name } => {
            let start = whole.as_ptr() as usize - text.as_ptr() as usize;
            Some((start..start + whole.len(), name))
        }
        Segment::Text(_) => None,
    })
}

/// Dynamic variables that read a value that's already there (`env.` takes a name).
/// Every other one generates a new value on every send.
const READING: &[&str] = &["processEnv", "dotenv", "env.", AUTH_TOKEN, AUTH_ID_TOKEN];

/// Whether dynamic variable `name` reads a value from outside the environment files:
/// the process's environment, a `.env` file or the Session's Acquired tokens.
fn reads(name: &str) -> bool {
    is_dynamic(name) && !generates(name)
}

/// Whether dynamic variable `name` generates a new value on every send.
fn generates(name: &str) -> bool {
    is_dynamic(name) && !READING.iter().any(|r| name == *r || (r.ends_with('.') && name.starts_with(r)))
}

/// Brackets the index of a placeholder (see [`Resolver::previewing`]). Private-use
/// characters, so they can't clash with real text and survive query encoding.
const PLACEHOLDER: (char, char) = ('\u{E000}', '\u{E001}');

/// How the resolved preview shows a masked prompted value.
pub const MASK: &str = "••••••••";

/// Bracket, in the resolved preview, each value a Secret went into (see
/// [`Resolver::with_secrets`]), so the UI can mask it until revealed. Private-use
/// characters, like [`PLACEHOLDER`]'s.
pub const SECRET_MARKS: (char, char) = ('\u{E002}', '\u{E003}');

/// `c` percent-encoded as UTF-8, as query encoding writes it.
fn percent_encoded(c: char) -> String {
    c.encode_utf8(&mut [0; 4]).bytes().map(|b| format!("%{b:02X}")).collect()
}

/// Which token of an Auth configuration a `{{$auth.…}}` reference reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AuthMember {
    /// `$auth.token("name")`.
    Token,
    /// `$auth.idToken("name")`.
    IdToken,
}

impl AuthMember {
    /// The reference as a request writes it between the braces, for configuration `name`.
    fn written(self, name: &str) -> String {
        let member = if self == AuthMember::Token { AUTH_TOKEN } else { AUTH_ID_TOKEN };
        format!("${member}(\"{name}\")")
    }

    /// The whole reference to this token of configuration `name`, braces included: what
    /// writes one into a request (the OpenAPI import) spells it here, as it is read.
    pub fn reference(self, name: &str) -> String {
        format!("{{{{{}}}}}", self.written(name))
    }
}

/// The characters an Auth configuration's name can't contain: with one of them
/// `{{$auth.token("name")}}` wouldn't read back as a reference to it ([`Resolver`]
/// takes the first argument and strips its quotes). `NOT_IN_A_CONFIGURATION_NAME` in
/// `src/lib/authReference.ts`, which a test there keeps equal to this.
pub const NOT_IN_A_CONFIGURATION_NAME: [char; 7] = ['"', '\'', ',', '(', ')', '{', '}'];

/// Whether `{{$auth.token("name")}}` reads back as a reference to `name`: the rule the
/// Environments modal applies to a configuration's name (`nameError` in
/// `src/lib/authConfiguration.ts`).
pub fn names_a_configuration(name: &str) -> bool {
    !name.is_empty() && name.trim() == name && !name.contains(NOT_IN_A_CONFIGURATION_NAME)
}

/// A `{{$auth.…("name")}}` reference a request makes: which Auth configuration, and
/// which of its tokens.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AuthReference {
    /// The Auth configuration's name, without its quotes.
    pub name: String,
    pub member: AuthMember,
}

/// What a `{{$auth.…}}` reference to one Auth configuration reads.
#[derive(Clone, PartialEq, Eq)]
pub enum AuthToken {
    /// Its Acquired token, as the Session holds it.
    Held(String),
    /// The configuration is fine and no valid token is held for it.
    NotHeld,
    /// The configuration can't be used, and why.
    Problem(AuthError),
}

/// By hand, so a token is never printed.
impl std::fmt::Debug for AuthToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AuthToken::Held(_) => f.write_str("Held"),
            AuthToken::NotHeld => f.write_str("NotHeld"),
            AuthToken::Problem(e) => f.debug_tuple("Problem").field(e).finish(),
        }
    }
}

/// What `{{$auth.token("name")}}` and `{{$auth.idToken("name")}}` read: for each Auth
/// configuration in scope for the request, its Acquired token or why there is none.
/// The Resolver only reads these; it never acquires (ADR-0014). The default is "no
/// environment selected", in which no reference can be satisfied.
#[derive(Debug, Clone, Default)]
pub struct AuthTokens {
    /// The selected environment, which the configurations belong to.
    environment: Option<String>,
    /// What a reference to each configuration in scope reads, by configuration name.
    configurations: HashMap<String, Readable>,
}

/// What references to one Auth configuration read.
#[derive(Debug, Clone)]
struct Readable {
    /// What `$auth.token` reads.
    token: AuthToken,
    /// What `$auth.idToken` reads, when the configuration has an ID token to read (or
    /// a reason of its own for having none).
    id_token: Option<AuthToken>,
    /// What a request that uses the configuration is told besides (keys HttpDesk
    /// doesn't act on): see [`Resolver::auth_notices`].
    notices: Vec<String>,
}

impl AuthTokens {
    /// The tokens of `environment`'s Auth configurations, by configuration name.
    pub fn in_environment(environment: &str, tokens: impl IntoIterator<Item = (String, AuthToken)>) -> Self {
        let mut all = AuthTokens { environment: Some(environment.to_string()), ..Default::default() };
        for (name, token) in tokens {
            all.set(&name, token);
        }
        all
    }

    /// Makes `token` what `$auth.token` reads for configuration `name`. What was said
    /// of its ID token, and what its requests are told, stands.
    pub fn set(&mut self, name: &str, token: AuthToken) {
        match self.configurations.get_mut(name) {
            Some(readable) => readable.token = token,
            None => {
                let readable = Readable { token, id_token: None, notices: Vec::new() };
                self.configurations.insert(name.to_string(), readable);
            }
        }
    }

    /// Makes `token` what `$auth.token` reads for configuration `name`, and `id_token`
    /// what `$auth.idToken` does: the two of one Acquired token.
    pub fn set_tokens(&mut self, name: &str, token: AuthToken, id_token: AuthToken) {
        self.set(name, token);
        if let Some(readable) = self.configurations.get_mut(name) {
            readable.id_token = Some(id_token);
        }
    }

    /// Has a request that uses configuration `name` (one given its tokens already)
    /// told `notice` as well, as a warning.
    pub fn notice(&mut self, name: &str, notice: String) {
        if let Some(readable) = self.configurations.get_mut(name) {
            readable.notices.push(notice);
        }
    }

    /// What a request that uses configuration `name` is told besides its tokens.
    fn notices(&self, name: &str) -> &[String] {
        self.configurations.get(name).map(|readable| readable.notices.as_slice()).unwrap_or_default()
    }

    /// What a reference to `member` of configuration `name` reads. A name the
    /// environment has no configuration for is a problem of its own, not an Undefined
    /// variable (GLOSSARY).
    fn get(&self, name: &str, member: AuthMember) -> AuthToken {
        let Some(readable) = self.configurations.get(name) else {
            return AuthToken::Problem(match &self.environment {
                Some(environment) => {
                    AuthError::NoConfiguration { name: name.to_string(), environment: environment.clone() }
                }
                None => AuthError::NoEnvironment { name: name.to_string() },
            });
        };
        match (member, &readable.token, &readable.id_token) {
            (AuthMember::Token, token, _) => token.clone(),
            (AuthMember::IdToken, _, Some(id_token)) => id_token.clone(),
            // The configuration's own problem is its ID token's too.
            (AuthMember::IdToken, AuthToken::Problem(e), None) => AuthToken::Problem(e.clone()),
            (AuthMember::IdToken, _, None) => AuthToken::Problem(AuthError::NoIdToken { name: name.to_string() }),
        }
    }
}

/// What a Resolver reads `{{$auth.…}}` references from, and what reading them found.
#[derive(Debug, Clone, Default)]
struct AuthReads {
    /// What the references read (see [`Resolver::with_auth_tokens`]).
    tokens: AuthTokens,
    /// The references met, each once, in the order found.
    references: std::cell::RefCell<Vec<AuthReference>>,
    /// Why references met can't be satisfied, each once, in the order found.
    problems: std::cell::RefCell<Vec<AuthError>>,
    /// What the request is told about the configurations its references met.
    notices: std::cell::RefCell<Vec<String>>,
}

/// Adds `item` to `list` unless it is there already: what a Resolver reports, it
/// reports once, however often the text repeats it.
fn note_once<T: PartialEq>(list: &std::cell::RefCell<Vec<T>>, item: T) {
    let mut list = list.borrow_mut();
    if !list.contains(&item) {
        list.push(item);
    }
}

/// Where a `{{name}}` can be defined, apart from Prompt variables (which override
/// all of these) and Request variables (whose names can't clash with them).
#[derive(Debug, Clone, Default)]
struct Scopes {
    /// What the request's pre-request script set with `request.variables.set`.
    pre_request: HashMap<String, String>,
    /// File variables (`@name = value`), the request's own declaration winning.
    file_variables: HashMap<String, String>,
    /// Global variables (`client.global.set`), from the Session.
    globals: HashMap<String, String>,
    /// The selected environment: private over public, over the shared variables.
    environment: HashMap<String, String>,
}

impl Scopes {
    /// The value of `name`, and whether it's the environment's.
    ///
    /// The precedence of every variable, highest first. This is the one place it's decided:
    /// 1. an answered Prompt variable (checked before this, in [`Resolver::resolve`]);
    /// 2. `request.variables.set` in the request's pre-request script;
    /// 3. a File variable (the request's own `@name` over the rest of the file's);
    /// 4. a Global variable;
    /// 5. the environment (private over public, see [`crate::env::variables`]).
    ///
    /// 2 to 5 are the order `ijhttp` was measured to follow (`docs/research/http-comment-compat.md`,
    /// Q6), which is Rider's, not the order the JetBrains docs give. 1 and the request's own
    /// `@name` winning are HttpDesk's (GLOSSARY: Prompt variable, File variable).
    fn lookup(&self, name: &str) -> Option<(&String, bool)> {
        let defined =
            [&self.pre_request, &self.file_variables, &self.globals].into_iter().find_map(|scope| scope.get(name));
        match defined {
            Some(value) => Some((value, false)),
            None => self.environment.get(name).map(|value| (value, true)),
        }
    }
}

/// Resolves `{{name}}` references against the variables in scope (see `Scopes::lookup`).
#[derive(Debug, Clone, Default)]
pub struct Resolver {
    scopes: Scopes,
    base_dir: Option<PathBuf>,
    undefined: std::cell::RefCell<BTreeSet<String>>,
    circular: std::cell::RefCell<Vec<Vec<String>>>,
    errors: std::cell::RefCell<Vec<String>>,
    /// Set by [`Resolver::previewing`]: generated dynamic variables, as written.
    placeholders: Option<std::cell::RefCell<Vec<String>>>,
    /// Prompt variables (see [`Resolver::with_prompts`]): answered ones with their
    /// value and whether it's masked, unanswered ones with `None`.
    prompts: HashMap<String, Option<(String, bool)>>,
    unanswered: std::cell::RefCell<BTreeSet<String>>,
    /// Names whose value is a Secret (see [`Resolver::with_secrets`]).
    secrets: HashSet<String>,
    /// Whether a Secret went into the reference being resolved.
    secret_seen: std::cell::Cell<bool>,
    /// The file's named requests and their latest exchanges (see [`Resolver::with_request_variables`]).
    exchanges: NamedExchanges,
    unsent: std::cell::RefCell<BTreeSet<String>>,
    unmatched: std::cell::RefCell<Vec<UnmatchedPath>>,
    /// What `{{$auth.…}}` references read, and what reading them found.
    auth: AuthReads,
    /// Set by [`Resolver::without_reading`]: the reading dynamic variables met, as written.
    refused: Option<std::cell::RefCell<Vec<String>>>,
}

impl Resolver {
    /// Resolves against `vars` alone, as the environment.
    pub fn new(vars: HashMap<String, String>) -> Self {
        Resolver { scopes: Scopes { environment: vars, ..Default::default() }, ..Default::default() }
    }

    /// Resolves against the environment `env`, the file's variables `file_vars` (in file
    /// order) and the request's own `request_vars`, which win over the rest of the file's.
    /// Precedence is `Scopes::lookup`'s.
    pub fn for_request(
        env: &HashMap<String, String>,
        file_vars: &[Variable],
        request_vars: &[Variable],
        base_dir: Option<&Path>,
    ) -> Self {
        let file_variables = file_vars.iter().chain(request_vars).map(|v| (v.name.clone(), v.value.clone())).collect();
        let scopes = Scopes { file_variables, environment: env.clone(), ..Default::default() };
        Resolver { scopes, base_dir: base_dir.map(Path::to_path_buf), ..Default::default() }
    }

    /// Adds the values the request's pre-request script set with
    /// `request.variables.set`, for this request only. They win over every other
    /// variable but an answered Prompt variable (see `Scopes::lookup`).
    pub fn with_pre_request_variables(mut self, variables: &HashMap<String, String>) -> Self {
        self.scopes.pre_request = variables.clone();
        self
    }

    /// Adds the Session's Global variables (replacing any added before). They win over
    /// the environment and lose to File variables (see `Scopes::lookup`).
    pub fn with_globals(mut self, globals: impl IntoIterator<Item = (String, String)>) -> Self {
        self.scopes.globals = globals.into_iter().collect();
        self
    }

    /// Adds the request's Prompt variables. An answered one (its value in `answers`)
    /// overrides every other variable of the same name, also inside other variables'
    /// values, and is used as typed. An unanswered one is left as written and
    /// reported by [`Self::unanswered`], not as undefined.
    pub fn with_prompts(mut self, prompts: &[Prompt], answers: &HashMap<String, String>) -> Self {
        for p in prompts {
            let answer = answers.get(&p.name).map(|v| (v.clone(), p.masked()));
            self.prompts.insert(p.name.clone(), answer);
        }
        self
    }

    /// The names whose value is a Secret: the environment's. One counts only where the
    /// environment's value is the one used, not where another variable of the same
    /// name replaces it. In the preview ([`Self::previewing`])
    /// each reference whose value a Secret went into (directly or through other
    /// variables) resolves to its value between [`SECRET_MARKS`].
    pub fn with_secrets(mut self, names: impl IntoIterator<Item = String>) -> Self {
        self.secrets = names.into_iter().collect();
        self
    }

    /// Adds Request variables: `{{x.response…}}` and `{{x.request…}}` read the latest
    /// exchange of the request named `x` (`# @name x`) in `exchanges`, the file's named
    /// requests. A name the file has no `# @name` for is an Undefined variable, and a
    /// dotted reference never falls back to a variable called `x`. One whose request
    /// hasn't been sent is reported by [`Self::unsent`], and one whose path reads
    /// nothing by [`Self::unmatched`]; both are left as written.
    pub fn with_request_variables(mut self, exchanges: NamedExchanges) -> Self {
        self.exchanges = exchanges;
        self
    }

    /// Gives `{{$auth.token("name")}}` what it reads (replacing any given before): the
    /// Acquired token of each Auth configuration in scope, or why there is none. The
    /// Resolver never acquires one. A reference with no token to read is left as written
    /// and reported by [`Self::auth_problems`], never as undefined. In the preview
    /// ([`Self::previewing`]) a token is between [`SECRET_MARKS`] like a Secret, and a
    /// configuration that merely holds none yet is shown as written and is no problem:
    /// the send acquires it.
    pub fn with_auth_tokens(mut self, tokens: AuthTokens) -> Self {
        self.auth.tokens = tokens;
        self
    }

    /// For the values of an Auth configuration: dynamic variables that read a value from
    /// outside the environment files (`$processEnv`, `$env.`, `$dotenv`, `$auth.…`) are
    /// not read. Each is left as written and listed by [`Self::refused`]. An environment
    /// file from someone else's repository could otherwise have HttpDesk send such a
    /// value to a `Token URL` of its choosing (#266, user story 40).
    pub fn without_reading(mut self) -> Self {
        self.refused = Some(Default::default());
        self
    }

    /// The reading dynamic variables met and not read (see [`Self::without_reading`]),
    /// as written between the braces, in the order found.
    pub fn refused(&self) -> Vec<String> {
        self.refused.as_ref().map(|refused| refused.borrow().clone()).unwrap_or_default()
    }

    /// A throwaway copy of this Resolver for finding the `{{$auth.…}}` references a
    /// request makes ([`Self::auth_references`]), through other variables' values too,
    /// without generating a dynamic variable or reporting anything on this one.
    pub(crate) fn auth_probe(&self) -> Resolver {
        let mut probe = self.clone().previewing();
        probe.auth.references = Default::default();
        probe
    }

    /// A Resolver with only this one's Request variables: every other reference is
    /// left as written, and dynamic variables aren't generated. What reading the
    /// Request variables a request writes, and nothing else, takes.
    pub(crate) fn request_variables_only(&self) -> Resolver {
        Resolver { exchanges: self.exchanges.clone(), ..Default::default() }.previewing()
    }

    /// For the resolved preview: dynamic variables that would generate a new value
    /// on every send (`$uuid`, `$timestamp`, `$random…`) are not generated. They
    /// resolve to placeholders that [`Resolver::replace_placeholders`] turns back
    /// into the reference as written, wherever they end up (even percent-encoded).
    /// Values Secrets went into are marked (see [`Self::with_secrets`]).
    pub fn previewing(mut self) -> Self {
        self.placeholders = Some(Default::default());
        self
    }

    /// `text` with each placeholder replaced by `with(reference as written)`.
    pub fn replace_placeholders(&self, text: &str, with: impl Fn(&str) -> String) -> String {
        let Some(placeholders) = &self.placeholders else { return text.to_string() };
        let (open, close) = PLACEHOLDER;
        let mut out = text.to_string();
        for (i, whole) in placeholders.borrow().iter().enumerate() {
            let value = with(whole);
            out = out.replace(&format!("{open}{i}{close}"), &value);
            out = out.replace(&format!("{}{i}{}", percent_encoded(open), percent_encoded(close)), &value);
        }
        out
    }

    /// `text` as the preview shows it: placeholders back to the references as written,
    /// and Secret marks as characters again where query encoding encoded them.
    pub fn shown(&self, text: &str) -> String {
        let (open, close) = SECRET_MARKS;
        self.replace_placeholders(text, str::to_string)
            .replace(&percent_encoded(open), &open.to_string())
            .replace(&percent_encoded(close), &close.to_string())
    }

    /// `text` without Secret marks (encoded or not), as it would be sent.
    pub fn unmarked(&self, text: &str) -> String {
        self.shown_marks(text, |value| value.to_string())
    }

    /// `text` with each marked Secret value replaced by [`MASK`]: for messages, which can't reveal.
    pub fn masked(&self, text: &str) -> String {
        self.shown_marks(text, |_| MASK.to_string())
    }

    fn shown_marks(&self, text: &str, value: impl Fn(&str) -> String) -> String {
        let (open, close) = SECRET_MARKS;
        let text = text
            .replace(&percent_encoded(open), &open.to_string())
            .replace(&percent_encoded(close), &close.to_string());
        let mut out = String::with_capacity(text.len());
        let mut rest = text.as_str();
        while let Some(start) = rest.find(open) {
            let Some(len) = rest[start + open.len_utf8()..].find(close) else { break };
            out.push_str(&rest[..start]);
            let inner = start + open.len_utf8();
            out.push_str(&value(&rest[inner..inner + len]));
            rest = &rest[inner + len + close.len_utf8()..];
        }
        out.push_str(rest);
        out
    }

    /// Whether `text` holds a placeholder or a marked Secret value.
    pub fn has_placeholders(&self, text: &str) -> bool {
        self.placeholders.is_some() && (text.contains(PLACEHOLDER.0) || text.contains(SECRET_MARKS.0))
    }

    fn placeholder(&self, whole: &str) -> Option<String> {
        let mut placeholders = self.placeholders.as_ref()?.borrow_mut();
        let i = placeholders.iter().position(|p| p == whole).unwrap_or_else(|| {
            placeholders.push(whole.to_string());
            placeholders.len() - 1
        });
        let (open, close) = PLACEHOLDER;
        Some(format!("{open}{i}{close}"))
    }

    pub fn resolve(&self, text: &str) -> String {
        self.resolve_chain(text, &mut Vec::new())
    }

    /// Undefined variables met so far: names with no definition in scope. Circular
    /// references are reported by [`Self::circular`] instead.
    pub fn undefined(&self) -> Vec<String> {
        self.undefined.borrow().iter().cloned().collect()
    }

    /// Unanswered Prompt variables met so far: asked when the request is sent.
    pub fn unanswered(&self) -> Vec<String> {
        self.unanswered.borrow().iter().cloned().collect()
    }

    /// Circular references met so far, each as the chain of names followed from the
    /// reference as written to the name that repeats (`["a", "b", "a"]`), in the order found.
    pub fn circular(&self) -> Vec<Vec<String>> {
        self.circular.borrow().clone()
    }

    /// Named requests that Request variables met so far read, but that haven't been
    /// sent in this Session (sorted).
    pub fn unsent(&self) -> Vec<String> {
        self.unsent.borrow().iter().cloned().collect()
    }

    /// Request variables met so far whose path reads nothing from their request's
    /// latest exchange, in the order found.
    pub fn unmatched(&self) -> Vec<UnmatchedPath> {
        self.unmatched.borrow().clone()
    }

    /// The `{{$auth.…}}` references met so far, in the order found: the Auth
    /// configurations a send has to hold a token for.
    pub fn auth_references(&self) -> Vec<AuthReference> {
        self.auth.references.borrow().clone()
    }

    /// Why `{{$auth.…}}` references met so far can't be satisfied (no such Auth
    /// configuration, no environment, no Acquired token), in the order found.
    pub fn auth_problems(&self) -> Vec<AuthError> {
        self.auth.problems.borrow().clone()
    }

    /// What the request is told about the Auth configurations its references met so
    /// far, besides their tokens (see [`AuthTokens::notice`]), in the order found.
    pub fn auth_notices(&self) -> Vec<String> {
        self.auth.notices.borrow().clone()
    }

    /// Dynamic variables that failed (bad or out-of-range arguments), as messages.
    pub fn errors(&self) -> Vec<String> {
        self.errors.borrow().clone()
    }

    /// Resolves `text`, where `chain` is the names being resolved around it. A name
    /// already on the chain is a circular reference: it's recorded and left as written.
    fn resolve_chain(&self, text: &str, chain: &mut Vec<String>) -> String {
        let mut out = String::with_capacity(text.len());
        for segment in segments(text) {
            let (whole, inner) = match segment {
                Segment::Text(s) => {
                    out.push_str(s);
                    continue;
                }
                Segment::Reference { whole, name } => (whole, name),
            };
            let value = if let Some(dynamic) = inner.strip_prefix('$') {
                if let Some(refused) = self.refused.as_ref().filter(|_| reads(split_call(dynamic).0)) {
                    let mut refused = refused.borrow_mut();
                    if !refused.iter().any(|r| r == inner) {
                        refused.push(inner.to_string());
                    }
                    out.push_str(whole);
                    continue;
                }
                if let Some(member) = auth_member(split_call(dynamic).0) {
                    match self.auth_token(whole, dynamic, member, chain.is_empty()) {
                        Ok(value) => out.push_str(&value),
                        Err(e) => self.dynamic_error(dynamic, &e, whole, &mut out),
                    }
                    continue;
                }
                if generates(split_call(dynamic).0) {
                    if let Some(placeholder) = self.placeholder(whole) {
                        out.push_str(&placeholder);
                        continue;
                    }
                }
                match self.dynamic(dynamic) {
                    Ok(v) => v,
                    Err(e) => {
                        self.dynamic_error(dynamic, &e, whole, &mut out);
                        continue;
                    }
                }
            } else if let Some((name, path)) = exchange::split_reference(inner) {
                // Inserted as read, never resolved further.
                out.push_str(&self.request_variable(inner, name, path).unwrap_or_else(|| whole.to_string()));
                continue;
            } else if let Some(prompt) = self.prompts.get(inner) {
                // In the preview a masked value is shown masked, and an unanswered
                // prompt as written (a placeholder, so it passes the URL check).
                let shown = match prompt {
                    Some((value, masked)) => {
                        (*masked).then(|| self.placeholder(MASK)).flatten().unwrap_or(value.clone())
                    }
                    None => {
                        self.unanswered.borrow_mut().insert(inner.to_string());
                        self.placeholder(whole).unwrap_or_else(|| whole.to_string())
                    }
                };
                out.push_str(&shown);
                continue;
            } else if chain.iter().any(|n| n == inner) {
                let mut cycle = chain.clone();
                cycle.push(inner.to_string());
                let mut circular = self.circular.borrow_mut();
                if !circular.contains(&cycle) {
                    circular.push(cycle);
                }
                out.push_str(whole);
                continue;
            } else {
                // Whether a Secret goes into this reference's value, kept apart from the text around it.
                let found = self.scopes.lookup(inner);
                let from_secret = matches!(found, Some((_, true))) && self.secrets.contains(inner);
                let outer = self.secret_seen.replace(from_secret);
                let value = found.map(|(v, _)| {
                    chain.push(inner.to_string());
                    let resolved = self.resolve_chain(v, chain);
                    chain.pop();
                    resolved
                });
                let secret = self.secret_seen.get();
                self.secret_seen.set(outer || secret);
                let (open, close) = SECRET_MARKS;
                let marked = secret && chain.is_empty() && self.placeholders.is_some();
                value.map(|v| if marked { format!("{open}{v}{close}") } else { v })
            };
            match value {
                Some(v) => out.push_str(&v),
                None => {
                    self.undefined.borrow_mut().insert(inner.to_string());
                    out.push_str(whole);
                }
            }
        }
        out
    }

    /// Records that dynamic variable `dynamic` (the reference `whole`) failed with `e`,
    /// and leaves it as written in `out`.
    fn dynamic_error(&self, dynamic: &str, e: &str, whole: &str, out: &mut String) {
        let (name, _) = split_call(dynamic);
        let e = format!("{{{{${dynamic}}}}}: ${name} {e}");
        note_once(&self.errors, e);
        out.push_str(whole);
    }

    /// What `$auth.token("name")` or `$auth.idToken("name")` (the reference `whole`,
    /// written as `dynamic`, reading `member`) resolves to; `Err` when it names no
    /// configuration. `top` is whether the request wrote it itself, as opposed to a
    /// variable's value holding it.
    fn auth_token(&self, whole: &str, dynamic: &str, member: AuthMember, top: bool) -> Result<String, String> {
        let (_, args) = split_call(dynamic);
        let name = args.first().map(|a| a.trim_matches(['"', '\''])).filter(|n| !n.is_empty());
        let Some(name) = name else {
            return Err(format!("needs the name of an Auth configuration, as in {}", member.written("name")));
        };
        note_once(&self.auth.references, AuthReference { name: name.to_string(), member });
        let previewing = self.placeholders.is_some();
        // Shown as written in the preview; in a send it is left so and blocks it.
        let as_written = || self.placeholder(whole).unwrap_or_else(|| whole.to_string());
        let problem = |e: AuthError| note_once(&self.auth.problems, e);
        for notice in self.auth.tokens.notices(name) {
            note_once(&self.auth.notices, notice.clone());
        }
        Ok(match self.auth.tokens.get(name, member) {
            // Masked wherever a Secret is: marked here, or with the variable whose value holds it.
            AuthToken::Held(token) if previewing && top => {
                let (open, close) = SECRET_MARKS;
                format!("{open}{token}{close}")
            }
            AuthToken::Held(token) => {
                self.secret_seen.set(true);
                token
            }
            AuthToken::NotHeld => {
                if !previewing {
                    problem(AuthError::NotAcquired { name: name.to_string() });
                }
                as_written()
            }
            AuthToken::Problem(e) => {
                problem(e);
                as_written()
            }
        })
    }

    /// The value of Request variable `reference` (`name.path`), or `None` when it has
    /// none, recorded as undefined, unsent or unmatched.
    fn request_variable(&self, reference: &str, name: &str, path: &str) -> Option<String> {
        let Some(latest) = self.exchanges.get(name) else {
            self.undefined.borrow_mut().insert(reference.to_string());
            return None;
        };
        let Some(exchange) = latest else {
            self.unsent.borrow_mut().insert(name.to_string());
            return None;
        };
        exchange
            .value(path)
            .map_err(|reason| {
                let miss = UnmatchedPath {
                    reference: reference.to_string(),
                    request: name.to_string(),
                    received: exchange.received,
                    reason,
                };
                let mut unmatched = self.unmatched.borrow_mut();
                if !unmatched.contains(&miss) {
                    unmatched.push(miss);
                }
            })
            .ok()
    }

    /// `Ok(None)` when the variable is unknown or unset; `Err` when its arguments are bad.
    fn dynamic(&self, expr: &str) -> Result<Option<String>, String> {
        let (name, args) = split_call(expr);
        if !is_dynamic(name) {
            return Ok(None);
        }
        let arg = |i: usize| args.get(i).map(String::as_str);
        let int = |i: usize, default: i64| arg(i).map_or(Ok(default), parse_int);
        Ok(Some(match name {
            "uuid" | "guid" | "random.uuid" => uuid::Uuid::new_v4().to_string(),
            "timestamp" => shift(Utc::now(), offset(&args)?)?.timestamp().to_string(),
            "isoTimestamp" => Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            "randomInt" | "random.integer" => {
                let (lo, hi) = (int(0, 0)?, int(1, 1000)?);
                if lo >= hi {
                    return Err(format!("needs min < max (max is exclusive), got {lo} and {hi}"));
                }
                rand::random_range(lo..hi).to_string()
            }
            "random.float" => {
                let float = |i: usize, default: f64| {
                    arg(i).map_or(Ok(default), |a| {
                        a.parse::<f64>()
                            .ok()
                            .filter(|f| f.is_finite())
                            .ok_or_else(|| format!("\"{a}\" is not a number"))
                    })
                };
                let (lo, hi) = (float(0, 0.0)?, float(1, 1000.0)?);
                if lo > hi {
                    return Err(format!("needs min <= max, got {lo} and {hi}"));
                }
                format!("{:.4}", lo + rand::random::<f64>() * (hi - lo))
            }
            "random.alphabetic" | "random.alphanumeric" | "random.hexadecimal" => {
                let chars: &[u8] = match name {
                    "random.alphabetic" => b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
                    "random.hexadecimal" => b"0123456789abcdef",
                    _ => b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
                };
                (0..int(0, 10)?.clamp(0, 4096)).map(|_| chars[rand::random_range(0..chars.len())] as char).collect()
            }
            "random.email" => format!("user{}@example.com", rand::random_range(1000..99999)),
            "datetime" | "localDatetime" => {
                let fmt = arg(0).unwrap_or("iso8601").trim_matches(['"', '\'']);
                let off = offset(&args[args.len().min(1)..])?;
                if name == "localDatetime" {
                    format_datetime(shift(Local::now(), off)?, fmt)
                } else {
                    format_datetime(shift(Utc::now(), off)?, fmt)
                }
            }
            "processEnv" => {
                let Some(key) = arg(0) else { return Ok(None) };
                return Ok(std::env::var(key.trim_start_matches('%')).ok());
            }
            "dotenv" => return Ok(arg(0).and_then(|k| self.dotenv(k))),
            _ => return Ok(name.strip_prefix("env.").and_then(|k| std::env::var(k).ok())),
        }))
    }

    fn dotenv(&self, key: &str) -> Option<String> {
        let dir = self.base_dir.as_ref()?;
        let text = std::fs::read_to_string(dir.join(".env")).ok()?;
        text.lines().find_map(|l| {
            let (k, v) = l.split_once('=')?;
            (k.trim() == key).then(|| v.trim().trim_matches('"').to_string())
        })
    }
}

/// Splits `name arg1 arg2` (VS Code) or `name(arg1, arg2)` (JetBrains).
fn split_call(expr: &str) -> (&str, Vec<String>) {
    if let Some(open) = expr.find('(') {
        let name = &expr[..open];
        let inner = expr[open + 1..].trim_end().trim_end_matches(')');
        let args = inner.split(',').map(|a| a.trim().to_string()).filter(|a| !a.is_empty()).collect();
        return (name, args);
    }
    let expr = expr.trim();
    let (name, rest) = expr.split_once(char::is_whitespace).unwrap_or((expr, ""));
    (name, split_args(rest))
}

/// Whitespace-separated arguments; `"…"` and `'…'` group words and lose their quotes.
fn split_args(text: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut chars = text.trim().chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
            continue;
        }
        let mut arg = String::new();
        if c == '"' || c == '\'' {
            chars.next();
            arg.extend(chars.by_ref().take_while(|&ch| ch != c));
        } else {
            while let Some(ch) = chars.next_if(|ch| !ch.is_whitespace()) {
                arg.push(ch);
            }
        }
        args.push(arg);
    }
    args
}

fn parse_int(a: &str) -> Result<i64, String> {
    a.parse::<i64>().map_err(|_| format!("\"{a}\" is not a whole number between {} and {}", i64::MIN, i64::MAX))
}

/// VS Code offset arguments: `-1 d`, `2 h`, … (none means no offset).
fn offset(args: &[String]) -> Result<Duration, String> {
    let (n, unit) = match args {
        [] => return Ok(Duration::zero()),
        [n, unit] => (parse_int(n)?, unit.as_str()),
        _ => return Err(format!("expects an offset like `-1 d`, got `{}`", args.join(" "))),
    };
    let scaled = |factor: i64, f: fn(i64) -> Option<Duration>| n.checked_mul(factor).and_then(f);
    let d = match unit {
        "y" => scaled(365, Duration::try_days),
        "M" => scaled(30, Duration::try_days),
        "w" => Duration::try_weeks(n),
        "d" => Duration::try_days(n),
        "h" => Duration::try_hours(n),
        "m" => Duration::try_minutes(n),
        "s" => Duration::try_seconds(n),
        "ms" => Duration::try_milliseconds(n),
        _ => return Err(format!("has an unknown offset unit \"{unit}\" (use y, M, w, d, h, m, s or ms)")),
    };
    d.ok_or_else(|| format!("offset {n} {unit} is out of range"))
}

fn shift<Tz: chrono::TimeZone>(dt: chrono::DateTime<Tz>, by: Duration) -> Result<chrono::DateTime<Tz>, String> {
    dt.checked_add_signed(by).ok_or_else(|| "offset moves the date out of range".to_string())
}

fn format_datetime<Tz: chrono::TimeZone>(dt: chrono::DateTime<Tz>, fmt: &str) -> String
where
    Tz::Offset: std::fmt::Display,
{
    match fmt {
        "rfc1123" => dt.with_timezone(&Utc).format("%a, %d %b %Y %H:%M:%S GMT").to_string(),
        "iso8601" => dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        custom => dt.format(&convert_format(custom)).to_string(),
    }
}

/// Day.js tokens and their strftime equivalents, longest first so `MMMM` wins over `MM`.
const DAYJS_TOKENS: &[(&str, &str)] = &[
    ("YYYY", "%Y"),
    ("MMMM", "%B"),
    ("dddd", "%A"),
    ("MMM", "%b"),
    ("ddd", "%a"),
    ("SSS", "%3f"),
    ("YY", "%y"),
    ("MM", "%m"),
    ("DD", "%d"),
    ("HH", "%H"),
    ("hh", "%I"),
    ("mm", "%M"),
    ("ss", "%S"),
    ("ZZ", "%z"),
    ("M", "%-m"),
    ("D", "%-d"),
    ("H", "%-H"),
    ("h", "%-I"),
    ("m", "%-M"),
    ("s", "%-S"),
    ("A", "%p"),
    ("a", "%P"),
    ("Z", "%:z"),
];

/// Converts a Day.js pattern (`YYYY-MM-DD hh:mm A`) to strftime. Everything that
/// isn't a token, and anything in `[brackets]`, is literal, so the result is
/// always a valid strftime pattern.
fn convert_format(f: &str) -> String {
    let mut out = String::with_capacity(f.len() * 2);
    let literal = |out: &mut String, text: &str| out.push_str(&text.replace('%', "%%"));
    let mut rest = f;
    while let Some(c) = rest.chars().next() {
        if c == '[' {
            if let Some(end) = rest.find(']') {
                literal(&mut out, &rest[1..end]);
                rest = &rest[end + 1..];
                continue;
            }
        }
        if let Some((token, strftime)) = DAYJS_TOKENS.iter().find(|(t, _)| rest.starts_with(t)) {
            out.push_str(strftime);
            rest = &rest[token.len()..];
        } else {
            literal(&mut out, &rest[..c.len_utf8()]);
            rest = &rest[c.len_utf8()..];
        }
    }
    out
}

/// Values a request was sent with that must never show, to mask wherever they
/// would: its Secrets' values and the Session's Acquired tokens (a Run's export), and
/// in History its prompt answers too. Not every masked value is a Secret.
#[derive(Debug, Default, Clone)]
pub struct MaskedValues(Vec<String>);

impl MaskedValues {
    pub fn new(mut values: Vec<String>) -> Self {
        values.retain(|v| !v.is_empty());
        // A longer value first, so one containing another is masked whole.
        values.sort_by_key(|v| std::cmp::Reverse(v.len()));
        MaskedValues(values)
    }

    /// These and `more`.
    pub fn with(self, more: impl IntoIterator<Item = String>) -> Self {
        MaskedValues::new(self.0.into_iter().chain(more).collect())
    }

    /// `text` with each of the values in it replaced by [`MASK`], also where it's
    /// percent-encoded, wholly or in part, as in a URL (`+` for a space, too).
    pub fn mask(&self, text: &str) -> String {
        let mut out = text.to_string();
        for value in &self.0 {
            out = mask_value(&out, value, false);
            if value.contains(' ') {
                out = mask_value(&out, value, true);
            }
        }
        out
    }
}

/// `text` with each occurrence of `value` replaced by [`MASK`], matching `text` with
/// its `%XX` escapes decoded (and `+` as a space when `plus_is_space`).
fn mask_value(text: &str, value: &str, plus_is_space: bool) -> String {
    let bytes = text.as_bytes();
    // Each decoded byte, with the span of `text` it came from.
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut spans = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: Option<&u8>| b.and_then(|b| (*b as char).to_digit(16));
        match (bytes[i], hex(bytes.get(i + 1)), hex(bytes.get(i + 2))) {
            (b'%', Some(hi), Some(lo)) => {
                decoded.push((hi * 16 + lo) as u8);
                spans.push((i, i + 3));
                i += 3;
            }
            (b'+', ..) if plus_is_space => {
                decoded.push(b' ');
                spans.push((i, i + 1));
                i += 1;
            }
            (b, ..) => {
                decoded.push(b);
                spans.push((i, i + 1));
                i += 1;
            }
        }
    }
    let needle = value.as_bytes();
    let mut out = String::with_capacity(text.len());
    let (mut copied, mut at) = (0, 0);
    while at + needle.len() <= decoded.len() {
        if decoded[at..at + needle.len()] == *needle {
            let (start, end) = (spans[at].0, spans[at + needle.len() - 1].1);
            if text.is_char_boundary(start) && text.is_char_boundary(end) {
                out.push_str(&text[copied..start]);
                out.push_str(MASK);
                copied = end;
                at += needle.len();
                continue;
            }
        }
        at += 1;
    }
    out.push_str(&text[copied..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn resolver(pairs: &[(&str, &str)]) -> Resolver {
        Resolver::new(pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
    }

    #[test]
    fn resolves_nested_and_reports_undefined() {
        let r = resolver(&[("host", "example.com"), ("base", "https://{{host}}/api")]);
        assert_eq!(r.resolve("{{base}}/users/{{ id }}"), "https://example.com/api/users/{{ id }}");
        assert_eq!(r.undefined(), vec!["id"]);
    }

    #[test]
    fn a_cycle_is_reported_as_circular_with_its_chain_not_as_undefined() {
        let r = resolver(&[("a", "{{b}}"), ("b", "{{a}}")]);
        assert_eq!(r.resolve("{{a}}"), "{{a}}");
        assert_eq!(r.circular(), vec![vec!["a", "b", "a"]]);
        assert!(r.undefined().is_empty(), "{:?}", r.undefined());
    }

    #[test]
    fn the_chain_starts_at_the_reference_and_a_self_reference_is_circular() {
        let r = resolver(&[("url", "https://{{a}}/x"), ("a", "{{b}}"), ("b", "{{a}}"), ("me", "{{me}}")]);
        assert_eq!(r.resolve("{{url}} {{me}}"), "https://{{a}}/x {{me}}");
        assert_eq!(r.circular(), vec![vec!["url", "a", "b", "a"], vec!["me", "me"]]);
        assert!(r.undefined().is_empty(), "{:?}", r.undefined());
    }

    #[test]
    fn a_long_chain_without_a_cycle_resolves() {
        let pairs: Vec<(String, String)> = (0..15).map(|i| (format!("v{i}"), format!("{{{{v{}}}}}", i + 1))).collect();
        let mut map: HashMap<String, String> = pairs.into_iter().collect();
        map.insert("v15".into(), "end".into());
        let r = Resolver::new(map);
        assert_eq!(r.resolve("{{v0}}"), "end");
        assert!(r.circular().is_empty() && r.undefined().is_empty());
    }

    #[test]
    fn a_name_used_twice_side_by_side_is_not_circular() {
        let r = resolver(&[("host", "h"), ("both", "{{host}}{{host}}")]);
        assert_eq!(r.resolve("{{both}}"), "hh");
        assert!(r.circular().is_empty());
    }

    #[test]
    fn the_preview_marks_each_value_a_secret_went_into_and_a_send_does_not() {
        let pairs = [("token", "s3"), ("auth", "Bearer {{token}}"), ("host", "h")];
        let send = resolver(&pairs).with_secrets(["token".to_string()]);
        assert_eq!(send.resolve("{{auth}} {{host}}"), "Bearer s3 h");

        let preview = resolver(&pairs).with_secrets(["token".to_string()]).previewing();
        let (open, close) = SECRET_MARKS;
        assert_eq!(preview.resolve("{{auth}} {{host}}/{{token}}"), format!("{open}Bearer s3{close} h/{open}s3{close}"));
        assert_eq!(preview.unmarked(&preview.resolve("x{{auth}}")), "xBearer s3");
        assert_eq!(preview.masked(&preview.resolve("x{{auth}}")), format!("x{MASK}"));
    }

    #[test]
    fn precedence_request_over_file_over_env() {
        let env: HashMap<_, _> =
            [("x".to_string(), "env".to_string()), ("y".into(), "env".into()), ("z".into(), "env".into())].into();
        let file =
            [Variable { name: "y".into(), value: "file".into() }, Variable { name: "z".into(), value: "file".into() }];
        let req = [Variable { name: "z".into(), value: "req".into() }];
        let r = Resolver::for_request(&env, &file, &req, None);
        assert_eq!(r.resolve("{{x}} {{y}} {{z}}"), "env file req");
    }

    #[test]
    fn dynamic_variables() {
        let r = resolver(&[]);
        assert_eq!(r.resolve("{{$uuid}}").len(), 36);
        assert_eq!(r.resolve("{{$random.uuid}}").len(), 36);
        assert!(r.resolve("{{$timestamp}}").parse::<i64>().unwrap() > 1_600_000_000);
        let n: i64 = r.resolve("{{$randomInt 5 6}}").parse().unwrap();
        assert_eq!(n, 5);
        let n: i64 = r.resolve("{{$random.integer(10, 11)}}").parse().unwrap();
        assert_eq!(n, 10);
        assert!(r.resolve("{{$datetime rfc1123}}").ends_with("GMT"));
        assert!(r.resolve("{{$isoTimestamp}}").ends_with('Z'));
        assert_eq!(r.resolve("{{$random.hexadecimal(8)}}").len(), 8);
        assert!(r.undefined().is_empty());
        std::env::set_var("HTTPDESK_TEST_VAR", "yes");
        assert_eq!(r.resolve("{{$processEnv HTTPDESK_TEST_VAR}}"), "yes");
        assert_eq!(r.resolve("{{$env.HTTPDESK_TEST_VAR}}"), "yes");
    }

    /// Autocomplete offers the dynamic variables listed in `dynamic-variables.json`.
    /// The resolver generates nothing outside `DYNAMIC_VARIABLES`, so a dynamic
    /// variable added to the core without its entry there fails here.
    #[test]
    fn autocomplete_lists_every_dynamic_variable() {
        #[derive(serde::Deserialize)]
        struct Catalogue {
            variables: Vec<Entry>,
        }
        #[derive(serde::Deserialize)]
        struct Entry {
            name: String,
        }
        let listed: Catalogue = serde_json::from_str(include_str!("../dynamic-variables.json")).unwrap();
        let listed: Vec<String> = listed.variables.into_iter().map(|e| e.name).collect();
        let generated: Vec<String> = DYNAMIC_VARIABLES.iter().map(|n| format!("${n}")).collect();
        assert_eq!(listed, generated);
    }

    /// The hover card says which dynamic variables read a value rather than generate
    /// one from `dynamic-variables.json`'s `reads`: exactly those in `READING`.
    #[test]
    fn the_catalogue_marks_exactly_the_reading_dynamic_variables() {
        #[derive(serde::Deserialize)]
        struct Catalogue {
            variables: Vec<Entry>,
        }
        #[derive(serde::Deserialize)]
        struct Entry {
            name: String,
            #[serde(default)]
            reads: bool,
        }
        let listed: Catalogue = serde_json::from_str(include_str!("../dynamic-variables.json")).unwrap();
        let reads: Vec<String> = listed.variables.into_iter().filter(|e| e.reads).map(|e| e.name).collect();
        let reading: Vec<String> = READING.iter().map(|n| format!("${n}")).collect();
        assert_eq!(reads, reading);
    }

    #[test]
    fn the_resolver_generates_every_listed_dynamic_variable_and_nothing_else() {
        std::env::set_var("HTTPDESK_LISTED_VAR", "yes");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".env"), "HTTPDESK_LISTED_VAR=yes\n").unwrap();
        let mut held = AuthTokens::in_environment("dev", []);
        held.set_tokens("api", AuthToken::Held("tok".into()), AuthToken::Held("id-tok".into()));
        let r = Resolver::for_request(&HashMap::new(), &[], &[], Some(dir.path())).with_auth_tokens(held);
        for name in DYNAMIC_VARIABLES {
            let reference = match *name {
                "processEnv" | "dotenv" => format!("{{{{${name} HTTPDESK_LISTED_VAR}}}}"),
                "env." => "{{$env.HTTPDESK_LISTED_VAR}}".to_string(),
                AUTH_TOKEN => "{{$auth.token(\"api\")}}".to_string(),
                AUTH_ID_TOKEN => "{{$auth.idToken(\"api\")}}".to_string(),
                _ => format!("{{{{${name}}}}}"),
            };
            assert!(!r.resolve(&reference).contains("{{"), "{reference} was not generated");
        }
        assert!(r.undefined().is_empty() && r.errors().is_empty(), "{:?} {:?}", r.undefined(), r.errors());
        assert_eq!(r.resolve("{{$nope}}"), "{{$nope}}");
        assert_eq!(r.undefined(), vec!["$nope"]);
    }

    fn auth_tokens(tokens: &[(&str, AuthToken)]) -> AuthTokens {
        AuthTokens::in_environment("dev", tokens.iter().map(|(name, token)| (name.to_string(), token.clone())))
    }

    #[test]
    fn auth_token_reads_the_acquired_token_it_was_given_whatever_quotes_the_name_has() {
        let r = resolver(&[("tok", "{{$auth.token(\"api\")}}")])
            .with_auth_tokens(auth_tokens(&[("api", AuthToken::Held("abc".into()))]));
        assert_eq!(
            r.resolve("{{$auth.token(\"api\")}} {{ $auth.token( 'api' ) }} {{$auth.token(api)}} {{tok}}"),
            "abc abc abc abc"
        );
        assert_eq!(r.auth_references(), [AuthReference { name: "api".into(), member: AuthMember::Token }]);
        assert!(r.auth_problems().is_empty() && r.undefined().is_empty() && r.errors().is_empty());
    }

    #[test]
    fn an_auth_reference_with_no_token_is_left_as_written_and_is_a_problem_not_an_undefined_variable() {
        let unsupported = AuthError::UnsupportedGrant { name: "old".into(), value: "Implicit".into() };
        let r = resolver(&[]).with_auth_tokens(auth_tokens(&[
            ("api", AuthToken::NotHeld),
            ("old", AuthToken::Problem(unsupported.clone())),
        ]));
        let text = "{{$auth.token(\"api\")}} {{$auth.token(\"nope\")}} {{$auth.token(\"old\")}}";
        assert_eq!(r.resolve(text), text);
        assert_eq!(
            r.auth_problems(),
            [
                AuthError::NotAcquired { name: "api".into() },
                AuthError::NoConfiguration { name: "nope".into(), environment: "dev".into() },
                unsupported,
            ]
        );
        assert!(r.undefined().is_empty(), "{:?}", r.undefined());

        let none_selected = resolver(&[]);
        none_selected.resolve("{{$auth.token(\"api\")}}");
        assert_eq!(none_selected.auth_problems(), [AuthError::NoEnvironment { name: "api".into() }]);
    }

    #[test]
    fn the_preview_marks_an_acquired_token_like_a_secret_and_shows_an_unacquired_one_as_written() {
        let tokens = auth_tokens(&[("api", AuthToken::Held("abc".into())), ("later", AuthToken::NotHeld)]);
        let r = resolver(&[("header", "Bearer {{$auth.token(\"api\")}}")]).with_auth_tokens(tokens).previewing();
        let (open, close) = SECRET_MARKS;
        let shown = r.shown(&r.resolve("{{$auth.token(\"api\")}} {{header}} {{$auth.token(\"later\")}}"));
        assert_eq!(shown, format!("{open}abc{close} {open}Bearer abc{close} {{{{$auth.token(\"later\")}}}}"));
        assert!(r.auth_problems().is_empty(), "the send acquires it: {:?}", r.auth_problems());
    }

    #[test]
    fn auth_token_without_a_name_is_a_dynamic_variable_error() {
        let errors = errors_of("{{$auth.token()}}");
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert!(errors[0].contains("needs the name of an Auth configuration"), "{errors:?}");
    }

    /// Resolves `text` with a fresh resolver and returns its errors.
    fn errors_of(text: &str) -> Vec<String> {
        let r = resolver(&[]);
        let out = r.resolve(text);
        assert_eq!(out, text, "a failed dynamic variable is left as written");
        r.errors()
    }

    #[test]
    fn dynamic_variables_with_bad_arguments_report_errors() {
        let cases = [
            ("{{$randomInt 9223372036854775807 9223372036854775807}}", "$randomInt"),
            ("{{$randomInt 99999999999999999999 1}}", "99999999999999999999"),
            ("{{$randomInt a 10}}", "\"a\""),
            ("{{$randomInt 10 5}}", "$randomInt"),
            ("{{$random.integer(5, 5)}}", "$random.integer"),
            ("{{$timestamp 9223372036854775807 y}}", "$timestamp"),
            ("{{$timestamp -9223372036854775808 ms}}", "$timestamp"),
            ("{{$timestamp 1 fortnight}}", "fortnight"),
            ("{{$timestamp x d}}", "\"x\""),
            ("{{$timestamp 1}}", "$timestamp"),
            ("{{$datetime iso8601 9223372036854775807 d}}", "$datetime"),
            ("{{$localDatetime rfc1123 300000 y}}", "$localDatetime"),
        ];
        for (text, mentions) in cases {
            let errors = errors_of(text);
            assert_eq!(errors.len(), 1, "{text}: {errors:?}");
            assert!(errors[0].contains(mentions), "{text}: {errors:?}");
        }
    }

    fn matches_shape(value: &str, shape: &str) {
        let ok = value.len() == shape.len()
            && value.chars().zip(shape.chars()).all(|(v, s)| if s == '9' { v.is_ascii_digit() } else { v == s });
        assert!(ok, "{value:?} does not look like {shape:?}");
    }

    #[test]
    fn quoted_datetime_formats_are_honoured_whole() {
        let r = resolver(&[]);
        matches_shape(&r.resolve(r#"{{$datetime "YYYY-MM-DD HH:mm"}}"#), "9999-99-99 99:99");
        matches_shape(&r.resolve("{{$datetime 'DD/MM/YYYY HH:mm:ss' -1 d}}"), "99/99/9999 99:99:99");
        matches_shape(&r.resolve(r#"{{$localDatetime "HH:mm" 2 h}}"#), "99:99");
        matches_shape(&r.resolve("{{$datetime YYYY}}"), "9999");
        assert_eq!(r.resolve(r#"{{$datetime "[at] 100%"}}"#), "at 100%", "brackets escape; `%` is literal");
        assert!(r.errors().is_empty(), "{:?}", r.errors());
    }

    #[test]
    fn datetime_supports_common_dayjs_tokens() {
        let utc = Utc.with_ymd_and_hms(2026, 3, 7, 15, 4, 5).unwrap() + Duration::milliseconds(89);
        assert_eq!(format_datetime(utc, "YYYY-MM-DD hh:mm:ss.SSS A Z"), "2026-03-07 03:04:05.089 PM +00:00");
        assert_eq!(format_datetime(utc, "YY M D H h m s a ZZ"), "26 3 7 15 3 4 5 pm +0000");
        assert_eq!(format_datetime(utc, "ddd dddd MMM MMMM"), "Sat Saturday Mar March");
        let ist = utc.with_timezone(&chrono::FixedOffset::east_opt(5 * 3600 + 1800).unwrap());
        assert_eq!(format_datetime(ist, "HH:mm Z"), "20:34 +05:30");
        assert_eq!(format_datetime(ist, "iso8601"), "2026-03-07T20:34:05+05:30");
    }

    #[test]
    fn valid_dynamic_offsets_still_resolve() {
        let r = resolver(&[]);
        let now: i64 = r.resolve("{{$timestamp}}").parse().unwrap();
        let earlier: i64 = r.resolve("{{$timestamp -1 h}}").parse().unwrap();
        assert!((now - earlier - 3600).abs() <= 1, "{now} {earlier}");
        assert!(r.resolve("{{$datetime iso8601 1 d}}").ends_with('Z'));
        assert!(r.errors().is_empty(), "{:?}", r.errors());
    }
}
