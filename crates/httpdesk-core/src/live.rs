//! What the `httpdesk` CLI and the running app say to each other (ADR-0016): the
//! types both sides read and write, and nothing that opens a socket.
//!
//! JSON lines, one request and one reply per connection. A request is
//! `{"version":2,"token":"…","command":"status","args":{…}}`. A reply is
//! `{"result":…}`, `{"error":{"code":"not-ready","message":"…"}}` or, for a command
//! the app let go of before it finished (`args.wait` ran out: a Pending send),
//! `{"pending":{"reason":"waiting-for-user","dialog":"prompt-form","message":"…"}}`.
//! The app forwards a command to its page and returns the page's reply as it is, so
//! the page writes replies in this shape too (`src/lib/terminalCommands.svelte.ts`).

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The protocol's version. A request with another is answered with
/// [`ErrorCode::UnknownVersion`], whatever else it holds. (2: the pending reply.)
pub const PROTOCOL_VERSION: u32 = 2;

/// The argument a command carries its wait in (`send --wait`): whole seconds, 1 or
/// more. The app, not the CLI, keeps the time: when it runs out before the page's
/// reply, the app answers [`Reply::Pending`] and lets go of the command without
/// cancelling it.
pub const WAIT_ARGUMENT: &str = "wait";

/// The variable a Terminal's shell has the socket's path in.
pub const SOCKET_VARIABLE: &str = "HTTPDESK_SOCKET";
/// The variable a Terminal's shell has its token in.
pub const TOKEN_VARIABLE: &str = "HTTPDESK_TOKEN";
/// The variable a Terminal's shell has, in place of the other two, when the app lets
/// Terminals use it but couldn't open its socket: why, in a sentence.
pub const UNAVAILABLE_VARIABLE: &str = "HTTPDESK_UNAVAILABLE";

/// The most a request line may be. Arguments are paths and names, never file contents.
pub const MAX_REQUEST_BYTES: usize = 64 * 1024;

/// One command from the CLI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Request {
    pub version: u32,
    /// The Terminal's token (`HTTPDESK_TOKEN`).
    pub token: String,
    /// The command's name (`status`).
    pub command: String,
    /// The command's arguments, an object.
    #[serde(default = "no_args")]
    pub args: Value,
}

fn no_args() -> Value {
    Value::Object(Default::default())
}

impl Request {
    pub fn new(token: &str, command: &str, args: Value) -> Self {
        Request { version: PROTOCOL_VERSION, token: token.to_string(), command: command.to_string(), args }
    }

    /// Reads a request line. What can't be read is answered with the reply in `Err`.
    /// The version is looked at first and alone, so a request of a later protocol is
    /// told so even if nothing else in it reads as this one's.
    pub fn parse(line: &str) -> Result<Self, Reply> {
        let value: Value = serde_json::from_str(line).map_err(|_| Reply::bad_request())?;
        if value.get("version").and_then(Value::as_u64) != Some(u64::from(PROTOCOL_VERSION)) {
            return Err(Reply::error(
                ErrorCode::UnknownVersion,
                "This httpdesk and the running HttpDesk are different versions. Open a new Terminal.",
            ));
        }
        // A request without a token is one with a wrong token.
        if value.get("token").is_none_or(|t| !t.is_string()) {
            return Err(Reply::bad_token());
        }
        let request: Request = serde_json::from_value(value).map_err(|_| Reply::bad_request())?;
        if !request.args.is_object() {
            return Err(Reply::bad_request());
        }
        Ok(request)
    }

    /// The request as its line, without the line break.
    pub fn to_line(&self) -> String {
        serde_json::to_string(self).expect("a request is JSON")
    }
}

/// The answer to a [`Request`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Reply {
    /// The command was done; what it has to say (each command's own shape).
    Result(Value),
    Error(ReplyError),
    /// The command wasn't finished when its wait ran out, and carries on in the window.
    Pending(Pending),
}

/// Why a command the app let go of hasn't finished (a Pending send).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Pending {
    pub reason: PendingReason,
    /// The dialog the user hasn't answered, when the reason is them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dialog: Option<PendingDialog>,
    /// A sentence for the person or agent that ran the command.
    pub message: String,
    /// What the command has to say so far, in its result's shape (`run`: the rows of
    /// the requests that have ended), when it has started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
}

/// What a Pending send still waits on. The strings are stable: `--json` shows them
/// (`pending.reason`), and the page writes them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PendingReason {
    /// The user hasn't answered the send's dialog yet.
    WaitingForUser,
    /// The request went out and the server hasn't replied.
    WaitingForServer,
    /// A Run has started and has requests still to send (a Pending run).
    RequestsToSend,
    /// A reason this build doesn't know (from a later app on the same protocol). No
    /// app sends it.
    #[serde(other)]
    Unknown,
}

/// The dialog a Pending send waits on the user in (`pending.dialog`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PendingDialog {
    /// Whether to run the workspace's scripts.
    Trust,
    /// Whether to send to a Production environment.
    ProductionConfirmation,
    /// The request's Prompt variables.
    PromptForm,
    /// Whether an Acquired token may go to a server it hasn't been sent to.
    NewServerConfirmation,
    /// A dialog this build doesn't know (from a later app on the same protocol). No
    /// app sends it.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReplyError {
    pub code: ErrorCode,
    /// A sentence for the person or agent that ran the command.
    pub message: String,
    /// What went out, of a send that got no response (`send`, `response`): its result's
    /// `request`, `sentAt` and `environment`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent: Option<Value>,
}

impl Reply {
    pub fn error(code: ErrorCode, message: &str) -> Self {
        Reply::Error(ReplyError { code, message: message.to_string(), sent: None })
    }

    /// The request isn't one of this protocol's (not JSON, a field missing or of the wrong kind).
    pub fn bad_request() -> Self {
        Reply::error(ErrorCode::BadRequest, "That isn't a request HttpDesk understands.")
    }

    /// The token is missing, wrong, or its Terminal has ended.
    pub fn bad_token() -> Self {
        Reply::error(
            ErrorCode::BadToken,
            "This Terminal's access to HttpDesk has ended, or HTTPDESK_TOKEN is wrong. Open a new Terminal.",
        )
    }

    /// The window can't take a command now.
    pub fn not_ready() -> Self {
        Reply::error(ErrorCode::NotReady, "HttpDesk isn't ready: its window is loading or busy. Try again.")
    }

    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).expect("a reply is JSON")
    }
}

/// Why a command wasn't done. The strings are stable: `--json` shows them, and the
/// page writes them (`TerminalErrorCode` in `src/lib/terminalRefusal.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorCode {
    /// Said by the CLI itself: no socket to talk to (outside a Terminal, or the app has gone).
    NotConnected,
    /// The token is missing, wrong, or its Terminal has ended.
    BadToken,
    /// The request's protocol version isn't this app's: an old `httpdesk` in a Terminal
    /// that outlived an update.
    UnknownVersion,
    /// The line wasn't a request.
    BadRequest,
    /// The page is loading, doesn't answer, or shows a modal of its own.
    NotReady,
    /// The page knows no command of that name.
    UnknownCommand,
    /// The command's arguments aren't what it takes.
    BadArguments,
    /// No such file or request.
    NotFound,
    /// The name matches more than one request in the file.
    Ambiguous,
    /// The file isn't in the open workspace.
    OutsideWorkspace,
    /// The request's tab has unsaved edits.
    UnsavedEdits,
    /// `--env` names an environment that isn't the selected one.
    WrongEnvironment,
    /// The request is already sending.
    AlreadySending,
    /// The user said no in a dialog.
    Declined,
    /// The send was blocked before anything went out.
    Blocked,
    /// The send was cancelled.
    Cancelled,
    /// The request has no response yet.
    NotSentYet,
    /// A Terminal run's targets add up to no requests.
    NoRequests,
    /// A Run is in progress, or a Run's up-front dialogs are open, whoever started it.
    RunInProgress,
    /// The send went out and failed.
    SendFailed,
    /// A code this build doesn't know.
    #[serde(other)]
    Other,
}

impl ErrorCode {
    /// How an `httpdesk` command the app answered with this error ends.
    pub fn outcome(self) -> Outcome {
        use ErrorCode::*;
        match self {
            SendFailed => Outcome::Errors,
            UnknownCommand | BadArguments | NotFound | Ambiguous | OutsideWorkspace => Outcome::Usage,
            NotConnected | BadToken | UnknownVersion | BadRequest | NotReady => Outcome::NotConnected,
            UnsavedEdits | WrongEnvironment | AlreadySending | Declined | Blocked | Cancelled | NotSentYet
            | NoRequests | RunInProgress | Other => Outcome::Refused,
        }
    }
}

/// How an `httpdesk` run ends, every command's (`check` too): what it exits with
/// (`outcome as u8`). The live error codes map onto it ([`ErrorCode::outcome`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Nothing wrong (warnings allowed).
    Clean = 0,
    /// The files have at least one error; a send went out and failed.
    Errors = 1,
    /// The command was wrong, or a path couldn't be read.
    Usage = 2,
    /// A live command, and HttpDesk isn't connected or its window isn't ready.
    NotConnected = 3,
    /// HttpDesk refused a live command (unsaved edits, the user said no).
    Refused = 4,
    /// A live command's wait ran out before it finished (`send --wait`): it carries on
    /// in the window, a Pending send.
    Pending = 5,
}

/// A new Terminal's token: 256 random bits, as hex.
pub fn new_token() -> String {
    rand::random::<[u8; 32]>().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Whether `given` is `token`, in time that doesn't depend on where they differ.
pub fn same_token(given: &str, token: &str) -> bool {
    let (given, token) = (given.as_bytes(), token.as_bytes());
    given.len() == token.len() && given.iter().zip(token).fold(0u8, |diff, (a, b)| diff | (a ^ b)) == 0
}
