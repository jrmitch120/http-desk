//! The live commands' way to the running app (ADR-0016): the socket and token the
//! Terminal's shell was given, one request line out and one reply line back
//! (`httpdesk_core::live`). Every live command goes through [`call`] and ends with
//! [`finish`], so they all say "not connected" and exit the same way.

use std::io::{BufRead, BufReader, Write};

use httpdesk_core::live::{ErrorCode, Reply, Request, SOCKET_VARIABLE, TOKEN_VARIABLE, UNAVAILABLE_VARIABLE};
use serde_json::{json, Value};

use crate::report::Format;
use crate::Outcome;

/// Why a live command wasn't done.
#[derive(Debug)]
pub struct Failure {
    /// The error's code; none for a command the app let go of before it finished
    /// (a Pending send), which is no error.
    code: Option<ErrorCode>,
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
        Failure { code: Some(ErrorCode::NotConnected), message, reply: None }
    }

    /// This is a Terminal of an HttpDesk that lets Terminals use it but couldn't open
    /// its socket, for the reason `why`.
    fn unavailable(why: &str) -> Self {
        let message = format!(
            "Terminal access isn't available in this HttpDesk: {why}. `httpdesk check` and `httpdesk guide` \
             work on files alone; the other commands need HttpDesk to be able to open its socket."
        );
        Failure { code: Some(ErrorCode::NotConnected), message, reply: None }
    }

    /// The failure as a reply: what `--json` prints.
    fn to_reply(&self) -> Value {
        let said = || Reply::error(self.code.unwrap_or(ErrorCode::Other), &self.message).to_value();
        self.reply.clone().unwrap_or_else(said)
    }

    /// What a command the app let go of before it finished has to say so far
    /// (`pending.result`), if anything.
    pub fn so_far(&self) -> Option<&Value> {
        let result = self.reply.as_ref()?.get("pending")?.get("result")?;
        (self.code.is_none() && !result.is_null()).then_some(result)
    }

    /// What went out, of a send that got no response (`error.sent`).
    pub fn sent(&self) -> Option<&Value> {
        self.reply.as_ref()?.get("error")?.get("sent").filter(|sent| !sent.is_null())
    }

    /// What the command exits with.
    fn outcome(&self) -> Outcome {
        self.code.map_or(Outcome::Pending, ErrorCode::outcome)
    }
}

/// A connection to the app this Terminal belongs to, good for one command.
pub struct Connection {
    stream: Stream,
    token: String,
}

/// A Unix domain socket; on Windows a named pipe, which opens as a file does.
#[cfg(unix)]
type Stream = std::os::unix::net::UnixStream;
#[cfg(not(unix))]
type Stream = std::fs::File;

impl Connection {
    /// Connects to the app, if this is a Terminal of a running one: both variables
    /// set and the socket answering. Whether it connects is what "connected" means
    /// everywhere in the CLI.
    pub fn open() -> Result<Self, Failure> {
        let variable = |name| std::env::var_os(name).filter(|value| !value.is_empty());
        let (Some(socket), Some(token)) = (variable(SOCKET_VARIABLE), variable(TOKEN_VARIABLE)) else {
            if let Some(why) = variable(UNAVAILABLE_VARIABLE) {
                return Err(Failure::unavailable(why.to_string_lossy().trim_end_matches('.')));
            }
            return Err(Failure::not_connected("this isn't a Terminal in HttpDesk"));
        };
        let gone = || Failure::not_connected("the HttpDesk this Terminal was opened in isn't answering");
        let token = token.into_string().map_err(|_| gone())?;
        Ok(Connection { stream: connect(std::path::Path::new(&socket)).ok_or_else(gone)?, token })
    }

    /// Runs `command` in the app and returns its result. Waits as long as the app
    /// takes: a send can wait on the user. (A wait in `args` is the app's to keep.)
    pub fn call(mut self, command: &str, args: Value) -> Result<Value, Failure> {
        let gone = || Failure::not_connected("HttpDesk closed the connection without answering");
        let request = Request::new(&self.token, command, args);
        writeln!(self.stream, "{}", request.to_line()).map_err(|_| gone())?;
        let mut line = String::new();
        BufReader::new(&self.stream).read_line(&mut line).map_err(|_| gone())?;
        let value: Value = serde_json::from_str(&line).map_err(|_| gone())?;
        match serde_json::from_value::<Reply>(value.clone()).map_err(|_| gone())? {
            Reply::Result(result) => Ok(result),
            Reply::Error(error) => Err(Failure { code: Some(error.code), message: error.message, reply: Some(value) }),
            // Let go of before it finished: said as "pending", so the last line reads as no failure.
            Reply::Pending(pending) => {
                Err(Failure { code: None, message: format!("pending: {}", pending.message), reply: Some(value) })
            }
        }
    }
}

#[cfg(unix)]
fn connect(socket: &std::path::Path) -> Option<Stream> {
    Stream::connect(socket).ok()
}

/// Opens the app's named pipe. Only a local pipe's name is opened: the request, with
/// the token in it, is never written to a file or sent to another machine.
#[cfg(windows)]
fn connect(socket: &std::path::Path) -> Option<Stream> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::time::{Duration, Instant};

    /// The app may know who connected and no more: it can't act as this user.
    const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
    /// ERROR_PIPE_BUSY: the pipe is there and taking another connection just now.
    const PIPE_BUSY: i32 = 231;
    /// How long a busy pipe is tried again for.
    const BUSY_FOR: Duration = Duration::from_secs(5);

    if !socket.to_str()?.starts_with(r"\\.\pipe\") {
        return None;
    }
    let tried_until = Instant::now() + BUSY_FOR;
    loop {
        let opened =
            std::fs::OpenOptions::new().read(true).write(true).security_qos_flags(SECURITY_IDENTIFICATION).open(socket);
        match opened {
            Ok(pipe) => return Some(pipe),
            Err(e) if e.raw_os_error() == Some(PIPE_BUSY) && Instant::now() < tried_until => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => return None,
        }
    }
}

#[cfg(not(any(unix, windows)))]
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
            return failure.outcome();
        }
        (Err(failure), Format::Lines) => {
            eprintln!("httpdesk: {}", failure.message);
            return failure.outcome();
        }
    }
    Outcome::Clean
}

fn print_json(value: &Value) {
    println!("{}", serde_json::to_string_pretty(value).expect("JSON prints"));
}

/// A live command's command line, read as they all read it ([`command_line`]).
pub struct CommandLine<'a> {
    pub format: Format,
    /// The arguments that aren't options, in order.
    pub operands: Vec<&'a str>,
}

/// Reads live command `command`'s arguments as every live command does: `--json`,
/// `--help`/`-h` (prints `help` and exits clean), `--` (the argument after it is an
/// operand even when it starts with `-`), and any other argument starting with `-` an
/// unknown option, unless `option` takes it. `option` is given the option and the
/// arguments after it (to take its value from) and answers whether it took it, or a
/// usage error's message. `Err` is how the command ends, usage error said.
pub fn command_line<'a>(
    command: &str,
    help: &str,
    args: &'a [String],
    mut option: impl FnMut(&'a str, &mut std::slice::Iter<'a, String>) -> Result<bool, String>,
) -> Result<CommandLine<'a>, Outcome> {
    let mut line = CommandLine { format: Format::Lines, operands: Vec::new() };
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--json" => line.format = Format::Json,
            "--help" | "-h" => {
                print!("{help}");
                return Err(Outcome::Clean);
            }
            "--" => line.operands.extend(rest.next().map(String::as_str)),
            flag if flag.starts_with('-') => match option(flag, &mut rest) {
                Ok(true) => {}
                Ok(false) => return Err(crate::usage_error(&format!("{command}: unknown option {flag}"))),
                Err(message) => return Err(crate::usage_error(&format!("{command}: {message}"))),
            },
            operand => line.operands.push(operand),
        }
    }
    Ok(line)
}

/// An option as written: its name, and its value when written in it (`--wait=30`);
/// otherwise the value, if it takes one, is the argument after it.
pub fn option_parts(flag: &str) -> (&str, Option<&str>) {
    match flag.split_once('=') {
        Some((name, value)) => (name, Some(value)),
        None => (flag, None),
    }
}

/// The longest `--wait`: a day. Longer is surely a mistake, and the app must be able
/// to keep the time.
const LONGEST_WAIT: u64 = 24 * 60 * 60;

/// The seconds `--wait` was given (`send`, `response`, `run`, `runner`): what the app
/// waits before it lets go of the command.
pub fn wait_seconds(written: Option<&str>) -> Result<u64, String> {
    match written.map(str::parse::<u64>) {
        Some(Ok(seconds)) if (1..=LONGEST_WAIT).contains(&seconds) => Ok(seconds),
        _ => Err(format!("--wait needs a whole number of seconds, from 1 to {LONGEST_WAIT}")),
    }
}

/// An `option` for [`command_line`] that takes none.
pub fn no_options<'a>(_: &'a str, _: &mut std::slice::Iter<'a, String>) -> Result<bool, String> {
    Ok(false)
}

/// `{}`: the arguments of a command that takes none.
pub fn no_args() -> Value {
    json!({})
}
