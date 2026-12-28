//! `httpdesk guide`: HttpDesk's syntax for agents, to read before editing Request
//! files. The prose is `guide.md`; `build.rs` fills in its tables from their single
//! sources and cuts it into parts, the core and the topics it lists, each short enough
//! for an agent's harness to show whole (they cut a long command's output, or hide it
//! in a file). The result is compiled into the program, in two forms: with the live
//! commands, for a Terminal whose HttpDesk answers, and without them.

use crate::report::Format;
use crate::{live, usage_error, Outcome};

/// A part of the guide: the core, or a topic (`httpdesk guide <topic>`).
pub struct Part {
    name: &'static str,
    /// What it covers; empty for the core.
    about: &'static str,
    text: &'static str,
}

mod parts {
    use super::Part;
    include!(concat!(env!("OUT_DIR"), "/guide.rs"));
}

/// Prints every part, one after another.
const ALL: &str = "all";

/// Runs `httpdesk guide args…`.
pub fn run(args: &[String]) -> Outcome {
    let topic = match args {
        [] => "core",
        [flag] if flag == "--help" || flag == "-h" => {
            print!("{}", help());
            return Outcome::Clean;
        }
        [option] if option.starts_with('-') => return usage_error(&format!("guide takes no options, got {option}")),
        [topic] => topic.as_str(),
        [_, more, ..] => return usage_error(&format!("guide prints one topic at a time, got {more} too")),
    };
    let connection = live::Connection::open();
    let guide = if connection.is_ok() { parts::CONNECTED } else { parts::FILES };
    if topic == ALL {
        let all: Vec<&str> = guide.iter().map(|part| part.text).collect();
        print!("{}", all.join("\n"));
        return Outcome::Clean;
    }
    if let Some(part) = guide.iter().find(|part| part.name == topic) {
        print!("{}", part.text);
        return Outcome::Clean;
    }
    match connection {
        // A topic about the live commands, which wouldn't work here: why not.
        Err(failure) if parts::CONNECTED.iter().any(|part| part.name == topic) => {
            live::finish(Err(failure), Format::Lines, |_| {})
        }
        _ => {
            let topics: Vec<&str> = guide.iter().skip(1).map(|part| part.name).collect();
            usage_error(&format!("guide has no topic {topic}: its topics are {}", topics.join(", ")))
        }
    }
}

/// What `httpdesk guide --help` prints.
fn help() -> String {
    let mut help = String::from(
        "\
Usage: httpdesk guide [topic]

Prints HttpDesk's syntax for agents, as Markdown: how to write and edit Request files,
environment files and scripts the way HttpDesk reads them. With no topic it prints the
core: read it before editing .http files. It lists the topics, each printed on its own
so that no output is too long to read at once; read one before you write what it covers:

",
    );
    for part in &parts::CONNECTED[1..] {
        let live =
            if parts::FILES.iter().any(|p| p.name == part.name) { "" } else { " (only in a Terminal in HttpDesk)" };
        help.push_str(&format!("  {:<13} {}{live}\n", part.name, part.about));
    }
    help.push_str(&format!("  {ALL:<13} The core and every topic, one after another: long, for a file or a pager\n"));
    help
}
