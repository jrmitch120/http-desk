//! The live commands' way to the running app (ADR-0016): the socket and token the
//! Terminal's shell was given, one request line out and one reply line back
//! (`httpdesk_core::live`). Every live command goes through [`call`] and ends with
//! [`finish`], so they all say "not connected" and exit the same way.

use std::io::{BufRead, BufReader, Write};

use httpdesk_core::live::{ErrorCode, Reply, Request, SOCKET_VARIABLE, TOKEN_VARIABLE};
use serde_json::{json, Value};

use crate::report::Format;
use crate::Outcome;

/// Why a live command wasn't done.
#[derive(Debug)]
pub struct Failure {
    pub code: ErrorCode,
    pub message: String,
    /// The reply as the app gave it, which `--json` prints unchanged; none when the
    /// CLI itself says it (not connected).
    reply: Option<Value>,
}

impl Failure {
    fn not_connected(why: &str) -> Self {
        let message = format!(
            "HttpDesk isn't connected: {why}. `httpdesk check` and `httpdesk guide` work on files alone; \
             the other commands need a Terminal in HttpDesk."
        );
        Failure { code: ErrorCode::NotConnected, message, reply: None }
    }

    /// The failure as a reply: what `--json` prints.
    fn to_reply(&self) -> Value {
        self.reply.clone().unwrap_or_else(|| Reply::error(self.code, &self.message).to_value())
    }
}

/// A connection to the app this Terminal belongs to, good for one command.
pub struct Connection {
    stream: Stream,
    token: String,
}

#[cfg(unix)]
type Stream = std::os::unix::net::UnixStream;
// The Windows pipe is #331: until then no socket answers there.
#[cfg(not(unix))]
type Stream = std::fs::File;

impl Connection {
    /// Connects to the app, if this is a Terminal of a running one: both variables
    /// set and the socket answering. Whether it connects is what "connected" means
    /// everywhere in the CLI.
    pub fn open() -> Result<Self, Failure> {
        let variable = |name| std::env::var_os(name).filter(|value| !value.is_empty());
        let (Some(socket), Some(token)) = (variable(SOCKET_VARIABLE), variable(TOKEN_VARIABLE)) else {
            return Err(Failure::not_connected("this isn't a Terminal in HttpDesk"));
        };
        let gone = || Failure::not_connected("the HttpDesk this Terminal was opened in isn't answering");
        let token = token.into_string().map_err(|_| gone())?;
        Ok(Connection { stream: connect(std::path::Path::new(&socket)).ok_or_else(gone)?, token })
    }

    /// Runs `command` in the app and returns its result. Waits as long as the app
    /// takes: a send can wait on the user.
    pub fn call(mut self, command: &str, args: Value) -> Result<Value, Failure> {
        let gone = || Failure::not_connected("HttpDesk closed the connection without answering");
        let request = Request::new(&self.token, command, args);
        writeln!(self.stream, "{}", request.to_line()).map_err(|_| gone())?;
        let mut line = String::new();
        BufReader::new(&self.stream).read_line(&mut line).map_err(|_| gone())?;
        let value: Value = serde_json::from_str(&line).map_err(|_| gone())?;
        match serde_json::from_value::<Reply>(value.clone()).map_err(|_| gone())? {
            Reply::Result(result) => Ok(result),
            Reply::Error(error) => Err(Failure { code: error.code, message: error.message, reply: Some(value) }),
        }
    }
}

#[cfg(unix)]
fn connect(socket: &std::path::Path) -> Option<Stream> {
    Stream::connect(socket).ok()
}

#[cfg(not(unix))]
fn connect(_socket: &std::path::Path) -> Option<Stream> {
    None
}

/// Runs `command` in the app this Terminal belongs to and returns its result.
pub fn call(command: &str, args: Value) -> Result<Value, Failure> {
    Connection::open()?.call(command, args)
}

/// Ends a live command: prints `result` (as JSON, or with `lines`) and exits clean, or
/// says why it wasn't done and exits with that reason's code. With `--json` a failure
/// is printed as the reply the app gave, on standard output.
pub fn finish(result: Result<Value, Failure>, format: Format, lines: impl FnOnce(&Value)) -> Outcome {
    match (result, format) {
        (Ok(result), Format::Json) => print_json(&result),
        (Ok(result), Format::Lines) => lines(&result),
        (Err(failure), Format::Json) => {
            print_json(&failure.to_reply());
            return Outcome::of(failure.code);
        }
        (Err(failure), Format::Lines) => {
            eprintln!("httpdesk: {}", failure.message);
            return Outcome::of(failure.code);
        }
    }
    Outcome::Clean
}

fn print_json(value: &Value) {
    println!("{}", serde_json::to_string_pretty(value).expect("JSON prints"));
}

/// `{}`: the arguments of a command that takes none.
pub fn no_args() -> Value {
    json!({})
}
