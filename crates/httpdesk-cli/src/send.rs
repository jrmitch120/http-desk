//! `httpdesk send`: a Terminal send (ADR-0016). The HttpDesk window this Terminal is
//! in sends the request as if the user had pressed Send, and answers with what
//! happened: the request as sent (masked as History masks it), the response, the
//! test results and the log.

use std::io::Write;

use httpdesk_core::live::WAIT_ARGUMENT;
use serde_json::{json, Value};

use crate::address::RequestAddress;
use crate::report::Format;
use crate::select::{self, Selector};
use crate::{live, Outcome};

const HELP: &str = concat!(
    "\
Usage: httpdesk send [--env <name>] [--wait <seconds>] [--full] [--json] [selector…] <file>#<request>

Sends a request from the HttpDesk window this Terminal is in, as if Send had been
pressed there: with the selected environment and the window's Session (its Global
variables, cookies and earlier responses), shown in the window like any send.

Name the request by its file, from this folder, and its `###` name or `# @name`:
  httpdesk send api/pets.http#Create pet

Prints when it was sent, with which environment and how long the response took
(`sent:`), the request as sent (`>` lines; Secrets, prompt answers and credential
headers masked, a file that isn't text as one line naming it and its size, the
first 4 KB of its body), the status and response headers (`<` lines), the first
4 KB of the body, the test results and what the scripts logged. A send that went out
and got no response prints the first two, then why.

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
                Stop waiting after <seconds> (a whole number from 1 to
                86400, a day) without
                cancelling the send. Pass less than the time limit of whatever runs
                this command (an agent's harness), so it is never killed mid-send
  --full        Print the whole body, and the whole body of the request as sent
  --json        Print one JSON object: request (method, url, headers, body: as
                printed, bodySize: bytes sent, bodyMore: bytes of it not printed),
                sentAt (UTC), environment (null for none), timeMs,
                response (status, statusText, headers, body: text, size, more),
                tests, logs, warnings, failed; with selectors, `selected` too.
                A refusal is an `error` with a `code` and a `message`, and for a
                send that went out and got no response `sent` (request, sentAt,
                environment); its code is send-failed then, or one of
                unsaved-edits, wrong-environment, already-sending, blocked,
                declined, cancelled, no-match.
                A Pending send is a `pending` with a `reason` (waiting-for-user, with
                the `dialog`: trust, production-confirmation, prompt-form or
                new-server-confirmation; or waiting-for-server) and a `message`
",
    crate::selectors_help!(),
    "
Exit status: 0 sent (an error status alone is still 0), 1 the send failed (a network
error, a response handler error, a failed test, a selector matching nothing), 2 a bad
command line, 3 HttpDesk isn't connected or isn't ready, 4 HttpDesk refused it or it was cancelled, 5 the wait
ran out (`--wait`) and the send carries on in the window.
"
);

pub fn run(args: &[String]) -> Outcome {
    call("send", HELP, args)
}

/// Runs live command `command` (`send`, or `response`, which answers in `send`'s
/// shape) on the request `args` name: its options are `--full`, `--json` and
/// `--wait`, and for `send` alone `--env`; its result is printed as `print` prints it, and a
/// `failed` result exits 1.
pub fn call(command: &str, help: &str, args: &[String]) -> Outcome {
    let mut full = false;
    let mut environment = None;
    let mut wait = None;
    let mut selectors = Vec::new();
    let needs_name = || "--env needs the name of an environment".to_string();
    let line = live::command_line(command, help, args, |flag, rest| {
        if let Some(selector) = Selector::read(flag, rest) {
            selectors.push(selector?);
            return Ok(true);
        }
        // An option's value follows it, or is written in it (`--wait=30`).
        let (name, inline) = live::option_parts(flag);
        let mut value = || inline.or_else(|| rest.next().map(String::as_str));
        match name {
            "--full" if inline.is_none() => full = true,
            // `--env` asserts what a send goes out with; `response` sends nothing, so it has none.
            "--env" if command == "send" => match value() {
                Some(name) if !name.is_empty() => environment = Some(name.to_string()),
                _ => return Err(needs_name()),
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
    // Selectors read the whole body, wherever in it their value is.
    args["full"] = json!(full || !selectors.is_empty());
    // An assertion, not a choice: the app refuses unless this environment is the selected one.
    if let Some(environment) = environment {
        args["env"] = json!(environment);
    }
    // The app keeps the time, and lets go of the command without cancelling the send.
    if let Some(wait) = wait {
        args[WAIT_ARGUMENT] = json!(wait);
    }
    let sent = live::call(command, args);
    if !selectors.is_empty() {
        return selected(command, &selectors, sent, format);
    }
    // It went out and got no response: what went out is printed, then why.
    if let (Some(went_out), Format::Lines) = (sent.as_ref().err().and_then(live::Failure::sent), format) {
        request(command, went_out, &mut std::io::stdout().lock());
    }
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

/// Ends a send or response run with `selectors`: only the values they select on
/// standard output, one line each in their order (`--json`: the reply with them as
/// `selected`), the rest of the report on standard error, and the exit it would have
/// had. A selector that selects nothing prints none of them and exits 1, `no-match`.
fn selected(command: &str, selectors: &[Selector], sent: Result<Value, live::Failure>, format: Format) -> Outcome {
    let sent = match sent {
        Ok(sent) => sent,
        Err(failure) => {
            if let (Some(went_out), Format::Lines) = (failure.sent(), format) {
                request(command, went_out, &mut std::io::stderr().lock());
            }
            return live::finish(Err(failure), format, |_| {});
        }
    };
    let failed = sent["failed"].as_str();
    let (lines, selected) = match select::apply(selectors, &sent) {
        Ok(selected) => selected,
        Err(missing) => {
            match format {
                Format::Json => {
                    let refusal = json!({ "error": { "code": "no-match", "message": missing.join(" ") } });
                    live::finish(Ok(refusal), format, |_| {});
                }
                Format::Lines => {
                    selected_from(&sent);
                    missing.iter().for_each(|why| eprintln!("httpdesk: {why}"));
                }
            }
            return Outcome::Errors;
        }
    };
    match format {
        Format::Json => {
            let mut sent = sent.clone();
            sent["selected"] = selected;
            live::finish(Ok(sent), format, |_| {});
        }
        Format::Lines => {
            lines.iter().for_each(|line| println!("{line}"));
            selected_from(&sent);
            if let Some(reason) = failed {
                eprintln!("httpdesk: {reason}");
            }
        }
    }
    if failed.is_some() {
        Outcome::Errors
    } else {
        Outcome::Clean
    }
}

/// What is said on standard error of the send `sent` that values were selected from:
/// its `sent:` line and its report.
fn selected_from(sent: &Value) {
    let mut out = std::io::stderr().lock();
    if let Some(line) = sent_line(sent) {
        let _ = writeln!(out, "{line}");
    }
    report(sent, &mut out);
}

/// When a send went out, with which environment, and how long its response took, on one
/// line. None from an app that doesn't say.
fn sent_line(sent: &Value) -> Option<String> {
    let at = sent["sentAt"].as_str()?;
    let environment = match sent["environment"].as_str() {
        Some(name) => format!("with environment {name}"),
        None => "with no environment".to_string(),
    };
    let time = sent["timeMs"].as_u64().map_or(String::new(), |ms| format!(", {ms} ms"));
    Some(format!("sent: {at} {environment}{time}"))
}

/// A send's result as lines: when and how it was sent and the request as sent
/// ([`request`]), the response's status and headers (`<`), its body, then the tests, the log and the warnings. `command` is
/// the one a body cut short is to be asked for again with (`--full`).
fn print(command: &str, sent: &Value) {
    let mut out = std::io::stdout().lock();
    request(command, sent, &mut out);
    let response = &sent["response"];
    println!("< {} {}", response["status"], text(&response["statusText"]));
    headers("<", &response["headers"], &mut out);
    body(command, &response["body"]);
    report(sent, &mut out);
}

/// What went out in a send, as lines to `out`: when and with which environment
/// ([`sent_line`]), and the request as sent (`>`).
fn request(command: &str, sent: &Value, out: &mut impl Write) {
    if let Some(line) = sent_line(sent) {
        let _ = writeln!(out, "{line}");
    }
    let request = &sent["request"];
    if request.is_object() {
        let _ = writeln!(out, "> {} {}", text(&request["method"]), text(&request["url"]));
        headers(">", &request["headers"], out);
        request_body(command, request, out);
    }
}

/// A send's test results, what its scripts logged and its warnings, as lines to `out`:
/// standard output after the response, standard error after selected values.
fn report(sent: &Value, out: &mut impl Write) {
    let mut line = |line: String| {
        let _ = writeln!(out, "{line}");
    };
    let tests = sent["tests"].as_array().map(Vec::as_slice).unwrap_or_default();
    if !tests.is_empty() {
        let passed = tests.iter().filter(|test| test["passed"] == true).count();
        line(format!("tests: {passed} passed, {} failed", tests.len() - passed));
        for test in tests {
            line(match (test["passed"] == true, test["message"].as_str()) {
                (true, _) => format!("  passed: {}", text(&test["name"])),
                (false, Some(why)) => format!("  FAILED: {}: {why}", text(&test["name"])),
                (false, None) => format!("  FAILED: {}", text(&test["name"])),
            });
        }
    }
    let logs = sent["logs"].as_array().map(Vec::as_slice).unwrap_or_default();
    if !logs.is_empty() {
        line("log:".to_string());
        for entry in logs.iter().flat_map(|entry| text(entry).lines()) {
            line(format!("  {entry}"));
        }
    }
    for warning in sent["warnings"].as_array().map(Vec::as_slice).unwrap_or_default() {
        line(format!("warning: {}", text(warning)));
    }
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

/// Each header (a `[name, value]` pair) on a line after `mark`.
fn headers(mark: &str, headers: &Value, out: &mut impl Write) {
    for header in headers.as_array().map(Vec::as_slice).unwrap_or_default() {
        let _ = writeln!(out, "{mark} {}: {}", text(&header[0]), text(&header[1]));
    }
}

/// The request's body as echoed (a file that isn't text is one line naming it), each
/// line after `>`, with a note of how much of the echo isn't printed when it was cut,
/// and how many bytes the body sent was.
/// Nothing for a request without a body.
fn request_body(command: &str, request: &Value, out: &mut impl Write) {
    let Some(body) = request["body"].as_str().filter(|body| !body.is_empty()) else {
        return;
    };
    let mut line = |line: String| {
        let _ = writeln!(out, "{line}");
    };
    line(">".to_string());
    for text in body.lines() {
        line(if text.is_empty() { ">".to_string() } else { format!("> {text}") });
    }
    let (size, more) = (request["bodySize"].as_u64().unwrap_or(0), request["bodyMore"].as_u64().unwrap_or(0));
    if more > 0 {
        // `more` counts what is printed (the echo), `size` what was sent: a file that isn't
        // text is echoed in one short line, so the two needn't add up.
        line(format!("> [{more} more bytes not printed ({size} bytes sent): `httpdesk {command} --full` prints them]"));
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
