//! `httpdesk`: HttpDesk's command-line program. `check` and `guide` work on files
//! alone; the app doesn't need to be running. In a Terminal of the running app the
//! live commands (`LIVE_COMMANDS`) ask its window (ADR-0016, `live`).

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
            "--help" | "-h" | "help" => {
                print!("{}", help());
                Outcome::Clean
            }
            "--version" | "-V" => {
                println!("httpdesk {}", env!("CARGO_PKG_VERSION"));
                Outcome::Clean
            }
            other => match LIVE_COMMANDS.iter().find(|live| live.name == other) {
                Some(live) => (live.run)(rest),
                None => usage_error(&format!("unknown command {other}")),
            },
        },
    };
    ExitCode::from(outcome as u8)
}

/// A command that asks the HttpDesk window of the Terminal it runs in (ADR-0016).
pub struct LiveCommand {
    pub name: &'static str,
    /// How `--help` shows it: its name and arguments, then what it does.
    usage: &'static str,
    about: &'static str,
    run: fn(&[String]) -> Outcome,
}

/// Every live command: what `main` runs, what `--help` lists, and what the guide's
/// "Using the open app" must cover (a test checks it against `--help`).
pub const LIVE_COMMANDS: &[LiveCommand] = &[
    LiveCommand {
        name: "status",
        usage: "status",
        about: "the workspace, environment and tab its window has open",
        run: status::run,
    },
    LiveCommand {
        name: "send",
        usage: "send <file>#<request>",
        about: "send a request from its window, and print the response",
        run: send::run,
    },
    LiveCommand {
        name: "open",
        usage: "open <what>",
        about: "show <file>#<request>, <file>:<line> or problems in its window",
        run: open::run,
    },
    LiveCommand {
        name: "problems",
        usage: "problems",
        about: "what its Problems panel lists, unsaved edits included",
        run: problems::run,
    },
    LiveCommand {
        name: "response",
        usage: "response <file>#<request>",
        about: "print the latest response its window holds for a request",
        run: response::run,
    },
];

/// What `httpdesk --help` prints. Its first lines name the file commands, so an agent
/// that only tries `--help` finds them; the live commands follow.
fn help() -> String {
    let mut help = String::from(
        "\
httpdesk: HttpDesk's command-line program. It reads Request files (.http, .rest); the app needn't be running.

  guide           HttpDesk's syntax, for agents: read this before editing .http files
  check [path…]   Report what HttpDesk's Problems panel shows, for these files or folders (the workspace when none)

Live commands, only in a Terminal in HttpDesk (they ask its window; elsewhere they say it isn't connected):
",
    );
    for live in LIVE_COMMANDS {
        help.push_str(&format!("  {:<26} {}\n", live.usage, live.about));
    }
    help.push_str(
        "
Usage:
  httpdesk <command> [options]
  httpdesk --help | --version

Run `httpdesk <command> --help` for a command's options.
",
    );
    help
}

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
