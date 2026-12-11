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

const UNPARSEABLE: &str = "error unparseable-request-line: Can't read this request line: it should be a method, a URL and an optional HTTP version, and a URL can't contain spaces";
const NMAE: &str =
    "warning unknown-directive: Unknown directive @nmae: neither Rider, VS Code nor HttpDesk reads it, so it's ignored";

/// The `problems` fixture workspace (Request files in `api/`, `api/admin/` and `docs/`, each with
/// one problem), with broken Request files in folders the Explorer ignores.
fn folders_workspace() -> Workspace {
    let ws = Workspace::fixture("problems");
    for ignored in ["node_modules/pkg", ".cache", "build", "api/target"] {
        ws.write(&format!("{ignored}/broken.http"), "GET https://example.com/a b\n");
    }
    ws
}

#[test]
fn files_in_folders_the_explorer_ignores_and_other_files_are_not_checked() {
    let ws = folders_workspace();
    let run = ws.httpdesk(&["check"]);
    assert_eq!(
        run.lines(),
        [
            format!("api/admin/keys.rest:2:3: {NMAE}"),
            format!("api/users.http:2:1: {UNPARSEABLE}"),
            format!("docs/notes.http:2:1: {UNPARSEABLE}"),
        ]
    );
}

#[test]
fn with_folders_or_files_only_those_are_checked() {
    let ws = folders_workspace();
    assert_eq!(
        ws.httpdesk(&["check", "api"]).lines(),
        [format!("api/admin/keys.rest:2:3: {NMAE}"), format!("api/users.http:2:1: {UNPARSEABLE}")]
    );
    assert_eq!(
        ws.httpdesk(&["check", "docs/notes.http", "api/admin"]).lines(),
        [format!("api/admin/keys.rest:2:3: {NMAE}"), format!("docs/notes.http:2:1: {UNPARSEABLE}")]
    );
}

#[test]
fn paths_are_shown_relative_to_the_working_directory() {
    let ws = folders_workspace();
    let run = ws.httpdesk_in("api", &["check", "../docs", "users.http"]);
    // Ordered by where the files are (api/ before docs/), not by how they're shown.
    assert_eq!(
        run.lines(),
        [format!("users.http:2:1: {UNPARSEABLE}"), format!("../docs/notes.http:2:1: {UNPARSEABLE}")]
    );
}

#[test]
fn a_clean_workspace_prints_nothing_and_exits_0() {
    let ws = Workspace::new();
    ws.write("fine.http", "### Fine\nGET https://example.com\n");
    let run = ws.httpdesk(&["check"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 0));
}

#[test]
fn warnings_alone_exit_0() {
    let ws = folders_workspace();
    let run = ws.httpdesk(&["check", "api/admin"]);
    assert_eq!(run.lines(), [format!("api/admin/keys.rest:2:3: {NMAE}")]);
    assert_eq!(run.code, 0);
}

#[test]
fn a_path_that_cannot_be_read_exits_2_and_says_which() {
    let ws = folders_workspace();
    let run = ws.httpdesk(&["check", "api", "nowhere.http"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 2));
    assert!(run.stderr.contains("nowhere.http"), "{}", run.stderr);
}

#[test]
fn a_bad_invocation_exits_2_and_says_what_was_wrong() {
    let ws = folders_workspace();
    for args in [&["check", "--strict"][..], &["chekc"], &[]] {
        let run = ws.httpdesk(args);
        assert_eq!((run.stdout.as_str(), run.code), ("", 2), "{args:?}");
        assert!(!run.stderr.is_empty(), "{args:?}");
    }
    assert!(ws.httpdesk(&["check", "--strict"]).stderr.contains("--strict"));
    assert!(ws.httpdesk(&["chekc"]).stderr.contains("chekc"));
}

#[test]
fn a_file_that_is_not_a_request_file_exits_2() {
    let ws = folders_workspace();
    let run = ws.httpdesk(&["check", "api/readme.txt"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 2));
    assert!(run.stderr.contains("api/readme.txt"), "{}", run.stderr);
}

#[test]
fn json_gives_the_same_problems_as_an_array_of_objects() {
    let ws = folders_workspace();
    let run = ws.httpdesk(&["check", "--json", "api"]);
    assert_eq!(
        run.json(),
        serde_json::json!([
            {
                "file": "api/admin/keys.rest",
                "line": 2,
                "column": 3,
                "severity": "warning",
                "code": "unknown-directive",
                "message": "Unknown directive @nmae: neither Rider, VS Code nor HttpDesk reads it, so it's ignored"
            },
            {
                "file": "api/users.http",
                "line": 2,
                "column": 1,
                "severity": "error",
                "code": "unparseable-request-line",
                "message": "Can't read this request line: it should be a method, a URL and an optional HTTP version, and a URL can't contain spaces"
            }
        ])
    );
    assert_eq!(run.code, 1);
}

#[test]
fn json_of_a_clean_workspace_is_an_empty_array() {
    let ws = Workspace::new();
    ws.write("fine.http", "GET https://example.com\n");
    let run = ws.httpdesk(&["check", "--json"]);
    assert_eq!((run.json(), run.code), (serde_json::json!([]), 0));
}

/// The app opens any folder as a workspace; with no path, `check` checks the one the
/// working directory is in: the nearest folder above it (or itself) that the app has
/// opened.
#[test]
fn with_no_path_in_a_folder_of_a_workspace_the_app_opened_the_whole_workspace_is_checked() {
    let ws = folders_workspace();
    ws.opened_in_app("");
    let run = ws.httpdesk_in("api/admin", &["check"]);
    assert_eq!(
        run.lines(),
        [
            format!("keys.rest:2:3: {NMAE}"),
            format!("../users.http:2:1: {UNPARSEABLE}"),
            format!("../../docs/notes.http:2:1: {UNPARSEABLE}"),
        ]
    );
}

#[test]
fn with_no_path_in_a_folder_the_app_has_not_opened_that_folder_is_the_workspace() {
    let ws = folders_workspace();
    ws.opened_in_app("docs");
    let run = ws.httpdesk_in("api", &["check"]);
    assert_eq!(run.lines(), [format!("admin/keys.rest:2:3: {NMAE}"), format!("users.http:2:1: {UNPARSEABLE}")]);
}

#[test]
fn with_no_path_in_a_repository_the_app_has_not_opened_the_whole_repository_is_checked() {
    let ws = folders_workspace();
    ws.write(".git/HEAD", "ref: refs/heads/main\n");
    let run = ws.httpdesk_in("api/admin", &["check"]);
    assert_eq!(
        run.lines(),
        [
            format!("keys.rest:2:3: {NMAE}"),
            format!("../users.http:2:1: {UNPARSEABLE}"),
            format!("../../docs/notes.http:2:1: {UNPARSEABLE}"),
        ]
    );
    // A workspace the app opened inside it still wins.
    ws.opened_in_app("api");
    let run = ws.httpdesk_in("api/admin", &["check"]);
    assert_eq!(run.lines(), [format!("keys.rest:2:3: {NMAE}"), format!("../users.http:2:1: {UNPARSEABLE}")]);
}

#[test]
fn check_leaves_every_file_byte_for_byte_unchanged() {
    let ws = problems_workspace();
    ws.copy(format!("{}/problems", crate::support::FIXTURES), "folders")
        // Text the serializer would write differently: CRLF, a BOM, odd spacing.
        .write("crlf.http", "\u{feff}###  Odd\r\nGET   https://example.com/a b\r\nX:1\r\n\r\n{}")
        .write(".env/hidden.http", "GET https://example.com\n");
    let before = ws.snapshot();
    for args in [&["check"][..], &["check", "--json"], &["check", "folders", "crlf.http"]] {
        ws.httpdesk(args);
    }
    assert_eq!(ws.snapshot(), before);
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
    let commented_out_header = |line: u32, header: &str| {
        format!("commented-out-header.http:{line}:1: warning commented-out-header: HttpDesk doesn't show this as a switched-off header: to HttpDesk it's a comment. Write `#~ {header}` to show it as a header that's switched off")
    };
    let expected = [
        "commented-out-body.http:5:1: warning commented-out-body: Still sent as the body: `#` doesn't switch body lines off. To switch the body off, start each line with `#~|` and put them right under the headers, with no blank line".into(),
        commented_out_header(4, "X-Trace: 1"),
        commented_out_header(5, "Authorization: Bearer abc"),
        format!("header-after-body.http:5:1: {HEADER_IN_BODY}"),
        format!("header-after-body.http:6:1: {HEADER_IN_BODY}"),
        format!("header-after-body.http:42:1: {HEADER_IN_BODY}"),
        missing(7, "./payload.json"),
        missing(16, "./photo.png"),
        // No environment file here, and nothing else, defines `name`.
        "missing-file.http:23:6: error undefined-variable: {{name}} is undefined".into(),
        missing(24, "./letter.txt"),
        "missing-file.http:31:6: error undefined-variable: {{name}} is undefined".into(),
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
