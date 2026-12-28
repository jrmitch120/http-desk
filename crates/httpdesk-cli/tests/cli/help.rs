//! `httpdesk --help` and `--version`: what an agent sees when it tries the command.

use crate::support::Workspace;

#[test]
fn help_names_guide_and_check_in_its_first_lines() {
    let ws = Workspace::new();
    for flag in ["--help", "-h", "help"] {
        let run = ws.httpdesk(&[flag]);
        assert_eq!(run.code, 0, "{flag}");
        let top: Vec<&str> = run.lines().into_iter().take(5).collect();
        assert!(top.iter().any(|l| l.trim_start().starts_with("check")), "{flag}: {top:#?}");
        let guide = top.iter().find(|l| l.trim_start().starts_with("guide"));
        assert!(guide.is_some_and(|l| l.contains("read this before editing")), "{flag}: {top:#?}");
    }
}

#[test]
fn check_help_says_how_to_call_it() {
    let ws = Workspace::new();
    let run = ws.httpdesk(&["check", "--help"]);
    assert_eq!(run.code, 0);
    assert!(
        run.stdout.contains("httpdesk check") && run.stdout.contains("--json") && run.stdout.contains("--env"),
        "{}",
        run.stdout
    );
}

#[test]
fn guide_help_lists_its_topics_and_it_takes_no_options() {
    let ws = Workspace::new();
    let run = ws.httpdesk(&["guide", "--help"]);
    assert_eq!(run.code, 0);
    assert!(run.stdout.starts_with("Usage: httpdesk guide [topic]\n"), "{}", run.stdout);
    for topic in ["requests", "environments", "scripts", "app", "waiting", "all"] {
        assert!(run.lines().iter().any(|l| l.starts_with(&format!("  {topic} "))), "no {topic}: {}", run.stdout);
    }
    assert_eq!(ws.httpdesk(&["guide", "--json"]).code, 2);
}

#[test]
fn version_prints_the_version() {
    let ws = Workspace::new();
    for flag in ["--version", "-V"] {
        let run = ws.httpdesk(&[flag]);
        assert_eq!((run.stdout.as_str(), run.code), (concat!("httpdesk ", env!("CARGO_PKG_VERSION"), "\n"), 0));
    }
}
