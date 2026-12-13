//! What `check` reports: one [`Finding`] per problem or Portability note, printed as a
//! line or as JSON.

use std::fmt;

use httpdesk_core::portability::{Construct, PortabilityMark, Support};
use httpdesk_core::references::ReferenceProblem;
use httpdesk_core::{Problem, ProblemCode};
use serde::{Deserialize, Serialize};

use crate::references::BrokenFile;

/// One problem or Portability note in one file, where an agent should go to fix it.
#[derive(Debug, Clone, Serialize)]
pub struct Finding {
    /// Relative to the working directory, `/`-separated.
    pub file: String,
    /// 1-based.
    pub line: usize,
    /// 1-based, in characters.
    pub column: usize,
    pub severity: Severity,
    pub code: Code,
    /// The editor a Portability note concerns; none for a problem.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub editor: Option<Editor>,
    pub message: String,
    /// The environments an Undefined variable or a Circular reference was found in,
    /// each of them named even when that is every one; none for a problem that doesn't
    /// depend on the environment, or for a folder that has no environment.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub environments: Vec<String>,
}

impl Finding {
    /// A finding about no editor and no environment.
    fn at(file: &str, line: usize, column: usize, severity: Severity, code: Code, message: String) -> Self {
        Finding {
            file: file.to_string(),
            line,
            column,
            severity,
            code,
            editor: None,
            message,
            environments: Vec::new(),
        }
    }

    pub fn new(file: &str, problem: Problem) -> Self {
        let Problem { line, column, severity, code, message } = problem;
        Finding::at(file, line, column, severity_of(severity), Code::Problem(code), message)
    }

    /// `problem` of the file shown as `file`, saying `message`, found in `environments`.
    pub fn reference(file: &str, problem: &ReferenceProblem, message: String, environments: Vec<String>) -> Self {
        let (severity, code) = (severity_of(problem.severity()), Code::Reference(problem.code()));
        Finding { environments, ..Finding::at(file, problem.line, problem.column, severity, code, message) }
    }

    /// The environment file `broken`, shown as `file`, which a checked request uses: an
    /// error, as a send that needs it fails.
    pub fn broken_environment_file(file: &str, broken: &BrokenFile) -> Self {
        let BrokenFile { line, column, why, invalid, .. } = broken;
        let what = if *invalid { "isn't a valid environment file" } else { "environment file can't be read" };
        let message = format!(
            "this {what} ({why}), so the requests that use it can't be sent and their variables aren't checked"
        );
        Finding::at(file, *line, *column, Severity::Error, Code::Environment("invalid-environment-file"), message)
    }

    /// The Portability note for `mark` in the file `file`, as the Problems panel lists it
    /// (its hover, on its line), when it concerns one of `editors`: a line only the other
    /// editor reads. Portable and HttpDesk-only lines have none.
    pub fn note(file: &str, mark: &PortabilityMark, editors: &[Editor]) -> Option<Self> {
        let editor = match mark.support {
            Support::JetbrainsOnly => Editor::Vscode,
            Support::VscodeOnly => Editor::Rider,
            Support::Portable | Support::HttpdeskOnly => return None,
        };
        let code = Code::Portability(mark.construct);
        // A mark is of a whole line: the panel places it on its line, with no column.
        editors.contains(&editor).then(|| Finding {
            editor: Some(editor),
            ..Finding::at(file, mark.line, 1, Severity::Note, code, mark.hover.to_string())
        })
    }
}

/// `file:line:col: severity code: message`; a note's severity names its editor
/// (`note[rider]`).
impl fmt::Display for Finding {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Finding { file, line, column, message, .. } = self;
        let editor = self.editor.map(|e| name(&e));
        let line = line_of(file, *line, *column, self.severity, editor.as_deref(), &name(&self.code), message);
        f.write_str(&line)
    }
}

/// A finding's line, `file:line:col: severity[editor] code: message`, from its parts as
/// JSON names them: `check`'s and `problems`' lines are made here.
pub fn line_of(
    file: &str,
    line: usize,
    column: usize,
    severity: Severity,
    editor: Option<&str>,
    code: &str,
    message: &str,
) -> String {
    let editor = editor.map(|e| format!("[{e}]")).unwrap_or_default();
    format!("{file}:{line}:{column}: {}{editor} {code}: {message}", name(&severity))
}

/// How much a finding matters (or a Problems panel entry, `problems`). Only errors change the exit code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
    /// A Portability note: the line behaves differently in another editor.
    Note,
}

/// The core's severity of a problem, as a finding's.
fn severity_of(severity: httpdesk_core::Severity) -> Severity {
    match severity {
        httpdesk_core::Severity::Error => Severity::Error,
        httpdesk_core::Severity::Warning => Severity::Warning,
    }
}

/// What a finding is: a problem's code, a reference problem's (`undefined-variable`),
/// or a Portability note's construct.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(untagged)]
pub enum Code {
    Problem(ProblemCode),
    Reference(&'static str),
    Portability(Construct),
    /// An environment file that can't be read (`invalid-environment-file`).
    Environment(&'static str),
}

/// An editor the user shares Request files with (Settings → Portability).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Editor {
    Rider,
    Vscode,
}

impl Editor {
    /// The editor `name` (`rider`, `vscode`) names.
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "rider" => Some(Editor::Rider),
            "vscode" => Some(Editor::Vscode),
            _ => None,
        }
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
