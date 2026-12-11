//! How a live command names a request (ADR-0016): `<file>#<request>`, the file from
//! the folder the command runs in, the request by its `###` name or its `# @name`.
//! The app finds the request; here the two parts are only told apart and the file
//! made absolute, as the app takes paths.

use std::path::{Component, Path, PathBuf};

/// A request as a command names it.
#[derive(Debug, PartialEq, Eq)]
pub struct RequestAddress {
    /// The file's absolute path.
    pub file: PathBuf,
    /// The request's name in it.
    pub request: String,
}

impl RequestAddress {
    /// Reads `<file>#<request>`: the request's name is everything after the first `#`.
    /// Err says what is missing.
    pub fn parse(written: &str) -> Result<Self, String> {
        let (file, request) = written.split_once('#').unwrap_or((written, ""));
        if file.is_empty() {
            return Err(format!("{written} names no file: write <file>#<request>"));
        }
        if request.trim().is_empty() {
            return Err(format!("{written} names no request: write <file>#<request>"));
        }
        Ok(RequestAddress { file: absolute(Path::new(file)), request: request.trim().to_string() })
    }
}

/// `path` from the working directory, as an absolute path without `.` and `..`
/// (read as written: the file needn't exist, the app says if it doesn't).
pub fn absolute(path: &Path) -> PathBuf {
    let here = std::env::current_dir().map(|dir| dunce::canonicalize(&dir).unwrap_or(dir)).unwrap_or_default();
    let mut absolute = PathBuf::new();
    for part in here.join(path).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                absolute.pop();
            }
            part => absolute.push(part),
        }
    }
    absolute
}
