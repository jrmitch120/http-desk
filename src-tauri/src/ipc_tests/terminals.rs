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
pub(super) const WAIT: Duration = Duration::from_secs(20);

/// The Terminals of one app, with everything they have written so far.
pub(super) struct Tapped<'h> {
    h: &'h Harness,
    events: mpsc::Receiver<(u32, Output)>,
    seen: Vec<(u32, Output)>,
}

impl<'h> Tapped<'h> {
    pub(super) fn new(h: &'h Harness) -> Self {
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
    pub(super) fn start(&self, cwd: &Path) -> u32 {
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
    pub(super) fn enter(&self, id: u32, text: &str) {
        let newline = if cfg!(windows) { "\r\n" } else { "\n" };
        self.write(id, format!("{text}{newline}").as_bytes());
    }

    /// Writes `bytes` to Terminal `id`, as the page sends what was typed.
    pub(super) fn write(&self, id: u32, bytes: &[u8]) {
        self.h.ok("terminal_write", json!({ "id": id, "data": bytes }));
    }

    /// Takes in what has arrived until nothing more does for `quiet`.
    #[cfg(unix)]
    pub(super) fn settle(&mut self, quiet: Duration) {
        while let Ok(event) = self.events.recv_timeout(quiet) {
            self.seen.push(event);
        }
    }

    /// How many bytes Terminal `id` has written.
    #[cfg(unix)]
    fn bytes(&self, id: u32) -> usize {
        self.seen
            .iter()
            .filter(|(of, _)| *of == id)
            .map(|(_, o)| if let Output::Data(d) = o { d.len() } else { 0 })
            .sum()
    }

    /// Everything Terminal `id` has written, as text.
    pub(super) fn text(&self, id: u32) -> String {
        let bytes: Vec<u8> = self
            .seen
            .iter()
            .filter(|(of, _)| *of == id)
            .flat_map(|(_, o)| if let Output::Data(d) = o { d.clone() } else { Vec::new() })
            .collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    /// Whether Terminal `id`'s shell has exited by itself.
    pub(super) fn exited(&self, id: u32) -> bool {
        self.seen.iter().any(|(of, o)| *of == id && matches!(o, Output::Exit(_)))
    }

    /// Waits until `done` holds of what has arrived, failing with `what` and Terminal `id`'s text if it never does.
    pub(super) fn until(&mut self, id: u32, what: &str, done: impl Fn(&Self) -> bool) {
        let deadline = Instant::now() + WAIT;
        while !done(self) {
            let left = deadline.checked_duration_since(Instant::now()).unwrap_or_default();
            match self.events.recv_timeout(left) {
                Ok(event) => {
                    self.answer_cursor_query(&event);
                    self.seen.push(event);
                }
                Err(_) => panic!("{what} never happened; Terminal {id} wrote: {:?}", self.text(id)),
            }
        }
    }

    /// Answers a Terminal that asks where the cursor is, as the emulator on the page does.
    /// ConPTY asks when it starts and writes nothing more until it is told.
    fn answer_cursor_query(&self, (id, output): &(u32, Output)) {
        const QUERY: &[u8] = b"\x1b[6n";
        if !cfg!(windows) {
            return;
        }
        let asked = matches!(output, Output::Data(data) if data.windows(QUERY.len()).any(|w| w == QUERY));
        if asked {
            self.write(*id, b"\x1b[1;1R");
        }
    }

    /// Waits for Terminal `id` to write `text`.
    pub(super) fn expect(&mut self, id: u32, text: &str) {
        self.until(id, &format!("output {text:?}"), |t| t.text(id).contains(text));
    }
}

pub(super) fn workspace() -> (tempfile::TempDir, std::path::PathBuf) {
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
    t.write(id, b"\x03");

    t.expect_foreground(id, json!(null));
}

#[cfg(unix)]
#[test]
fn the_foreground_query_names_a_program_whose_first_process_has_exited() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let id = t.start(&root);

    // As `cat file | less`: the pipeline's first process leads its group, and is soon gone.
    t.enter(id, "true | sleep 600");

    t.expect_foreground(id, json!("sleep"));
    // And it stays so: the program is still running.
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(t.foreground(id), json!("sleep"));
}

/// Writes an executable script `name` in `dir`, run by the interpreter its first line names.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn script(dir: &Path, name: &str, text: &str) {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join(name);
    std::fs::write(&path, text).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn the_foreground_query_names_a_script_as_typed_not_its_interpreter() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let id = t.start(&root);
    // As `npm` and other CLIs are: a script the OS runs with the interpreter `env` finds,
    // so the process is the interpreter's (`sh` here, `node` for those).
    script(&root, "mytool", "#!/usr/bin/env sh\nsleep 600\n:\n");

    t.enter(id, &format!("{}/mytool", root.display()));

    t.expect_foreground(id, json!("mytool"));
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn the_foreground_query_names_the_interpreter_when_a_script_is_only_its_argument() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let id = t.start(&root);
    // An executable script, but `cat` isn't running it: it's reading it.
    script(&root, "mytool", "#!/usr/bin/env sh\nsleep 600\n");

    t.enter(id, &format!("cat - {}/mytool", root.display()));

    t.expect_foreground(id, json!("cat"));
}

#[cfg(target_os = "linux")]
#[test]
fn the_foreground_query_names_a_program_that_retitled_itself_by_its_first_word() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let id = t.start(&root);

    // As npm does ("npm run dev"): the title a process gives itself has its arguments in it.
    t.enter(id, "sh -c 'printf \"npm run dev\" > /proc/$$/comm; sleep 600; :'");

    t.expect_foreground(id, json!("npm"));
}

#[cfg(unix)]
#[test]
fn a_stuck_write_holds_up_neither_the_foreground_query_nor_another_terminal() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);
    let other = t.start(&root);
    // A program that reads nothing: what is written to it fills the PTY, and the write waits.
    t.enter(id, "sleep 600");
    t.expect_foreground(id, json!("sleep"));
    let webview = h.webview.clone();
    let (done, write_done) = mpsc::channel();
    std::thread::spawn(move || {
        let _ =
            super::call_on(&webview, "terminal_write", json!({ "id": id, "data": "x\n".repeat(2 << 20).as_bytes() }));
        let _ = done.send(());
    });
    assert!(write_done.recv_timeout(Duration::from_millis(500)).is_err(), "the write was not stuck");

    assert_eq!(t.foreground(id), json!("sleep"));
    assert_eq!(t.foreground(other), json!(null));
    t.enter(other, "echo $((1234567 * 3))");
    t.expect(other, "3703701");

    // It was stuck all the while.
    assert!(write_done.try_recv().is_err(), "the write was not stuck");
    h.ok("terminal_close", json!({ "id": id }));
}

#[cfg(unix)]
#[test]
fn bytes_that_are_not_text_reach_the_program_as_written() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);
    t.enter(id, "od -An -tu1 -N4 | tr -s ' ' ,");
    t.expect_foreground(id, json!("od"));

    // As a mouse report is: bytes that are no UTF-8 text.
    t.write(id, &[0xff, 0x80, 0xc3, b'\n']);

    t.expect(id, ",255,128,195,10");
}

/// How long with no output counts as a Terminal held back.
#[cfg(unix)]
const HELD: Duration = Duration::from_millis(700);

#[cfg(unix)]
#[test]
fn a_program_that_never_stops_writing_is_held_back_until_the_page_has_caught_up() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);
    let other = t.start(&root);

    // The page acknowledges nothing: it has drawn none of this yet.
    t.enter(id, "yes");
    t.settle(HELD);

    let held_at = t.bytes(id);
    assert!(held_at >= 1 << 20, "only {held_at} bytes before output stopped");
    assert!(held_at < 2 << 20, "{held_at} bytes and the program was not held back");
    // Another Terminal carries on meanwhile.
    t.enter(other, "echo $((1234567 * 3))");
    t.expect(other, "3703701");
    assert_eq!(t.bytes(id), held_at);

    // The page has drawn it all: the program writes again, and is held back again.
    h.ok("terminal_ack", json!({ "id": id, "bytes": held_at }));
    t.until(id, "more output", |t| t.bytes(id) > held_at);
    t.settle(HELD);
    assert!(t.bytes(id) < held_at + (2 << 20), "{} bytes and the program was not held back", t.bytes(id));

    // Held back or not, the Terminal closes.
    h.ok("terminal_close", json!({ "id": id }));
}

#[test]
fn acknowledging_output_of_a_terminal_that_is_gone_is_nothing() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let id = t.start(&root);
    h.ok("terminal_close", json!({ "id": id }));

    h.ok("terminal_ack", json!({ "id": id, "bytes": 4096 }));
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

/// A stand-in for the bundled `httpdesk` CLI, in its own `cli` folder under `base`:
/// a script that says it ran and with what. Returns the program's path.
#[cfg(unix)]
pub(super) fn fake_cli(base: &Path) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let program = base.join("cli").join("httpdesk");
    std::fs::create_dir_all(program.parent().unwrap()).unwrap();
    std::fs::write(&program, "#!/bin/sh\necho \"<the cli ran with $*>\"\n").unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    program
}

#[cfg(unix)]
#[test]
fn a_started_terminal_runs_httpdesk_from_path_and_has_its_path_in_httpdesk_cli() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let app = tempfile::tempdir().unwrap();
    let cli = fake_cli(&crate::paths::canonicalize(app.path()).unwrap());
    let mut t = Tapped::new(&h);
    h.app.state::<crate::AppState>().terminals.use_cli(Some(&cli));
    let app_path = std::env::var_os("PATH");
    let id = t.start(&root);

    t.enter(id, "httpdesk --version");
    t.expect(id, "<the cli ran with --version>");
    // The CLI's folder comes first; the rest of PATH is the app's.
    t.enter(id, r#"echo "[${PATH%%:*}]" "[${PATH#*:}]" "[$HTTPDESK_CLI]""#);
    t.expect(
        id,
        &format!(
            "[{}] [{}] [{}]",
            cli.parent().unwrap().display(),
            app_path.clone().unwrap_or_default().to_string_lossy(),
            cli.display()
        ),
    );
    // A startup file that resets PATH still leaves the program's own path.
    t.enter(id, r#"PATH=/usr/bin:/bin; "$HTTPDESK_CLI" check"#);
    t.expect(id, "<the cli ran with check>");

    assert_eq!(std::env::var_os("PATH"), app_path, "the app's own PATH is unchanged");
}

#[cfg(windows)]
#[test]
fn a_started_terminal_has_the_cli_folder_on_path_and_its_path_in_httpdesk_cli() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let app = tempfile::tempdir().unwrap();
    let cli = crate::paths::canonicalize(app.path()).unwrap().join("cli").join("httpdesk.exe");
    std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
    std::fs::write(&cli, b"").unwrap();
    let mut t = Tapped::new(&h);
    h.app.state::<crate::AppState>().terminals.use_cli(Some(&cli));
    let app_path = std::env::var_os("PATH");
    let id = t.start(&root);

    // `where` finds the program by name on PATH, as the shell would run it.
    t.enter(id, "echo [%HTTPDESK_CLI%] & where httpdesk");

    t.expect(id, &format!("[{}]", cli.display()));
    t.expect(id, &format!("{}\r", cli.display()));
    assert_eq!(std::env::var_os("PATH"), app_path, "the app's own PATH is unchanged");
}

#[cfg(unix)]
#[test]
fn a_terminal_of_an_app_without_the_cli_gets_the_apps_path_and_no_httpdesk_cli() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    h.app.state::<crate::AppState>().terminals.use_cli(None);
    let id = t.start(&root);

    t.enter(id, r#"echo "[$PATH]" "[${HTTPDESK_CLI-unset}]""#);

    let app_path = std::env::var_os("PATH").unwrap_or_default();
    t.expect(id, &format!("[{}] [unset]", app_path.to_string_lossy()));
}

/// The Standalone build (#329) carries the CLI embedded in its program file: these
/// tests have it carry a stand-in script instead of the real program.
#[cfg(all(unix, feature = "standalone"))]
mod standalone {
    use std::path::PathBuf;

    use tauri::Manager;

    use super::{workspace, Tapped};
    use crate::ipc_tests::Harness;

    /// A stand-in for the CLI the Standalone build carries, saying which `version` ran.
    fn embedded(version: &str) -> Vec<u8> {
        format!("#!/bin/sh\necho \"<the {version} cli ran with $*>\"\n").into_bytes()
    }

    /// An app whose program carries `bytes` as its CLI.
    fn carrying(bytes: Vec<u8>) -> Harness {
        let h = Harness::new();
        h.app.manage(crate::cli::Embedded(bytes));
        h
    }

    /// Where the Standalone build writes its CLI: beside its settings.
    fn written(h: &Harness) -> PathBuf {
        h.cfg.path().join("cli").join("httpdesk")
    }

    #[test]
    fn the_first_terminal_writes_the_embedded_cli_beside_the_settings_and_runs_it() {
        let h = carrying(embedded("1.0"));
        let (_ws, root) = workspace();
        let mut t = Tapped::new(&h);
        let id = t.start(&root);

        t.enter(id, r#"httpdesk --version; echo "[$HTTPDESK_CLI]""#);

        t.expect(id, "<the 1.0 cli ran with --version>");
        t.expect(id, &format!("[{}]", written(&h).display()));
        assert_eq!(std::fs::read(written(&h)).unwrap(), embedded("1.0"));
    }

    #[test]
    fn later_terminals_reuse_the_written_cli() {
        let h = carrying(embedded("1.0"));
        let (_ws, root) = workspace();
        let mut t = Tapped::new(&h);
        let first = t.start(&root);
        t.enter(first, "httpdesk one");
        t.expect(first, "<the 1.0 cli ran with one>");
        // Dated long ago: a copy written again would be dated now.
        let long_ago = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        std::fs::File::options().write(true).open(written(&h)).unwrap().set_modified(long_ago).unwrap();

        let second = t.start(&root);
        t.enter(second, "httpdesk two");

        t.expect(second, "<the 1.0 cli ran with two>");
        assert_eq!(std::fs::metadata(written(&h)).unwrap().modified().unwrap(), long_ago);
    }

    #[test]
    fn a_copy_left_by_an_older_or_newer_version_is_replaced_with_this_versions() {
        for other in ["0.9", "10.0"] {
            let h = carrying(embedded("1.0"));
            write_program(&written(&h), &embedded(other));
            let (_ws, root) = workspace();
            let mut t = Tapped::new(&h);
            let id = t.start(&root);

            t.enter(id, "httpdesk --version");

            t.expect(id, "<the 1.0 cli ran with --version>");
            assert_eq!(std::fs::read(written(&h)).unwrap(), embedded("1.0"), "over {other}'s");
        }
    }

    #[test]
    fn a_terminal_starts_without_the_cli_when_it_cannot_be_written() {
        let h = carrying(embedded("1.0"));
        // A file where the CLI's folder would go.
        std::fs::write(h.cfg.path().join("cli"), b"not a folder").unwrap();
        let (_ws, root) = workspace();
        let mut t = Tapped::new(&h);
        let id = t.start(&root);

        t.enter(id, r#"echo "[$PATH]" "[${HTTPDESK_CLI-unset}]""#);

        let app_path = std::env::var_os("PATH").unwrap_or_default();
        t.expect(id, &format!("[{}] [unset]", app_path.to_string_lossy()));
    }

    /// Writes `bytes` as a program at `path`, as another version would have.
    fn write_program(path: &std::path::Path, bytes: &[u8]) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn the_shell_gets_a_utf8_locale_when_the_app_has_none() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let terminals = &h.app.state::<crate::AppState>().terminals;

    // As the app has it: unset (started from the Dock), empty, the ASCII locale, and one of the user's.
    for (app_has, shell_gets) in [
        (None, "en_US.UTF-8"),
        (Some(""), "en_US.UTF-8"),
        (Some("C"), "en_US.UTF-8"),
        (Some("fr_FR.UTF-8"), "fr_FR.UTF-8"),
    ] {
        terminals.use_lang(app_has);
        let id = t.start(&root);

        t.enter(id, "echo [$LANG]");

        t.expect(id, &format!("[{shell_gets}]"));
    }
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
    let gone = h.call("terminal_write", json!({ "id": id, "data": [120] })).unwrap_err();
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
        h.call("terminal_write", json!({ "id": id, "data": [120] })).unwrap_err(),
        "The Terminal is no longer running"
    );
    // Closing it again is nothing.
    h.ok("terminal_close", json!({ "id": id }));
}

#[cfg(unix)]
#[test]
fn closing_a_terminal_reaps_a_shell_that_ignores_being_hung_up_on() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    h.app
        .state::<crate::AppState>()
        .terminals
        .use_shell("/bin/sh", &["-c", "trap '' HUP; echo re''ady; exec sleep 600"]);
    let id = t.start(&root);
    let shell = pid(&h, id);
    // The trap is set.
    t.expect(id, "ready");

    h.ok("terminal_close", json!({ "id": id }));

    assert!(!alive(shell), "the shell is still there after close");
}

#[cfg(unix)]
#[test]
fn closing_a_terminal_ends_the_program_running_in_it() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let mut t = Tapped::new(&h);
    let id = t.start(&root);
    // A program in the foreground, which says its process id first.
    // The quotes keep the typed line, however often the shell echoes it, from reading as the answer.
    t.enter(id, "sh -c 'echo program\"\"=$$.; exec sleep 600'");
    t.until(id, "the program's pid", |t| t.text(id).split("program=").nth(1).is_some_and(|rest| rest.contains('.')));
    let text = t.text(id);
    let program: u32 = text.split("program=").nth(1).unwrap().split('.').next().unwrap().parse().unwrap();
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
            h.call("terminal_write", json!({ "id": id, "data": [120] })).unwrap_err(),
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
