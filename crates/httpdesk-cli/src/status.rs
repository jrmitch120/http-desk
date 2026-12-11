//! `httpdesk status`: what the HttpDesk window this Terminal is in has open.

use serde_json::{json, Value};

use crate::report::Format;
use crate::{address, live, Outcome};

const HELP: &str = "\
Usage: httpdesk status [--json]

Says what the HttpDesk window this Terminal is in has open: the workspace, the
selected environment (and whether it is a Production environment), the active
tab's file and request, and whether the workspace is trusted. Outside a Terminal
in HttpDesk it says HttpDesk isn't connected.

Options:
  --json   Print one JSON object: connected, workspace, environment, production, tab, trusted

Exit status: 0 connected, 2 a bad command line, 3 HttpDesk isn't connected or isn't ready.
";

pub fn run(args: &[String]) -> Outcome {
    let mut format = Format::Lines;
    for arg in args {
        match arg.as_str() {
            "--json" => format = Format::Json,
            "--help" | "-h" => {
                print!("{HELP}");
                return Outcome::Clean;
            }
            flag if flag.starts_with('-') => return crate::usage_error(&format!("status: unknown option {flag}")),
            other => return crate::usage_error(&format!("status: takes no arguments, got {other}")),
        }
    }
    let status = live::call("status", live::no_args()).map(|status| {
        // The app answered, so it is connected: said first, with what it answered.
        let mut all = json!({ "connected": true });
        all.as_object_mut().unwrap().extend(status.as_object().cloned().unwrap_or_default());
        all
    });
    live::finish(status, format, print)
}

fn print(status: &Value) {
    let yes_no = |on: &Value| if on.as_bool() == Some(true) { "yes" } else { "no" };
    println!("connected: yes");
    println!("workspace: {}", status["workspace"].as_str().unwrap_or("none"));
    let production = if status["production"].as_bool() == Some(true) { " (production)" } else { "" };
    println!("environment: {}{production}", status["environment"].as_str().unwrap_or("none"));
    println!("tab: {}", tab(&status["tab"]));
    println!("trusted: {}", yes_no(&status["trusted"]));
}

/// The active tab as a request is addressed: `<file>#<request>`, the file from the
/// folder the command runs in. A file view is its file alone.
fn tab(tab: &Value) -> String {
    let Some(file) = tab["file"].as_str() else {
        return "none".to_string();
    };
    match tab["request"].as_str() {
        Some(_) => address::shown(tab),
        None => address::from_here(std::path::Path::new(file)),
    }
}
