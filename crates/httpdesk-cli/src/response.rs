//! `httpdesk response`: how a request's latest send in the HttpDesk window this
//! Terminal is in went (ADR-0016): its response, in the shape `send` answers with, so a
//! program can look at it again without sending again, or why it got none, or what it
//! still waits on (a Pending send; with `--wait`, once it has finished). Nothing is
//! sent and no tab changes.

use crate::{send, Outcome};

const HELP: &str = concat!(
    "\
Usage: httpdesk response [--wait <seconds>] [--full] [--json] [selector…] <file>#<request>

Reports the request's latest send in the HttpDesk window this Terminal is in, by
the user or by `httpdesk send`, never an earlier response: its response, printed as
`httpdesk send` prints a send, or why it got none. Nothing is sent again, and no tab
opens or changes. A request sent in its tab since the window opened the workspace
has a response while its tab stays open.

Name the request by its file, from this folder, and its `###` name or `# @name`:
  httpdesk response api/pets.http#Create pet

Prints when it was sent, with which environment and how long the response took
(`sent:`), the request as sent, whoever sent it (`>` lines; Secrets, prompt answers
and credential headers masked, a file that isn't text as one line naming it and its
size, the first 4 KB of its body), the status and response headers (`<` lines), the
first 4 KB of the body, the test results and what the scripts logged. When its latest
send got no response (declined, cancelled, failed or blocked), it says why, masked the
same way, and exits as `httpdesk send` did; for one that failed after it went out, it
prints the request as sent first.

While its latest send is still going (a Pending send, waiting on a dialog in the
window or on the server), it exits 5, its last line saying what the send waits on,
as `httpdesk send --wait` does. It answers at once unless given `--wait`: then it
waits for the send to finish and reports it, or exits 5 again if the time runs out
first. Waiting never cancels the send.

Options:
  --wait <seconds>
           Wait up to <seconds> (a whole number from 1 to
           86400, a day) for a latest send that
           is still going, to collect its result. Pass less than the time limit of
           whatever runs this command (an agent's harness)
  --full   Print the whole body, and the whole body of the request as sent
  --json   Print one JSON object: request (method, url, headers, body, bodySize,
           bodyMore as `httpdesk send --help` says), sentAt (UTC), environment
           (null for none), timeMs,
           response (status, statusText, headers, body: text, size, more), tests,
           logs, warnings, failed; with selectors, `selected` too. A refusal is an
           `error` with a `code` and a `message` (and `sent`, what went out, for a
           send that failed); a send still going is a `pending`
           with a `reason` and a `message`, as `httpdesk send --help` says
",
    crate::selectors_help!(),
    "
Exit status: 0 a response (an error status alone is still 0), 1 its send failed (a
failed test, a script error, no response came, or a selector matched nothing), 2 a
bad command line, 3 HttpDesk isn't connected or isn't ready, 4 the request hasn't
been sent yet, or its latest send was declined, cancelled or blocked, 5 its latest
send is still going (or still was when `--wait` ran out) and carries on in the window.
"
);

pub fn run(args: &[String]) -> Outcome {
    send::call("response", HELP, args)
}
