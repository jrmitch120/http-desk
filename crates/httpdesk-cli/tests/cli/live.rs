//! The live commands (ADR-0016) against a fake app: what `httpdesk` asks the app's
//! socket, and what it prints and exits with for each answer.

use serde_json::json;

use crate::fake_app::{cases, gone, refusal, slashed, FakeApp, TOKEN};
use crate::support::Workspace;

#[test]
fn each_sample_reply_is_printed_as_lines_and_as_json() {
    let ws = Workspace::new();
    for case in cases(ws.root()) {
        let app = FakeApp::replying(case.reply.clone());
        let args: Vec<&str> = case.args.iter().map(String::as_str).collect();

        let run = ws.httpdesk_with(&app.env(), &args);
        assert_eq!(
            (run.lines(), run.code),
            (case.stdout.iter().map(String::as_str).collect(), case.exit),
            "{}",
            case.name
        );

        if let Some(stderr) = &case.stderr {
            assert_eq!(run.stderr.lines().collect::<Vec<_>>(), *stderr, "{}", case.name);
        }

        let run = ws.httpdesk_with(&app.env(), &[&args[..], &["--json"]].concat());
        assert_eq!((run.json(), run.code), (case.json.clone(), case.exit), "{} --json", case.name);

        // What the app forwards to its page is what the CLI asked, under the Terminal's name.
        for request in app.requests() {
            assert_eq!(
                (&request["command"], &slashed(&request["args"])),
                (&case.message["command"], &case.message["args"]),
                "{}",
                case.name
            );
        }
    }
}

#[test]
fn a_command_carries_the_protocol_version_and_the_terminals_token() {
    let ws = Workspace::new();
    let app = FakeApp::replying(
        json!({ "result": { "workspace": ws.root(), "environment": null, "tab": null, "trusted": true } }),
    );

    ws.httpdesk_with(&app.env(), &["status"]);

    assert_eq!(app.requests(), [json!({ "version": 2, "token": TOKEN, "command": "status", "args": {} })]);
}

#[test]
fn status_names_a_production_environment_and_a_window_with_nothing_open() {
    let ws = Workspace::new();
    let status = |reply| ws.httpdesk_with(&FakeApp::replying(json!({ "result": reply })).env(), &["status"]).stdout;

    assert_eq!(
        status(
            json!({ "workspace": ws.root(), "environment": "live", "production": true, "tab": null, "trusted": true })
        ),
        format!(
            "connected: yes\nworkspace: {}\nenvironment: live (production)\ntab: none\ntrusted: yes\n",
            ws.root().display()
        )
    );
    // No environment selected; a file view has no request; a file outside the folder keeps its whole path.
    assert_eq!(
        status(
            json!({ "workspace": ws.root(), "environment": null, "production": false, "tab": { "file": "/elsewhere/notes.http", "request": null }, "trusted": false })
        ),
        format!(
            "connected: yes\nworkspace: {}\nenvironment: none\ntab: /elsewhere/notes.http\ntrusted: no\n",
            ws.root().display()
        )
    );
}

#[test]
fn the_active_tabs_file_is_named_from_the_folder_the_command_runs_in() {
    let ws = Workspace::new();
    ws.write("api/pets.http", "GET https://example.com\n");
    let root = ws.app_root();
    let app = FakeApp::replying(json!({ "result": {
        "workspace": root, "environment": null, "production": false,
        "tab": { "file": root.join("api").join("pets.http"), "request": "List pets" }, "trusted": true,
    } }));

    let run = ws.httpdesk_in_with("api", &app.env(), &["status"]);

    assert_eq!(run.lines()[3], "tab: pets.http#List pets");
}

#[test]
fn outside_a_terminal_status_says_httpdesk_isnt_connected_and_exits_3() {
    let ws = Workspace::new();

    let run = ws.httpdesk(&["status"]);

    assert_eq!((run.stdout.as_str(), run.code), ("", 3));
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{}", run.stderr);

    let run = ws.httpdesk(&["status", "--json"]);
    assert_eq!(run.code, 3);
    assert_eq!(run.json()["error"]["code"], "not-connected");
    assert_eq!(run.stderr, "");
}

#[test]
fn one_variable_alone_or_a_socket_that_has_gone_is_not_connected() {
    let ws = Workspace::new();
    let app = FakeApp::replying(json!({ "result": {} }));
    let env = app.env();

    for env in [&env[..1], &env[1..], &gone()[..]] {
        let run = ws.httpdesk_with(env, &["status"]);
        assert_eq!(run.code, 3, "{env:?}");
        assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{env:?}: {}", run.stderr);
    }
    assert_eq!(app.requests(), [] as [serde_json::Value; 0]);
}

#[test]
fn in_a_terminal_of_an_app_that_couldnt_open_its_socket_status_says_access_isnt_available_and_why() {
    let ws = Workspace::new();
    let why = ("HTTPDESK_UNAVAILABLE", "/tmp/httpdesk-501 isn't a folder of this user's".to_string());

    let run = ws.httpdesk_with(std::slice::from_ref(&why), &["status"]);

    assert_eq!((run.stdout.as_str(), run.code), ("", 3));
    assert!(
        run.stderr.starts_with(
            "httpdesk: Terminal access isn't available in this HttpDesk: /tmp/httpdesk-501 isn't a folder of this user's."
        ),
        "{}",
        run.stderr
    );
    let run = ws.httpdesk_with(std::slice::from_ref(&why), &["status", "--json"]);
    assert_eq!(run.code, 3);
    assert_eq!(run.json()["error"]["code"], "not-connected");
    // The file commands work as they do outside HttpDesk.
    for command in ["check", "guide"] {
        assert_eq!(ws.httpdesk_with(std::slice::from_ref(&why), &[command]).code, 0, "{command}");
    }
}

#[test]
fn check_and_guide_work_on_files_alone_whether_or_not_the_app_answers() {
    let ws = Workspace::new();
    ws.write("a.http", "GET https://example.com\n");
    let app = FakeApp::replying(refusal("not-ready", "busy"));

    for env in [Vec::new(), gone(), app.env()] {
        assert_eq!(ws.httpdesk_with(&env, &["check"]).code, 0, "{env:?}");
        let guide = ws.httpdesk_with(&env, &["guide"]);
        assert!(guide.code == 0 && guide.stdout.contains("httpdesk check"), "{env:?}");
    }
}

#[test]
fn a_window_that_isnt_ready_fails_the_command_with_exit_3() {
    let ws = Workspace::new();
    let app =
        FakeApp::replying(refusal("not-ready", "HttpDesk isn't ready: its window is loading or busy. Try again."));

    let run = ws.httpdesk_with(&app.env(), &["status"]);

    assert_eq!((run.stdout.as_str(), run.code), ("", 3));
    assert_eq!(run.stderr, "httpdesk: HttpDesk isn't ready: its window is loading or busy. Try again.\n");

    // With --json the reply is printed as it came.
    let run = ws.httpdesk_with(&app.env(), &["status", "--json"]);
    assert_eq!(run.code, 3);
    assert_eq!(run.json(), refusal("not-ready", "HttpDesk isn't ready: its window is loading or busy. Try again."));
}

#[test]
fn each_refusal_exits_with_its_kind() {
    let ws = Workspace::new();
    for (code, exit) in [
        ("bad-token", 3),
        ("unknown-version", 3),
        ("not-ready", 3),
        ("unknown-command", 2),
        ("bad-arguments", 2),
        ("send-failed", 1),
        ("unsaved-edits", 4),
        ("declined", 4),
        ("a-code-from-a-later-version", 4),
    ] {
        let app = FakeApp::replying(refusal(code, "The reason."));
        let run = ws.httpdesk_with(&app.env(), &["status"]);
        assert_eq!((run.stderr.as_str(), run.code), ("httpdesk: The reason.\n", exit), "{code}");
        assert_eq!(ws.httpdesk_with(&app.env(), &["status", "--json"]).json()["error"]["code"], code);
    }
}

#[test]
fn an_app_that_hangs_up_without_answering_is_not_connected() {
    let ws = Workspace::new();
    let app = FakeApp::answering(|_| None);

    let run = ws.httpdesk_with(&app.env(), &["status"]);

    assert_eq!(run.code, 3);
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{}", run.stderr);
}

#[test]
fn status_takes_json_and_help_and_nothing_else() {
    let ws = Workspace::new();

    let help = ws.httpdesk(&["status", "--help"]);
    assert_eq!(help.code, 0);
    assert!(help.stdout.starts_with("Usage: httpdesk status [--json]\n"), "{}", help.stdout);
    for args in [&["status", "--full"][..], &["status", "api/pets.http"]] {
        let run = ws.httpdesk(args);
        assert_eq!(run.code, 2, "{args:?}");
        assert!(run.stderr.starts_with("httpdesk: status: "), "{}", run.stderr);
    }
}

#[test]
fn help_names_status() {
    let ws = Workspace::new();
    let help = ws.httpdesk(&["--help"]).stdout;
    assert!(help.lines().any(|l| l.trim_start().starts_with("status")), "{help}");
}
