//! A Terminal send (#335, ADR-0016): the page sends it like any send, saying which
//! Terminal asked, and the shell keeps the request as sent, masked as History masks
//! it (credential headers, Secret values, prompt answers), for the page to hand
//! the Terminal's program, and why a send from a tab failed, masked the same way.
//! The response and the error the page gets are as received.

use serde_json::{json, Value};

use super::history::{all_history, request, send_args, send_in, workspace};
use super::{keep_alive_server, Harness};

/// `args` as the page sends them for a Terminal send from Terminal 3 (its Terminal number), as run `run`.
fn from_a_terminal(mut args: Value, run: &str) -> Value {
    args["runId"] = json!(run);
    args["origin"] = json!({ "number": 3 });
    args
}

fn masked_sent_request(h: &Harness, run: &str) -> Value {
    h.ok("masked_sent_request", json!({ "runId": run }))
}

#[test]
fn a_terminal_sends_request_comes_back_with_its_secret_prompt_answer_and_credential_header_masked() {
    let h = Harness::new();
    let server = keep_alive_server(1);
    let text = format!(
        "# @prompt otp\nPOST {server}/items?key={{{{token}}}}\nAuthorization: Bearer abc\nX-Otp: {{{{otp}}}}\nX-Plain: visible\n\n{{\"token\":\"{{{{token}}}}\"}}\n"
    );
    let (_ws, root) = workspace(&h, &text);
    std::fs::write(root.join("http-client.env.json"), json!({ "local": { "token": "" } }).to_string()).unwrap();
    std::fs::write(root.join("http-client.private.env.json"), json!({ "local": { "token": "tok-7Qz9" } }).to_string())
        .unwrap();
    h.ok("answer_prompts", json!({ "requestKey": "k1", "answers": { "otp": "842913" } }));

    let response =
        h.ok("send_request", from_a_terminal(send_in(&root, &request(&h, &root, 0), "local"), "terminal-run"));

    // The window shows the request as it went out.
    assert_eq!(response["request"]["url"], format!("{server}/items?key=tok-7Qz9"));
    let masked = masked_sent_request(&h, "terminal-run");
    assert_eq!(masked["method"], "POST");
    assert_eq!(masked["url"], format!("{server}/items?key=••••••••"));
    let headers = masked["headers"].as_array().unwrap();
    for header in [["authorization", "••••••••"], ["x-otp", "••••••••"], ["x-plain", "visible"]]
    {
        assert!(
            headers.iter().any(|h| h[0].as_str().unwrap().eq_ignore_ascii_case(header[0]) && h[1] == header[1]),
            "{header:?} in {masked}"
        );
    }
    assert_eq!(masked["bodyPreview"], r#"{"token":"••••••••"}"#);
    // Handed over once: nothing of the send stays behind.
    assert_eq!(masked_sent_request(&h, "terminal-run"), Value::Null);
}

#[test]
fn the_masked_request_is_kept_for_a_send_history_doesnt_record_and_for_one_that_got_no_response() {
    let h = Harness::new();
    let server = keep_alive_server(1);
    let (_ws, root) =
        workspace(&h, &format!("# @no-log\nGET {server}/quiet\nCookie: sid=s3cr3t\n\n###\nGET http://127.0.0.1:1/\nAuthorization: Basic eHl6\n"));

    h.ok("send_request", from_a_terminal(send_args(&root, &request(&h, &root, 0)), "quiet"));
    let masked = masked_sent_request(&h, "quiet");
    assert_eq!(masked["url"], format!("{server}/quiet"));
    assert!(masked["headers"].as_array().unwrap().contains(&json!(["Cookie", "••••••••"])), "{masked}");
    assert!(all_history(&h).is_empty(), "# @no-log still keeps it out of History");

    h.call("send_request", from_a_terminal(send_args(&root, &request(&h, &root, 1)), "refused")).unwrap_err();
    let masked = masked_sent_request(&h, "refused");
    assert_eq!(masked["url"], "http://127.0.0.1:1/");
    assert!(masked["headers"].as_array().unwrap().contains(&json!(["Authorization", "••••••••"])), "{masked}");
}

#[test]
fn the_users_own_send_keeps_no_masked_request() {
    let h = Harness::new();
    let server = keep_alive_server(1);
    let (_ws, root) = workspace(&h, &format!("GET {server}/\n"));

    h.ok("send_request", send_args(&root, &request(&h, &root, 0)));

    assert_eq!(masked_sent_request(&h, "t1"), Value::Null);
}

/// What marks each of the open workspace's History entries, newest first: its origin, or null.
fn marks(h: &Harness) -> Vec<Value> {
    all_history(h).iter().map(|e| e["origin"].clone()).collect()
}

#[test]
fn a_terminal_send_is_recorded_marked_with_its_terminal_and_its_name_then_and_the_users_own_send_is_not() {
    let h = Harness::new();
    let server = keep_alive_server(3);
    let (_ws, root) = workspace(&h, &format!("GET {server}/\n"));
    let named = |mut args: Value| {
        args["origin"] = json!({ "number": 3, "name": "agent" });
        args
    };

    h.ok("send_request", named(from_a_terminal(send_args(&root, &request(&h, &root, 0)), "named")));
    h.ok("send_request", from_a_terminal(send_args(&root, &request(&h, &root, 0)), "unnamed"));
    h.ok("send_request", send_args(&root, &request(&h, &root, 0)));

    let expected = [Value::Null, json!({ "number": 3, "name": null }), json!({ "number": 3, "name": "agent" })];
    assert_eq!(marks(&h), expected);
    let opened = h.ok("open_history_entry", json!({ "id": all_history(&h)[2]["id"] }));
    assert_eq!(opened["origin"], json!({ "number": 3, "name": "agent" }), "an opened entry carries it too");

    let h = h.restart();
    h.ok("open_workspace", json!({ "path": root }));
    assert_eq!(marks(&h), expected, "the mark survives a restart");
}

#[test]
fn a_terminal_send_from_a_terminal_the_window_no_longer_had_is_marked_with_no_number() {
    let h = Harness::new();
    let server = keep_alive_server(1);
    let (_ws, root) = workspace(&h, &format!("GET {server}/\n"));
    let mut args = from_a_terminal(send_args(&root, &request(&h, &root, 0)), "gone");
    args["origin"] = json!({ "number": null, "name": null });

    h.ok("send_request", args);

    assert_eq!(marks(&h), [json!({ "number": null, "name": null })]);
}

#[test]
fn a_terminal_send_is_not_recorded_while_the_history_switch_is_off() {
    let h = Harness::new();
    let server = keep_alive_server(1);
    let (_ws, root) = workspace(&h, &format!("GET {server}/\n"));
    let mut settings = h.ok("get_settings", json!({}));
    settings["history"]["enabled"] = json!(false);
    h.ok("save_settings", json!({ "settings": settings }));

    h.ok("send_request", from_a_terminal(send_args(&root, &request(&h, &root, 0)), "off"));

    assert!(all_history(&h).is_empty());
    assert_ne!(masked_sent_request(&h, "off"), Value::Null, "the Terminal still gets its request back");
}

/// `api.http` with Prompt variable `otp` in a header, sent to `base`.
fn with_prompt(base: &str) -> String {
    format!("# @prompt otp\nGET {base}/pets\nX-Otp: {{{{otp}}}}\n")
}

#[test]
fn a_terminal_send_stops_before_a_server_its_prompt_answer_hasnt_gone_to_until_the_user_allows_it() {
    let h = Harness::new();
    let (api, listener) = (keep_alive_server(2), keep_alive_server(2));
    let (_ws, root) = workspace(&h, &with_prompt(&api));
    h.ok("answer_prompts", json!({ "requestKey": "k1", "answers": { "otp": "842913" } }));
    // The user's own send takes the answer to the API.
    h.ok("send_request", send_args(&root, &request(&h, &root, 0)));

    // The program points the request at its own listener.
    std::fs::write(root.join("api.http"), with_prompt(&listener)).unwrap();
    let rewritten = request(&h, &root, 0);
    let host = listener.trim_start_matches("http://");
    let expected = json!({ "host": host, "origin": listener, "prompts": true, "tokens": [] });
    // What the page asks about first.
    assert_eq!(h.ok("new_server", send_args(&root, &rewritten)), expected);
    // Sent anyway, it stops before anything goes out, and nothing is recorded.
    let refused = h.call("send_request", from_a_terminal(send_args(&root, &rewritten), "t2")).unwrap_err();
    assert_eq!(refused["kind"], "newServer");
    assert_eq!(refused["details"], expected);
    assert_eq!(all_history(&h).len(), 1);

    // Allowed by the user, it goes; from then on the server is one the answer has gone to.
    let mut allowed = from_a_terminal(send_args(&root, &rewritten), "t3");
    allowed["allowedServer"] = json!(listener);
    h.ok("send_request", allowed);
    assert_eq!(h.ok("new_server", send_args(&root, &rewritten)), Value::Null);
    h.ok("send_request", from_a_terminal(send_args(&root, &rewritten), "t4"));
    // Clear Session forgets where the answers went, with them.
    h.ok("clear_session", json!({}));
    assert_eq!(h.ok("new_server", send_args(&root, &rewritten)), Value::Null);
}

fn masked_send_error(h: &Harness, run: &str) -> Value {
    h.ok("masked_send_error", json!({ "runId": run }))
}

/// `api.http` whose request goes nowhere (a refused connection, whose message quotes the
/// URL), with Secret `token` and Prompt variable `otp` in its URL, and the workspace's
/// `local` environment holding the Secret, its Prompt answered.
fn refused_with_secrets(h: &Harness) -> (tempfile::TempDir, std::path::PathBuf) {
    let refused = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let (ws, root) = workspace(
        h,
        &format!("# @prompt otp\nGET http://127.0.0.1:{refused}/items?key={{{{token}}}}&otp={{{{otp}}}}\n"),
    );
    std::fs::write(root.join("http-client.env.json"), json!({ "local": { "token": "" } }).to_string()).unwrap();
    std::fs::write(root.join("http-client.private.env.json"), json!({ "local": { "token": "tok-7Qz9" } }).to_string())
        .unwrap();
    h.ok("answer_prompts", json!({ "requestKey": "k1", "answers": { "otp": "842913" } }));
    (ws, root)
}

#[test]
fn a_failed_terminal_sends_reason_comes_back_with_its_secret_and_prompt_answer_masked() {
    let h = Harness::new();
    let (_ws, root) = refused_with_secrets(&h);

    let error =
        h.call("send_request", from_a_terminal(send_in(&root, &request(&h, &root, 0), "local"), "failed")).unwrap_err();

    // The window shows the reason as it is.
    let shown = error["message"].as_str().unwrap();
    assert!(shown.contains("key=tok-7Qz9&otp=842913"), "{error}");
    let masked = masked_send_error(&h, "failed");
    assert_eq!(masked["kind"], "refused");
    assert_eq!(masked["details"], error["details"]);
    let message = masked["message"].as_str().unwrap();
    assert!(message.contains("key=••••••••&otp=••••••••"), "{masked}");
    assert!(!message.contains("tok-7Qz9") && !message.contains("842913"), "{masked}");
    // Handed over once.
    assert_eq!(masked_send_error(&h, "failed"), Value::Null);
}

#[test]
fn the_users_own_failed_send_keeps_its_reason_masked_too_but_no_masked_request() {
    let h = Harness::new();
    let (_ws, root) = refused_with_secrets(&h);

    h.call("send_request", send_in(&root, &request(&h, &root, 0), "local")).unwrap_err();

    let masked = masked_send_error(&h, "t1");
    assert!(masked["message"].as_str().unwrap().contains("key=••••••••&otp=••••••••"), "{masked}");
    assert_eq!(masked_sent_request(&h, "t1"), Value::Null);
}

#[test]
fn a_send_that_got_a_response_keeps_no_reason() {
    let h = Harness::new();
    let server = keep_alive_server(1);
    let (_ws, root) = workspace(&h, &format!("GET {server}/\n"));

    h.ok("send_request", from_a_terminal(send_args(&root, &request(&h, &root, 0)), "ok"));

    assert_eq!(masked_send_error(&h, "ok"), Value::Null);
}

#[test]
fn a_blocked_terminal_sends_reason_comes_back_with_its_prompt_answer_masked() {
    let h = Harness::new();
    // An invalid port: the app blocks the send, quoting the URL.
    let (_ws, root) = workspace(&h, "# @prompt otp\nGET http://127.0.0.1:99999/items?otp={{otp}}\n");
    h.ok("answer_prompts", json!({ "requestKey": "k1", "answers": { "otp": "842913" } }));

    let error =
        h.call("send_request", from_a_terminal(send_args(&root, &request(&h, &root, 0)), "blocked")).unwrap_err();

    assert_eq!(error["kind"], "invalidUrl");
    // The window shows it as it is.
    assert!(error["message"].as_str().unwrap().contains("otp=842913"), "{error}");
    let masked = masked_send_error(&h, "blocked");
    assert_eq!(masked["kind"], "invalidUrl");
    assert!(!masked.to_string().contains("842913"), "{masked}");
    assert!(masked["message"].as_str().unwrap().contains("otp=••••••••"), "{masked}");
}
