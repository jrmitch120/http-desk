//! `httpdesk open`: shows the user something in the HttpDesk window this Terminal is
//! in: a request in its tab, a file at a line, or the Problems panel. It never closes
//! anything.

use std::path::Path;

use serde_json::{json, Value};

use crate::address::{self, RequestAddress};
use crate::report::Format;
use crate::{live, Outcome};

const HELP: &str = "\
Usage: httpdesk open <file>#<request> [--json]
       httpdesk open <file>:<line> [--json]
       httpdesk open problems [--json]

Shows the user something in the HttpDesk window this Terminal is in:
  <file>#<request>   the request's tab (the Preview tab when it wasn't open). The
                     file is from this folder; the request is its `###` name or its
                     `# @name`.
  <file>:<line>      the file view of a Request file, at that line (from 1)
  problems           the Problems panel
It never closes anything.

Options:
  --json   Print what was opened as one JSON object

Exit status: 0 opened, 2 a bad command line or no such file or request (or more than
one request by that name), 3 HttpDesk isn't connected or isn't ready.
";

pub fn run(args: &[String]) -> Outcome {
    let mut format = Format::Lines;
    let mut what: Option<&str> = None;
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--json" => format = Format::Json,
            "--help" | "-h" => {
                print!("{HELP}");
                return Outcome::Clean;
            }
            "--" => {
                if let Some(arg) = rest.next() {
                    if what.replace(arg).is_some() {
                        return crate::usage_error("open: opens one thing at a time");
                    }
                }
            }
            flag if flag.starts_with('-') => return crate::usage_error(&format!("open: unknown option {flag}")),
            other => {
                if what.replace(other).is_some() {
                    return crate::usage_error("open: opens one thing at a time");
                }
            }
        }
    }
    let Some(what) = what else {
        return crate::usage_error("open: say what to open: <file>#<request>, <file>:<line> or problems");
    };
    let args = match target(what) {
        Ok(args) => args,
        Err(message) => return crate::usage_error(&format!("open: {message}")),
    };
    live::finish(live::call("open", args), format, print)
}

/// The arguments the app is sent for `what`.
fn target(what: &str) -> Result<Value, String> {
    if what.contains('#') {
        return Ok(RequestAddress::parse(what)?.args());
    }
    if what == "problems" {
        return Ok(json!({ "panel": "problems" }));
    }
    if let Some((file, line)) = what.rsplit_once(':') {
        if !file.is_empty() && !line.is_empty() && line.bytes().all(|b| b.is_ascii_digit()) {
            return match line.parse::<u64>() {
                Ok(line) if line > 0 => Ok(json!({ "file": address::absolute(file), "line": line })),
                _ => Err(format!("{what}: lines count from 1")),
            };
        }
    }
    Err(format!("can't open {what}: write <file>#<request>, <file>:<line> or problems"))
}

fn print(opened: &Value) {
    if opened["panel"] == "problems" {
        println!("opened the Problems panel");
    } else if let Some(line) = opened["line"].as_u64() {
        let file = address::from_here(Path::new(opened["file"].as_str().unwrap_or_default()));
        println!("opened {file}:{line}");
    } else {
        println!("opened {}", address::shown(opened));
    }
}
