//! The Acquire actions over IPC (#270): `acquire_auth_token` (acquire or refresh, and
//! force acquire), `auth_token_status` and `last_token_request`, called as the Auth
//! editor calls them, against a local server playing the identity provider. Observed
//! as what the identity provider received, what the commands answer, the token a later
//! send carries, and that nothing of it is written to disk.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::{capture_server, Harness};

const SECRET: &str = "s3cr3t-of-the-client";

/// An identity provider on a background thread: each token request gets the next of
/// `answers` (a status and a body), the last one from then on. Returns its URL and the
/// raw requests it has received so far.
fn provider(answers: Vec<(u16, String)>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let received = Arc::new(Mutex::new(Vec::new()));
    let seen = received.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            stream.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            // The head, then as much body as it announces.
            while let Ok(n) = stream.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_ascii_lowercase();
                if let Some(head) = text.find("\r\n\r\n") {
                    let length = text[..head]
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:"))
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buf.len() >= head + 4 + length {
                        break;
                    }
                }
            }
            let count = {
                let mut seen = seen.lock().unwrap();
                seen.push(String::from_utf8_lossy(&buf).into_owned());
                seen.len()
            };
            let (status, body) = &answers[(count - 1).min(answers.len() - 1)];
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (url, received)
}

/// A token response for `token` that lasts an hour.
fn token(token: &str) -> (u16, String) {
    (200, json!({ "access_token": token, "token_type": "Bearer", "expires_in": 3600 }).to_string())
}

/// An open workspace whose `dev` environment has client-credentials Auth configuration
/// `api` at `provider`, with its client secret a Secret; `staging` has none.
fn workspace(h: &Harness, provider: &str) -> (tempfile::TempDir, PathBuf) {
    let ws = tempfile::tempdir().unwrap();
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    let api = json!({
        "Type": "OAuth2",
        "Grant Type": "Client Credentials",
        "Token URL": format!("{provider}/token"),
        "Client ID": "my-client",
        "Client Secret": "{{clientSecret}}"
    });
    let public = json!({ "dev": { "Security": { "Auth": { "api": api } } }, "staging": { "host": "s" } });
    std::fs::write(root.join("http-client.env.json"), public.to_string()).unwrap();
    let private = json!({ "dev": { "clientSecret": SECRET } });
    std::fs::write(root.join("http-client.private.env.json"), private.to_string()).unwrap();
    h.ok("open_workspace", json!({ "path": root }));
    (ws, root)
}

/// What the Auth editor passes for configuration `api` of a request in `root/a.http`.
fn of(root: &Path, environment: &str) -> Value {
    json!({ "filePath": root.join("a.http"), "environment": environment, "name": "api" })
}

/// The Acquire action for `api` in `dev`: "Force acquire" when `force`, else "Acquire or refresh".
fn acquire(h: &Harness, root: &Path, force: bool) -> Result<Value, Value> {
    let mut args = of(root, "dev");
    args["force"] = json!(force);
    args["runId"] = json!("acquire-1");
    h.call("acquire_auth_token", args)
}

fn status(h: &Harness, root: &Path, environment: &str) -> Value {
    h.ok("auth_token_status", of(root, environment))
}

/// Sends `GET /me` with `api`'s token as its Bearer token; the raw request, lower-cased.
fn send_me(h: &Harness, root: &Path) -> String {
    let (url, received) = capture_server();
    let path = root.join("a.http");
    std::fs::write(&path, format!("GET {url}/me\nAuthorization: Bearer {{{{$auth.token(\"api\")}}}}\n")).unwrap();
    let file = h.ok("read_http_file", json!({ "path": path }));
    let args = json!({ "runId": "s", "request": file["requests"][0], "filePath": path, "fileVariables": [], "environment": "dev" });
    h.ok("send_request", args);
    received.recv_timeout(Duration::from_secs(5)).unwrap().to_ascii_lowercase()
}

#[test]
fn acquire_or_refresh_obtains_a_token_only_when_none_is_valid_and_the_status_says_it_is_held_and_until_when() {
    let h = Harness::new();
    let (url, requests) = provider(vec![token("tok-1"), token("tok-2")]);
    let (_ws, root) = workspace(&h, &url);
    assert_eq!(
        status(&h, &root, "dev"),
        json!({ "held": false, "expiresAt": null, "refreshable": false, "acquiredBySend": true })
    );

    let acquired = acquire(&h, &root, false).unwrap();

    assert_eq!(acquired["held"], true, "{acquired}");
    // When it expires, as a UTC instant the page formats.
    let expires = acquired["expiresAt"].as_str().unwrap();
    assert!(expires.len() == 24 && expires.ends_with('Z'), "{expires}");
    assert_eq!(status(&h, &root, "dev"), acquired);
    // The token request is the client credentials grant's, to the configuration's Token URL.
    let raw = requests.lock().unwrap()[0].clone();
    assert!(raw.starts_with("POST /token "), "{raw}");
    assert!(raw.contains("grant_type=client_credentials"), "{raw}");

    // One is held and valid: nothing more is asked of the identity provider.
    assert_eq!(acquire(&h, &root, false).unwrap(), acquired);
    assert_eq!(requests.lock().unwrap().len(), 1);
    // The token is the one a send then uses, without acquiring again.
    assert!(send_me(&h, &root).contains("authorization: bearer tok-1"));
    assert_eq!(requests.lock().unwrap().len(), 1);
}

#[test]
fn force_acquire_always_obtains_a_new_token_which_the_next_send_uses() {
    let h = Harness::new();
    let (url, requests) = provider(vec![token("tok-1"), token("tok-2")]);
    let (_ws, root) = workspace(&h, &url);
    acquire(&h, &root, false).unwrap();

    let forced = acquire(&h, &root, true).unwrap();

    assert_eq!(forced["held"], true);
    assert_eq!(requests.lock().unwrap().len(), 2);
    assert!(send_me(&h, &root).contains("authorization: bearer tok-2"));
}

#[test]
fn the_last_token_request_shows_the_status_the_masked_request_and_the_providers_error_body() {
    let h = Harness::new();
    let refusal = r#"{"error":"invalid_client","error_description":"Unknown client"}"#;
    let (url, _requests) = provider(vec![(401, refusal.to_string())]);
    let (_ws, root) = workspace(&h, &url);
    assert_eq!(h.ok("last_token_request", of(&root, "dev")), Value::Null);

    // A refused acquisition is classified like a send's error.
    let error = acquire(&h, &root, false).unwrap_err();
    assert_eq!(error["kind"], "auth", "{error}");
    assert_eq!(error["details"]["reason"], "provider");
    assert_eq!(error["details"]["status"], 401);
    assert_eq!(status(&h, &root, "dev")["held"], false);

    let last = h.ok("last_token_request", of(&root, "dev"));
    assert_eq!(last["status"], 401);
    assert_eq!(last["error"], refusal);
    assert_eq!(last["request"]["method"], "POST");
    assert_eq!(last["request"]["url"], format!("{url}/token"));
    assert_eq!(last["request"]["bodyPreview"], "grant_type=client_credentials");
    // The client's credentials are masked: neither the secret nor its Basic encoding is there.
    let headers = last["request"]["headers"].as_array().unwrap();
    let authorization = headers.iter().find(|h| h[0].as_str().unwrap().eq_ignore_ascii_case("authorization")).unwrap();
    assert_eq!(authorization[1], "••••••••");
    let text = last.to_string();
    let basic = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, format!("my-client:{SECRET}"));
    assert!(!text.contains(SECRET) && !text.contains(&basic), "{text}");
    // It is the configuration's in this environment only.
    assert_eq!(h.ok("last_token_request", of(&root, "staging")), Value::Null);
}

#[test]
fn an_acquire_action_that_cannot_find_its_configuration_says_why_and_asks_nothing_of_the_provider() {
    let h = Harness::new();
    let (url, requests) = provider(vec![token("tok-1")]);
    let (_ws, root) = workspace(&h, &url);

    let mut missing = of(&root, "staging");
    missing["force"] = json!(false);
    missing["runId"] = json!("r");
    let error = h.call("acquire_auth_token", missing).unwrap_err();
    assert_eq!(error["kind"], "auth", "{error}");
    assert_eq!(error["details"], json!({ "name": "api", "reason": "noConfiguration", "environment": "staging" }));

    let none =
        json!({ "filePath": root.join("a.http"), "environment": null, "name": "api", "force": true, "runId": "r" });
    let error = h.call("acquire_auth_token", none).unwrap_err();
    assert_eq!(error["details"]["reason"], "noEnvironment", "{error}");
    assert_eq!(
        h.ok("auth_token_status", json!({ "filePath": null, "environment": null, "name": "api" }))["held"],
        false
    );
    assert!(requests.lock().unwrap().is_empty());
}

#[test]
fn an_acquired_token_is_its_environments_alone_is_discarded_by_clear_session_and_is_never_written() {
    let h = Harness::new();
    let (url, _requests) = provider(vec![token("tok-only-in-memory")]);
    let (ws, root) = workspace(&h, &url);
    acquire(&h, &root, false).unwrap();

    assert_eq!(status(&h, &root, "dev")["held"], true);
    assert_eq!(status(&h, &root, "staging")["held"], false);
    for dir in [ws.path(), h.config_dir().as_path()] {
        for entry in walk(dir) {
            let content = String::from_utf8_lossy(&std::fs::read(&entry).unwrap_or_default()).into_owned();
            assert!(!content.contains("tok-only-in-memory"), "{} holds an Acquired token", entry.display());
        }
    }

    h.ok("clear_session", json!({}));
    assert_eq!(
        status(&h, &root, "dev"),
        json!({ "held": false, "expiresAt": null, "refreshable": false, "acquiredBySend": true })
    );
    assert_eq!(h.ok("last_token_request", of(&root, "dev")), Value::Null);
}

#[test]
fn the_status_stops_saying_held_once_the_configurations_resolved_values_change() {
    let h = Harness::new();
    let (url, _requests) = provider(vec![token("tok-1")]);
    let (_ws, root) = workspace(&h, &url);
    acquire(&h, &root, false).unwrap();
    assert_eq!(status(&h, &root, "dev")["held"], true);

    // The next send wouldn't use a token obtained with the old secret (ADR-0014).
    let private = json!({ "dev": { "clientSecret": "another-secret" } });
    std::fs::write(root.join("http-client.private.env.json"), private.to_string()).unwrap();

    assert_eq!(
        status(&h, &root, "dev"),
        json!({ "held": false, "expiresAt": null, "refreshable": false, "acquiredBySend": true })
    );
}

#[test]
fn an_acquire_action_signs_the_user_in_through_the_browser_and_says_it_is_waiting() {
    use super::auth_sign_in as sign_in;
    let h = Harness::new();
    let (token_url, token_request) = super::json_server(r#"{"access_token":"tok-1","token_type":"Bearer"}"#);
    let (_ws, _request, path) = sign_in::workspace(&h, &token_url, "http://127.0.0.1:9", sign_in::free_port());
    let (opened, events) = (sign_in::browser(&h), sign_in::waiting_events(&h));
    let of = json!({ "filePath": path, "environment": "dev", "name": "api" });

    let webview = h.webview.clone();
    let mut args = of.clone();
    args["force"] = json!(true);
    args["runId"] = json!("a1");
    let action = std::thread::spawn(move || super::call_on(&webview, "acquire_auth_token", args));
    let url = opened.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(
        events.recv_timeout(Duration::from_secs(5)).unwrap(),
        json!({ "runId": "a1", "host": "idp.example.com" })
    );
    sign_in::redirect_back(&url);

    assert_eq!(action.join().unwrap().unwrap()["held"], true);
    assert!(token_request.recv().unwrap().contains("grant_type=authorization_code"));
    assert_eq!(h.ok("auth_token_status", of)["held"], true);
}

/// Every file under `dir`.
fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(walk(&path));
        } else {
            out.push(path);
        }
    }
    out
}

#[test]
fn the_session_panel_lists_the_acquired_tokens_discards_one_and_clears_them_without_ever_getting_a_token() {
    let h = Harness::new();
    let (url, requests) = provider(vec![token("tok-1"), token("tok-2")]);
    let (_ws, root) = workspace(&h, &url);
    assert_eq!(h.ok("session_acquired_tokens", json!({})), json!([]));
    acquire(&h, &root, false).unwrap();

    let listed = h.ok("session_acquired_tokens", json!({}));

    let rows = listed.as_array().unwrap();
    assert_eq!(rows.len(), 1, "{listed}");
    assert_eq!(rows[0]["name"], "api");
    assert_eq!(rows[0]["environment"], "dev");
    assert_eq!(rows[0]["envFile"], json!(root.join("http-client.env.json")));
    assert_eq!(rows[0]["usable"], true);
    assert_eq!(rows[0]["usedBySends"], true);
    assert_eq!(rows[0]["expiresAt"], status(&h, &root, "dev")["expiresAt"]);
    assert!(!listed.to_string().contains("tok-1") && !listed.to_string().contains(SECRET), "{listed}");

    // Discard: that token goes, the configuration's last token request stays, and the
    // next send acquires another.
    assert_eq!(h.ok("discard_acquired_token", json!({ "id": rows[0]["id"] })), json!(true));
    assert_eq!(h.ok("discard_acquired_token", json!({ "id": rows[0]["id"] })), json!(false));
    assert_eq!(h.ok("session_acquired_tokens", json!({})), json!([]));
    assert_eq!(status(&h, &root, "dev")["held"], false);
    assert_eq!(h.ok("last_token_request", of(&root, "dev"))["status"], 200);
    assert!(send_me(&h, &root).contains("authorization: bearer tok-2"));
    assert_eq!(requests.lock().unwrap().len(), 2);
    assert_eq!(h.ok("session_acquired_tokens", json!({})).as_array().unwrap().len(), 1);

    // The section's Clear: every token and every token request kept.
    h.ok("clear_acquired_tokens", json!({}));
    assert_eq!(h.ok("session_acquired_tokens", json!({})), json!([]));
    assert_eq!(h.ok("last_token_request", of(&root, "dev")), Value::Null);
}
