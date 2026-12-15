//! `httpdesk response`: the latest response the HttpDesk window this Terminal is in
//! holds for a request (ADR-0016), in the shape `send` answers with, so a program can
//! look at it again without sending again. Nothing is sent and no tab changes.

use crate::{send, Outcome};

const HELP: &str = concat!(
    "\
Usage: httpdesk response [--full] [--json] [selector…] <file>#<request>

Prints the latest response the HttpDesk window this Terminal is in holds for a
request, as `httpdesk send` prints a send: nothing is sent again, and no tab opens
or changes. A request sent in its tab since the window opened the workspace, by the
user or by `httpdesk send`, has one while its tab stays open.

Name the request by its file, from this folder, and its `###` name or `# @name`:
  httpdesk response api/pets.http#Create pet

Prints the status and response headers (`<` lines), the first 4 KB of the body, the
test results and what the scripts logged; after `httpdesk send`, the request as
sent first (`>` lines; Secrets, prompt answers and credential headers masked, a
file that isn't text as one line naming it and its size, the first 4 KB of its
body). When its last send got no response, it says why, masked the same way.

Options:
  --full   Print the whole body, and the whole body of the request as sent
  --json   Print one JSON object: request (null after the user's own send; method,
           url, headers, body, bodySize, bodyMore as `httpdesk send --help` says),
           response (status, statusText, headers, body: text, size, more), tests,
           logs, warnings, failed; with selectors, `selected` too
",
    crate::selectors_help!(),
    "
Exit status: 0 a response (an error status alone is still 0), 1 its send failed (a
failed test, a script error, no response came, or a selector matched nothing), 2 a bad command line, 3 HttpDesk
isn't connected or isn't ready, 4 the request hasn't been sent yet.
"
);

pub fn run(args: &[String]) -> Outcome {
    send::call("response", HELP, args)
}
