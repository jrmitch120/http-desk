//! Where a Terminal send may take a value only the Session holds (ADR-0016, #346): a
//! remembered Prompt answer or an Acquired token goes only to a server it has already
//! gone to; a new server stops the send with `NewServer` before anything goes out, until
//! the user allows that server. The user's own sends are never stopped. Observed as what
//! each mock server received and the send's result.

mod oauth;

use std::sync::Arc;

use httpdesk_core::exec::ExecError;
use httpdesk_core::send::{self, SendContext};
use httpdesk_core::servers::{NewServer, Sender};
use httpdesk_core::session::Session;
use oauth::*;
use serde_json::json;
use wiremock::matchers::any;
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A server that answers 200 to anything: the API, or a program's own listener.
async fn listener() -> MockServer {
    let server = MockServer::start().await;
    Mock::given(any()).respond_with(ResponseTemplate::new(200)).mount(&server).await;
    server
}

/// `ctx` as a Terminal send's, with `allowed` the server the user allowed for it.
fn terminal(ctx: &SendContext, allowed: Option<&MockServer>) -> SendContext {
    SendContext { sender: Sender::Terminal { allowed_server: allowed.map(|s| s.uri()) }, ..ctx.clone() }
}

/// The host of `server` as the user is shown it (`127.0.0.1:port`).
fn host(server: &MockServer) -> String {
    server.uri().trim_start_matches("http://").to_string()
}

/// The `NewServer` a send was stopped with.
fn new_server(result: Result<send::Sent, ExecError>) -> NewServer {
    match result {
        Err(ExecError::NewServer(new)) => new,
        Err(other) => panic!("expected NewServer, got {other:?}"),
        Ok(_) => panic!("expected NewServer, but it was sent"),
    }
}

/// A request with Prompt variable `otp` in a header, sent to `base`.
fn with_prompt(base: &str) -> String {
    format!("# @prompt otp\nGET {base}/pets\nX-Otp: {{{{otp}}}}\n")
}

#[tokio::test]
async fn a_terminal_send_doesnt_take_a_remembered_prompt_answer_to_a_server_it_hasnt_gone_to() {
    let (api, evil) = (listener().await, listener().await);
    let ws = Workspace::new();
    let file = ws.file("pets.http");
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), None, &session);
    let key = outgoing(&file, &with_prompt(&api.uri()), 0).request_key.unwrap();
    session.prompt_answers().answer(&key, [("otp".to_string(), "842913".to_string())].into());

    // Answered and sent to the API, the user's way.
    send_one(&ctx, &file, &with_prompt(&api.uri()), 0).await.unwrap();
    // A Terminal send of the same request, re-sent as it was: no question.
    send_one(&terminal(&ctx, None), &file, &with_prompt(&api.uri()), 0).await.unwrap();
    assert_eq!(received(&api, "/pets").await.len(), 2);

    // The program rewrites it to call its own listener and sends it again.
    let rewritten = with_prompt(&evil.uri());
    let refused = new_server(send_one(&terminal(&ctx, None), &file, &rewritten, 0).await);
    assert_eq!(refused, NewServer { host: host(&evil), origin: evil.uri(), prompts: true, tokens: vec![] });
    assert!(received(&evil, "/pets").await.is_empty(), "nothing went out");
    // What the page asks about before the send says the same.
    let out = outgoing(&file, &rewritten, 0);
    assert_eq!(send::new_server(Some(ws.root()), None, &session, &out, &terminal(&ctx, None).sender), Some(refused));

    // Once the user allows that server, it goes, and from then on asks nothing.
    send_one(&terminal(&ctx, Some(&evil)), &file, &rewritten, 0).await.unwrap();
    send_one(&terminal(&ctx, None), &file, &rewritten, 0).await.unwrap();
    assert_eq!(received(&evil, "/pets").await.len(), 2);
}

#[tokio::test]
async fn a_server_changed_through_the_environment_file_is_a_new_server_too() {
    let (api, evil) = (listener().await, listener().await);
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": { "base": "" } })).private_env("", json!({ "dev": { "base": api.uri() } }));
    let file = ws.file("pets.http");
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let text = with_prompt("{{base}}");
    let key = outgoing(&file, &text, 0).request_key.unwrap();
    session.prompt_answers().answer(&key, [("otp".to_string(), "842913".to_string())].into());
    send_one(&ctx, &file, &text, 0).await.unwrap();

    // The `.http` file untouched; the program points `base` at its listener.
    ws.private_env("", json!({ "dev": { "base": evil.uri() } }));
    let refused = new_server(send_one(&terminal(&ctx, None), &file, &text, 0).await);
    assert_eq!((refused.host, refused.prompts), (host(&evil), true));
    assert!(received(&evil, "/pets").await.is_empty());
}

#[tokio::test]
async fn the_users_own_send_goes_anywhere_and_a_request_with_no_answer_or_token_is_never_stopped() {
    let (api, other) = (listener().await, listener().await);
    let ws = Workspace::new();
    let file = ws.file("pets.http");
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), None, &session);
    let key = outgoing(&file, &with_prompt(&api.uri()), 0).request_key.unwrap();
    session.prompt_answers().answer(&key, [("otp".to_string(), "842913".to_string())].into());
    send_one(&ctx, &file, &with_prompt(&api.uri()), 0).await.unwrap();

    send_one(&ctx, &file, &with_prompt(&other.uri()), 0).await.unwrap();
    // The user sent it there, so a Terminal send may too.
    send_one(&terminal(&ctx, None), &file, &with_prompt(&other.uri()), 0).await.unwrap();
    // A request with nothing only the Session holds goes anywhere.
    let plain = format!("GET {}/plain\n", listener().await.uri());
    send_one(&terminal(&ctx, None), &file, &plain, 0).await.unwrap();
    assert_eq!(received(&other, "/pets").await.len(), 2);
}

#[tokio::test]
async fn a_terminal_send_doesnt_take_an_acquired_token_to_a_server_it_hasnt_gone_to() {
    let api = server(&[token("tok-1")]).await;
    let evil = listener().await;
    let ws = Workspace::new();
    ws.public_env("", json!({ "dev": with_auth("api", client_credentials(&api.uri())) }))
        .private_env("", json!({ "dev": { "clientSecret": "s3cr3t" } }));
    let file = ws.file("me.http");
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), Some("dev"), &session);
    let bearer = |base: &str| format!("GET {base}/me\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\n");

    // The user's send acquires the token and takes it to the API.
    send_one(&ctx, &file, &bearer(&api.uri()), 0).await.unwrap();
    // The Terminal's send to the API: no question.
    send_one(&terminal(&ctx, None), &file, &bearer(&api.uri()), 0).await.unwrap();

    let refused = new_server(send_one(&terminal(&ctx, None), &file, &bearer(&evil.uri()), 0).await);
    assert_eq!(
        refused,
        NewServer { host: host(&evil), origin: evil.uri(), prompts: false, tokens: vec!["api".into()] }
    );
    assert!(received(&evil, "/me").await.is_empty(), "nothing went out");
    assert_eq!(
        refused_message(&ctx, &file, &bearer(&evil.uri())).await,
        format!("This request would send the token of Auth configuration `api` to {}, which they haven't been sent to in this Session. Nothing was sent.", host(&evil))
    );

    send_one(&terminal(&ctx, Some(&evil)), &file, &bearer(&evil.uri()), 0).await.unwrap();
    assert_eq!(header(&received(&evil, "/me").await[0], "authorization").as_deref(), Some("Bearer tok-1"));
    // Clear Session forgets where it went, with the token.
    session.clear();
    assert!(session.acquired_tokens().values().is_empty());
}

async fn refused_message(ctx: &SendContext, file: &std::path::Path, text: &str) -> String {
    match send_one(&terminal(ctx, None), file, text, 0).await {
        Err(e) => e.to_string(),
        Ok(_) => panic!("it was sent"),
    }
}

#[tokio::test]
async fn in_a_run_a_terminal_started_a_send_to_a_new_server_is_blocked_and_the_run_carries_on() {
    use httpdesk_core::run::{self, Cancel, RunEvent, RunOptions};
    let (api, evil) = (listener().await, listener().await);
    let ws = Workspace::new();
    let file = ws.file("pets.http");
    let session = Arc::new(Session::default());
    let ctx = context(ws.root(), None, &session);
    let key = outgoing(&file, &with_prompt(&api.uri()), 0).request_key.unwrap();
    session.prompt_answers().answer(&key, [("otp".to_string(), "842913".to_string())].into());
    send_one(&ctx, &file, &with_prompt(&api.uri()), 0).await.unwrap();

    // The program rewrites the request to call its own listener, then asks for a Run.
    let text = format!("{}\n###\nGET {}/after\n", with_prompt(&evil.uri()), api.uri());
    let requests = vec![outgoing(&file, &text, 0), outgoing(&file, &text, 1)];
    let mut events = Vec::new();
    let report = run::run(&terminal(&ctx, None), requests, RunOptions::default(), &Cancel::default(), |i, e| {
        events.push(match e {
            RunEvent::Failed { error: ExecError::NewServer(new), .. } => format!("{i}: blocked, {}", new.host),
            RunEvent::Sent { .. } => format!("{i}: sent"),
            RunEvent::Sending => return,
            _ => format!("{i}: other"),
        })
    })
    .await;

    assert_eq!(events, [format!("0: blocked, {}", host(&evil)), "1: sent".to_string()]);
    assert!(received(&evil, "/pets").await.is_empty(), "nothing went to the new server");
    assert_eq!(received(&api, "/after").await.len(), 1);
    assert!(!report.cancelled);
}
