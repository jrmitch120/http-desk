//! Auth configuration problems are reported, and looking never acquires (#268):
//! `.http` text using `{{$auth.token("name")}}` or `{{$auth.idToken("name")}}`, sent the
//! way every send goes (`send::send`) with a real Session, against a mock server
//! playing both the API and the identity provider, with an environment file whose
//! configuration can't be used as it is, or needs no identity provider at all
//! (`"Type": "Mock"`). Observed as the error the send gives (as the UI gets it), its
//! warnings, what the two servers received, what the preview shows and what History
//! would store.

mod oauth;

use std::sync::Arc;

use httpdesk_core::exec::{self, ExecError, RequestPreview};
use httpdesk_core::history::{self, Finished};
use httpdesk_core::send::{self, Attempt};
use httpdesk_core::session::Session;
use httpdesk_core::vars::SECRET_MARKS;
use oauth::*;
use serde_json::{json, Value};
use wiremock::MockServer;

const SECRET: &str = "s3cr3t/+=";

/// A workspace whose `dev` environment has Auth configuration `api`, as given, and
/// Secret `clientSecret`.
fn workspace(configuration: Value) -> Workspace {
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", configuration) }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    ws
}

/// A request to `server`'s API at `/me` whose Bearer token is `reference` (what goes
/// between the braces).
fn bearer(server: &MockServer, reference: &str) -> String {
    format!("GET {}/me\nAuthorization: Bearer {{{{{reference}}}}}\n", server.uri())
}

const TOKEN: &str = "$auth.token(\"api\")";
const ID_TOKEN: &str = "$auth.idToken(\"api\")";

/// A send's error as the UI gets it: `{ kind, message, details }`.
fn shown(error: &ExecError) -> Value {
    serde_json::to_value(error).unwrap()
}

/// The `Authorization` headers the API at `/me` was sent, in order.
async fn authorizations(server: &MockServer) -> Vec<String> {
    received(server, "/me").await.iter().map(|r| header(r, "authorization").unwrap_or_default()).collect()
}

/// What a send of a request using `reference`, in a workspace whose configuration
/// `api` is `configuration`, is refused with, having checked that nothing at all was
/// sent, to the identity provider or to the API.
async fn refused(configuration: Value, reference: &str) -> Value {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace(configuration);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, reference), 0).await.err().expect("it was sent");

    assert!(server.received_requests().await.unwrap().is_empty(), "something was sent: {error}");
    let shown = shown(&error);
    assert_eq!(shown["kind"], "auth", "{error}");
    shown
}

/// The preview of request 0 of `text` with `dev` selected, as the UI asks for it.
fn preview(ws: &Workspace, session: &Session, text: &str) -> RequestPreview {
    let out = outgoing(&ws.file("a.http"), text, 0);
    let scope = send::scope(Some(ws.root()), Some("dev"), session, &out).unwrap();
    exec::preview(&out.request, scope.resolver)
}

#[tokio::test]
async fn a_reference_to_either_token_of_a_configuration_the_environment_lacks_says_which_and_where() {
    let server = server(&[token("tok-1")]).await;
    let ws = workspace(client_credentials(&server.uri()));
    let session = Arc::new(Session::default());

    for member in ["token", "idToken"] {
        let text = bearer(&server, &format!("$auth.{member}(\"nope\")"));
        let in_dev = send_one(&context(ws.root(), Some("dev"), &session), &ws.file("a.http"), &text, 0).await;
        let in_none = send_one(&context(ws.root(), None, &session), &ws.file("a.http"), &text, 0).await;

        let in_dev = shown(&in_dev.err().unwrap());
        assert_eq!(in_dev["kind"], "auth");
        assert_eq!(in_dev["details"], json!({ "name": "nope", "reason": "noConfiguration", "environment": "dev" }));
        let message = in_dev["message"].as_str().unwrap();
        assert!(message.contains("no Auth configuration `nope` in environment `dev`"), "{message}");
        let in_none = shown(&in_none.err().unwrap());
        assert_eq!(in_none["details"], json!({ "name": "nope", "reason": "noEnvironment" }));
        assert!(in_none["message"].as_str().unwrap().contains("no environment is selected"), "{in_none}");

        // Looking says the same and asks nobody anything.
        let previewed = preview(&ws, &session, &text);
        assert_eq!(shown(&previewed.error.unwrap())["details"]["reason"], "noConfiguration");
        assert!(previewed.warnings.is_empty(), "not an Undefined variable: {:?}", previewed.warnings);
    }
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn a_grant_type_httpdesk_does_not_support_is_refused_naming_it() {
    for grant in ["Implicit", "Password", "Device Authorization", "implicit"] {
        let configuration = with_key(client_credentials("http://idp.invalid"), "Grant Type", json!(grant));

        let shown = refused(configuration, TOKEN).await;

        assert_eq!(shown["details"], json!({ "name": "api", "reason": "unsupportedGrant", "value": grant }));
        let message = shown["message"].as_str().unwrap();
        assert!(message.contains(&format!("\"Grant Type\": \"{grant}\"")), "{message}");
        assert!(message.contains("\"Client Credentials\" or \"Authorization Code\""), "{message}");
    }
}

#[tokio::test]
async fn a_type_that_is_neither_oauth2_nor_mock_is_refused_naming_it() {
    let configuration = with_key(client_credentials("http://idp.invalid"), "Type", json!("SAML"));

    let shown = refused(configuration, TOKEN).await;

    assert_eq!(shown["details"], json!({ "name": "api", "reason": "unsupportedType", "value": "SAML" }));
    let message = shown["message"].as_str().unwrap();
    assert!(message.contains("\"Type\": \"SAML\"") && message.contains("\"OAuth2\" or \"Mock\""), "{message}");
}

#[tokio::test]
async fn a_missing_required_key_is_refused_naming_the_key() {
    let client_credentials = client_credentials("http://idp.invalid");
    let authorization_code =
        with_key(authorization_code("http://idp.invalid", 8765), "Client Secret", json!("{{clientSecret}}"));
    // `"Client Credentials": "none"` leaves the client's secret out of the token request,
    // so only the secret can then be missing: the client is still named by its ID.
    let without_credentials = with_key(client_credentials.clone(), "Client Credentials", json!("none"));
    let cases = [
        (&without_credentials, "Client ID"),
        (&without_credentials, "Token URL"),
        (&client_credentials, "Type"),
        (&client_credentials, "Grant Type"),
        (&client_credentials, "Client ID"),
        (&client_credentials, "Token URL"),
        (&client_credentials, "Client Secret"),
        (&authorization_code, "Client ID"),
        (&authorization_code, "Token URL"),
        (&authorization_code, "Auth URL"),
        (&authorization_code, "Redirect URL"),
    ];
    for (configuration, key) in cases {
        let mut without = configuration.clone();
        without.as_object_mut().unwrap().remove(key);
        // Empty is missing too.
        for configuration in [without, with_key(configuration.clone(), key, json!("  "))] {
            let shown = refused(configuration, TOKEN).await;

            assert_eq!(shown["details"], json!({ "name": "api", "reason": "missingKey", "key": key }));
            let message = shown["message"].as_str().unwrap();
            assert!(message.contains(&format!("Auth configuration `api` has no \"{key}\"")), "{message}");
        }
    }
}

#[tokio::test]
async fn type_and_grant_type_are_read_whatever_their_case() {
    let server = server(&[token("tok-1")]).await;
    let configuration = with_key(client_credentials(&server.uri()), "Type", json!("oauth2"));
    let ws = workspace(with_key(configuration, "Grant Type", json!("CLIENT credentials")));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, TOKEN), 0).await.unwrap();

    assert_eq!(authorizations(&server).await, ["Bearer tok-1"]);
}

#[tokio::test]
async fn the_grant_and_use_of_an_authorization_code_configuration_are_read_whatever_their_case() {
    let server = sign_in_server(&[token("tok-1")]).await;
    let configuration = with_key(authorization_code(&server.uri(), free_port()), "Type", json!("OAUTH2"));
    let configuration = with_key(configuration, "Grant Type", json!("authorization CODE"));
    let parameters = json!({ "audience": { "Value": "orders", "Use": "in TOKEN request" } });
    let ws = workspace(with_key(configuration, "Custom Request Parameters", parameters));
    let session = Arc::new(Session::default());
    let browser = Browser::default();
    let ctx = signing_in(ws.root(), Some("dev"), &session, browser.signing_in());

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, TOKEN), 0).await.unwrap();

    assert_eq!(authorizations(&server).await, ["Bearer tok-1"]);
    assert!(!query(&browser.opened()[0]).contains_key("audience"), "{:?}", browser.opened());
    let request = token_requests(&server).await.pop().unwrap();
    assert!(form(&request).contains(&("audience".to_string(), "orders".to_string())), "{:?}", form(&request));
}

#[tokio::test]
async fn a_mock_configuration_gives_its_own_tokens_and_asks_no_identity_provider() {
    let server = server(&[token("from-the-provider")]).await;
    // Whatever its case; the keys of the grant it stands in for may stay beside it.
    let configuration = with_key(client_credentials(&server.uri()), "Type", json!("mock"));
    let configuration = with_key(configuration, "Token", json!("mock-access-7Qz9"));
    let ws = workspace(with_key(configuration, "ID Token", json!("mock-id-8Rw1")));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let text =
        format!("GET {}/me\nAuthorization: Bearer {{{{{TOKEN}}}}}\nX-Id-Token: {{{{{ID_TOKEN}}}}}\n", server.uri());

    // Before a send: as written, and no problem. Like any Acquired token, it is the send that gets it.
    let before = preview(&ws, &session, &text);
    assert!(before.error.is_none() && before.warnings.is_empty(), "{before:?}");
    assert_eq!(before.headers[0].1, format!("Bearer {{{{{TOKEN}}}}}"));

    let sent = send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();

    assert!(sent.response.warnings.is_empty(), "{:?}", sent.response.warnings);
    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "authorization").as_deref(), Some("Bearer mock-access-7Qz9"));
    assert_eq!(header(&me, "x-id-token").as_deref(), Some("mock-id-8Rw1"));
    assert!(token_requests(&server).await.is_empty(), "a Mock configuration made a token request");
    // Masked like an Acquired token wherever the request is shown.
    let after = preview(&ws, &session, &text);
    let (open, close) = SECRET_MARKS;
    assert_eq!(after.headers[0].1, format!("Bearer {open}mock-access-7Qz9{close}"));
    assert_eq!(after.headers[1].1, format!("{open}mock-id-8Rw1{close}"));
    assert_eq!(server.received_requests().await.unwrap().len(), 1, "a preview made a request");
}

#[tokio::test]
async fn history_masks_the_tokens_of_a_mock_configuration() {
    let server = server(&[]).await;
    let ws = workspace(json!({ "Type": "Mock", "Token": "mock-access-7Qz9", "ID Token": "mock-id-8Rw1" }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let text = format!(
        "POST {}/items?id_token={{{{{ID_TOKEN}}}}}\nAuthorization: Bearer {{{{{TOKEN}}}}}\n\nid={{{{{ID_TOKEN}}}}}\n",
        server.uri()
    );
    let store_dir = tempfile::tempdir().unwrap();
    let store = history::Store::open(&store_dir.path().join(history::FILE_NAME)).unwrap();

    let attempt = Attempt::for_history();
    let out = outgoing(&ws.file("a.http"), &text, 0);
    let pending = history::Pending::begin(Some(ws.root()), &out).unwrap();
    let sent = send::send_attempt(&ctx, out, |_| {}, &attempt).await.unwrap();
    store.record(&pending.finish(&attempt, Finished::Sent(&sent)).unwrap()).unwrap();

    let entries = store.list(ws.root(), &history::Query::default()).unwrap();
    let entry = store.get(ws.root(), entries[0].id).unwrap().unwrap();
    assert_eq!(entry.request.url, format!("{}/items?id_token=••••••••", server.uri()));
    assert!(entry.request.headers.contains(&("Authorization".to_string(), "••••••••".to_string())));
    assert_eq!(entry.request.body_preview.as_deref(), Some("id=••••••••"));
    drop(store);
    for file in std::fs::read_dir(store_dir.path()).unwrap() {
        let bytes = String::from_utf8_lossy(&std::fs::read(file.unwrap().path()).unwrap()).into_owned();
        assert!(!bytes.contains("mock-access-7Qz9") && !bytes.contains("mock-id-8Rw1"), "the store holds a token");
    }
}

#[tokio::test]
async fn use_id_token_makes_auth_token_yield_the_id_token_of_a_mock_configuration() {
    let server = server(&[]).await;
    let configuration = json!({ "Type": "Mock", "Token": "mock-access", "ID Token": "mock-id", "Use ID Token": true });
    let ws = workspace(configuration);
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    send_one(&ctx, &ws.file("a.http"), &bearer(&server, TOKEN), 0).await.unwrap();

    assert_eq!(authorizations(&server).await, ["Bearer mock-id"]);
}

#[tokio::test]
async fn an_edited_mock_token_is_the_one_the_next_send_uses() {
    let server = server(&[]).await;
    let ws = workspace(json!({ "Type": "Mock", "Token": "first" }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let text = bearer(&server, TOKEN);

    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();
    ws.public_env("", json!({ "dev": with_auth("api", json!({ "Type": "Mock", "Token": "second" })) }));
    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();

    assert_eq!(authorizations(&server).await, ["Bearer first", "Bearer second"]);
}

#[tokio::test]
async fn a_mock_configuration_with_no_token_is_reported_and_one_with_no_id_token_when_that_is_what_is_read() {
    let shown = refused(json!({ "Type": "Mock", "ID Token": "mock-id" }), TOKEN).await;
    assert_eq!(shown["details"], json!({ "name": "api", "reason": "missingKey", "key": "Token" }));

    let shown = refused(json!({ "Type": "Mock", "Token": "mock-access" }), ID_TOKEN).await;
    assert_eq!(shown["details"], json!({ "name": "api", "reason": "noIdToken" }));
    assert!(shown["message"].as_str().unwrap().contains("no ID token for Auth configuration `api`"), "{shown}");

    let shown = refused(json!({ "Type": "Mock", "Token": "mock-access", "Use ID Token": true }), TOKEN).await;
    assert_eq!(shown["details"], json!({ "name": "api", "reason": "noIdToken" }));
}

#[tokio::test]
async fn keys_httpdesk_does_not_act_on_are_reported_when_the_configuration_is_used_and_the_request_is_sent() {
    let server = server(&[token("tok-1")]).await;
    let configuration =
        with_key(client_credentials(&server.uri()), "Custom Request Headers", json!({ "X-Tenant": "acme" }));
    let configuration = with_key(configuration, "Username", json!("ada"));
    // Keys it does act on, or will for another grant or `Type`, are none of them.
    let configuration = with_key(configuration, "Client Credentials", json!("basic"));
    let configuration = with_key(configuration, "Acquire Automatically", json!(true));
    let configuration = with_key(configuration, "Redirect URL", json!("http://localhost:8765/callback"));
    let ws = workspace(with_key(configuration, "Token", json!("unused")));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let expected = "Auth configuration `api` has keys HttpDesk doesn't act on: \"Custom Request Headers\", \
                    \"Username\". They are kept in the environment file and ignored.";

    let text = format!("{}\n###\nGET {}/open\n", bearer(&server, TOKEN), server.uri());
    assert_eq!(preview(&ws, &session, &text).warnings, [expected], "the preview says what a send would");
    let sent = send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();
    // A request that doesn't use the configuration isn't told about it.
    let other = send_one(&ctx, &ws.file("a.http"), &text, 1).await.unwrap();

    assert_eq!(sent.response.warnings, [expected]);
    assert_eq!(authorizations(&server).await, ["Bearer tok-1"], "it is sent all the same");
    assert!(other.response.warnings.is_empty(), "{:?}", other.response.warnings);
}

#[tokio::test]
async fn a_variable_that_reads_from_this_computer_is_not_resolved_inside_a_configuration() {
    // Set for this process: what a cloned repository's environment file would be after.
    std::env::set_var("HTTPDESK_268_PRIVATE", "from-this-computer");
    let server = server(&[token("tok-1")]).await;
    let token_url = format!("{}{TOKEN_PATH}", server.uri());
    let cases = [
        (
            "Token URL",
            json!(format!("{token_url}?leak={{{{$processEnv HTTPDESK_268_PRIVATE}}}}")),
            "$processEnv HTTPDESK_268_PRIVATE",
        ),
        ("Client ID", json!("{{$env.HTTPDESK_268_PRIVATE}}"), "$env.HTTPDESK_268_PRIVATE"),
        ("Scope", json!("{{$dotenv HTTPDESK_268_PRIVATE}}"), "$dotenv HTTPDESK_268_PRIVATE"),
        // Through a variable of the environment, too.
        ("Client ID", json!("{{indirect}}"), "$processEnv HTTPDESK_268_PRIVATE"),
        (
            "Custom Request Parameters",
            json!({ "audience": "{{$env.HTTPDESK_268_PRIVATE}}" }),
            "$env.HTTPDESK_268_PRIVATE",
        ),
    ];
    for (key, value, variable) in cases {
        let ws = Workspace::new();
        let configuration = with_key(client_credentials(&server.uri()), key, value);
        // Read whatever else is wrong with the configuration.
        let configuration = with_key(configuration, "Grant Type", json!("Authorization Code"));
        let configuration = with_key(configuration, "Auth URL", json!(format!("{}{AUTHORIZE_PATH}", server.uri())));
        let configuration =
            with_key(configuration, "Redirect URL", json!(format!("http://localhost:{}/cb", free_port())));
        let dev = with_key(with_auth("api", configuration), "indirect", json!("{{$processEnv HTTPDESK_268_PRIVATE}}"));
        ws.public_env("", json!({ "dev": dev })).private_env("", json!({ "dev": { "clientSecret": SECRET } }));
        std::fs::write(ws.root().join(".env"), "HTTPDESK_268_PRIVATE=from-dotenv\n").unwrap();
        let session = Arc::new(Session::default());
        let browser = Browser::default();
        let ctx = signing_in(ws.root(), Some("dev"), &session, browser.signing_in());

        let error = send_one(&ctx, &ws.file("a.http"), &bearer(&server, TOKEN), 0).await.err().expect("it was sent");

        let shown = shown(&error);
        let key = if key == "Custom Request Parameters" { "Custom Request Parameters.audience" } else { key };
        let expected =
            json!({ "name": "api", "reason": "readsOutside", "key": key, "variable": format!("{{{{{variable}}}}}") });
        assert_eq!(shown["details"], expected, "{error}");
        let message = shown["message"].as_str().unwrap();
        assert!(message.contains(&format!("uses {{{{{variable}}}}} in \"{key}\"")), "{message}");
        assert!(!message.contains("from-this-computer") && !message.contains("from-dotenv"), "{message}");
        assert!(browser.opened().is_empty(), "the browser was opened: {:?}", browser.opened());
    }
    assert!(server.received_requests().await.unwrap().is_empty(), "something was sent");
}

#[tokio::test]
async fn environment_variables_secrets_and_generated_values_still_resolve_inside_a_configuration() {
    let server = server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    let configuration = with_key(client_credentials("{{idp}}"), "Scope", json!("{{$random.integer(7, 8)}} {{scope}}"));
    let dev = with_key(with_auth("api", configuration), "idp", json!(server.uri()));
    ws.public_env("", json!({ "$shared": { "scope": "orders:read" }, "dev": dev }))
        .private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    // The request itself may read from this computer as it always could.
    std::env::set_var("HTTPDESK_268_OWN", "mine");
    let text = format!("{}X-Own: {{{{$processEnv HTTPDESK_268_OWN}}}}\n", bearer(&server, TOKEN));

    send_one(&ctx, &ws.file("a.http"), &text, 0).await.unwrap();

    let request = token_requests(&server).await.pop().unwrap();
    assert_eq!(basic(&request), Some(("my-client".to_string(), SECRET.to_string())));
    assert_eq!(form(&request)[1], ("scope".to_string(), "7 orders:read".to_string()));
    let me = received(&server, "/me").await.pop().unwrap();
    assert_eq!(header(&me, "x-own").as_deref(), Some("mine"));
}

#[tokio::test]
async fn a_redirect_url_with_no_port_of_its_own_is_refused_wherever_else_it_mentions_one() {
    let not_listenable = [
        "http://localhost/callback?next=//localhost:80/",
        "http://localhost/callback#//localhost:80",
        "http://localhost/a//localhost:80/b",
        "http://127.0.0.1?to=http://127.0.0.1:80",
        "http://localhost:0/callback",
        "http://user@localhost:80/callback",
        // User information is refused whatever the port.
        "http://user@localhost:8765/callback",
        "http://localhost\\//localhost:80",
    ];
    for url in not_listenable {
        let configuration = with_key(authorization_code("http://idp.invalid", 1), "Redirect URL", json!(url));

        let shown = refused(configuration, TOKEN).await;

        assert_eq!(shown["details"], json!({ "name": "api", "reason": "redirectNotLoopback", "url": url }));
    }
}

#[tokio::test]
async fn a_problem_with_one_configuration_does_not_stop_a_request_that_uses_another() {
    let server = server(&[token("tok-1")]).await;
    let ws = Workspace::new();
    let broken = with_key(client_credentials(&server.uri()), "Grant Type", json!("Password"));
    let auth = json!({ "Security": { "Auth": { "api": client_credentials(&server.uri()), "old": broken } } });
    ws.public_env("", json!({ "dev": auth })).private_env("", json!({ "dev": { "clientSecret": SECRET } }));
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);

    let sent = send_one(&ctx, &ws.file("a.http"), &bearer(&server, TOKEN), 0).await.unwrap();

    assert_eq!(sent.response.status, 200);
    assert!(sent.response.warnings.is_empty(), "{:?}", sent.response.warnings);
}
