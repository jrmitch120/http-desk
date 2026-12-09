//! `httpdesk check` with an environment file that isn't valid: as in the app, where a
//! send that needs it fails and the other folders' environments still load, it spoils
//! only the requests that use it.

use crate::support::Workspace;

/// `billing/http-client.env.json` with a trailing comma on line 3.
const BROKEN: &str = "{\n  \"dev\": { \"billingHost\": \"https://billing.dev.example.com\" },\n}\n";
/// What `check` reports for it, once.
const REPORTED: &str = "billing/http-client.env.json:3:1: error invalid-environment-file: \
    this isn't a valid environment file (trailing comma), so the requests that use it can't be sent \
    and their variables aren't checked";

#[test]
fn a_broken_environment_file_leaves_the_requests_that_do_not_use_it_checked() {
    let ws = Workspace::fixture("environments");
    ws.write("billing/http-client.env.json", BROKEN);
    let run = ws.httpdesk(&["check", "login.http"]);
    assert_eq!((run.stdout.as_str(), run.stderr.as_str(), run.code), ("", "", 0));
    let run = ws.httpdesk(&["check", "undefined.http"]);
    assert_eq!(
        run.lines()[0],
        "undefined.http:4:27: error undefined-variable: {{region}} is undefined in environment dev"
    );
    assert_eq!(run.code, 1);
}

#[test]
fn a_broken_environment_file_is_reported_once_as_an_error_in_place_of_the_variables_of_the_requests_that_use_it() {
    let ws = Workspace::fixture("environments");
    ws.write("billing/http-client.env.json", BROKEN);
    ws.write("billing/more.http", "GET {{billingHost}}/more\nX-Upstream: {{host}}\n");
    let run = ws.httpdesk(&["check", "billing"]);
    assert_eq!((run.lines(), run.code), (vec![REPORTED], 1));
    // In the whole workspace, by file like any other finding.
    let run = ws.httpdesk(&["check"]);
    let lines = run.lines();
    assert_eq!(lines.iter().filter(|l| l.starts_with("billing/")).collect::<Vec<_>>(), [&REPORTED]);
    assert!(lines.iter().any(|l| l.starts_with("undefined.http:")), "{lines:?}");
    assert_eq!(lines[0], REPORTED);
    assert_eq!(run.code, 1);
}

#[test]
fn a_broken_environment_file_is_reported_as_json() {
    let ws = Workspace::fixture("environments");
    ws.write("billing/http-client.env.json", BROKEN);
    assert_eq!(
        ws.httpdesk(&["check", "--json", "billing"]).json(),
        serde_json::json!([{
            "file": "billing/http-client.env.json",
            "line": 3,
            "column": 1,
            "severity": "error",
            "code": "invalid-environment-file",
            "message": "this isn't a valid environment file (trailing comma), so the requests that use it can't be sent and their variables aren't checked"
        }])
    );
}

#[test]
fn a_broken_root_environment_file_spoils_every_request_and_still_lists_their_other_problems() {
    let ws = Workspace::new();
    ws.write("http-client.env.json", "{ \"dev\": ");
    ws.write("a.http", "# @nmae a\nGET {{host}}/a\n").write("b.http", "GET {{host}}/b\n");
    let run = ws.httpdesk(&["check"]);
    let lines = run.lines();
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert!(lines[0].starts_with("a.http:1:3: warning unknown-directive: "), "{lines:?}");
    assert!(lines[1].starts_with("http-client.env.json:1:9: error invalid-environment-file: "), "{lines:?}");
    assert_eq!(run.code, 1);
}

#[test]
fn an_environment_that_may_be_in_a_broken_file_is_not_a_bad_invocation() {
    // `sandbox` is defined only in the broken file: it can't be known not to exist.
    let ws = Workspace::fixture("environments");
    ws.write("billing/http-client.env.json", "{ \"sandbox\": {}, }");
    let run = ws.httpdesk(&["check", "--env", "sandbox", "billing"]);
    assert_eq!(run.code, 1, "{}", run.stderr);
    assert_eq!(run.lines().len(), 1);
    // With every environment file readable, it is.
    ws.write("billing/http-client.env.json", "{}");
    assert_eq!(ws.httpdesk(&["check", "--env", "sandbox", "billing"]).code, 2);
}
