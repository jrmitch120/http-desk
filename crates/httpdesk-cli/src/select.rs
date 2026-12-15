//! Selectors on `send` and `response` (`--jsonpath`, `--header`, `--status`): the
//! values to print in place of the whole send. The CLI applies them to the reply,
//! the whole body asked for; JSONPath is the core's, as Request variables read it.

use httpdesk_core::json_filter::{self, JsonDocument};
use serde_json::{json, Value};

/// The selectors' part of `send --help` and `response --help`, which take them alike.
#[macro_export]
macro_rules! selectors_help {
    () => {
        "
Selectors print only the values asked for, one line each in the order given, read
from the whole body; repeat them and mix them:
  --jsonpath <path>  The value JSONPath <path> matches in a JSON body, in the syntax
                     of Request variables' {{name.response.body.$.path}}. A string
                     prints without quotes; a number, true, false, null, an object or
                     an array as compact JSON; several matches as one JSON array
  --header <name>    The response header <name>, in any letter case; a repeated one's
                     values joined with `, `
  --status           The status code
With selectors, the `>` and `<` lines and the body aren't printed, the test results
and the log go to standard error, and the exit status is as without them. A selector
that matches nothing (a header that isn't there, --jsonpath on a body that isn't
JSON) prints no value, says which on standard error and exits 1, code no-match.
With --json, `selected` holds each selector and its value.
"
    };
}

/// One value to print, as written on the command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Selector {
    JsonPath(String),
    Header(String),
    Status,
}

impl Selector {
    /// The selector `flag` names, taking its value from `inline` (`--header=Location`)
    /// or else from `rest`. `None` when `flag` isn't a selector; `Err` a usage error.
    pub fn read<'a>(flag: &'a str, rest: &mut std::slice::Iter<'a, String>) -> Option<Result<Selector, String>> {
        let (name, inline) = match flag.split_once('=') {
            Some((name, value)) => (name, Some(value)),
            None => (flag, None),
        };
        let mut value = |what: &str| match inline.or_else(|| rest.next().map(String::as_str)) {
            Some(value) if !value.trim().is_empty() => Ok(value.to_string()),
            _ => Err(format!("{name} needs {what}")),
        };
        Some(match name {
            "--status" if inline.is_none() => Ok(Selector::Status),
            "--header" => value("the name of a response header").map(Selector::Header),
            "--jsonpath" => value("a JSONPath, such as `$.id`").and_then(|path| {
                json_filter::check_path(&path).map_err(|why| format!("--jsonpath {path}: {why}"))?;
                Ok(Selector::JsonPath(path))
            }),
            _ => return None,
        })
    }

    /// The selector as written, for a message naming it.
    fn written(&self) -> String {
        match self {
            Selector::JsonPath(path) => format!("--jsonpath {path}"),
            Selector::Header(name) => format!("--header {name}"),
            Selector::Status => "--status".to_string(),
        }
    }

    /// The selector as `--json`'s `selected` names it, without its value.
    fn entry(&self) -> Value {
        match self {
            Selector::JsonPath(path) => json!({ "selector": "jsonpath", "path": path }),
            Selector::Header(name) => json!({ "selector": "header", "name": name }),
            Selector::Status => json!({ "selector": "status" }),
        }
    }

    /// What this selects from the `response` of a send's reply, as its line and as JSON,
    /// or why it selects nothing.
    fn select(&self, response: &Value) -> Result<Selected, String> {
        match self {
            Selector::Status => {
                let status = response["status"].clone();
                Ok(Selected { line: status.to_string(), value: status })
            }
            Selector::Header(name) => {
                let headers = response["headers"].as_array().map(Vec::as_slice).unwrap_or_default();
                // Matched in any case; a repeated header's values joined, as Request variables join them.
                let values: Vec<&str> = headers
                    .iter()
                    .filter(|header| header[0].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name)))
                    .filter_map(|header| header[1].as_str())
                    .collect();
                if values.is_empty() {
                    return Err(format!("{}: the response has no {name} header", self.written()));
                }
                let value = values.join(", ");
                Ok(Selected { line: value.clone(), value: Value::String(value) })
            }
            Selector::JsonPath(path) => {
                let Some(text) = response["body"]["text"].as_str() else {
                    return Err(format!("{}: the response body isn't text, so it isn't JSON", self.written()));
                };
                let not_json = |why: String| format!("{}: the response body isn't JSON ({why})", self.written());
                let document = JsonDocument::parse(text).map_err(|e| not_json(e.to_string()))?;
                let matches = document.matches(path).map_err(|e| format!("{}: {e}", self.written()))?;
                // Several matches are one array.
                let json = match &matches[..] {
                    [] => return Err(format!("{}: matches nothing in the response body", self.written())),
                    [one] => one.clone(),
                    several => format!("[{}]", several.join(",")),
                };
                let value: Value = serde_json::from_str(&json).map_err(|e| format!("{}: {e}", self.written()))?;
                // A string prints as its contents, anything else as its JSON as the body wrote it.
                let line = value.as_str().map_or(json, str::to_string);
                Ok(Selected { line, value })
            }
        }
    }
}

struct Selected {
    /// As its line prints it.
    line: String,
    /// As `--json` gives it.
    value: Value,
}

/// What `selectors` select from a send's reply `sent`: each one's line, and `selected`
/// for `--json`; or, when any selects nothing, why each of those doesn't.
pub fn apply(selectors: &[Selector], sent: &Value) -> Result<(Vec<String>, Value), Vec<String>> {
    let (mut lines, mut selected, mut missing) = (Vec::new(), Vec::new(), Vec::new());
    for selector in selectors {
        match selector.select(&sent["response"]) {
            Ok(Selected { line, value }) => {
                lines.push(line);
                let mut entry = selector.entry();
                entry["value"] = value;
                selected.push(entry);
            }
            Err(why) => missing.push(why),
        }
    }
    if missing.is_empty() {
        Ok((lines, Value::Array(selected)))
    } else {
        Err(missing)
    }
}
