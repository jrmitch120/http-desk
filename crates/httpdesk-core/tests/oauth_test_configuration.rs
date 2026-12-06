//! Test in the Environments window (#300): an Auth configuration as the form has it,
//! edits not saved, asks its identity provider for a new token
//! (`auth::actions::test`). Observed as what the identity provider received, the
//! outcome the window shows (`TokenTest`, as the UI gets it) and what the Session holds
//! afterwards: a test's token is the Session's Acquired token, as one acquired is,
//! used while the saved configuration resolves to the values it was tested with.

mod oauth;

use std::sync::Arc;

use httpdesk_core::auth::actions::{self, ConfigurationRef};
use httpdesk_core::env::{self, EnvironmentSet};
use httpdesk_core::session::Session;
use httpdesk_core::vars::MASK;
use oauth::*;
use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const SECRET: &str = "s3cr3t";

/// A workspace whose `dev` environment has Auth configuration `api` (client
/// credentials against `server`) and the client secret as a Secret.
fn workspace(server: &MockServer) -> Workspace {
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials(&server.uri())) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    ws
}

/// The root's environments as the Environments window loads them, then edited by `edit`.
fn edited(ws: &Workspace, edit: impl FnOnce(&mut EnvironmentSet)) -> EnvironmentSet {
    let mut set = env::load(ws.root()).unwrap();
    edit(&mut set);
    set
}

/// Configuration `name` of `dev` in `set`, changed by `change`.
fn change_configuration(
    set: &mut EnvironmentSet,
    name: &str,
    change: impl FnOnce(&mut serde_json::Map<String, Value>),
) {
    let dev = set.environments.iter_mut().find(|e| e.name == "dev").unwrap();
    change(&mut dev.auth_configurations.iter_mut().find(|c| c.name == name).unwrap().value);
}

/// Tests configuration `name` of `dev` as `set` has it, in `ctx`; the outcome as the UI gets it.
async fn test(ctx: &httpdesk_core::send::SendContext, ws: &Workspace, set: &EnvironmentSet, name: &str) -> Value {
    serde_json::to_value(actions::test(ctx, ws.root(), set, "dev", name).await).unwrap()
}

fn status(ws: &Workspace, session: &Session) -> httpdesk_core::auth::TokenStatus {
    let of = ConfigurationRef { root: Some(ws.root()), dir: ws.root(), environment: Some("dev"), name: "api" };
    actions::token_status(of, session)
}

fn last_request(ws: &Workspace, session: &Session) -> Option<Value> {
    let of = ConfigurationRef { root: Some(ws.root()), dir: ws.root(), environment: Some("dev"), name: "api" };
    actions::last_token_request(of, session).map(|r| serde_json::to_value(r).unwrap())
}

#[tokio::test]
async fn a_test_asks_with_the_configuration_as_edited_and_says_what_came_back() {
    let server = server(&[json!({ "access_token": "t", "id_token": "i", "expires_in": 3600 })]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let set = edited(&ws, |set| change_configuration(set, "api", |c| c["Scope"] = json!("edited-scope")));

    let outcome = test(&ctx, &ws, &set, "api").await;

    assert_eq!(outcome["error"], Value::Null, "{outcome}");
    assert_eq!(outcome["token"]["idToken"], true);
    let expires = chrono::DateTime::parse_from_rfc3339(outcome["token"]["expiresAt"].as_str().unwrap()).unwrap();
    let left = expires.signed_duration_since(chrono::Utc::now()).num_seconds();
    assert!((3500..=3600).contains(&left), "{left}");
    let asked = token_requests(&server).await;
    assert_eq!(asked.len(), 1);
    assert_eq!(form_field(&asked[0], "scope").as_deref(), Some("edited-scope"));
    // The exchange, as "Last token request" shows it: the secret masked, no token.
    assert_eq!(outcome["request"]["status"], 200);
    assert!(outcome["request"]["request"]["bodyPreview"].as_str().unwrap().contains("edited-scope"));
    assert!(!outcome.to_string().contains(SECRET), "{outcome}");
    assert!(!outcome.to_string().contains("\"t\""), "{outcome}");
}

#[tokio::test]
async fn a_tests_token_replaces_the_one_held_and_the_next_send_uses_it() {
    let server = server(&[expiring("held", 3600), expiring("tested", 3600)]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    acquire_now(&ctx, "api").await.unwrap();

    // Unedited: the very configuration whose token the Session holds.
    let outcome = test(&ctx, &ws, &env::load(ws.root()).unwrap(), "api").await;

    assert_eq!(outcome["error"], Value::Null, "{outcome}");
    assert_eq!(token_requests(&server).await.len(), 2, "a test always asks for a new token");
    assert!(status(&ws, &session).held);
    assert_eq!(last_request(&ws, &session), Some(outcome["request"].clone()));
    let text = format!("GET {}/me\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\n", server.uri());
    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();
    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer tested"));
    assert_eq!(token_requests(&server).await.len(), 2);
}

#[tokio::test]
async fn a_token_tested_with_edits_that_are_never_saved_is_not_used_and_the_next_send_acquires_one() {
    let server = server(&[expiring("tested", 3600), expiring("sent", 3600)]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let set = edited(&ws, |set| change_configuration(set, "api", |c| c["Scope"] = json!("never-saved")));

    let outcome = test(&ctx, &ws, &set, "api").await;

    assert_eq!(outcome["error"], Value::Null, "{outcome}");
    assert!(!status(&ws, &session).held, "the saved configuration differs from the one tested");
    let text = format!("GET {}/me\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\n", server.uri());
    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();
    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer sent"));
}

#[tokio::test]
async fn variables_resolve_from_the_environment_as_edited_and_a_secret_from_it_is_masked() {
    let server = server(&[token("t")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let set = edited(&ws, |set| {
        let dev = set.environments.iter_mut().find(|e| e.name == "dev").unwrap();
        dev.variables.iter_mut().find(|v| v.name == "clientSecret").unwrap().value = "edited-secret".into();
    });

    let outcome = test(&ctx, &ws, &set, "api").await;

    assert_eq!(outcome["error"], Value::Null, "{outcome}");
    assert_eq!(basic(&token_requests(&server).await[0]), Some(("my-client".into(), "edited-secret".into())));
    assert!(!outcome.to_string().contains("edited-secret"), "{outcome}");
    assert_eq!(outcome["request"]["request"]["headers"][0][1], MASK);
}

#[tokio::test]
async fn a_refusal_is_the_error_a_send_would_give_with_the_exchange_beside_it() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(TOKEN_PATH))
        .respond_with(ResponseTemplate::new(401).set_body_json(json!({ "error": "invalid_client" })))
        .mount(&server)
        .await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let outcome = test(&ctx, &ws, &env::load(ws.root()).unwrap(), "api").await;

    assert_eq!(outcome["token"], Value::Null);
    assert_eq!(outcome["error"]["kind"], "auth");
    assert_eq!(outcome["error"]["details"]["reason"], "provider");
    assert_eq!(outcome["error"]["details"]["status"], 401);
    assert_eq!(outcome["request"]["status"], 401);
    assert!(outcome["request"]["error"].as_str().unwrap().contains("invalid_client"));
    assert_eq!(last_request(&ws, &session), Some(outcome["request"].clone()), "kept as an Acquire action's is");
}

#[tokio::test]
async fn a_configuration_that_cant_be_used_says_why_and_asks_nothing() {
    let server = server(&[token("t")]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let set = edited(&ws, |set| change_configuration(set, "api", |c| c["Client Secret"] = json!("{{nowhere}}")));

    let outcome = test(&ctx, &ws, &set, "api").await;

    assert_eq!(outcome["error"]["kind"], "auth");
    assert!(outcome["error"]["message"].as_str().unwrap().contains("nowhere"), "{outcome}");
    assert_eq!(outcome["request"], Value::Null);
    assert!(token_requests(&server).await.is_empty());
}

#[tokio::test]
async fn an_authorization_code_test_signs_in_through_the_browser_and_holds_the_token() {
    let server = sign_in_server(&[token("tok-1")]).await;
    let port = free_port();
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", authorization_code(&server.uri(), port)) }));
    let session = Arc::new(Session::default());
    let browser = Browser::default();
    let ctx = signing_in(ws.root(), Some("dev"), &session, browser.signing_in());

    let outcome = test(&ctx, &ws, &env::load(ws.root()).unwrap(), "api").await;

    assert_eq!(outcome["error"], Value::Null, "{outcome}");
    assert_eq!(browser.opened().len(), 1);
    assert_eq!(outcome["token"]["idToken"], false);
    assert_eq!(outcome["token"]["expiresAt"], Value::Null);
    assert!(status(&ws, &session).held);
}

#[tokio::test]
async fn in_a_folder_below_the_root_a_variable_its_requests_get_from_a_farther_file_resolves_and_is_masked() {
    let server = server(&[token("t")]).await;
    let ws = Workspace::new();
    // api/ defines dev with the configuration; the client secret is only in the root's private file.
    ws.public_env("api", json!({ "dev": with_auth("api", client_credentials(&server.uri())) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let dir = ws.root().join("api");
    let set = env::load(&dir).unwrap();

    let outcome = serde_json::to_value(actions::test(&ctx, &dir, &set, "dev", "api").await).unwrap();

    assert_eq!(outcome["error"], Value::Null, "{outcome}");
    assert_eq!(basic(&token_requests(&server).await[0]), Some(("my-client".into(), SECRET.into())));
    assert!(!outcome.to_string().contains(SECRET), "{outcome}");
}

/// A token is held per set of values a configuration was acquired with (its
/// fingerprint): testing edits not saved yet leaves the saved configuration's token
/// alone, and once the edits are saved, requests use the tested token at once.
#[tokio::test]
async fn a_test_with_edits_keeps_the_saved_configurations_token_and_saving_the_edits_puts_its_own_to_use() {
    let server = server(&[expiring("saved", 3600), expiring("tested", 3600)]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let text = format!("GET {}/me\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\n", server.uri());
    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();
    let set = edited(&ws, |set| change_configuration(set, "api", |c| c["Scope"] = json!("edited")));

    test(&ctx, &ws, &set, "api").await;

    // Held for the edited values, not (yet) for the saved ones, whose token still serves.
    assert!(actions::token_status_in_set(Some(ws.root()), ws.root(), &set, "dev", "api", &session).held);
    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();
    // Saved: the files now say what was tested.
    env::save_folder(ws.root(), ws.root(), &set, |_, _| {}).unwrap();
    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();

    let me: Vec<_> = received(&server, "/me").await.iter().map(|r| header(r, "authorization").unwrap()).collect();
    assert_eq!(me, ["Bearer saved", "Bearer saved", "Bearer tested"]);
    assert_eq!(token_requests(&server).await.len(), 2);
}

#[tokio::test]
async fn the_status_for_edited_values_says_none_is_held_until_a_token_is_acquired_with_them() {
    let server = server(&[expiring("saved", 3600)]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    acquire_now(&ctx, "api").await.unwrap();

    let unedited = env::load(ws.root()).unwrap();
    let set = edited(&ws, |set| change_configuration(set, "api", |c| c["Scope"] = json!("edited")));

    assert!(actions::token_status_in_set(Some(ws.root()), ws.root(), &unedited, "dev", "api", &session).held);
    assert!(!actions::token_status_in_set(Some(ws.root()), ws.root(), &set, "dev", "api", &session).held);
}

#[tokio::test]
async fn turning_acquire_automatically_off_or_on_keeps_the_token_it_does_not_change_which_token_one_gets() {
    let server = server(&[expiring("saved", 3600)]).await;
    let ws = workspace(&server);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    acquire_now(&ctx, "api").await.unwrap();

    let set = edited(&ws, |set| {
        change_configuration(set, "api", |c| {
            c.insert("Acquire Automatically".into(), json!(false));
        })
    });

    let status = actions::token_status_in_set(Some(ws.root()), ws.root(), &set, "dev", "api", &session);
    assert!(status.held);
    assert!(!status.acquired_by_send);
}
