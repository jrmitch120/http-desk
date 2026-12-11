//! What the `httpdesk` CLI and the running app say to each other (ADR-0016): the
//! types both sides read and write, and nothing that opens a socket.
//!
//! JSON lines, one request and one reply per connection. A request is
//! `{"version":1,"token":"…","command":"status","args":{…}}`. A reply is
//! `{"result":…}` or `{"error":{"code":"not-ready","message":"…"}}`. The app
//! forwards a command to its page and returns the page's reply as it is, so the
//! page writes replies in this shape too (`src/lib/terminalCommands.svelte.ts`).

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The protocol's version. A request with another is answered with
/// [`ErrorCode::UnknownVersion`], whatever else it holds.
pub const PROTOCOL_VERSION: u32 = 1;

/// The variable a Terminal's shell has the socket's path in.
pub const SOCKET_VARIABLE: &str = "HTTPDESK_SOCKET";
/// The variable a Terminal's shell has its token in.
pub const TOKEN_VARIABLE: &str = "HTTPDESK_TOKEN";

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
        let bad = || Reply::error(ErrorCode::BadRequest, "That isn't a request HttpDesk understands.");
        let value: Value = serde_json::from_str(line).map_err(|_| bad())?;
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
        let request: Request = serde_json::from_value(value).map_err(|_| bad())?;
        if !request.args.is_object() {
            return Err(bad());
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
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReplyError {
    pub code: ErrorCode,
    /// A sentence for the person or agent that ran the command.
    pub message: String,
}

impl Reply {
    pub fn error(code: ErrorCode, message: &str) -> Self {
        Reply::Error(ReplyError { code, message: message.to_string() })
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
/// page writes them (`TerminalErrorCode` in `src/lib/terminalCommands.svelte.ts`).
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
    /// The send went out and failed.
    SendFailed,
    /// A code this build doesn't know.
    #[serde(other)]
    Other,
}

impl ErrorCode {
    /// What `httpdesk` exits with for this error: 1 the send went out and failed, 2 a bad
    /// invocation, 3 not connected or not ready, 4 refused.
    pub fn exit_code(self) -> u8 {
        use ErrorCode::*;
        match self {
            SendFailed => 1,
            UnknownCommand | BadArguments | NotFound | Ambiguous | OutsideWorkspace => 2,
            NotConnected | BadToken | UnknownVersion | BadRequest | NotReady => 3,
            UnsavedEdits | WrongEnvironment | AlreadySending | Declined | Blocked | Cancelled | NotSentYet | Other => 4,
        }
    }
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
