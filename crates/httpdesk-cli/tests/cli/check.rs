//! `httpdesk check`: what the Problems panel reports, from a shell.

use crate::support::{Workspace, CORE_FIXTURES};

#[test]
fn a_request_line_that_does_not_parse_is_an_error() {
    let ws = Workspace::new();
    ws.copy(format!("{CORE_FIXTURES}/problems"), "").write("fine.http", "GET https://example.com\n");
    let run = ws.httpdesk(&["check", "unparseable-request-line.http"]);
    assert_eq!(
        run.lines(),
        ["unparseable-request-line.http:8:1: error unparseable-request-line: Can't read this request line: it should be a method, a URL and an optional HTTP version, and a URL can't contain spaces"]
    );
    assert_eq!(run.code, 1);
}

const HEADER_IN_BODY: &str =
    "warning header-after-body: This header is in the body: the blank line above it ends the headers, so it's sent as body text";

/// The core's problem fixtures, which the Problems panel's tests read too, and a
/// file with nothing to report.
fn problems_workspace() -> Workspace {
    let ws = Workspace::new();
    ws.copy(format!("{CORE_FIXTURES}/problems"), "").write("fine.http", "### Fine\nGET https://example.com\n");
    ws
}

#[test]
fn with_no_path_every_problem_in_the_workspace_is_listed_by_file_then_line() {
    let ws = problems_workspace();
    let run = ws.httpdesk(&["check"]);
    let missing = |line: u32, path: &str| {
        format!("missing-file.http:{line}:1: error missing-file: {path} doesn't exist (relative to this file's folder), so the body can't be read from it")
    };
    let expected = [
        format!("header-after-body.http:5:1: {HEADER_IN_BODY}"),
        format!("header-after-body.http:6:1: {HEADER_IN_BODY}"),
        format!("header-after-body.http:42:1: {HEADER_IN_BODY}"),
        missing(7, "./payload.json"),
        missing(16, "./photo.png"),
        missing(24, "./letter.txt"),
        missing(32, "./fields.txt"),
        "not-a-file-line.http:7:1: warning not-a-file-line: Sent as text. Write `< ./payload.json` to read the file".into(),
        "not-a-file-line.http:13:3: warning not-a-file-line: Sent as text. Write `<@ ./payload.json` to read the file".into(),
        "not-a-file-line.http:22:1: warning not-a-file-line: Sent as text. Write `<@ ./photo.png` to read the file".into(),
        "unknown-directive.http:14:3: warning unknown-directive: Unknown directive @nmae: neither Rider, VS Code nor HttpDesk reads it, so it's ignored".into(),
        "unparseable-request-line.http:8:1: error unparseable-request-line: Can't read this request line: it should be a method, a URL and an optional HTTP version, and a URL can't contain spaces".into(),
    ];
    assert_eq!(run.lines(), expected);
    assert_eq!(run.code, 1);
}
