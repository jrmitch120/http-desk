//! How a live command names a request, a file and a path: `<file>#<request>`, the
//! file from the folder the command runs in and the request by its `###` name or its
//! `# @name`. The app is sent absolute paths and answers with them; what is printed
//! names them from the working directory again. The page finds the request
//! (src/lib/terminalAddress.svelte.ts): a missing or ambiguous one is its refusal.

use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

/// A request as a command line names it: `<file>#<request>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestAddress {
    /// The Request file, absolute.
    pub file: PathBuf,
    /// The request's `###` name or `# @name`.
    pub request: String,
}

impl RequestAddress {
    /// Reads `<file>#<request>`, split at its first `#` (a request's name may hold one).
    /// The error says what was wrong, for a usage error.
    pub fn parse(arg: &str) -> Result<Self, String> {
        let Some((file, request)) = arg.split_once('#') else {
            return Err(format!("{arg} names no request: write <file>#<request>"));
        };
        if file.is_empty() {
            return Err(format!("{arg} names no file: write <file>#<request>"));
        }
        if request.trim().is_empty() {
            return Err(format!("{arg} names no request: write <file>#<request>"));
        }
        Ok(RequestAddress { file: absolute(file), request: request.trim().to_string() })
    }

    /// The command arguments that name the request: `{ "file", "request" }`. A command
    /// with more arguments adds them to this object.
    pub fn args(&self) -> Value {
        json!({ "file": self.file, "request": self.request })
    }
}

/// The working directory as paths the app gives are compared with it: its real path
/// (symbolic links resolved) when it has one. None when it can't be read.
pub fn here() -> Option<PathBuf> {
    let dir = std::env::current_dir().ok()?;
    Some(dunce::canonicalize(&dir).unwrap_or(dir))
}

/// `path` (from the working directory, or absolute) as an absolute path: the real one
/// when it exists, else the working directory joined to it with `.` and `..` worked
/// out and the real path of the nearest folder on its way that exists in front. So a
/// file that isn't there yet is written as one that is would be, through symbolic
/// links and, on Windows, in the letter case on disk (#349), and the app can tell
/// whether it is in the workspace.
pub fn absolute(path: &str) -> PathBuf {
    let joined = here().unwrap_or_default().join(path);
    if let Ok(real) = dunce::canonicalize(&joined) {
        return real;
    }
    let mut out = PathBuf::new();
    for part in joined.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    let mut missing = Vec::new();
    let mut folder = out.as_path();
    while let (Some(parent), Some(name)) = (folder.parent(), folder.file_name()) {
        missing.push(name);
        folder = parent;
        if let Ok(real) = dunce::canonicalize(folder) {
            return missing.iter().rev().fold(real, |path, name| path.join(name));
        }
    }
    out
}

/// `path` (absolute, as the app gives it) from the working directory when it is in it,
/// else as it is.
pub fn from_here(path: &Path) -> String {
    let here = here();
    let shown = here.as_deref().and_then(|here| path.strip_prefix(here).ok()).unwrap_or(path);
    shown.display().to_string()
}

/// A request the app named (`{ "file", "request" }`) as a command line names it:
/// `<file>#<request>`, the file from the working directory.
pub fn shown(request: &Value) -> String {
    let file = from_here(Path::new(request["file"].as_str().unwrap_or_default()));
    format!("{file}#{}", request["request"].as_str().unwrap_or_default())
}
