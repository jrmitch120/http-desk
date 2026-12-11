//! `httpdesk problems` (#334) against a fake app: what the Problems panel lists, in
//! `check`'s format. The sample in forwarded-commands.json covers errors; these cover
//! notes, warnings alone, the paths and what isn't a list of problems.

use serde_json::{json, Value};

use crate::fake_app::{refusal, FakeApp};
use crate::support::Workspace;

/// A fake app whose Problems panel lists `problems` (absolute paths, as the page gives them).
fn panel(problems: Value) -> FakeApp {
    FakeApp::replying(json!({ "result": problems }))
}

#[test]
fn a_note_names_its_editor_and_warnings_and_notes_alone_exit_0() {
    let ws = Workspace::new();
    let app = panel(json!([
        { "file": ws.app_root().join("a.http"), "line": 3, "column": 7, "severity": "warning", "code": "undefined-variable", "message": "{{host}} is undefined" },
        { "file": ws.app_root().join("a.http"), "line": 5, "column": 1, "severity": "note", "code": "response-handler", "editor": "vscode", "message": "VS Code ignores it" },
    ]));

    let run = ws.httpdesk_with(&app.env(), &["problems"]);

    assert_eq!(
        (run.lines(), run.code),
        (
            vec![
                "a.http:3:7: warning undefined-variable: {{host}} is undefined",
                "a.http:5:1: note[vscode] response-handler: VS Code ignores it"
            ],
            0
        )
    );
    let json = ws.httpdesk_with(&app.env(), &["problems", "--json"]).json();
    assert_eq!(
        json[1],
        json!({ "file": "a.http", "line": 5, "column": 1, "severity": "note", "code": "response-handler", "editor": "vscode", "message": "VS Code ignores it" })
    );
}

#[test]
fn files_are_shown_from_the_folder_the_command_runs_in_as_check_shows_them() {
    let ws = Workspace::new();
    ws.write("api/pets.http", "GET https://example.com\n");
    let app = panel(json!([
        { "file": ws.app_root().join("top.http"), "line": 1, "column": 1, "severity": "error", "code": "missing-file", "message": "gone" },
        { "file": ws.app_root().join("api/pets.http"), "line": 2, "column": 1, "severity": "error", "code": "missing-file", "message": "gone" },
    ]));

    let run = ws.httpdesk_in_with("api", &app.env(), &["problems"]);

    assert_eq!(run.lines(), ["../top.http:1:1: error missing-file: gone", "pets.http:2:1: error missing-file: gone"]);
    assert_eq!(run.code, 1);
}

#[test]
fn a_panel_with_nothing_in_it_prints_nothing_or_an_empty_array() {
    let ws = Workspace::new();
    let app = panel(json!([]));

    let run = ws.httpdesk_with(&app.env(), &["problems"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 0));
    let run = ws.httpdesk_with(&app.env(), &["problems", "--json"]);
    assert_eq!((run.json(), run.code), (json!([]), 0));
}

#[test]
fn not_connected_or_not_ready_exits_3() {
    let ws = Workspace::new();
    assert_eq!(ws.httpdesk(&["problems"]).code, 3);
    let app = FakeApp::replying(refusal("not-ready", "HttpDesk isn't ready: its window is still loading. Try again."));
    let run = ws.httpdesk_with(&app.env(), &["problems"]);
    assert_eq!(
        (run.stderr.as_str(), run.code),
        ("httpdesk: HttpDesk isn't ready: its window is still loading. Try again.\n", 3)
    );
}

#[test]
fn problems_takes_no_paths_and_asks_the_app_nothing_then() {
    let ws = Workspace::new();
    let app = panel(json!([]));

    let run = ws.httpdesk_with(&app.env(), &["problems", "a.http"]);

    assert_eq!(run.code, 2);
    assert!(run.stderr.contains("problems"), "{}", run.stderr);
    assert_eq!(app.requests(), [] as [Value; 0]);
}

#[test]
fn an_answer_that_isnt_a_list_of_problems_says_to_open_a_new_terminal() {
    let ws = Workspace::new();
    let app = panel(json!([{ "file": "/a.http", "line": 1 }]));

    let run = ws.httpdesk_with(&app.env(), &["problems"]);

    assert_eq!(run.code, 3);
    assert!(run.stderr.contains("Open a new Terminal"), "{}", run.stderr);
}
