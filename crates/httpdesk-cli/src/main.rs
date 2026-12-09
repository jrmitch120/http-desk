//! `httpdesk`: HttpDesk's command-line program. It works on files alone; the app
//! doesn't need to be running.

mod app_settings;
mod check;
mod guide;
mod references;
mod report;

use std::process::ExitCode;

/// How a run ends: what `httpdesk` exits with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Nothing wrong (warnings allowed).
    Clean = 0,
    /// The files have at least one error.
    Errors = 1,
    /// The command was wrong, or a path couldn't be read.
    Usage = 2,
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let outcome = match args.split_first() {
        None => usage_error("no command given"),
        Some((command, rest)) => match command.as_str() {
            "check" => check::run(rest),
            "guide" => guide::run(rest),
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

Usage:
  httpdesk <command> [options]
  httpdesk --help | --version

Run `httpdesk check --help` for a command's options.
";

/// Says what was wrong with the command line, and where to read how to write it.
pub fn usage_error(message: &str) -> Outcome {
    eprintln!("httpdesk: {message}\nRun `httpdesk --help` for usage.");
    Outcome::Usage
}
