//! Lets programs in Terminals use the app (ADR-0016): a local socket the `httpdesk`
//! CLI connects to, with a Terminal's token, to run a command in the window.
//!
//! One request line and one reply line per connection (`httpdesk_core::live`). A
//! request is checked here (its version, then its token, which names its Terminal)
//! and then forwarded to the page as a `terminal-command` event:
//!
//! ```json
//! { "id": 7, "terminal": { "id": 2 }, "command": "status", "args": {} }
//! ```
//!
//! The page handles it like a menu command and answers by invoking
//! `terminal_command_reply` with the same `id` and a reply, which goes back to the
//! CLI as it is. Nothing here does what a command asks: the page's rules apply
//! because the page does it.
//!
//! Commands reach the page one at a time, in the order they arrived. Each is the
//! page's once it says so (`terminal_command_accepted`, or its reply): from then the
//! next is forwarded, and this one waits for its reply however long that takes (a
//! send can wait on the user). A page that says nothing within [`ANSWER_WITHIN`]
//! isn't there or isn't listening, and the command fails as not ready. So does every
//! command still waiting when the page reloads.
//!
//! A command is cancelled when the program that waits for it goes away (it was
//! interrupted: its end of the connection closes) or its Terminal closes (its token
//! stops naming one). The page is told with a `terminal-command-cancelled` event
//! carrying the command's `id`, after the command itself, so that it closes the dialog
//! the command waits on and cancels its send; what it replies afterwards goes nowhere.
//! A command cancelled before its turn never reaches the page. Closing the socket (access
//! is turned off, or the app quits) cancels every command still waiting, the same way.
//!
//! A command can say how long its program will wait (`args.wait`, in seconds:
//! `httpdesk send --wait`). The time is kept here. When it runs out before the page's
//! reply, the page is asked what the command still waits on with a
//! `terminal-command-let-go` event carrying its `id`, and answers with a pending reply
//! (`{"pending":{"reason":…}}`), which goes to the program like any reply. The command
//! is then let go of, not cancelled: it carries on in the page (a Pending send), no one
//! here waits for it, and so neither its program going away nor its Terminal closing
//! cancels it. What the page replies when it does finish goes nowhere. Any command can
//! carry a wait; the page decides what its pending reply says.
//!
//! The socket itself is the OS's part: a Unix domain socket (`unix`), and on Windows a
//! named pipe (`windows`).

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use httpdesk_core::live::{ErrorCode, Reply, Request, MAX_REQUEST_BYTES, WAIT_ARGUMENT};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as os;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as os;

/// The event a forwarded command reaches the page as.
pub const COMMAND_EVENT: &str = "terminal-command";

/// The event that tells the page a forwarded command is cancelled: `{ "id": 7 }`.
pub const CANCELLED_EVENT: &str = "terminal-command-cancelled";

/// The event that asks the page what a forwarded command still waits on, its wait
/// having run out: `{ "id": 7 }`. The page answers with a pending reply.
pub const LET_GO_EVENT: &str = "terminal-command-let-go";

/// How long the page has to say a forwarded command is its own, and to say what one
/// that is being let go of waits on.
const ANSWER_WITHIN: Duration = Duration::from_secs(3);

/// How often a command waiting for the page's reply looks whether its program and
/// its Terminal are still there.
const LOOK_EVERY: Duration = Duration::from_millis(200);

/// One end of a connection from the CLI.
pub trait Connection: Read + Write + Send {
    /// Whether the other end has closed the connection: asked while a command waits for
    /// the page, without waiting itself. A connection that can't tell says it hasn't.
    fn hung_up(&mut self) -> bool {
        false
    }
}

/// What goes to the page, in the order it was asked for.
enum ToPage {
    /// Forwarded command `id`, as the message the page gets.
    Command(u64, Value),
    /// Command `id` is cancelled.
    Cancelled(u64),
    /// Command `id`'s wait ran out: the page is to say what it still waits on.
    LetGo(u64),
}

/// What takes each connection the socket accepts, on a thread of its own.
type Serve = Arc<dyn Fn(Box<dyn Connection>) + Send + Sync>;

/// What a Terminal's shell is given to reach the app ([`Server::access`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Access {
    /// The socket's address, `HTTPDESK_SOCKET`: the shell gets it with a token of its own.
    Socket(OsString),
    /// Access is on, but the socket couldn't be opened: why, `HTTPDESK_UNAVAILABLE`.
    Unavailable(String),
    /// Access is off: nothing.
    Off,
}

/// The app's socket for its Terminals, and the commands waiting on the page.
#[derive(Default)]
pub struct Server {
    waiting: Arc<Waiting>,
    listening: Mutex<Option<Listening>>,
    /// Why the socket couldn't be opened, while access is on and it isn't open.
    problem: Mutex<Option<String>>,
    /// How long tests give the page instead of [`ANSWER_WITHIN`].
    #[cfg(test)]
    answer_within: Mutex<Option<Duration>>,
    /// The folder tests keep the socket in: every app in the test process has the same
    /// process id. (A Windows pipe is in no folder, and each app's has a name of its own.)
    #[cfg(test)]
    folder: Mutex<Option<std::path::PathBuf>>,
}

/// The open socket. Dropping it closes the socket and ends the forwarding thread.
struct Listening {
    socket: os::Socket,
    /// To the forwarding thread: what tells the page a command is cancelled.
    to_page: mpsc::Sender<ToPage>,
}

impl Server {
    /// Opens the socket and starts forwarding its commands to `app`'s page. Without
    /// a socket (it couldn't be made) Terminals start as before, with no way to the app.
    pub fn start<R: tauri::Runtime>(&self, app: &AppHandle<R>) {
        let mut listening = self.listening.lock().unwrap();
        if listening.is_some() {
            return;
        }
        let (forward, forwarded) = mpsc::channel::<ToPage>();
        let waiting = self.waiting.clone();
        let page = app.clone();
        let answer_within = self.answer_within();
        std::thread::spawn(move || {
            // Ends when the socket closes: every sender goes with it and its connections.
            for message in forwarded {
                match message {
                    // Cancelled before its turn: no one waits for it.
                    ToPage::Command(id, _) if !waiting.has(id) => {}
                    ToPage::Command(id, message) => {
                        let delivered = page.emit(COMMAND_EVENT, message).is_ok();
                        if !(delivered && waiting.taken(id, answer_within)) {
                            waiting.answer(id, Reply::not_ready().to_value());
                        }
                    }
                    ToPage::Cancelled(id) => {
                        let _ = page.emit(CANCELLED_EVENT, json!({ "id": id }));
                    }
                    // Answered meanwhile: there is nothing to let go of.
                    ToPage::LetGo(id) if !waiting.has(id) => {}
                    // After the command itself, so the page has it. The page's pending
                    // reply answers the command like any other; a page that doesn't say
                    // leaves the program told that much.
                    ToPage::LetGo(id) => {
                        let asked = page.emit(LET_GO_EVENT, json!({ "id": id })).is_ok();
                        if !(asked && waiting.answered(id, answer_within)) {
                            waiting.answer(id, Reply::pending_unsaid().to_value());
                        }
                    }
                }
            }
        });
        let waiting = self.waiting.clone();
        let app = app.clone();
        let to_page = forward.clone();
        let serve: Serve = Arc::new(move |mut connection| {
            let terminal_of = |token: &str| app.state::<AppState>().terminals.holding(token);
            let (terminal, request) = match read(&mut *connection, terminal_of) {
                Ok(asked) => asked,
                Err(refusal) => {
                    let _ = writeln!(connection, "{refusal}");
                    return;
                }
            };
            let (id, answered) = waiting.add();
            let message = json!({
                "id": id,
                "terminal": { "id": terminal },
                "command": request.command,
                "args": request.args,
            });
            if forward.send(ToPage::Command(id, message)).is_err() {
                waiting.answer(id, Reply::not_ready().to_value());
            }
            // When the program stops waiting (`--wait`), if it said: kept from now, as its own clock runs.
            let mut let_go_at = wait_of(&request.args).map(|wait| Instant::now() + wait);
            let reply = loop {
                let look_in =
                    let_go_at.map_or(LOOK_EVERY, |at| at.saturating_duration_since(Instant::now()).min(LOOK_EVERY));
                if let Some(reply) = answered.wait_for(look_in) {
                    break reply;
                }
                let closed = terminal_of(&request.token) != Some(terminal);
                if !(closed || connection.hung_up()) {
                    // The wait ran out: the page says what the command waits on, and that
                    // reply ends the waiting here without cancelling anything.
                    if let_go_at.is_some_and(|at| Instant::now() >= at) {
                        let_go_at = None;
                        let _ = forward.send(ToPage::LetGo(id));
                    }
                    continue;
                }
                // Forgotten first: the page's reply, if it still comes, goes nowhere.
                if waiting.forget(id) {
                    let _ = forward.send(ToPage::Cancelled(id));
                }
                // For a program that outlived its Terminal; one that went away reads nothing.
                let why = "The Terminal this was run in has closed, so it was cancelled.";
                break Reply::error(ErrorCode::Cancelled, why).to_value();
            };
            let _ = writeln!(connection, "{reply}");
        });
        let opened = os::Socket::open(self.folder(), serve);
        *self.problem.lock().unwrap() = match opened {
            Ok(socket) => {
                *listening = Some(Listening { socket, to_page });
                None
            }
            Err(e) => {
                eprintln!("Terminals can't reach HttpDesk: its socket couldn't be opened: {e}");
                Some(e.to_string())
            }
        };
    }

    /// Closes the socket and removes it. Every command still waiting on the page is
    /// cancelled, and the page told so: the send a program was turned away from doesn't
    /// carry on in the window with no one to answer.
    pub fn stop(&self) {
        let listening = self.listening.lock().unwrap().take();
        // Off, nothing is wrong: the switch says why there's no access.
        *self.problem.lock().unwrap() = None;
        let why = "HttpDesk stopped taking commands from Terminals, so this was cancelled.";
        for id in self.waiting.all() {
            let cancelled = self.waiting.answer(id, Reply::error(ErrorCode::Cancelled, why).to_value());
            if let Some(listening) = listening.as_ref().filter(|_| cancelled) {
                let _ = listening.to_page.send(ToPage::Cancelled(id));
            }
        }
    }

    /// What a Terminal starting now is given to reach the app.
    pub fn access(&self) -> Access {
        if let Some(listening) = self.listening.lock().unwrap().as_ref() {
            return Access::Socket(listening.socket.address());
        }
        match self.problem() {
            Some(why) => Access::Unavailable(why),
            None => Access::Off,
        }
    }

    /// Why Terminals can't use the app though access is on: the socket couldn't be opened.
    /// None while it is open, and while access is off.
    pub fn problem(&self) -> Option<String> {
        self.problem.lock().unwrap().clone()
    }

    /// The page that was to answer has gone (a reload): what it hadn't answered fails as not ready.
    pub fn page_gone(&self) {
        self.waiting.fail_all();
    }

    /// The page says command `id` is its own: it will reply, in its own time.
    pub fn accepted(&self, id: u64) {
        self.waiting.accepted(id);
    }

    /// The page's reply to command `id`.
    pub fn reply(&self, id: u64, reply: Value) {
        self.waiting.answer(id, reply);
    }

    fn answer_within(&self) -> Duration {
        #[cfg(test)]
        if let Some(limit) = *self.answer_within.lock().unwrap() {
            return limit;
        }
        ANSWER_WITHIN
    }

    fn folder(&self) -> std::path::PathBuf {
        #[cfg(test)]
        if let Some(folder) = self.folder.lock().unwrap().clone() {
            return folder;
        }
        os::folder()
    }

    /// Keeps the socket in `folder` (before `start`).
    #[cfg(test)]
    pub fn use_folder(&self, folder: &std::path::Path) {
        *self.folder.lock().unwrap() = Some(folder.to_path_buf());
    }

    /// Gives the page `limit` to say a command is its own (before `start`).
    #[cfg(test)]
    pub fn answer_within_for_tests(&self, limit: Duration) {
        *self.answer_within.lock().unwrap() = Some(limit);
    }
}

/// Reads the request on `connection`: the request and the Terminal `terminal_of` finds
/// for its token when its version and token are good, else the refusal to reply with.
fn read(connection: &mut dyn Connection, terminal_of: impl Fn(&str) -> Option<u32>) -> Result<(u32, Request), Value> {
    let mut line = String::new();
    // One byte over the limit shows a line that is too long.
    let read = BufReader::new(connection.take(MAX_REQUEST_BYTES as u64 + 1)).read_line(&mut line);
    if read.is_err() || line.len() > MAX_REQUEST_BYTES {
        return Err(Reply::bad_request().to_value());
    }
    let request = Request::parse(&line).map_err(|refusal| refusal.to_value())?;
    match terminal_of(&request.token) {
        Some(terminal) => Ok((terminal, request)),
        None => Err(Reply::bad_token().to_value()),
    }
}

/// How long the program that sent a command with `args` waits for it, if it said
/// (`args.wait`, whole seconds from 1).
fn wait_of(args: &Value) -> Option<Duration> {
    args.get(WAIT_ARGUMENT).and_then(Value::as_u64).filter(|seconds| *seconds > 0).map(Duration::from_secs)
}

/// The commands forwarded to the page and not yet answered, by id.
#[derive(Default)]
struct Waiting {
    last_id: AtomicU64,
    commands: Mutex<HashMap<u64, Arc<Answered>>>,
}

/// One forwarded command's progress, and the condition its waiters are woken by
/// when it changes.
#[derive(Default)]
struct Answered {
    progress: Mutex<Progress>,
    changed: Condvar,
}

/// How far the page has got with a forwarded command.
#[derive(Default)]
struct Progress {
    /// The page has said it has the command.
    taken: bool,
    /// The page's reply, once it comes, until the connection that waits for it takes it.
    reply: Option<Value>,
    /// The command has its reply.
    answered: bool,
}

impl Answered {
    /// The reply, if it comes within `limit`.
    fn wait_for(&self, limit: Duration) -> Option<Value> {
        let unanswered = |progress: &mut Progress| progress.reply.is_none();
        let (mut progress, _) =
            self.changed.wait_timeout_while(self.progress.lock().unwrap(), limit, unanswered).unwrap();
        progress.reply.take()
    }

    /// Changes the progress with `change`, and wakes whoever waits on it.
    fn update(&self, change: impl FnOnce(&mut Progress)) {
        change(&mut self.progress.lock().unwrap());
        self.changed.notify_all();
    }
}

impl Waiting {
    /// A new command, with the id the page will answer it by.
    fn add(&self) -> (u64, Arc<Answered>) {
        let id = self.last_id.fetch_add(1, Ordering::Relaxed) + 1;
        let answered = Arc::new(Answered::default());
        self.commands.lock().unwrap().insert(id, answered.clone());
        (id, answered)
    }

    /// Whether command `id` still waits for its reply.
    fn has(&self, id: u64) -> bool {
        self.commands.lock().unwrap().contains_key(&id)
    }

    /// Stops waiting for command `id`'s reply. False if it has been answered meanwhile.
    fn forget(&self, id: u64) -> bool {
        self.commands.lock().unwrap().remove(&id).is_some()
    }

    fn accepted(&self, id: u64) {
        if let Some(command) = self.commands.lock().unwrap().get(&id) {
            command.update(|progress| progress.taken = true);
        }
    }

    /// Gives command `id` its reply. Nothing to do, and false, for a command already
    /// answered (a page that replies after it was given up on).
    fn answer(&self, id: u64, reply: Value) -> bool {
        let Some(command) = self.commands.lock().unwrap().remove(&id) else { return false };
        command.update(|progress| {
            progress.reply = Some(reply);
            progress.answered = true;
        });
        true
    }

    /// Whether command `id` has its reply within `limit`.
    fn answered(&self, id: u64, limit: Duration) -> bool {
        let Some(command) = self.commands.lock().unwrap().get(&id).cloned() else {
            return true;
        };
        let unanswered = |progress: &mut Progress| !progress.answered;
        let (progress, _) =
            command.changed.wait_timeout_while(command.progress.lock().unwrap(), limit, unanswered).unwrap();
        progress.answered
    }

    /// Whether the page takes command `id` (says it has, or replies) within `limit`.
    fn taken(&self, id: u64, limit: Duration) -> bool {
        let Some(command) = self.commands.lock().unwrap().get(&id).cloned() else {
            // Answered already.
            return true;
        };
        let untaken = |progress: &mut Progress| !progress.taken && progress.reply.is_none();
        let (progress, _) =
            command.changed.wait_timeout_while(command.progress.lock().unwrap(), limit, untaken).unwrap();
        progress.taken || progress.reply.is_some()
    }

    /// The commands still waiting for their reply.
    fn all(&self) -> Vec<u64> {
        self.commands.lock().unwrap().keys().copied().collect()
    }

    fn fail_all(&self) {
        for id in self.all() {
            self.answer(id, Reply::not_ready().to_value());
        }
    }
}

// ------------------------------------------------------------------ commands

/// Opens the app's socket for its Terminals, unless "Let programs in Terminals use
/// HttpDesk" is off. At setup, once settings are loaded, and when the switch turns on.
pub fn start<R: tauri::Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    let on = state.settings.lock().unwrap().terminal_access;
    if on {
        state.live.start(app);
    }
}

/// Why Terminal access isn't available though it is on (the socket couldn't be opened),
/// for Settings → General; null while it is, or is off.
#[tauri::command]
pub fn terminal_access_problem(state: tauri::State<'_, AppState>) -> Option<String> {
    state.live.problem()
}

/// The page has taken forwarded command `id` and will reply to it.
#[tauri::command]
pub fn terminal_command_accepted(state: tauri::State<'_, AppState>, id: u64) {
    state.live.accepted(id);
}

/// The page's reply to forwarded command `id`: `{"result":…}`, `{"error":{"code","message"}}`,
/// or, asked what the command still waits on, `{"pending":{"reason",…}}`.
#[tauri::command]
pub fn terminal_command_reply(state: tauri::State<'_, AppState>, id: u64, reply: Value) {
    state.live.reply(id, reply);
}
