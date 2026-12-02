//! Refresh tokens and ID tokens of the authorization code grant (#274): `.http` text
//! using `{{$auth.token("name")}}` or `{{$auth.idToken("name")}}`, sent the way every
//! send goes (`send::send`, `run::run`) with a real Session, against a mock server
//! playing the API and the identity provider, with the stand-in browser of
//! `oauth_sign_in.rs`. Observed as how often the browser was opened, what the identity
//! provider and the API received, the response or error the send gives, and what
//! History and the Session's latest token request show.

mod oauth;

use std::sync::Arc;

use httpdesk_core::auth::AuthHost;
use httpdesk_core::exec::ExecError;
use httpdesk_core::history::{self, Finished};
use httpdesk_core::run::{self, Cancel, Reason, RunOptions};
use httpdesk_core::send::{self, Attempt, Outgoing, SendContext};
use httpdesk_core::session::Session;
use oauth::*;
use serde_json::{json, Value};
use wiremock::matchers::{body_string_contains, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A token response for `access` that is inside the expiry margin as soon as it is
/// given, so the next send finds it expired.
fn expired(access: &str) -> Value {
    expiring(access, 1)
}

/// `response` with a refresh token.
fn refreshable(response: Value, refresh_token: &str) -> Value {
    with_key(response, "refresh_token", json!(refresh_token))
}

/// `response` with an ID token.
fn with_id_token(response: Value, id_token: &str) -> Value {
    with_key(response, "id_token", json!(id_token))
}

/// A request to `server`'s API at `path` whose Bearer token is `reference` of `api`.
fn bearer(server: &MockServer, path: &str, member: &str) -> String {
    format!("GET {}{path}\nAuthorization: Bearer {{{{$auth.{member}(\"api\")}}}}\n", server.uri())
}

/// A send's error as the UI gets it: `{ kind, message, details }`.
fn shown(error: &ExecError) -> Value {
    serde_json::to_value(error).unwrap()
}

/// An identity provider that signs the user in and answers its token requests with
/// `responses` in order, a workspace whose `dev` environment has an authorization-code
/// configuration `api` for it, a Session and a stand-in browser.
struct SignedIn {
    server: MockServer,
    port: u16,
    ws: Workspace,
    session: Arc<Session>,
    browser: Browser,
}

impl SignedIn {
    async fn with(responses: &[Value], configuration: impl FnOnce(Value) -> Value) -> SignedIn {
        let server = sign_in_server(responses).await;
        Self::at(server, configuration)
    }

    /// Like [`Self::with`], for a `server` the test mounted itself.
    fn at(server: MockServer, configuration: impl FnOnce(Value) -> Value) -> SignedIn {
        let port = free_port();
        let ws = Workspace::new();
        let configuration = configuration(authorization_code(&server.uri(), port));
        ws.public_env("", json!({ "dev": with_auth("api", configuration) }));
        SignedIn { server, port, ws, session: Arc::new(Session::default()), browser: Browser::default() }
    }

    /// A send context whose browser's user signs in at once.
    fn ctx(&self) -> SendContext {
        self.ctx_with(self.browser.signing_in())
    }

    fn ctx_with(&self, host: AuthHost) -> SendContext {
        signing_in(self.ws.root(), Some("dev"), &self.session, host)
    }

    /// Sends a request to the API at `path` with `$auth.token("api")` as its Bearer token.
    async fn send(&self, path: &str) -> Result<u16, ExecError> {
        self.send_with(&self.ctx(), path, "token").await
    }

    async fn send_with(&self, ctx: &SendContext, path: &str, member: &str) -> Result<u16, ExecError> {
        let sent = send_one(ctx, &self.ws.file("a.http"), &bearer(&self.server, path, member), 0).await?;
        Ok(sent.response.status)
    }

    /// The `Authorization` headers the API at `at` was sent, in order.
    async fn authorizations(&self, at: &str) -> Vec<String> {
        received(&self.server, at).await.iter().map(|r| header(r, "authorization").unwrap_or_default()).collect()
    }

    /// The `grant_type` of each token request the identity provider received, in order.
    async fn grants(&self) -> Vec<String> {
        token_requests(&self.server).await.iter().map(|r| form_field(r, "grant_type").unwrap_or_default()).collect()
    }

    /// The latest token request the Session keeps for `api`, as the user is shown it.
    fn last_request(&self) -> String {
        let key = httpdesk_core::auth::configurations(self.ws.root(), self.ws.root(), "dev").key("api");
        serde_json::to_string(&self.session.acquired_tokens().last_request(&key).unwrap()).unwrap()
    }
}

/// A mock server whose identity provider signs the user in, answers a code exchange
/// with `signed_in`, and answers a refresh with `status` and `refreshed`. Everything
/// else is the API.
async fn refreshing_server(signed_in: &[Value], status: u16, refreshed: Value) -> MockServer {
    let server = MockServer::start().await;
    authorize(&server, |asked| format!("code=the-code&state={}", asked["state"])).await;
    Mock::given(method("POST"))
        .and(path(TOKEN_PATH))
        .and(body_string_contains("grant_type=refresh_token"))
        .respond_with(ResponseTemplate::new(status).set_body_json(refreshed))
        .mount(&server)
        .await;
    provider(&server, signed_in).await;
    Mock::given(wiremock::matchers::any()).respond_with(ResponseTemplate::new(200)).mount(&server).await;
    server
}

#[tokio::test]
async fn an_expired_access_token_is_replaced_using_the_refresh_token_without_opening_the_browser() {
    let s = SignedIn::with(&[refreshable(expired("tok-1"), "refresh-1"), token("tok-2")], |c| c).await;
    assert_eq!(s.send("/me").await.unwrap(), 200);

    assert_eq!(s.send("/me").await.unwrap(), 200);

    assert_eq!(s.authorizations("/me").await, ["Bearer tok-1", "Bearer tok-2"]);
    assert_eq!(s.browser.opened().len(), 1, "the user signed in once");
    // RFC 6749 §6: the refresh token, and nothing of the sign-in.
    let requests = token_requests(&s.server).await;
    assert_eq!(s.grants().await, ["authorization_code", "refresh_token"]);
    let refresh = &requests[1];
    assert_eq!(form_field(refresh, "refresh_token").as_deref(), Some("refresh-1"));
    assert_eq!(form_field(refresh, "code"), None);
    assert_eq!(form_field(refresh, "redirect_uri"), None);
    // The refreshed token says nothing of expiry: it is reused from here on.
    assert_eq!(s.send("/me").await.unwrap(), 200);
    assert_eq!(token_requests(&s.server).await.len(), 2);
    assert!(!listening(s.port));
}

#[tokio::test]
async fn a_refresh_the_identity_provider_refuses_means_signing_in_again_and_the_spent_token_is_not_tried_twice() {
    let signed_in = [refreshable(expired("tok-1"), "refresh-1"), expired("tok-2"), token("tok-3")];
    let server = refreshing_server(&signed_in, 400, json!({ "error": "invalid_grant" })).await;
    let s = SignedIn::at(server, |c| c);
    s.send("/me").await.unwrap();

    assert_eq!(s.send("/me").await.unwrap(), 200);

    assert_eq!(s.browser.opened().len(), 2, "the user signed in again");
    assert_eq!(s.grants().await, ["authorization_code", "refresh_token", "authorization_code"]);
    assert_eq!(s.authorizations("/me").await, ["Bearer tok-1", "Bearer tok-2"]);
    // The second sign-in gave no refresh token, and the refused one is gone: the
    // next expiry is a sign-in straight away.
    assert_eq!(s.send("/me").await.unwrap(), 200);
    assert_eq!(s.grants().await[3..], ["authorization_code"]);
    assert_eq!(s.browser.opened().len(), 3);
}

#[tokio::test]
async fn a_rotated_refresh_token_replaces_the_held_one_and_one_not_repeated_stays() {
    let s = SignedIn::with(
        &[
            refreshable(expired("tok-1"), "refresh-1"),
            refreshable(expired("tok-2"), "refresh-2"),
            // RFC 6749 §6: a refresh needn't give a new refresh token.
            expired("tok-3"),
            token("tok-4"),
        ],
        |c| c,
    )
    .await;

    for _ in 0..4 {
        assert_eq!(s.send("/me").await.unwrap(), 200);
    }

    let requests = token_requests(&s.server).await;
    let spent: Vec<_> = requests.iter().map(|r| form_field(r, "refresh_token")).collect();
    let refresh = |token: &str| Some(token.to_string());
    assert_eq!(spent, [None, refresh("refresh-1"), refresh("refresh-2"), refresh("refresh-2")]);
    assert_eq!(s.authorizations("/me").await, ["Bearer tok-1", "Bearer tok-2", "Bearer tok-3", "Bearer tok-4"]);
    assert_eq!(s.browser.opened().len(), 1);
}

#[tokio::test]
async fn auth_id_token_yields_the_id_token_and_use_id_token_makes_auth_token_yield_it() {
    let s = SignedIn::with(&[with_id_token(token("tok-1"), "id-1")], |c| c).await;
    let text = format!(
        "GET {}/me\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\nX-Id-Token: {{{{$auth.idToken(\"api\")}}}}\n",
        s.server.uri()
    );
    send_one(&s.ctx(), &s.ws.file("a.http"), &text, 0).await.unwrap();
    let me = received(&s.server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer tok-1"));
    assert_eq!(header(&me, "x-id-token").as_deref(), Some("id-1"));
    assert_eq!(s.browser.opened().len(), 1, "one sign-in gives both");

    let s =
        SignedIn::with(&[with_id_token(token("tok-1"), "id-1")], |c| with_key(c, "Use ID Token", json!(true))).await;
    assert_eq!(s.send("/me").await.unwrap(), 200);
    assert_eq!(s.send_with(&s.ctx(), "/me", "idToken").await.unwrap(), 200);
    assert_eq!(s.authorizations("/me").await, ["Bearer id-1", "Bearer id-1"]);
}

#[tokio::test]
async fn a_refresh_gives_the_new_id_token_or_keeps_the_one_held_when_it_gives_none() {
    let s = SignedIn::with(
        &[
            refreshable(with_id_token(expired("tok-1"), "id-1"), "refresh-1"),
            expired("tok-2"),
            with_id_token(token("tok-3"), "id-3"),
        ],
        |c| c,
    )
    .await;

    for _ in 0..3 {
        assert_eq!(s.send_with(&s.ctx(), "/me", "idToken").await.unwrap(), 200);
    }

    assert_eq!(s.authorizations("/me").await, ["Bearer id-1", "Bearer id-1", "Bearer id-3"]);
    assert_eq!(s.grants().await, ["authorization_code", "refresh_token", "refresh_token"]);
}

#[tokio::test]
async fn an_id_token_the_identity_provider_did_not_return_is_reported_and_blocks_the_send() {
    for (member, use_id_token) in [("idToken", false), ("token", true)] {
        let s = SignedIn::with(&[token("tok-1")], |c| with_key(c, "Use ID Token", json!(use_id_token))).await;

        let error = s.send_with(&s.ctx(), "/me", member).await.expect_err("the send is blocked");

        let shown = shown(&error);
        assert_eq!(shown["kind"], "auth", "{member}");
        assert_eq!(shown["details"], json!({ "name": "api", "reason": "noIdToken" }), "{member}");
        let message = shown["message"].as_str().unwrap();
        assert!(
            message.contains("no ID token for Auth configuration `api`") && message.contains("openid"),
            "{message}"
        );
        assert!(received(&s.server, "/me").await.is_empty(), "nothing went to the API");
        // The access token is held all the same: the other reference needs no second sign-in.
        if !use_id_token {
            assert_eq!(s.send("/me").await.unwrap(), 200);
            assert_eq!(s.browser.opened().len(), 1);
        }
    }
}

/// What the Auth editor is told of `api`'s token (`auth::actions::token_status`), as
/// JSON: `TokenStatus` in `src/lib/types.ts`.
fn status(s: &SignedIn) -> Value {
    use httpdesk_core::auth::actions::{token_status, ConfigurationRef};
    let of = ConfigurationRef { root: Some(s.ws.root()), dir: s.ws.root(), environment: Some("dev"), name: "api" };
    let status = token_status(of, &s.session);
    serde_json::to_value(status).unwrap()
}

#[tokio::test]
async fn the_status_of_an_expired_token_says_that_the_next_send_refreshes_it_while_a_refresh_token_is_held() {
    let responses = [refreshable(expired("tok-1"), "refresh-1"), token("tok-2")];
    let s = SignedIn::with(&responses, |c| c).await;
    let none = json!({ "held": false, "expiresAt": null, "refreshable": false, "acquiredBySend": true });
    assert_eq!(status(&s), none);

    s.send("/me").await.unwrap();

    // Expired, not gone: the refresh token gets the next one without a sign-in.
    assert_eq!(status(&s), json!({ "held": false, "expiresAt": null, "refreshable": true, "acquiredBySend": true }));

    s.send("/me").await.unwrap();

    assert_eq!(status(&s), json!({ "held": true, "expiresAt": null, "refreshable": false, "acquiredBySend": true }));
    // A refresh token belongs to the configuration it came with: once that says
    // something else, there is nothing to refresh with.
    let changed = with_key(authorization_code(&s.server.uri(), s.port), "Scope", json!("other"));
    s.ws.public_env("", json!({ "dev": with_auth("api", changed) }));
    assert_eq!(status(&s), none);
}

#[tokio::test]
async fn the_status_of_an_expired_token_with_no_refresh_token_is_that_none_is_held() {
    let s = SignedIn::with(&[expired("tok-1")], |c| c).await;

    s.send("/me").await.unwrap();

    assert_eq!(status(&s), json!({ "held": false, "expiresAt": null, "refreshable": false, "acquiredBySend": true }));
}

#[tokio::test]
async fn the_status_says_when_a_send_does_not_acquire_the_token() {
    let s = SignedIn::with(&[token("tok-1")], |c| with_key(c, "Acquire Automatically", json!(false))).await;

    assert_eq!(status(&s), json!({ "held": false, "expiresAt": null, "refreshable": false, "acquiredBySend": false }));

    let acquired = serde_json::to_value(acquire_now(&s.ctx(), "api").await.unwrap()).unwrap();

    let held = json!({ "held": true, "expiresAt": null, "refreshable": false, "acquiredBySend": false });
    assert_eq!(acquired, held);
    assert_eq!(status(&s), held);
}

#[tokio::test]
async fn force_acquire_ignores_the_held_access_and_refresh_tokens_and_signs_in_again() {
    let responses =
        [refreshable(token("tok-1"), "refresh-1"), refreshable(expired("tok-2"), "refresh-2"), token("tok-3")];
    let s = SignedIn::with(&responses, |c| c).await;
    s.send("/me").await.unwrap();

    // Over a token that is still valid.
    let status = acquire_now(&s.ctx(), "api").await.unwrap();

    assert!(!status.held, "the new one has expired already: {status:?}");
    assert_eq!(s.browser.opened().len(), 2, "the user signed in again");
    assert_eq!(s.grants().await, ["authorization_code", "authorization_code"]);

    // And over an expired one that could have been refreshed.
    acquire_now(&s.ctx(), "api").await.unwrap();

    assert_eq!(s.browser.opened().len(), 3);
    assert_eq!(s.grants().await, ["authorization_code", "authorization_code", "authorization_code"]);
    assert_eq!(s.send("/me").await.unwrap(), 200);
    assert_eq!(s.authorizations("/me").await, ["Bearer tok-1", "Bearer tok-3"]);
}

#[tokio::test]
async fn a_refresh_is_a_token_request_for_custom_request_parameters_and_a_public_client_sends_only_its_id() {
    let parameters = json!({
        "audience": { "Value": "https://my-audience.com/", "Use": "In Token Request" },
        "prompt": { "Value": "login", "Use": "In Auth Request" },
        "tenant": { "Value": "t1", "Use": "Everywhere" },
        "resource": ["https://my-resource/1", "https://my-resource/2"],
        "plain": "everywhere-by-default"
    });
    let responses = [refreshable(expired("tok-1"), "refresh-1"), token("tok-2")];
    let s = SignedIn::with(&responses, |c| with_key(c, "Custom Request Parameters", parameters)).await;
    s.send("/me").await.unwrap();

    s.send("/me").await.unwrap();

    let refresh = token_requests(&s.server).await.pop().unwrap();
    assert_eq!(form_field(&refresh, "grant_type").as_deref(), Some("refresh_token"));
    let fields = |name: &str| -> Vec<String> {
        form(&refresh).into_iter().filter(|(n, _)| n == name).map(|(_, value)| value).collect()
    };
    let none: [&str; 0] = [];
    assert_eq!(fields("audience"), ["https://my-audience.com/"]);
    assert_eq!(fields("tenant"), ["t1"]);
    assert_eq!(fields("resource"), ["https://my-resource/1", "https://my-resource/2"]);
    assert_eq!(fields("plain"), ["everywhere-by-default"]);
    assert_eq!(fields("prompt"), none, "a parameter of the authorization request only");
    // No `Client Secret`: a public client, which names itself in the body and
    // authenticates with nothing.
    assert_eq!(fields("client_id"), ["my-client"]);
    assert_eq!(fields("client_secret"), none);
    assert_eq!(header(&refresh, "authorization"), None);
}

#[tokio::test]
async fn a_client_with_a_secret_authenticates_its_refresh_where_client_credentials_says() {
    for (placement, in_body) in [("basic", false), ("in body", true)] {
        let responses = [refreshable(expired("tok-1"), "refresh-1"), token("tok-2")];
        let s = SignedIn::with(&responses, |c| {
            with_key(with_key(c, "Client Secret", json!("{{clientSecret}}")), "Client Credentials", json!(placement))
        })
        .await;
        s.ws.private_env("", json!({ "dev": { "clientSecret": "s3cr3t/+=" } }));
        s.send("/me").await.unwrap();

        s.send("/me").await.unwrap();

        let refresh = token_requests(&s.server).await.pop().unwrap();
        assert_eq!(form_field(&refresh, "refresh_token").as_deref(), Some("refresh-1"), "{placement}");
        let credentials = ("my-client".to_string(), "s3cr3t/+=".to_string());
        assert_eq!(basic(&refresh), (!in_body).then(|| credentials.clone()), "{placement}");
        assert_eq!(form_field(&refresh, "client_secret"), in_body.then(|| credentials.1.clone()), "{placement}");
        // The refresh is the latest token request kept, with its credentials masked.
        let record = s.last_request();
        assert!(record.contains("grant_type=refresh_token"), "{record}");
        assert!(!record.contains("refresh-1") && !record.contains("s3cr3t"), "{record}");
    }
}

#[tokio::test]
async fn refresh_and_id_tokens_are_masked_in_history_like_a_secret_and_gone_when_the_session_is_cleared() {
    let signed_in = refreshable(with_id_token(token("tok-1"), "id-token-4Kq8"), "refresh-token-9Zx2");
    let s = SignedIn::with(&[signed_in, token("tok-2")], |c| c).await;
    // A request that carries all three, the refresh token written out by hand.
    let text = format!(
        "POST {}/items?id_token={{{{$auth.idToken(\"api\")}}}}\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\n\nrefresh=refresh-token-9Zx2\n",
        s.server.uri()
    );
    let store_dir = tempfile::tempdir().unwrap();
    let store = history::Store::open(&store_dir.path().join(history::FILE_NAME)).unwrap();

    let attempt = Attempt::for_history();
    let out = outgoing(&s.ws.file("a.http"), &text, 0);
    let pending = history::Pending::begin(Some(s.ws.root()), &out).unwrap();
    let sent = send::send_attempt(&s.ctx(), out, |_| {}, &attempt).await.unwrap();
    store.record(&pending.finish(&attempt, Finished::Sent(&sent)).unwrap()).unwrap();

    let entries = store.list(s.ws.root(), &history::Query::default()).unwrap();
    let entry = store.get(s.ws.root(), entries[0].id).unwrap().unwrap();
    assert_eq!(entry.request.url, format!("{}/items?id_token=••••••••", s.server.uri()));
    assert!(entry.request.headers.contains(&("Authorization".to_string(), "••••••••".to_string())));
    assert_eq!(entry.request.body_preview.as_deref(), Some("refresh=••••••••"));
    drop(store);
    for file in std::fs::read_dir(store_dir.path()).unwrap() {
        let bytes = String::from_utf8_lossy(&std::fs::read(file.unwrap().path()).unwrap()).into_owned();
        // (The refresh token is in the store only as the request's own text, which
        // History keeps as written: this request wrote it out.)
        for held in ["tok-1", "id-token-4Kq8"] {
            assert!(!bytes.contains(held), "the store holds {held}");
        }
    }
    // Nothing that prints the Session prints one either.
    let printed = format!("{:?}", s.session);
    assert!(!printed.contains("4Kq8") && !printed.contains("9Zx2"), "{printed}");

    // Clear session discards all three: the next send signs in, with nothing to refresh by.
    s.session.clear();
    assert!(s.session.acquired_tokens().values().is_empty());
    assert_eq!(s.send("/me").await.unwrap(), 200);
    assert_eq!(s.browser.opened().len(), 2);
    assert_eq!(s.grants().await, ["authorization_code", "authorization_code"]);
}

#[tokio::test]
async fn a_refresh_token_is_not_used_once_the_configuration_says_something_else() {
    let responses = [refreshable(expired("tok-1"), "refresh-1"), token("tok-2")];
    let s = SignedIn::with(&responses, |c| c).await;
    s.send("/me").await.unwrap();

    // Another identity provider's `Token URL` must never be sent this one's refresh token.
    let elsewhere = json!(format!("{}/other", s.server.uri()));
    let moved = with_key(authorization_code(&s.server.uri(), s.port), "Token URL", elsewhere);
    s.ws.public_env("", json!({ "dev": with_auth("api", moved) }));
    let _ = s.send("/me").await;

    assert_eq!(s.browser.opened().len(), 2, "the user signs in for the configuration as it is now");
    let elsewhere = received(&s.server, "/other").await;
    assert_eq!(elsewhere.len(), 1);
    assert_eq!(form_field(&elsewhere[0], "grant_type").as_deref(), Some("authorization_code"));
    assert_eq!(form_field(&elsewhere[0], "refresh_token"), None);
    assert_eq!(s.grants().await, ["authorization_code"]);
}

#[tokio::test]
async fn sends_that_find_the_token_expired_together_share_one_refresh() {
    let server = MockServer::start().await;
    authorize(&server, |asked| format!("code=the-code&state={}", asked["state"])).await;
    // Slow enough for every send to arrive while it is in progress. A second refresh
    // would spend a refresh token the first had rotated.
    Mock::given(method("POST"))
        .and(path(TOKEN_PATH))
        .and(body_string_contains("grant_type=refresh_token"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(refreshable(token("tok-2"), "refresh-2"))
                .set_delay(std::time::Duration::from_millis(300)),
        )
        .mount(&server)
        .await;
    provider(&server, &[refreshable(expired("tok-1"), "refresh-1")]).await;
    Mock::given(wiremock::matchers::any()).respond_with(ResponseTemplate::new(200)).mount(&server).await;
    let s = SignedIn::at(server, |c| c);
    s.send("/me").await.unwrap();

    let ctx = s.ctx();
    let (a, b, c) = tokio::join!(
        s.send_with(&ctx, "/a", "token"),
        s.send_with(&ctx, "/b", "token"),
        s.send_with(&ctx, "/c", "token")
    );

    assert_eq!((a.unwrap(), b.unwrap(), c.unwrap()), (200, 200, 200));
    assert_eq!(s.grants().await, ["authorization_code", "refresh_token"]);
    for at in ["/a", "/b", "/c"] {
        assert_eq!(s.authorizations(at).await, ["Bearer tok-2"], "{at}");
    }
    assert_eq!(s.browser.opened().len(), 1);
}

#[tokio::test]
async fn in_a_run_an_expired_token_is_refreshed_and_a_refused_refresh_is_a_blocked_send() {
    let requests = |s: &SignedIn| {
        Outgoing::all_in(&s.ws.file("a.http"), &httpdesk_core::parse(&bearer(&s.server, "/run", "token")))
    };

    // A Run's sends may not open a browser, but a refresh needs none.
    let s = SignedIn::with(&[refreshable(expired("tok-1"), "refresh-1"), token("tok-2")], |c| c).await;
    s.send("/me").await.unwrap();
    let running = context(s.ws.root(), Some("dev"), &s.session);
    let report = run::run(&running, requests(&s), RunOptions::default(), &Cancel::default(), |_, _| {}).await;
    assert!(report.requests[0].failure.is_none(), "{:?}", report.requests);
    assert_eq!(s.authorizations("/run").await, ["Bearer tok-2"]);
    assert_eq!(s.browser.opened().len(), 1);

    let signed_in = [refreshable(expired("tok-1"), "refresh-1")];
    let server = refreshing_server(&signed_in, 400, json!({ "error": "invalid_grant" })).await;
    let s = SignedIn::at(server, |c| c);
    s.send("/me").await.unwrap();
    let running = context(s.ws.root(), Some("dev"), &s.session);
    let report = run::run(&running, requests(&s), RunOptions::default(), &Cancel::default(), |_, _| {}).await;
    let failure = report.requests[0].failure.clone().expect("the request fails");
    assert_eq!(failure.reason, Reason::Blocked);
    assert!(failure.message.contains("Sign in first"), "{}", failure.message);
    assert!(received(&s.server, "/run").await.is_empty());
    assert_eq!(s.browser.opened().len(), 1);
}

#[tokio::test]
async fn a_sign_in_finished_after_the_session_was_cleared_leaves_no_token_in_it() {
    let signed_in = refreshable(with_id_token(token("tok-1"), "id-1"), "refresh-1");
    let s = SignedIn::with(&[signed_in, token("tok-2")], |c| c).await;
    let (ctx, file, text) = (s.ctx_with(s.browser.idle()), s.ws.file("a.http"), bearer(&s.server, "/me", "token"));
    let sending = tokio::spawn(async move { send_one(&ctx, &file, &text, 0).await.map(|sent| sent.response.status) });
    let opened = s.browser.opened_after(1).await;

    // The user clears the Session, then finishes signing in in the tab still open.
    s.session.clear();
    assert_eq!(get(&redirect_of(&opened[0]).await).await.0, 200);

    let error = sending.await.unwrap().expect_err("the send is blocked");
    let shown = shown(&error);
    assert_eq!(shown["kind"], "auth");
    assert_eq!(shown["details"], json!({ "name": "api", "reason": "sessionCleared" }));
    assert!(shown["message"].as_str().unwrap().contains("Session was cleared"), "{shown}");
    assert!(s.session.acquired_tokens().values().is_empty(), "the cleared Session holds a token");
    let key = httpdesk_core::auth::configurations(s.ws.root(), s.ws.root(), "dev").key("api");
    assert!(!s.session.acquired_tokens().status(&key).held);
    assert!(s.session.acquired_tokens().last_request(&key).is_none());
    assert!(received(&s.server, "/me").await.is_empty(), "nothing went to the API");
    assert!(!listening(s.port));

    // The next send signs in for the Session as it is now.
    assert_eq!(s.send("/me").await.unwrap(), 200);
    assert_eq!(s.browser.opened().len(), 2);
    assert_eq!(s.session.acquired_tokens().values().len(), 3);
}
