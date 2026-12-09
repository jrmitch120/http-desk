//! `httpdesk check [path…]`: what the Problems panel reports for those files, from
//! the core's own function for it ([`workspace::file_problems`]), so the two can't
//! differ. Read-only: it never writes a file.

use std::path::{Component, Path, PathBuf};

use httpdesk_core::references::{ReferenceProblem, ReferenceProblemKind};
use httpdesk_core::{workspace, HttpFile};

use crate::app_settings::AppSettings;
use crate::references::Workspaces;
use crate::report::{self, Editor, Finding, Format, Severity};
use crate::Outcome;

const HELP: &str = "\
Usage: httpdesk check [--json] [--env <name>] [--portability <editors>] [path…]

Reports what HttpDesk's Problems panel shows: parse problems, missing body files and
Portability notes; with --env, Undefined variables, Circular references and duplicate
`# @name`s too. With no path it checks the workspace you're in; with paths, those
Request files and every Request file under those folders, skipping the folders the
Explorer ignores. It never changes a file.

Each problem is one line, `file:line:col: severity code: message`, paths relative
to the working directory, ordered by file then line. A Portability note (a line that
behaves differently in Rider or VS Code) has the severity `note` and names its
editor: `file:line:col: note[rider] code: message`.

Options:
  --json                    The same problems as a JSON array of objects
                            (file, line, column, severity, code, message;
                            a note's editor too, and the environments an
                            Undefined variable or Circular reference is in)
  --env <name>              Resolve each request's variables with this
                            environment, as a send in its folder does, and
                            report the ones nothing defines. Nothing has been
                            sent here, so a name a script stores with
                            client.global.set(\"name\", …) counts as defined, and
                            so does {{name.response…}} when the file has
                            `# @name name`
  --portability <editors>   The editors whose notes to list: rider, vscode or both
                            (comma-separated), or none. Without it, the editors
                            turned on in HttpDesk's Settings → Portability
  --help                    This text

Exit codes: 0 no errors (warnings and notes allowed), 1 at least one error,
2 a bad invocation (an environment no folder defines, say) or a path that
can't be read.
";

/// What a `check` command line asks for.
#[derive(Debug, Default)]
struct Options {
    /// The files and folders to check, as given; none for the workspace.
    paths: Vec<String>,
    /// The environment to resolve references with (`--env`).
    environment: Option<String>,
    format: Format,
    /// The editors whose Portability notes to list, from `--portability`; none to
    /// use the app's settings.
    portability: Option<Vec<Editor>>,
    help: bool,
}

impl Options {
    fn parse(args: &[String]) -> Result<Self, String> {
        let mut options = Options::default();
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--json" => options.format = Format::Json,
                "--portability" => {
                    let list = args.next().ok_or("--portability needs a list of editors")?;
                    options.portability = Some(editors(list)?);
                }
                "--help" | "-h" => options.help = true,
                "--env" => match args.next() {
                    Some(name) => options.environment = Some(name.clone()),
                    None => return Err("--env needs the name of an environment".to_string()),
                },
                flag if flag.starts_with("--env=") => options.environment = Some(flag["--env=".len()..].to_string()),
                // Everything after `--` is a path, even one that starts with `-`.
                "--" => options.paths.extend(args.by_ref().cloned()),
                flag if flag.starts_with('-') && flag != "-" => return Err(format!("unknown option {flag}")),
                path => options.paths.push(path.to_string()),
            }
        }
        Ok(options)
    }
}

/// The editors `--portability`'s `list` names: `rider`, `vscode` or both, comma-separated,
/// or `none`.
fn editors(list: &str) -> Result<Vec<Editor>, String> {
    if list == "none" {
        return Ok(Vec::new());
    }
    list.split(',')
        .map(|name| {
            Editor::named(name).ok_or_else(|| {
                format!("--portability takes rider, vscode or both (comma-separated), or none, not {list}")
            })
        })
        .collect()
}

pub fn run(args: &[String]) -> Outcome {
    let options = match Options::parse(args) {
        Ok(options) => options,
        Err(message) => return crate::usage_error(&format!("check: {message}")),
    };
    if options.help {
        print!("{HELP}");
        return Outcome::Clean;
    }
    let settings = AppSettings::read();
    let editors = options.portability.unwrap_or_else(|| settings.portability_editors.on());
    match check(&options.paths, &editors, options.environment.as_deref(), settings) {
        Ok(findings) => {
            report::print(&findings, options.format);
            if findings.iter().any(|f| f.severity == Severity::Error) {
                Outcome::Errors
            } else {
                Outcome::Clean
            }
        }
        Err(message) => {
            eprintln!("httpdesk check: {message}");
            Outcome::Usage
        }
    }
}

/// Every problem in the files `paths` name, and every Portability note for `editors`,
/// by file then line; or why they can't be checked. With `environment`, their
/// references are resolved with it too. `settings` are the app's.
fn check(
    paths: &[String],
    editors: &[Editor],
    environment: Option<&str>,
    settings: AppSettings,
) -> Result<Vec<Finding>, String> {
    let cwd = std::env::current_dir()
        .and_then(dunce::canonicalize)
        .map_err(|e| format!("can't read the working directory: {e}"))?;
    let mut workspaces = Workspaces::new(&cwd, settings);
    let mut files = request_files(&workspaces.current_root(), &cwd, paths)?;
    // By where the files are, not by how they're shown (`../a.http` and `b.http`).
    files.sort();
    if let Some(environment) = environment {
        let names = workspaces.environment_names(&files)?;
        if !names.iter().any(|name| name == environment) {
            return Err(match names.as_slice() {
                [] => format!("no environment {environment}: this workspace defines no environments"),
                names => format!("no environment {environment}: the environments here are {}", names.join(", ")),
            });
        }
    }
    let mut findings = Vec::new();
    for file in files {
        let shown = relative(&cwd, &file);
        let text = std::fs::read_to_string(&file).map_err(|e| format!("can't read {shown}: {e}"))?;
        let found = workspace::file_problems(&file, &text);
        let mut in_file: Vec<Finding> = found.problems.into_iter().map(|p| Finding::new(&shown, p)).collect();
        // Read only when it has a reference or a `# @name`.
        if let (Some(environment), Some(read)) = (environment, &found.file) {
            in_file.extend(reference_findings(&mut workspaces, &file, &shown, read, environment)?);
            // Stable: on one place, what the parser found comes first.
            in_file.sort_by_key(|f| (f.line, f.column));
        }
        in_file.extend(found.portability.iter().filter_map(|m| Finding::note(&shown, m, editors)));
        // Stable: on one line, problems before notes, as the Problems panel lists them.
        in_file.sort_by_key(|f| f.line);
        findings.extend(in_file);
    }
    Ok(findings)
}

/// What the references of `read` (the Request file at `file`, shown as `shown`) are
/// flagged for with `environment` selected, as its folder gets it.
fn reference_findings(
    workspaces: &mut Workspaces,
    file: &Path,
    shown: &str,
    read: &HttpFile,
    environment: &str,
) -> Result<Vec<Finding>, String> {
    let dir = file.parent().unwrap_or(file);
    let workspace = workspaces.at(&workspaces.root_of(file))?;
    let defined = workspace.defines(dir, environment)?;
    let problems = workspace.reference_problems(file, read, Some(environment))?;
    Ok(problems.iter().map(|p| reference_finding(shown, p, environment, defined)).collect())
}

/// `problem` as `check` reports it. One that depends on the environment names
/// `environment`, the one it was found with; `defined` is whether the file's folder
/// gets that environment at all (a send there goes without one otherwise: ADR-0004).
fn reference_finding(shown: &str, problem: &ReferenceProblem, environment: &str, defined: bool) -> Finding {
    let message = problem.message();
    match problem.kind {
        ReferenceProblemKind::DuplicateName { .. } => Finding::reference(shown, problem, message, Vec::new()),
        _ if defined => Finding::reference(
            shown,
            problem,
            format!("{message} in environment {environment}"),
            vec![environment.to_string()],
        ),
        _ => Finding::reference(
            shown,
            problem,
            format!("{message} with no environment: this folder has no environment {environment}"),
            Vec::new(),
        ),
    }
}

/// The Request files to check, as absolute paths, each once: those `paths` name and
/// every one under the folders they name, or every one in the workspace the working
/// directory `cwd` is in (`current_root`) when there are none. Folders are walked as
/// the Explorer walks them, skipping the folders it ignores.
fn request_files(current_root: &Path, cwd: &Path, paths: &[String]) -> Result<Vec<PathBuf>, String> {
    if paths.is_empty() {
        return Ok(workspace::http_files(current_root));
    }
    let mut out = Vec::new();
    for arg in paths {
        let path = dunce::canonicalize(cwd.join(arg)).map_err(|e| format!("can't read {arg}: {e}"))?;
        let found = if path.is_dir() {
            workspace::http_files(&path)
        } else if workspace::is_http_file(&path) {
            vec![path]
        } else {
            return Err(format!("{arg} isn't a Request file (.http or .rest)"));
        };
        for file in found {
            if !out.contains(&file) {
                out.push(file);
            }
        }
    }
    Ok(out)
}

/// `to` as seen from the folder `from` (both absolute), `/`-separated.
fn relative(from: &Path, to: &Path) -> String {
    let from: Vec<Component> = from.components().collect();
    let to: Vec<Component> = to.components().collect();
    let shared = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    if shared == 0 {
        // Another drive: no relative path leads there.
        return to.iter().collect::<PathBuf>().to_string_lossy().replace('\\', "/");
    }
    let up = from[shared..].iter().map(|_| "..".to_string());
    let down = to[shared..].iter().map(|c| c.as_os_str().to_string_lossy().into_owned());
    up.chain(down).collect::<Vec<_>>().join("/")
}
