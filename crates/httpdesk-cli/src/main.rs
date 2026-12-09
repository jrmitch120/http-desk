//! `httpdesk`: HttpDesk's command-line program. It works on files alone; the app
//! doesn't need to be running.

mod check;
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
        Some((command, rest)) if command == "check" => check::run(rest),
        _ => Outcome::Usage,
    };
    ExitCode::from(outcome as u8)
}
