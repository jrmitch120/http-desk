//! `httpdesk send --wait` (#360, ADR-0016 amended) against a fake app: the wait it asks
//! the app for, and what it prints and exits with when the app lets go of the send
//! before it finished (a Pending send).

use serde_json::{json, Value};

use crate::fake_app::{pending, FakeApp};
use crate::support::Workspace;

/// A pending reply for each thing a send can still be waiting on: the reason, the
/// dialog when it is the user, and the sentence the page says it with.
fn pendings() -> Vec<Value> {
    let user = |dialog: &str, message: &str| pending("waiting-for-user", Some(dialog), message);
    vec![
        user("trust", "HttpDesk is waiting for the user to answer the trust question for x."),
        user(
            "production-confirmation",
            "HttpDesk is waiting for the user to answer the protected-environment confirmation for x.",
        ),
        user("prompt-form", "HttpDesk is waiting for the user to answer the Prompt form for x."),
        user(
            "new-server-confirmation",
            "HttpDesk is waiting for the user to answer the new-server confirmation for x.",
        ),
        pending("waiting-for-server", None, "x was sent and the server hasn't replied yet."),
    ]
}

#[test]
fn send_with_wait_asks_the_app_to_wait_that_many_seconds() {
    let ws = Workspace::new();
    ws.write("a.http", "### x\nGET http://example.com\n");
    let app = FakeApp::replying(pendings()[0].clone());

    ws.httpdesk_with(&app.env(), &["send", "--wait", "90", "a.http#x"]);
    ws.httpdesk_with(&app.env(), &["send", "a.http#x", "--wait=5", "--full"]);
    ws.httpdesk_with(&app.env(), &["send", "a.http#x"]);

    let file = ws.app_root().join("a.http");
    assert_eq!(
        app.requests().iter().map(|request| request["args"].clone()).collect::<Vec<_>>(),
        [
            json!({ "file": file, "request": "x", "full": false, "wait": 90 }),
            json!({ "file": file, "request": "x", "full": true, "wait": 5 }),
            // Without `--wait` the app waits until the send finishes.
            json!({ "file": file, "request": "x", "full": false }),
        ]
    );
}

#[test]
fn a_pending_send_exits_5_and_its_last_line_says_what_it_waits_on() {
    let ws = Workspace::new();
    for reply in pendings() {
        let app = FakeApp::replying(reply.clone());
        let message = reply["pending"]["message"].as_str().unwrap();

        let run = ws.httpdesk_with(&app.env(), &["send", "--wait", "30", "a.http#x"]);

        assert_eq!(
            (run.stdout.as_str(), run.stderr.as_str(), run.code),
            ("", &format!("httpdesk: pending: {message}\n")[..], 5),
            "{reply}"
        );
    }
}

#[test]
fn with_json_a_pending_send_prints_the_reply_with_its_reason() {
    let ws = Workspace::new();
    for reply in pendings() {
        let app = FakeApp::replying(reply.clone());

        let run = ws.httpdesk_with(&app.env(), &["send", "--wait", "30", "a.http#x", "--json"]);

        assert_eq!((run.json(), run.stderr.as_str(), run.code), (reply.clone(), "", 5), "{reply}");
        assert!(run.json()["pending"]["reason"].as_str().is_some_and(|reason| reason.starts_with("waiting-for-")));
    }
}

#[test]
fn a_wait_that_isnt_a_positive_whole_number_of_seconds_is_a_bad_command_line_and_asks_the_app_nothing() {
    let ws = Workspace::new();
    let app = FakeApp::replying(pendings()[0].clone());

    for args in [
        &["send", "a.http#x", "--wait"][..],
        &["send", "--wait=", "a.http#x"],
        &["send", "--wait", "0", "a.http#x"],
        &["send", "--wait", "-5", "a.http#x"],
        &["send", "--wait", "1.5", "a.http#x"],
        &["send", "--wait", "soon", "a.http#x"],
        &["send", "--wait=30s", "a.http#x"],
        &["send", "--wait", "99999999999999999999999", "a.http#x"],
    ] {
        let run = ws.httpdesk_with(&app.env(), args);
        assert_eq!((run.stdout.as_str(), run.code), ("", 2), "{args:?}");
        assert!(
            run.stderr.contains("--wait needs a whole number of seconds, from 1 to 86400"),
            "{args:?}: {}",
            run.stderr
        );
    }
    assert!(app.requests().is_empty());
}

#[test]
fn a_wait_longer_than_a_day_is_a_bad_command_line_and_asks_the_app_nothing() {
    let ws = Workspace::new();
    let app = FakeApp::replying(pendings()[0].clone());

    for command in ["send", "response"] {
        for wait in ["86401", "18446744073709551615"] {
            let run = ws.httpdesk_with(&app.env(), &[command, "--wait", wait, "a.http#x"]);
            assert_eq!((run.stdout.as_str(), run.code), ("", 2), "{command} --wait {wait}");
            assert!(run.stderr.contains("--wait needs a whole number of seconds, from 1 to 86400"), "{}", run.stderr);
        }
    }
    // A day is the longest.
    ws.httpdesk_with(&app.env(), &["send", "--wait", "86400", "a.http#x"]);
    assert_eq!(
        app.requests().iter().map(|request| request["args"]["wait"].clone()).collect::<Vec<_>>(),
        [json!(86400)]
    );
}

#[test]
fn send_help_and_the_guide_say_how_to_stop_waiting_without_cancelling() {
    let ws = Workspace::new();

    // (Both wrap their lines where they will.)
    let unwrapped = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let help = unwrapped(&ws.httpdesk(&["send", "--help"]).stdout);
    assert!(help.contains("--wait <seconds>"), "{help}");
    assert!(help.contains("5 the wait ran out"), "{help}");

    // The live commands are in the guide a Terminal of a running app reads.
    let guide = ws.httpdesk_with(&FakeApp::replying(pendings()[0].clone()).env(), &["guide"]).stdout;
    let live = &guide[guide.find("## Using the open app").expect("the guide has the section")..];
    let live = unwrapped(live);
    assert!(live.contains("send --wait <seconds>"), "{live}");
    assert!(live.contains("shorter than your harness's time limit"), "{live}");
    assert!(live.contains("exits 5"), "{live}");
    assert!(live.contains("Pending send"), "{live}");
}
