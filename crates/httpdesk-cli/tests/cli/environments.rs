//! `httpdesk check --env <name>`: Undefined variables, Circular references and duplicate
//! `# @name`s, for one environment, resolved as a send resolves them. (With no `--env`:
//! `all_environments.rs`.)

use crate::support::Workspace;

#[test]
fn each_undefined_variable_is_an_error_at_its_line_and_column() {
    let ws = Workspace::fixture("environments");
    let run = ws.httpdesk(&["check", "--env", "dev", "undefined.http"]);
    assert_eq!(
        run.lines(),
        [
            "undefined.http:4:27: error undefined-variable: {{region}} is undefined in environment dev",
            "undefined.http:6:10: error undefined-variable: {{trace}} is undefined in environment dev",
            "undefined.http:9:20: error undefined-variable: {{bookId}} is undefined in environment dev",
        ]
    );
    assert_eq!(run.code, 1);
}

#[test]
fn a_circular_reference_is_reported_as_one_with_the_chain_followed() {
    let ws = Workspace::fixture("environments");
    let run = ws.httpdesk(&["check", "--env", "dev", "circular.http"]);
    assert_eq!(
        run.lines(),
        [
            "circular.http:5:25: error circular-reference: {{a}} is a circular reference: a → b → a in environment dev",
            "circular.http:8:9: error circular-reference: {{host}} is a circular reference: host → host in environment dev",
            "circular.http:9:5: error circular-reference: {{host}} is a circular reference: host → host in environment dev",
        ]
    );
    assert_eq!(run.code, 1);
}

#[test]
fn a_duplicate_name_is_a_warning_on_each_request_that_has_it() {
    let ws = Workspace::fixture("environments");
    let run = ws.httpdesk(&["check", "--env", "dev", "names.http"]);
    let duplicate = "warning duplicate-name: # @name login is also the name of another request in this file";
    assert_eq!(run.lines()[..2], [format!("names.http:2:3: {duplicate}"), format!("names.http:6:3: {duplicate}")]);
}

#[test]
fn a_duplicate_name_is_flagged_on_each_name_line_the_parser_reads_as_one() {
    let ws = Workspace::new();
    // `# @Name` and `//@name` name the request; an indented `#   @name` is description text.
    ws.write(
        "names.http",
        "### A\n# @Name login\nGET https://example.com/a\n\n### B\n//@name login\nGET https://example.com/b\n\n### C\n#   @name login\nGET https://example.com/c\n",
    );
    let duplicate = "warning duplicate-name: # @name login is also the name of another request in this file";
    assert_eq!(
        ws.httpdesk(&["check", "names.http"]).lines(),
        [format!("names.http:2:3: {duplicate}"), format!("names.http:6:3: {duplicate}")]
    );
}

#[test]
fn a_request_variable_is_defined_when_the_file_has_its_name_and_undefined_when_it_does_not() {
    let ws = Workspace::fixture("environments");
    let run = ws.httpdesk(&["check", "--env", "dev", "names.http"]);
    let undefined: Vec<&str> = run.lines().into_iter().filter(|l| l.contains("undefined-variable")).collect();
    assert_eq!(
        undefined,
        ["names.http:12:10: error undefined-variable: {{signup.response.body.$.id}} is undefined in environment dev"]
    );
}

/// The `apiKey` Secret of `dev`: its value is in the private environment file only,
/// which is never committed, so the fixture workspace doesn't have it.
fn with_secret(ws: &Workspace) -> &Workspace {
    ws.write("http-client.private.env.json", r#"{ "dev": { "apiKey": "s3cret" } }"#)
}

#[test]
fn a_secret_counts_as_defined() {
    let ws = Workspace::fixture("environments");
    assert_eq!(
        ws.httpdesk(&["check", "--env", "dev", "defined.http"]).lines(),
        ["defined.http:7:12: error undefined-variable: {{apiKey}} is undefined in environment dev"]
    );
    let run = with_secret(&ws).httpdesk(&["check", "--env", "dev", "defined.http"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 0));
}

#[test]
fn prompt_file_and_dynamic_variables_count_as_defined() {
    let ws = Workspace::fixture("environments");
    ws.write(
        "kinds.http",
        "@id = 7\n\n### Kinds\n# @prompt otp\nGET https://example.com/{{id}}?otp={{otp}}&u={{$uuid}}\nX-At: {{$timestamp}}\nX-Not: {{$nothing}}\n",
    );
    assert_eq!(
        ws.httpdesk(&["check", "--env", "dev", "kinds.http"]).lines(),
        ["kinds.http:7:8: error undefined-variable: {{$nothing}} is undefined in environment dev"]
    );
}

#[test]
fn a_name_a_script_anywhere_in_the_workspace_stores_with_a_literal_name_counts_as_defined() {
    let ws = Workspace::fixture("environments");
    // `csrf` is stored by a script written in a Request file, `sessionId` by a script
    // file another Request file names; `trace…` is stored under a computed name.
    ws.write(
        "billing/uses.http",
        "GET https://example.com/\nX-Csrf: {{csrf}}\nX-Session: {{sessionId}}\nX-Trace: {{trace}}\n",
    );
    assert_eq!(
        ws.httpdesk(&["check", "--env", "dev", "billing/uses.http"]).lines(),
        ["billing/uses.http:4:10: error undefined-variable: {{trace}} is undefined in environment dev"]
    );
}

#[test]
fn a_name_the_requests_own_pre_request_script_sets_counts_as_defined_for_it() {
    let ws = Workspace::new();
    ws.write("http-client.env.json", r#"{ "dev": {} }"#).write(
        "signed.http",
        "### Signed\n< {%\n  request.variables.set(\"signature\", \"abc\");\n%}\nGET https://example.com/\nX-Signature: {{signature}}\n\n### Not signed\nGET https://example.com/\nX-Signature: {{signature}}\n",
    );
    assert_eq!(
        ws.httpdesk(&["check", "--env", "dev"]).lines(),
        ["signed.http:10:14: error undefined-variable: {{signature}} is undefined in environment dev"]
    );
}

#[test]
fn a_folder_with_its_own_environment_files_is_checked_against_those_not_merged_with_a_parents() {
    let ws = Workspace::fixture("environments");
    // `billing/` defines `dev` itself: the root's `dev` (which has `host`) gives it nothing.
    assert_eq!(
        ws.httpdesk(&["check", "--env", "dev", "billing"]).lines(),
        ["billing/invoices.http:3:13: error undefined-variable: {{host}} is undefined in environment dev"]
    );
    // It doesn't define `staging`: the root's is the nearest, and supplies all of it.
    assert_eq!(
        ws.httpdesk(&["check", "--env", "staging", "billing"]).lines(),
        ["billing/invoices.http:2:5: error undefined-variable: {{billingHost}} is undefined in environment staging"]
    );
}

#[test]
fn a_folder_that_does_not_define_the_environment_is_checked_with_none_as_it_is_sent() {
    let ws = Workspace::fixture("environments");
    // Only `billing/` defines `sandbox`; a request at the root is sent with the shared variables alone.
    assert_eq!(
        ws.httpdesk(&["check", "--env", "sandbox", "login.http"]).lines(),
        ["login.http:2:6: error undefined-variable: {{host}} is undefined with no environment: this folder has no environment sandbox"]
    );
}

#[test]
fn with_no_path_the_whole_workspace_is_checked_for_the_environment() {
    let ws = Workspace::fixture("environments");
    let run = with_secret(&ws).httpdesk(&["check", "--env=staging"]);
    let places: Vec<&str> = run.lines().into_iter().map(|l| l.split(": ").next().unwrap()).collect();
    assert_eq!(
        places,
        [
            "billing/invoices.http:2:5",
            "circular.http:5:25",
            "circular.http:8:9",
            "circular.http:9:5",
            // `apiKey` is a Secret of `dev` only.
            "defined.http:7:12",
            "names.http:2:3",
            "names.http:6:3",
            "names.http:12:10",
            "undefined.http:5:23",
            "undefined.http:6:10",
            "undefined.http:9:20",
        ]
    );
    assert_eq!(run.code, 1);
}

#[test]
fn an_environment_no_folder_defines_is_a_bad_invocation_naming_those_that_exist() {
    let ws = Workspace::fixture("environments");
    for args in [&["check", "--env", "prod"][..], &["check", "--env", "prod", "billing"]] {
        let run = ws.httpdesk(args);
        assert_eq!((run.stdout.as_str(), run.code), ("", 2), "{args:?}");
        assert!(run.stderr.contains("prod"), "{}", run.stderr);
        assert!(run.stderr.contains("dev, staging, sandbox"), "{}", run.stderr);
    }
    let none = Workspace::new();
    none.write("a.http", "GET https://example.com/{{x}}\n");
    let run = none.httpdesk(&["check", "--env", "dev"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 2));
    assert!(run.stderr.contains("no environments"), "{}", run.stderr);
}

#[test]
fn env_without_a_name_is_a_bad_invocation() {
    let run = Workspace::fixture("environments").httpdesk(&["check", "--env"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 2));
    assert!(run.stderr.contains("--env"), "{}", run.stderr);
}

#[test]
fn json_names_the_environment_of_each_problem_that_depends_on_it() {
    let ws = Workspace::fixture("environments");
    let run = ws.httpdesk(&["check", "--json", "--env", "dev", "names.http"]);
    let found = run.json();
    assert_eq!(
        found[2],
        serde_json::json!({
            "file": "names.http",
            "line": 12,
            "column": 10,
            "severity": "error",
            "code": "undefined-variable",
            "message": "{{signup.response.body.$.id}} is undefined in environment dev",
            "environments": ["dev"]
        })
    );
    assert_eq!(found[0]["code"], "duplicate-name");
    assert_eq!(found[0].get("environments"), None);
}

#[test]
fn check_with_an_environment_leaves_every_file_unchanged() {
    let ws = Workspace::fixture("environments");
    let before = with_secret(&ws).snapshot();
    ws.httpdesk(&["check", "--env", "dev"]);
    assert_eq!(ws.snapshot(), before);
}
