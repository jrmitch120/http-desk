//! The Session panel's Acquired tokens (#312): every token the Session holds, listed
//! (`auth::actions::held_tokens`) with its Auth configuration, whether it is still
//! usable and whether a send would use it, and discarded one at a time
//! (`AcquiredTokens::discard`). Observed as the rows the panel gets, as serialized, and
//! as what the identity provider is asked by the sends that follow.

mod oauth;

use std::sync::Arc;

use httpdesk_core::auth::actions;
use httpdesk_core::env;
use httpdesk_core::session::Session;
use oauth::*;
use serde_json::{json, Value};
use wiremock::MockServer;

const SECRET: &str = "s3cr3t";

/// A workspace whose `dev` environment has Auth configuration `api` (client
/// credentials against `server`) and the client secret as a Secret.
fn workspace(server: &MockServer) -> Workspace {
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials(&server.uri())) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    ws
}

/// A request to `api` with configuration `name`'s token as its Bearer token.
fn bearer(api: &str, name: &str) -> String {
    format!("GET {api}/me\nAuthorization: Bearer {{{{$auth.token(\"{name}\")}}}}\n")
}

/// The rows the Session panel gets, as serialized.
fn rows(ws: &Workspace, session: &Session) -> Vec<Value> {
    let rows = serde_json::to_value(actions::held_tokens(Some(ws.root()), session)).unwrap();
    rows.as_array().unwrap().clone()
}

#[tokio::test]
async fn a_token_a_send_acquired_is_listed_with_its_configuration_and_never_its_value() {
    let server =
        server(&[json!({ "access_token": "tok-1", "refresh_token": "ref-1", "id_token": "id-1", "expires_in": 3600 })])
            .await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    assert_eq!(rows(&ws, &session), Vec::<Value>::new());

    let ctx = context(ws.root(), Some("dev"), &session);
    send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "api"), 0).await.unwrap();

    let rows = rows(&ws, &session);
    assert_eq!(rows.len(), 1, "{rows:?}");
    let row = &rows[0];
    assert_eq!(row["name"], "api");
    assert_eq!(row["environment"], "dev");
    assert_eq!(row["envFile"], json!(ws.root().join(env::ENV_FILE)));
    assert_eq!(row["usable"], true);
    // The client credentials grant keeps no refresh token (RFC 6749 §4.4.3).
    assert_eq!(row["refreshable"], false);
    assert_eq!(row["usedBySends"], true);
    let expires = chrono::DateTime::parse_from_rfc3339(row["expiresAt"].as_str().unwrap()).unwrap();
    let left = expires.signed_duration_since(chrono::Utc::now()).num_seconds();
    assert!((3500..=3600).contains(&left), "{left}");
    // Nothing of the token, nor of the client's secret, reaches the panel.
    let text = row.to_string();
    for secret in ["tok-1", "ref-1", "id-1", SECRET] {
        assert!(!text.contains(secret), "{text}");
    }
}

/// The root's environments as the Environments window loads them, with configuration
/// `api` of `dev` given `scope`: edits not saved.
fn with_scope(ws: &Workspace, scope: &str) -> env::EnvironmentSet {
    let mut set = env::load(ws.root()).unwrap();
    let dev = set.environments.iter_mut().find(|e| e.name == "dev").unwrap();
    dev.auth_configurations.iter_mut().find(|c| c.name == "api").unwrap().value["Scope"] = json!(scope);
    set
}

/// Which of `rows` a send uses, in order.
fn used(rows: &[Value]) -> Vec<bool> {
    rows.iter().map(|row| row["usedBySends"].as_bool().unwrap()).collect()
}

#[tokio::test]
async fn tokens_of_tests_never_saved_are_listed_after_the_one_a_send_uses_latest_first_and_marked() {
    let server = server(&[token("tok")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    // Two Tests of edits that are never saved, around the send's own token.
    actions::test(&ctx, ws.root(), &with_scope(&ws, "first"), "dev", "api").await;
    send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "api"), 0).await.unwrap();
    actions::test(&ctx, ws.root(), &with_scope(&ws, "last"), "dev", "api").await;

    let rows = rows(&ws, &session);
    assert_eq!(used(&rows), [true, false, false], "{rows:?}");
    // Each has an id of its own, and the unused ones come latest first.
    let ids: Vec<u64> = rows.iter().map(|row| row["id"].as_u64().unwrap()).collect();
    assert!(ids[1] > ids[2] && ids[0] != ids[1] && ids[0] != ids[2], "{ids:?}");
}

#[tokio::test]
async fn a_token_is_marked_once_its_saved_configuration_resolves_to_other_values_or_is_gone() {
    let server = server(&[token("tok")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "api"), 0).await.unwrap();
    assert_eq!(used(&rows(&ws, &session)), [true]);

    // A variable the configuration uses changes: the client's secret.
    ws.private_env("", json!({ "dev": { "clientSecret": "another" } }));
    assert_eq!(used(&rows(&ws, &session)), [false]);
    ws.private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    assert_eq!(used(&rows(&ws, &session)), [true]);

    // The configuration is renamed: the token is still held, under the name it had.
    ws.public_env("", json!({ "dev": with_auth("orders", client_credentials(&server.uri())) }));
    let rows = rows(&ws, &session);
    assert_eq!(used(&rows), [false]);
    assert_eq!(rows[0]["name"], "api");
}

#[tokio::test]
async fn tokens_are_listed_by_configuration_and_an_expired_one_says_so() {
    let server = server(&[expiring("short", 20), token("lasting")]).await;
    let ws = Workspace::new();
    let configuration = client_credentials(&server.uri());
    ws.public_env("", json!({ "dev": { "Security": { "Auth": { "b": configuration, "a": configuration } } } }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    // `b` first: its token lasts less than the margin a token stops being used at.
    send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "b"), 0).await.unwrap();
    send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "a"), 0).await.unwrap();

    let rows = rows(&ws, &session);
    let shown: Vec<_> = rows.iter().map(|r| (r["name"].as_str().unwrap(), r["usable"].as_bool().unwrap())).collect();
    assert_eq!(shown, [("a", true), ("b", false)]);
    assert_eq!(rows[0]["expiresAt"], Value::Null);
    assert!(rows[1]["expiresAt"].is_string());
    // Expired or not, each is the one its configuration's next send starts from.
    assert_eq!(used(&rows), [true, true]);
}

#[tokio::test]
async fn discarding_one_token_has_the_next_send_acquire_another_and_leaves_the_rest() {
    let server = server(&[token("tok-1"), token("tok-tested"), token("tok-2")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let request = bearer(&server.uri(), "api");
    send_one(&ctx, &ws.file("a.http"), &request, 0).await.unwrap();
    actions::test(&ctx, ws.root(), &with_scope(&ws, "edited"), "dev", "api").await;
    let before = rows(&ws, &session);
    assert_eq!(used(&before), [true, false]);
    let of = actions::ConfigurationRef { root: Some(ws.root()), dir: ws.root(), environment: Some("dev"), name: "api" };

    assert!(session.acquired_tokens().discard(before[0]["id"].as_u64().unwrap()));

    // The Test's token is still held, and so is the configuration's last token request.
    assert_eq!(rows(&ws, &session), [before[1].clone()]);
    assert!(actions::last_token_request(of, &session).is_some());
    assert!(!actions::token_status(of, &session).held);
    // Discarding it again discards nothing.
    assert!(!session.acquired_tokens().discard(before[0]["id"].as_u64().unwrap()));

    send_one(&ctx, &ws.file("a.http"), &request, 0).await.unwrap();

    assert_eq!(token_requests(&server).await.len(), 3);
    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer tok-2"));
    assert_eq!(used(&rows(&ws, &session)), [true, false]);
}

#[tokio::test]
async fn a_token_of_a_folder_whose_own_private_file_gives_other_values_is_one_its_sends_use() {
    let server = server(&[token("tok-root"), token("tok-deep")]).await;
    let ws = workspace(&server);
    // `deep/` takes `dev` from the root's shared file, with a client secret of its own.
    ws.private_env("deep", json!({ "dev": { "clientSecret": "deep-secret" } }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let request = bearer(&server.uri(), "api");
    send_one(&ctx, &ws.file("a.http"), &request, 0).await.unwrap();
    send_one(&ctx, &ws.file("deep/b.http"), &request, 0).await.unwrap();
    assert_eq!(token_requests(&server).await.len(), 2);

    // One configuration, two sets of values, each used by the sends of its folder.
    assert_eq!(used(&rows(&ws, &session)), [true, true]);

    ws.private_env("deep", json!({ "dev": { "clientSecret": "changed" } }));
    assert_eq!(used(&rows(&ws, &session)), [true, false]);
}

#[tokio::test]
async fn a_token_whose_environment_is_gone_is_marked_and_a_mock_configurations_token_is_listed_like_any_other() {
    let server = server(&[token("tok")]).await;
    let ws = Workspace::new();
    let mock = json!({ "Type": "Mock", "Token": "mock-value" });
    ws.public_env("", json!({ "dev": with_auth("fake", mock) }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "fake"), 0).await.unwrap();

    let listed = rows(&ws, &session);
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(
        (&listed[0]["name"], &listed[0]["usable"], &listed[0]["expiresAt"]),
        (&json!("fake"), &json!(true), &Value::Null)
    );
    assert_eq!(used(&listed), [true]);
    assert!(!listed[0].to_string().contains("mock-value"));

    // The environment is renamed in the file: nothing supplies `dev` any more.
    ws.public_env("", json!({ "development": with_auth("fake", json!({ "Type": "Mock", "Token": "mock-value" })) }));
    assert_eq!(used(&rows(&ws, &session)), [false]);
}
