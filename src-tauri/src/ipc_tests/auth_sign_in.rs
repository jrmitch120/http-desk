//! Signing in over IPC (#273, ADR-0013): `send_request` for a request whose Auth
//! configuration uses the authorization code grant opens the identity provider's page
//! in the browser, says it is waiting (`sign-in-waiting` events for its run), and sends
//! once the redirect arrives; `cancel_request` ends the wait and closes the listener;
//! `run_requests` never opens a browser. The test app has no opener plugin: the
//! "browser" is a stand-in that is told the URL and, when asked to, calls the redirect.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Listener, Manager};

use super::{capture_server, json_server, Harness};

/// A workspace whose `dev` environment has an authorization-code Auth configuration
/// `api` (token endpoint at `token_url`, redirect on loopback `port`) and whose
/// `api.http` sends its token to `api_url`. Returns it with the request and its path.
pub(super) fn workspace(h: &Harness, token_url: &str, api_url: &str, port: u16) -> (tempfile::TempDir, Value, String) {
    let ws = tempfile::tempdir().unwrap();
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    let configuration = json!({
        "Type": "OAuth2",
        "Grant Type": "Authorization Code",
        "Auth URL": "https://idp.example.com/authorize",
        "Token URL": token_url,
        "Redirect URL": format!("http://127.0.0.1:{port}/callback"),
        "Client ID": "my-client"
    });
    let env = json!({ "dev": { "Security": { "Auth": { "api": configuration } } } });
    std::fs::write(root.join("http-client.env.json"), env.to_string()).unwrap();
    let path = root.join("api.http");
    std::fs::write(&path, format!("GET {api_url}/me\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\n")).unwrap();
    h.ok("open_workspace", json!({ "path": root }));
    let path = path.to_string_lossy().to_string();
    let file = h.ok("read_http_file", json!({ "path": path }));
    (ws, file["requests"][0].clone(), path)
}

/// A loopback port nothing listens on.
pub(super) fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

/// Replaces the browser by one that reports each URL it is asked to open.
pub(super) fn browser(h: &Harness) -> mpsc::Receiver<String> {
    let (tx, rx) = mpsc::channel();
    let tx = std::sync::Mutex::new(tx);
    h.app.state::<crate::AppState>().browser.replace(move |url| {
        let _ = tx.lock().unwrap().send(url.to_string());
        Ok(())
    });
    rx
}

/// What the identity provider does once the user has signed in at `authorization_url`:
/// sends the browser to its `redirect_uri` with a code and the `state` it was given.
pub(super) fn redirect_back(authorization_url: &str) {
    let url = tauri::Url::parse(authorization_url).unwrap();
    let asked = |name: &str| url.query_pairs().find(|(n, _)| n == name).unwrap().1.into_owned();
    let redirect = tauri::Url::parse(&asked("redirect_uri")).unwrap();
    let mut stream = TcpStream::connect(("127.0.0.1", redirect.port().unwrap())).unwrap();
    write!(
        stream,
        "GET {}?code=the-code&state={} HTTP/1.1\r\nhost: localhost\r\n\r\n",
        redirect.path(),
        asked("state")
    )
    .unwrap();
    let mut page = String::new();
    let _ = stream.read_to_string(&mut page);
    assert!(page.starts_with("HTTP/1.1 200") && page.contains("return to HttpDesk"), "{page}");
}

/// Every `sign-in-waiting` event, as it's emitted.
pub(super) fn waiting_events(h: &Harness) -> mpsc::Receiver<Value> {
    let (tx, rx) = mpsc::channel();
    h.webview.listen_any("sign-in-waiting", move |e| {
        let _ = tx.send(serde_json::from_str::<Value>(e.payload()).unwrap());
    });
    rx
}

fn send_args(request: &Value, path: &str, run_id: &str) -> Value {
    json!({ "runId": run_id, "request": request, "filePath": path, "fileVariables": [], "environment": "dev" })
}

#[test]
fn a_send_opens_the_browser_says_it_is_waiting_on_the_sign_in_and_is_sent_with_the_token() {
    let h = Harness::new();
    let (token_url, token_request) = json_server(r#"{"access_token":"tok-1","token_type":"Bearer"}"#);
    let (api_url, api_request) = capture_server();
    let (_ws, request, path) = workspace(&h, &token_url, &api_url, free_port());
    let (opened, events) = (browser(&h), waiting_events(&h));

    let webview = h.webview.clone();
    let args = send_args(&request, &path, "s1");
    let send = std::thread::spawn(move || super::call_on(&webview, "send_request", args));
    let url = opened.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(url.starts_with("https://idp.example.com/authorize?"), "{url}");
    assert_eq!(
        events.recv_timeout(Duration::from_secs(5)).unwrap(),
        json!({ "runId": "s1", "host": "idp.example.com" })
    );
    redirect_back(&url);

    let response = send.join().unwrap().unwrap();
    assert_eq!(response["status"], 200);
    assert!(token_request.recv().unwrap().contains("grant_type=authorization_code&code=the-code"));
    assert!(api_request.recv().unwrap().to_lowercase().contains("authorization: bearer tok-1"));
    assert_eq!(events.recv_timeout(Duration::from_secs(5)).unwrap(), json!({ "runId": "s1", "host": null }));
    assert!(opened.try_recv().is_err(), "one tab");
}

#[test]
fn cancelling_a_send_that_waits_on_a_sign_in_ends_it_and_closes_the_listener() {
    let h = Harness::new();
    let port = free_port();
    let (_ws, request, path) = workspace(&h, "http://127.0.0.1:9/token", "http://127.0.0.1:9", port);
    let opened = browser(&h);

    let webview = h.webview.clone();
    let args = send_args(&request, &path, "s2");
    let send = std::thread::spawn(move || super::call_on(&webview, "send_request", args));
    opened.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(TcpStream::connect(("127.0.0.1", port)).is_ok(), "the sign-in is listening");
    h.ok("cancel_request", json!({ "runId": "s2" }));

    let error = send.join().unwrap().unwrap_err();
    assert_eq!(error["message"], "Request cancelled");
    assert!(TcpStream::connect(("127.0.0.1", port)).is_err(), "the listener is closed");
}

#[test]
fn a_run_never_opens_the_browser_a_request_that_needs_a_sign_in_fails_as_blocked() {
    let h = Harness::new();
    let (_ws, request, path) = workspace(&h, "http://127.0.0.1:9/token", "http://127.0.0.1:9", free_port());
    let opened = browser(&h);
    let item =
        json!({ "request": request, "filePath": path, "fileVariables": [], "requestNames": [], "requestKey": "k0" });
    let selection = json!({ "requests": [item], "environment": "dev" });

    let summary = h.ok("run_requests", json!({ "runId": "r1", "selection": selection, "options": {} }));

    let report = &summary["requests"][0];
    assert_eq!(report["failure"]["reason"], "blocked", "{report}");
    assert!(report["failure"]["message"].as_str().unwrap().contains("Sign in first"), "{report}");
    assert!(opened.try_recv().is_err(), "no browser was opened");
}
