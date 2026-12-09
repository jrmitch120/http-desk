//! What `check` reports: one [`Finding`] per problem, printed as a line or as JSON.

use std::fmt;

use httpdesk_core::references::ReferenceProblem;
use httpdesk_core::{Problem, Severity};
use serde::Serialize;

/// One problem in one file, where an agent should go to fix it.
#[derive(Debug, Clone, Serialize)]
pub struct Finding {
    /// Relative to the working directory, `/`-separated.
    pub file: String,
    /// 1-based.
    pub line: usize,
    /// 1-based, in characters.
    pub column: usize,
    pub severity: Severity,
    /// The parser's problem code (`unknown-directive`), `missing-file`, or a reference
    /// problem's (`undefined-variable`).
    pub code: String,
    pub message: String,
    /// The environments an Undefined variable or a Circular reference was found in;
    /// none for a problem that is one in every environment.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub environments: Vec<String>,
}

impl Finding {
    pub fn new(file: &str, problem: Problem) -> Self {
        let Problem { line, column, severity, code, message } = problem;
        Finding { file: file.to_string(), line, column, severity, code: name(&code), message, environments: Vec::new() }
    }

    /// `problem` of the file shown as `file`, saying `message`, found in `environments`.
    pub fn reference(file: &str, problem: &ReferenceProblem, message: String, environments: Vec<String>) -> Self {
        Finding {
            file: file.to_string(),
            line: problem.line,
            column: problem.column,
            severity: problem.severity(),
            code: problem.code().to_string(),
            message,
            environments,
        }
    }
}

/// `file:line:col: severity code: message`.
impl fmt::Display for Finding {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Finding { file, line, column, message, .. } = self;
        write!(f, "{file}:{line}:{column}: {} {}: {message}", name(&self.severity), self.code)
    }
}

/// How findings are printed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Format {
    /// One line per finding (its `Display`).
    #[default]
    Lines,
    /// A JSON array of findings.
    Json,
}

/// Prints `findings` to standard output in `format`.
pub fn print(findings: &[Finding], format: Format) {
    match format {
        Format::Lines => findings.iter().for_each(|f| println!("{f}")),
        Format::Json => println!("{}", serde_json::to_string_pretty(findings).expect("findings serialize")),
    }
}

/// A value's name as the JSON output spells it (`error`, `missing-file`).
fn name(value: &impl Serialize) -> String {
    match serde_json::to_value(value) {
        Ok(serde_json::Value::String(s)) => s,
        _ => unreachable!("names serialize as strings"),
    }
}
