//! The Session's Acquired tokens: for each Auth configuration ([`ConfigurationKey`]),
//! the token HttpDesk obtained for it and its latest token request.
//!
//! A Session section like the others (see [`crate::session`]): in memory only, behind
//! its own lock, emptied by Clear session. Nothing here is ever written to disk, and
//! nothing here prints a token: `Debug` is written by hand.
//!
//! A token is valid for the configuration it was acquired with, until it expires: once
//! the configuration's resolved values differ (an edited key, a changed variable), the
//! token held under its key is no longer used (ADR-0014).

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::Serialize;

use super::config::{Configuration, ConfigurationKey};
use super::sign_in::SignIns;
use crate::exec::SentRequest;

/// How long before a token's stated expiry it stops being used, so one about to expire
/// isn't sent with a request that would arrive after it has.
pub const EXPIRY_MARGIN: Duration = Duration::from_secs(30);

/// The Acquired tokens of a Session, and the latest token request of each Auth
/// configuration (see the module docs).
#[derive(Default)]
pub struct AcquiredTokens(Mutex<HashMap<ConfigurationKey, Entry>>, SignIns);

/// What the Session keeps for one Auth configuration.
#[derive(Default)]
struct Entry {
    token: Option<Held>,
    last_request: Option<TokenRequestRecord>,
}

/// An Acquired token as held.
struct Held {
    /// The configuration it was acquired with.
    configuration: Configuration,
    access_token: String,
    /// The ID token that came with it, when one did.
    id_token: Option<String>,
    /// When it stops being used: its expiry less [`EXPIRY_MARGIN`]. `None` when the
    /// identity provider gave no `expires_in`: it then lasts for the Session.
    usable_until: Option<Instant>,
    /// When the identity provider said it expires, for the UI.
    expires_at: Option<DateTime<Utc>>,
}

impl Held {
    fn usable(&self) -> bool {
        self.usable_until.is_none_or(|until| Instant::now() < until)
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
    /// The access token held for `configuration`, if it's still usable: acquired with
    /// these very values, and not expired.
    pub(crate) fn valid(&self, configuration: &Configuration) -> Option<String> {
        let entries = self.lock();
        let held = entries.get(&configuration.key)?.token.as_ref()?;
        (held.configuration == *configuration && held.usable()).then(|| held.access_token.clone())
    }

    /// Holds `access_token` as `configuration`'s Acquired token, replacing any held.
    /// `expires_in` is what the identity provider said, counted from now.
    pub(crate) fn hold(&self, configuration: &Configuration, access_token: String, expires_in: Option<Duration>) {
        // An `expires_in` too far off to count (the identity provider chose the number)
        // is no expiry at all: the token then lasts for the Session.
        let held = Held {
            configuration: configuration.clone(),
            access_token,
            id_token: None,
            usable_until: expires_in.and_then(|d| Instant::now().checked_add(d.saturating_sub(EXPIRY_MARGIN))),
            expires_at: expires_in
                .and_then(|d| chrono::Duration::from_std(d).ok())
                .and_then(|d| Utc::now().checked_add_signed(d)),
        };
        self.lock().entry(configuration.key.clone()).or_default().token = Some(held);
    }

    /// The ID token held for `configuration`, if one came with its Acquired token and
    /// that is still usable (see [`Self::valid`]).
    pub(crate) fn valid_id_token(&self, configuration: &Configuration) -> Option<String> {
        let entries = self.lock();
        let held = entries.get(&configuration.key)?.token.as_ref()?;
        (held.configuration == *configuration && held.usable()).then(|| held.id_token.clone())?
    }

    /// Holds the tokens a `Mock` configuration stands in with as its Acquired token,
    /// replacing any held: like one an identity provider gave, they are then masked
    /// wherever a request has them, and gone when the Session is cleared. They last
    /// while the configuration says the same.
    pub(crate) fn hold_mock(&self, configuration: &Configuration, token: String, id_token: Option<String>) {
        let held = Held {
            configuration: configuration.clone(),
            access_token: token,
            id_token,
            usable_until: None,
            expires_at: None,
        };
        self.lock().entry(configuration.key.clone()).or_default().token = Some(held);
    }

    /// Keeps `record` as the latest token request of the configuration under `key`.
    pub(crate) fn record_request(&self, key: &ConfigurationKey, record: TokenRequestRecord) {
        self.lock().entry(key.clone()).or_default().last_request = Some(record);
    }

    /// Whether a token is held under `key`, and until when.
    pub fn status(&self, key: &ConfigurationKey) -> TokenStatus {
        let entries = self.lock();
        match entries.get(key).and_then(|e| e.token.as_ref()).filter(|held| held.usable()) {
            Some(held) => TokenStatus {
                held: true,
                expires_at: held.expires_at.map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
            },
            None => TokenStatus { held: false, expires_at: None },
        }
    }

    /// The latest token request of the configuration under `key`, masked.
    pub fn last_request(&self, key: &ConfigurationKey) -> Option<TokenRequestRecord> {
        self.lock().get(key)?.last_request.clone()
    }

    /// Every token value held, ID tokens and expired ones included: what History and a
    /// Run's export mask wherever it appears in a request.
    pub fn values(&self) -> Vec<String> {
        let entries = self.lock();
        let held = entries.values().filter_map(|e| e.token.as_ref());
        held.flat_map(|held| std::iter::once(held.access_token.clone()).chain(held.id_token.clone())).collect()
    }

    /// Discards every Acquired token and every token request kept.
    pub fn clear(&self) {
        self.lock().clear();
        self.1.clear();
    }

    /// The sign-ins in progress for the Session's Auth configurations: what lets
    /// sends that need the same one wait on a single sign-in (ADR-0013).
    pub(crate) fn sign_ins(&self) -> &SignIns {
        &self.1
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<ConfigurationKey, Entry>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// By hand, so a token is never printed: only how many configurations have an entry.
impl std::fmt::Debug for AcquiredTokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("AcquiredTokens").field(&self.lock().len()).finish()
    }
}
