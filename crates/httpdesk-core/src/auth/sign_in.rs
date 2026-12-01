//! Signing in for the authorization code grant (ADR-0013): the identity provider's
//! page opens in the user's own browser, and its redirect is received on a listener
//! bound to the loopback address and port of the configuration's `Redirect URL`.
//!
//! The rules a sign-in keeps:
//! - the listener exists only while the sign-in is in progress. It lives inside the
//!   sign-in's future and nowhere else, so it closes on the callback, on the timeout
//!   and when every send waiting on the sign-in is cancelled (their futures dropped);
//! - only the port in the `Redirect URL` is bound. If it can't be, the sign-in fails
//!   saying so: the identity provider accepts no other;
//! - `state` is always generated and checked. A request on another path, or without
//!   the right `state`, is answered and otherwise ignored: it neither ends the sign-in
//!   nor counts as its callback. The first request that does carry it is the one
//!   callback accepted;
//! - PKCE is used unless the configuration turns it off (RFC 7636);
//! - sends that need the same Auth configuration while a sign-in for it is in progress
//!   wait on that one ([`SignIns`]): one browser tab, one token request;
//! - a send that may not open a browser (a Run) never starts or joins one;
//! - a refresh token held for the configuration is tried first (#274), in one refresh
//!   that the sends needing it share too. The user signs in only if there is none or
//!   it got no token, and always for "Force acquire";
//! - a sign-in that began before the Session was cleared leaves no token in it: the
//!   send waiting on it fails saying so.
//!
//! The acquirer calls [`acquire`]; nothing else here is used from outside.

use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use base64::Engine;
use futures_util::future::{BoxFuture, FutureExt, Shared, WeakShared};
use futures_util::stream::{FuturesUnordered, StreamExt};
use sha2::Digest;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::acquire::{Acquire, Acquirer, OpenUrl, SignInObserver};
use super::config::{AuthorizationCode, ChallengeMethod, Configuration, ConfigurationKey, Grant, Redirect};
use super::tokens::Acquired;
use super::AuthError;

/// How long a sign-in waits for the user before it gives up, unless the host says otherwise.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// How long a connection to the listener has to send its request. A browser may open
/// a connection it never uses; that one mustn't hold anything up.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// The most a request to the listener may be before its head ends. A callback is a
/// GET with a short query.
const MAX_REQUEST: usize = 16 * 1024;

/// A whole sign-in: listening, the browser, the callback, and the code exchanged for
/// the tokens, which are then held in the Session. Its outcome is what a request reads
/// of them, or why there are none.
type SignInFuture = BoxFuture<'static, Result<Acquired, AuthError>>;

/// A whole refresh: the token request and holding its answer in the Session. `None`
/// when it got no token.
type RefreshFuture = BoxFuture<'static, Option<Acquired>>;

/// What is in progress for one Auth configuration, as the Session knows it: the
/// configuration it was begun with, and a handle that doesn't keep it going.
type Begun<F> = (Configuration, WeakShared<F>);

/// One kind of thing in progress in a Session, by Auth configuration. Held weakly: each
/// belongs to the sends waiting on it, and ends when the last of them does.
type InProgress<F> = Mutex<HashMap<ConfigurationKey, Begun<F>>>;

/// The sign-ins and the refreshes in progress in a Session. Sends that need the same
/// Auth configuration share one of each: a second tab would find the redirect port
/// taken, and a second refresh would spend a refresh token the first had just rotated.
#[derive(Default)]
pub struct SignIns {
    sign_ins: InProgress<SignInFuture>,
    refreshes: InProgress<RefreshFuture>,
}

/// What is in progress for `configuration` among `begun`, or what `start` makes if
/// there is nothing (or only something begun with other resolved values, or ended).
fn join_or_start<F>(begun: &InProgress<F>, configuration: &Configuration, start: impl FnOnce() -> F) -> Shared<F>
where
    F: std::future::Future,
    F::Output: Clone,
{
    let mut begun = begun.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((begun_with, shared)) = begun.get(&configuration.key) {
        match shared.upgrade() {
            Some(shared) if begun_with == configuration && shared.peek().is_none() => return shared,
            _ => {}
        }
    }
    let shared = start().shared();
    if let Some(weak) = shared.downgrade() {
        begun.insert(configuration.key.clone(), (configuration.clone(), weak));
    }
    shared
}

impl SignIns {
    /// Forgets everything in progress: a later send starts its own. The sends already
    /// waiting keep theirs.
    pub(crate) fn clear(&self) {
        self.sign_ins.lock().unwrap_or_else(PoisonError::into_inner).clear();
        self.refreshes.lock().unwrap_or_else(PoisonError::into_inner).clear();
    }
}

/// The tokens of authorization-code `configuration`, none of its being valid: by its
/// refresh token, if one is held and `how` isn't [`Acquire::Force`], and otherwise (or
/// if the refresh gets none) by signing the user in: the sign-in already in progress
/// for it in the Session, or a new one. A send that may not open a browser refreshes
/// like any other, and is refused instead of signing in.
pub(super) async fn acquire(
    acquirer: &Acquirer<'_>,
    configuration: &Configuration,
    grant: &AuthorizationCode,
    how: Acquire,
) -> Result<Acquired, AuthError> {
    let name = &configuration.key.name;
    let host = &acquirer.ctx.auth;
    let tokens = acquirer.ctx.session.acquired_tokens();
    // What is in progress outlives the send that started it if others join: it owns what it uses.
    let owned = || (acquirer.ctx.clone(), acquirer.ssl.clone(), configuration.clone(), tokens.now());
    if let (Acquire::OrRefresh, Some(refresh_token)) = (how, tokens.refresh_token(configuration)) {
        let refresh = join_or_start(&tokens.sign_ins().refreshes, configuration, || {
            let (ctx, ssl, configuration, since) = owned();
            async move {
                let Grant::AuthorizationCode(grant) = &configuration.grant else { return None };
                Acquirer::new(&ctx, &ssl).refresh(&configuration, grant, &refresh_token, since).await
            }
            .boxed()
        });
        if let Some(acquired) = refresh.await {
            return Ok(acquired);
        }
    }
    let Some(open_url) = host.open_url.clone() else {
        return Err(AuthError::SignInNeeded { name: name.clone() });
    };
    let sign_in = join_or_start(&tokens.sign_ins().sign_ins, configuration, || {
        let (ctx, ssl, configuration, since) = owned();
        let timeout = host.sign_in_timeout;
        async move {
            let name = &configuration.key.name;
            let Grant::AuthorizationCode(grant) = &configuration.grant else { unreachable!("checked by the caller") };
            let acquirer = Acquirer::new(&ctx, &ssl);
            let (code, verifier) = sign_in(name, grant, &open_url, timeout).await?;
            // The user finished signing in to a Session they have since cleared:
            // nothing more is asked of the identity provider for it.
            if ctx.session.acquired_tokens().cleared_since(since) {
                return Err(AuthError::SessionCleared { name: name.clone() });
            }
            acquirer.exchange_code(&configuration, grant, &code, verifier.as_deref(), since).await
        }
        .boxed()
    });
    let _waiting = Waiting::begin(host.on_sign_in.as_ref(), &provider_host(&grant.auth_url));
    sign_in.await
}

/// Tells a send's observer that it is waiting on a sign-in, and when it's dropped
/// (the sign-in ended, or the send was cancelled) that it no longer is.
struct Waiting<'a>(Option<&'a SignInObserver>);

impl<'a> Waiting<'a> {
    fn begin(observer: Option<&'a SignInObserver>, host: &str) -> Self {
        if let Some(observer) = observer {
            observer(Some(host));
        }
        Waiting(observer)
    }
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        if let Some(observer) = self.0 {
            observer(None);
        }
    }
}

/// The host of the identity provider at `auth_url`, as the user is told they're
/// waiting on it: with its port when that isn't the scheme's own.
fn provider_host(auth_url: &str) -> String {
    match url::Url::parse(auth_url) {
        Ok(url) => match (url.host_str(), url.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_string(),
            (None, _) => auth_url.to_string(),
        },
        Err(_) => auth_url.to_string(),
    }
}

/// One sign-in for configuration `name`: listens, opens the browser, and waits up to
/// `timeout` for the callback. Returns the authorization code and the PKCE code
/// verifier to exchange it with. The listener is closed by the time it returns.
async fn sign_in(
    name: &str,
    grant: &AuthorizationCode,
    open_url: &OpenUrl,
    timeout: Duration,
) -> Result<(String, Option<String>), AuthError> {
    // Before the browser opens: a redirect must never arrive with nothing listening.
    let listener = Listener::bind(name, &grant.redirect).await?;
    let state = random_text();
    let verifier = grant.pkce.as_ref().map(|pkce| pkce.verifier.clone().unwrap_or_else(random_text));
    let url = authorization_url(grant, &state, verifier.as_deref())
        .map_err(|message| AuthError::BrowserNotOpened { name: name.to_string(), message })?;
    open_url(&url).map_err(|message| AuthError::BrowserNotOpened { name: name.to_string(), message })?;
    let code = match tokio::time::timeout(timeout, listener.callback(name, &state)).await {
        Ok(callback) => callback?,
        Err(_) => {
            let host = provider_host(&grant.auth_url);
            return Err(AuthError::SignInTimedOut { name: name.to_string(), host, waited: timeout });
        }
    };
    Ok((code, verifier))
}

/// 32 random bytes as URL-safe text: 43 characters of the set RFC 7636 §4.1 allows a
/// code verifier, and more than enough for an unguessable `state`.
fn random_text() -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>())
}

/// The code challenge sent for `verifier` (RFC 7636 §4.2).
fn challenge(method: ChallengeMethod, verifier: &str) -> (String, &'static str) {
    match method {
        ChallengeMethod::S256 => {
            let hash = sha2::Sha256::digest(verifier.as_bytes());
            (base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hash), "S256")
        }
        ChallengeMethod::Plain => (verifier.to_string(), "plain"),
    }
}

/// The URL the browser opens (RFC 6749 §4.1.1): the `Auth URL`, keeping any query it
/// has, with the authorization request's parameters. `Err` says why there is none.
fn authorization_url(grant: &AuthorizationCode, state: &str, verifier: Option<&str>) -> Result<String, String> {
    let mut url = url::Url::parse(&grant.auth_url)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .ok_or_else(|| format!("its \"Auth URL\", \"{}\", isn't an http or https URL.", grant.auth_url))?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("response_type", "code");
        query.append_pair("client_id", &grant.client_id);
        query.append_pair("redirect_uri", &grant.redirect.url);
        if let Some(scope) = &grant.scope {
            query.append_pair("scope", scope);
        }
        query.append_pair("state", state);
        if let (Some(pkce), Some(verifier)) = (&grant.pkce, verifier) {
            let (challenge, method) = challenge(pkce.method, verifier);
            query.append_pair("code_challenge", &challenge);
            query.append_pair("code_challenge_method", method);
        }
        for parameter in grant.parameters.iter().filter(|p| p.to.in_auth_request()) {
            query.append_pair(&parameter.name, &parameter.value);
        }
    }
    Ok(url.into())
}

/// The loopback listener of one sign-in. Dropping it closes it.
struct Listener {
    /// On 127.0.0.1, and for `localhost` on ::1 as well where that can be bound: a
    /// browser may resolve `localhost` to either.
    sockets: Vec<TcpListener>,
    /// The only path a callback is accepted on.
    path: String,
}

impl Listener {
    /// Listens on the loopback address at `redirect`'s port, and no other.
    async fn bind(name: &str, redirect: &Redirect) -> Result<Listener, AuthError> {
        let port = redirect.port;
        let v4 = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.map_err(|e| AuthError::PortUnavailable {
            name: name.to_string(),
            port,
            in_use: e.kind() == std::io::ErrorKind::AddrInUse,
            message: if e.kind() == std::io::ErrorKind::AddrInUse {
                "the port is already in use".to_string()
            } else {
                e.to_string()
            },
        })?;
        let mut sockets = vec![v4];
        if redirect.host == "localhost" {
            // Best effort: IPv6 may be off, and 127.0.0.1 is where browsers fall back to.
            sockets.extend(TcpListener::bind((Ipv6Addr::LOCALHOST, port)).await.ok());
        }
        Ok(Listener { sockets, path: redirect.path.clone() })
    }

    /// Waits for the sign-in's callback: the first request on the path that carries
    /// `state`. Gives its authorization code, or the identity provider's error. Every
    /// other request is answered and ignored. The listener is closed on return.
    async fn callback(self, name: &str, state: &str) -> Result<String, AuthError> {
        // Connections are answered side by side: one that sends nothing delays no other.
        let mut connections = FuturesUnordered::new();
        loop {
            let accept = futures_util::future::select_all(self.sockets.iter().map(|socket| Box::pin(socket.accept())));
            tokio::select! {
                (accepted, ..) = accept => {
                    if let Ok((stream, _)) = accepted {
                        connections.push(answer(stream, &self.path, name, state));
                    }
                }
                Some(outcome) = connections.next(), if !connections.is_empty() => {
                    if let Some(callback) = outcome {
                        return callback;
                    }
                }
            }
        }
    }
}

/// Reads the request on `stream` and answers it with a short page. `Some` when it was
/// the sign-in's callback (on `path`, with `state`): its code, or the error it carried.
async fn answer(mut stream: TcpStream, path: &str, name: &str, state: &str) -> Option<Result<String, AuthError>> {
    let target = tokio::time::timeout(REQUEST_TIMEOUT, request_target(&mut stream)).await.ok().flatten();
    let (page, outcome) = match target {
        None => (Page::new(400, "Bad request", "HttpDesk didn't understand this request."), None),
        Some(target) => read_callback(&target, path, name, state),
    };
    let _ = stream.write_all(page.response().as_bytes()).await;
    let _ = stream.shutdown().await;
    outcome
}

/// The target of the GET request on `stream` (its path and query); `None` for anything else.
async fn request_target(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut chunk = [0u8; 1024];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 || head.len() + read > MAX_REQUEST {
            return None;
        }
        head.extend_from_slice(&chunk[..read]);
    }
    let head = String::from_utf8_lossy(&head);
    let mut request_line = head.lines().next()?.split(' ');
    match (request_line.next()?, request_line.next()?) {
        ("GET", target) => Some(target.to_string()),
        _ => None,
    }
}

/// What a GET for `target` is to the sign-in waiting on `path` with `state`: the page
/// to answer with, and the callback's outcome if it is the callback.
fn read_callback(target: &str, path: &str, name: &str, state: &str) -> (Page, Option<Result<String, AuthError>>) {
    let (asked_path, query) = target.split_once('?').unwrap_or((target, ""));
    if asked_path != path {
        return (Page::new(404, "Not found", "This isn't the address HttpDesk is waiting for a sign-in on."), None);
    }
    let mut parameters: HashMap<String, String> = url::form_urlencoded::parse(query.as_bytes()).into_owned().collect();
    if parameters.get("state").map(String::as_str) != Some(state) {
        let text = "This isn't the sign-in HttpDesk is waiting for. Start again from HttpDesk.";
        return (Page::new(400, "Sign-in not accepted", text), None);
    }
    if let Some(error) = parameters.remove("error") {
        let description = parameters.remove("error_description").filter(|d| !d.trim().is_empty());
        let text = format!(
            "The identity provider answered: {error}{}. Return to HttpDesk to see what to do.",
            description.as_deref().map(|d| format!(" ({d})")).unwrap_or_default()
        );
        let refused = AuthError::SignInRefused { name: name.to_string(), error, description };
        return (Page::new(200, "Sign-in failed", &text), Some(Err(refused)));
    }
    match parameters.remove("code").filter(|code| !code.is_empty()) {
        Some(code) => (Page::new(200, "Signed in", "You can close this tab and return to HttpDesk."), Some(Ok(code))),
        None => {
            let error = "the redirect carried no authorization code".to_string();
            let refused = AuthError::SignInRefused { name: name.to_string(), error, description: None };
            let text = "The redirect carried no authorization code. Return to HttpDesk to see what to do.";
            (Page::new(400, "Sign-in failed", text), Some(Err(refused)))
        }
    }
}

/// A short page for the browser tab the redirect lands in.
struct Page {
    status: u16,
    heading: String,
    text: String,
}

impl Page {
    fn new(status: u16, heading: &str, text: &str) -> Page {
        Page { status, heading: heading.to_string(), text: text.to_string() }
    }

    /// The whole HTTP response. The text may quote the identity provider, so it is
    /// escaped, nothing may run or load in the page, and it isn't kept by the browser.
    fn response(&self) -> String {
        let (heading, text) = (escape(&self.heading), escape(&self.text));
        let body = format!(
            "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>{heading} · HttpDesk</title></head>\
             <body style=\"font-family: system-ui, sans-serif; margin: 3rem auto; max-width: 32rem\">\
             <h1>{heading}</h1><p>{text}</p></body></html>"
        );
        let reason = if self.status == 200 { "OK" } else { "Error" };
        format!(
            "HTTP/1.1 {} {reason}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\n\
             cache-control: no-store\r\ncontent-security-policy: default-src 'none'; style-src 'unsafe-inline'\r\n\
             referrer-policy: no-referrer\r\nconnection: close\r\n\r\n{body}",
            self.status,
            body.len()
        )
    }
}

/// `text` safe to put in HTML.
fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

/// `duration` as a sign-in's error says it: whole minutes, or seconds under one.
pub(super) fn duration_text(duration: Duration) -> String {
    let plural = |n: u64, unit: &str| format!("{n} {unit}{}", if n == 1 { "" } else { "s" });
    match duration.as_secs() {
        seconds if seconds >= 60 => plural(seconds / 60, "minute"),
        seconds => plural(seconds.max(1), "second"),
    }
}
