//! `httpdesk problems`: what the Problems panel of the HttpDesk window this Terminal
//! is in lists, open documents read with their unsaved edits, in `check`'s format.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::report::{self, Format};
use crate::{live, Outcome};

const HELP: &str = "\
Usage: httpdesk problems [--json]

Lists what the Problems panel of the HttpDesk window this Terminal is in shows, in
its order: each open document as the window has it, unsaved edits included, so you
see what the user sees and not only what is on disk. Undefined variables are those
of the selected environment, and Portability notes are listed for the editors and
at the level Settings → Portability gives them.

Each problem is one line, as `httpdesk check` prints it:
`file:line:col: severity code: message`, paths relative to the working directory;
a Portability note names its editor: `file:line:col: note[rider] code: message`.

Options:
  --json   The same problems as a JSON array of objects (file, line, column,
           severity, code, message; a note's editor too), as `check --json`

Exit status: 0 no errors (warnings and notes allowed), 1 at least one error,
2 a bad command line, 3 HttpDesk isn't connected or isn't ready.
";

/// One entry of the panel, as the page lists it (its file absolute) and as it is
/// printed (its file from the working directory): `check`'s fields.
#[derive(Debug, Deserialize, Serialize)]
struct Listed {
    file: String,
    line: usize,
    column: usize,
    severity: String,
    code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    editor: Option<String>,
    message: String,
}

pub fn run(args: &[String]) -> Outcome {
    let mut format = Format::Lines;
    for arg in args {
        match arg.as_str() {
            "--json" => format = Format::Json,
            "--help" | "-h" => {
                print!("{HELP}");
                return Outcome::Clean;
            }
            flag if flag.starts_with('-') => return crate::usage_error(&format!("problems: unknown option {flag}")),
            other => {
                return crate::usage_error(&format!(
                    "problems: takes no paths, got {other} (it lists the whole Problems panel; `httpdesk check {other}` checks files on disk)"
                ))
            }
        }
    }
    let listed = match live::call("problems", live::no_args()).map(shown_here) {
        Ok(None) => {
            // A newer or older app than this `httpdesk`: what a new Terminal fixes.
            eprintln!(
                "httpdesk: HttpDesk's answer to `problems` isn't one this httpdesk can read. Open a new Terminal."
            );
            return Outcome::NotConnected;
        }
        Ok(Some(list)) => Ok(list),
        Err(failure) => Err(failure),
    };
    let errors = listed.as_ref().is_ok_and(|list| list.iter().any(|p| p.severity == "error"));
    let listed = listed.map(|list| serde_json::to_value(list).expect("problems serialize"));
    match live::finish(listed, format, print) {
        Outcome::Clean if errors => Outcome::Errors,
        outcome => outcome,
    }
}

/// The page's list with each file from the working directory, as `check` shows it;
/// none when it isn't a list of problems.
fn shown_here(list: Value) -> Option<Vec<Listed>> {
    let here = std::env::current_dir().ok().map(|dir| dunce::canonicalize(&dir).unwrap_or(dir));
    let mut list: Vec<Listed> = serde_json::from_value(list).ok()?;
    if let Some(here) = &here {
        for p in &mut list {
            p.file = crate::check::relative(here, Path::new(&p.file));
        }
    }
    Some(list)
}

fn print(list: &Value) {
    for p in serde_json::from_value::<Vec<Listed>>(list.clone()).expect("printed as listed") {
        let Listed { file, line, column, severity, code, editor, message } = &p;
        println!("{}", report::line_of(file, *line, *column, severity, editor.as_deref(), code, message));
    }
}
