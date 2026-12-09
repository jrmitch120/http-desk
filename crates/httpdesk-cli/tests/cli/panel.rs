//! `httpdesk check` against what the Problems panel gets for the same files and
//! settings: the app's `workspace_problems` command, which returns the core's
//! `workspace::problems` to the page as JSON.

use serde_json::{json, Value};

use crate::support::{Workspace, CORE_FIXTURES, FIXTURES};

/// The codes of reference problems, which the page finds itself from the file the
/// panel gets (not in this comparison).
const REFERENCE_CODES: [&str; 3] = ["undefined-variable", "circular-reference", "duplicate-name"];

/// What the panel lists for the workspace `root` with both editors turned on, as
/// `check --json` would spell it: each problem at its line and column, and each
/// Portability note on its line (the panel's `shownMarks`: a line only Rider reads is
/// VS Code's note, one only VS Code reads is Rider's), problems first on a line.
fn panel(ws: &Workspace) -> Vec<Value> {
    let root = ws.root();
    let files = serde_json::to_value(httpdesk_core::workspace::problems(root, &[])).unwrap();
    let mut listed = Vec::new();
    for file in files.as_array().unwrap() {
        let path = std::path::Path::new(file["path"].as_str().unwrap());
        let shown = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
        let mut entries: Vec<Value> = file["problems"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                json!({ "file": shown, "line": p["line"], "column": p["column"], "severity": p["severity"],
                        "code": p["code"], "message": p["message"] })
            })
            .collect();
        for mark in file["portability"].as_array().unwrap() {
            let editor = match mark["support"].as_str().unwrap() {
                "jetbrains-only" => "vscode",
                "vscode-only" => "rider",
                other => panic!("the panel gets no {other} marks"),
            };
            // A note is on its line: the panel goes to the line, which is column 1.
            entries.push(json!({ "file": shown, "line": mark["line"], "column": 1, "severity": "note",
                                 "code": mark["construct"], "editor": editor, "message": mark["hover"] }));
        }
        entries.sort_by_key(|e| e["line"].as_u64());
        listed.extend(entries);
    }
    listed
}

#[test]
fn problems_and_notes_are_the_problems_panels_for_the_same_files_and_settings() {
    let ws = Workspace::new();
    ws.copy(format!("{CORE_FIXTURES}/problems"), "problems")
        .copy(format!("{FIXTURES}/portability"), "portability")
        // A note and a problem on one line, and notes further down a file with problems.
        .write(
            "problems/mixed.http",
            "### Log in\n# @name login\n# @note\nPOST https://example.com/login\n\n> {%\n  client.global.set(\"t\", 1);\n%}\n\n### Me\nGET https://example.com/{{login.response.body.$.id}} now\n# @nmae x\n",
        );
    ws.app_settings(json!({ "portabilityEditors": { "rider": true, "vscode": true } }));
    let expected = panel(&ws);
    assert!(expected.iter().filter(|e| e["severity"] == "note").count() >= 4, "{expected:#?}");
    assert!(expected.iter().any(|e| e["severity"] != "note" && e["column"] != 1), "{expected:#?}");

    let found = ws.httpdesk(&["check", "--json"]).json();
    let found: Vec<Value> = found
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| !REFERENCE_CODES.contains(&f["code"].as_str().unwrap()))
        .cloned()
        .collect();
    assert_eq!(found, expected);
}
