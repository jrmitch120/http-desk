//! `httpdesk open` against a fake app: how a command line names a request, a file
//! line or the Problems panel, what the app is asked, and what is printed. Whether
//! the request exists is the app's to say (the page's refusals are in the shared
//! samples, `live::each_sample_reply_…`).

use serde_json::{json, Value};

use crate::fake_app::{refusal, FakeApp};
use crate::support::Workspace;

/// An app that says it opened what it was asked to.
fn obliging() -> FakeApp {
    FakeApp::answering(|request| Some(json!({ "result": request["args"] })))
}

fn asked(app: &FakeApp) -> Vec<Value> {
    app.requests().iter().map(|r| r["args"].clone()).collect()
}

#[test]
fn a_request_is_named_by_its_file_from_the_working_directory_and_its_name_after_the_first_hash() {
    let ws = Workspace::new();
    ws.write("api/pets.http", "### List pets\nGET https://example.com\n");
    let app = obliging();

    let run = ws.httpdesk_in_with("api", &app.env(), &["open", "pets.http#Get pet #2"]);
    assert_eq!((run.stdout.as_str(), run.code), ("opened pets.http#Get pet #2\n", 0), "{}", run.stderr);
    let run = ws.httpdesk_in_with("api", &app.env(), &["open", "./../api/pets.http#List pets"]);
    assert_eq!((run.stdout.as_str(), run.code), ("opened pets.http#List pets\n", 0), "{}", run.stderr);
    // A file that isn't there is still sent, absolute: the app says it doesn't exist.
    ws.httpdesk_in_with("api", &app.env(), &["open", "../new/orders.http#List orders"]);

    let pets = ws.app_root().join("api").join("pets.http");
    assert_eq!(
        asked(&app),
        [
            json!({ "file": pets, "request": "Get pet #2" }),
            json!({ "file": pets, "request": "List pets" }),
            json!({ "file": ws.app_root().join("new").join("orders.http"), "request": "List orders" }),
        ]
    );
}

#[test]
fn a_line_is_named_after_the_last_colon_and_the_problems_panel_by_its_name() {
    let ws = Workspace::new();
    let app = obliging();

    let run = ws.httpdesk_with(&app.env(), &["open", "api/pets.http:7"]);
    // The app answers with the path it was sent, which Windows writes with `\\`.
    let opened = if cfg!(windows) { "opened api\\pets.http:7\n" } else { "opened api/pets.http:7\n" };
    assert_eq!((run.stdout.as_str(), run.code), (opened, 0), "{}", run.stderr);
    let run = ws.httpdesk_with(&app.env(), &["open", "problems", "--json"]);
    assert_eq!((run.json(), run.code), (json!({ "panel": "problems" }), 0));

    assert_eq!(
        asked(&app),
        [json!({ "file": ws.app_root().join("api").join("pets.http"), "line": 7 }), json!({ "panel": "problems" })]
    );
}

#[test]
fn a_command_line_that_names_nothing_it_can_open_is_a_usage_error_and_asks_the_app_nothing() {
    let ws = Workspace::new();
    let app = obliging();

    for args in [
        &["open"][..],
        &["open", "api/pets.http"],
        &["open", "api/pets.http#"],
        &["open", "#List pets"],
        &["open", "api/pets.http:0"],
        &["open", "api/pets.http:x"],
        &["open", "problems", "api/pets.http#List pets"],
        &["open", "--full", "problems"],
    ] {
        let run = ws.httpdesk_with(&app.env(), args);
        assert_eq!((run.stdout.as_str(), run.code), ("", 2), "{args:?}");
        assert!(run.stderr.starts_with("httpdesk: open: "), "{args:?}: {}", run.stderr);
    }
    assert_eq!(app.requests(), [] as [Value; 0]);

    let help = ws.httpdesk(&["open", "--help"]);
    assert_eq!(help.code, 0);
    assert!(help.stdout.starts_with("Usage: httpdesk open <file>#<request>"), "{}", help.stdout);
}

#[test]
fn the_apps_refusals_are_said_and_exit_2_a_request_named_twice_listing_both() {
    let ws = Workspace::new();
    let message = "api/pets.http has 2 requests named createPet: request 2 (POST {{baseUrl}}/pets) and request 3 \
                   (GET {{baseUrl}}/png/1). Rename one of them to tell them apart.";
    for (code, message) in [("ambiguous", message), ("outside-workspace", "/elsewhere/a.http isn't in the workspace.")]
    {
        let app = FakeApp::replying(refusal(code, message));

        let run = ws.httpdesk_with(&app.env(), &["open", "api/pets.http#createPet"]);

        assert_eq!((run.stdout.as_str(), run.stderr, run.code), ("", format!("httpdesk: {message}\n"), 2), "{code}");
    }
}

#[test]
fn outside_a_terminal_open_says_httpdesk_isnt_connected_and_exits_3() {
    let ws = Workspace::new();

    let run = ws.httpdesk(&["open", "problems"]);

    assert_eq!(run.code, 3);
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{}", run.stderr);
}

#[test]
fn help_names_open() {
    let ws = Workspace::new();
    let help = ws.httpdesk(&["--help"]).stdout;
    assert!(help.lines().any(|l| l.trim_start().starts_with("open")), "{help}");
}
