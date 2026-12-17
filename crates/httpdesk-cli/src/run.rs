//! `httpdesk run`: a Terminal run (ADR-0016, GLOSSARY). The HttpDesk window this
//! Terminal is in runs the requests the targets name as a Run the user started would
//! go, shown in its Runner panel and never in a tab, and answers with one row per
//! request. Bodies are left out: `httpdesk response` gives those.

use httpdesk_core::live::WAIT_ARGUMENT;
use serde_json::{json, Value};

use crate::address::{absolute, from_here, RequestAddress};
use crate::report::Format;
use crate::{live, Outcome};

const HELP: &str = "\
Usage: httpdesk run [--env <name>] [--wait <seconds>] [--json] <target>…

Runs requests from the HttpDesk window this Terminal is in, as one Run: in order,
with the Session (Global variables, cookies, earlier responses) carried from each
request to the next, shown in the window's Runner panel, named after this Terminal.
No tab is opened or changed. The Run uses the environment selected in the window and
its Runner options (the delay, stop on failure).

Each target is, from this folder:
  <file>             every request in a Request file, in file order
  <folder>           every request under a folder, in explorer order
  <file>#<request>   one request, by its `###` name or `# @name`
Targets run in the order given; a request named twice is sent once, at its first place.
  httpdesk run api/login.http#Log in api/pets.http

Before the Run starts the window asks the user what any Run asks (values for Prompt
variables, whether to run against Production, whether to run the scripts), each
dialog naming this Terminal. It also asks about each request whose remembered Prompt
answer or held token would go to a server it hasn't gone to in this Session: the
answer again, empty, in the Run's one Prompt form, and one confirmation listing each
token and its new host. A request whose new server only shows during the Run (after
its pre-request script, say) fails as a blocked send, and nothing is sent there.

Prints one row per request: its state (passed, failed, cancelled, not run), status,
time, test results and, for one that failed, why in one line; then a summary.
`httpdesk response <file>#<request>` prints a request's response in full.

HttpDesk refuses to run, and says why, when a target or request isn't there, when
the targets add up to no requests, when a request in the Run has unsaved edits in the
window, when a Run is in progress or its dialogs are open (whoever started it), when
the user cancels a dialog, when `--env` names another environment than the selected
one, and when this program goes away before the Run starts. Nothing is sent then.
Interrupting `httpdesk run` stops the Run, as
the Runner panel's Stop button does. To stop waiting without stopping it, pass
`--wait <seconds>`: when the time runs out the rows so far are printed and the Run
carries on in the window as a Pending run, the user's to let finish or stop, even
after this Terminal closes. A dialog the user hasn't answered stays open.

Options:
  --env <name>  Run only if <name> is the environment selected in the window.
                Nothing here changes the selection: ask the user to switch
  --wait <seconds>
                Stop waiting after <seconds> (a whole number from 1 to
                86400) and say what the Run is still waiting on: the user, in
                one of its dialogs, or requests still to send
  --json        Print one JSON object: rows (file, name, state: passed, failed,
                cancelled or not-run; status, timeMs, tests: passed and failed
                counts, error) and stopped. A refusal is an `error` with a `code`
                and a `message`, its code one of not-found, no-requests,
                unsaved-edits, run-in-progress, declined, wrong-environment,
                cancelled. A Run stopped in the window keeps its rows, beside an
                `error` with the code cancelled. A Pending run is a `pending`
                with a `reason` (waiting-for-user, with the `dialog`: trust,
                production-confirmation, prompt-form or
                new-server-confirmation; or requests-to-send, with the rows so
                far in `result`) and a `message`

Exit status: 0 every request passed (an error status alone is still a pass), 1 a
request failed (a network error, a script error, a failed test, a blocked send), 2 a
bad command line or a target that isn't there, 3 HttpDesk isn't connected or isn't
ready, 4 HttpDesk refused it or the Run was stopped in the window (cancelled), 5 the wait ran
out (`--wait`) and the Run carries on in the window.
";

pub fn run(args: &[String]) -> Outcome {
    let mut environment = None;
    let mut wait = None;
    let line = live::command_line("run", HELP, args, |flag, rest| {
        let (name, inline) = live::option_parts(flag);
        let mut value = || inline.or_else(|| rest.next().map(String::as_str));
        match name {
            "--env" => match value() {
                Some(name) if !name.is_empty() => environment = Some(name.to_string()),
                _ => return Err("--env needs the name of an environment".to_string()),
            },
            "--wait" => wait = Some(live::wait_seconds(value())?),
            _ => return Ok(false),
        }
        Ok(true)
    });
    let line = match line {
        Ok(line) => line,
        Err(outcome) => return outcome,
    };
    if line.operands.is_empty() {
        return crate::usage_error("run: name what to run: <file>, <folder> or <file>#<request>");
    }
    let mut targets = Vec::new();
    for written in &line.operands {
        let target = match written.contains('#') {
            true => match RequestAddress::parse(written) {
                Ok(address) => address.args(),
                Err(why) => return crate::usage_error(&format!("run: {why}")),
            },
            false => json!({ "path": absolute(written) }),
        };
        crate::add_new(&mut targets, [target]);
    }
    let mut args = json!({ "targets": targets });
    // An assertion, not a choice: the app refuses unless this environment is the selected one.
    if let Some(environment) = environment {
        args["env"] = json!(environment);
    }
    // The app keeps the time, and lets go of the Run without stopping it (a Pending run).
    if let Some(wait) = wait {
        args[WAIT_ARGUMENT] = json!(wait);
    }
    report("run", live::call("run", args), line.format)
}

/// What a Run stopped in the window (by Stop, or its program going away) is refused
/// with, as a send cancelled in the window is.
const STOPPED: &str = "The Run was stopped in HttpDesk before it finished.";

/// Ends `run` or `runner` (`command`) with the app's answer about a Run: its rows and a
/// summary, or the rows so far of a Run still going, and `run`'s exit codes: 1 when a
/// request failed; 4 when the Run was stopped in the window, its rows kept beside a
/// `cancelled` error with `--json`; 5 while it carries on.
pub(crate) fn report(command: &str, result: Result<Value, live::Failure>, format: Format) -> Outcome {
    // Let go of: the rows so far, then (from `finish`) what the Run still waits on.
    if let (Err(failure), Format::Lines) = (&result, format) {
        if let Some(so_far) = failure.so_far() {
            print_rows(so_far);
        }
    }
    let mut result = match result {
        Ok(result) => result,
        Err(failure) => return live::finish(Err(failure), format, |_| {}),
    };
    let ended = match (failed(&result), result["stopped"] == true) {
        (true, _) => Outcome::Errors,
        (false, true) => Outcome::Refused,
        (false, false) => Outcome::Clean,
    };
    let stopped = ended == Outcome::Refused;
    if stopped && format == Format::Json {
        result["error"] = json!({ "code": "cancelled", "message": STOPPED });
    }
    live::finish(Ok(result), format, |result| print(command, result));
    if stopped && format == Format::Lines {
        eprintln!("httpdesk: {STOPPED}");
    }
    ended
}

fn rows(result: &Value) -> &[Value] {
    result["rows"].as_array().map(Vec::as_slice).unwrap_or_default()
}

/// Whether a request in the Run failed (GLOSSARY "Run").
fn failed(result: &Value) -> bool {
    rows(result).iter().any(|row| row["state"] == "failed")
}

/// How a row's state is printed.
fn state(row: &Value) -> &str {
    match row["state"].as_str().unwrap_or_default() {
        "not-run" => "not run",
        state => state,
    }
}

/// Each row on a line (its state, status, time, request, tests and error), then how
/// many requests ended each way, after `command`'s name.
fn print(command: &str, result: &Value) {
    print_rows(result);
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for row in rows(result) {
        match counts.iter_mut().find(|(said, _)| *said == state(row)) {
            Some((_, count)) => *count += 1,
            None => counts.push((state(row), 1)),
        }
    }
    let order = ["passed", "failed", "cancelled", "not run"];
    counts.sort_by_key(|(said, _)| order.iter().position(|o| o == said).unwrap_or(order.len()));
    let summary: Vec<String> = counts.iter().map(|(said, count)| format!("{count} {said}")).collect();
    println!("{command}: {}", summary.join(", "));
}

/// Each row of `result` on a line: its state, status, time, request, the Terminal that
/// started the Run (`runner`'s rows say, `run`'s don't), tests and error.
fn print_rows(result: &Value) {
    for row in rows(result) {
        let status = row["status"].as_u64().map_or("-".to_string(), |status| status.to_string());
        let time = row["timeMs"].as_u64().map_or("-".to_string(), |ms| format!("{ms} ms"));
        let file = from_here(std::path::Path::new(row["file"].as_str().unwrap_or_default()));
        let mut line =
            format!("{:<9} {status:>4} {time:>8}  {file}#{}", state(row), row["name"].as_str().unwrap_or(""));
        if let Some(terminal) = row.get("terminal") {
            line.push_str(&format!("  from: {}", terminal.as_str().unwrap_or("the user")));
        }
        let (passed, failed) =
            (row["tests"]["passed"].as_u64().unwrap_or(0), row["tests"]["failed"].as_u64().unwrap_or(0));
        if passed + failed > 0 {
            line.push_str(&format!("  tests: {passed} passed, {failed} failed"));
        }
        if let Some(error) = row["error"].as_str() {
            line.push_str(&format!("  error: {error}"));
        }
        println!("{line}");
    }
}
