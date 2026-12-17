//! Programs in Terminals using the app (ADR-0016): the real `httpdesk` CLI, and
//! plain connections, against the app's socket, with the test answering as the
//! page (it listens for the forwarded command and invokes the reply command).
//! The sample commands and replies are the ones the page's own suite reads
//! (`forwarded-commands.json`, see its `about`).
//!
//! The socket is a Unix domain socket in a folder, and on Windows a named pipe: what
//! is said over it is tested on both, and what keeps other users out on each.

use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Listener, Manager};

use super::terminals::{workspace, Tapped, WAIT};
use super::Harness;

/// The built `httpdesk` CLI: this workspace's, built once for the whole test run.
/// (Cargo gives a test only its own package's programs, so the test asks for this one.)
fn cli() -> &'static Path {
    static CLI: OnceLock<PathBuf> = OnceLock::new();
    CLI.get_or_init(|| {
        let build = Command::new(env!("CARGO"))
            .args(["build", "-p", "httpdesk-cli", "--message-format=json"])
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
            .stderr(Stdio::inherit())
            .output()
            .expect("cargo runs");
        assert!(build.status.success(), "the httpdesk CLI didn't build");
        String::from_utf8_lossy(&build.stdout)
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter(|message| message["reason"] == "compiler-artifact" && message["target"]["name"] == "httpdesk-cli")
            .find_map(|message| message["executable"].as_str().map(PathBuf::from))
            .expect("the build names the httpdesk CLI")
    })
}

/// What a run of the CLI printed and how it exited.
#[derive(Debug)]
struct Run {
    stdout: String,
    stderr: String,
    code: Option<i32>,
}

/// What a Terminal's shell was given to reach the app.
#[derive(Debug, Clone, PartialEq)]
struct Vars {
    socket: String,
    token: String,
}

/// An app whose socket is open, its Terminals, and the page's side of it: the
/// commands the app forwarded, for the test to answer.
struct Access<'h> {
    h: &'h Harness,
    t: Tapped<'h>,
    forwarded: mpsc::Receiver<Value>,
    /// The commands the app told the page are cancelled.
    cancelled: mpsc::Receiver<Value>,
    /// The commands the app asked the page about, their wait having run out.
    let_go: mpsc::Receiver<Value>,
    /// The folder the socket is in (on Windows, nothing is).
    #[cfg_attr(windows, allow(dead_code))]
    folder: tempfile::TempDir,
    root: PathBuf,
    _ws: tempfile::TempDir,
}

/// Closes the socket when a test's app goes: its threads hold the app.
impl Drop for Access<'_> {
    fn drop(&mut self) {
        self.h.app.state::<crate::AppState>().live.stop();
    }
}

impl<'h> Access<'h> {
    fn new(h: &'h Harness) -> Self {
        Self::in_folder(h, tempfile::tempdir().unwrap())
    }

    /// An app that keeps its socket in `folder`, with a workspace open.
    fn in_folder(h: &'h Harness, folder: tempfile::TempDir) -> Self {
        let live = &h.app.state::<crate::AppState>().live;
        live.use_folder(&folder.path().join("httpdesk"));
        // As setup does (the mock runtime doesn't run it).
        crate::live::start(h.app.handle());
        let (tx, forwarded) = mpsc::channel();
        h.app.listen(crate::live::COMMAND_EVENT, move |event| {
            let _ = tx.send(serde_json::from_str(event.payload()).unwrap());
        });
        let (tx, cancelled) = mpsc::channel();
        h.app.listen(crate::live::CANCELLED_EVENT, move |event| {
            let _ = tx.send(serde_json::from_str(event.payload()).unwrap());
        });
        let (tx, let_go) = mpsc::channel();
        h.app.listen(crate::live::LET_GO_EVENT, move |event| {
            let _ = tx.send(serde_json::from_str(event.payload()).unwrap());
        });
        let (ws, root) = workspace();
        h.ok("open_workspace", json!({ "path": root }));
        Access { h, t: Tapped::new(h), forwarded, cancelled, let_go, folder, root, _ws: ws }
    }

    /// Starts a Terminal and reads what its shell was given.
    fn terminal(&mut self) -> (u32, Vars) {
        let id = self.t.start(&self.root);
        (id, self.vars(id))
    }

    /// What Terminal `id`'s shell has in `HTTPDESK_SOCKET` and `HTTPDESK_TOKEN` (empty: unset).
    #[cfg(unix)]
    fn vars(&mut self, id: u32) -> Vars {
        // The typed line is echoed with the `$`; only the shell's answer has `=[`.
        self.t.enter(id, r#"echo "vars=[$HTTPDESK_SOCKET|$HTTPDESK_TOKEN]""#);
        let answer = |text: &str| {
            let (_, after) = text.rsplit_once("vars=[")?;
            let (inside, _) = after.split_once(']')?;
            let (socket, token) = inside.split_once('|')?;
            (!inside.contains('$')).then(|| Vars { socket: socket.to_string(), token: token.to_string() })
        };
        self.t.until(id, "the shell printing its variables", |t| answer(&t.text(id)).is_some());
        answer(&self.t.text(id)).unwrap()
    }

    /// What Terminal `id`'s shell has in `HTTPDESK_SOCKET` and `HTTPDESK_TOKEN` (empty: unset).
    #[cfg(windows)]
    fn vars(&mut self, id: u32) -> Vars {
        // `set` lists the variables whose names start so, one `NAME=value` a line. The
        // typed line is echoed with the `^`; only the shell's answer has the word whole.
        self.t.enter(id, "set HTTPDESK_& echo vars-d^one");
        self.t.until(id, "the shell listing its variables", |t| t.text(id).contains("vars-done"));
        let text = self.t.text(id);
        let value = |name: &str| {
            let (_, after) = text.split_once(&format!("{name}="))?;
            Some(after.split(|c: char| c.is_control()).next().unwrap_or_default().to_string())
        };
        Vars {
            socket: value("HTTPDESK_SOCKET").unwrap_or_default(),
            token: value("HTTPDESK_TOKEN").unwrap_or_default(),
        }
    }

    /// Starts `httpdesk args…` in the workspace root, as a program in the Terminal with `vars` is.
    fn httpdesk(&self, vars: &Vars, args: &[&str]) -> Child {
        Command::new(cli())
            .args(args)
            .current_dir(&self.root)
            .env("HTTPDESK_SOCKET", &vars.socket)
            .env("HTTPDESK_TOKEN", &vars.token)
            .env("HTTPDESK_CONFIG_DIR", self.h.config_dir())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("the httpdesk CLI runs")
    }

    /// The next command the app forwarded to the page.
    fn forwarded(&self) -> Value {
        self.forwarded.recv_timeout(WAIT).expect("the app forwards a command to the page")
    }

    /// Whether the app forwards nothing for a while.
    fn nothing_forwarded(&self) -> bool {
        self.forwarded.recv_timeout(Duration::from_millis(300)).is_err()
    }

    /// The next command the app told the page is cancelled: `{ "id": … }`.
    fn cancelled(&self) -> Value {
        self.cancelled.recv_timeout(WAIT).expect("the app tells the page a command is cancelled")
    }

    /// Whether the app cancels nothing for a while.
    fn nothing_cancelled(&self) -> bool {
        self.cancelled.recv_timeout(Duration::from_millis(600)).is_err()
    }

    /// The next command the app asked the page about because its wait ran out: `{ "id": … }`.
    fn let_go(&self) -> Value {
        self.let_go.recv_timeout(WAIT).expect("the app asks the page what a command waits on")
    }

    /// Whether the app lets go of nothing for `long`.
    fn nothing_let_go_for(&self, long: Duration) -> bool {
        self.let_go.recv_timeout(long).is_err()
    }

    /// Answers forwarded command `id` as the page does.
    fn reply(&self, id: &Value, reply: &Value) {
        self.h.ok("terminal_command_reply", json!({ "id": id, "reply": reply }));
    }

    /// The page says forwarded command `id` is its own, and doesn't reply yet.
    fn accept(&self, id: &Value) {
        self.h.ok("terminal_command_accepted", json!({ "id": id }));
    }

    /// The sample forwarded commands, with this workspace's root in place of the mock's `/demo`.
    fn cases(&self) -> Vec<Value> {
        let path =
            concat!(env!("CARGO_MANIFEST_DIR"), "/../crates/httpdesk-core/tests/fixtures/forwarded-commands.json");
        // On Windows with `/` too, as the rest of each sample path has.
        let root = slashed(&Value::from(self.root.to_string_lossy())).to_string();
        let text = std::fs::read_to_string(path).unwrap().replace("/demo", root.trim_matches('"'));
        serde_json::from_str::<Value>(&text).unwrap()["cases"].as_array().unwrap().clone()
    }
}

/// `value` with every `\\` in its text a `/`, on Windows: the sample commands write paths
/// with `/`, and there the CLI sends them with `\\`. Elsewhere, `value` as it is.
fn slashed(value: &Value) -> Value {
    match value {
        Value::String(text) if cfg!(windows) => Value::String(text.replace('\\', "/")),
        Value::Array(all) => all.iter().map(slashed).collect(),
        Value::Object(all) => all.iter().map(|(key, value)| (key.clone(), slashed(value))).collect(),
        other => other.clone(),
    }
}

/// Waits for `child` to end.
fn finish(child: Child) -> Run {
    let out = child.wait_with_output().unwrap();
    Run {
        stdout: String::from_utf8(out.stdout).unwrap(),
        stderr: String::from_utf8(out.stderr).unwrap(),
        code: out.status.code(),
    }
}

/// A connection to the app's socket, as a program in a Terminal makes one.
#[cfg(unix)]
type Stream = std::os::unix::net::UnixStream;
/// A named pipe opens as a file does.
#[cfg(windows)]
type Stream = std::fs::File;

#[cfg(unix)]
fn connect(socket: &str) -> std::io::Result<Stream> {
    Stream::connect(socket)
}

#[cfg(windows)]
fn connect(socket: &str) -> std::io::Result<Stream> {
    /// ERROR_PIPE_BUSY: the pipe is taking another connection just now.
    const BUSY: i32 = 231;
    let tried_until = std::time::Instant::now() + WAIT;
    loop {
        match std::fs::OpenOptions::new().read(true).write(true).open(socket) {
            Err(e) if e.raw_os_error() == Some(BUSY) && std::time::Instant::now() < tried_until => {
                std::thread::sleep(Duration::from_millis(5));
            }
            opened => return opened,
        }
    }
}

/// Whether anything listens on the socket `vars` names.
fn listening(vars: &Vars) -> bool {
    connect(&vars.socket).is_ok()
}

/// A connection to the socket with `line` sent on it: a request under way.
fn send(vars: &Vars, line: &str) -> Stream {
    let mut stream = connect(&vars.socket).expect("the socket takes connections");
    writeln!(stream, "{line}").unwrap();
    stream
}

/// The reply line on `stream`.
fn reply_on(stream: Stream) -> Value {
    // Read on a thread of its own: a reply that never comes fails the test and doesn't hang it.
    let (tx, read) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let _ = tx.send(BufReader::new(stream).read_line(&mut line).map(|_| line));
    });
    let line = read.recv_timeout(WAIT).expect("the app replies in time").expect("the app replies");
    serde_json::from_str(&line).unwrap_or_else(|e| panic!("not a reply ({e}): {line:?}"))
}

/// Sends `line` to the socket as it is and returns the reply.
fn ask(vars: &Vars, line: &str) -> Value {
    reply_on(send(vars, line))
}

fn request(token: &str) -> String {
    json!({ "version": 2, "token": token, "command": "status", "args": {} }).to_string()
}

fn error_code(reply: &Value) -> &str {
    reply["error"]["code"].as_str().unwrap_or_else(|| panic!("not an error: {reply}"))
}

#[test]
fn each_sample_command_reaches_the_page_with_its_terminal_and_the_reply_reaches_the_cli() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (id, vars) = a.terminal();

    for case in a.cases() {
        let name = &case["name"];
        assert_eq!(case["message"]["terminal"]["id"], id, "{name}: the samples are from the first Terminal");
        let args: Vec<&str> = case["cli"]["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();

        let running = a.httpdesk(&vars, &args);
        let mut forwarded = a.forwarded();
        // The app numbers the command; the page answers by that number.
        let command = forwarded.as_object_mut().unwrap().remove("id").expect("a forwarded command has an id");
        let mut sample = case["message"].clone();
        sample.as_object_mut().unwrap().remove("id");
        assert_eq!(slashed(&forwarded), sample, "{name}");
        a.reply(&command, &case["reply"]);
        let run = finish(running);

        let lines: Vec<&str> = case["cli"]["stdout"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect();
        assert_eq!(run.stdout.lines().collect::<Vec<_>>(), lines, "{name}: {}", run.stderr);
        assert_eq!(run.code.map(i64::from), case["cli"]["exit"].as_i64(), "{name}");
        if let Some(stderr) = case["cli"]["stderr"].as_array() {
            assert_eq!(run.stderr.lines().map(Value::from).collect::<Vec<_>>(), *stderr, "{name}");
        }

        let running = a.httpdesk(&vars, &[&args[..], &["--json"]].concat());
        a.reply(&a.forwarded()["id"], &case["reply"]);
        let run = finish(running);
        assert_eq!(serde_json::from_str::<Value>(&run.stdout).unwrap(), case["cli"]["json"], "{name} --json");
    }
}

#[test]
fn the_pages_reply_goes_back_as_it_is() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    // Nothing the app knows the shape of.
    let reply = json!({ "result": { "z": [1, "two", null, { "three": 3.5 }], "a": "é\n" }, "more": true });

    let waiting = send(&vars, &request(&vars.token));
    a.reply(&a.forwarded()["id"], &reply);

    assert_eq!(reply_on(waiting), reply);
}

#[test]
fn a_started_terminal_has_the_socket_and_a_token_of_its_own() {
    let h = Harness::new();
    let mut a = Access::new(&h);

    let (_, first) = a.terminal();
    let (_, second) = a.terminal();

    #[cfg(unix)]
    {
        let socket = a.folder.path().join("httpdesk").join(format!("{}.sock", std::process::id()));
        assert_eq!(first.socket, socket.to_string_lossy());
    }
    #[cfg(windows)]
    assert!(first.socket.starts_with(r"\\.\pipe\httpdesk-"), "{:?}", first.socket);
    assert_eq!(second.socket, first.socket);
    assert!(first.token.len() >= 32, "a token is long enough not to be guessed: {:?}", first.token);
    assert_ne!(first.token, second.token);
}

/// Ask agent's Terminal (ADR-0018) is started as any other: its shell gets the socket and a
/// token of its own, which names it.
#[test]
fn a_terminal_started_by_ask_agent_has_the_socket_and_a_token_of_its_own() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, other) = a.terminal();
    // A line that does nothing in either shell: a comment in `sh`, `rem` in `cmd`.
    let command = if cfg!(windows) { "rem {prompt}" } else { ": {prompt}" };

    let started = h.ok(
        "terminal_start_agent",
        json!({ "cwd": a.root, "cols": 200, "rows": 24, "command": command, "prompt": "hi", "onOutput": "__CHANNEL__:7" }),
    );
    let id = started["id"].as_u64().unwrap() as u32;
    a.t.expect(id, "'hi'");
    let vars = a.vars(id);

    assert_eq!(vars.socket, other.socket);
    assert!(vars.token.len() >= 32, "{:?}", vars.token);
    assert_ne!(vars.token, other.token);
    assert_eq!(h.app.state::<crate::AppState>().terminals.holding(&vars.token), Some(id));
}

#[test]
fn a_terminal_of_an_app_without_a_socket_has_neither_variable() {
    let h = Harness::new();
    let (_ws, root) = workspace();
    let t = Tapped::new(&h);
    let mut a = Access {
        h: &h,
        t,
        forwarded: mpsc::channel().1,
        cancelled: mpsc::channel().1,
        let_go: mpsc::channel().1,
        folder: tempfile::tempdir().unwrap(),
        root,
        _ws,
    };

    let (_, vars) = a.terminal();

    assert_eq!(vars, Vars { socket: String::new(), token: String::new() });
}

#[test]
fn a_command_names_the_terminal_its_token_was_given_to() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (first, first_vars) = a.terminal();
    let (second, second_vars) = a.terminal();

    for (terminal, vars) in [(second, second_vars), (first, first_vars)] {
        let waiting = send(&vars, &request(&vars.token));
        let forwarded = a.forwarded();
        assert_eq!(forwarded["terminal"], json!({ "id": terminal }));
        a.reply(&forwarded["id"], &json!({ "result": null }));
        reply_on(waiting);
    }
}

#[test]
fn a_missing_or_wrong_token_is_refused() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let wrong = Vars { token: "f".repeat(vars.token.len()), ..vars.clone() };
    let run = finish(a.httpdesk(&wrong, &["status"]));
    assert_eq!((run.stdout.as_str(), run.code), ("", Some(3)));
    assert!(run.stderr.contains("Open a new Terminal"), "{}", run.stderr);

    for line in [
        json!({ "version": 2, "command": "status", "args": {} }),
        json!({ "version": 2, "token": "", "command": "status", "args": {} }),
        json!({ "version": 2, "token": null, "command": "status", "args": {} }),
        json!({ "version": 2, "token": &vars.token[1..], "command": "status", "args": {} }),
    ] {
        assert_eq!(error_code(&ask(&vars, &line.to_string())), "bad-token", "{line}");
    }
    assert!(a.nothing_forwarded(), "a refused command reached the page");
}

#[test]
fn a_token_is_refused_once_its_terminal_closes() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (closed, closed_vars) = a.terminal();
    let (_, open_vars) = a.terminal();

    h.ok("terminal_close", json!({ "id": closed }));

    assert_eq!(error_code(&ask(&closed_vars, &request(&closed_vars.token))), "bad-token");
    assert_eq!(finish(a.httpdesk(&closed_vars, &["status"])).code, Some(3));
    assert!(a.nothing_forwarded());
    // The other Terminal's still works.
    let waiting = send(&open_vars, &request(&open_vars.token));
    a.reply(&a.forwarded()["id"], &json!({ "result": {} }));
    assert_eq!(reply_on(waiting), json!({ "result": {} }));
}

#[test]
fn a_token_is_refused_once_its_shell_exits() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (id, vars) = a.terminal();

    a.t.enter(id, "exit");
    a.t.until(id, "the shell exiting", |t| t.exited(id));

    assert_eq!(error_code(&ask(&vars, &request(&vars.token))), "bad-token");
}

#[test]
fn every_token_is_refused_once_another_workspace_opens() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_other_ws, other) = workspace();
    let all = [a.terminal().1, a.terminal().1];

    h.ok("open_workspace", json!({ "path": other }));

    for vars in &all {
        assert_eq!(error_code(&ask(vars, &request(&vars.token))), "bad-token");
    }
    assert!(a.nothing_forwarded());
}

#[test]
fn a_request_of_another_protocol_version_is_told_to_open_a_new_terminal() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    for line in [
        // An `httpdesk` from before the pending reply, in a Terminal that outlived an update.
        json!({ "version": 1, "token": vars.token, "command": "status", "args": {} }),
        // A later protocol may share nothing else with this one.
        json!({ "version": 7, "auth": { "kind": "token" }, "do": ["status"] }),
        json!({ "token": vars.token, "command": "status" }),
    ] {
        let reply = ask(&vars, &line.to_string());
        assert_eq!(error_code(&reply), "unknown-version", "{line}");
        assert!(reply["error"]["message"].as_str().unwrap().contains("Open a new Terminal"), "{reply}");
    }
    assert_eq!(error_code(&ask(&vars, "status please")), "bad-request");
    assert!(a.nothing_forwarded());
}

#[cfg(unix)]
#[test]
fn the_sockets_folder_is_the_users_alone() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let folder = Path::new(&vars.socket).parent().unwrap();
    let mode = std::fs::metadata(folder).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700, "{mode:o}");
}

#[cfg(unix)]
#[test]
fn a_folder_others_could_open_is_closed_to_them_and_a_stale_socket_is_replaced() {
    let h = Harness::new();
    let base = tempfile::tempdir().unwrap();
    let folder = base.path().join("httpdesk");
    std::fs::create_dir(&folder).unwrap();
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();
    // What a crashed run with this process id left, and one of a process long gone
    // (ids near the top of the range are never handed out).
    let own = folder.join(format!("{}.sock", std::process::id()));
    let dead = folder.join(format!("{}.sock", i32::MAX - 1));
    drop(std::os::unix::net::UnixListener::bind(&own).unwrap());
    std::fs::write(&dead, "").unwrap();

    let mut a = Access::in_folder(&h, base);
    let (_, vars) = a.terminal();

    assert_eq!(std::fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700);
    assert!(!dead.exists(), "a gone process's socket was left behind");
    assert_eq!(vars.socket, own.to_string_lossy());
    // The socket answers: it is this app's, not the stale file.
    assert_eq!(error_code(&ask(&vars, &request("not a token"))), "bad-token");
}

#[cfg(unix)]
#[test]
fn no_socket_opens_in_a_folder_that_is_a_link_to_somewhere_else() {
    let h = Harness::new();
    let base = tempfile::tempdir().unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    let link = base.path().join("httpdesk");
    std::os::unix::fs::symlink(elsewhere.path(), &link).unwrap();

    let mut a = Access::in_folder(&h, base);
    let (_, vars) = a.terminal();

    assert_eq!(std::fs::read_dir(elsewhere.path()).unwrap().count(), 0);
    // It opens in a new folder of its own beside the link instead (#350).
    assert_ne!(Path::new(&vars.socket).parent(), Some(link.as_path()));
    assert!(listening(&vars));
}

/// The pipe's name is all that leads to it: it is new each time the app opens one, and
/// long enough not to be guessed.
#[cfg(windows)]
#[test]
fn each_running_app_has_a_pipe_with_a_random_name_of_its_own() {
    let (h, other) = (Harness::new(), Harness::new());
    let (mut a, mut b) = (Access::new(&h), Access::new(&other));

    let (first, second) = (a.terminal().1.socket, b.terminal().1.socket);

    let random = |name: &str| name.strip_prefix(r"\\.\pipe\httpdesk-").map(str::len);
    assert!(random(&first) >= Some(32) && random(&second) >= Some(32), "{first:?}, {second:?}");
    assert_ne!(first, second);
    // Opened again (the switch in Settings turned off and on), the app's pipe is another.
    let live = &h.app.state::<crate::AppState>().live;
    live.stop();
    crate::live::start(h.app.handle());
    assert_ne!(a.terminal().1.socket, first);
}

#[cfg(windows)]
#[test]
fn the_pipe_admits_only_the_user_the_app_runs_as() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let pipe = connect(&vars.socket).unwrap();

    // Owned by this user; a protected access list (nothing inherited) whose one entry allows this user.
    // Windows writes a well-known account by its alias (the built-in Administrator as `LA`), so
    // the accounts are compared as security identifiers, not as text.
    let user = windows::user();
    let security = windows::security_of(&pipe);
    let (owner, list) = security.split_once("D:").unwrap_or_else(|| panic!("no access list: {security}"));
    let owner = owner.strip_prefix("O:").unwrap_or_else(|| panic!("no owner: {security}"));
    assert!(windows::is_user(owner), "owner {owner} is not {user}: {security}");
    let entry = list.strip_prefix("P(A;;").and_then(|e| e.strip_suffix(')'));
    let entry = entry.unwrap_or_else(|| panic!("not one protected allow entry: {security}"));
    assert_eq!(list.matches('(').count(), 1, "{security}");
    let trustee = entry.rsplit(';').next().unwrap();
    assert!(windows::is_user(trustee), "entry for {trustee} is not for {user}: {security}");
}

/// What Windows says of who may open a pipe, for the test above.
#[cfg(windows)]
mod windows {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

    use windows_sys::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HANDLE};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW, ConvertStringSidToSidW,
        GetSecurityInfo, SDDL_REVISION_1, SE_KERNEL_OBJECT,
    };
    use windows_sys::Win32::Security::{
        EqualSid, GetTokenInformation, TokenUser, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, PSID, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    /// Reads the 0-terminated UTF-16 text at `text` and frees it.
    unsafe fn take(text: *mut u16) -> String {
        let length = (0..).take_while(|&i| *text.add(i) != 0).count();
        let read = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
        LocalFree(text.cast());
        read
    }

    /// Calls `with` on the security identifier of the user the tests run as.
    fn with_user<T>(with: impl FnOnce(PSID) -> T) -> T {
        // SAFETY: each call is given places of the size it is told, and its result is
        // checked before what it filled in is read; the identifier lives in `buffer`.
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            assert_ne!(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token), 0);
            let token = OwnedHandle::from_raw_handle(token);
            let mut buffer = [0u64; 64];
            let (room, mut size) = (std::mem::size_of_val(&buffer) as u32, 0);
            let asked =
                GetTokenInformation(token.as_raw_handle(), TokenUser, buffer.as_mut_ptr().cast(), room, &mut size);
            assert_ne!(asked, 0, "{}", std::io::Error::last_os_error());
            with((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid)
        }
    }

    /// The user the tests run as: its security identifier, written out.
    pub fn user() -> String {
        with_user(|sid| {
            let mut text = std::ptr::null_mut();
            // SAFETY: `sid` is valid for the call; the text it allocates is read and freed by `take`.
            unsafe {
                assert_ne!(ConvertSidToStringSidW(sid, &mut text), 0);
                take(text)
            }
        })
    }

    /// Whether `written`, an account as SDDL writes it (`S-1-…` or an alias such as `LA`), is the
    /// user the tests run as.
    pub fn is_user(written: &str) -> bool {
        let wide: Vec<u16> = written.encode_utf16().chain([0]).collect();
        let mut sid: PSID = std::ptr::null_mut();
        // SAFETY: `wide` is 0-terminated; the identifier it allocates is compared, then freed.
        unsafe {
            if ConvertStringSidToSidW(wide.as_ptr(), &mut sid) == 0 {
                return false;
            }
            let same = with_user(|user| EqualSid(sid, user) != 0);
            LocalFree(sid);
            same
        }
    }

    /// The owner and access list of the pipe `connection` is to, as Windows writes them out (SDDL).
    pub fn security_of(connection: &std::fs::File) -> String {
        const WHAT: u32 = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
        // SAFETY: as above; the descriptor GetSecurityInfo allocates is freed once it is written out.
        unsafe {
            let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            let got = GetSecurityInfo(
                connection.as_raw_handle(),
                SE_KERNEL_OBJECT,
                WHAT,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut descriptor,
            );
            assert_eq!(got, ERROR_SUCCESS, "the pipe's security can be read");
            let mut text = std::ptr::null_mut();
            let written = ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor,
                SDDL_REVISION_1,
                WHAT,
                &mut text,
                std::ptr::null_mut(),
            );
            assert_ne!(written, 0, "{}", std::io::Error::last_os_error());
            LocalFree(descriptor);
            take(text)
        }
    }
}

#[test]
fn quitting_the_app_removes_the_socket() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    assert!(listening(&vars));

    crate::on_run_event(h.app.handle(), &tauri::RunEvent::Exit);

    #[cfg(unix)]
    assert!(!Path::new(&vars.socket).exists(), "the socket's file outlived the app");
    assert!(!listening(&vars), "the socket outlived the app");
    let run = finish(a.httpdesk(&vars, &["status"]));
    assert_eq!(run.code, Some(3));
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{}", run.stderr);
}

#[test]
fn a_page_that_doesnt_answer_fails_the_command_as_not_ready() {
    let h = Harness::new();
    h.app.state::<crate::AppState>().live.answer_within_for_tests(Duration::from_millis(200));
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let run = finish(a.httpdesk(&vars, &["status"]));

    assert_eq!((run.stdout.as_str(), run.code), ("", Some(3)));
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't ready"), "{}", run.stderr);
    // A reply that comes too late goes nowhere, and the next command is answered as usual.
    let late = a.forwarded();
    a.reply(&late["id"], &json!({ "result": "late" }));
    let waiting = send(&vars, &request(&vars.token));
    a.reply(&a.forwarded()["id"], &json!({ "result": "in time" }));
    assert_eq!(reply_on(waiting), json!({ "result": "in time" }));
}

#[test]
fn a_page_that_took_a_command_has_as_long_as_it_needs_until_it_reloads() {
    let h = Harness::new();
    h.app.state::<crate::AppState>().live.answer_within_for_tests(Duration::from_millis(200));
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let slow = send(&vars, &request(&vars.token));
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    std::thread::sleep(Duration::from_millis(600));
    a.reply(&taken["id"], &json!({ "result": "after a while" }));
    assert_eq!(reply_on(slow), json!({ "result": "after a while" }));

    // A reload: the page that took the command will never answer it.
    let lost = send(&vars, &request(&vars.token));
    a.accept(&a.forwarded()["id"]);
    crate::page_loaded(&h.app.state::<crate::AppState>());
    assert_eq!(error_code(&reply_on(lost)), "not-ready");
}

#[test]
fn commands_reach_the_page_one_at_a_time_in_the_order_they_arrived() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    let command = |name: &str| json!({ "version": 2, "token": vars.token, "command": name, "args": {} }).to_string();

    let first = send(&vars, &command("first"));
    let taken = a.forwarded();
    assert_eq!(taken["command"], "first");
    let second = send(&vars, &command("second"));
    // The page hasn't taken the first yet: the second waits its turn.
    assert!(a.nothing_forwarded(), "the second command reached the page before the first was taken");

    // The first waits on the user; the second goes ahead and is answered before it.
    a.accept(&taken["id"]);
    let next = a.forwarded();
    assert_eq!(next["command"], "second");
    a.reply(&next["id"], &json!({ "result": 2 }));
    assert_eq!(reply_on(second), json!({ "result": 2 }));
    a.reply(&taken["id"], &json!({ "result": 1 }));
    assert_eq!(reply_on(first), json!({ "result": 1 }));
}

// ------------------------------------------------- a program that goes away while the page works (#337)

#[test]
fn a_dropped_connection_cancels_its_command_in_the_page() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    // A send waiting on the user: the page took it and hasn't replied.
    let waiting = send(&vars, &request(&vars.token));
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    assert!(a.nothing_cancelled(), "a command was cancelled while its program waited");
    drop(waiting);

    assert_eq!(a.cancelled(), json!({ "id": taken["id"] }));
    // What the page says about it afterwards goes nowhere, and the next command is answered as usual.
    a.reply(&taken["id"], &json!({ "error": { "code": "declined", "message": "late" } }));
    let next = send(&vars, &request(&vars.token));
    a.reply(&a.forwarded()["id"], &json!({ "result": "next" }));
    assert_eq!(reply_on(next), json!({ "result": "next" }));
    assert!(a.nothing_cancelled(), "an answered command was cancelled");
}

#[test]
fn the_cli_waits_as_long_as_the_page_takes_and_interrupting_it_cancels_its_command() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let mut cli = a.httpdesk(&vars, &["status"]);
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    std::thread::sleep(Duration::from_millis(1500));
    assert!(cli.try_wait().unwrap().is_none(), "the CLI gave up while the page was working");
    assert!(a.nothing_cancelled());

    // Ctrl+C in the Terminal.
    #[cfg(unix)]
    // SAFETY: signals the child this test started, which it still holds.
    unsafe {
        libc::kill(cli.id() as libc::pid_t, libc::SIGINT)
    };
    #[cfg(windows)]
    cli.kill().unwrap();

    assert_eq!(a.cancelled(), json!({ "id": taken["id"] }));
    let ended = cli.wait().unwrap();
    #[cfg(unix)]
    assert_eq!(ended.code(), None, "the CLI ended by itself, not by the interrupt");
    #[cfg(windows)]
    assert!(!ended.success());
}

#[test]
fn closing_a_terminal_cancels_the_command_its_program_waits_on() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (closed, closed_vars) = a.terminal();
    let (_, open_vars) = a.terminal();

    let waiting = send(&closed_vars, &request(&closed_vars.token));
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    let other = send(&open_vars, &request(&open_vars.token));
    let others = a.forwarded();
    a.accept(&others["id"]);

    h.ok("terminal_close", json!({ "id": closed }));

    assert_eq!(a.cancelled(), json!({ "id": taken["id"] }));
    // A program that outlived its Terminal is told, and exits as refused.
    let reply = reply_on(waiting);
    assert_eq!(error_code(&reply), "cancelled");
    assert_eq!(reply["error"]["message"], "The Terminal this was run in has closed, so it was cancelled.");
    // The other Terminal's command is still the page's to answer.
    assert!(a.nothing_cancelled(), "another Terminal's command was cancelled");
    a.reply(&others["id"], &json!({ "result": "still here" }));
    assert_eq!(reply_on(other), json!({ "result": "still here" }));
}

#[test]
fn a_command_whose_program_went_away_before_its_turn_never_reaches_the_page() {
    let h = Harness::new();
    h.app.state::<crate::AppState>().live.answer_within_for_tests(Duration::from_millis(1500));
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    let command = |name: &str| json!({ "version": 2, "token": vars.token, "command": name, "args": {} }).to_string();

    // The page is slow to take the first, so the second waits its turn; its program leaves meanwhile.
    let first = send(&vars, &command("first"));
    let taken = a.forwarded();
    drop(send(&vars, &command("second")));
    std::thread::sleep(Duration::from_millis(700));
    a.reply(&taken["id"], &json!({ "result": 1 }));
    assert_eq!(reply_on(first), json!({ "result": 1 }));

    let third = send(&vars, &command("third"));
    let next = a.forwarded();
    assert_eq!(next["command"], "third", "a command no program waits for reached the page");
    a.reply(&next["id"], &json!({ "result": 3 }));
    assert_eq!(reply_on(third), json!({ "result": 3 }));
}

// ------------------------------------------------- "Let programs in Terminals use HttpDesk" (#332)

/// Turns Settings → General's "Let programs in Terminals use HttpDesk" on or off, as the page does.
fn switch_access(h: &Harness, on: bool) {
    let mut settings = h.ok("get_settings", json!({}));
    settings["terminalAccess"] = json!(on);
    h.ok("save_settings", json!({ "settings": settings }));
}

/// No socket file, or anything else, in the folder sockets go in. (On Windows nothing ever is.)
fn no_socket_in(folder: &Path) -> bool {
    std::fs::read_dir(folder).map_or(true, |mut entries| entries.next().is_none())
}

#[test]
fn the_access_switch_is_on_unless_saved_off() {
    let read = |json: &str| {
        serde_json::to_value(serde_json::from_str::<crate::AppSettings>(json).unwrap()).unwrap()["terminalAccess"]
            .clone()
    };
    assert_eq!(serde_json::to_value(crate::AppSettings::default()).unwrap()["terminalAccess"], true);
    // Saved by a version from before the switch.
    assert_eq!(read(r#"{"theme":"light"}"#), true);
    assert_eq!(read(r#"{"terminalAccess":"no"}"#), true);
    assert_eq!(read(r#"{"terminalAccess":false}"#), false);
}

#[test]
fn an_app_started_with_access_off_has_no_socket_and_its_terminals_have_neither_variable() {
    let h = Harness::new();
    switch_access(&h, false);
    let h = h.restart();
    crate::load_settings(h.app.handle());
    assert_eq!(h.ok("get_settings", json!({}))["terminalAccess"], false, "the switch is remembered");

    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    assert_eq!(vars, Vars { socket: String::new(), token: String::new() });
    assert!(no_socket_in(&a.folder.path().join("httpdesk")), "a socket was opened while access is off");
    let run = finish(a.httpdesk(&vars, &["status"]));
    assert_eq!(run.code, Some(3));
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{}", run.stderr);
    // The file commands work as they do outside HttpDesk.
    for command in ["check", "guide"] {
        let run = finish(a.httpdesk(&vars, &[command]));
        assert_eq!(run.code, Some(0), "{command}: {}", run.stderr);
    }
}

#[test]
fn guide_and_check_only_ask_whether_the_app_answers_and_then_point_to_the_live_commands() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let guide = finish(a.httpdesk(&vars, &["guide"]));
    assert!(guide.stdout.contains("\n## Using the open app\n"), "{}", guide.stdout);
    let check = finish(a.httpdesk(&vars, &["check"]));
    assert_eq!(check.code, Some(0), "{}", check.stderr);
    assert!(check.stdout.lines().last().is_some_and(|l| l.contains("`httpdesk send")), "{}", check.stdout);
    assert!(a.nothing_forwarded(), "guide and check forwarded a command");

    // Their connections, which send nothing, leave the socket answering commands.
    let reply = json!({ "result": { "ok": true } });
    let waiting = send(&vars, &request(&vars.token));
    a.reply(&a.forwarded()["id"], &reply);
    assert_eq!(reply_on(waiting), reply);
}

#[test]
fn turning_access_off_closes_the_socket_at_once_so_open_terminals_are_not_connected() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    assert!(listening(&vars));

    switch_access(&h, false);

    assert!(no_socket_in(&a.folder.path().join("httpdesk")), "the socket's file outlived the switch");
    assert!(!listening(&vars), "the socket outlived the switch");
    let run = finish(a.httpdesk(&vars, &["status"]));
    assert_eq!((run.stdout.as_str(), run.code), ("", Some(3)));
    assert!(run.stderr.starts_with("httpdesk: HttpDesk isn't connected"), "{}", run.stderr);
    assert!(a.nothing_forwarded());
    // The file commands still work in those Terminals.
    for command in ["check", "guide"] {
        let run = finish(a.httpdesk(&vars, &[command]));
        assert_eq!(run.code, Some(0), "{command}: {}", run.stderr);
    }
    // A Terminal started now gets neither variable.
    assert_eq!(a.terminal().1, Vars { socket: String::new(), token: String::new() });
}

#[test]
fn turning_access_back_on_gives_it_to_terminals_started_afterwards() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, before) = a.terminal();
    switch_access(&h, false);
    let (_, while_off) = a.terminal();

    switch_access(&h, true);
    let (after, vars) = a.terminal();

    // (A Windows pipe has a new name each time it opens.)
    #[cfg(unix)]
    assert_eq!(vars.socket, before.socket, "the socket is back where it was");
    let running = a.httpdesk(&vars, &["status", "--json"]);
    let forwarded = a.forwarded();
    assert_eq!(forwarded["terminal"], json!({ "id": after }));
    a.reply(&forwarded["id"], &json!({ "result": { "connected": true } }));
    assert_eq!(finish(running).code, Some(0));
    // Access ended for the Terminals that were open when it was turned off, and the
    // ones started while it was off never had it: they stay without.
    assert_eq!(error_code(&ask(&vars, &request(&before.token))), "bad-token");
    assert_eq!(while_off, Vars { socket: String::new(), token: String::new() });
    assert!(a.nothing_forwarded());
}

/// Has `switches` turned access off or on, in turn, while the next Terminal starts: after
/// it has been given the socket's address and before it is in the list of Terminals.
fn switch_access_while_the_next_terminal_starts(h: &Harness, switches: &'static [bool]) {
    let webview = h.webview.clone();
    h.app.state::<crate::AppState>().terminals.while_next_starts(move || {
        for &on in switches {
            let mut settings = super::call_on(&webview, "get_settings", json!({})).unwrap();
            settings["terminalAccess"] = json!(on);
            super::call_on(&webview, "save_settings", json!({ "settings": settings })).unwrap();
        }
    });
}

#[test]
fn a_terminal_started_while_access_is_turned_off_has_no_working_token_once_it_is_back_on() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    switch_access_while_the_next_terminal_starts(&h, &[false]);
    let (_, starting) = a.terminal();
    assert!(!starting.token.is_empty(), "the Terminal wasn't given its token before the switch");

    switch_access(&h, true);
    let (after, vars) = a.terminal();

    assert_eq!(error_code(&ask(&vars, &request(&starting.token))), "bad-token");
    // Only the Terminal started afterwards has access.
    let waiting = send(&vars, &request(&vars.token));
    let forwarded = a.forwarded();
    assert_eq!(forwarded["terminal"], json!({ "id": after }));
    a.reply(&forwarded["id"], &json!({ "result": { "ok": true } }));
    assert_eq!(reply_on(waiting), json!({ "result": { "ok": true } }));
}

#[test]
fn a_terminal_started_while_access_is_turned_off_and_on_again_has_no_working_token() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    switch_access_while_the_next_terminal_starts(&h, &[false, true]);
    let (_, starting) = a.terminal();
    assert!(!starting.token.is_empty(), "the Terminal wasn't given its token before the switch");

    let (_, vars) = a.terminal();

    // (On Unix the socket is back where the starting Terminal was told it is.)
    #[cfg(unix)]
    assert_eq!(vars.socket, starting.socket);
    assert_eq!(error_code(&ask(&vars, &request(&starting.token))), "bad-token");
    assert!(a.nothing_forwarded());
}

// ------------------------------------------------- the review before release (#341)

#[test]
fn turning_access_off_cancels_the_command_the_page_is_working_on() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    // A send under way: the page took it and hasn't replied.
    let waiting = send(&vars, &request(&vars.token));
    let taken = a.forwarded();
    a.accept(&taken["id"]);

    switch_access(&h, false);

    // The page is told, so the send doesn't carry on for a program that was turned away.
    assert_eq!(a.cancelled(), json!({ "id": taken["id"] }));
    let reply = reply_on(waiting);
    assert_eq!(error_code(&reply), "cancelled", "{reply}");
    // What the page says about it afterwards goes nowhere.
    a.reply(&taken["id"], &json!({ "result": "late" }));
    assert!(a.nothing_cancelled(), "a command was cancelled twice");
}

#[test]
fn a_client_that_doesnt_finish_its_request_is_refused_after_five_seconds_and_others_are_served_meanwhile() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    let started = std::time::Instant::now();
    // One says nothing at all; the other starts a request and never ends its line.
    let silent = connect(&vars.socket).expect("the socket takes connections");
    let mut unfinished = connect(&vars.socket).expect("the socket takes connections");
    write!(unfinished, r#"{{"version":2,"token":"{}""#, vars.token).unwrap();

    // Neither holds up a program that does ask.
    let asking = send(&vars, &request(&vars.token));
    a.reply(&a.forwarded()["id"], &json!({ "result": "served" }));
    assert_eq!(reply_on(asking), json!({ "result": "served" }));
    assert!(started.elapsed() < Duration::from_secs(4), "the quiet clients held up the one that asked");

    for quiet in [silent, unfinished] {
        assert_eq!(error_code(&reply_on(quiet)), "bad-request");
    }
    let waited = started.elapsed();
    assert!(waited >= Duration::from_millis(4500), "refused after only {waited:?}");
    assert!(waited < Duration::from_secs(10), "refused only after {waited:?}");
    assert!(a.nothing_forwarded(), "half a request reached the page");
}

#[test]
fn every_token_is_refused_once_the_page_reloads() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    // A reload ends the Terminals the last page started, and their tokens with them.
    crate::page_loaded(&h.app.state::<crate::AppState>());

    assert_eq!(error_code(&ask(&vars, &request(&vars.token))), "bad-token");
    assert!(a.nothing_forwarded());
}

#[test]
fn a_token_never_reaches_the_page_and_no_two_terminals_share_one() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, first) = a.terminal();
    let (_, second) = a.terminal();
    assert_ne!(first.token, second.token);
    // 256 random bits, as hex.
    assert!(first.token.len() == 64 && first.token.chars().all(|c| c.is_ascii_hexdigit()), "{}", first.token);

    let waiting = send(&first, &request(&first.token));
    let forwarded = a.forwarded();
    a.reply(&forwarded["id"], &json!({ "result": {} }));
    reply_on(waiting);

    // The page is told which Terminal asked, never what proves it.
    assert!(!forwarded.to_string().contains(&first.token), "the token was forwarded: {forwarded}");
}

#[test]
fn a_request_line_over_the_limit_is_refused_and_never_reaches_the_page() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    let long = "x".repeat(httpdesk_core::live::MAX_REQUEST_BYTES);
    let line = json!({ "version": 2, "token": vars.token, "command": "status", "args": { "file": long } }).to_string();

    assert_eq!(error_code(&ask(&vars, &line)), "bad-request");
    assert!(a.nothing_forwarded());
}

// ------------------------------------------------- when the socket can't be opened (#350)

/// What Terminal `id`'s shell has in `HTTPDESK_SOCKET`, `HTTPDESK_TOKEN` and
/// `HTTPDESK_UNAVAILABLE` (empty: unset), written to a file: a reason with a long path
/// in it would wrap on the Terminal's screen.
#[cfg(unix)]
fn shell_vars(a: &mut Access, id: u32) -> [String; 3] {
    let file = a.folder.path().join(format!("vars-{id}"));
    let line = format!(
        r#"printf '%s\n%s\n%s' "$HTTPDESK_SOCKET" "$HTTPDESK_TOKEN" "$HTTPDESK_UNAVAILABLE" > "{0}.tmp" && mv "{0}.tmp" "{0}""#,
        file.display()
    );
    a.t.enter(id, &line);
    a.t.until(id, "the shell writing its variables", |_| file.exists());
    let text = std::fs::read_to_string(&file).unwrap();
    let mut lines = text.split('\n').map(str::to_string);
    [(); 3].map(|_| lines.next().unwrap_or_default())
}

/// What Settings → General asks the shell: why Terminal access isn't available, if it isn't.
#[cfg(unix)]
fn access_problem(h: &Harness) -> Value {
    h.ok("terminal_access_problem", json!({}))
}

/// Runs `httpdesk status` as a program in a Terminal whose shell has `vars`
/// (`HTTPDESK_SOCKET`, `HTTPDESK_TOKEN`, `HTTPDESK_UNAVAILABLE`).
#[cfg(unix)]
fn status_with(a: &Access, vars: &[String; 3]) -> Run {
    let child = Command::new(cli())
        .arg("status")
        .current_dir(&a.root)
        .env("HTTPDESK_SOCKET", &vars[0])
        .env("HTTPDESK_TOKEN", &vars[1])
        .env("HTTPDESK_UNAVAILABLE", &vars[2])
        .env("HTTPDESK_CONFIG_DIR", a.h.config_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the httpdesk CLI runs");
    finish(child)
}

#[cfg(unix)]
#[test]
fn a_socket_path_too_long_is_said_in_settings_and_by_httpdesk_status() {
    let h = Harness::new();
    let base = tempfile::tempdir().unwrap();
    // Over every system's limit for a socket's path (104 bytes on macOS, 108 on Linux).
    let long = base.path().join("x".repeat(120));
    let live = &h.app.state::<crate::AppState>().live;
    live.use_folder(&long);
    crate::live::start(h.app.handle());
    let (_ws, root) = workspace();
    h.ok("open_workspace", json!({ "path": root }));
    let mut a = Access {
        h: &h,
        t: Tapped::new(&h),
        forwarded: mpsc::channel().1,
        cancelled: mpsc::channel().1,
        let_go: mpsc::channel().1,
        folder: base,
        root,
        _ws,
    };

    let problem = access_problem(&h);
    let why = problem.as_str().unwrap_or_else(|| panic!("no reason given: {problem}"));
    assert!(why.contains("too long") && why.contains(&*long.to_string_lossy()), "{why}");

    let id = a.t.start(&a.root.clone());
    let vars = shell_vars(&mut a, id);
    assert_eq!([vars[0].as_str(), vars[1].as_str()], ["", ""]);
    assert_eq!(vars[2], why, "the Terminal's shell is told why");

    let run = status_with(&a, &vars);
    assert_eq!((run.stdout.as_str(), run.code), ("", Some(3)));
    assert!(run.stderr.starts_with("httpdesk: Terminal access isn't available in this HttpDesk: "), "{}", run.stderr);
    assert!(run.stderr.contains(why), "{}", run.stderr);
    assert!(!run.stderr.contains("isn't a Terminal in HttpDesk"), "{}", run.stderr);

    // Turned off, there is nothing to explain: the switch says why.
    switch_access(&h, false);
    assert_eq!(access_problem(&h), Value::Null);
    let id = a.t.start(&a.root.clone());
    assert_eq!(shell_vars(&mut a, id), [String::new(), String::new(), String::new()]);
}

/// Puts at `path` what another local user who got there first would: their own folder.
/// Only root can make a folder someone else's; anyone else makes a link to a folder of
/// their own there, which the app refuses for the same reason (it isn't this user's folder).
#[cfg(unix)]
fn someone_elses_folder(path: &Path) {
    // SAFETY: geteuid takes nothing and can't fail.
    if unsafe { libc::geteuid() } == 0 {
        std::fs::create_dir(path).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::chown(path, Some(65534), Some(65534)).unwrap();
    } else {
        let theirs = tempfile::tempdir().unwrap().keep();
        std::os::unix::fs::symlink(theirs, path).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn a_folder_another_user_made_first_doesnt_stop_access_the_socket_goes_in_a_new_folder_of_its_own() {
    let h = Harness::new();
    let base = tempfile::tempdir().unwrap();
    let squatted = base.path().join("httpdesk");
    someone_elses_folder(&squatted);

    let mut a = Access::in_folder(&h, base);
    let (_, vars) = a.terminal();

    let folder = Path::new(&vars.socket).parent().unwrap().to_path_buf();
    assert_eq!(folder.parent(), Some(a.folder.path()), "{}", vars.socket);
    assert_ne!(folder, squatted);
    let name = folder.file_name().unwrap().to_string_lossy().into_owned();
    assert!(name.starts_with("httpdesk-") && name.len() > "httpdesk-".len() + 8, "{name}");
    let meta = std::fs::symlink_metadata(&folder).unwrap();
    assert!(meta.is_dir());
    assert_eq!(meta.permissions().mode() & 0o777, 0o700);
    assert_eq!(error_code(&ask(&vars, &request("not a token"))), "bad-token");
    assert_eq!(access_problem(&h), Value::Null);
    assert!(no_socket_in(&squatted), "the socket went in the other user's folder");

    // Closed, the new folder goes with the socket: nothing else would ever use it.
    switch_access(&h, false);
    assert!(!folder.exists(), "the new folder outlived the socket");
}

// ------------------------------------------------- a send that outlives the wait for it (#360)

/// What the page answers when asked what a send waits on: the user, in its Prompt form.
fn pending() -> Value {
    json!({ "pending": {
        "reason": "waiting-for-user",
        "dialog": "prompt-form",
        "message": "HttpDesk is waiting for the user to answer the Prompt form for x.",
    } })
}

/// `command` with `args`, as a program in the Terminal with `vars` asks for it.
fn command_line(vars: &Vars, command: &str, args: Value) -> String {
    json!({ "version": 2, "token": vars.token, "command": command, "args": args }).to_string()
}

#[test]
fn when_the_wait_runs_out_the_cli_exits_5_saying_why_and_the_command_isnt_cancelled() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let cli = a.httpdesk(&vars, &["send", "--wait", "1", "a.http#x"]);
    let taken = a.forwarded();
    assert_eq!(taken["args"]["wait"], 1);
    a.accept(&taken["id"]);
    // The page is asked what the send waits on, and says: that is the CLI's answer.
    assert_eq!(a.let_go(), json!({ "id": taken["id"] }));
    a.reply(&taken["id"], &pending());
    let run = finish(cli);

    assert_eq!(
        (run.stdout.as_str(), run.stderr.as_str(), run.code),
        ("", "httpdesk: pending: HttpDesk is waiting for the user to answer the Prompt form for x.\n", Some(5))
    );
    // The send is the page's to carry on with: nothing tells it to stop, though its program has gone.
    assert!(a.nothing_cancelled(), "a command that was let go of was cancelled");
    // What it replies when the send does finish goes nowhere, and the next command is answered as usual.
    a.reply(&taken["id"], &json!({ "result": "sent after all" }));
    let next = send(&vars, &request(&vars.token));
    a.reply(&a.forwarded()["id"], &json!({ "result": "next" }));
    assert_eq!(reply_on(next), json!({ "result": "next" }));
}

#[test]
fn with_json_the_cli_prints_the_pages_pending_reply() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let cli = a.httpdesk(&vars, &["send", "--wait", "1", "--json", "a.http#x"]);
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    a.reply(&a.let_go()["id"], &pending());
    let run = finish(cli);

    assert_eq!((serde_json::from_str::<Value>(&run.stdout).unwrap(), run.code), (pending(), Some(5)));
}

#[test]
fn a_program_that_goes_away_before_its_wait_runs_out_cancels_its_command() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let mut cli = a.httpdesk(&vars, &["send", "--wait", "60", "a.http#x"]);
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    assert!(a.nothing_cancelled(), "a command was cancelled while its program waited");
    // Ctrl+C, or an agent's harness stopping it.
    cli.kill().unwrap();
    cli.wait().unwrap();

    assert_eq!(a.cancelled(), json!({ "id": taken["id"] }));
    assert!(a.nothing_let_go_for(Duration::from_millis(300)), "a cancelled command was let go of");
}

#[test]
fn a_command_without_a_wait_is_never_let_go_of() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let mut cli = a.httpdesk(&vars, &["send", "a.http#x"]);
    let taken = a.forwarded();
    assert_eq!(taken["args"].get("wait"), None);
    a.accept(&taken["id"]);

    assert!(a.nothing_let_go_for(Duration::from_millis(1500)), "a send without --wait was let go of");
    assert!(cli.try_wait().unwrap().is_none(), "the CLI gave up while the page was working");
    a.reply(&taken["id"], &json!({ "error": { "code": "declined", "message": "No." } }));
    assert_eq!(finish(cli).code, Some(4));
}

#[test]
fn a_command_that_was_let_go_of_isnt_cancelled_when_its_terminal_closes() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (closed, vars) = a.terminal();

    let waiting = send(&vars, &command_line(&vars, "send", json!({ "wait": 1 })));
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    a.reply(&a.let_go()["id"], &pending());
    assert_eq!(reply_on(waiting), pending());

    h.ok("terminal_close", json!({ "id": closed }));

    assert!(a.nothing_cancelled(), "closing its Terminal cancelled a command that was let go of");
}

#[test]
fn a_reply_that_comes_before_the_wait_runs_out_goes_back_as_usual_whatever_the_command() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    // `response --wait` waits on the page the same way: the page's answer ends the wait.
    let waiting = send(&vars, &command_line(&vars, "response", json!({ "wait": 60 })));
    let taken = a.forwarded();
    assert_eq!((&taken["command"], &taken["args"]["wait"]), (&json!("response"), &json!(60)));
    a.accept(&taken["id"]);
    a.reply(&taken["id"], &json!({ "result": "the response" }));

    assert_eq!(reply_on(waiting), json!({ "result": "the response" }));
    assert!(a.nothing_let_go_for(Duration::from_millis(300)), "an answered command was let go of");
}

#[test]
fn a_page_that_doesnt_say_what_a_command_waits_on_holds_up_no_other_command_and_its_reply_still_goes_back() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();
    let (_, other_vars) = a.terminal();

    let waiting = send(&vars, &command_line(&vars, "send", json!({ "wait": 1 })));
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    // The page has nothing to say yet: the command is about to reply.
    assert_eq!(a.let_go(), json!({ "id": taken["id"] }));

    // Another Terminal's command reaches the page meanwhile, without waiting on the first.
    let started = std::time::Instant::now();
    let other = send(&other_vars, &request(&other_vars.token));
    let others = a.forwarded();
    assert!(started.elapsed() < Duration::from_secs(1), "another Terminal's command waited {:?}", started.elapsed());
    a.reply(&others["id"], &json!({ "result": "other" }));
    assert_eq!(reply_on(other), json!({ "result": "other" }));

    // The first's own reply is its program's answer: no pending reason is made up for it.
    a.reply(&taken["id"], &json!({ "result": "sent" }));
    assert_eq!(reply_on(waiting), json!({ "result": "sent" }));
    assert!(a.nothing_cancelled(), "a command that was let go of was cancelled");
}

#[test]
fn a_wait_too_long_to_keep_is_kept_as_no_wait() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let waiting = send(&vars, &command_line(&vars, "send", json!({ "wait": u64::MAX })));
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    a.reply(&taken["id"], &json!({ "result": "sent" }));

    assert_eq!(reply_on(waiting), json!({ "result": "sent" }));
}

// ------------------------------------------- `response --wait` collects a Pending send (#363)

#[test]
fn response_with_wait_prints_the_latest_send_once_the_page_answers() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let cli = a.httpdesk(&vars, &["response", "--wait", "60", "a.http#x"]);
    let taken = a.forwarded();
    assert_eq!((&taken["command"], &taken["args"]["wait"]), (&json!("response"), &json!(60)));
    a.accept(&taken["id"]);
    // The user is still answering the send's dialog: the CLI waits, and nothing is let go of.
    assert!(a.nothing_let_go_for(Duration::from_millis(1200)), "a response whose wait hadn't run out was let go of");
    let response = json!({ "result": {
        "request": null,
        "response": { "status": 201, "statusText": "Created", "headers": [], "body": { "text": "", "size": 0, "more": 0 } },
        "tests": [], "logs": [], "warnings": [], "failed": null,
    } });
    a.reply(&taken["id"], &response);
    let run = finish(cli);

    assert_eq!((run.stdout.as_str(), run.stderr.as_str(), run.code), ("< 201 Created\n", "", Some(0)));
}

#[test]
fn response_whose_wait_runs_out_exits_5_saying_why_and_cancels_nothing() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let cli = a.httpdesk(&vars, &["response", "--wait", "1", "--json", "a.http#x"]);
    let taken = a.forwarded();
    a.accept(&taken["id"]);
    assert_eq!(a.let_go(), json!({ "id": taken["id"] }));
    a.reply(&taken["id"], &pending());
    let run = finish(cli);

    assert_eq!((serde_json::from_str::<Value>(&run.stdout).unwrap(), run.code), (pending(), Some(5)));
    assert!(a.nothing_cancelled(), "a response that stopped waiting cancelled its command");
}

#[test]
fn response_without_wait_is_never_let_go_of() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let cli = a.httpdesk(&vars, &["response", "a.http#x"]);
    let taken = a.forwarded();
    assert_eq!(taken["args"].get("wait"), None);
    a.accept(&taken["id"]);
    // The page answers a response at once, a send still going included.
    a.reply(&taken["id"], &pending());

    assert_eq!(finish(cli).code, Some(5));
    assert!(a.nothing_let_go_for(Duration::from_millis(300)), "a response without --wait was let go of");
}

// ------------------------------------------- `httpdesk run`: Ctrl+C and `--wait` (#388)

#[test]
fn interrupting_run_without_wait_cancels_the_run_in_the_page() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let mut cli = a.httpdesk(&vars, &["run", "api"]);
    let taken = a.forwarded();
    assert_eq!((&taken["command"], taken["args"].get("wait")), (&json!("run"), None));
    a.accept(&taken["id"]);
    assert!(a.nothing_let_go_for(Duration::from_millis(1200)), "a run without --wait was let go of");

    // Ctrl+C in the Terminal: the page stops the Run, as the Runner panel's Stop does.
    #[cfg(unix)]
    // SAFETY: signals the child this test started, which it still holds.
    unsafe {
        libc::kill(cli.id() as libc::pid_t, libc::SIGINT)
    };
    #[cfg(windows)]
    cli.kill().unwrap();

    assert_eq!(a.cancelled(), json!({ "id": taken["id"] }));
    cli.wait().unwrap();
}

#[test]
fn run_whose_wait_runs_out_prints_the_rows_so_far_exits_5_and_cancels_nothing() {
    let h = Harness::new();
    let mut a = Access::new(&h);
    let (_, vars) = a.terminal();

    let cli = a.httpdesk(&vars, &["run", "--wait", "1", "api"]);
    let taken = a.forwarded();
    assert_eq!((&taken["command"], &taken["args"]["wait"]), (&json!("run"), &json!(1)));
    a.accept(&taken["id"]);
    assert_eq!(a.let_go(), json!({ "id": taken["id"] }));
    let row = json!({
        "file": a.root.join("api").join("pets.http"), "name": "List pets", "state": "passed", "status": 200,
        "timeMs": 34, "tests": { "passed": 0, "failed": 0 }, "error": null,
    });
    let message = "The Run has 1 of its 2 requests still to send. It carries on in the window's Runner panel, where the user can let it finish or stop it.";
    a.reply(
        &taken["id"],
        &json!({ "pending": { "reason": "requests-to-send", "message": message, "result": { "rows": [row], "stopped": false } } }),
    );
    let run = finish(cli);

    // The file as `send` shows one too: from the working directory, with the OS's separator.
    let file = std::path::Path::new("api").join("pets.http");
    assert_eq!(
        (run.stdout, run.stderr, run.code),
        (
            format!("passed     200    34 ms  {}#List pets\n", file.display()),
            format!("httpdesk: pending: {message}\n"),
            Some(5)
        )
    );
    assert!(a.nothing_cancelled(), "a run that stopped waiting cancelled its command");
}
