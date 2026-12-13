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

/// A file that isn't there is sent as one that is would be: from the real path of the
/// nearest folder on its way that exists, so the app can tell it's in the workspace.
#[cfg(unix)]
#[test]
fn a_file_that_isnt_there_is_sent_from_the_real_path_of_its_folder() {
    let ws = Workspace::new();
    ws.write("api/pets.http", "### List pets\nGET https://example.com\n");
    std::os::unix::fs::symlink(ws.root().join("api"), ws.root().join("linked")).unwrap();
    let app = obliging();

    let through_link = ws.root().join("linked");
    for file in ["pets.http", "new.http", "more/new.http"] {
        let arg = format!("{}#List pets", through_link.join(file).display());
        let run = ws.httpdesk_with(&app.env(), &["open", &arg]);
        assert_eq!(run.code, 0, "{}", run.stderr);
    }

    let api = ws.app_root().join("api");
    let files: Vec<Value> = asked(&app).iter().map(|args| args["file"].clone()).collect();
    assert_eq!(
        files,
        [json!(api.join("pets.http")), json!(api.join("new.http")), json!(api.join("more").join("new.http"))]
    );
}

/// On Windows, a file named in another letter case than the workspace on disk, or from
/// a working directory written in another case, is sent with the case on disk; one
/// that isn't there keeps the case typed for what isn't there yet (#349).
#[cfg(windows)]
#[test]
fn on_windows_a_file_named_in_another_letter_case_is_sent_with_the_case_on_disk() {
    let ws = Workspace::new();
    ws.write("api/pets.http", "### List pets\nGET https://example.com\n");
    let app = obliging();
    let shouted = std::path::PathBuf::from(ws.app_root().display().to_string().to_uppercase());
    assert_ne!(shouted, ws.app_root(), "the workspace's path has letters to change");

    for (cwd, file) in [
        (ws.root().to_path_buf(), "API\\PETS.HTTP".to_string()),
        (shouted.clone(), "api\\pets.http".to_string()),
        (shouted.clone(), "Api\\New.http".to_string()),
        (ws.root().to_path_buf(), shouted.join("API").join("New.http").display().to_string()),
        (shouted.clone(), "Brand\\New.http".to_string()),
    ] {
        let run = ws.httpdesk_at_with(&cwd, &app.env(), &["open", &format!("{file}#List pets")]);
        assert_eq!(run.code, 0, "{}", run.stderr);
    }

    let root = ws.app_root();
    let files: Vec<Value> = asked(&app).iter().map(|args| args["file"].clone()).collect();
    assert_eq!(
        files,
        [
            json!(root.join("api").join("pets.http")),
            json!(root.join("api").join("pets.http")),
            json!(root.join("api").join("New.http")),
            json!(root.join("api").join("New.http")),
            json!(root.join("Brand").join("New.http")),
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
