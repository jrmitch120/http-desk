//! Ask agent (ADR-0018) over IPC, against a real PTY and real shells: `terminal_start_agent`
//! starts a Terminal as `terminal_start` does and types the Agent command into its shell
//! with the prompt. Each test's Agent command is harmless (`printf`, or a name no program has).

use std::path::Path;
#[cfg(unix)]
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::Manager;

use super::terminals::{workspace, Tapped};
use super::Harness;

/// Asks an agent as the page does: a new Terminal in `cwd`, wide enough that no test's line wraps.
fn ask(h: &Harness, cwd: &Path, command: &str, prompt: &str) -> u32 {
    let started = h.ok(
        "terminal_start_agent",
        json!({ "cwd": cwd, "cols": 250, "rows": 24, "command": command, "prompt": prompt, "onOutput": "__CHANNEL__:7" }),
    );
    started["id"].as_u64().expect("a Terminal id") as u32
}

/// Makes the Terminals started from now on run `script` with `/bin/sh -c`, in place of a shell.
#[cfg(unix)]
fn run_instead(h: &Harness, script: &str) {
    h.app.state::<crate::AppState>().terminals.use_shell("/bin/sh", &["-c", script]);
}

/// Quotes, `$`, backticks, backslashes, a line break and characters outside ASCII. The
/// typed line is echoed too, so the program brackets what it was given: only its own
/// output has the prompt straight after `<<`.
#[cfg(unix)]
const AWKWARD: &str = "It's \"quoted\" $HOME `date` \\n back\\\\slash 'a' é✓😀 $(id) !x # ~ * {prompt}\nsecond 'line'";
/// What a program given [`AWKWARD`] prints: the same, its line break a space.
#[cfg(unix)]
const AWKWARD_BACK: &str =
    "<<It's \"quoted\" $HOME `date` \\n back\\\\slash 'a' é✓😀 $(id) !x # ~ * {prompt} second 'line'>>";

#[cfg(unix)]
#[test]
fn an_awkward_prompt_reaches_the_agent_command_exactly_in_sh() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);

    let id = ask(&h, &root, r"printf '<<%s>>\n' {prompt}", AWKWARD);

    t.expect(id, AWKWARD_BACK);
}

#[cfg(unix)]
#[test]
fn an_awkward_prompt_reaches_the_agent_command_exactly_in_bash() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    h.app.state::<crate::AppState>().terminals.use_shell("/bin/bash", &["--norc", "--noprofile"]);

    let id = ask(&h, &root, r"printf '<<%s>>\n' {prompt}", AWKWARD);

    t.expect(id, AWKWARD_BACK);
}

/// PowerShell's quoting: a single quote doubled, the curly ones too, which it reads as quotes.
#[cfg(windows)]
#[test]
fn an_awkward_prompt_reaches_the_agent_command_exactly_in_pwsh() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    h.app.state::<crate::AppState>().terminals.use_shell("pwsh.exe", &["-NoLogo", "-NoProfile"]);

    let id = ask(
        &h,
        &root,
        "Write-Output ('<<' + {prompt} + '>>')",
        "It's \"quoted\" $env:PATH `n back\\slash \u{2018}curly\u{2019} é $(1+1) # {prompt}\nsecond 'line'",
    );

    t.expect(
        id,
        "<<It's \"quoted\" $env:PATH `n back\\slash \u{2018}curly\u{2019} é $(1+1) # {prompt} second 'line'>>",
    );
}

#[cfg(unix)]
#[test]
fn an_agent_command_without_a_place_for_the_prompt_gets_it_at_its_end() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);

    let id = ask(&h, &root, r"printf '<<%s>>\n'", "Why is it 500?");

    t.expect(id, "<<Why is it 500?>>");
}

/// Start Agent: no prompt (`null`), so the option that would take it goes with its place.
#[cfg(unix)]
#[test]
fn starting_an_agent_with_no_prompt_types_its_command_alone() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);

    let started = h.ok(
        "terminal_start_agent",
        json!({ "cwd": root, "cols": 250, "rows": 24, "command": r"printf '<<%s>>\n' --message {prompt} alone", "prompt": null, "onOutput": "__CHANNEL__:7" }),
    );

    t.expect(started["id"].as_u64().expect("a Terminal id") as u32, "<<alone>>");
}

#[test]
fn asking_with_no_agent_command_starts_nothing() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let _t = Tapped::new(&h);

    let refused = h.call(
        "terminal_start_agent",
        json!({ "cwd": root, "cols": 80, "rows": 24, "command": "  ", "prompt": "hi", "onOutput": "__CHANNEL__:7" }),
    );

    assert_eq!(refused.unwrap_err(), json!("No Agent command is set"));
}

#[cfg(unix)]
#[test]
fn the_asked_terminal_has_the_cli_on_its_path_as_any_terminal_does() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let app = tempfile::tempdir().unwrap();
    let cli = super::terminals::fake_cli(&crate::paths::canonicalize(app.path()).unwrap());
    let mut t = Tapped::new(&h);
    h.app.state::<crate::AppState>().terminals.use_cli(Some(&cli));

    let id = ask(&h, &root, "httpdesk {prompt}", "guide");

    t.expect(id, "<the cli ran with guide>");
}

/// The shell here prints, pauses for less than the quiet Ask agent waits for, and prints
/// again before it reads: typed at its first output, the line would be echoed between the two.
#[cfg(unix)]
#[test]
fn the_line_is_typed_only_once_the_shell_has_gone_quiet() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    run_instead(&h, "printf '[one]'; sleep 0.1; printf '[two]'; exec cat");

    let id = ask(&h, &root, "no-such-agent {prompt}", "hi");

    t.expect(id, "no-such-agent 'hi'");
    t.expect(id, "[two]");
    let text = t.text(id);
    assert!(
        text.find("[two]").unwrap() < text.find("no-such-agent").unwrap(),
        "typed before the shell settled: {text:?}"
    );
}

#[cfg(unix)]
#[test]
fn a_shell_that_never_goes_quiet_is_typed_into_after_five_seconds() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    run_instead(&h, "(while :; do printf .; sleep 0.1; done) & exec cat");
    let asked = Instant::now();

    let id = ask(&h, &root, "no-such-agent {prompt}", "hi");

    t.expect(id, "no-such-agent 'hi'");
    let waited = asked.elapsed();
    assert!(waited >= Duration::from_millis(4900), "typed after only {waited:?}");
}

#[cfg(unix)]
#[test]
fn nothing_is_typed_once_the_user_has_typed_in_the_terminal() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    run_instead(&h, "sleep 0.5; printf '[ready]'; exec cat");

    let id = ask(&h, &root, "no-such-agent {prompt}", "hi");
    t.write(id, b"y");

    t.expect(id, "[ready]");
    // Well past the quiet the line waits for.
    t.settle(Duration::from_secs(1));
    assert!(!t.text(id).contains("no-such-agent"), "typed after the user: {:?}", t.text(id));
}

/// The emulator answers a shell that asks where the cursor is through the same write as
/// typing (ConPTY asks as it starts): that is not the user typing.
#[cfg(unix)]
#[test]
fn the_emulators_answer_to_the_shell_does_not_count_as_typing() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    run_instead(&h, "sleep 0.5; printf '[ready]'; exec cat");

    let id = ask(&h, &root, "no-such-agent {prompt}", "hi");
    t.write(id, b"\x1b[1;1R\x1b[?62;4c");

    t.expect(id, "no-such-agent 'hi'");
}

#[test]
fn the_agent_command_is_unset_until_chosen_and_kept_across_a_restart() {
    let h = Harness::new();
    let mut settings = h.ok("get_settings", json!({}));
    assert_eq!(settings["agentCommand"], json!(null));
    settings["agentCommand"] = json!("gemini -i {prompt}");
    h.ok("save_settings", json!({ "settings": settings }));

    // A restart: the defaults, then whatever settings.json holds.
    *h.app.state::<crate::AppState>().settings.lock().unwrap() = crate::AppSettings::default();
    crate::load_settings(h.app.handle());

    assert_eq!(h.ok("get_settings", json!({}))["agentCommand"], json!("gemini -i {prompt}"));
}
