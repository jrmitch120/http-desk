//! A send acquires a client-credentials token (ADR-0014, #267): `.http` text using
//! `{{$auth.token("name")}}`, sent the way every send goes (`send::send`, `run::run`)
//! with a real Session, against a mock server playing both the API and the identity
//! provider. Observed as what the two received, the response or error the send gives,
//! and what History and a Run's export would store.

mod oauth;

use std::sync::Arc;

use httpdesk_core::exec::{self, ExecError};
use httpdesk_core::history::{self, Finished};
use httpdesk_core::run::{self, export, Cancel, RunOptions};
use httpdesk_core::send::{self, Attempt, Outgoing, Scripts};
use httpdesk_core::session::Session;
use httpdesk_core::vars::{MASK, SECRET_MARKS};
use oauth::*;
use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const SECRET: &str = "s3cr3t/+=";

/// A workspace whose `dev` environment has Auth configuration `api` (client
/// credentials against `server`) and the client secret as a Secret.
fn workspace(server: &MockServer) -> Workspace {
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials(&server.uri())) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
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

#[tokio::test]
async fn a_request_using_auth_token_is_sent_with_the_token_its_configurations_token_url_returned() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let sent = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

    assert_eq!(sent.response.status, 200);
    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer tok-1"));
    let requests = token_requests(&server).await;
    assert_eq!(requests.len(), 1);
    let request = &requests[0];
    assert_eq!(request.method.as_str(), "POST");
    assert_eq!(
        basic(request),
        Some(("my-client".to_string(), SECRET.to_string())),
        "the Secret, from the private file"
    );
    assert_eq!(header(request, "content-type").as_deref(), Some("application/x-www-form-urlencoded"));
    assert_eq!(
        form(request),
        [("grant_type".to_string(), "client_credentials".to_string()), ("scope".to_string(), "read write".to_string())]
    );
    assert!(sent.response.warnings.is_empty(), "{:?}", sent.response.warnings);
}

#[tokio::test]
async fn a_configuration_comes_from_the_nearest_shared_file_that_defines_the_environment_for_the_requests_folder() {
    let (root_idp, orders_idp) = (server(&[token("root-tok")]).await, server(&[token("orders-tok")]).await);
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials(&root_idp.uri())) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }))
        // Nearer to the requests of `orders/`: it supplies `dev` whole, its configurations included.
        .public_env("orders", json!({ "dev": with_auth("api", client_credentials(&orders_idp.uri())) }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let api = &root_idp;

    send_one(&ctx, &ws.file("orders/deep/a.http"), &bearer(api, "/orders"), 0).await.unwrap();
    send_one(&ctx, &ws.file("users/a.http"), &bearer(api, "/users"), 0).await.unwrap();
    send_one(&ctx, &ws.file("orders/b.http"), &bearer(api, "/orders"), 0).await.unwrap();

    // Each file's own token: the same name in another folder's file is another configuration.
    assert_eq!(authorizations(api, "/orders").await, ["Bearer orders-tok", "Bearer orders-tok"]);
    assert_eq!(authorizations(api, "/users").await, ["Bearer root-tok"]);
    assert_eq!(token_requests(&orders_idp).await.len(), 1);
    assert_eq!(token_requests(&root_idp).await.len(), 1);
}

#[tokio::test]
async fn a_configuration_in_shared_or_in_the_private_file_is_not_read() {
    let server = server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    ws.public_env("", json!({ "$shared": with_auth("api", client_credentials(&server.uri())), "dev": {} }))
        .private_env("", json!({ "dev": with_auth("api", client_credentials(&server.uri())) }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

    assert_eq!(shown(&error)["details"]["reason"], "noConfiguration", "{error}");
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn variables_in_a_configuration_resolve_from_the_requests_environment() {
    let server = server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    let configuration = json!({
        "Type": "OAuth2",
        "Grant Type": "Client Credentials",
        "Token URL": "{{idp}}/token",
        "Client ID": "{{clientId}}",
        "Client Secret": "{{clientSecret}}",
        "Scope": "{{scope}}"
    });
    ws.public_env("", json!({ "$shared": { "scope": "orders:read" }, "dev": with_auth("api", configuration) }))
        .private_env("", json!({ "dev": { "idp": server.uri(), "clientId": "from-env", "clientSecret": SECRET } }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    // A File variable of the same name doesn't reach a configuration: it belongs to the environment.
    let text = format!("@clientId = from-file\n{}", bearer(&server, "/me"));

    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();

    let request = token_requests(&server).await.pop().unwrap();
    assert_eq!(basic(&request), Some(("from-env".to_string(), SECRET.to_string())));
    assert_eq!(form(&request)[1], ("scope".to_string(), "orders:read".to_string()));
}

#[tokio::test]
async fn a_configuration_whose_client_secret_variable_is_undefined_sends_nothing_to_the_identity_provider() {
    let server = server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials(&server.uri())) }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

    let error = shown(&error);
    assert_eq!(error["kind"], "auth");
    assert_eq!(error["details"]["reason"], "undefinedVariables");
    assert_eq!(error["details"]["variables"], json!(["clientSecret"]));
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn a_second_send_reuses_the_acquired_token_without_another_token_request() {
    // Once with no `expires_in` (it lasts for the Session), once with a long one.
    for first in [token("tok-1"), expiring("tok-1", 3600)] {
        let server = server(&[first, token("tok-2")]).await;
        let ws = workspace(&server);
        let session = Arc::new(Session::default());
        let ctx = context(ws.root(), Some("dev"), &session);

        send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();
        send_one(&ctx, &ws.file("other/b.http"), &bearer(&server, "/me"), 0).await.unwrap();

        assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1", "Bearer tok-1"]);
        assert_eq!(token_requests(&server).await.len(), 1);
    }
}

#[tokio::test]
async fn a_token_within_the_margin_of_its_expiry_is_replaced_on_the_next_send() {
    // 5 s is inside the margin kept before expiry, so the first token is never reused.
    let server = server(&[expiring("tok-1", 5), expiring("tok-2", 3600)]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    for _ in 0..3 {
        send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();
    }

    assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1", "Bearer tok-2", "Bearer tok-2"]);
    assert_eq!(token_requests(&server).await.len(), 2);
}

#[tokio::test]
async fn each_environment_has_its_own_acquired_token() {
    let server = server(&[token("dev-tok"), token("staging-tok")]).await;
    let ws = Workspace::new();
    let configuration = client_credentials(&server.uri());
    ws.public_env(
        "",
        json!({ "dev": with_auth("api", configuration.clone()), "staging": with_auth("api", configuration) }),
    )
    .private_env("", json!({ "dev": { "clientSecret": SECRET }, "staging": { "clientSecret": "other" } }));
    let session = Arc::new(Session::default());
    let (dev, staging) = (context(ws.root(), Some("dev"), &session), context(ws.root(), Some("staging"), &session));
    let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));

    send_one(&dev, &file, &text, 0).await.unwrap();
    send_one(&staging, &file, &text, 0).await.unwrap();
    send_one(&dev, &file, &text, 0).await.unwrap();

    assert_eq!(authorizations(&server, "/me").await, ["Bearer dev-tok", "Bearer staging-tok", "Bearer dev-tok"]);
    let secrets: Vec<String> = token_requests(&server).await.iter().map(|r| basic(r).unwrap().1).collect();
    assert_eq!(secrets, [SECRET, "other"]);
}

#[tokio::test]
async fn a_token_is_not_used_once_its_configurations_resolved_values_change() {
    let server = server(&[token("tok-1"), token("tok-2")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));

    send_one(&ctx, &file, &text, 0).await.unwrap();
    // A variable the configuration uses changes: the token was obtained with the old secret.
    ws.private_env("", json!({ "dev": { "clientSecret": "rotated" } }));
    send_one(&ctx, &file, &text, 0).await.unwrap();

    assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1", "Bearer tok-2"]);
    assert_eq!(basic(&token_requests(&server).await[1]).unwrap().1, "rotated");
}

#[tokio::test]
async fn a_401_from_the_api_is_shown_as_received_with_no_reacquisition_and_no_resend() {
    let server = MockServer::start().await;
    provider(&server, &[token("tok-1"), token("tok-2")]).await;
    Mock::given(path("/me")).respond_with(ResponseTemplate::new(401).set_body_string("nope")).mount(&server).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let sent = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

    assert_eq!(sent.response.status, 401);
    assert_eq!(&*sent.body, b"nope");
    assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1"]);
    assert_eq!(token_requests(&server).await.len(), 1);
}

#[tokio::test]
async fn an_identity_provider_error_blocks_the_send_and_is_the_sends_error_with_the_providers_body() {
    let server = MockServer::start().await;
    let refusal = json!({ "error": "invalid_client", "error_description": "Unknown client" });
    Mock::given(method("POST"))
        .and(path(TOKEN_PATH))
        .respond_with(ResponseTemplate::new(401).set_body_json(&refusal))
        .mount(&server)
        .await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let attempt = Attempt::for_history();
    let out = outgoing(&ws.file("a.http"), &bearer(&server, "/me"), 0);
    let pending = history::Pending::begin(Some(ws.root()), &out).unwrap();

    let error = send::send_attempt(&ctx, out, |_| {}, &attempt).await.err().unwrap();

    assert!(matches!(error, ExecError::Auth(_)), "{error:?}");
    let shown = shown(&error);
    assert_eq!(shown["kind"], "auth");
    assert_eq!(shown["details"]["name"], "api");
    assert_eq!(shown["details"]["reason"], "provider");
    assert_eq!(shown["details"]["status"], 401);
    assert_eq!(serde_json::from_str::<Value>(shown["details"]["body"].as_str().unwrap()).unwrap(), refusal);
    let message = shown["message"].as_str().unwrap();
    assert!(message.contains("invalid_client") && message.contains("`api`"), "{message}");
    assert!(!message.contains(SECRET), "{message}");
    // Nothing went to the API, so History has nothing to record.
    assert!(received(&server, "/me").await.is_empty());
    assert!(pending.finish(&attempt, Finished::Failed(&error)).is_none());
    // The latest token request is kept for the configuration, its credentials masked.
    let key = httpdesk_core::auth::configurations(ws.root(), ws.root(), "dev").key("api");
    let record = session.acquired_tokens().last_request(&key).unwrap();
    assert_eq!(record.status, Some(401));
    assert!(record.error.unwrap().contains("invalid_client"));
    let request = serde_json::to_string(&record.request).unwrap();
    assert!(request.contains("grant_type=client_credentials"), "{request}");
    assert!(!request.contains("Basic "), "{request}");
    assert!(!session.acquired_tokens().status(&key).held);
}

#[tokio::test]
async fn a_token_request_that_gets_no_answer_blocks_the_send_naming_the_token_url() {
    let server = server(&[]).await;
    let ws = Workspace::new();
    // Nothing listens on port 1.
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials("http://127.0.0.1:1")) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

    let shown = shown(&error);
    assert_eq!(shown["details"]["reason"], "tokenRequest");
    assert_eq!(shown["details"]["url"], "http://127.0.0.1:1/token");
    assert!(received(&server, "/me").await.is_empty());
}

#[tokio::test]
async fn a_token_response_without_an_access_token_blocks_the_send() {
    let server = server(&[json!({ "token_type": "Bearer" })]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

    assert_eq!(shown(&error)["details"]["reason"], "invalidResponse", "{error}");
    assert!(received(&server, "/me").await.is_empty());
}

#[tokio::test]
async fn a_reference_naming_no_configuration_blocks_the_send_and_is_not_an_undefined_variable() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let text = format!("GET {}/me\nAuthorization: Bearer {{{{$auth.token(\"nope\")}}}}\n", server.uri());

    let in_dev = send_one(&context(ws.root(), Some("dev"), &session), &ws.file("a.http"), &text, 0).await;
    let in_none = send_one(&context(ws.root(), None, &session), &ws.file("a.http"), &text, 0).await;

    let in_dev = shown(&in_dev.err().unwrap());
    assert_eq!(in_dev["kind"], "auth");
    assert_eq!(in_dev["details"], json!({ "name": "nope", "reason": "noConfiguration", "environment": "dev" }));
    let in_none = shown(&in_none.err().unwrap());
    assert_eq!(in_none["details"], json!({ "name": "nope", "reason": "noEnvironment" }));
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn the_token_can_be_used_anywhere_a_variable_can_and_through_another_variables_value() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let text = [
        "@tok = {{$auth.token(\"api\")}}",
        &format!("POST {}/items?access_token={{{{tok}}}}", server.uri()),
        "X-Token: {{ $auth.token('api') }}",
        "Content-Type: application/json",
        "",
        "{\"token\": \"{{tok}}\"}",
        "",
    ]
    .join("\n");

    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();

    let items = received(&server, "/items").await.pop().unwrap();
    assert_eq!(items.url.query(), Some("access_token=tok-1"));
    assert_eq!(header(&items, "x-token").as_deref(), Some("tok-1"));
    assert_eq!(String::from_utf8_lossy(&items.body), r#"{"token": "tok-1"}"#);
    assert_eq!(token_requests(&server).await.len(), 1);
}

#[tokio::test]
async fn history_masks_the_acquired_token_wherever_the_request_has_it_and_never_holds_the_token_request() {
    let server = server(&[token("tok-7Qz9")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let text = [
        "# @name items",
        &format!("POST {}/items?access_token={{{{$auth.token(\"api\")}}}}", server.uri()),
        "Authorization: Bearer {{$auth.token(\"api\")}}",
        "X-Token: {{$auth.token(\"api\")}}",
        "",
        "token={{$auth.token(\"api\")}}",
        "",
    ]
    .join("\n");
    let store_dir = tempfile::tempdir().unwrap();
    let store = history::Store::open(&store_dir.path().join(history::FILE_NAME)).unwrap();

    // The very send that acquires the token is recorded, as the shell records a tab's send.
    let attempt = Attempt::for_history();
    let out = outgoing(&ws.file("a.http"), &text, 0);
    let pending = history::Pending::begin(Some(ws.root()), &out).unwrap();
    let sent = send::send_attempt(&ctx, out, |_| {}, &attempt).await.unwrap();
    store.record(&pending.finish(&attempt, Finished::Sent(&sent)).unwrap()).unwrap();

    let entries = store.list(ws.root(), &history::Query::default()).unwrap();
    assert_eq!(entries.len(), 1, "only the user's request: {entries:?}");
    let entry = store.get(ws.root(), entries[0].id).unwrap().unwrap();
    assert_eq!(entry.request.url, format!("{}/items?access_token=••••••••", server.uri()));
    let headers = &entry.request.headers;
    assert!(headers.contains(&("Authorization".to_string(), "••••••••".to_string())), "{headers:?}");
    assert!(headers.contains(&("X-Token".to_string(), "••••••••".to_string())), "{headers:?}");
    assert_eq!(entry.request.body_preview.as_deref(), Some("token=••••••••"));
    drop(store);
    for file in std::fs::read_dir(store_dir.path()).unwrap() {
        let bytes = std::fs::read(file.unwrap().path()).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("tok-7Qz9"), "the store holds the Acquired token");
    }
    // Not an Exchange either: the Session's exchanges hold the named request alone.
    let exchanges = session.exchanges().list();
    assert_eq!(exchanges.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["items"]);
}

#[tokio::test]
async fn clearing_the_session_discards_every_acquired_token_and_none_is_written_to_disk() {
    let server = server(&[token("tok-7Qz9"), token("tok-8Rw1")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));
    let key = httpdesk_core::auth::configurations(ws.root(), ws.root(), "dev").key("api");

    send_one(&ctx, &file, &text, 0).await.unwrap();
    assert!(session.acquired_tokens().status(&key).held);
    session.clear();
    assert!(!session.acquired_tokens().status(&key).held);
    assert!(session.acquired_tokens().last_request(&key).is_none());
    send_one(&ctx, &file, &text, 0).await.unwrap();

    assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-7Qz9", "Bearer tok-8Rw1"]);
    for entry in std::fs::read_dir(ws.root()).unwrap() {
        let path = entry.unwrap().path();
        let text = String::from_utf8_lossy(&std::fs::read(&path).unwrap()).into_owned();
        assert!(!text.contains("tok-7Qz9") && !text.contains("tok-8Rw1"), "{} holds a token", path.display());
    }
}

#[tokio::test]
async fn a_token_request_uses_the_environments_ssl_configuration_as_a_send_does() {
    let api = server(&[]).await;
    let idp = self_signed_provider("tok-tls").await;
    let ws = Workspace::new();
    let configuration = client_credentials(&idp);
    ws.public_env(
        "",
        json!({
            "trusting": {
                "Security": { "Auth": { "api": configuration.clone() } },
                "SSLConfiguration": { "verifyHostCertificate": false }
            },
            "strict": with_auth("api", configuration)
        }),
    )
    .private_env("", json!({ "trusting": { "clientSecret": SECRET }, "strict": { "clientSecret": SECRET } }));
    let session = Arc::new(Session::default());
    let (file, text) = (ws.file("a.http"), bearer(&api, "/me"));

    let strict = send_one(&context(ws.root(), Some("strict"), &session), &file, &text, 0).await;
    let trusting = send_one(&context(ws.root(), Some("trusting"), &session), &file, &text, 0).await;

    let strict = shown(&strict.err().unwrap());
    assert_eq!(strict["details"]["reason"], "tokenRequest", "{strict}");
    trusting.unwrap();
    assert_eq!(authorizations(&api, "/me").await, ["Bearer tok-tls"]);
}

#[tokio::test]
async fn a_token_request_follows_the_tls_settings_of_the_send() {
    let api = server(&[]).await;
    let idp = self_signed_provider("tok-tls").await;
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials(&idp)) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    let session = Arc::new(Session::default());
    let mut ctx = context(ws.root(), Some("dev"), &session);
    ctx.settings.verify_tls = false;

    send_one(&ctx, &ws.file("a.http"), &bearer(&api, "/me"), 0).await.unwrap();

    assert_eq!(authorizations(&api, "/me").await, ["Bearer tok-tls"]);
}

#[tokio::test]
async fn a_run_acquires_a_token_when_a_request_needs_one_and_reuses_it_and_its_export_masks_it() {
    let server = server(&[token("tok-7Qz9"), token("tok-2")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let uri = server.uri();
    let text = [
        &format!("GET {uri}/open"),
        "",
        "###",
        &format!("GET {uri}/a?access_token={{{{$auth.token(\"api\")}}}}"),
        "",
        "###",
        &bearer(&server, "/b"),
    ]
    .join("\n");
    let requests = Outgoing::all_in(&ws.file("a.http"), &httpdesk_core::parse(&text));

    let report = run::run(&ctx, requests, RunOptions::default(), &Cancel::default(), |_, _| {}).await;

    assert!(report.requests.iter().all(|r| r.failure.is_none()), "{:?}", report.requests);
    assert_eq!(received(&server, "/a").await[0].url.query(), Some("access_token=tok-7Qz9"));
    assert_eq!(authorizations(&server, "/b").await, ["Bearer tok-7Qz9"]);
    assert_eq!(token_requests(&server).await.len(), 1);
    let exported = export::json(&report.requests) + &export::junit(&report.requests);
    assert!(!exported.contains("tok-7Qz9"), "{exported}");
    assert!(exported.contains("access_token=••••••••"), "{exported}");
}

#[tokio::test]
async fn acquisition_does_not_need_a_trusted_workspace() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let mut ctx = context(ws.root(), Some("dev"), &session);
    ctx.scripts = Scripts::Untrusted;

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

    assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1"]);
}

#[tokio::test]
async fn a_preview_never_acquires_and_shows_the_token_masked_once_one_is_held() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));
    let preview = || {
        let out = outgoing(&file, &text, 0);
        let scope = send::scope(Some(ws.root()), Some("dev"), &session, &out).unwrap();
        exec::preview(&out.request, scope.resolver)
    };

    let before = preview();
    assert!(server.received_requests().await.unwrap().is_empty(), "a preview made a request");
    assert_eq!(before.headers[0], ("Authorization".to_string(), "Bearer {{$auth.token(\"api\")}}".to_string()));
    assert!(before.error.is_none() && before.warnings.is_empty(), "{before:?}");

    send_one(&ctx, &file, &text, 0).await.unwrap();
    let after = preview();
    let (open, close) = SECRET_MARKS;
    assert_eq!(after.headers[0].1, format!("Bearer {open}tok-1{close}"));
    assert_eq!(token_requests(&server).await.len(), 1);
}

/// A workspace like [`workspace`], whose configuration `api` is changed by `change`.
fn workspace_with(server: &MockServer, change: impl FnOnce(Value) -> Value) -> Workspace {
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", change(client_credentials(&server.uri()))) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    ws
}

/// The latest token request the Session keeps for configuration `api`, as the UI gets it.
fn last_token_request(ws: &Workspace, session: &Session) -> Value {
    let key = httpdesk_core::auth::configurations(ws.root(), ws.root(), "dev").key("api");
    serde_json::to_value(session.acquired_tokens().last_request(&key).unwrap()).unwrap()
}

#[tokio::test]
async fn client_credentials_in_body_sends_the_client_id_and_secret_as_form_fields_and_no_authorization_header() {
    // Values are matched without regard to case.
    for written in ["in body", "In Body"] {
        let server = server(&[token("tok-1")]).await;
        let ws = workspace_with(&server, |c| with_key(c, "Client Credentials", json!(written)));
        let session = Arc::new(Session::default());
        let ctx = context(ws.root(), Some("dev"), &session);

        send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

        let request = token_requests(&server).await.pop().unwrap();
        assert_eq!(header(&request, "authorization"), None, "{written}");
        assert_eq!(
            form(&request),
            [
                ("grant_type".to_string(), "client_credentials".to_string()),
                ("scope".to_string(), "read write".to_string()),
                ("client_id".to_string(), "my-client".to_string()),
                ("client_secret".to_string(), SECRET.to_string()),
            ],
            "{written}"
        );
        // The secret is masked in the body the Session keeps, as it is in the header.
        let record = last_token_request(&ws, &session).to_string();
        assert!(record.contains("client_id=my-client") && !record.contains("s3cr3t"), "{record}");
    }
}

#[tokio::test]
async fn client_credentials_basic_is_the_default_and_none_sends_neither_the_client_id_nor_the_secret() {
    for (written, sent_basic) in [("basic", true), ("none", false)] {
        let server = server(&[token("tok-1")]).await;
        let ws = workspace_with(&server, |c| with_key(c, "Client Credentials", json!(written)));
        let session = Arc::new(Session::default());
        let ctx = context(ws.root(), Some("dev"), &session);

        send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

        let request = token_requests(&server).await.pop().unwrap();
        let expected = sent_basic.then(|| ("my-client".to_string(), SECRET.to_string()));
        assert_eq!(basic(&request), expected, "{written}");
        assert_eq!(header(&request, "authorization").is_some(), sent_basic, "{written}");
        assert_eq!(form_field(&request, "client_id"), None, "{written}");
        assert_eq!(form_field(&request, "client_secret"), None, "{written}");
        assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1"], "{written}");
    }
}

#[tokio::test]
async fn a_configuration_that_sends_no_client_credentials_needs_no_client_secret_and_sends_no_client_id() {
    let server = server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    let configuration = json!({
        "Type": "OAuth2",
        "Grant Type": "Client Credentials",
        "Token URL": format!("{}{TOKEN_PATH}", server.uri()),
        "Client ID": "my-client",
        "Client Credentials": "none"
    });
    ws.public_env("", json!({ "dev": with_auth("api", configuration) }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

    let request = token_requests(&server).await.pop().unwrap();
    assert_eq!(header(&request, "authorization"), None);
    assert_eq!(form(&request), [("grant_type".to_string(), "client_credentials".to_string())]);
}

#[tokio::test]
async fn a_client_credentials_value_httpdesk_does_not_know_blocks_the_send_naming_the_values_it_can_have() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace_with(&server, |c| with_key(c, "Client Credentials", json!("in header")));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

    let shown = shown(&error);
    assert_eq!(shown["details"]["reason"], "unsupportedValue");
    assert_eq!(shown["details"]["key"], "Client Credentials");
    assert_eq!(shown["details"]["value"], "in header");
    let message = shown["message"].as_str().unwrap();
    assert!(message.contains("\"basic\", \"in body\" or \"none\""), "{message}");
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn custom_request_parameters_go_with_the_token_request_in_each_of_their_forms_unless_for_the_auth_request() {
    let server = server(&[token("tok-1")]).await;
    let parameters = json!({
        "audience": "https://api.example.com/",
        "resource": ["https://a.example.com", "{{second}}"],
        "tenant": { "Value": "{{tenant}}", "Use": "In Token Request" },
        "everywhere": { "Value": "e", "Use": "everywhere" },
        "bare": { "Value": ["b1", "b2"] },
        "prompt": { "Value": "consent", "Use": "In Auth Request" }
    });
    let ws = workspace_with(&server, |c| with_key(c, "Custom Request Parameters", parameters));
    let private = json!({ "clientSecret": SECRET, "second": "https://b.example.com", "tenant": "acme" });
    ws.private_env("", json!({ "dev": private }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

    let request = token_requests(&server).await.pop().unwrap();
    let pair = |name: &str, value: &str| (name.to_string(), value.to_string());
    assert_eq!(
        form(&request),
        [
            pair("grant_type", "client_credentials"),
            pair("scope", "read write"),
            pair("audience", "https://api.example.com/"),
            pair("resource", "https://a.example.com"),
            pair("resource", "https://b.example.com"),
            pair("tenant", "acme"),
            pair("everywhere", "e"),
            pair("bare", "b1"),
            pair("bare", "b2"),
        ]
    );
}

/// What the Environments modal's form writes is what a send reads (#272, #269): the
/// entries in `fixtures/auth-form-cases.json`, which `src/lib/authConfiguration.test.ts`
/// checks the form's writers produce, each give the token request the fixture says.
#[tokio::test]
async fn a_configuration_as_the_environments_modal_writes_it_gives_the_token_request_its_form_describes() {
    #[derive(serde::Deserialize)]
    struct Cases {
        cases: Vec<Case>,
    }
    #[derive(serde::Deserialize)]
    struct Case {
        case: String,
        entry: Value,
        secrets: Value,
        sent: Sent,
    }
    #[derive(serde::Deserialize)]
    struct Sent {
        /// The reason a send is blocked for, until the explicit action acquires.
        blocked: Option<String>,
        basic: Option<(String, String)>,
        form: Vec<(String, String)>,
    }
    let cases: Cases = serde_json::from_str(include_str!("fixtures/auth-form-cases.json")).unwrap();
    assert!(cases.cases.len() >= 4);
    for Case { case, entry, secrets, sent } in cases.cases {
        let server = server(&[token("tok-1")]).await;
        let ws = Workspace::new();
        let entry = with_key(entry, "Token URL", json!(format!("{}{TOKEN_PATH}", server.uri())));
        ws.public_env("", json!({ "dev": with_auth("api", entry) })).private_env("", json!({ "dev": secrets }));
        let session = Arc::new(Session::default());
        let ctx = context(ws.root(), Some("dev"), &session);
        let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));

        let first = send_one(&ctx, &file, &text, 0).await;
        match &sent.blocked {
            Some(reason) => {
                assert_eq!(shown(&first.err().unwrap())["details"]["reason"], reason.as_str(), "{case}");
                assert!(server.received_requests().await.unwrap().is_empty(), "{case}");
                acquire_now(&ctx, "api").await.unwrap();
                send_one(&ctx, &file, &text, 0).await.unwrap();
            }
            None => {
                first.unwrap();
            }
        }

        let requests = token_requests(&server).await;
        assert_eq!(requests.len(), 1, "{case}");
        assert_eq!(basic(&requests[0]), sent.basic, "{case}");
        assert_eq!(header(&requests[0], "authorization").is_some(), sent.basic.is_some(), "{case}");
        assert_eq!(form(&requests[0]), sent.form, "{case}");
        assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1"], "{case}");
    }
}

/// `Acquire Automatically` is a boolean (#266): text or a number in its place is never
/// read as either `true` or `false`. It is reported, and nothing is sent.
#[tokio::test]
async fn an_acquire_automatically_that_is_no_boolean_blocks_the_send_as_an_unsupported_value() {
    for (written, value) in [
        (json!("false"), "false"),
        (json!(" FALSE "), " FALSE "),
        (json!("true"), "true"),
        (json!("no"), "no"),
        (json!(0), "0"),
        (Value::Null, "null"),
    ] {
        let server = server(&[token("tok-1")]).await;
        let ws = workspace_with(&server, |c| with_key(c, "Acquire Automatically", written.clone()));
        let session = Arc::new(Session::default());
        let ctx = context(ws.root(), Some("dev"), &session);

        let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

        let shown = shown(&error);
        let details =
            json!({ "name": "api", "reason": "unsupportedValue", "key": "Acquire Automatically", "value": value });
        assert_eq!(shown["details"], details, "{written}");
        assert!(shown["message"].as_str().unwrap().contains("Use true or false"), "{shown}");
        assert!(server.received_requests().await.unwrap().is_empty(), "{written}");
    }
    let server = server(&[token("tok-1")]).await;
    let ws = workspace_with(&server, |c| with_key(c, "Acquire Automatically", json!(true)));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

    assert_eq!(token_requests(&server).await.len(), 1);
}

/// The form shows `" In Body "` as in body (`choiceOf`): a send reads a hand-written
/// file the same way.
#[tokio::test]
async fn a_hand_written_client_credentials_is_read_as_the_environments_modal_shows_it() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace_with(&server, |c| with_key(c, "Client Credentials", json!(" In Body ")));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

    let request = token_requests(&server).await.pop().unwrap();
    assert_eq!(basic(&request), None);
    assert_eq!(form_field(&request, "client_secret").as_deref(), Some(SECRET));
}

#[tokio::test]
async fn with_acquire_automatically_off_a_send_is_blocked_until_a_token_is_acquired_explicitly() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace_with(&server, |c| with_key(c, "Acquire Automatically", json!(false)));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));

    let error = send_one(&ctx, &file, &text, 0).await.err().unwrap();

    assert!(matches!(error, ExecError::Auth(_)), "{error:?}");
    let shown = shown(&error);
    assert_eq!(shown["kind"], "auth");
    assert_eq!(shown["details"], json!({ "name": "api", "reason": "automaticAcquisitionOff" }));
    let message = shown["message"].as_str().unwrap();
    assert!(message.contains("`api`") && message.contains("\"Acquire Automatically\": false"), "{message}");
    assert!(server.received_requests().await.unwrap().is_empty(), "neither the provider nor the API hears of it");

    // The explicit Acquire action gets the token; sends then use it without asking again.
    assert!(acquire_now(&ctx, "api").await.unwrap().held);
    send_one(&ctx, &file, &text, 0).await.unwrap();
    send_one(&ctx, &file, &text, 0).await.unwrap();

    assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1", "Bearer tok-1"]);
    assert_eq!(token_requests(&server).await.len(), 1);
}

#[tokio::test]
async fn with_acquire_automatically_off_an_expired_or_outdated_token_blocks_the_send_again() {
    let server = server(&[expiring("tok-1", 20), token("tok-2")]).await;
    let ws = workspace_with(&server, |c| with_key(c, "Acquire Automatically", json!(false)));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));

    // Inside the expiry margin from the start: not valid for a send.
    acquire_now(&ctx, "api").await.unwrap();
    let expired = send_one(&ctx, &file, &text, 0).await.err().unwrap();
    assert_eq!(shown(&expired)["details"]["reason"], "automaticAcquisitionOff");

    acquire_now(&ctx, "api").await.unwrap();
    send_one(&ctx, &file, &text, 0).await.unwrap();
    // A changed variable: the token was acquired with other settings.
    ws.private_env("", json!({ "dev": { "clientSecret": "rotated" } }));
    let outdated = send_one(&ctx, &file, &text, 0).await.err().unwrap();
    assert_eq!(shown(&outdated)["details"]["reason"], "automaticAcquisitionOff");

    assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-2"]);
    assert_eq!(token_requests(&server).await.len(), 2);
}

#[tokio::test]
async fn an_edited_key_of_the_configuration_discards_its_token_so_the_next_send_acquires_with_the_new_settings() {
    let server = server(&[token("tok-1"), token("tok-2")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));

    send_one(&ctx, &file, &text, 0).await.unwrap();
    let edited = with_key(client_credentials(&server.uri()), "Client Credentials", json!("in body"));
    ws.public_env("", json!({ "dev": with_auth("api", edited) }));
    send_one(&ctx, &file, &text, 0).await.unwrap();

    assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1", "Bearer tok-2"]);
    let requests = token_requests(&server).await;
    assert!(basic(&requests[0]).is_some());
    assert_eq!(form_field(&requests[1], "client_secret").as_deref(), Some(SECRET));
}

#[tokio::test]
async fn values_that_came_from_secrets_are_masked_in_the_token_request_the_session_keeps() {
    let server = server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    let configuration = json!({
        "Type": "OAuth2",
        "Grant Type": "Client Credentials",
        "Token URL": format!("{}{TOKEN_PATH}?tenant={{{{tenant}}}}", server.uri()),
        "Client ID": "{{clientId}}",
        "Client Secret": "{{clientSecret}}",
        "Client Credentials": "in body",
        "Scope": "{{scope}}",
        "Custom Request Parameters": { "audience": "{{audience}}", "plain": "{{plain}}" }
    });
    let mut dev = with_auth("api", configuration);
    dev["plain"] = json!("not-a-secret");
    ws.public_env("", json!({ "dev": dev }));
    let private = json!({
        "tenant": "acme tenant",
        "clientId": "id-5ecret",
        "clientSecret": SECRET,
        "scope": "scope-5ecret",
        "audience": "aud-5ecret"
    });
    ws.private_env("", json!({ "dev": private }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.unwrap();

    // The identity provider got the values themselves.
    let request = token_requests(&server).await.pop().unwrap();
    assert_eq!(request.url.query(), Some("tenant=acme%20tenant"));
    assert_eq!(form_field(&request, "client_id").as_deref(), Some("id-5ecret"));
    assert_eq!(form_field(&request, "audience").as_deref(), Some("aud-5ecret"));
    // What the Session shows of it has none of them, and still shows what was no Secret.
    let record = last_token_request(&ws, &session).to_string();
    for secret in ["acme", "id-5ecret", "s3cr3t", "scope-5ecret", "aud-5ecret"] {
        assert!(!record.contains(secret), "{secret} in {record}");
    }
    assert!(record.contains("plain=not-a-secret") && record.contains("grant_type=client_credentials"), "{record}");
}

#[tokio::test]
async fn values_that_came_from_secrets_are_masked_in_the_error_of_a_failed_token_request() {
    let api = server(&[]).await;
    let ws = Workspace::new();
    // Nothing listens on port 1.
    let unreachable = with_key(client_credentials(""), "Token URL", json!("http://127.0.0.1:1/{{tenant}}/token"));
    let unreachable = with_key(unreachable, "Client ID", json!("{{clientId}}"));
    let private = json!({ "clientSecret": SECRET, "tenant": "acme-5ecret", "clientId": "id-5ecret" });
    ws.public_env("", json!({ "dev": with_auth("api", unreachable) })).private_env("", json!({ "dev": private }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&api, "/me"), 0).await.err().unwrap();

    let shown = shown(&error);
    assert_eq!(shown["details"]["reason"], "tokenRequest");
    assert_eq!(shown["details"]["url"], format!("http://127.0.0.1:1/{MASK}/token"));
    assert!(!shown.to_string().contains("5ecret"), "{shown}");
    assert!(!format!("{error:?}").contains("5ecret"), "{error:?}");
    let record = last_token_request(&ws, &session).to_string();
    assert!(!record.contains("5ecret"), "{record}");
}

#[tokio::test]
async fn an_identity_providers_refusal_that_repeats_a_secret_value_is_shown_with_it_masked() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(TOKEN_PATH))
        .respond_with(ResponseTemplate::new(400).set_body_string("unknown client id-5ecret with secret s3cr3t/+="))
        .mount(&server)
        .await;
    let ws = workspace_with(&server, |c| with_key(c, "Client ID", json!("{{clientId}}")));
    ws.private_env("", json!({ "dev": { "clientSecret": SECRET, "clientId": "id-5ecret" } }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

    let shown = shown(&error);
    assert_eq!(shown["details"]["reason"], "provider");
    assert!(shown["message"].as_str().unwrap().contains("unknown client"), "{shown}");
    let record = last_token_request(&ws, &session).to_string();
    for text in [shown.to_string(), record] {
        assert!(!text.contains("5ecret") && !text.contains("s3cr3t"), "{text}");
    }
}

#[tokio::test]
async fn a_secret_is_masked_where_the_configuration_trimmed_it_and_where_the_provider_repeats_it_escaped() {
    let server = MockServer::start().await;
    // As a JSON answer spells them: the quote escaped, and the slash too by some providers.
    let answer = r#"{"error_description":"client id-\"5ecret with secret s3cr3t\/+= for scope scope-5ecret"}"#;
    Mock::given(method("POST")).respond_with(ResponseTemplate::new(400).set_body_string(answer)).mount(&server).await;
    let ws = Workspace::new();
    let configuration = json!({
        "Type": "OAuth2",
        "Grant Type": "Client Credentials",
        "Token URL": "{{tokenUrl}}",
        "Client ID": "{{clientId}}",
        "Client Secret": "{{clientSecret}}",
        "Client Credentials": "in body",
        "Scope": "{{scope}}"
    });
    ws.public_env("", json!({ "dev": with_auth("api", configuration) }));
    // The whole `Token URL` and the `Scope` are Secrets with white space around them.
    let private = json!({
        "tokenUrl": format!("  {}/url-5ecret/token \n", server.uri()),
        "clientId": "id-\"5ecret",
        "clientSecret": SECRET,
        "scope": " scope-5ecret "
    });
    ws.private_env("", json!({ "dev": private }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, "/me"), 0).await.err().unwrap();

    // The identity provider was asked with the values themselves, trimmed.
    let request = server.received_requests().await.unwrap().pop().unwrap();
    assert_eq!(request.url.path(), "/url-5ecret/token");
    assert_eq!(form_field(&request, "scope").as_deref(), Some("scope-5ecret"));
    assert_eq!(form_field(&request, "client_id").as_deref(), Some("id-\"5ecret"));
    let shown = shown(&error);
    assert_eq!(shown["details"]["reason"], "provider");
    assert!(shown["details"]["body"].as_str().unwrap().starts_with("{\"error_description\":\"client "), "{shown}");
    let record = last_token_request(&ws, &session);
    assert_eq!(record["request"]["url"], MASK);
    for text in [shown.to_string(), record.to_string()] {
        assert!(!text.contains("5ecret") && !text.contains("s3cr3t"), "{text}");
    }
}

#[tokio::test]
async fn a_secret_in_the_token_urls_host_is_masked_in_the_network_error_that_names_the_url_normalised() {
    let api = server(&[]).await;
    let ws = Workspace::new();
    // Nothing listens on port 1. The client lower-cases the host and encodes the path.
    let unreachable = with_key(client_credentials(""), "Token URL", json!("http://{{host}}:1/{{tenant}}/token"));
    let private = json!({ "clientSecret": SECRET, "host": "LocalHost", "tenant": "Ténant 5ecret" });
    ws.public_env("", json!({ "dev": with_auth("api", unreachable) })).private_env("", json!({ "dev": private }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&api, "/me"), 0).await.err().unwrap();

    let shown = shown(&error);
    assert_eq!(shown["details"]["reason"], "tokenRequest");
    assert_eq!(shown["details"]["url"], format!("http://{MASK}:1/{MASK}/token"));
    let record = last_token_request(&ws, &session).to_string();
    for text in [shown.to_string(), format!("{error:?}"), record] {
        let lower = text.to_lowercase();
        assert!(!lower.contains("localhost") && !lower.contains("5ecret") && !lower.contains("nant"), "{text}");
    }
}

#[tokio::test]
async fn a_token_said_to_last_longer_than_can_be_counted_is_held_for_the_session() {
    for expires_in in [json!(9_000_000_000_000u64), json!(u64::MAX), json!(1e300), json!("18446744073709551615")] {
        let server = server(&[json!({ "access_token": "tok-1", "expires_in": expires_in })]).await;
        let ws = workspace(&server);
        let session = Arc::new(Session::default());
        let ctx = context(ws.root(), Some("dev"), &session);
        let (file, text) = (ws.file("a.http"), bearer(&server, "/me"));

        send_one(&ctx, &file, &text, 0).await.unwrap();
        send_one(&ctx, &file, &text, 0).await.unwrap();

        assert_eq!(authorizations(&server, "/me").await, ["Bearer tok-1", "Bearer tok-1"], "{expires_in}");
        assert_eq!(token_requests(&server).await.len(), 1, "{expires_in}");
        let key = httpdesk_core::auth::configurations(ws.root(), ws.root(), "dev").key("api");
        assert!(session.acquired_tokens().status(&key).held, "{expires_in}");
    }
}
