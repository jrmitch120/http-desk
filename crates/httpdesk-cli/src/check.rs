//! `httpdesk check [path…]`: what the Problems panel reports for those files, from
//! the core's own function for it ([`workspace::file_problems`]), so the two can't
//! differ.

use std::path::{Component, Path, PathBuf};

use httpdesk_core::{workspace, Severity};

use crate::report::Finding;
use crate::Outcome;

pub fn run(args: &[String]) -> Outcome {
    match check(args) {
        Ok(findings) => {
            for finding in &findings {
                println!("{finding}");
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

/// Every problem in the files `args` name, by file then line; or why they can't be
/// checked.
fn check(args: &[String]) -> Result<Vec<Finding>, String> {
    let cwd = std::env::current_dir()
        .and_then(|d| d.canonicalize())
        .map_err(|e| format!("can't read the working directory: {e}"))?;
    let mut findings = Vec::new();
    for file in request_files(&cwd, args)? {
        let text = std::fs::read_to_string(&file).map_err(|e| format!("can't read {}: {e}", file.display()))?;
        let shown = relative(&cwd, &file);
        findings.extend(workspace::file_problems(&file, &text).problems.into_iter().map(|p| Finding::new(&shown, p)));
    }
    findings.sort_by(|a, b| (&a.file, a.line, a.column).cmp(&(&b.file, b.line, b.column)));
    Ok(findings)
}

/// The Request files to check, as absolute paths, each once: those `paths` name and
/// every one under the folders they name, or the workspace's when there are none.
/// Folders are walked as the Explorer walks them, skipping the folders it ignores.
fn request_files(cwd: &Path, paths: &[String]) -> Result<Vec<PathBuf>, String> {
    if paths.is_empty() {
        return Ok(workspace::http_files(cwd));
    }
    let mut out = Vec::new();
    for arg in paths {
        let path = cwd.join(arg).canonicalize().map_err(|e| format!("can't read {arg}: {e}"))?;
        let found = if path.is_dir() { workspace::http_files(&path) } else { vec![path] };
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
