//! A send signs the user in with the authorization code grant (ADR-0013, #273): `.http`
//! text using `{{$auth.token("name")}}`, sent the way every send goes (`send::send`,
//! `run::run`) with a real Session, against a mock server playing the API and the
//! identity provider. The browser is a stand-in that asks the identity provider for
//! the authorization URL and follows its redirect to the real loopback listener.
//! Observed as what the browser was asked to open and shown, what the identity
//! provider and the API received, and the response or error the send gives.

mod oauth;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use httpdesk_core::auth::AuthHost;
use httpdesk_core::exec::ExecError;
use httpdesk_core::run::{self, Cancel, Reason, RunOptions};
use httpdesk_core::send::{Outgoing, SendContext};
use httpdesk_core::session::Session;
use oauth::*;
use serde_json::{json, Value};
use sha2::Digest;
use wiremock::matchers::any;
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A workspace whose `dev` environment has `configuration` as Auth configuration `api`.
fn workspace(configuration: Value) -> Workspace {
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", configuration) }));
    ws
}

/// A request to `server`'s API at `path` with configuration `api`'s token as its Bearer token.
fn bearer(server: &MockServer, path: &str) -> String {
    format!("GET {}{path}\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\n", server.uri())
}

/// The `Authorization` headers the API at `at` was sent, in order.
async fn authorizations(server: &MockServer, at: &str) -> Vec<String> {
    let requests = received(server, at).await;
    requests.iter().map(|r| header(r, "authorization").unwrap_or_default()).collect()
}

/// A send's error as the UI gets it: `{ kind, message, details }`.
fn shown(error: &ExecError) -> Value {
    serde_json::to_value(error).unwrap()
}

/// The values of field `name` in token request `r`'s form body, in order.
fn fields(r: &wiremock::Request, name: &str) -> Vec<String> {
    form(r).into_iter().filter(|(n, _)| n == name).map(|(_, value)| value).collect()
}

/// The value of field `name` in token request `r`'s form body.
fn field(r: &wiremock::Request, name: &str) -> Option<String> {
    fields(r, name).pop()
}

/// The S256 code challenge of `verifier` (RFC 7636 §4.2).
fn s256(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()))
}

/// What a signed-in test starts from: an identity provider that signs in and gives
/// `tok-1`, a workspace with `configuration(provider, port)` as `api`, a Session and a
/// stand-in browser.
struct SignIn {
    server: MockServer,
    port: u16,
    ws: Workspace,
    session: Arc<Session>,
    browser: Browser,
}

impl SignIn {
    async fn with(configuration: impl FnOnce(Value) -> Value) -> SignIn {
        let server = sign_in_server(&[token("tok-1")]).await;
        let port = free_port();
        let ws = workspace(configuration(authorization_code(&server.uri(), port)));
        SignIn { server, port, ws, session: Arc::new(Session::default()), browser: Browser::default() }
    }

    /// A send context whose browser's user signs in at once.
    fn ctx(&self) -> SendContext {
        self.ctx_with(self.browser.signing_in())
    }

    fn ctx_with(&self, host: AuthHost) -> SendContext {
        signing_in(self.ws.root(), Some("dev"), &self.session, host)
    }

    /// Sends a request to the API at `path` using configuration `api`'s token.
    async fn send(&self, ctx: &SendContext, path: &str) -> Result<u16, ExecError> {
        let sent = send_one(ctx, &self.ws.file("a.http"), &bearer(&self.server, path), 0).await?;
        Ok(sent.response.status)
    }

    /// [`Self::send`] in a task of its own, for a send that waits on the user.
    fn sending(&self, ctx: &SendContext, path: &str) -> tokio::task::JoinHandle<Result<u16, ExecError>> {
        let (ctx, file, text) = (ctx.clone(), self.ws.file("a.http"), bearer(&self.server, path));
        tokio::spawn(async move { send_one(&ctx, &file, &text, 0).await.map(|sent| sent.response.status) })
    }

    /// The one URL the browser was asked to open, and its query parameters.
    fn asked(&self) -> std::collections::HashMap<String, String> {
        let opened = self.browser.opened();
        assert_eq!(opened.len(), 1, "{opened:?}");
        query(&opened[0])
    }

    /// The error a send gives when the configuration is refused before anything
    /// happens: the browser isn't opened and nothing reaches the identity provider.
    async fn refused(&self) -> Value {
        let error = self.send(&self.ctx(), "/me").await.expect_err("the send is blocked");
        assert!(self.browser.opened().is_empty(), "{:?}", self.browser.opened());
        assert!(self.server.received_requests().await.unwrap().is_empty());
        let shown = shown(&error);
        assert_eq!(shown["kind"], "auth");
        assert_eq!(shown["details"]["name"], "api");
        shown
    }
}

#[tokio::test]
async fn a_send_with_no_acquired_token_signs_in_through_the_browser_and_is_sent_with_the_token() {
    let s = SignIn::with(|c| c).await;

    assert_eq!(s.send(&s.ctx(), "/me").await.unwrap(), 200);

    assert_eq!(authorizations(&s.server, "/me").await, ["Bearer tok-1"]);
    // The browser was sent to the configuration's Auth URL, once.
    let opened = s.browser.opened();
    assert_eq!(opened.len(), 1);
    assert!(opened[0].starts_with(&format!("{}{AUTHORIZE_PATH}?", s.server.uri())), "{}", opened[0]);
    let asked = query(&opened[0]);
    let redirect = format!("http://localhost:{}/callback", s.port);
    assert_eq!(asked["response_type"], "code");
    assert_eq!(asked["client_id"], "my-client");
    assert_eq!(asked["scope"], "read write");
    assert_eq!(asked["redirect_uri"], redirect);
    assert!(asked["state"].len() >= 22, "an unguessable state: {}", asked["state"]);
    assert_eq!(asked["code_challenge_method"], "S256", "PKCE with SHA-256 unless turned off");
    // The code the redirect carried was exchanged at the Token URL, with the verifier
    // of the challenge the browser was sent.
    let requests = token_requests(&s.server).await;
    assert_eq!(requests.len(), 1);
    let request = &requests[0];
    assert_eq!(field(request, "grant_type").as_deref(), Some("authorization_code"));
    assert_eq!(field(request, "code").as_deref(), Some("the-code"));
    assert_eq!(field(request, "redirect_uri"), Some(redirect));
    let verifier = field(request, "code_verifier").expect("a code verifier");
    assert!((43..=128).contains(&verifier.len()), "RFC 7636 §4.1: {verifier}");
    assert_eq!(asked["code_challenge"], s256(&verifier));
    // The tab the user signed in from says where to go next.
    let pages = s.browser.pages_after(1).await;
    assert_eq!(pages[0].0, 200);
    assert!(pages[0].1.contains("return to HttpDesk"), "{}", pages[0].1);
    // Nothing is left listening once the callback has come.
    assert!(!listening(s.port));
}

#[tokio::test]
async fn a_token_acquired_by_signing_in_is_reused_and_an_expired_one_means_signing_in_again() {
    let server = MockServer::start().await;
    authorize(&server, |asked| format!("code=the-code&state={}", asked["state"])).await;
    // The first token lasts; the second is inside the expiry margin as soon as it's given.
    provider(&server, &[token("tok-1"), expiring("tok-2", 1), token("tok-3")]).await;
    Mock::given(any()).respond_with(ResponseTemplate::new(200)).mount(&server).await;
    let ws = workspace(authorization_code(&server.uri(), free_port()));
    let (session, browser) = (Arc::new(Session::default()), Browser::default());
    let ctx = signing_in(ws.root(), Some("dev"), &session, browser.signing_in());
    let file = ws.file("a.http");

    send_one(&ctx, &file, &bearer(&server, "/a"), 0).await.unwrap();
    send_one(&ctx, &file, &bearer(&server, "/a"), 0).await.unwrap();
    assert_eq!(browser.opened().len(), 1, "the second send reuses the token");
    assert_eq!(authorizations(&server, "/a").await, ["Bearer tok-1", "Bearer tok-1"]);

    // A new Session holds no token: the next two sends each sign in, the second
    // because the token the first got has expired.
    let ctx = signing_in(ws.root(), Some("dev"), &Arc::new(Session::default()), browser.signing_in());
    send_one(&ctx, &file, &bearer(&server, "/b"), 0).await.unwrap();
    send_one(&ctx, &file, &bearer(&server, "/b"), 0).await.unwrap();
    assert_eq!(browser.opened().len(), 3);
    assert_eq!(authorizations(&server, "/b").await, ["Bearer tok-2", "Bearer tok-3"]);
}

#[tokio::test]
async fn only_pkce_false_signs_in_without_pkce() {
    let s = SignIn::with(|c| with_key(c, "PKCE", json!(false))).await;

    s.send(&s.ctx(), "/me").await.unwrap();

    let asked = s.asked();
    assert!(!asked.contains_key("code_challenge") && !asked.contains_key("code_challenge_method"), "{asked:?}");
    let request = token_requests(&s.server).await.pop().unwrap();
    assert_eq!(field(&request, "code_verifier"), None);
    assert_eq!(field(&request, "code").as_deref(), Some("the-code"));

    // `true` is what an absent key already means.
    let s = SignIn::with(|c| with_key(c, "PKCE", json!(true))).await;
    s.send(&s.ctx(), "/me").await.unwrap();
    let verifier = field(&token_requests(&s.server).await[0], "code_verifier").unwrap();
    assert_eq!(s.asked()["code_challenge_method"], "S256");
    assert_eq!(s.asked()["code_challenge"], s256(&verifier));
}

#[tokio::test]
async fn the_object_form_of_pkce_chooses_the_method_whatever_its_case_and_may_give_the_verifier() {
    const VERIFIER: &str = "YYLzIBzrXpVaH5KRx86itubKLXHNGnJBPAogEwkhveM";
    // The JetBrains example: the challenge of `plain` is the verifier itself.
    let pkce = json!({ "Code Challenge Method": "Plain", "Code Verifier": VERIFIER });
    let s = SignIn::with(|c| with_key(c, "PKCE", pkce)).await;
    s.send(&s.ctx(), "/me").await.unwrap();
    assert_eq!(s.asked()["code_challenge_method"], "plain");
    assert_eq!(s.asked()["code_challenge"], VERIFIER);
    assert_eq!(field(&token_requests(&s.server).await[0], "code_verifier").as_deref(), Some(VERIFIER));

    // SHA-256 under either of its names, with the verifier generated when none is given.
    for method in ["SHA-256", "sha-256", "S256", "s256"] {
        let s = SignIn::with(|c| with_key(c, "PKCE", json!({ "Code Challenge Method": method }))).await;
        s.send(&s.ctx(), "/me").await.unwrap();
        let verifier = field(&token_requests(&s.server).await[0], "code_verifier").unwrap();
        assert_ne!(verifier, VERIFIER);
        assert_eq!(s.asked()["code_challenge_method"], "S256", "{method}");
        assert_eq!(s.asked()["code_challenge"], s256(&verifier), "{method}");
    }

    // A missing method means SHA-256, of the verifier given.
    let s = SignIn::with(|c| with_key(c, "PKCE", json!({ "Code Verifier": VERIFIER }))).await;
    s.send(&s.ctx(), "/me").await.unwrap();
    assert_eq!(s.asked()["code_challenge_method"], "S256");
    // RFC 7636 appendix B's worked example is of another verifier; this one's
    // challenge was computed with `openssl dgst -sha256 -binary | basenc --base64url`.
    assert_eq!(s.asked()["code_challenge"], "WkcEIBWB6pPzHzynVznhzWRrcJPQR4GvgXHfotYcPc8");
    assert_eq!(field(&token_requests(&s.server).await[0], "code_verifier").as_deref(), Some(VERIFIER));
}

#[tokio::test]
async fn a_pkce_method_httpdesk_does_not_know_is_reported_and_nobody_is_signed_in() {
    let s = SignIn::with(|c| with_key(c, "PKCE", json!({ "Code Challenge Method": "MD5" }))).await;

    let shown = s.refused().await;

    assert_eq!(shown["details"]["reason"], "unsupportedValue");
    assert_eq!(shown["details"]["value"], "MD5");
    let message = shown["message"].as_str().unwrap();
    assert!(message.contains("Code Challenge Method") && message.contains("\"SHA-256\""), "{message}");
}

#[tokio::test]
async fn a_configuration_with_no_client_secret_signs_in_as_a_public_client_whatever_client_credentials_says() {
    for placement in [None, Some("basic"), Some("none")] {
        let s = SignIn::with(|c| match placement {
            Some(placement) => with_key(c, "Client Credentials", json!(placement)),
            None => c,
        })
        .await;

        s.send(&s.ctx(), "/me").await.unwrap();

        let request = token_requests(&s.server).await.pop().unwrap();
        assert_eq!(field(&request, "client_id").as_deref(), Some("my-client"), "{placement:?}");
        assert_eq!(header(&request, "authorization"), None, "{placement:?}");
        assert_eq!(field(&request, "client_secret"), None, "{placement:?}");
    }
}

#[tokio::test]
async fn a_configuration_with_a_client_secret_authenticates_the_token_request_with_it() {
    let s = SignIn::with(|c| with_key(c, "Client Secret", json!("{{clientSecret}}"))).await;
    s.ws.private_env("", json!({ "dev": { "clientSecret": "s3cr3t/+=" } }));

    s.send(&s.ctx(), "/me").await.unwrap();

    let request = token_requests(&s.server).await.pop().unwrap();
    assert_eq!(basic(&request), Some(("my-client".to_string(), "s3cr3t/+=".to_string())));
    assert_eq!(field(&request, "client_secret"), None);
    // The latest token request is kept with the secret, the code and the verifier masked.
    let key = httpdesk_core::auth::configurations(s.ws.root(), s.ws.root(), "dev").key("api");
    let record = serde_json::to_string(&s.session.acquired_tokens().last_request(&key).unwrap().request).unwrap();
    assert!(record.contains("grant_type=authorization_code"), "{record}");
    let verifier = field(&request, "code_verifier").unwrap();
    assert!(!record.contains("the-code") && !record.contains(&verifier) && !record.contains("Basic "), "{record}");
}

#[tokio::test]
async fn a_callback_on_another_path_or_without_the_right_state_is_rejected_and_exactly_one_is_accepted() {
    let s = SignIn::with(|c| c).await;
    let sending = s.sending(&s.ctx_with(s.browser.idle()), "/me");
    let opened = s.browser.opened_after(1).await;
    // What the identity provider would send the browser to.
    let genuine = redirect_of(&opened[0]).await;
    let state = query(&genuine)["state"].clone();
    let callback = format!("http://localhost:{}/callback", s.port);

    let wrong_state = get(&genuine.replace(&state, "not-the-state")).await;
    let no_state = get(&format!("{callback}?code=the-code")).await;
    let other_path = get(&genuine.replace("/callback", "/elsewhere")).await;

    assert_eq!((wrong_state.0, no_state.0, other_path.0), (400, 400, 404));
    assert!(wrong_state.1.contains("the sign-in HttpDesk is waiting for"), "{}", wrong_state.1);
    // None of them was taken for the callback: nothing was exchanged, and the send still waits.
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(token_requests(&s.server).await.is_empty());
    assert!(!sending.is_finished());

    // The genuine one is accepted, and then there is nothing to accept another.
    assert_eq!(get(&genuine).await.0, 200);
    assert_eq!(sending.await.unwrap().unwrap(), 200);
    assert_eq!(get(&genuine).await.0, 0, "the listener is closed");
    assert_eq!(token_requests(&s.server).await.len(), 1);
    assert_eq!(authorizations(&s.server, "/me").await, ["Bearer tok-1"]);
}

#[tokio::test]
async fn a_waiting_send_says_which_host_it_waits_on_and_cancelling_it_closes_the_listener() {
    let s = SignIn::with(|c| c).await;
    let waits = Arc::new(Mutex::new(Vec::new()));
    let seen = waits.clone();
    let host = AuthHost {
        on_sign_in: Some(Arc::new(move |host: Option<&str>| seen.lock().unwrap().push(host.map(str::to_string)))),
        ..s.browser.idle()
    };

    let sending = s.sending(&s.ctx_with(host), "/me");
    s.browser.opened_after(1).await;

    // The identity provider's host, as in the Auth URL.
    let provider = s.server.uri().trim_start_matches("http://").to_string();
    assert_eq!(*waits.lock().unwrap(), [Some(provider)]);
    assert!(listening(s.port));

    // Cancelling a send drops it.
    sending.abort();
    assert!(sending.await.unwrap_err().is_cancelled());

    assert!(!listening(s.port), "the listener is closed");
    assert_eq!(waits.lock().unwrap().last(), Some(&None), "and the send no longer waits");
    assert!(token_requests(&s.server).await.is_empty());
    assert!(received(&s.server, "/me").await.is_empty());
}

#[tokio::test]
async fn a_sign_in_nobody_finishes_times_out_with_a_clear_error_and_closes_the_listener() {
    let s = SignIn::with(|c| c).await;
    let host = AuthHost { sign_in_timeout: Duration::from_millis(150), ..s.browser.idle() };

    let error = s.send(&s.ctx_with(host), "/me").await.err().unwrap();

    let shown = shown(&error);
    assert_eq!(shown["kind"], "auth");
    assert_eq!(shown["details"]["reason"], "signInTimedOut");
    let message = shown["message"].as_str().unwrap();
    assert!(message.contains("wasn't finished within") && message.contains("`api`"), "{message}");
    assert_eq!(s.browser.opened().len(), 1);
    assert!(!listening(s.port));
    assert!(received(&s.server, "/me").await.is_empty());
    // Five minutes unless the host says otherwise.
    assert_eq!(AuthHost::default().sign_in_timeout, Duration::from_secs(300));
}

#[tokio::test]
async fn sends_that_need_the_same_configuration_during_a_sign_in_wait_on_it_and_one_tab_is_opened() {
    let s = SignIn::with(|c| c).await;
    let ctx = s.ctx_with(s.browser.idle());
    let first = s.sending(&ctx, "/a");
    let opened = s.browser.opened_after(1).await;
    let second = s.sending(&ctx, "/b");
    let third = s.sending(&ctx, "/c");
    // Long enough for the other two to reach the sign-in.
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!first.is_finished() && !second.is_finished() && !third.is_finished());

    // The first to wait gives up: the sign-in goes on for the others.
    first.abort();
    assert!(first.await.unwrap_err().is_cancelled());
    assert_eq!(get(&redirect_of(&opened[0]).await).await.0, 200);

    assert_eq!(second.await.unwrap().unwrap(), 200);
    assert_eq!(third.await.unwrap().unwrap(), 200);
    assert_eq!(s.browser.opened().len(), 1, "one tab");
    assert_eq!(token_requests(&s.server).await.len(), 1);
    assert_eq!(authorizations(&s.server, "/b").await, ["Bearer tok-1"]);
    assert_eq!(authorizations(&s.server, "/c").await, ["Bearer tok-1"]);
    assert!(received(&s.server, "/a").await.is_empty());
}

#[tokio::test]
async fn a_redirect_url_that_is_not_a_loopback_address_with_a_port_is_refused_saying_why() {
    let not_loopback = [
        "https://app.example.com/callback",
        "http://example.com:8765/callback",
        "https://localhost:8765/callback",
        "http://localhost/callback",
        "http://[::1]:8765/callback",
        "com.example.app:/callback",
        "/callback",
    ];
    for url in not_loopback {
        let s = SignIn::with(|c| with_key(c, "Redirect URL", json!(url))).await;

        let shown = s.refused().await;

        assert_eq!(shown["details"]["reason"], "redirectNotLoopback", "{url}");
        assert_eq!(shown["details"]["url"], url);
        let message = shown["message"].as_str().unwrap();
        assert!(message.contains(url) && message.contains("Rider"), "{message}");
        assert!(
            message.contains("http://localhost:port/…") && message.contains("http://127.0.0.1:port/…"),
            "{message}"
        );
    }
}

#[tokio::test]
async fn a_redirect_url_on_127_0_0_1_signs_in_and_a_missing_one_is_refused_naming_the_key() {
    let port = free_port();
    let redirect = format!("http://127.0.0.1:{port}/oauth/done");
    let s = SignIn::with(|c| with_key(c, "Redirect URL", json!(redirect))).await;
    assert_eq!(s.send(&s.ctx(), "/me").await.unwrap(), 200);
    assert_eq!(s.asked()["redirect_uri"], redirect);
    assert_eq!(field(&token_requests(&s.server).await[0], "redirect_uri"), Some(redirect));

    let s = SignIn::with(|mut c| {
        c.as_object_mut().unwrap().remove("Redirect URL");
        c
    })
    .await;
    let shown = s.refused().await;
    assert_eq!(shown["details"]["reason"], "missingKey");
    assert_eq!(shown["details"]["key"], "Redirect URL");
}

#[tokio::test]
async fn a_redirect_port_already_in_use_fails_with_that_reason_and_no_other_port_is_tried() {
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = taken.local_addr().unwrap().port();
    let redirect = format!("http://localhost:{port}/callback");
    let s = SignIn::with(|c| with_key(c, "Redirect URL", json!(redirect))).await;

    // The browser is never opened: no redirect could be received anywhere else.
    let shown = s.refused().await;

    assert_eq!(shown["details"]["reason"], "portUnavailable");
    assert_eq!(shown["details"]["port"], port);
    assert_eq!(shown["details"]["inUse"], true);
    let message = shown["message"].as_str().unwrap();
    assert!(message.contains(&format!("port {port}")) && message.contains("already in use"), "{message}");
}

#[tokio::test]
async fn a_provider_error_in_the_callback_is_the_sends_error_and_the_tab_says_the_sign_in_failed() {
    let server = MockServer::start().await;
    authorize(&server, |asked| {
        format!("error=access_denied&error_description=The+user+said+%3Cb%3Eno%3C%2Fb%3E&state={}", asked["state"])
    })
    .await;
    Mock::given(any()).respond_with(ResponseTemplate::new(200)).mount(&server).await;
    let port = free_port();
    let ws = workspace(authorization_code(&server.uri(), port));
    let (session, browser) = (Arc::new(Session::default()), Browser::default());
    let ctx = signing_in(ws.root(), Some("dev"), &session, browser.signing_in());

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

    let shown = shown(&error);
    assert_eq!(shown["kind"], "auth");
    assert_eq!(shown["details"]["reason"], "signInRefused");
    assert_eq!(shown["details"]["error"], "access_denied");
    assert_eq!(shown["details"]["description"], "The user said <b>no</b>");
    let message = shown["message"].as_str().unwrap();
    assert!(message.contains("access_denied") && message.contains("The user said <b>no</b>"), "{message}");
    // The tab says so too, with the identity provider's words as text, not as markup.
    let pages = browser.pages_after(1).await;
    assert!(pages[0].1.contains("Sign-in failed") && pages[0].1.contains("access_denied"), "{}", pages[0].1);
    assert!(pages[0].1.contains("&lt;b&gt;no&lt;/b&gt;") && !pages[0].1.contains("<b>no"), "{}", pages[0].1);
    assert!(token_requests(&server).await.is_empty());
    assert!(received(&server, "/me").await.is_empty());
    assert!(!listening(port));
}

#[tokio::test]
async fn custom_request_parameters_go_to_the_authorization_request_the_token_request_or_both_by_their_use() {
    let parameters = json!({
        "audience": { "Value": "https://my-audience.com/", "Use": "In Token Request" },
        "prompt": { "Value": "login", "Use": "in auth request" },
        "tenant": { "Value": "t1", "Use": "Everywhere" },
        "resource": ["https://my-resource/1", "https://my-resource/2"],
        "my-custom-parameter": "my-custom-value"
    });
    let s = SignIn::with(|c| with_key(c, "Custom Request Parameters", parameters)).await;

    s.send(&s.ctx(), "/me").await.unwrap();

    let opened = url::Url::parse(&s.browser.opened()[0]).unwrap();
    let in_auth = |name: &str| -> Vec<String> {
        opened.query_pairs().filter(|(n, _)| n == name).map(|(_, value)| value.into_owned()).collect()
    };
    let request = token_requests(&s.server).await.pop().unwrap();
    let none: [&str; 0] = [];
    assert_eq!(in_auth("audience"), none);
    assert_eq!(fields(&request, "audience"), ["https://my-audience.com/"]);
    assert_eq!(in_auth("prompt"), ["login"]);
    assert_eq!(fields(&request, "prompt"), none);
    assert_eq!(in_auth("tenant"), ["t1"]);
    assert_eq!(fields(&request, "tenant"), ["t1"]);
    // An array goes once per element.
    assert_eq!(in_auth("resource"), ["https://my-resource/1", "https://my-resource/2"]);
    assert_eq!(fields(&request, "resource"), ["https://my-resource/1", "https://my-resource/2"]);
    assert_eq!(in_auth("my-custom-parameter"), ["my-custom-value"]);
    assert_eq!(fields(&request, "my-custom-parameter"), ["my-custom-value"]);

    // A `Use` that is none of the three is reported rather than guessed at.
    let odd = json!({ "audience": { "Value": "x", "Use": "Sometimes" } });
    let s = SignIn::with(|c| with_key(c, "Custom Request Parameters", odd)).await;
    let shown = s.refused().await;
    assert_eq!(shown["details"]["reason"], "unsupportedValue");
    assert_eq!(shown["details"]["value"], "Sometimes");
}

#[tokio::test]
async fn in_a_run_a_request_that_needs_a_sign_in_is_a_blocked_send_and_a_token_already_acquired_is_used() {
    let s = SignIn::with(|c| c).await;
    let requests = || Outgoing::all_in(&s.ws.file("a.http"), &httpdesk_core::parse(&bearer(&s.server, "/run")));
    // A Run's sends may not open a browser.
    let running = context(s.ws.root(), Some("dev"), &s.session);

    let report = run::run(&running, requests(), RunOptions::default(), &Cancel::default(), |_, _| {}).await;

    let failure = report.requests[0].failure.clone().expect("the request fails");
    assert_eq!(failure.reason, Reason::Blocked);
    assert!(failure.message.contains("`api`") && failure.message.contains("Sign in first"), "{}", failure.message);
    assert!(s.browser.opened().is_empty());
    assert!(s.server.received_requests().await.unwrap().is_empty());
    assert!(!listening(s.port));

    // Once the user has signed in by sending a request, the Run uses that token.
    s.send(&s.ctx(), "/me").await.unwrap();
    let report = run::run(&running, requests(), RunOptions::default(), &Cancel::default(), |_, _| {}).await;

    assert!(report.requests[0].failure.is_none(), "{:?}", report.requests);
    assert_eq!(authorizations(&s.server, "/run").await, ["Bearer tok-1"]);
    assert_eq!(s.browser.opened().len(), 1);
    assert_eq!(token_requests(&s.server).await.len(), 1);
}

#[tokio::test]
async fn client_credentials_places_a_confidential_clients_id_and_secret_in_the_code_exchange_too() {
    for (placement, in_body) in [("in body", true), ("none", false)] {
        let s = SignIn::with(|c| {
            with_key(with_key(c, "Client Secret", json!("{{clientSecret}}")), "Client Credentials", json!(placement))
        })
        .await;
        s.ws.private_env("", json!({ "dev": { "clientSecret": "s3cr3t/+=" } }));

        s.send(&s.ctx(), "/me").await.unwrap();

        let request = token_requests(&s.server).await.pop().unwrap();
        assert_eq!(header(&request, "authorization"), None, "{placement}");
        assert_eq!(field(&request, "client_id"), in_body.then(|| "my-client".to_string()), "{placement}");
        assert_eq!(field(&request, "client_secret"), in_body.then(|| "s3cr3t/+=".to_string()), "{placement}");
        assert_eq!(field(&request, "code").as_deref(), Some("the-code"), "{placement}");
        let key = httpdesk_core::auth::configurations(s.ws.root(), s.ws.root(), "dev").key("api");
        let record = serde_json::to_string(&s.session.acquired_tokens().last_request(&key).unwrap().request).unwrap();
        assert!(!record.contains("s3cr3t"), "{record}");
    }
}
