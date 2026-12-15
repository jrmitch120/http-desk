//! `httpdesk send`: a Terminal send (ADR-0016). The HttpDesk window this Terminal is
//! in sends the request as if the user had pressed Send, and answers with what
//! happened: the request as sent (masked as History masks it), the response, the
//! test results and the log.

use httpdesk_core::live::WAIT_ARGUMENT;
use serde_json::{json, Value};

use crate::address::RequestAddress;
use crate::report::Format;
use crate::{live, Outcome};

const HELP: &str = "\
Usage: httpdesk send [--env <name>] [--wait <seconds>] [--full] [--json] <file>#<request>

Sends a request from the HttpDesk window this Terminal is in, as if Send had been
pressed there: with the selected environment and the window's Session (its Global
variables, cookies and earlier responses), shown in the window like any send.

Name the request by its file, from this folder, and its `###` name or `# @name`:
  httpdesk send api/pets.http#Create pet

Prints the request as sent (`>` lines; Secrets, prompt answers and credential
headers masked, a file that isn't text as one line naming it and its size, the
first 4 KB of its body), the status and response headers (`<` lines), the first
4 KB of the body, the test results and what the scripts logged.

HttpDesk refuses to send, and says why, when the request has unsaved edits in the
window, when it is already being sent, when `--env` names another environment
than the selected one, and when the send is blocked before anything goes out (a
request to send first, a body file that isn't there, a pre-request script that
fails, the request's text in its tab not parsing). Nothing is sent then. The
reason a send failed or was blocked has Secrets and prompt answers masked too.

A send can wait on the user (a dialog in the window) or on a slow server, with no
time limit. Interrupting `httpdesk send` cancels the send and closes its dialog. To
stop waiting without cancelling, pass `--wait <seconds>`: when the time runs out
the send carries on in the window as a Pending send, the user's to finish or
cancel, and this exits 5, its last line saying what the send waits on.

Options:
  --env <name>  Send only if <name> is the environment selected in the window.
                Nothing here changes the selection: ask the user to switch
  --wait <seconds>
                Stop waiting after <seconds> (a whole number, 1 or more) without
                cancelling the send. Pass less than the time limit of whatever runs
                this command (an agent's harness), so it is never killed mid-send
  --full        Print the whole body, and the whole body of the request as sent
  --json        Print one JSON object: request (method, url, headers, body: as
                printed, bodySize: bytes sent, bodyMore: bytes of it not printed),
                response (status, statusText, headers, body: text, size, more),
                tests, logs, warnings, failed.
                A refusal is an `error` with a `code` and a `message`, its code one of
                unsaved-edits, wrong-environment, already-sending, blocked,
                declined, cancelled.
                A Pending send is a `pending` with a `reason` (waiting-for-user, with
                the `dialog`: trust, production-confirmation, prompt-form or
                new-server-confirmation; or waiting-for-server) and a `message`

Exit status: 0 sent (an error status alone is still 0), 1 the send failed (a network
error, a response handler error, a failed test), 2 a bad command line, 3 HttpDesk
isn't connected or isn't ready, 4 HttpDesk refused it or it was cancelled, 5 the wait
ran out (`--wait`) and the send carries on in the window.
";

pub fn run(args: &[String]) -> Outcome {
    call("send", HELP, args)
}

/// Runs live command `command` (`send`, or `response`, which answers in `send`'s
/// shape) on the request `args` name: its options are `--full` and `--json`, and
/// for `send` alone `--env` and `--wait`; its result is printed as `print` prints it, and a
/// `failed` result exits 1.
pub fn call(command: &str, help: &str, args: &[String]) -> Outcome {
    let mut full = false;
    let mut environment = None;
    let mut wait = None;
    let needs_name = || "--env needs the name of an environment".to_string();
    // What the app waits before it lets go of the send: whole seconds, 1 or more.
    let seconds = |written: Option<&str>| match written.map(str::parse::<u64>) {
        Some(Ok(seconds)) if seconds > 0 => Ok(seconds),
        _ => Err("--wait needs a whole number of seconds, 1 or more".to_string()),
    };
    let line = live::command_line(command, help, args, |flag, rest| {
        match flag {
            "--full" => full = true,
            // `--env` asserts what a send goes out with; `response` sends nothing, so it has none.
            "--env" if command == "send" => match rest.next() {
                Some(name) if !name.is_empty() => environment = Some(name.clone()),
                _ => return Err(needs_name()),
            },
            flag if command == "send" && flag.starts_with("--env=") => match &flag["--env=".len()..] {
                "" => return Err(needs_name()),
                name => environment = Some(name.to_string()),
            },
            "--wait" if command == "send" => wait = Some(seconds(rest.next().map(String::as_str))?),
            flag if command == "send" && flag.starts_with("--wait=") => {
                wait = Some(seconds(Some(&flag["--wait=".len()..]))?);
            }
            _ => return Ok(false),
        }
        Ok(true)
    });
    let line = match line {
        Ok(line) => line,
        Err(outcome) => return outcome,
    };
    let format = line.format;
    let address = match line.operands[..] {
        [written] => match RequestAddress::parse(written) {
            Ok(parsed) => parsed,
            Err(why) => return crate::usage_error(&format!("{command}: {why}")),
        },
        [] => return crate::usage_error(&format!("{command}: name the request: <file>#<request>")),
        [_, more, ..] => return crate::usage_error(&format!("{command}: takes one request, got {more} too")),
    };
    let mut args = address.args();
    args["full"] = json!(full);
    // An assertion, not a choice: the app refuses unless this environment is the selected one.
    if let Some(environment) = environment {
        args["env"] = json!(environment);
    }
    // The app keeps the time, and lets go of the send without cancelling it.
    if let Some(wait) = wait {
        args[WAIT_ARGUMENT] = json!(wait);
    }
    let sent = live::call(command, args);
    // The send went out and failed (a failed test, a script error): what came back is
    // still printed, then the reason.
    let failed = sent.as_ref().ok().and_then(|sent| sent["failed"].as_str().map(str::to_string));
    match (live::finish(sent, format, |sent| print(command, sent)), failed) {
        (Outcome::Clean, Some(reason)) => {
            if format == Format::Lines {
                eprintln!("httpdesk: {reason}");
            }
            Outcome::Errors
        }
        (outcome, _) => outcome,
    }
}

/// A send's result as lines: the request as sent (`>`), the response's status and
/// headers (`<`), its body, then the tests, the log and the warnings. `command` is
/// the one a body cut short is to be asked for again with (`--full`).
fn print(command: &str, sent: &Value) {
    let request = &sent["request"];
    if request.is_object() {
        println!("> {} {}", text(&request["method"]), text(&request["url"]));
        headers(">", &request["headers"]);
        request_body(command, request);
    }
    let response = &sent["response"];
    println!("< {} {}", response["status"], text(&response["statusText"]));
    headers("<", &response["headers"]);
    body(command, &response["body"]);

    let tests = sent["tests"].as_array().map(Vec::as_slice).unwrap_or_default();
    if !tests.is_empty() {
        let passed = tests.iter().filter(|test| test["passed"] == true).count();
        println!("tests: {passed} passed, {} failed", tests.len() - passed);
        for test in tests {
            match (test["passed"] == true, test["message"].as_str()) {
                (true, _) => println!("  passed: {}", text(&test["name"])),
                (false, Some(why)) => println!("  FAILED: {}: {why}", text(&test["name"])),
                (false, None) => println!("  FAILED: {}", text(&test["name"])),
            }
        }
    }
    let logs = sent["logs"].as_array().map(Vec::as_slice).unwrap_or_default();
    if !logs.is_empty() {
        println!("log:");
        for line in logs.iter().flat_map(|entry| text(entry).lines()) {
            println!("  {line}");
        }
    }
    for warning in sent["warnings"].as_array().map(Vec::as_slice).unwrap_or_default() {
        println!("warning: {}", text(warning));
    }
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

/// Each header (a `[name, value]` pair) on a line after `mark`.
fn headers(mark: &str, headers: &Value) {
    for header in headers.as_array().map(Vec::as_slice).unwrap_or_default() {
        println!("{mark} {}: {}", text(&header[0]), text(&header[1]));
    }
}

/// The request's body as echoed (a file that isn't text is one line naming it), each
/// line after `>`, with a note of how much of the echo isn't printed when it was cut,
/// and how many bytes the body sent was.
/// Nothing for a request without a body.
fn request_body(command: &str, request: &Value) {
    let Some(body) = request["body"].as_str().filter(|body| !body.is_empty()) else {
        return;
    };
    println!(">");
    for line in body.lines() {
        match line {
            "" => println!(">"),
            line => println!("> {line}"),
        }
    }
    let (size, more) = (request["bodySize"].as_u64().unwrap_or(0), request["bodyMore"].as_u64().unwrap_or(0));
    if more > 0 {
        // `more` counts what is printed (the echo), `size` what was sent: a file that isn't
        // text is echoed in one short line, so the two needn't add up.
        println!("> [{more} more bytes not printed ({size} bytes sent): `httpdesk {command} --full` prints them]");
    }
}

/// The response body after a blank line, with a note of what isn't printed: the rest
/// of a body cut short, or all of one that isn't text. Nothing for an empty body.
fn body(command: &str, body: &Value) {
    let (size, more) = (body["size"].as_u64().unwrap_or(0), body["more"].as_u64().unwrap_or(0));
    let Some(text) = body["text"].as_str() else {
        if size > 0 {
            println!();
            println!("[a body of {size} bytes that isn't text]");
        }
        return;
    };
    if text.is_empty() && more == 0 {
        return;
    }
    println!();
    println!("{}", text.strip_suffix('\n').unwrap_or(text));
    if more > 0 {
        println!("[{more} more bytes of {size}: `httpdesk {command} --full` prints the whole body]");
    }
}
