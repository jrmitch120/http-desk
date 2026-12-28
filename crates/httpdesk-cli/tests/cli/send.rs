//! `httpdesk send` (#335, ADR-0016) against a fake app: what it asks the app's
//! socket for a Terminal send, and what it prints and exits with for each answer.

use serde_json::{json, Value};

use crate::fake_app::{refusal, FakeApp};
use crate::support::Workspace;

/// What the page answers a send that got a response with: the request as sent
/// (masked), the response, the tests and the log.
fn sent() -> Value {
    json!({
        "request": {
            "method": "POST",
            "url": "https://api.example.com/pets?key=••••••••",
            "headers": [["Authorization", "••••••••"], ["Content-Type", "application/json"]],
            "body": "{\"name\":\"Rex\"}",
            "bodySize": 14,
            "bodyMore": 0,
        },
        "sentAt": "2026-11-04T07:00:00.000Z",
        "environment": "dev",
        "timeMs": 42,
        "response": {
            "status": 201,
            "statusText": "Created",
            "headers": [["content-type", "application/json"], ["x-request-id", "r-7"]],
            "body": { "text": "{\"id\":7}", "size": 8, "more": 0 },
        },
        "tests": [{ "name": "is created", "passed": true, "message": null }],
        "logs": ["made pet 7"],
        "warnings": [],
        "failed": null,
    })
}

fn replying(result: Value) -> FakeApp {
    FakeApp::replying(json!({ "result": result }))
}

#[test]
fn send_asks_the_app_to_send_the_request_of_the_file_named_from_the_working_folder() {
    let ws = Workspace::new();
    ws.write("api/pets.http", "### Create pet\nPOST https://api.example.com/pets\n");
    let app = replying(sent());

    ws.httpdesk_with(&app.env(), &["send", "api/pets.http#Create pet"]);
    ws.httpdesk_in_with("api", &app.env(), &["send", "--full", "./pets.http#Create pet"]);
    ws.httpdesk_in_with("api", &app.env(), &["send", "../api/pets.http#login"]);

    let file = ws.app_root().join("api").join("pets.http");
    let asked: Vec<Value> = app.requests().iter().map(|r| json!([r["command"], r["args"]])).collect();
    assert_eq!(
        asked,
        [
            json!(["send", { "file": file, "request": "Create pet", "full": false }]),
            json!(["send", { "file": file, "request": "Create pet", "full": true }]),
            json!(["send", { "file": file, "request": "login", "full": false }]),
        ]
    );
}

#[test]
fn a_send_prints_the_request_as_sent_the_response_its_tests_and_its_log() {
    let ws = Workspace::new();

    let run = ws.httpdesk_with(&replying(sent()).env(), &["send", "api/pets.http#Create pet"]);

    assert_eq!(
        run.lines(),
        [
            "sent: 2026-11-04T07:00:00.000Z with environment dev, 42 ms",
            "> POST https://api.example.com/pets?key=••••••••",
            "> Authorization: ••••••••",
            "> Content-Type: application/json",
            ">",
            "> {\"name\":\"Rex\"}",
            "< 201 Created",
            "< content-type: application/json",
            "< x-request-id: r-7",
            "",
            "{\"id\":7}",
            "tests: 1 passed, 0 failed",
            "  passed: is created",
            "log:",
            "  made pet 7",
        ]
    );
    assert_eq!((run.stderr.as_str(), run.code), ("", 0));
}

#[test]
fn with_json_a_send_prints_what_the_app_answered() {
    let ws = Workspace::new();

    let run = ws.httpdesk_with(&replying(sent()).env(), &["send", "api/pets.http#Create pet", "--json"]);

    assert_eq!((run.json(), run.code), (sent(), 0));
}

#[test]
fn an_error_status_alone_is_a_send_that_worked() {
    let ws = Workspace::new();
    let mut result = sent();
    result["response"]["status"] = json!(500);
    result["response"]["statusText"] = json!("Internal Server Error");

    let run = ws.httpdesk_with(&replying(result).env(), &["send", "a.http#x"]);

    assert!(run.lines().contains(&"< 500 Internal Server Error"), "{}", run.stdout);
    assert_eq!(run.code, 0);
}

#[test]
fn a_body_cut_short_says_how_much_more_there_is_and_how_to_get_it() {
    let ws = Workspace::new();
    let mut result = sent();
    result["response"]["body"] = json!({ "text": "the first part", "size": 10_000, "more": 5_904 });
    result["tests"] = json!([]);
    result["logs"] = json!([]);

    let run = ws.httpdesk_with(&replying(result).env(), &["send", "a.http#x"]);

    let lines = run.lines();
    assert_eq!(
        lines[lines.len() - 2..],
        ["the first part", "[5904 more bytes of 10000: `httpdesk send --full` prints the whole body]"]
    );
}

#[test]
fn a_body_that_isnt_text_and_one_that_is_empty_are_said_not_printed() {
    let ws = Workspace::new();
    let last_line = |body: Value| {
        let mut result = sent();
        result["response"]["body"] = body;
        result["tests"] = json!([]);
        result["logs"] = json!([]);
        let run = ws.httpdesk_with(&replying(result).env(), &["send", "a.http#x"]);
        run.lines().last().unwrap().to_string()
    };

    assert_eq!(
        last_line(json!({ "text": null, "size": 2749, "more": 2749 })),
        "[a body of 2749 bytes that isn't text]"
    );
    assert_eq!(last_line(json!({ "text": "", "size": 0, "more": 0 })), "< x-request-id: r-7");
}

/// The lines `send` prints for a request whose echoed body is `body` (`bodySize` bytes
/// sent, `bodyMore` of the echo left out), from the request line up to the response's
/// status line.
fn request_lines(body: &str, size: u64, more: u64, full: bool) -> Vec<String> {
    let ws = Workspace::new();
    let mut result = sent();
    result["request"]["headers"] = json!([]);
    result["request"]["body"] = json!(body);
    result["request"]["bodySize"] = json!(size);
    result["request"]["bodyMore"] = json!(more);
    let mut args = vec!["send", "a.http#x"];
    if full {
        args.push("--full");
    }
    let run = ws.httpdesk_with(&replying(result).env(), &args);
    run.lines().into_iter().skip(1).take_while(|line| !line.starts_with("< ")).map(str::to_string).collect()
}

#[test]
fn a_binary_body_is_echoed_as_one_line_naming_its_file_and_size() {
    let lines = request_lines("< ./credit-card-agreement.pdf (227589 bytes)", 227_589, 0, false);

    assert_eq!(
        lines,
        ["> POST https://api.example.com/pets?key=••••••••", ">", "> < ./credit-card-agreement.pdf (227589 bytes)"]
    );
}

#[test]
fn a_multipart_upload_echoes_its_parts_headers_then_the_file_as_one_line() {
    let body = "--B\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nCard agreement\r\n\
                --B\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.pdf\"\r\n\
                Content-Type: application/pdf\r\n\r\n< ./a.pdf (227589 bytes)\r\n--B--\r\n";

    let lines = request_lines(body, 227_800, 0, false);

    assert_eq!(
        lines[2..],
        [
            "> --B",
            "> Content-Disposition: form-data; name=\"title\"",
            ">",
            "> Card agreement",
            "> --B",
            "> Content-Disposition: form-data; name=\"file\"; filename=\"a.pdf\"",
            "> Content-Type: application/pdf",
            ">",
            "> < ./a.pdf (227589 bytes)",
            "> --B--",
        ]
    );
}

#[test]
fn an_echoed_body_cut_short_says_how_much_more_there_is_and_how_to_get_it() {
    let lines = request_lines("the first part", 10_000, 9_986, false);

    assert_eq!(
        lines[1..],
        [
            ">",
            "> the first part",
            "> [9986 more bytes not printed (10000 bytes sent): `httpdesk send --full` prints them]"
        ]
    );
    // The bytes left out are of what is printed: with a file that isn't text echoed in
    // one line, far fewer than were sent.
    assert_eq!(
        request_lines("--B\r\n< ./a.pdf (227589 bytes)", 300_000, 70_000, false)[1..],
        [
            ">",
            "> --B",
            "> < ./a.pdf (227589 bytes)",
            "> [70000 more bytes not printed (300000 bytes sent): `httpdesk send --full` prints them]"
        ]
    );
    // With `--full` the app answers with all of it, and there's nothing more to say.
    let whole = "the whole body".repeat(400);
    assert_eq!(request_lines(&whole, 5_600, 0, true)[1..], [">".to_string(), format!("> {whole}")]);
}

#[test]
fn a_request_sent_without_a_body_and_warnings_from_the_send() {
    let ws = Workspace::new();
    let mut result = sent();
    result["request"] = json!({ "method": "GET", "url": "https://api.example.com/pets", "headers": [], "body": null });
    result["warnings"] = json!(["Sent without scripts: the response handler didn't run."]);
    result["tests"] = json!([]);
    result["logs"] = json!([]);

    let run = ws.httpdesk_with(&replying(result).env(), &["send", "a.http#x"]);

    let lines = run.lines();
    assert_eq!(lines[1..3], ["> GET https://api.example.com/pets", "< 201 Created"]);
    assert_eq!(*lines.last().unwrap(), "warning: Sent without scripts: the response handler didn't run.");
}

#[test]
fn a_failed_test_prints_the_response_says_why_and_exits_1() {
    let ws = Workspace::new();
    let mut result = sent();
    result["tests"] = json!([
        { "name": "is created", "passed": true, "message": null },
        { "name": "has an owner", "passed": false, "message": "owner is null" },
    ]);
    result["failed"] = json!("1 of 2 tests failed.");
    let app = replying(result.clone());

    let run = ws.httpdesk_with(&app.env(), &["send", "a.http#x"]);

    let lines = run.lines();
    assert!(lines.contains(&"< 201 Created"), "{}", run.stdout);
    assert!(
        lines.windows(3).any(
            |w| w == ["tests: 1 passed, 1 failed", "  passed: is created", "  FAILED: has an owner: owner is null"]
        ),
        "{}",
        run.stdout
    );
    assert_eq!((run.stderr.as_str(), run.code), ("httpdesk: 1 of 2 tests failed.\n", 1));

    // With --json the reason is in what is printed.
    let run = ws.httpdesk_with(&app.env(), &["send", "a.http#x", "--json"]);
    assert_eq!((run.json(), run.stderr.as_str(), run.code), (result, "", 1));
}

#[test]
fn a_send_that_got_no_response_exits_1_with_the_reason_and_a_cancelled_one_4() {
    let ws = Workspace::new();
    for (code, message, exit) in [
        ("send-failed", "Couldn't connect to api.example.com: connection refused.", 1),
        ("cancelled", "The send was cancelled in HttpDesk.", 4),
    ] {
        let app = FakeApp::replying(refusal(code, message));

        let run = ws.httpdesk_with(&app.env(), &["send", "a.http#x"]);
        assert_eq!(
            (run.stdout.as_str(), run.stderr.as_str(), run.code),
            ("", &format!("httpdesk: {message}\n")[..], exit)
        );

        let run = ws.httpdesk_with(&app.env(), &["send", "a.http#x", "--json"]);
        assert_eq!((run.json(), run.code), (refusal(code, message), exit));
    }
}

#[test]
fn a_send_the_user_declined_in_its_dialog_exits_4_with_what_they_declined() {
    let ws = Workspace::new();
    for message in [
        "The user cancelled the form asking for the request's Prompt variables, so nothing was sent.",
        "The user chose not to send this request to a protected environment, so nothing was sent.",
        "The user cancelled the question about running this workspace's scripts, so nothing was sent.",
    ] {
        let app = FakeApp::replying(refusal("declined", message));

        let run = ws.httpdesk_with(&app.env(), &["send", "a.http#x"]);
        assert_eq!(
            (run.stdout.as_str(), run.stderr.as_str(), run.code),
            ("", &format!("httpdesk: {message}\n")[..], 4)
        );

        let run = ws.httpdesk_with(&app.env(), &["send", "a.http#x", "--json"]);
        assert_eq!((run.json(), run.code), (refusal("declined", message), 4));
    }
}

#[test]
fn outside_a_terminal_send_says_httpdesk_isnt_connected_and_exits_3() {
    let ws = Workspace::new();

    let run = ws.httpdesk(&["send", "a.http#x"]);

    assert_eq!((run.stdout.as_str(), run.code), ("", 3));
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{}", run.stderr);
}

#[test]
fn send_needs_one_request_named_by_its_file_and_name() {
    let ws = Workspace::new();
    let app = replying(sent());

    for args in [
        &["send"][..],
        &["send", "a.http"],
        &["send", "a.http#"],
        &["send", "#x"],
        &["send", "a.http#x", "b.http#y"],
        &["send", "--loud", "a.http#x"],
    ] {
        let run = ws.httpdesk_with(&app.env(), args);
        assert_eq!(run.code, 2, "{args:?}");
        assert!(run.stderr.starts_with("httpdesk: send: "), "{args:?}: {}", run.stderr);
    }
    assert!(app.requests().is_empty(), "nothing is asked of the app");
}

#[test]
fn send_has_help_and_the_programs_help_names_it() {
    let ws = Workspace::new();

    let help = ws.httpdesk(&["send", "--help"]);
    assert_eq!(help.code, 0);
    assert!(
        help.stdout.starts_with(
            "Usage: httpdesk send [--env <name>] [--wait <seconds>] [--full] [--json] [selector…] <file>#<request>\n"
        ),
        "{}",
        help.stdout
    );

    let help = ws.httpdesk(&["--help"]).stdout;
    assert!(help.lines().any(|l| l.trim_start().starts_with("send")), "{help}");
}

#[test]
fn send_with_env_asks_the_app_to_send_only_if_that_environment_is_selected() {
    let ws = Workspace::new();
    ws.write("a.http", "### x\nGET http://example.com\n");
    let app = replying(sent());

    ws.httpdesk_with(&app.env(), &["send", "--env", "staging", "a.http#x"]);
    ws.httpdesk_with(&app.env(), &["send", "a.http#x", "--env=qa 2", "--full"]);

    let file = ws.app_root().join("a.http");
    assert_eq!(
        app.requests().iter().map(|request| request["args"].clone()).collect::<Vec<_>>(),
        [
            json!({ "file": file, "request": "x", "full": false, "env": "staging" }),
            json!({ "file": file, "request": "x", "full": true, "env": "qa 2" }),
        ]
    );
}

#[test]
fn send_with_env_and_no_name_is_a_bad_command_line_and_asks_the_app_nothing() {
    let ws = Workspace::new();
    let app = replying(sent());

    for args in [&["send", "a.http#x", "--env"][..], &["send", "--env=", "a.http#x"]] {
        let run = ws.httpdesk_with(&app.env(), args);
        assert_eq!((run.stdout.as_str(), run.code), ("", 2), "{args:?}");
        assert!(run.stderr.contains("--env needs the name of an environment"), "{}", run.stderr);
    }
    assert!(app.requests().is_empty());
}

#[test]
fn each_refusal_of_a_send_prints_its_reason_and_exits_4_and_with_json_has_its_code() {
    let ws = Workspace::new();
    for (code, message) in [
        ("unsaved-edits", "x has unsaved edits in HttpDesk, so nothing was sent. Ask the user to save or discard them, then send again."),
        ("wrong-environment", "The environment selected in HttpDesk is \"local\", not \"staging\", so nothing was sent."),
        ("already-sending", "x is already being sent. Wait for that send to finish."),
        ("blocked", "Couldn't read a file: Could not read file /w/body.json: No such file or directory (os error 2)"),
        ("declined", "The user chose not to send this request to a protected environment, so nothing was sent."),
    ] {
        let app = FakeApp::replying(refusal(code, message));

        let run = ws.httpdesk_with(&app.env(), &["send", "--env", "staging", "a.http#x"]);
        assert_eq!(
            (run.stdout.as_str(), run.stderr.as_str(), run.code),
            ("", &format!("httpdesk: {message}\n")[..], 4),
            "{code}"
        );

        let run = ws.httpdesk_with(&app.env(), &["send", "--env", "staging", "a.http#x", "--json"]);
        assert_eq!((run.json(), run.stderr.as_str(), run.code), (refusal(code, message), "", 4), "{code}");
    }
}
