//! `httpdesk check`'s Portability notes: for the editors turned on in Settings →
//! Portability, or named by `--portability`.

use serde_json::json;

use crate::support::Workspace;

/// `login.http`, line 2: `# @note`, which only VS Code reads.
const RIDER_NOTE: &str =
    "login.http:2:1: note[rider] note-directive: Rider ignores @note and sends without asking for confirmation";
/// `login.http`, line 8: a response handler, which only Rider reads.
const VSCODE_NOTE: &str =
    "login.http:8:1: note[vscode] response-handler: VS Code ignores this response handler and sends its lines as body text";

/// The `portability` fixture: one line only VS Code reads, one only Rider reads and one
/// only HttpDesk reads, with the editors `rider` and `vscode` turned on in the app's settings.
fn workspace(rider: bool, vscode: bool) -> Workspace {
    let ws = Workspace::fixture("portability");
    ws.app_settings(json!({ "portabilityEditors": { "rider": rider, "vscode": vscode } }));
    ws
}

#[test]
fn an_editor_turned_on_in_the_settings_has_its_notes_listed() {
    let run = workspace(true, false).httpdesk(&["check"]);
    assert_eq!((run.lines(), run.code), (vec![RIDER_NOTE], 0));
    let run = workspace(false, true).httpdesk(&["check"]);
    assert_eq!((run.lines(), run.code), (vec![VSCODE_NOTE], 0));
    let run = workspace(true, true).httpdesk(&["check"]);
    assert_eq!((run.lines(), run.code), (vec![RIDER_NOTE, VSCODE_NOTE], 0));
}

#[test]
fn settings_that_cannot_be_read_turn_no_editor_on() {
    for settings in ["{ not json", r#"{"portabilityEditors": "yes"}"#, r#"{"portabilityEditors": {"rider": "on"}}"#] {
        let ws = Workspace::fixture("portability");
        ws.app_settings_text(settings);
        let run = ws.httpdesk(&["check"]);
        assert_eq!((run.stdout.as_str(), run.code), ("", 0), "{settings}");
    }
}

#[test]
fn a_switch_the_app_would_not_read_leaves_the_other_settings_read() {
    // The other editor's switch, and the workspaces the app has opened, still count.
    let ws = Workspace::fixture("portability");
    ws.app_settings(json!({ "portabilityEditors": { "rider": "on", "vscode": true } })).opened_in_app("");
    ws.write("sub/.keep", "");
    assert_eq!(ws.httpdesk_in("sub", &["check"]).lines(), ["../login.http:8:1: note[vscode] response-handler: VS Code ignores this response handler and sends its lines as body text"]);
}

/// Without the config-folder override, the settings are read from the OS's config
/// folder, where the app keeps them.
#[cfg(unix)]
#[test]
fn the_settings_are_read_from_the_apps_folder_in_the_os_config_folder() {
    let home = tempfile::tempdir().unwrap();
    let os_config = if cfg!(target_os = "macos") { "Library/Application Support" } else { ".config" };
    let app = home.path().join(os_config).join("io.github.jrmitch120.httpdesk");
    std::fs::create_dir_all(&app).unwrap();
    std::fs::write(app.join("settings.json"), r#"{"portabilityEditors": {"rider": true}}"#).unwrap();
    let run = Workspace::fixture("portability").httpdesk_with_home(home.path(), &["check"]);
    assert_eq!(run.lines(), [RIDER_NOTE]);
}

#[test]
fn json_marks_a_note_and_names_its_editor() {
    let run = workspace(true, true).httpdesk(&["check", "--json"]);
    assert_eq!(
        run.json(),
        json!([
            {
                "file": "login.http", "line": 2, "column": 1, "severity": "note", "code": "note-directive",
                "editor": "rider", "message": "Rider ignores @note and sends without asking for confirmation",
            },
            {
                "file": "login.http", "line": 8, "column": 1, "severity": "note", "code": "response-handler",
                "editor": "vscode", "message": "VS Code ignores this response handler and sends its lines as body text",
            },
        ])
    );
}

#[test]
fn notes_follow_the_problems_on_their_line_and_leave_the_exit_code_to_errors() {
    let ws = workspace(true, false);
    // Line 6 reads a Request variable (which Rider refuses) and doesn't parse.
    ws.write(
        "broken.http",
        "### Log in\n# @name login\nPOST https://example.com/login\n\n### Me\nGET https://example.com/{{login.response.body.$.id}} now\n",
    );
    let run = ws.httpdesk(&["check", "broken.http"]);
    assert_eq!(
        run.lines(),
        [
            "broken.http:6:1: error unparseable-request-line: Can't read this request line: it should be a method, a URL and an optional HTTP version, and a URL can't contain spaces",
            "broken.http:6:1: note[rider] request-variable: Rider refuses to send a request containing this",
        ]
    );
    assert_eq!(run.code, 1);
}

#[test]
fn with_both_editors_off_or_no_settings_there_are_no_notes() {
    let run = workspace(false, false).httpdesk(&["check"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 0));
    let run = Workspace::fixture("portability").httpdesk(&["check"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 0));
}

#[test]
fn portability_lists_the_editors_named_whatever_the_settings_say() {
    let run = workspace(false, false).httpdesk(&["check", "--portability", "rider,vscode"]);
    assert_eq!((run.lines(), run.code), (vec![RIDER_NOTE, VSCODE_NOTE], 0));
    let run = workspace(false, true).httpdesk(&["check", "--portability", "rider"]);
    assert_eq!(run.lines(), [RIDER_NOTE]);
    let run = workspace(true, true).httpdesk(&["check", "--portability", "none"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 0));
}

#[test]
fn check_help_names_portability_and_its_editors() {
    let run = Workspace::new().httpdesk(&["check", "--help"]);
    for word in ["--portability", "rider", "vscode", "none", "note"] {
        assert!(run.stdout.contains(word), "{word}: {}", run.stdout);
    }
}

#[test]
fn portability_naming_no_known_editor_is_a_bad_invocation() {
    for list in ["intellij", "rider,", "none,vscode"] {
        let run = workspace(false, false).httpdesk(&["check", "--portability", list]);
        assert_eq!(run.code, 2, "--portability {list}");
        assert!(run.stderr.contains("--portability"), "{}", run.stderr);
    }
    let run = workspace(false, false).httpdesk(&["check", "--portability"]);
    assert_eq!(run.code, 2);
}
