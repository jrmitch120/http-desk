//! `httpdesk guide`: HttpDesk's syntax for agents, to read before editing Request
//! files. The prose is `guide.md`; `build.rs` fills in its tables from their single
//! sources, and the result is compiled into the program, in two forms: with the live
//! commands, for a Terminal whose HttpDesk answers, and without them.

use crate::{usage_error, Outcome};

/// The guide as `httpdesk guide` prints it outside a Terminal whose HttpDesk answers.
const GUIDE: &str = include_str!(concat!(env!("OUT_DIR"), "/guide.md"));

/// The guide in a Terminal whose HttpDesk answers: with "Using the open app", the
/// live commands, in place of "you can't send requests from here".
const CONNECTED: &str = include_str!(concat!(env!("OUT_DIR"), "/guide-connected.md"));

/// Runs `httpdesk guide args…`.
pub fn run(args: &[String]) -> Outcome {
    match args.first().map(String::as_str) {
        None if crate::live::Connection::open().is_ok() => print!("{CONNECTED}"),
        None => print!("{GUIDE}"),
        Some("--help" | "-h") => print!("{HELP}"),
        Some(arg) => return usage_error(&format!("guide takes no options or paths, got {arg}")),
    }
    Outcome::Clean
}

/// What `httpdesk guide --help` prints.
const HELP: &str = "\
Usage: httpdesk guide

Prints HttpDesk's syntax for agents, as Markdown: how to write and edit Request files,
environment files and scripts the way HttpDesk reads them. Read it before editing
.http files. In a Terminal in HttpDesk it also says how to use the open app: send
requests from its window and show the user what you changed. It takes no options.
";
