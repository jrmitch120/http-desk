//! What `guide`, `check` and `--help` say about the live commands (ADR-0016): in a
//! Terminal whose app answers they point to them; anywhere else they read as they
//! did before the app could be driven.

use crate::fake_app::{gone, FakeApp};
use crate::support::Workspace;

/// An app that is there and would refuse any command: `guide` and `check` only ask
/// whether it answers.
fn app() -> FakeApp {
    FakeApp::replying(crate::fake_app::refusal("unknown-command", "no commands here"))
}

/// The guide's "Using the open app" section, up to the next `## ` heading.
fn live_section(guide: &str) -> Option<&str> {
    let start = guide.find("\n## Using the open app\n")? + 1;
    let rest = &guide[start..];
    let end = rest[1..].find("\n## ").map_or(rest.len(), |i| i + 2);
    Some(&rest[..end])
}

#[test]
fn connected_the_guide_has_the_live_section_and_does_not_say_requests_cannot_be_sent() {
    let ws = Workspace::new();
    let app = app();

    let run = ws.httpdesk_with(&app.env(), &["guide"]);

    assert_eq!(run.code, 0, "{}", run.stderr);
    assert!(live_section(&run.stdout).is_some(), "{}", run.stdout);
    assert!(!run.stdout.contains("can't send requests from here"), "{}", run.stdout);
    assert!(run.stdout.contains("Run `httpdesk check`"), "{}", run.stdout);
    assert!(app.requests().is_empty(), "the guide only asks whether the app answers");
}

#[test]
fn not_connected_the_guide_is_the_files_only_guide() {
    let ws = Workspace::new();
    let outside = ws.httpdesk(&["guide"]);
    assert!(outside.stdout.contains("can't send requests from here"), "{}", outside.stdout);
    assert_eq!(live_section(&outside.stdout), None);

    // A Terminal whose HttpDesk has quit reads the same guide as one outside HttpDesk.
    let run = ws.httpdesk_with(&gone(), &["guide"]);

    assert_eq!((run.stdout, run.stderr, run.code), (outside.stdout, String::new(), 0));
}

/// The live commands `httpdesk --help` lists, under its "Live commands" line: the
/// first word of each line up to the next blank one.
fn live_commands(ws: &Workspace) -> Vec<String> {
    let help = ws.httpdesk(&["--help"]).stdout;
    let mut lines = help.lines().skip_while(|line| !line.starts_with("Live commands"));
    let heading = lines.next().unwrap_or_else(|| panic!("no live commands in --help:\n{help}"));
    assert!(heading.contains("in a Terminal in HttpDesk"), "{heading}");
    lines
        .take_while(|line| !line.trim().is_empty())
        .map(|line| line.split_whitespace().next().unwrap().to_string())
        .collect()
}

#[test]
fn help_lists_the_live_commands_and_each_is_one() {
    let ws = Workspace::new();
    let commands = live_commands(&ws);

    for expected in ["status", "send", "open", "problems"] {
        assert!(commands.iter().any(|c| c == expected), "{expected} not in {commands:?}");
    }
    for command in &commands {
        let run = ws.httpdesk(&[command, "--help"]);
        assert_eq!(run.code, 0, "httpdesk {command} --help: {}", run.stderr);
        assert!(run.stdout.starts_with(&format!("Usage: httpdesk {command}")), "{}", run.stdout);
    }
}

#[test]
fn the_live_section_covers_every_live_command() {
    let ws = Workspace::new();
    let guide = ws.httpdesk_with(&app().env(), &["guide"]).stdout;
    let section = live_section(&guide).unwrap();

    for command in live_commands(&ws) {
        assert!(section.contains(&format!("`httpdesk {command}")), "the guide's live section doesn't cover {command}");
    }
}

#[test]
fn the_live_section_covers_refusals_dialogs_and_the_users_environment() {
    let guide = Workspace::new().httpdesk_with(&app().env(), &["guide"]).stdout;
    let section = live_section(&guide).unwrap();

    // Every refusal a live command can answer with, by the code `--json` shows.
    for code in [
        "unsaved-edits",
        "wrong-environment",
        "already-sending",
        "blocked",
        "declined",
        "cancelled",
        "not-sent-yet",
        "no-requests",
        "run-in-progress",
    ] {
        assert!(section.contains(&format!("`{code}`")), "no {code} in the live section");
    }
    for words in [
        "Terminal send",
        "Dialogs go to the user",
        "naming this\nTerminal",
        "`send --env <name>`",
        "no command changes them",
    ] {
        assert!(section.contains(words), "no {words:?} in the live section:\n{section}");
    }
}

#[test]
fn the_live_section_says_response_reports_the_latest_send() {
    let guide = Workspace::new().httpdesk_with(&app().env(), &["guide"]).stdout;
    let section = live_section(&guide).unwrap();

    assert!(section.contains("the request's latest send"), "{section}");
    assert!(section.contains("never an earlier response"), "{section}");
}

#[test]
fn response_help_says_it_reports_the_latest_send() {
    let help = Workspace::new().httpdesk(&["response", "--help"]).stdout;

    assert!(help.contains("latest send"), "{help}");
    assert!(help.contains("was declined, cancelled or blocked,"), "{help}");
}

/// A workspace whose one Request file has an error.
fn broken_workspace() -> Workspace {
    let ws = Workspace::new();
    ws.write("pets.http", "### List pets\nGET https://example.com/a b\n");
    ws
}

#[test]
fn connected_check_ends_with_a_hint_naming_send() {
    let ws = broken_workspace();
    let app = app();
    let outside = ws.httpdesk(&["check"]);

    let run = ws.httpdesk_with(&app.env(), &["check"]);

    let (hint, findings) = run.stdout.lines().collect::<Vec<_>>().split_last().map(|(h, f)| (*h, f.to_vec())).unwrap();
    assert_eq!(findings, outside.lines(), "the findings are as outside HttpDesk");
    assert!(hint.contains("`httpdesk send <file>#<request>`"), "{hint}");
    assert_eq!((run.code, run.stderr.as_str()), (outside.code, ""));
    assert!(app.requests().is_empty(), "check only asks whether the app answers");

    let clean = Workspace::new();
    clean.write("pets.http", "### List pets\nGET https://example.com/pets\n");
    let run = clean.httpdesk_with(&app.env(), &["check"]);
    assert_eq!((run.lines().len(), run.code), (1, 0), "{}", run.stdout);
    assert!(run.stdout.contains("`httpdesk send"), "{}", run.stdout);
}

#[test]
fn not_connected_check_has_no_hint_and_json_never_has_one() {
    let ws = broken_workspace();
    let outside = ws.httpdesk(&["check"]);
    assert!(!outside.stdout.contains("httpdesk send"), "{}", outside.stdout);

    let run = ws.httpdesk_with(&gone(), &["check"]);
    assert_eq!((run.stdout, run.code), (outside.stdout, outside.code));

    let outside = ws.httpdesk(&["check", "--json"]);
    let run = ws.httpdesk_with(&app().env(), &["check", "--json"]);
    assert_eq!((run.stdout, run.code), (outside.stdout, outside.code));
}

/// The live section with its lines joined: the guide wraps them where it will.
fn unwrapped_live_section() -> String {
    let guide = Workspace::new().httpdesk_with(&app().env(), &["guide"]).stdout;
    live_section(&guide).unwrap().split_whitespace().collect::<Vec<_>>().join(" ")
}

#[test]
fn the_live_section_says_when_to_run_and_when_to_send() {
    let section = unwrapped_live_section();

    for words in [
        "Use `run` whenever you send more than one request as one step",
        "a script, a sequence that depends on the Session",
        "or checking a file or folder",
        "Use `send` for a single request, including sending one request again and again while you fix it",
        "as `<file>#<request>` targets rather than write a throwaway `.http` file",
    ] {
        assert!(section.contains(words), "no {words:?} in the live section:\n{section}");
    }
}

#[test]
fn the_live_section_says_how_a_terminal_run_asks_records_and_reports() {
    let section = unwrapped_live_section();

    for words in [
        // The per-server rule: asked up front, blocked when the new server only shows during the Run.
        "asked again before the Run starts",
        "only appears during the Run (after a pre-request script, say) fails as a blocked send",
        // History, as for a Terminal send.
        "a Terminal run's sends go into History marked with this Terminal",
        // `response` reads what a Run got.
        "what the Run got for it",
        // Pending runs and collecting them.
        "**Pending run**",
        "`httpdesk runner --wait <seconds>`",
    ] {
        assert!(section.contains(words), "no {words:?} in the live section:\n{section}");
    }
}
