//! An Auth configuration saved through the environment set, as the Environments modal's
//! form saves one (#272), is read by a send exactly like a hand-written one: the set is
//! saved with `env::save_folder`, then `.http` text using `{{$auth.token("name")}}` is
//! sent the way every send goes, against a mock server playing both the API and the
//! identity provider. Observed as what the two received and what the files hold.

mod oauth;

use std::sync::Arc;

use httpdesk_core::env::{self, AuthConfigurationEntry, EnvVar, Environment, EnvironmentSet};
use httpdesk_core::session::Session;
use oauth::*;
use serde_json::{json, Value};

/// A request to `api` with configuration `name`'s token as its Bearer token.
fn bearer(api: &str, name: &str) -> String {
    format!("GET {api}/me\nAuthorization: Bearer {{{{$auth.token(\"{name}\")}}}}\n")
}

/// What the form writes for a new client-credentials configuration whose client secret
/// the user typed: the entry with a reference, and the value as a Secret beside it.
fn form_written(provider: &str, secret: &str) -> Environment {
    let entry = json!({
        "Type": "OAuth2",
        "Grant Type": "Client Credentials",
        "Token URL": format!("{provider}{TOKEN_PATH}"),
        "Client ID": "my-client",
        "Client Secret": "{{clientSecret}}",
        "Scope": "read write"
    });
    Environment {
        name: "dev".into(),
        variables: vec![EnvVar {
            name: "clientSecret".into(),
            value: secret.into(),
            secret: true,
            ..Default::default()
        }],
        auth_configurations: vec![AuthConfigurationEntry {
            name: "api".into(),
            value: entry.as_object().unwrap().clone(),
        }],
        ..Default::default()
    }
}

fn read_json(path: &std::path::Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[tokio::test]
async fn a_saved_auth_configuration_acquires_a_token_like_a_hand_written_one() {
    let server = server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    let set = EnvironmentSet { environments: vec![form_written(&server.uri(), "s3cr3t")], ..Default::default() };
    env::save_folder(ws.root(), ws.root(), &set, |_, _| {}).unwrap();

    // The shared file is what a user following the JetBrains convention would have written.
    assert_eq!(
        read_json(&ws.root().join(env::ENV_FILE)),
        json!({ "dev": with_auth("api", client_credentials(&server.uri())) })
    );
    assert!(!std::fs::read_to_string(ws.root().join(env::ENV_FILE)).unwrap().contains("s3cr3t"));

    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let sent = send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "api"), 0).await.unwrap();

    assert_eq!(sent.response.status, 200);
    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer tok-1"));
    let requests = token_requests(&server).await;
    assert_eq!(requests.len(), 1);
    assert_eq!(basic(&requests[0]), Some(("my-client".to_string(), "s3cr3t".to_string())));
    assert_eq!(
        form(&requests[0]),
        [("grant_type".to_string(), "client_credentials".to_string()), ("scope".to_string(), "read write".to_string())]
    );
}

#[tokio::test]
async fn a_saved_authorization_code_configuration_of_a_public_client_signs_in_and_is_sent_with_the_token() {
    let server = sign_in_server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    // What the form writes for the authorization code grant (#275) with the Client
    // Secret left empty and PKCE turned off: no `Client Secret` key and no Secret.
    let entry = json!({
        "Type": "OAuth2",
        "Grant Type": "Authorization Code",
        "Auth URL": format!("{}{AUTHORIZE_PATH}", server.uri()),
        "Token URL": format!("{}{TOKEN_PATH}", server.uri()),
        "Redirect URL": format!("http://localhost:{}/callback", free_port()),
        "Client ID": "desk-app",
        "Scope": "openid read",
        "PKCE": false
    });
    let environment = Environment {
        name: "dev".into(),
        auth_configurations: vec![AuthConfigurationEntry {
            name: "login".into(),
            value: entry.as_object().unwrap().clone(),
        }],
        ..Default::default()
    };
    let set = EnvironmentSet { environments: vec![environment], ..Default::default() };
    env::save_folder(ws.root(), ws.root(), &set, |_, _| {}).unwrap();
    assert_eq!(read_json(&ws.root().join(env::ENV_FILE)), json!({ "dev": with_auth("login", entry) }));
    assert!(!ws.root().join(env::PRIVATE_ENV_FILE).exists());

    let session = Arc::new(Session::default());
    let browser = Browser::default();
    let ctx = signing_in(ws.root(), Some("dev"), &session, browser.signing_in());
    let sent = send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "login"), 0).await.unwrap();

    assert_eq!(sent.response.status, 200);
    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer tok-1"));
    // The sign-in asked as the entry says: this client, no PKCE challenge.
    let asked = query(&browser.opened()[0]);
    assert_eq!(asked["client_id"], "desk-app");
    assert_eq!(asked["scope"], "openid read");
    assert!(!asked.contains_key("code_challenge"));
    // A public client: the token request names the client in its body and has no secret.
    let requests = token_requests(&server).await;
    assert_eq!(requests.len(), 1);
    assert_eq!(basic(&requests[0]), None);
    let body = form(&requests[0]);
    assert!(body.contains(&("client_id".to_string(), "desk-app".to_string())));
    assert!(!body.iter().any(|(name, _)| name == "client_secret" || name == "code_verifier"));
}

#[tokio::test]
async fn a_configuration_copied_to_another_environment_and_renamed_is_used_from_there() {
    let server = server(&[token("tok-prod")]).await;
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials(&server.uri())), "prod": {} }))
        .private_env("", json!({ "prod": { "clientSecret": "prod-secret" } }));

    // "Copy to another environment", then a rename there: both are edits to the set.
    let mut set = env::load(ws.root()).unwrap();
    let mut copy = set.environments.iter().find(|e| e.name == "dev").unwrap().auth_configurations[0].clone();
    copy.name = "orders".into();
    set.environments.iter_mut().find(|e| e.name == "prod").unwrap().auth_configurations.push(copy);
    env::save_folder(ws.root(), ws.root(), &set, |_, _| {}).unwrap();

    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("prod"), &session);
    send_one(&ctx, &ws.file("a.http"), &bearer(&server.uri(), "orders"), 0).await.unwrap();

    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer tok-prod"));
    // The copy uses its own environment's Secret.
    let requests = token_requests(&server).await;
    assert_eq!(basic(&requests[0]), Some(("my-client".to_string(), "prod-secret".to_string())));
}
