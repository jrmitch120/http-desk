//! `httpdesk check` with no `--env`: each request is checked against every environment
//! its folder gets, and a problem found in several is reported once, naming them.

use crate::support::Workspace;

#[test]
fn a_variable_missing_from_one_environment_is_reported_once_naming_that_environment() {
    let ws = Workspace::fixture("environments");
    let run = ws.httpdesk(&["check", "undefined.http"]);
    assert_eq!(
        run.lines()[..2],
        [
            // `region` is in `staging` only, `token` in `dev` only.
            "undefined.http:4:27: error undefined-variable: {{region}} is undefined in environment dev",
            "undefined.http:5:23: error undefined-variable: {{token}} is undefined in environment staging",
        ]
    );
    assert_eq!(run.code, 1);
}

#[test]
fn a_variable_undefined_in_every_environment_is_reported_once_without_listing_them() {
    let ws = Workspace::fixture("environments");
    let run = ws.httpdesk(&["check", "undefined.http"]);
    assert_eq!(
        run.lines()[2..],
        [
            "undefined.http:6:10: error undefined-variable: {{trace}} is undefined in every environment",
            "undefined.http:9:20: error undefined-variable: {{bookId}} is undefined in every environment",
        ]
    );
}

#[test]
fn a_folders_environments_are_its_own_plus_its_parents_each_from_the_nearest_folder_that_defines_it() {
    let ws = Workspace::fixture("environments");
    // `billing/` defines `dev` and `sandbox` itself (with `billingHost`, without `host`)
    // and gets `staging` from the root (with `host`, without `billingHost`).
    assert_eq!(
        ws.httpdesk(&["check", "billing"]).lines(),
        [
            "billing/invoices.http:2:5: error undefined-variable: {{billingHost}} is undefined in environment staging",
            "billing/invoices.http:3:13: error undefined-variable: {{host}} is undefined in environments dev, sandbox",
        ]
    );
    // The root gets `dev` and `staging` only, and both have `host`.
    let run = ws.httpdesk(&["check", "login.http"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 0));
}

#[test]
fn in_a_repository_the_environments_do_not_depend_on_the_folder_check_is_run_in() {
    let ws = Workspace::fixture("environments");
    ws.write(".git/HEAD", "ref: refs/heads/main\n");
    // As from the root: `staging` and `host` come from the root's environment files.
    let expected = [
        "invoices.http:2:5: error undefined-variable: {{billingHost}} is undefined in environment staging",
        "invoices.http:3:13: error undefined-variable: {{host}} is undefined in environments dev, sandbox",
    ];
    assert_eq!(ws.httpdesk_in("billing", &["check", "invoices.http"]).lines(), expected);
    let run = ws.httpdesk_in("billing", &["check"]);
    assert_eq!(
        run.lines().iter().filter(|l| l.starts_with("invoices.http:")).collect::<Vec<_>>(),
        expected.iter().collect::<Vec<_>>()
    );
    assert_eq!(
        ws.httpdesk_in("billing", &["check", "--env", "staging", "invoices.http"]).lines(),
        ["invoices.http:2:5: error undefined-variable: {{billingHost}} is undefined in environment staging",]
    );
}

#[test]
fn a_workspace_with_no_environment_files_names_no_environment() {
    let ws = Workspace::new();
    ws.write("a.http", "@id = 7\n\n### A\nGET https://example.com/{{id}}/{{missing}}\n");
    let run = ws.httpdesk(&["check"]);
    assert_eq!(run.lines(), ["a.http:4:32: error undefined-variable: {{missing}} is undefined"]);
    assert_eq!(run.code, 1);
    assert_eq!(ws.httpdesk(&["check", "--json"]).json()[0].get("environments"), None);
}

#[test]
fn a_workspace_with_one_environment_names_it() {
    let ws = Workspace::new();
    ws.write("http-client.env.json", r#"{ "dev": {} }"#).write("a.http", "GET https://example.com/{{missing}}\n");
    assert_eq!(
        ws.httpdesk(&["check"]).lines(),
        ["a.http:1:25: error undefined-variable: {{missing}} is undefined in environment dev"]
    );
}

#[test]
fn json_lists_the_environments_each_problem_is_in() {
    let ws = Workspace::fixture("environments");
    let found = ws.httpdesk(&["check", "--json", "billing", "undefined.http"]).json();
    let environments: Vec<_> = found.as_array().unwrap().iter().map(|f| (&f["line"], &f["environments"])).collect();
    assert_eq!(
        serde_json::json!(environments),
        serde_json::json!([
            [2, ["staging"]],
            [3, ["dev", "sandbox"]],
            [4, ["dev"]],
            [5, ["staging"]],
            // Every one of them: the message doesn't list them, this does.
            [6, ["dev", "staging"]],
            [9, ["dev", "staging"]],
        ])
    );
    assert_eq!(
        found[1],
        serde_json::json!({
            "file": "billing/invoices.http",
            "line": 3,
            "column": 13,
            "severity": "error",
            "code": "undefined-variable",
            "message": "{{host}} is undefined in environments dev, sandbox",
            "environments": ["dev", "sandbox"]
        })
    );
}

#[test]
fn a_secret_of_one_environment_is_undefined_in_the_others_only() {
    let ws = Workspace::fixture("environments");
    assert_eq!(
        ws.httpdesk(&["check", "defined.http"]).lines(),
        ["defined.http:7:12: error undefined-variable: {{apiKey}} is undefined in every environment"]
    );
    // Its value is in the private environment file, which the fixture doesn't have.
    ws.write("http-client.private.env.json", r#"{ "dev": { "apiKey": "s3cret" } }"#);
    assert_eq!(
        ws.httpdesk(&["check", "defined.http"]).lines(),
        ["defined.http:7:12: error undefined-variable: {{apiKey}} is undefined in environment staging"]
    );
}

#[test]
fn circular_references_are_grouped_the_same_way_and_a_duplicate_name_is_reported_once() {
    let ws = Workspace::fixture("environments");
    assert_eq!(
        ws.httpdesk(&["check", "circular.http"]).lines(),
        [
            "circular.http:5:25: error circular-reference: {{a}} is a circular reference: a → b → a in every environment",
            "circular.http:8:9: error circular-reference: {{host}} is a circular reference: host → host in every environment",
            "circular.http:9:5: error circular-reference: {{host}} is a circular reference: host → host in every environment",
        ]
    );
    let duplicate = "warning duplicate-name: # @name login is also the name of another request in this file";
    assert_eq!(
        ws.httpdesk(&["check", "names.http"]).lines(),
        [
            format!("names.http:2:3: {duplicate}"),
            format!("names.http:6:3: {duplicate}"),
            "names.http:12:10: error undefined-variable: {{signup.response.body.$.id}} is undefined in every environment"
                .to_string(),
        ]
    );
}

#[test]
fn env_still_narrows_the_check_to_one_environment() {
    let ws = Workspace::fixture("environments");
    assert_eq!(
        ws.httpdesk(&["check", "--env", "staging", "undefined.http"]).lines(),
        [
            "undefined.http:5:23: error undefined-variable: {{token}} is undefined in environment staging",
            "undefined.http:6:10: error undefined-variable: {{trace}} is undefined in environment staging",
            "undefined.http:9:20: error undefined-variable: {{bookId}} is undefined in environment staging",
        ]
    );
}

#[test]
fn check_against_every_environment_leaves_every_file_unchanged() {
    let ws = Workspace::fixture("environments");
    let before = ws.snapshot();
    ws.httpdesk(&["check"]);
    assert_eq!(ws.snapshot(), before);
}
