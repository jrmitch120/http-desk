//! `httpdesk response` (#339, ADR-0016) against a fake app: it asks the window how the
//! request's latest send went (#361), and prints its response as `send` prints a send,
//! or why it got none as `send` says it.

use serde_json::{json, Value};

use crate::fake_app::{pending, refusal, FakeApp};
use crate::support::Workspace;

/// What the page answers: a response the window holds, in `send`'s shape, here with no
/// request as sent (the shell no longer held it).
fn held() -> Value {
    json!({
        "request": null,
        "sentAt": "2026-11-04T07:00:00.000Z",
        "environment": "dev",
        "timeMs": 42,
        "response": {
            "status": 200,
            "statusText": "OK",
            "headers": [["content-type", "application/json"]],
            "body": { "text": "[{\"id\":7}]", "size": 10, "more": 0 },
        },
        "tests": [{ "name": "is ok", "passed": true, "message": null }],
        "logs": [],
        "warnings": [],
        "failed": null,
    })
}

fn replying(result: Value) -> FakeApp {
    FakeApp::replying(json!({ "result": result }))
}

#[test]
fn response_asks_the_app_for_the_request_of_the_file_named_from_the_working_folder() {
    let ws = Workspace::new();
    ws.write("api/pets.http", "### List pets\nGET https://api.example.com/pets\n");
    let app = replying(held());

    ws.httpdesk_with(&app.env(), &["response", "api/pets.http#List pets"]);
    ws.httpdesk_in_with("api", &app.env(), &["response", "--full", "./pets.http#List pets"]);

    let file = ws.app_root().join("api").join("pets.http");
    let asked: Vec<Value> = app.requests().iter().map(|r| json!([r["command"], r["args"]])).collect();
    assert_eq!(
        asked,
        [
            json!(["response", { "file": file, "request": "List pets", "full": false }]),
            json!(["response", { "file": file, "request": "List pets", "full": true }]),
        ]
    );
}

#[test]
fn a_response_prints_as_a_send_does() {
    let ws = Workspace::new();

    let run = ws.httpdesk_with(&replying(held()).env(), &["response", "api/pets.http#List pets"]);

    assert_eq!(
        run.lines(),
        [
            "sent: 2026-11-04T07:00:00.000Z with environment dev, 42 ms",
            "< 200 OK",
            "< content-type: application/json",
            "",
            "[{\"id\":7}]",
            "tests: 1 passed, 0 failed",
            "  passed: is ok",
        ]
    );
    assert_eq!((run.stderr.as_str(), run.code), ("", 0));
}

#[test]
fn a_response_of_a_terminal_send_has_the_request_as_sent_too() {
    let ws = Workspace::new();
    let mut result = held();
    result["request"] =
        json!({ "method": "GET", "url": "https://api.example.com/pets?key=••••••••", "headers": [], "body": null });

    let run = ws.httpdesk_with(&replying(result).env(), &["response", "a.http#x"]);

    assert_eq!(run.lines()[1..3], ["> GET https://api.example.com/pets?key=••••••••", "< 200 OK"]);
}

#[test]
fn with_json_a_response_prints_what_the_app_answered() {
    let ws = Workspace::new();

    let run = ws.httpdesk_with(&replying(held()).env(), &["response", "--json", "a.http#x"]);

    assert_eq!((run.json(), run.code), (held(), 0));
}

#[test]
fn a_body_cut_short_names_response_full_to_get_all_of_it() {
    let ws = Workspace::new();
    let mut result = held();
    result["response"]["body"] = json!({ "text": "the first part", "size": 10_000, "more": 5_904 });
    result["tests"] = json!([]);

    let run = ws.httpdesk_with(&replying(result).env(), &["response", "a.http#x"]);

    assert_eq!(
        *run.lines().last().unwrap(),
        "[5904 more bytes of 10000: `httpdesk response --full` prints the whole body]"
    );
}

#[test]
fn a_terminal_sends_binary_body_is_echoed_as_one_line_and_a_cut_one_names_response_full() {
    let ws = Workspace::new();
    let echoed = |body: &str, size: u64, more: u64| {
        let mut result = held();
        result["request"] = json!({ "method": "POST", "url": "https://api.example.com/upload", "headers": [],
                                    "body": body, "bodySize": size, "bodyMore": more });
        let run = ws.httpdesk_with(&replying(result).env(), &["response", "a.http#x"]);
        run.lines()
            .into_iter()
            .take_while(|line| !line.starts_with("< "))
            // (The `sent:` line and the request line.)
            .skip(2)
            .map(str::to_string)
            .collect::<Vec<_>>()
    };

    assert_eq!(echoed("< ./a.pdf (227589 bytes)", 227_589, 0), [">", "> < ./a.pdf (227589 bytes)"]);
    let multipart = "--B\r\nContent-Type: application/pdf\r\n\r\n< ./a.pdf (227589 bytes)\r\n--B--\r\n";
    assert_eq!(
        echoed(multipart, 227_650, 0),
        [">", "> --B", "> Content-Type: application/pdf", ">", "> < ./a.pdf (227589 bytes)", "> --B--"]
    );
    assert_eq!(
        echoed("the first part", 10_000, 9_986),
        [
            ">",
            "> the first part",
            "> [9986 more bytes not printed (10000 bytes sent): `httpdesk response --full` prints them]"
        ]
    );
}

#[test]
fn a_response_whose_tests_failed_is_printed_and_exits_1_as_its_send_did() {
    let ws = Workspace::new();
    let mut result = held();
    result["tests"] = json!([{ "name": "is ok", "passed": false, "message": "status is 500" }]);
    result["failed"] = json!("Its test failed.");

    let run = ws.httpdesk_with(&replying(result).env(), &["response", "a.http#x"]);

    assert!(run.lines().contains(&"  FAILED: is ok: status is 500"), "{}", run.stdout);
    assert_eq!((run.stderr.as_str(), run.code), ("httpdesk: Its test failed.\n", 1));
}

#[test]
fn a_request_not_sent_yet_says_so_and_exits_4() {
    let ws = Workspace::new();
    let message = "List pets hasn't been sent since HttpDesk opened this workspace: `httpdesk send` sends it.";
    let app = FakeApp::replying(refusal("not-sent-yet", message));

    let run = ws.httpdesk_with(&app.env(), &["response", "a.http#x"]);
    assert_eq!((run.stdout.as_str(), run.stderr.as_str(), run.code), ("", &format!("httpdesk: {message}\n")[..], 4));

    let run = ws.httpdesk_with(&app.env(), &["response", "a.http#x", "--json"]);
    assert_eq!((run.json(), run.code), (refusal("not-sent-yet", message), 4));
}

#[test]
fn a_latest_send_that_got_no_response_is_reported_with_its_code_and_exit_as_send_reported_it() {
    let ws = Workspace::new();
    for (code, message, exit) in [
        ("declined", "The user chose not to send this request to a protected environment, so nothing was sent.", 4),
        ("cancelled", "The send was cancelled in HttpDesk.", 4),
        ("send-failed", "Connection refused: Nothing is listening on 127.0.0.1:8765. Is the server running?", 1),
        ("blocked", "Body file not found: ./missing.json", 4),
    ] {
        let app = FakeApp::replying(refusal(code, message));

        let run = ws.httpdesk_with(&app.env(), &["response", "a.http#x"]);
        assert_eq!(
            (run.stdout.as_str(), run.stderr.as_str(), run.code),
            ("", &format!("httpdesk: {message}\n")[..], exit),
            "{code}"
        );

        let run = ws.httpdesk_with(&app.env(), &["response", "a.http#x", "--json"]);
        assert_eq!((run.json(), run.code), (refusal(code, message), exit), "{code} --json");
    }
}

#[test]
fn outside_a_terminal_response_says_httpdesk_isnt_connected_and_exits_3() {
    let ws = Workspace::new();

    let run = ws.httpdesk(&["response", "a.http#x"]);

    assert_eq!((run.stdout.as_str(), run.code), ("", 3));
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{}", run.stderr);
}

#[test]
fn response_needs_one_request_named_by_its_file_and_name() {
    let ws = Workspace::new();
    let app = replying(held());

    for args in [
        &["response"][..],
        &["response", "a.http"],
        &["response", "a.http#"],
        &["response", "#x"],
        &["response", "a.http#x", "b.http#y"],
        &["response", "--loud", "a.http#x"],
    ] {
        let run = ws.httpdesk_with(&app.env(), args);
        assert_eq!(run.code, 2, "{args:?}");
        assert!(run.stderr.starts_with("httpdesk: response: "), "{args:?}: {}", run.stderr);
    }
    assert!(app.requests().is_empty(), "nothing is asked of the app");
}

#[test]
fn response_has_no_env_option_since_it_sends_nothing() {
    let ws = Workspace::new();
    let app = replying(held());

    for args in [&["response", "--env", "staging", "a.http#x"][..], &["response", "--env=staging", "a.http#x"]] {
        let run = ws.httpdesk_with(&app.env(), args);
        assert_eq!(run.code, 2, "{args:?}");
        assert!(run.stderr.starts_with("httpdesk: response: unknown option --env"), "{args:?}: {}", run.stderr);
    }
    assert!(app.requests().is_empty(), "nothing is asked of the app");
}

#[test]
fn response_has_help_and_the_programs_help_names_it() {
    let ws = Workspace::new();

    let help = ws.httpdesk(&["response", "--help"]);
    assert_eq!(help.code, 0);
    assert!(
        help.stdout.starts_with(
            "Usage: httpdesk response [--wait <seconds>] [--full] [--json] [selector…] <file>#<request>\n"
        ),
        "{}",
        help.stdout
    );

    let help = ws.httpdesk(&["--help"]).stdout;
    assert!(help.lines().any(|l| l.trim_start().starts_with("response")), "{help}");
}

// #363: a latest send that is still going (a Pending send, or any send under way).

/// What the page answers while the request's latest send is still going out.
fn still_going() -> Value {
    pending(
        "waiting-for-server",
        None,
        "List pets was sent and the server hasn't replied yet. The send carries on in the window, where the user can cancel it.",
    )
}

#[test]
fn a_latest_send_still_going_exits_5_saying_what_it_waits_on() {
    let ws = Workspace::new();
    let reply = pending(
        "waiting-for-user",
        Some("production-confirmation"),
        "HttpDesk is waiting for the user to answer the protected-environment confirmation for x.",
    );
    let app = FakeApp::replying(reply.clone());

    let run = ws.httpdesk_with(&app.env(), &["response", "a.http#x"]);
    assert_eq!(
        (run.stdout.as_str(), run.stderr.as_str(), run.code),
        ("", "httpdesk: pending: HttpDesk is waiting for the user to answer the protected-environment confirmation for x.\n", 5)
    );

    let run = ws.httpdesk_with(&app.env(), &["response", "--json", "a.http#x"]);
    assert_eq!((run.json(), run.code), (reply, 5));
    assert_eq!(run.json()["pending"]["reason"], "waiting-for-user");
}

#[test]
fn response_with_wait_asks_the_app_to_wait_that_many_seconds_and_without_it_to_answer_at_once() {
    let ws = Workspace::new();
    let app = FakeApp::replying(still_going());

    ws.httpdesk_with(&app.env(), &["response", "--wait", "90", "a.http#x"]);
    ws.httpdesk_with(&app.env(), &["response", "a.http#x", "--wait=5", "--full"]);
    ws.httpdesk_with(&app.env(), &["response", "a.http#x"]);

    let file = ws.app_root().join("a.http");
    assert_eq!(
        app.requests().iter().map(|request| request["args"].clone()).collect::<Vec<_>>(),
        [
            json!({ "file": file, "request": "x", "full": false, "wait": 90 }),
            json!({ "file": file, "request": "x", "full": true, "wait": 5 }),
            // No wait: the app answers at once, however the latest send stands.
            json!({ "file": file, "request": "x", "full": false }),
        ]
    );
}

#[test]
fn response_with_a_wait_that_isnt_a_positive_whole_number_of_seconds_is_a_bad_command_line() {
    let ws = Workspace::new();
    let app = FakeApp::replying(still_going());

    for args in [
        &["response", "a.http#x", "--wait"][..],
        &["response", "--wait=", "a.http#x"],
        &["response", "--wait", "0", "a.http#x"],
        &["response", "--wait", "soon", "a.http#x"],
    ] {
        let run = ws.httpdesk_with(&app.env(), args);
        assert_eq!((run.stdout.as_str(), run.code), ("", 2), "{args:?}");
        assert!(
            run.stderr.contains("--wait needs a whole number of seconds, from 1 to 86400"),
            "{args:?}: {}",
            run.stderr
        );
    }
    assert!(app.requests().is_empty());
}

#[test]
fn response_help_and_the_guide_say_how_to_collect_a_pending_sends_result() {
    let ws = Workspace::new();
    let unwrapped = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");

    let help = unwrapped(&ws.httpdesk(&["response", "--help"]).stdout);
    assert!(help.starts_with("Usage: httpdesk response [--wait <seconds>] [--full] [--json]"), "{help}");
    assert!(help.contains("--wait <seconds>"), "{help}");
    assert!(help.contains("5 its latest send is still going"), "{help}");

    let guide = ws.httpdesk_with(&FakeApp::replying(still_going()).env(), &["guide", "waiting"]).stdout;
    let live = unwrapped(&guide);
    assert!(live.contains("response --wait <seconds>"), "{live}");
    assert!(live.contains("collect"), "{live}");
}

#[test]
fn a_response_says_a_send_with_no_environment_had_none_and_an_app_that_doesnt_say_when_gets_no_sent_line() {
    let ws = Workspace::new();
    let mut result = held();
    result["environment"] = Value::Null;
    let run = ws.httpdesk_with(&replying(result.clone()).env(), &["response", "api/pets.http#List pets"]);
    assert_eq!(run.lines()[0], "sent: 2026-11-04T07:00:00.000Z with no environment, 42 ms");

    result.as_object_mut().unwrap().retain(|key, _| !["sentAt", "environment", "timeMs"].contains(&key.as_str()));
    let run = ws.httpdesk_with(&replying(result).env(), &["response", "api/pets.http#List pets"]);
    assert_eq!(run.lines()[0], "< 200 OK");
}

#[test]
fn a_send_that_went_out_and_got_no_response_prints_what_went_out_then_why() {
    let ws = Workspace::new();
    let mut reply = refusal("send-failed", "Connection refused.");
    reply["error"]["sent"] = json!({
        "request": { "method": "POST", "url": "http://127.0.0.1:1/pets?key=••••••••", "headers": [["Accept", "*/*"]],
                     "body": "{}", "bodySize": 2, "bodyMore": 0 },
        "sentAt": "2026-11-04T07:00:00.000Z",
        "environment": "dev",
    });
    let went_out = "sent: 2026-11-04T07:00:00.000Z with environment dev\n\
                    > POST http://127.0.0.1:1/pets?key=••••••••\n> Accept: */*\n>\n> {}\n";

    for command in ["send", "response"] {
        let app = FakeApp::replying(reply.clone());
        let run = ws.httpdesk_with(&app.env(), &[command, "a.http#x"]);
        assert_eq!(
            (run.stdout.as_str(), run.stderr.as_str(), run.code),
            (went_out, "httpdesk: Connection refused.\n", 1)
        );

        let run = ws.httpdesk_with(&app.env(), &[command, "a.http#x", "--json"]);
        assert_eq!((run.json(), run.code), (reply.clone(), 1));

        // Only selected values go to standard output.
        let run = ws.httpdesk_with(&app.env(), &[command, "a.http#x", "--status"]);
        assert_eq!((run.stdout.as_str(), run.code), ("", 1));
        assert_eq!(run.stderr, format!("{went_out}httpdesk: Connection refused.\n"));
    }
}
