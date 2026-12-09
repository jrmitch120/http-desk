//! What the references of a Request file are flagged for, with no Session: its
//! Undefined variables, its Circular references and the `# @name`s two of its requests
//! share, each placed in the file's text ([`reference_problems`]). It is what
//! `httpdesk check` reports, for one environment at a time.
//!
//! The answers are the [`Resolver`]'s, asked as a send asks them
//! ([`crate::exec::resolve_sent`]), so only what a send would resolve counts. The page
//! finds the same in the editor with its own resolver (`src/lib/checks.ts`); the cases
//! in `tests/fixtures/reference-cases.json` hold the two together.
//!
//! A Session defines names a file alone doesn't. Here they count as defined whenever
//! they could be: a Global variable when some script stores that name ([`Outside::globals`]),
//! a Request variable when its `# @name` is in the file, a Prompt variable always. "Not
//! yet set" and "not yet sent" are never reported.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::exchange::NamedExchanges;
use crate::model::{HandlerPart, HttpFile, Request, ScriptSource, Severity, Variable};
use crate::script::{self, ScriptFiles};
use crate::vars::{references, Resolver};

/// What every request of a file can see besides what the file itself declares.
#[derive(Debug, Clone, Default)]
pub struct Outside {
    /// The environment the file's folder gets, over the shared variables
    /// ([`crate::env::variables`]): private values included, so a Secret is defined.
    pub environment: HashMap<String, String>,
    /// The names of the Global variables that count as defined (see the module):
    /// [`stored_globals`] of the file's workspace.
    pub globals: HashSet<String>,
    /// Where the file's script files are read from. A name a request's own pre-request
    /// script sets with a literal `request.variables.set("name", …)` is defined for
    /// that request. The default reads no file: only scripts written in the file count.
    pub scripts: ScriptFiles,
}

/// The names the scripts of the workspace at `root` store as Global variables: each
/// literal name ([`script::literal_names`]) given to `client.global.set` by a
/// pre-request script or a response handler of a Request file there, written in the
/// file or in a script file it names. Files that can't be read store nothing.
pub fn stored_globals(root: &Path) -> HashSet<String> {
    let mut out = HashSet::new();
    for path in crate::workspace::http_files(root) {
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        // Cheap for the many files with no script at all.
        if !text.contains("{%") && !text.contains(".js") {
            continue;
        }
        let files = ScriptFiles::new(Some(root), path.parent().unwrap_or(root));
        for request in &crate::parse(&text).requests {
            let handlers = request.response_handler_parts().into_iter().filter_map(|part| match part {
                HandlerPart::Script(source) => Some(source),
                HandlerPart::Redirect { .. } => None,
            });
            for source in request.pre_request_parts().into_iter().chain(handlers) {
                out.extend(names_set(source, &files, script::GLOBAL_SET));
            }
        }
    }
    out
}

/// The literal names the script `source` gives `function`; none when its file can't be read.
fn names_set(source: ScriptSource, files: &ScriptFiles, function: &str) -> Vec<String> {
    let text = match source {
        ScriptSource::Inline { source, .. } => source,
        ScriptSource::File { path } => files.read(&path).unwrap_or_default(),
    };
    script::literal_names(&text, function)
}

/// One thing a reference in a Request file is flagged for, where it is written.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ReferenceProblem {
    /// 1-based line in the file's text.
    pub line: usize,
    /// 1-based column, in characters (a leading byte order mark doesn't count).
    pub column: usize,
    pub kind: ReferenceProblemKind,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ReferenceProblemKind {
    /// An Undefined variable `name` a send would meet at this reference. `through` is
    /// the name written here when it isn't `name` itself: a defined variable whose
    /// value leads to it (`{{base}}` for `@base = https://{{host}}`).
    Undefined { name: String, through: Option<String> },
    /// A Circular reference a send would meet at this reference: the chain of names
    /// followed from the one written here to the one that repeats.
    Circular { chain: Vec<String> },
    /// The request's `# @name`, here, is also that of `others` other requests of the
    /// file, so Request variables read whichever of them was sent last.
    DuplicateName { name: String, others: usize },
}

impl ReferenceProblem {
    /// An Undefined variable and a Circular reference are left as written by a send,
    /// which is never what was meant; a shared `# @name` still sends.
    pub fn severity(&self) -> Severity {
        match self.kind {
            ReferenceProblemKind::Undefined { .. } | ReferenceProblemKind::Circular { .. } => Severity::Error,
            ReferenceProblemKind::DuplicateName { .. } => Severity::Warning,
        }
    }

    /// Its code, as `httpdesk check` prints it beside the parser's problem codes.
    pub fn code(&self) -> &'static str {
        match self.kind {
            ReferenceProblemKind::Undefined { .. } => "undefined-variable",
            ReferenceProblemKind::Circular { .. } => "circular-reference",
            ReferenceProblemKind::DuplicateName { .. } => "duplicate-name",
        }
    }

    /// What it says, as the page says it of the same reference.
    pub fn message(&self) -> String {
        match &self.kind {
            ReferenceProblemKind::Undefined { name, through: None } => format!("{{{{{name}}}}} is undefined"),
            ReferenceProblemKind::Undefined { name, through: Some(through) } => {
                format!("{{{{{name}}}}} is undefined, which {{{{{through}}}}} refers to")
            }
            ReferenceProblemKind::Circular { chain } => {
                format!("{{{{{}}}}} is a circular reference: {}", chain[0], chain.join(" → "))
            }
            ReferenceProblemKind::DuplicateName { name, others } => {
                let others =
                    if *others == 1 { "another request".to_string() } else { format!("{others} other requests") };
                format!("# @name {name} is also the name of {others} in this file")
            }
        }
    }
}

/// Every [`ReferenceProblem`] of `file` (as its text reads, each part verbatim), seen
/// with `outside`, by line then column.
///
/// An Undefined variable or a Circular reference is one a send of the request would
/// meet: in its URL, its active params and headers, its enabled auth and body, also
/// behind a defined name. It is placed at each reference of the request's block that
/// leads to it, comment and `#~` lines aside.
pub fn reference_problems(file: &HttpFile, outside: &Outside) -> Vec<ReferenceProblem> {
    let scope = FileScope::of(file, outside);
    let mut out = Vec::new();
    // The lines before the block being looked at.
    let mut before = newlines(file.header.raw.as_deref().unwrap_or(""));
    for request in &file.requests {
        before += newlines(&request.leading);
        let block = request.raw.as_deref().unwrap_or("");
        let found = scope.in_request(request, block);
        out.extend(found.into_iter().map(|(line, column, kind)| ReferenceProblem {
            line: before + line,
            column,
            kind,
        }));
        before += newlines(block);
    }
    out.sort();
    out
}

fn newlines(text: &str) -> usize {
    text.matches('\n').count()
}

/// What the requests of one file are resolved with.
struct FileScope<'a> {
    outside: &'a Outside,
    /// The file's variables: its header's, then each request's.
    variables: Vec<Variable>,
    /// The file's `# @name`s, none of them sent.
    exchanges: NamedExchanges,
    /// How many requests of the file have each `# @name`.
    named: HashMap<&'a str, usize>,
}

impl<'a> FileScope<'a> {
    fn of(file: &'a HttpFile, outside: &'a Outside) -> Self {
        let variables = file.header.variables.iter().chain(file.requests.iter().flat_map(|r| &r.variables));
        let exchanges = file.request_names().into_iter().map(|name| (name, None)).collect();
        let mut named = HashMap::new();
        for name in file.requests.iter().filter_map(Request::request_name) {
            *named.entry(name).or_insert(0) += 1;
        }
        FileScope { outside, variables: variables.cloned().collect(), exchanges, named }
    }

    /// A Resolver for `request` that has met nothing yet. Dynamic variables aren't
    /// generated, Prompt variables aren't answered and named requests aren't sent:
    /// none of those is an Undefined variable. Nor is a name its pre-request script sets.
    fn resolver(&self, request: &Request) -> Resolver {
        let pre_request = request.pre_request_parts().into_iter();
        let set = pre_request.flat_map(|source| names_set(source, &self.outside.scripts, script::REQUEST_VARIABLE_SET));
        Resolver::for_request(&self.outside.environment, &self.variables, &request.variables, None)
            .with_pre_request_variables(&set.map(|name| (name, String::new())).collect())
            .with_globals(self.outside.globals.iter().map(|name| (name.clone(), String::new())))
            .with_prompts(&request.prompts(), &HashMap::new())
            .with_request_variables(self.exchanges.clone())
            .previewing()
    }

    /// What `request`'s references are flagged for, each with its 1-based line in
    /// `block` (the request's text) and its column.
    fn in_request(&self, request: &Request, block: &str) -> Vec<(usize, usize, ReferenceProblemKind)> {
        let mut out = Vec::new();
        let lines = || block.split('\n').map(|line| line.strip_prefix('\u{feff}').unwrap_or(line)).enumerate();
        let column = |line: &str, byte: usize| line[..byte].chars().count() + 1;
        if let Some((name, others)) = request.request_name().and_then(|n| Some((n, self.others_named(n)?))) {
            for (i, line) in lines() {
                if let Some(at) = name_directive(line, name) {
                    let kind = ReferenceProblemKind::DuplicateName { name: name.to_string(), others };
                    out.push((i + 1, column(line, at), kind));
                }
            }
        }
        // Nothing to resolve without a reference (a file of a thousand requests is mostly so).
        if !block.contains("{{") {
            return out;
        }
        let sent = self.resolver(request);
        crate::exec::resolve_sent(request, &sent);
        let undefined: HashSet<String> = sent.undefined().into_iter().collect();
        let circular = sent.circular();
        if undefined.is_empty() && circular.is_empty() {
            return out;
        }
        for (i, line) in lines() {
            if is_comment(line) {
                continue;
            }
            for (range, name) in references(line) {
                let column = column(line, range.start);
                if undefined.contains(name) {
                    out.push((
                        i + 1,
                        column,
                        ReferenceProblemKind::Undefined { name: name.to_string(), through: None },
                    ));
                    continue;
                }
                // What a send meets behind this reference alone.
                let behind = self.resolver(request);
                behind.resolve(&line[range]);
                for met in behind.undefined().into_iter().filter(|met| undefined.contains(met)) {
                    let kind = ReferenceProblemKind::Undefined { name: met, through: Some(name.to_string()) };
                    out.push((i + 1, column, kind));
                }
                for chain in behind.circular().into_iter().filter(|chain| circular.contains(chain)) {
                    out.push((i + 1, column, ReferenceProblemKind::Circular { chain }));
                }
            }
        }
        out
    }

    /// How many other requests of the file are named `name`, when any is.
    fn others_named(&self, name: &str) -> Option<usize> {
        self.named.get(name).map(|count| count - 1).filter(|others| *others > 0)
    }
}

/// Where the `@name` of `line` starts (in bytes), when the line is a `# @name` naming `name`.
fn name_directive(line: &str, name: &str) -> Option<usize> {
    let comment = line.trim_start();
    let directive = comment.strip_prefix('#').or_else(|| comment.strip_prefix("//"))?.trim_start();
    let named = directive.strip_prefix("@name")?;
    (named.starts_with(char::is_whitespace) && named.trim() == name).then(|| line.len() - directive.len())
}

/// A comment or a `#~` line, which isn't sent.
fn is_comment(line: &str) -> bool {
    let line = line.trim_start();
    line.starts_with('#') || line.starts_with("//")
}
