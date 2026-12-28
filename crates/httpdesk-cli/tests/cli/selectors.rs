//! `httpdesk send` and `response` with selectors (`--jsonpath`, `--header`,
//! `--status`, #359) against a fake app: they print only the values selected, one
//! line each, from the whole body.

use serde_json::{json, Value};

use crate::fake_app::FakeApp;
use crate::support::{Run, Workspace};

/// A send's result as the page answers it, with the response `body` (its text whole).
fn sent(body: &str) -> Value {
    json!({
        "request": {
            "method": "POST",
            "url": "https://api.example.com/pets",
            "headers": [["Content-Type", "application/json"]],
            "body": "{\"name\":\"Rex\"}",
            "bodySize": 14,
            "bodyMore": 0,
        },
        "response": {
            "status": 201,
            "statusText": "Created",
            "headers": [
                ["Content-Type", "application/json"],
                ["Location", "/pets/7"],
                ["Set-Cookie", "a=1"],
                ["set-cookie", "b=2"],
            ],
            "body": { "text": body, "size": body.len(), "more": 0 },
        },
        "tests": [],
        "logs": [],
        "warnings": [],
        "failed": null,
    })
}

const PET: &str = r#"{"id":7,"name":"Rex","price":10.50,"big":9007199254740993,"vaccinated":true,"owner":null,
  "tags":["good", "dog"],"collar":{"colour":"red", "size":2},"note":"say \"hi\"\n"}"#;

fn httpdesk(command: &str, result: Value, args: &[&str]) -> Run {
    let app = FakeApp::replying(json!({ "result": result }));
    let args = [&[command], args, &["a.http#x"]].concat();
    Workspace::new().httpdesk_with(&app.env(), &args)
}

#[test]
fn status_prints_the_status_code_alone() {
    for command in ["send", "response"] {
        let run = httpdesk(command, sent(PET), &["--status"]);
        assert_eq!((run.stdout.as_str(), run.stderr.as_str(), run.code), ("201\n", "", 0), "{command}");
    }
}

#[test]
fn a_header_is_matched_in_any_case_and_a_repeated_one_prints_its_values_joined() {
    assert_eq!(httpdesk("send", sent(PET), &["--header", "location"]).stdout, "/pets/7\n");
    assert_eq!(httpdesk("send", sent(PET), &["--header=LOCATION"]).stdout, "/pets/7\n");
    assert_eq!(httpdesk("response", sent(PET), &["--header", "Set-Cookie"]).stdout, "a=1, b=2\n");
}

#[test]
fn a_jsonpath_prints_a_string_unquoted_and_anything_else_as_compact_json_as_the_body_wrote_it() {
    let value = |path: &str| {
        let run = httpdesk("send", sent(PET), &["--jsonpath", path]);
        assert_eq!((run.stderr.as_str(), run.code), ("", 0), "{path}");
        run.stdout
    };
    assert_eq!(value("$.name"), "Rex\n");
    assert_eq!(value("$.note"), "say \"hi\"\n\n");
    assert_eq!(value("$.id"), "7\n");
    assert_eq!(value("$.price"), "10.50\n");
    assert_eq!(value("$.big"), "9007199254740993\n");
    assert_eq!(value("$.vaccinated"), "true\n");
    assert_eq!(value("$.owner"), "null\n");
    assert_eq!(value("$.collar"), "{\"colour\":\"red\",\"size\":2}\n");
    assert_eq!(value("$.tags"), "[\"good\",\"dog\"]\n");
    // Several matches: one JSON array, strings quoted in it.
    assert_eq!(value("$.tags[*]"), "[\"good\",\"dog\"]\n");
    assert_eq!(value("$.collar.*"), "[\"red\",2]\n");
}

#[test]
fn several_selectors_print_one_line_each_in_the_order_given() {
    let run =
        httpdesk("send", sent(PET), &["--jsonpath", "$.id", "--status", "--header", "Location", "--jsonpath=$.name"]);

    assert_eq!((run.lines(), run.stderr.as_str(), run.code), (vec!["7", "201", "/pets/7", "Rex"], "", 0));
}

#[test]
fn selectors_ask_for_the_whole_body_and_find_a_value_past_its_first_4_kb() {
    let body = format!("{{\"padding\":\"{}\",\"id\":\"far\"}}", "x".repeat(10_000));
    let app = FakeApp::answering(move |request| {
        // The page cuts the body at 4 KB unless asked for all of it.
        let mut result = sent(&body);
        if request["args"]["full"] != true {
            result["response"]["body"] =
                json!({ "text": &body[..4096], "size": body.len(), "more": body.len() - 4096 });
        }
        Some(json!({ "result": result }))
    });

    for command in ["send", "response"] {
        let run = Workspace::new().httpdesk_with(&app.env(), &[command, "--jsonpath", "$.id", "a.http#x"]);
        assert_eq!((run.stdout.as_str(), run.code), ("far\n", 0), "{command}: {}", run.stderr);
    }
}

#[test]
fn a_selector_that_matches_nothing_prints_no_value_says_which_on_stderr_and_exits_1() {
    for (selector, why) in [
        (&["--jsonpath", "$.nope"][..], "httpdesk: --jsonpath $.nope: matches nothing in the response body"),
        (&["--header", "X-Nope"][..], "httpdesk: --header X-Nope: the response has no X-Nope header"),
    ] {
        let run = httpdesk("send", sent(PET), &[&["--status"], selector, &["--jsonpath", "$.id"]].concat());
        assert_eq!((run.stdout.as_str(), run.stderr.trim_end(), run.code), ("", why, 1), "{selector:?}");

        let run = httpdesk("response", sent(PET), &[selector, &["--json"]].concat());
        let json = run.json();
        assert_eq!((&json["error"]["code"], run.code), (&json!("no-match"), 1), "{selector:?}");
        assert!(why.ends_with(json["error"]["message"].as_str().unwrap()), "{json}");
    }
}

#[test]
fn a_jsonpath_on_a_body_that_isnt_json_says_so_and_exits_1() {
    let run = httpdesk("send", sent("<pet id=\"7\"/>"), &["--status", "--jsonpath", "$.id"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 1));
    assert!(run.stderr.starts_with("httpdesk: --jsonpath $.id: the response body isn't JSON"), "{}", run.stderr);

    let mut binary = sent("");
    binary["response"]["body"] = json!({ "text": null, "size": 2749, "more": 2749 });
    let run = httpdesk("response", binary, &["--jsonpath", "$.id"]);
    assert_eq!((run.stdout.as_str(), run.code), ("", 1));
    assert!(run.stderr.contains("--jsonpath $.id: the response body isn't text"), "{}", run.stderr);
}

#[test]
fn with_selectors_failed_tests_and_the_log_go_to_stderr_after_the_values_and_exit_1() {
    let mut result = sent(PET);
    result["tests"] = json!([
        { "name": "is created", "passed": true, "message": null },
        { "name": "has an owner", "passed": false, "message": "expected null to be truthy" },
    ]);
    result["logs"] = json!(["made pet 7"]);
    result["failed"] = json!("1 test failed");
    result["sentAt"] = json!("2026-11-04T07:00:00.000Z");
    result["environment"] = json!("dev");
    result["timeMs"] = json!(42);

    for command in ["send", "response"] {
        let run = httpdesk(command, result.clone(), &["--jsonpath", "$.id", "--status"]);

        assert_eq!((run.lines(), run.code), (vec!["7", "201"], 1), "{command}");
        assert_eq!(
            run.stderr.lines().collect::<Vec<_>>(),
            [
                "sent: 2026-11-04T07:00:00.000Z with environment dev, 42 ms",
                "tests: 1 passed, 1 failed",
                "  passed: is created",
                "  FAILED: has an owner: expected null to be truthy",
                "log:",
                "  made pet 7",
                "httpdesk: 1 test failed",
            ],
            "{command}"
        );
    }
}

#[test]
fn with_json_the_reply_carries_each_selector_and_its_value_in_selected() {
    let run = httpdesk(
        "send",
        sent(PET),
        &["--json", "--status", "--header", "location", "--jsonpath", "$.collar", "--jsonpath", "$.tags[*]"],
    );

    let mut expected = sent(PET);
    expected["selected"] = json!([
        { "selector": "status", "value": 201 },
        { "selector": "header", "name": "location", "value": "/pets/7" },
        { "selector": "jsonpath", "path": "$.collar", "value": { "colour": "red", "size": 2 } },
        { "selector": "jsonpath", "path": "$.tags[*]", "value": ["good", "dog"] },
    ]);
    assert_eq!((run.json(), run.code), (expected, 0));
}

#[test]
fn a_selector_without_its_value_or_with_a_path_that_isnt_jsonpath_is_a_bad_command_line() {
    let ws = Workspace::new();
    let app = FakeApp::replying(json!({ "result": sent(PET) }));
    for args in [
        &["send", "a.http#x", "--jsonpath"][..],
        &["send", "--jsonpath=", "a.http#x"],
        &["response", "a.http#x", "--header"],
        &["send", "--jsonpath", "id", "a.http#x"],
        &["send", "--jsonpath", "$.[", "a.http#x"],
        &["response", "--status=1", "a.http#x"],
    ] {
        let run = ws.httpdesk_with(&app.env(), args);
        assert_eq!((run.stdout.as_str(), run.code), ("", 2), "{args:?}: {}", run.stderr);
    }
    assert!(app.requests().is_empty(), "nothing is asked of the app");
}

#[test]
fn help_for_send_and_response_and_the_guides_live_section_list_the_selectors() {
    let ws = Workspace::new();
    for command in ["send", "response"] {
        let help = ws.httpdesk(&[command, "--help"]).stdout;
        assert!(help.starts_with(&format!("Usage: httpdesk {command} [")), "{help}");
        for option in ["--jsonpath <path>", "--header <name>", "--status", "no-match", "selected"] {
            assert!(help.contains(option), "httpdesk {command} --help has no {option}:\n{help}");
        }
    }

    let app = FakeApp::replying(json!({ "error": { "code": "unknown-command", "message": "none" } }));
    let guide = ws.httpdesk_with(&app.env(), &["guide", "app"]).stdout;
    for words in ["--jsonpath <path>", "--header <name>", "--status", "`no-match`", "{{name.response.body.$.path}}"] {
        assert!(guide.contains(words), "the guide's `app` topic has no {words}");
    }
}
