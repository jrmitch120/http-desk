//! `httpdesk guide`: HttpDesk's syntax for agents, to read before editing Request
//! files. The prose is `guide.md`; `build.rs` fills in its tables from their single
//! sources, and the result is compiled into the program.

use crate::{usage_error, Outcome};

/// The guide as `httpdesk guide` prints it.
const GUIDE: &str = include_str!(concat!(env!("OUT_DIR"), "/guide.md"));

/// Runs `httpdesk guide args…`.
pub fn run(args: &[String]) -> Outcome {
    match args.first().map(String::as_str) {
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
.http files. It takes no options.
";
