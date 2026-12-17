//! Agent instructions (ADR-0017): a short marked block, written only when the user
//! asks (File → Add Agent Instructions…), into the workspace folder's `AGENTS.md`,
//! telling agents to run `httpdesk guide` and `httpdesk check`. Where Claude Code
//! would read a `CLAUDE.md` instead, the workspace folder's `CLAUDE.md` imports
//! `AGENTS.md`.
//!
//! [`plan`] says what would be written and the page's dialog shows it;
//! [`apply`] writes it only if the disk still gives that same plan, so the
//! dialog and the write can't disagree. Nothing is written outside the
//! workspace folder.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::CmdResult;

/// What the block tells agents. The one copy: the File menu command and any
/// later route to Agent instructions write this text.
pub const TEXT: &str = "This folder is an HttpDesk collection. Before editing `.http`, `.rest` or `http-client*.env.json` files, run `httpdesk guide` and follow it; run `httpdesk check` before you finish. `httpdesk` is on PATH in HttpDesk's Terminals; elsewhere, ask the user where HttpDesk's `httpdesk` program is.";

/// The lines that open and close a block HttpDesk wrote.
const OPEN: &str = "<!-- httpdesk -->";
const CLOSE: &str = "<!-- /httpdesk -->";

/// The import that makes Claude Code read `AGENTS.md` from a `CLAUDE.md`.
const IMPORT: &str = "@AGENTS.md";

/// The files that make Claude Code read `CLAUDE.md` rather than `AGENTS.md`, in a
/// folder or any folder above it.
const CLAUDE_FILES: [&str; 3] = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"];

/// What Add Agent Instructions… would do: each file it creates or changes, in order.
/// Empty when the workspace folder already has them as they are now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Plan {
    files: Vec<FileChange>,
    /// The Agent instructions text ([`TEXT`]), whatever there is to write: Ask agent
    /// starts a prompt with it in a workspace without them (ADR-0018).
    instructions: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileChange {
    path: PathBuf,
    change: Change,
    /// The text it adds (or puts in place of an older block), with `\n` line endings.
    text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Change {
    /// A new file holding only `text`.
    Create,
    /// `text` added at the end of the file.
    Add,
    /// An older block of HttpDesk's replaced by `text`.
    Replace,
}

/// A change with the file's whole new content.
struct Prepared {
    change: FileChange,
    content: String,
}

/// What Add Agent Instructions… would write in workspace folder `root`.
pub fn plan(root: &Path) -> CmdResult<Plan> {
    Ok(plan_of(&prepare(root)?))
}

/// Writes the Agent instructions in `root`, if `expected` is still what they need
/// (the plan the user confirmed). Every file is written beside its place first; a
/// failure then names the file and leaves every file as it was.
pub fn apply(root: &Path, expected: &Plan) -> CmdResult<()> {
    let prepared = prepare(root)?;
    if plan_of(&prepared) != *expected {
        return Err("The workspace's agent files changed since the plan was made. Add Agent Instructions again to see what it would do now.".into());
    }
    write_all(&prepared)
}

fn plan_of(prepared: &[Prepared]) -> Plan {
    Plan { files: prepared.iter().map(|p| p.change.clone()).collect(), instructions: TEXT.to_string() }
}

fn prepare(root: &Path) -> CmdResult<Vec<Prepared>> {
    let mut out = Vec::new();
    let agents = root.join("AGENTS.md");
    if let Some(p) = upsert(&agents, read(&agents)?, TEXT) {
        out.push(p);
    }
    let claude = root.join("CLAUDE.md");
    if claude_reads_claude_md(root) {
        match read(&claude)? {
            None => out.push(Prepared {
                change: FileChange { path: claude, change: Change::Create, text: format!("{IMPORT}\n") },
                content: format!("{IMPORT}\n"),
            }),
            Some(text) if imports_agents(&text) || same_file(&claude, &agents) => {}
            Some(text) => out.extend(upsert(&claude, Some(text), IMPORT)),
        }
    }
    for p in &out {
        inside(root, &p.change.path)?;
        writable(&p.change.path)?;
    }
    Ok(out)
}

/// Whether a `CLAUDE.md` (or `.claude/CLAUDE.md`, `CLAUDE.local.md`) is in `root` or a folder above it.
fn claude_reads_claude_md(root: &Path) -> bool {
    root.ancestors().any(|dir| CLAUDE_FILES.iter().any(|f| dir.join(f).exists()))
}

/// Whether a line of `text` is the import of `AGENTS.md`.
fn imports_agents(text: &str) -> bool {
    text.lines().map(str::trim).any(|l| l == IMPORT || l == "@./AGENTS.md")
}

/// Whether `a` and `b` are one file (a `CLAUDE.md` linked to `AGENTS.md`).
fn same_file(a: &Path, b: &Path) -> bool {
    matches!((crate::paths::canonicalize(a), crate::paths::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

/// The text of `path`, or None when there's no such file.
fn read(path: &Path) -> CmdResult<Option<String>> {
    let fail = |why: String| format!("Could not read {}: {why}", path.display());
    match std::fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(fail(e.to_string())),
        Ok(m) if m.is_dir() => Err(fail("it is a folder".into())),
        Ok(_) => {
            let bytes = std::fs::read(path).map_err(|e| fail(e.to_string()))?;
            String::from_utf8(bytes).map(Some).map_err(|_| fail("it isn't UTF-8 text".into()))
        }
    }
}

/// Refuses a file that links to one outside workspace folder `root`: nothing is
/// written above it.
fn inside(root: &Path, path: &Path) -> CmdResult<()> {
    let target = httpdesk_core::workspace::resolve_symlinks(path);
    // The workspace root is in the form `paths::canonicalize` gives (`C:\…`, not
    // `\\?\C:\…` on Windows): compare the file's folder in that form too, or on Windows
    // nothing is ever inside it.
    match target.parent().map(crate::paths::canonicalize) {
        Some(Ok(dir)) if !dir.starts_with(root) => {
            Err(format!("Could not write {}: it links to a file outside the workspace folder", path.display()))
        }
        // A folder that doesn't exist fails the write itself, naming the file.
        _ => Ok(()),
    }
}

/// Refuses a file that exists and is read-only, before anything is written.
fn writable(path: &Path) -> CmdResult<()> {
    match std::fs::metadata(path) {
        Ok(m) if m.permissions().readonly() => Err(format!("Could not write {}: it is read-only", path.display())),
        _ => Ok(()),
    }
}

/// `file` with the block holding `inner`: created, added at its end, or put in
/// place of its block. None when its block already holds `inner`.
fn upsert(path: &Path, file: Option<String>, inner: &str) -> Option<Prepared> {
    let shown = block(inner, "\n");
    let made = |change, content| {
        Some(Prepared { change: FileChange { path: path.to_path_buf(), change, text: shown.clone() }, content })
    };
    let Some(text) = file else {
        return made(Change::Create, shown.clone());
    };
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    if let Some((start, end)) = block_range(&text) {
        let new_inner = format!("{inner}{eol}");
        if text[start..end] == new_inner {
            return None;
        }
        return made(Change::Replace, format!("{}{new_inner}{}", &text[..start], &text[end..]));
    }
    let mut content = text;
    if !content.is_empty() {
        if !content.ends_with('\n') {
            content.push_str(eol);
        }
        if !content.ends_with(&format!("{eol}{eol}")) {
            content.push_str(eol);
        }
    }
    content.push_str(&block(inner, eol));
    made(Change::Add, content)
}

/// The block holding `inner`, with line ending `eol`.
fn block(inner: &str, eol: &str) -> String {
    format!("{OPEN}{eol}{inner}{eol}{CLOSE}{eol}")
}

/// Where the text between the first block's marker lines starts and ends, in bytes.
fn block_range(text: &str) -> Option<(usize, usize)> {
    let mut at = 0;
    let mut start = None;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim();
        match start {
            None if trimmed == OPEN => start = Some(at + line.len()),
            Some(s) if trimmed == CLOSE => return Some((s, at)),
            _ => {}
        }
        at += line.len();
    }
    None
}

/// Writes every file beside its place, then moves each into place. A file that
/// can't be written stops it before any is moved, and the ones written are removed.
fn write_all(prepared: &[Prepared]) -> CmdResult<()> {
    let mut staged: Vec<(PathBuf, PathBuf, &Path)> = Vec::new();
    let discard = |staged: &[(PathBuf, PathBuf, &Path)]| {
        for (tmp, _, _) in staged {
            let _ = std::fs::remove_file(tmp);
        }
    };
    for p in prepared {
        let shown = p.change.path.as_path();
        let target = httpdesk_core::workspace::resolve_symlinks(shown);
        let tmp = target.with_file_name(format!(
            ".{}.httpdesk-tmp",
            target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
        ));
        if let Err(e) = stage(&tmp, &target, p.content.as_bytes()) {
            let _ = std::fs::remove_file(&tmp);
            discard(&staged);
            return Err(format!("Could not write {}: {e}", shown.display()));
        }
        staged.push((tmp, target, shown));
    }
    for (i, (tmp, target, shown)) in staged.iter().enumerate() {
        if let Err(e) = std::fs::rename(tmp, target) {
            discard(&staged[i..]);
            return Err(format!("Could not write {}: {e}", shown.display()));
        }
    }
    Ok(())
}

/// Writes `bytes` to `tmp`, with `target`'s permissions if it exists.
fn stage(tmp: &Path, target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let permissions = std::fs::metadata(target).ok().map(|m| m.permissions());
    let mut f = std::fs::File::create(tmp)?;
    if let Some(p) = permissions {
        f.set_permissions(p)?;
    }
    f.write_all(bytes)?;
    f.sync_all()
}
