//! `httpdesk`: HttpDesk's command-line program. `check` and `guide` work on files
//! alone; the app doesn't need to be running. In a Terminal of the running app the
//! live commands (`status`, `open`, `problems`, `send`, `response`) ask its window (ADR-0016, `live`).

mod address;
mod app_settings;
mod check;
mod guide;
mod live;
mod open;
mod problems;
mod references;
mod report;
mod response;
mod send;
mod status;

use std::process::ExitCode;

/// How a run ends: what `httpdesk` exits with.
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
}

impl Outcome {
    /// How a live command the app answered with `code` ends.
    pub fn of(code: httpdesk_core::live::ErrorCode) -> Self {
        match code.exit_code() {
            1 => Outcome::Errors,
            2 => Outcome::Usage,
            3 => Outcome::NotConnected,
            _ => Outcome::Refused,
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let outcome = match args.split_first() {
        None => usage_error("no command given"),
        Some((command, rest)) => match command.as_str() {
            "check" => check::run(rest),
            "guide" => guide::run(rest),
            "status" => status::run(rest),
            "open" => open::run(rest),
            "problems" => problems::run(rest),
            "send" => send::run(rest),
            "response" => response::run(rest),
            "--help" | "-h" | "help" => {
                print!("{HELP}");
                Outcome::Clean
            }
            "--version" | "-V" => {
                println!("httpdesk {}", env!("CARGO_PKG_VERSION"));
                Outcome::Clean
            }
            other => usage_error(&format!("unknown command {other}")),
        },
    };
    ExitCode::from(outcome as u8)
}

/// What `httpdesk --help` prints. Its first lines name the commands, so an agent that
/// only tries `--help` finds them.
const HELP: &str = "\
httpdesk: HttpDesk's command-line program. It reads Request files (.http, .rest); the app needn't be running.

  guide           HttpDesk's syntax, for agents: read this before editing .http files
  check [path…]   Report what HttpDesk's Problems panel shows, for these files or folders (the workspace when none)
  status          In a Terminal in HttpDesk: the workspace, environment and tab its window has open
  open <what>     In a Terminal in HttpDesk: show <file>#<request>, <file>:<line> or problems in its window
  problems        In a Terminal in HttpDesk: what its Problems panel lists, unsaved edits included
  send <file>#<request>   In a Terminal in HttpDesk: send a request from its window, and print the response
  response <file>#<request>   In a Terminal in HttpDesk: print the latest response its window holds for a request

Usage:
  httpdesk <command> [options]
  httpdesk --help | --version

Run `httpdesk check --help` for a command's options.
";

/// Adds each of `items` that `list` doesn't hold yet to its end, in their order.
pub fn add_new<T: PartialEq>(list: &mut Vec<T>, items: impl IntoIterator<Item = T>) {
    for item in items {
        if !list.contains(&item) {
            list.push(item);
        }
    }
}

/// Says what was wrong with the command line, and where to read how to write it.
pub fn usage_error(message: &str) -> Outcome {
    eprintln!("httpdesk: {message}\nRun `httpdesk --help` for usage.");
    Outcome::Usage
}
