//! The Session's Acquired tokens: for each Auth configuration ([`ConfigurationKey`]),
//! the token HttpDesk obtained for it and its latest token request.
//!
//! A Session section like the others (see [`crate::session`]): in memory only, behind
//! its own lock, emptied by Clear session. That covers the access token, the ID token
//! and the refresh token alike. Nothing here is ever written to disk, and nothing here
//! prints a token: `Debug` is written by hand.
//!
//! A token is held for the values its configuration was acquired with (its
//! [`Fingerprint`]) and is valid for them until it expires: once the configuration
//! resolves to other values (an edited key, a changed variable), it is no longer used,
//! and neither is its refresh token (ADR-0014). One configuration may have several held,
//! one per fingerprint (the Environments window's Test of edits not saved yet, say), up
//! to [`HELD_PER_CONFIGURATION`]; the one for the values it has now is the one used.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::Serialize;

use super::config::{Configuration, ConfigurationKey, Fingerprint};
use super::sign_in::Acquisitions;
use crate::exec::SentRequest;

/// How long before a token's stated expiry it stops being used, so one about to expire
/// isn't sent with a request that would arrive after it has.
pub const EXPIRY_MARGIN: Duration = Duration::from_secs(30);

/// How many tokens are held for one Auth configuration, each for other values: the
/// oldest goes when another comes.
pub const HELD_PER_CONFIGURATION: usize = 8;

/// The Acquired tokens of a Session, and the latest token request of each Auth
/// configuration (see the module docs).
#[derive(Default)]
pub struct AcquiredTokens {
    held: Mutex<Held>,
    in_progress: Acquisitions,
}

/// What the lock guards.
#[derive(Default)]
struct Held {
    entries: HashMap<ConfigurationKey, Entry>,
    /// How many times the Session has been cleared (see [`Since`]).
    cleared: u64,
    /// How many tokens the Session has ever held: what the next one's [`HeldToken::id`] is made from.
    counted: u64,
    /// The servers (origins) each configuration's tokens have been sent to in this
    /// Session (see [`crate::servers`]). Kept by configuration, not by token: a token
    /// that replaces another (a refresh, a sign-in again) goes where it did.
    servers: HashMap<ConfigurationKey, HashSet<String>>,
}

impl Held {
    /// An id no token of this Session has had.
    fn next_id(&mut self) -> u64 {
        self.counted += 1;
        self.counted
    }
}

/// A moment in a Session's life, taken when an acquisition begins
/// ([`AcquiredTokens::now`]). What the acquisition obtains is kept only if the Session
/// hasn't been cleared since: a sign-in the user finishes after Clear session must not
/// put a token back into the Session they emptied.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Since(u64);

/// What the Session keeps for one Auth configuration.
#[derive(Default)]
struct Entry {
    /// Oldest first, at most one per fingerprint.
    tokens: Vec<HeldToken>,
    last_request: Option<TokenRequestRecord>,
}

impl Entry {
    /// The token held for `configuration`'s values, if any.
    fn token_for(&self, configuration: &Configuration) -> Option<&HeldToken> {
        self.tokens.iter().find(|t| t.is_for(configuration.fingerprint()))
    }

    /// Takes the token held for `configuration`'s values out, if any.
    fn take_for(&mut self, configuration: &Configuration) -> Option<HeldToken> {
        let at = self.tokens.iter().position(|t| t.is_for(configuration.fingerprint()))?;
        Some(self.tokens.remove(at))
    }

    /// Holds `token` (whose values have none held now), dropping the oldest past the limit.
    fn push(&mut self, token: HeldToken) {
        self.tokens.push(token);
        if self.tokens.len() > HELD_PER_CONFIGURATION {
            self.tokens.remove(0);
        }
    }
}

/// An Acquired token as held: the access token, with the ID token and the refresh
/// token that came with it.
struct HeldToken {
    /// What the Session panel names it by to discard it ([`AcquiredTokens::discard`]):
    /// a number, so that no token value is needed to say which one is meant.
    id: u64,
    /// The configuration it was acquired with.
    configuration: Configuration,
    access_token: String,
    /// The ID token that came with it, when one did.
    id_token: Option<String>,
    /// What a new access token can be had with once this one has expired, without the
    /// user signing in again (RFC 6749 §6), when the identity provider gave one.
    refresh_token: Option<String>,
    /// When it stops being used: its expiry less [`EXPIRY_MARGIN`]. `None` when the
    /// identity provider gave no `expires_in`: it then lasts for the Session.
    usable_until: Option<Instant>,
    /// When the identity provider said it expires, for the UI.
    expires_at: Option<DateTime<Utc>>,
}

impl HeldToken {
    /// Whether it was acquired with the values of `fingerprint`.
    fn is_for(&self, fingerprint: Fingerprint<'_>) -> bool {
        self.configuration.fingerprint() == fingerprint
    }

    fn usable(&self) -> bool {
        self.usable_until.is_none_or(|until| Instant::now() < until)
    }

    /// When the identity provider said it expires, as the UI gets it (RFC 3339, UTC).
    fn expires_at_text(&self) -> Option<String> {
        self.expires_at.map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
    }

    /// What a request reads of it.
    fn acquired(&self) -> Acquired {
        Acquired { access_token: self.access_token.clone(), id_token: self.id_token.clone() }
    }
}

/// One Acquired token as [`AcquiredTokens::list`] gives it: everything about it but
/// the token.
pub(crate) struct Listed {
    /// What [`AcquiredTokens::discard`] takes.
    pub id: u64,
    /// The configuration it was acquired with.
    pub configuration: Configuration,
    /// Whether it hasn't expired.
    pub usable: bool,
    /// When the identity provider said it expires (RFC 3339, UTC); `None` for one that
    /// lasts for the Session.
    pub expires_at: Option<String>,
    /// Whether a refresh token is held with it.
    pub refreshable: bool,
}

/// What an identity provider gave in answer to one token request (RFC 6749 §5.1).
pub(crate) struct Granted {
    pub access_token: String,
    /// The OpenID Connect ID token, when the answer has one.
    pub id_token: Option<String>,
    pub refresh_token: Option<String>,
    /// How long the access token lasts, when the identity provider says.
    pub expires_in: Option<Duration>,
}

/// Which token request an identity provider's answer is to: what decides whether the
/// tokens already held survive it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Answer {
    /// To a grant's own request (client credentials, a code exchange): it replaces
    /// everything held.
    New,
    /// To a refresh (RFC 6749 §6): the refresh token and the ID token held stay unless
    /// the answer brings new ones.
    Refresh,
}

/// What a request can read of an Acquired token: the access token, and the ID token if
/// one came with it.
#[derive(Clone, PartialEq, Eq)]
pub struct Acquired {
    pub access_token: String,
    pub id_token: Option<String>,
}

/// By hand, so a token is never printed.
impl std::fmt::Debug for Acquired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Acquired").field("id_token", &self.id_token.is_some()).finish_non_exhaustive()
    }
}

/// Whether an Acquired token is held for an Auth configuration, and until when:
/// `TokenStatus` in `src/lib/types.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenStatus {
    /// Whether a token is held that hasn't expired.
    pub held: bool,
    /// When the held token expires (RFC 3339, UTC); `None` with none held, or one
    /// that lasts for the Session.
    pub expires_at: Option<String>,
    /// Whether the token has expired while the refresh token that came with it is
    /// still held: the next acquisition gets a new one without the user signing in.
    /// Never with `held`.
    pub refreshable: bool,
    /// Whether a send acquires the token when no valid one is held: the
    /// configuration's `Acquire Automatically`. When not, only the Acquire actions do.
    pub acquired_by_send: bool,
}

impl TokenStatus {
    /// No token is held, and nothing says a send wouldn't acquire one: also the
    /// status of a configuration that isn't there or can't be used.
    pub fn none() -> TokenStatus {
        TokenStatus { held: false, expires_at: None, refreshable: false, acquired_by_send: true }
    }
}

/// The latest token request of an Auth configuration, for the user to inspect when the
/// identity provider refuses it. Its secrets are masked, and it never holds a token:
/// the response body is kept only when the request failed.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenRequestRecord {
    /// The status the identity provider answered with; `None` when it didn't answer.
    pub status: Option<u16>,
    /// The request as sent, with the client's credentials masked.
    pub request: SentRequest,
    /// Why it failed: the identity provider's error body, or the network's error.
    /// `None` when it gave a token.
    pub error: Option<String>,
}

impl AcquiredTokens {
    /// The Acquired token held for `configuration`, if it's still usable: acquired
    /// with these very values, and not expired.
    pub(crate) fn valid(&self, configuration: &Configuration) -> Option<Acquired> {
        let held = self.lock();
        let token = held.entries.get(&configuration.key)?.token_for(configuration)?;
        token.usable().then(|| token.acquired())
    }

    /// The refresh token held for `configuration`, if one came with its Acquired token
    /// and the configuration still says what it said then: a refresh token belongs to
    /// the identity provider it was acquired from, and goes to no other `Token URL`.
    pub(crate) fn refresh_token(&self, configuration: &Configuration) -> Option<String> {
        let held = self.lock();
        held.entries.get(&configuration.key)?.token_for(configuration)?.refresh_token.clone()
    }

    /// Forgets refresh token `spent` of `configuration`, which got no token, so that
    /// no later send tries it again.
    pub(crate) fn forget_refresh_token(&self, configuration: &Configuration, spent: &str) {
        let mut held = self.lock();
        for token in held.entries.get_mut(&configuration.key).into_iter().flat_map(|e| e.tokens.iter_mut()) {
            if token.refresh_token.as_deref() == Some(spent) {
                token.refresh_token = None;
            }
        }
    }

    /// The Session as it is now, for an acquisition that begins (see [`Since`]).
    pub(crate) fn now(&self) -> Since {
        Since(self.lock().cleared)
    }

    /// Whether the Session has been cleared since `since`.
    pub(crate) fn cleared_since(&self, since: Since) -> bool {
        self.now() != since
    }

    /// Holds what the identity provider `granted` as `configuration`'s Acquired token,
    /// replacing any held for its values, and gives what a request reads of it. Its `expires_in`
    /// counts from now. `None`, and nothing is held, if the Session was cleared since
    /// `since`, when the acquisition began.
    pub(crate) fn hold(&self, configuration: &Configuration, granted: Granted, since: Since) -> Option<Acquired> {
        self.hold_as(Answer::New, configuration, granted, since)
    }

    /// [`Self::hold`] for the answer to a refresh (RFC 6749 §6): the refresh token
    /// held stays unless the identity provider gave a new one in its place, and so
    /// does the ID token (OpenID Connect Core §12.2: a refresh needn't repeat it).
    pub(crate) fn hold_refreshed(
        &self,
        configuration: &Configuration,
        granted: Granted,
        since: Since,
    ) -> Option<Acquired> {
        self.hold_as(Answer::Refresh, configuration, granted, since)
    }

    /// Holds `granted`, the identity provider's answer of kind `answer`, as
    /// `configuration`'s Acquired token (see [`Self::hold`] and [`Self::hold_refreshed`]).
    fn hold_as(
        &self,
        answer: Answer,
        configuration: &Configuration,
        granted: Granted,
        since: Since,
    ) -> Option<Acquired> {
        let Granted { access_token, mut id_token, mut refresh_token, expires_in } = granted;
        let mut held = self.lock();
        if Since(held.cleared) != since {
            return None;
        }
        let id = held.next_id();
        let entry = held.entries.entry(configuration.key.clone()).or_default();
        let before = entry.take_for(configuration).filter(|_| answer == Answer::Refresh);
        if let Some(before) = before {
            id_token = id_token.or(before.id_token);
            refresh_token = refresh_token.or(before.refresh_token);
        }
        // An `expires_in` too far off to count (the identity provider chose the number)
        // is no expiry at all: the token then lasts for the Session.
        let token = HeldToken {
            id,
            configuration: configuration.clone(),
            access_token,
            id_token,
            refresh_token,
            usable_until: expires_in.and_then(|d| Instant::now().checked_add(d.saturating_sub(EXPIRY_MARGIN))),
            expires_at: expires_in
                .and_then(|d| chrono::Duration::from_std(d).ok())
                .and_then(|d| Utc::now().checked_add_signed(d)),
        };
        let acquired = token.acquired();
        entry.push(token);
        Some(acquired)
    }

    /// Holds the tokens a `Mock` configuration stands in with as its Acquired token,
    /// replacing any held: like one an identity provider gave, they are then masked
    /// wherever a request has them, and gone when the Session is cleared. They last
    /// while the configuration says the same, replacing any held for its values.
    pub(crate) fn hold_mock(&self, configuration: &Configuration, token: String, id_token: Option<String>) -> Acquired {
        let mut held = self.lock();
        let token = HeldToken {
            id: held.next_id(),
            configuration: configuration.clone(),
            access_token: token,
            id_token,
            refresh_token: None,
            usable_until: None,
            expires_at: None,
        };
        let acquired = token.acquired();
        let entry = held.entries.entry(configuration.key.clone()).or_default();
        entry.take_for(configuration);
        entry.push(token);
        acquired
    }

    /// Keeps `record` as the latest token request of the configuration under `key`,
    /// unless the Session was cleared since `since`, when its acquisition began.
    pub(crate) fn record_request(&self, key: &ConfigurationKey, record: TokenRequestRecord, since: Since) {
        let mut held = self.lock();
        if Since(held.cleared) == since {
            held.entries.entry(key.clone()).or_default().last_request = Some(record);
        }
    }

    /// What the Auth editor is told of `configuration`'s token: whether one acquired
    /// with its values (its fingerprint) is held and until when, or has expired with its
    /// refresh token still held, and whether a send acquires one.
    pub fn status_of(&self, configuration: &Configuration) -> TokenStatus {
        let none = TokenStatus { acquired_by_send: configuration.acquire_automatically, ..TokenStatus::none() };
        let held = self.lock();
        match held.entries.get(&configuration.key).and_then(|e| e.token_for(configuration)) {
            Some(token) if token.usable() => TokenStatus { held: true, expires_at: token.expires_at_text(), ..none },
            Some(token) => TokenStatus { refreshable: token.refresh_token.is_some(), ..none },
            None => none,
        }
    }

    /// The status of the token last held under `key`, for the configuration it was
    /// acquired with (see [`Self::status_of`]).
    pub fn status(&self, key: &ConfigurationKey) -> TokenStatus {
        let configuration = self.lock().entries.get(key).and_then(|e| e.tokens.last()).map(|t| t.configuration.clone());
        configuration.map(|configuration| self.status_of(&configuration)).unwrap_or_else(TokenStatus::none)
    }

    /// The latest token request of the configuration under `key`, masked.
    pub fn last_request(&self, key: &ConfigurationKey) -> Option<TokenRequestRecord> {
        self.lock().entries.get(key)?.last_request.clone()
    }

    /// Every Acquired token held, expired ones included, for the Session panel: the
    /// tokens of one configuration together (configurations by environment file,
    /// environment and name), oldest first. Never a token value.
    pub(crate) fn list(&self) -> Vec<Listed> {
        let held = self.lock();
        let mut entries: Vec<_> = held.entries.iter().collect();
        entries.sort_by_key(|(key, _)| (&key.env_file, &key.environment, &key.name));
        let tokens = entries.into_iter().flat_map(|(_, entry)| entry.tokens.iter());
        tokens
            .map(|t| Listed {
                id: t.id,
                configuration: t.configuration.clone(),
                usable: t.usable(),
                expires_at: t.expires_at_text(),
                refreshable: t.refresh_token.is_some(),
            })
            .collect()
    }

    /// Discards the one Acquired token [`Self::list`] gave as `id` (its access, ID and
    /// refresh token together); whether it was held. Nothing else goes: not the other
    /// tokens of its configuration, nor its latest token request, and an acquisition in
    /// progress still holds what it obtains.
    pub fn discard(&self, id: u64) -> bool {
        let mut held = self.lock();
        held.entries.values_mut().any(|entry| {
            let at = entry.tokens.iter().position(|t| t.id == id);
            at.map(|at| entry.tokens.remove(at)).is_some()
        })
    }

    /// The servers (origins) the tokens of the configuration under `key` have been sent
    /// to in this Session (see [`crate::servers`]).
    pub fn servers(&self, key: &ConfigurationKey) -> HashSet<String> {
        self.lock().servers.get(key).cloned().unwrap_or_default()
    }

    /// Notes that a token of the configuration under `key` went to server `origin`.
    pub fn allow_server(&self, key: &ConfigurationKey, origin: &str) {
        self.lock().servers.entry(key.clone()).or_default().insert(origin.to_string());
    }

    /// Every token value held: access tokens, ID tokens and refresh tokens, expired
    /// ones included. What History and a Run's export mask wherever it appears in a
    /// request.
    pub fn values(&self) -> Vec<String> {
        let held = self.lock();
        let tokens = held.entries.values().flat_map(|e| e.tokens.iter());
        tokens
            .flat_map(|t| [Some(t.access_token.clone()), t.id_token.clone(), t.refresh_token.clone()])
            .flatten()
            .collect()
    }

    /// Discards every Acquired token and every token request kept. An acquisition
    /// still in progress keeps nothing of what it obtains (see [`Since`]).
    pub fn clear(&self) {
        {
            let mut held = self.lock();
            held.entries.clear();
            held.servers.clear();
            held.cleared += 1;
        }
        self.in_progress.clear();
    }

    /// The sign-ins and refreshes in progress for the Session's Auth configurations:
    /// what lets sends that need the same one wait on a single one (ADR-0013).
    pub(crate) fn in_progress(&self) -> &Acquisitions {
        &self.in_progress
    }

    fn lock(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// By hand, so a token is never printed: only how many configurations have an entry.
impl std::fmt::Debug for AcquiredTokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("AcquiredTokens").field(&self.lock().entries.len()).finish()
    }
}
