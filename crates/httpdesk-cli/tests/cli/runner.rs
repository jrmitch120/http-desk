//! `httpdesk runner` (#389, ADR-0016) against a fake app: what it asks the app's socket
//! for (the current Run, whoever started it), and what it prints and exits with for
//! each answer. Its rows and exit codes are `run`'s; each row says which Terminal
//! started the Run.

use serde_json::{json, Value};

use crate::fake_app::{pending, refusal, FakeApp};
use crate::support::Workspace;

/// One row of the current Run, as the page gives it, started from `terminal` (None: by the user).
fn row(ws: &Workspace, name: &str, state: &str, terminal: Option<&str>) -> Value {
    json!({
        "file": ws.app_root().join("api/pets.http"),
        "name": name,
        "state": state,
        "status": null,
        "timeMs": null,
        "tests": { "passed": 0, "failed": 0 },
        "error": null,
        "terminal": terminal,
    })
}

/// A finished Run `terminal` started, in which every request passed.
fn passed(ws: &Workspace, terminal: Option<&str>) -> Value {
    let mut list = row(ws, "List pets", "passed", terminal);
    list["status"] = json!(200);
    list["timeMs"] = json!(34);
    list["tests"] = json!({ "passed": 2, "failed": 0 });
    let mut create = row(ws, "Create pet", "passed", terminal);
    create["status"] = json!(201);
    create["timeMs"] = json!(1250);
    json!({ "rows": [list, create], "stopped": false })
}

fn replying(result: Value) -> FakeApp {
    FakeApp::replying(json!({ "result": result }))
}

#[test]
fn runner_asks_the_app_for_the_current_run_and_with_wait_to_wait_that_many_seconds() {
    let ws = Workspace::new();
    let app = replying(passed(&ws, None));

    ws.httpdesk_with(&app.env(), &["runner"]);
    ws.httpdesk_with(&app.env(), &["runner", "--wait", "90"]);

    let asked: Vec<Value> = app.requests().iter().map(|r| json!([r["command"], r["args"]])).collect();
    assert_eq!(asked, [json!(["runner", {}]), json!(["runner", { "wait": 90 }])]);
}

#[test]
fn after_a_finished_run_runner_prints_its_rows_naming_the_terminal_that_started_it_and_exits_0() {
    let ws = Workspace::new();

    let run = ws.httpdesk_with(&replying(passed(&ws, Some("Terminal 1"))).env(), &["runner"]);

    assert_eq!(
        run.lines(),
        [
            "passed     200    34 ms  api/pets.http#List pets  from: Terminal 1  tests: 2 passed, 0 failed",
            "passed     201  1250 ms  api/pets.http#Create pet  from: Terminal 1",
            "runner: 2 passed",
        ]
    );
    assert_eq!((run.stderr.as_str(), run.code), ("", 0));
}

#[test]
fn runner_says_no_terminal_started_a_run_the_user_started() {
    let ws = Workspace::new();

    let run = ws.httpdesk_with(&replying(passed(&ws, None)).env(), &["runner"]);

    assert_eq!(run.lines()[1], "passed     201  1250 ms  api/pets.http#Create pet  from: the user");
}

#[test]
fn runner_of_a_run_in_which_a_request_failed_exits_1_and_json_gives_the_rows_as_they_are() {
    let ws = Workspace::new();
    let mut result = passed(&ws, Some("agent"));
    let mut failed = row(&ws, "Get pet", "failed", Some("agent"));
    failed["error"] = json!("Its test failed.");
    result["rows"].as_array_mut().unwrap().push(failed);

    let run = ws.httpdesk_with(&replying(result.clone()).env(), &["runner"]);
    assert_eq!(
        run.lines()[2..],
        [
            "failed       -        -  api/pets.http#Get pet  from: agent  error: Its test failed.",
            "runner: 2 passed, 1 failed"
        ]
    );
    assert_eq!(run.code, 1);

    let json = ws.httpdesk_with(&replying(result.clone()).env(), &["runner", "--json"]);
    assert_eq!((json.json(), json.code), (result, 1));
}

#[test]
fn runner_of_a_run_stopped_in_the_window_exits_4() {
    let ws = Workspace::new();
    let mut result = passed(&ws, None);
    result["rows"][1] = row(&ws, "Create pet", "cancelled", None);
    result["stopped"] = json!(true);

    let run = ws.httpdesk_with(&replying(result.clone()).env(), &["runner"]);

    assert_eq!(run.stderr, "httpdesk: The Run was stopped in HttpDesk before it finished.\n");
    assert_eq!(run.code, 4);

    let json = ws.httpdesk_with(&replying(result.clone()).env(), &["runner", "--json"]);
    assert_eq!((&json.json()["error"]["code"], json.code), (&json!("cancelled"), 4));
}

#[test]
fn while_a_run_is_going_runner_prints_the_rows_so_far_and_exits_5() {
    let ws = Workspace::new();
    let message = "The Run has 1 of its 2 requests still to send. It carries on in the window's Runner panel, where the user can let it finish or stop it.";
    let mut so_far = passed(&ws, Some("Terminal 1"));
    so_far["rows"].as_array_mut().unwrap().pop();
    let reply = json!({ "pending": { "reason": "requests-to-send", "message": message, "result": so_far } });

    let run = ws.httpdesk_with(&FakeApp::replying(reply.clone()).env(), &["runner", "--wait", "30"]);
    assert_eq!(
        run.lines(),
        ["passed     200    34 ms  api/pets.http#List pets  from: Terminal 1  tests: 2 passed, 0 failed"]
    );
    assert_eq!((run.stderr, run.code), (format!("httpdesk: pending: {message}\n"), 5));

    let json = ws.httpdesk_with(&FakeApp::replying(reply.clone()).env(), &["runner", "--json"]);
    assert_eq!((json.json(), json.code), (reply, 5));

    let asking = "HttpDesk is waiting for the user to answer the Prompt form for the Run. The Run carries on in the window, where the user can let it start or cancel it.";
    let dialog = ws
        .httpdesk_with(&FakeApp::replying(pending("waiting-for-user", Some("prompt-form"), asking)).env(), &["runner"]);
    assert_eq!((dialog.stdout.as_str(), dialog.stderr, dialog.code), ("", format!("httpdesk: pending: {asking}\n"), 5));
}

#[test]
fn with_no_run_since_the_workspace_opened_runner_says_so_with_sends_not_sent_yet_code() {
    let ws = Workspace::new();
    let said = "There has been no Run since HttpDesk opened this workspace: `httpdesk run` starts one.";

    let run = ws.httpdesk_with(&FakeApp::replying(refusal("not-sent-yet", said)).env(), &["runner"]);
    assert_eq!((run.stderr, run.code), (format!("httpdesk: {said}\n"), 4));

    let json = ws.httpdesk_with(&FakeApp::replying(refusal("not-sent-yet", said)).env(), &["runner", "--json"]);
    assert_eq!((json.json()["error"]["code"].as_str(), json.code), (Some("not-sent-yet"), 4));
}

#[test]
fn runner_takes_no_targets_and_a_bad_wait_asks_nothing() {
    let ws = Workspace::new();
    let app = replying(json!({}));

    let extra = ws.httpdesk_with(&app.env(), &["runner", "api"]);
    assert_eq!((extra.stderr.lines().next(), extra.code), (Some("httpdesk: runner: takes no arguments, got api"), 2));
    let bad = ws.httpdesk_with(&app.env(), &["runner", "--wait", "0"]);
    assert_eq!(bad.code, 2);
    assert!(app.requests().is_empty(), "nothing was asked of the app");
}

#[test]
fn runner_help_says_what_it_reads_and_its_exit_codes() {
    let ws = Workspace::new();

    let help = ws.httpdesk(&["runner", "--help"]).stdout;
    let help = help.split_whitespace().collect::<Vec<_>>().join(" ");

    assert!(help.starts_with("Usage: httpdesk runner [--wait <seconds>] [--json]"), "{help}");
    assert!(help.contains("whoever started it"), "{help}");
    assert!(help.contains("5 the Run is still going"), "{help}");
}
