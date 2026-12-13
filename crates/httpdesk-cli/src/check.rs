//! `httpdesk check [path…]`: what the Problems panel reports for those files, from
//! the core's own function for it ([`workspace::file_problems`]), so the two can't
//! differ. Read-only: it never writes a file.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use httpdesk_core::references::{ReferenceProblem, ReferenceProblemKind};
use httpdesk_core::{workspace, HttpFile};

use crate::app_settings::AppSettings;
use crate::references::{BrokenFile, Workspace, Workspaces};
use crate::report::{self, Editor, Finding, Format, Severity};
use crate::Outcome;

const HELP: &str = "\
Usage: httpdesk check [--json] [--env <name>] [--portability <editors>] [path…]

Reports what HttpDesk's Problems panel shows: parse problems, missing body files,
Undefined variables, Circular references, duplicate `# @name`s and Portability notes.
With no path it checks the workspace you're in; with paths, those Request files and
every Request file under those folders, skipping the folders the Explorer ignores. It
never changes a file. The workspace is the nearest folder above you that HttpDesk has
opened, else the Git repository you're in, else the folder you're in: environment
files are looked for up to its root, so where in it you run `check` doesn't matter.

Each request's variables are resolved with every environment its folder has, one at a
time, as a send in that folder does (a folder's own environment files, then its
parents', each environment from the nearest folder that defines it). A variable that
some of them don't define is reported once, naming them: `{{host}} is undefined in
environment staging`, or `in every environment`. Nothing has been sent here, so a name
a script stores with client.global.set(\"name\", …) counts as defined, and so does
{{name.response…}} when the file has `# @name name`. An environment file that isn't
valid JSON is an error, `invalid-environment-file`, reported once at its own line and
column; the requests that use it can't be sent, so their variables aren't checked.

Each problem is one line, `file:line:col: severity code: message`, paths relative
to the working directory, ordered by file then line. A Portability note (a line that
behaves differently in Rider or VS Code) has the severity `note` and names its
editor: `file:line:col: note[rider] code: message`. In a Terminal in HttpDesk, the
last line names `httpdesk send`, which tries a request from its window (not with
--json).

Options:
  --json                    The same problems as a JSON array of objects
                            (file, line, column, severity, code, message;
                            a note's editor too, and the environments an
                            Undefined variable or Circular reference is in)
  --env <name>              Resolve variables with this environment only,
                            not with every one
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
    /// The one environment to resolve references with (`--env`); none for every one.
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

/// The line `check` ends with in a Terminal whose HttpDesk answers, so an agent finds
/// the next step without knowing the app can be driven.
const SEND_HINT: &str = "HttpDesk is connected: try a request from its window with \
`httpdesk send <file>#<request>` (see \"Using the open app\" in `httpdesk guide`).";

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
            if options.format == Format::Lines && crate::live::Connection::open().is_ok() {
                println!("{SEND_HINT}");
            }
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
/// by file then line; or why they can't be checked. Their references are resolved
/// with `environment`, or with every environment there is when it is none. `settings`
/// are the app's.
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
        let known = workspaces.environment_names(&files)?;
        // One in an environment file that can't be read isn't known not to exist.
        if known.complete && !known.names.iter().any(|name| name == environment) {
            return Err(match known.names.as_slice() {
                [] => format!("no environment {environment}: this workspace defines no environments"),
                names => format!("no environment {environment}: the environments here are {}", names.join(", ")),
            });
        }
    }
    // Each file's findings, by where the file is; an environment file that can't be
    // read is listed once, among them, when a checked request uses it.
    let mut by_file: Vec<(PathBuf, Vec<Finding>)> = Vec::new();
    let mut broken: BTreeMap<PathBuf, BrokenFile> = BTreeMap::new();
    for file in files {
        let shown = relative(&cwd, &file);
        let text = std::fs::read_to_string(&file).map_err(|e| format!("can't read {shown}: {e}"))?;
        let found = workspace::file_problems(&file, &text);
        let mut in_file: Vec<Finding> = found.problems.into_iter().map(|p| Finding::new(&shown, p)).collect();
        // Read only when it has a reference or a `# @name`.
        if let Some(parsed) = &found.file {
            let workspace = workspaces.workspace(&workspaces.root_of(&file))?;
            match reference_findings(workspace, &file, &shown, parsed, environment) {
                Ok(references) => in_file.extend(references),
                Err(unread) => {
                    broken.entry(unread.path.clone()).or_insert(unread);
                }
            }
            // Stable: on one place, what the parser found comes first.
            in_file.sort_by_key(|f| (f.line, f.column));
        }
        in_file.extend(found.portability.iter().filter_map(|m| Finding::note(&shown, m, editors)));
        // Stable: on one line, problems before notes, as the Problems panel lists them.
        in_file.sort_by_key(|f| f.line);
        by_file.push((file, in_file));
    }
    by_file.extend(broken.into_iter().map(|(path, unread)| {
        let finding = Finding::broken_environment_file(&relative(&cwd, &path), &unread);
        (path, vec![finding])
    }));
    by_file.sort_by(|(a, _), (b, _)| a.cmp(b));
    Ok(by_file.into_iter().flat_map(|(_, findings)| findings).collect())
}

/// What the references of `parsed` (the Request file at `file`, shown as `shown`) are
/// flagged for: with the environment `asked` for selected, else with each environment
/// its folder gets in turn (with none when it gets none), a problem found with several
/// of them reported once. Or the environment file it would be sent with that can't be
/// read.
fn reference_findings(
    workspace: &mut Workspace,
    file: &Path,
    shown: &str,
    parsed: &HttpFile,
    asked: Option<&str>,
) -> Result<Vec<Finding>, BrokenFile> {
    let dir = file.parent().unwrap_or(file);
    let defined: Vec<String> = workspace.environments_of(dir)?.environments.iter().map(|e| e.name.clone()).collect();
    let checked: Vec<Option<&str>> = match asked {
        // A send with an environment the folder doesn't get goes with none (ADR-0004).
        Some(asked) => vec![defined.iter().any(|name| name == asked).then_some(asked)],
        None if defined.is_empty() => vec![None],
        None => defined.iter().map(|name| Some(name.as_str())).collect(),
    };
    // Each problem, in the file's order, with the environments it was found with.
    let mut found: BTreeMap<ReferenceProblem, Vec<String>> = BTreeMap::new();
    for environment in &checked {
        for problem in workspace.reference_problems(file, parsed, *environment)? {
            found.entry(problem).or_default().extend(environment.map(str::to_string));
        }
    }
    let scope = match asked {
        Some(asked) if checked == [None] => Scope::Missing(asked),
        Some(_) => Scope::One,
        None => Scope::Every(defined.len()),
    };
    Ok(found.iter().map(|(problem, environments)| reference_finding(shown, problem, environments, &scope)).collect())
}

/// What a file's references were checked with.
enum Scope<'a> {
    /// The environment `--env` names.
    One,
    /// No environment: the file's folder doesn't get the one `--env` names.
    Missing(&'a str),
    /// Every environment the file's folder gets, this many.
    Every(usize),
}

/// `problem` as `check` reports it, found with `environments` out of `scope`. One that
/// depends on the environment names those it is in, unless that is every one of several.
fn reference_finding(shown: &str, problem: &ReferenceProblem, environments: &[String], scope: &Scope) -> Finding {
    let message = problem.message();
    if matches!(problem.kind, ReferenceProblemKind::DuplicateName { .. }) {
        return Finding::reference(shown, problem, message, Vec::new());
    }
    let message = match (scope, environments) {
        (Scope::Missing(asked), _) => {
            format!("{message} with no environment: this folder has no environment {asked}")
        }
        // A folder that gets no environment.
        (_, []) => message,
        (_, [only]) => format!("{message} in environment {only}"),
        (Scope::Every(defined), all) if all.len() == *defined => format!("{message} in every environment"),
        (_, several) => format!("{message} in environments {}", several.join(", ")),
    };
    Finding::reference(shown, problem, message, environments.to_vec())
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
        crate::add_new(&mut out, found);
    }
    Ok(out)
}

/// `to` as seen from the folder `from` (both absolute), `/`-separated.
pub fn relative(from: &Path, to: &Path) -> String {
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
