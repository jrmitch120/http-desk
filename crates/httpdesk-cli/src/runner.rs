//! `httpdesk runner`: the current Run of the HttpDesk window this Terminal is in (the
//! one its Runner panel shows), whoever started it (ADR-0016, GLOSSARY). It only reads:
//! this is how a program collects a Pending run's results. Rows and exit codes are
//! `run`'s; each row says which Terminal started the Run.

use httpdesk_core::live::WAIT_ARGUMENT;
use serde_json::json;

use crate::{live, Outcome};

const HELP: &str = "\
Usage: httpdesk runner [--wait <seconds>] [--json]

Says how the current Run in the HttpDesk window this Terminal is in went: the Run its
Runner panel shows, whoever started it (a program in a Terminal with `httpdesk run`,
or the user). Nothing is sent, opened or changed. This is how to collect the results
of a Pending run, one `httpdesk run --wait` stopped waiting for.

Prints one row per request, as `httpdesk run` does: its state (passed, failed,
cancelled, not run), status, time, which Terminal started the Run (`the user` when
none did), test results and, for one that failed, why in one line; then a summary.
`httpdesk response <file>#<request>` prints a request's response in full.

While the Run is still going (its dialogs are open, or it has requests still to
send), `runner` says what it waits on at once, with the rows so far, and exits 5.
With `--wait` it waits for the Run to end instead, and prints its rows; when the time
runs out first it exits 5 again. Waiting never stops the Run. When there has been no
Run since HttpDesk opened the workspace, it says so (`not-sent-yet`).

Options:
  --wait <seconds>
                Wait for a Run that is still going to end, up to <seconds> (a
                whole number from 1 to 86400)
  --json        Print one JSON object: rows (file, name, state: passed, failed,
                cancelled or not-run; status, timeMs, tests: passed and failed
                counts, error, terminal: the Terminal that started the Run, null
                for the user's) and stopped. With no Run yet, an `error` with the
                code not-sent-yet and a `message`. A Run stopped in the window
                keeps its rows, beside an `error` with the code cancelled. A Run still going is a
                `pending` with a `reason` (waiting-for-user, with the `dialog`
                when one is open; or requests-to-send, with the rows so far in
                `result`) and a `message`

Exit status: 0 every request passed (an error status alone is still a pass), 1 a
request failed (a network error, a script error, a failed test, a blocked send), 2 a
bad command line, 3 HttpDesk isn't connected or isn't ready, 4 there has been no Run
yet or the Run was stopped in the window (cancelled), 5 the Run is still going.
";

pub fn run(args: &[String]) -> Outcome {
    let mut wait = None;
    let line = live::command_line("runner", HELP, args, |flag, rest| {
        let (name, inline) = live::option_parts(flag);
        match name {
            "--wait" => wait = Some(live::wait_seconds(inline.or_else(|| rest.next().map(String::as_str)))?),
            _ => return Ok(false),
        }
        Ok(true)
    });
    let line = match line {
        Ok(line) => line,
        Err(outcome) => return outcome,
    };
    if let Some(other) = line.operands.first() {
        return crate::usage_error(&format!("runner: takes no arguments, got {other}"));
    }
    let mut args = live::no_args();
    // The app keeps the time; a Run still going when it runs out carries on.
    if let Some(wait) = wait {
        args[WAIT_ARGUMENT] = json!(wait);
    }
    crate::run::report("runner", live::call("runner", args), line.format)
}
