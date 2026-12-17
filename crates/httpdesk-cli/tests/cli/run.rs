//! `httpdesk run` (#385, ADR-0016) against a fake app: what it asks the app's socket
//! for a Terminal run, and what it prints and exits with for each answer.

use serde_json::{json, Value};

use crate::fake_app::{refusal, FakeApp};
use crate::support::Workspace;

/// One row of a Run's result, as the page gives it.
fn row(ws: &Workspace, file: &str, name: &str, state: &str) -> Value {
    json!({
        "file": ws.app_root().join(file),
        "name": name,
        "state": state,
        "status": null,
        "timeMs": null,
        "tests": { "passed": 0, "failed": 0 },
        "error": null,
    })
}

/// A Run in which every request passed: one with tests, one without.
fn passed(ws: &Workspace) -> Value {
    let mut list = row(ws, "api/pets.http", "List pets", "passed");
    list["status"] = json!(200);
    list["timeMs"] = json!(34);
    list["tests"] = json!({ "passed": 2, "failed": 0 });
    let mut create = row(ws, "api/pets.http", "Create pet", "passed");
    create["status"] = json!(500);
    create["timeMs"] = json!(1250);
    json!({ "rows": [list, create], "stopped": false })
}

fn replying(result: Value) -> FakeApp {
    FakeApp::replying(json!({ "result": result }))
}

#[test]
fn run_asks_the_app_to_run_its_targets_in_order_named_from_the_working_folder() {
    let ws = Workspace::new();
    ws.write("api/pets.http", "### List pets\nGET https://api.example.com/pets\n");
    let app = replying(passed(&ws));

    ws.httpdesk_in_with("api", &app.env(), &["run", "pets.http", "../api", "./pets.http#List pets", "pets.http"]);

    let (api, file) = (ws.app_root().join("api"), ws.app_root().join("api").join("pets.http"));
    let asked: Vec<Value> = app.requests().iter().map(|r| json!([r["command"], r["args"]])).collect();
    assert_eq!(
        asked,
        [json!(["run", { "targets": [
            { "path": file },
            { "path": api },
            { "file": file, "request": "List pets" },
        ] }])],
        "a target named twice is asked for once, at its first place"
    );
}

#[test]
fn a_run_prints_a_row_per_request_and_exits_0_when_every_request_passed() {
    let ws = Workspace::new();

    let run = ws.httpdesk_with(&replying(passed(&ws)).env(), &["run", "api"]);

    assert_eq!(
        run.lines(),
        [
            "passed     200    34 ms  api/pets.http#List pets  tests: 2 passed, 0 failed",
            "passed     500  1250 ms  api/pets.http#Create pet",
            "run: 2 passed",
        ]
    );
    assert_eq!((run.stderr.as_str(), run.code), ("", 0));
}

#[test]
fn a_run_in_which_a_request_failed_prints_its_one_line_error_and_exits_1() {
    let ws = Workspace::new();
    let mut result = passed(&ws);
    let mut failed = row(&ws, "api/pets.http", "Get pet", "failed");
    failed["error"] = json!("This request would send the answers you typed for its Prompt variables to evil.test, which they haven't been sent to in this Session. Nothing was sent.");
    let mut tested = row(&ws, "api/pets.http", "Delete pet", "failed");
    tested["status"] = json!(204);
    tested["timeMs"] = json!(8);
    tested["tests"] = json!({ "passed": 1, "failed": 1 });
    tested["error"] = json!("1 of 2 tests failed.");
    result["rows"].as_array_mut().unwrap().extend([failed, tested, row(&ws, "api/pets.http", "Last", "not-run")]);

    let run = ws.httpdesk_with(&replying(result.clone()).env(), &["run", "api"]);

    assert_eq!(
        run.lines()[2..],
        [
            "failed       -        -  api/pets.http#Get pet  error: This request would send the answers you typed for its Prompt variables to evil.test, which they haven't been sent to in this Session. Nothing was sent.",
            "failed     204     8 ms  api/pets.http#Delete pet  tests: 1 passed, 1 failed  error: 1 of 2 tests failed.",
            "not run      -        -  api/pets.http#Last",
            "run: 2 passed, 2 failed, 1 not run",
        ]
    );
    assert_eq!(run.code, 1);

    let json = ws.httpdesk_with(&replying(result.clone()).env(), &["run", "api", "--json"]);
    assert_eq!((json.json(), json.code), (result, 1), "--json gives the page's rows as they are");
}

#[test]
fn a_run_stopped_in_the_window_prints_its_rows_and_exits_4() {
    let ws = Workspace::new();
    let mut result = passed(&ws);
    result["rows"][1] = row(&ws, "api/pets.http", "Create pet", "cancelled");
    result["stopped"] = json!(true);

    let run = ws.httpdesk_with(&replying(result.clone()).env(), &["run", "api"]);

    assert_eq!(run.lines()[1..], ["cancelled    -        -  api/pets.http#Create pet", "run: 1 passed, 1 cancelled"]);
    assert_eq!(run.stderr, "httpdesk: The Run was stopped in HttpDesk before it finished.\n");
    assert_eq!(run.code, 4);

    // As a send cancelled in the window is refused: the rows, and the `cancelled` code.
    let json = ws.httpdesk_with(&replying(result.clone()).env(), &["run", "api", "--json"]);
    let mut said = result;
    said["error"] = json!({ "code": "cancelled", "message": "The Run was stopped in HttpDesk before it finished." });
    assert_eq!((json.json(), json.code), (said, 4));
}

#[test]
fn a_refused_run_says_why_and_exits_with_its_kind() {
    let ws = Workspace::new();
    for (code, exit) in
        [("not-found", 2), ("no-requests", 4), ("run-in-progress", 4), ("unsaved-edits", 4), ("declined", 4)]
    {
        let app = FakeApp::replying(refusal(code, "Nothing was sent."));

        let run = ws.httpdesk_with(&app.env(), &["run", "api"]);

        assert_eq!((run.stderr.as_str(), run.code), ("httpdesk: Nothing was sent.\n", exit), "{code}");
    }
}

#[test]
fn run_passes_env_on_as_an_assertion_like_send() {
    let ws = Workspace::new();
    let app = replying(passed(&ws));

    ws.httpdesk_with(&app.env(), &["run", "--env", "dev", "api"]);

    assert_eq!(app.requests()[0]["args"]["env"], "dev");
}

#[test]
fn run_needs_a_target_and_every_request_target_names_a_request() {
    let ws = Workspace::new();
    let app = replying(json!({}));
    for (args, said) in [
        (&["run"][..], "httpdesk: run: name what to run: <file>, <folder> or <file>#<request>"),
        (&["run", "api", "a.http#"][..], "httpdesk: run: a.http# names no request: write <file>#<request>"),
    ] {
        let run = ws.httpdesk_with(&app.env(), args);

        assert_eq!((run.stderr.lines().next(), run.code), (Some(said), 2), "{args:?}");
    }
    assert!(app.requests().is_empty(), "nothing was asked of the app");
}

// #388: `run --wait`, and a Pending run.

#[test]
fn run_with_wait_asks_the_app_to_wait_that_many_seconds_and_a_bad_wait_asks_nothing() {
    let ws = Workspace::new();
    let app = replying(passed(&ws));

    ws.httpdesk_with(&app.env(), &["run", "--wait", "90", "api"]);
    ws.httpdesk_with(&app.env(), &["run", "api", "--wait=5"]);
    for bad in ["0", "soon", "86401"] {
        let run = ws.httpdesk_with(&app.env(), &["run", "--wait", bad, "api"]);
        assert_eq!(run.code, 2, "--wait {bad}");
        assert!(run.stderr.contains("--wait needs a whole number of seconds, from 1 to 86400"), "{}", run.stderr);
    }

    let waits: Vec<Value> = app.requests().iter().map(|r| r["args"]["wait"].clone()).collect();
    assert_eq!(waits, [json!(90), json!(5)]);
}

/// A pending reply to `run --wait`: the Run has started and has requests still to send.
fn running(ws: &Workspace) -> Value {
    let mut list = row(ws, "api/pets.http", "List pets", "passed");
    list["status"] = json!(200);
    list["timeMs"] = json!(34);
    json!({ "pending": {
        "reason": "requests-to-send",
        "message": "The Run has 2 of its 3 requests still to send. It carries on in the window's Runner panel, where the user can let it finish or stop it.",
        "result": { "rows": [list], "stopped": false },
    } })
}

#[test]
fn a_run_whose_wait_ran_out_mid_run_prints_the_rows_so_far_and_exits_5_saying_what_is_left() {
    let ws = Workspace::new();

    let run = ws.httpdesk_with(&FakeApp::replying(running(&ws)).env(), &["run", "--wait", "30", "api"]);

    assert_eq!(run.lines(), ["passed     200    34 ms  api/pets.http#List pets"]);
    assert_eq!(
        run.stderr,
        "httpdesk: pending: The Run has 2 of its 3 requests still to send. It carries on in the window's Runner panel, where the user can let it finish or stop it.\n"
    );
    assert_eq!(run.code, 5);
}

#[test]
fn a_run_whose_wait_ran_out_on_a_dialog_says_so_and_exits_5() {
    let ws = Workspace::new();
    let message = "HttpDesk is waiting for the user to answer the Prompt form for the Run. The Run carries on in the window, where the user can let it start or cancel it.";
    let app = FakeApp::replying(crate::fake_app::pending("waiting-for-user", Some("prompt-form"), message));

    let run = ws.httpdesk_with(&app.env(), &["run", "--wait", "30", "api"]);

    assert_eq!((run.stdout.as_str(), run.stderr, run.code), ("", format!("httpdesk: pending: {message}\n"), 5));
}

#[test]
fn with_json_a_pending_run_prints_the_reply_with_its_rows_so_far() {
    let ws = Workspace::new();
    let reply = running(&ws);

    let run = ws.httpdesk_with(&FakeApp::replying(reply.clone()).env(), &["run", "--wait", "30", "api", "--json"]);

    assert_eq!((run.json(), run.stderr.as_str(), run.code), (reply, "", 5));
}

#[test]
fn run_help_says_how_to_stop_waiting_without_stopping_the_run() {
    let ws = Workspace::new();

    let help = ws.httpdesk(&["run", "--help"]).stdout;
    let help = help.split_whitespace().collect::<Vec<_>>().join(" ");

    assert!(help.starts_with("Usage: httpdesk run [--env <name>] [--wait <seconds>] [--json] <target>…"), "{help}");
    assert!(help.contains("a Pending run"), "{help}");
    assert!(help.contains("5 the wait ran out"), "{help}");
}
