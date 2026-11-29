//! Terminals (ADR-0012) over IPC, against a real PTY. The shell is `/bin/sh` on
//! Unix and `cmd.exe` on Windows (a test-only override), so the user's own shell
//! and its config don't matter. The mock runtime delivers no `ipc::Channel`
//! message to a test, so each Terminal's output is read through a tap on the
//! Terminals module: the same events its channel carries.

use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::Manager;

use super::Harness;
use crate::terminals::Output;

/// Long enough for a loaded CI machine; a passing test never waits this long.
const WAIT: Duration = Duration::from_secs(20);

/// The Terminals of one app, with everything they have written so far.
struct Tapped<'h> {
    h: &'h Harness,
    events: mpsc::Receiver<(u32, Output)>,
    seen: Vec<(u32, Output)>,
}

impl<'h> Tapped<'h> {
    fn new(h: &'h Harness) -> Self {
        let terminals = &h.app.state::<crate::AppState>().terminals;
        #[cfg(unix)]
        terminals.use_shell("/bin/sh", &[]);
        #[cfg(windows)]
        terminals.use_shell("cmd.exe", &[]);
        let (tx, events) = mpsc::channel();
        terminals.tap(move |id, output| {
            let _ = tx.send((id, output));
        });
        Tapped { h, events, seen: Vec::new() }
    }

    /// Starts a Terminal in `cwd` as the page does, wide enough that no test's line wraps.
    fn start(&self, cwd: &Path) -> u32 {
        let id =
            self.h.ok("terminal_start", json!({ "cwd": cwd, "cols": 200, "rows": 24, "onOutput": "__CHANNEL__:7" }));
        id["id"].as_u64().expect("a Terminal id") as u32
    }

    /// The program in Terminal `id`'s foreground, as the page asks for it.
    #[cfg(unix)]
    fn foreground(&self, id: u32) -> serde_json::Value {
        self.h.ok("terminal_foreground", json!({ "id": id }))
    }

    /// Waits for Terminal `id`'s foreground program to be `program` (null: only its shell).
    #[cfg(unix)]
    fn expect_foreground(&self, id: u32, program: serde_json::Value) {
        let deadline = Instant::now() + WAIT;
        while self.foreground(id) != program {
            assert!(Instant::now() < deadline, "the foreground program is {}, not {program}", self.foreground(id));
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Types `text` and Enter into Terminal `id`.
    fn enter(&self, id: u32, text: &str) {
        let newline = if cfg!(windows) { "\r\n" } else { "\n" };
        self.h.ok("terminal_write", json!({ "id": id, "data": format!("{text}{newline}") }));
    }

    /// Everything Terminal `id` has written, as text.
    fn text(&self, id: u32) -> String {
        let bytes: Vec<u8> = self
            .seen
            .iter()
            .filter(|(of, _)| *of == id)
            .flat_map(|(_, o)| if let Output::Data(d) = o { d.clone() } else { Vec::new() })
            .collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    /// Waits until `done` holds of what has arrived, failing with `what` and Terminal `id`'s text if it never does.
    fn until(&mut self, id: u32, what: &str, done: impl Fn(&Self) -> bool) {
        let deadline = Instant::now() + WAIT;
        while !done(self) {
            let left = deadline.checked_duration_since(Instant::now()).unwrap_or_default();
            match self.events.recv_timeout(left) {
                Ok(event) => self.seen.push(event),
                Err(_) => panic!("{what} never happened; Terminal {id} wrote: {:?}", self.text(id)),
            }
        }
    }

    /// Waits for Terminal `id` to write `text`.
    fn expect(&mut self, id: u32, text: &str) {
        self.until(id, &format!("output {text:?}"), |t| t.text(id).contains(text));
    }
}

fn workspace() -> (tempfile::TempDir, std::path::PathBuf) {
    let ws = tempfile::tempdir().unwrap();
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    (ws, root)
}

#[test]
fn a_terminal_starts_in_the_folder_it_is_given() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    std::fs::create_dir(root.join("api")).unwrap();
    let mut t = Tapped::new(&h);

    let id = t.start(&root.join("api"));
    t.enter(id, if cfg!(windows) { "cd" } else { "pwd" });

    // The typed command names no folder, so this is the shell's answer.
    t.expect(id, &root.join("api").to_string_lossy());
}

#[test]
fn a_started_terminal_says_which_shell_it_runs() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let _t = Tapped::new(&h);

    let started = h.ok("terminal_start", json!({ "cwd": root, "cols": 80, "rows": 24, "onOutput": "__CHANNEL__:7" }));

    // The program's name, without its folder or `.exe`.
    assert_eq!(started["shell"], if cfg!(windows) { "cmd" } else { "sh" });
}

#[cfg(unix)]
#[test]
fn the_foreground_query_names_the_program_while_it_runs_and_nothing_at_the_prompt() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);
    let other = t.start(&root);
    t.enter(id, "echo re''ady");
    t.expect(id, "ready");
    assert_eq!(t.foreground(id), json!(null));

    t.enter(id, "sleep 600");

    t.expect_foreground(id, json!("sleep"));
    // Each Terminal answers for itself.
    assert_eq!(t.foreground(other), json!(null));

    // Ctrl+C ends it.
    h.ok("terminal_write", json!({ "id": id, "data": "\u{3}" }));

    t.expect_foreground(id, json!(null));
}

#[cfg(unix)]
#[test]
fn the_foreground_query_answers_while_a_write_to_the_terminal_is_stuck() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let id = t.start(&root);
    // A program that reads nothing: what is written to it fills the PTY, and the write waits.
    t.enter(id, "sleep 600");
    t.expect_foreground(id, json!("sleep"));
    let webview = h.webview.clone();
    std::thread::spawn(move || {
        let _ = super::call_on(&webview, "terminal_write", json!({ "id": id, "data": "x\n".repeat(2 << 20) }));
    });
    std::thread::sleep(Duration::from_millis(300));

    assert_eq!(t.foreground(id), json!("sleep"));

    h.ok("terminal_close", json!({ "id": id }));
}

#[test]
fn the_foreground_query_fails_for_a_terminal_that_is_gone() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let id = t.start(&root);
    h.ok("terminal_close", json!({ "id": id }));

    let gone = h.call("terminal_foreground", json!({ "id": id })).unwrap_err();

    assert_eq!(gone, "The Terminal is no longer running");
}

#[test]
fn what_is_typed_runs_in_the_shell() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);

    // The answer isn't in what was typed, so an echo of the input alone doesn't pass.
    t.enter(id, if cfg!(windows) { "set /a 1234567 * 3" } else { "echo $((1234567 * 3))" });

    t.expect(id, "3703701");
}

#[cfg(unix)]
#[test]
fn a_resize_reaches_the_shell() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);
    t.enter(id, "stty size");
    t.expect(id, "24 200");

    h.ok("terminal_resize", json!({ "id": id, "cols": 132, "rows": 43 }));
    t.enter(id, "stty size");

    t.expect(id, "43 132");
}

#[cfg(unix)]
#[test]
fn multi_byte_output_arrives_byte_for_byte() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);

    // Typed as octal escapes, so the characters come only from the program: é ✓ 😀.
    t.enter(id, r"printf '<\303\251\342\234\223\360\237\230\200>\n'");

    t.expect(id, "<é✓😀>");
}

#[cfg(unix)]
#[test]
fn the_shell_is_told_which_terminal_it_runs_in() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);

    t.enter(id, "echo [$TERM $COLORTERM $TERM_PROGRAM $TERM_PROGRAM_VERSION]");

    t.expect(id, &format!("[xterm-256color truecolor HttpDesk {}]", env!("CARGO_PKG_VERSION")));
}

#[test]
fn a_shell_that_exits_sends_its_exit_code_last_and_the_terminal_is_gone() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);

    t.enter(id, "exit 3");

    t.until(id, "the exit message", |t| t.seen.iter().any(|(of, o)| *of == id && matches!(o, Output::Exit(_))));
    assert_eq!(t.seen.last(), Some(&(id, Output::Exit(Some(3)))));
    std::thread::sleep(Duration::from_millis(300));
    assert!(t.events.try_recv().is_err(), "something followed the exit message");
    let gone = h.call("terminal_write", json!({ "id": id, "data": "x" })).unwrap_err();
    assert_eq!(gone, "The Terminal is no longer running");
}

/// Whether process `pid` is still there, running or waiting to be reaped.
#[cfg(unix)]
fn alive(pid: u32) -> bool {
    // SAFETY: signal 0 sends nothing; it only asks whether the process exists.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

/// Waits until no process in `pids` is left.
#[cfg(unix)]
fn expect_gone(pids: &[u32]) {
    let deadline = Instant::now() + WAIT;
    while pids.iter().any(|p| alive(*p)) {
        assert!(
            Instant::now() < deadline,
            "still running: {:?}",
            pids.iter().filter(|p| alive(**p)).collect::<Vec<_>>()
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(unix)]
fn pid(h: &Harness, id: u32) -> u32 {
    h.app.state::<crate::AppState>().terminals.pid(id).expect("the shell's process id")
}

#[cfg(unix)]
#[test]
fn closing_a_terminal_reaps_its_shell_before_it_returns() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let id = t.start(&root);
    let shell = pid(&h, id);
    assert!(alive(shell));

    h.ok("terminal_close", json!({ "id": id }));

    // Not even a zombie: `kill -0` still finds one of those.
    assert!(!alive(shell), "the shell is still there after close");
    assert_eq!(
        h.call("terminal_write", json!({ "id": id, "data": "x" })).unwrap_err(),
        "The Terminal is no longer running"
    );
    // Closing it again is nothing.
    h.ok("terminal_close", json!({ "id": id }));
}

#[cfg(unix)]
#[test]
fn closing_a_terminal_ends_the_program_running_in_it() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);
    // A program in the foreground, which says its process id first.
    t.enter(id, "sh -c 'echo program=$$.; exec sleep 600'");
    t.until(id, "the program's pid", |t| t.text(id).split("program=").nth(2).is_some_and(|rest| rest.contains('.')));
    let text = t.text(id);
    let program: u32 = text.split("program=").nth(2).unwrap().split('.').next().unwrap().parse().unwrap();
    assert!(alive(program));

    h.ok("terminal_close", json!({ "id": id }));

    expect_gone(&[program]);
}

#[cfg(unix)]
#[test]
fn opening_another_workspace_ends_every_terminal() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let (_other_ws, other) = workspace();
    h.ok("open_workspace", json!({ "path": root }));
    let t = Tapped::new(&h);
    let ids = [t.start(&root), t.start(&root)];
    let shells = ids.map(|id| pid(&h, id));
    assert!(shells.iter().all(|p| alive(*p)));

    h.ok("open_workspace", json!({ "path": other }));

    assert!(!shells.iter().any(|p| alive(*p)), "a shell outlived its workspace");
    for id in ids {
        assert_eq!(
            h.call("terminal_write", json!({ "id": id, "data": "x" })).unwrap_err(),
            "The Terminal is no longer running"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_page_load_ends_every_terminal() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let shell = pid(&h, t.start(&root));

    // As a reload of the webview does.
    crate::page_loaded(&h.app.state::<crate::AppState>());

    assert!(!alive(shell), "the shell outlived the page that started it");
}

#[cfg(unix)]
#[test]
fn quitting_the_app_ends_every_terminal() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let shell = pid(&h, t.start(&root));

    crate::on_run_event(h.app.handle(), &tauri::RunEvent::Exit);

    assert!(!alive(shell), "the shell outlived the app");
}

#[test]
fn a_closed_terminal_sends_no_exit_message() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);
    t.enter(id, if cfg!(windows) { "echo ready" } else { "echo re''ady" });
    t.expect(id, "ready");

    h.ok("terminal_close", json!({ "id": id }));

    std::thread::sleep(Duration::from_millis(500));
    while let Ok(event) = t.events.try_recv() {
        t.seen.push(event);
    }
    assert!(!t.seen.iter().any(|(_, o)| matches!(o, Output::Exit(_))), "{:?}", t.seen);
}

#[test]
fn a_terminal_does_not_start_in_a_folder_that_is_not_there() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);

    let error =
        t.h.call(
            "terminal_start",
            json!({ "cwd": root.join("gone"), "cols": 80, "rows": 24, "onOutput": "__CHANNEL__:7" }),
        )
        .unwrap_err();

    assert_eq!(error, format!("{} is not a folder", root.join("gone").display()));
}
