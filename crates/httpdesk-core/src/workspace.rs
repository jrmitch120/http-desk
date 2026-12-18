//! Workspace helpers: directory tree, request search, atomic writes.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::model::{ApiKeyLocation, AuthKind, BodyMode, HttpFile, KvSection, Problem, Request};
use crate::portability::{PortabilityMark, Support};

pub const HTTP_EXTENSIONS: &[&str] = &["http", "rest"];
const IGNORED_DIRS: &[&str] = &["node_modules", "target", "dist", "build", "__pycache__", "venv"];
const MAX_ENTRIES: usize = 20_000;
/// Other files (Show all files) count toward this cap instead of [`MAX_ENTRIES`],
/// so they can never push folders or Request files out of the tree.
const MAX_OTHER_FILES: usize = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Dir,
    File,
}

/// What a file node in the tree is to HttpDesk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileKind {
    /// A Request file (`.http` / `.rest`).
    Request,
    /// `http-client.env.json` or `http-client.private.env.json`.
    Environment,
    /// Any other file, listed only while Show all files is on.
    Other,
}

impl FileKind {
    pub fn of(path: &Path) -> Self {
        if is_http_file(path) {
            return Self::Request;
        }
        match path.file_name().and_then(|n| n.to_str()) {
            Some(crate::env::ENV_FILE | crate::env::PRIVATE_ENV_FILE) => Self::Environment,
            _ => Self::Other,
        }
    }
}

/// How [`tree`] lists a workspace.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TreeOptions {
    /// Show all files: list every file outside ignored folders, not only Request files.
    pub all_files: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub name: String,
    pub path: PathBuf,
    pub kind: NodeKind,
    /// Set on file nodes only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_kind: Option<FileKind>,
    /// On other files only: whether the operating system would run the file ([`runs_as_program`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runs_as_program: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<TreeNode>>,
    /// Set on the root only: some files were left out of the tree because it hit a cap.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    /// On folders only: it holds an OpenAPI import record (ADR-0019), so the Explorer
    /// offers Update import… on it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub openapi_import: bool,
}

/// Whether `dir` holds an OpenAPI import record ([`crate::openapi::update::RECORD_FILE_NAME`]).
fn holds_openapi_import(dir: &Path) -> bool {
    dir.join(crate::openapi::update::RECORD_FILE_NAME).is_file()
}

/// Extensions of files the operating system runs, rather than opens in an app,
/// when asked to open them.
const RUN_EXTENSIONS: &[&str] = &["command", "sh", "bat", "cmd", "ps1", "exe", "app", "desktop", "lnk"];

/// Whether the operating system would run `path` if asked to open it in its
/// default app: an executable extension ([`RUN_EXTENSIONS`]) or, on Unix, any
/// executable permission bit. The Explorer never offers Open in default app on such a file.
pub fn runs_as_program(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| RUN_EXTENSIONS.iter().any(|x| x.eq_ignore_ascii_case(e)))
        || has_executable_bit(path)
}

#[cfg(unix)]
fn has_executable_bit(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn has_executable_bit(_path: &Path) -> bool {
    false
}

pub fn is_http_file(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| HTTP_EXTENSIONS.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

/// Whether the explorer skips a folder with this name: dot-folders (`.git`,
/// `.venv`, `.cache`, …), dependencies, build output, virtualenvs and caches.
/// The watcher uses the same rule, so churn the explorer doesn't show causes no reloads.
pub fn is_ignored_dir(name: &str) -> bool {
    name.starts_with('.') || IGNORED_DIRS.contains(&name)
}

/// Whether `path` lies inside an ignored folder below `root`. The folders `root`
/// itself sits in don't count, nor does `path`'s own name.
pub fn inside_ignored_dir(root: &Path, path: &Path) -> bool {
    let Some(dirs) = path.strip_prefix(root).ok().and_then(Path::parent) else { return false };
    dirs.components().any(|c| is_ignored_dir(&c.as_os_str().to_string_lossy()))
}

/// Lists folders and Request files under `root`, folders first. With
/// [`TreeOptions::all_files`] it lists every file, dot-files included, outside
/// ignored folders. `.gitignore` is never read. Files listed only under Show all
/// files have a cap of their own; the root's `truncated` says whether that cap left
/// any out.
pub fn tree(root: &Path, options: TreeOptions) -> std::io::Result<TreeNode> {
    let mut budget = Budget { entries: MAX_ENTRIES, other_files: MAX_OTHER_FILES, truncated: false };
    let children = list_dir(root, options, &mut budget, 0)?;
    Ok(TreeNode {
        name: root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| root.display().to_string()),
        path: root.to_path_buf(),
        kind: NodeKind::Dir,
        file_kind: None,
        runs_as_program: None,
        children: Some(children),
        truncated: budget.truncated,
        openapi_import: holds_openapi_import(root),
    })
}

/// What [`list_dir`] may still list: folders and Request files share `entries`;
/// environment and other files, listed only under Show all files, share `other_files`.
/// `truncated` is set only when `other_files` runs out.
struct Budget {
    entries: usize,
    other_files: usize,
    truncated: bool,
}

fn list_dir(dir: &Path, options: TreeOptions, budget: &mut Budget, depth: usize) -> std::io::Result<Vec<TreeNode>> {
    let mut nodes = Vec::new();
    if depth > 16 {
        return Ok(nodes);
    }
    let mut entries: Vec<_> = std::fs::read_dir(dir)?.filter_map(Result::ok).collect();
    entries.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
    for entry in entries {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            if budget.entries == 0 {
                break;
            }
            if is_ignored_dir(&name) {
                continue;
            }
            budget.entries -= 1;
            let children = list_dir(&path, options, budget, depth + 1).unwrap_or_default();
            let openapi_import = holds_openapi_import(&path);
            nodes.push(TreeNode {
                name,
                path,
                kind: NodeKind::Dir,
                file_kind: None,
                runs_as_program: None,
                children: Some(children),
                truncated: false,
                openapi_import,
            });
            continue;
        }
        let file_kind = FileKind::of(&path);
        if file_kind == FileKind::Request {
            // The cap the tree has always had: hitting it is not reported.
            if budget.entries == 0 {
                break;
            }
            budget.entries -= 1;
        } else if !options.all_files {
            continue;
        } else {
            // Environment and other files, listed only under Show all files.
            if budget.other_files == 0 {
                budget.truncated = true;
                continue;
            }
            budget.other_files -= 1;
        }
        let runs_as_program = (file_kind == FileKind::Other).then(|| runs_as_program(&path));
        nodes.push(TreeNode {
            name,
            path,
            kind: NodeKind::File,
            file_kind: Some(file_kind),
            runs_as_program,
            children: None,
            truncated: false,
            openapi_import: false,
        });
    }
    nodes.sort_by_key(|n| n.kind != NodeKind::Dir);
    Ok(nodes)
}

/// Every Request file under `root`, in Explorer order: the walk of [`tree`] with
/// its default options, whatever the Explorer is set to list, so other files never
/// reach Search, Problems, Run or usages.
pub fn http_files(root: &Path) -> Vec<PathBuf> {
    fn collect(nodes: Vec<TreeNode>, out: &mut Vec<PathBuf>) {
        for node in nodes {
            match node.children {
                Some(children) => collect(children, out),
                None => out.push(node.path),
            }
        }
    }
    let mut out = Vec::new();
    if let Ok(TreeNode { children: Some(children), .. }) = tree(root, TreeOptions::default()) {
        collect(children, &mut out);
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: PathBuf,
    pub index: usize,
    pub name: String,
    pub method: String,
    pub url: String,
}

/// Case-insensitive search over request names, methods and URLs.
pub fn search(root: &Path, query: &str) -> Vec<SearchHit> {
    let terms: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    let mut hits = Vec::new();
    for path in http_files(root) {
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let file_name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        for (index, req) in crate::parse(&text).requests.iter().enumerate() {
            let name = req.display_name();
            let haystack = format!("{} {} {} {}", name, req.method, req.url, file_name).to_lowercase();
            if terms.iter().all(|t| haystack.contains(t)) {
                hits.push(SearchHit {
                    path: path.clone(),
                    index,
                    name,
                    method: req.method.clone(),
                    url: req.url.clone(),
                });
            }
            if hits.len() >= 500 {
                return hits;
            }
        }
    }
    hits
}

/// One `{{name}}` reference found by [`usages`]. `start`..`end` is where it sits in
/// the text of its field (braces included), in UTF-16 code units, so the frontend
/// can slice the field's string with them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Usage {
    /// In a request: `index` is its position in the file's `requests`; `name`,
    /// `method` and `url` identify it as [`SearchHit`] does. `disabled` when the
    /// reference isn't sent (a disabled param, header, auth or body, or a section
    /// that's off).
    Request {
        path: PathBuf,
        index: usize,
        name: String,
        method: String,
        url: String,
        field: RequestField,
        disabled: bool,
        start: usize,
        end: usize,
    },
    /// In the value of a File variable at the top of the file (`FileHeader::variables[index]`, named `name`).
    FileVariable { path: PathBuf, index: usize, name: String, start: usize, end: usize },
    /// In the value of variable `name` of environment `env` (`$shared` for the
    /// shared variables). `path` is the env file holding the value: the private
    /// one for a Secret.
    Environment { path: PathBuf, env: String, name: String, secret: bool, start: usize, end: usize },
}

/// The field of a request a reference is in. `index` counts into the request's
/// `query.items`, `headers.items` or `variables`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RequestField {
    /// The URL without its query string (`Request::url`).
    Url,
    Param {
        index: usize,
        name: String,
        part: Part,
    },
    Header {
        index: usize,
        name: String,
        part: Part,
    },
    /// The field of the request's auth kind (Basic: username, password; Bearer:
    /// token; API key: its value).
    Auth {
        part: AuthPart,
    },
    /// `Body::text`, whatever the body mode (form fields and multipart parts are lines of it).
    Body,
    /// The value of one of the request's own `@name = value` lines (a File variable).
    Variable {
        index: usize,
        name: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AuthPart {
    Username,
    Password,
    Token,
    /// An API key's name: only a query param's, which is resolved at send (a header's is sent as written).
    KeyName,
    KeyValue,
}

/// Which side of a param or header a reference is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    Name,
    Value,
}

/// Every `{{name}}` reference in the workspace: in the `.http` files, in explorer
/// order (File variables at the top of a file, then each request), then in the
/// values of each folder's own environment files (the root's, then every folder with env
/// files in explorer order: [`crate::env::folders`]). `open` holds documents as the app
/// has them (unsaved edits included); they're used instead of the files on disk at
/// the same paths. Unreadable files and env files are skipped.
pub fn usages(root: &Path, name: &str, open: &[(PathBuf, HttpFile)]) -> Vec<Usage> {
    let mut out = Vec::new();
    for path in http_files(root) {
        let parsed;
        let file = match open.iter().find(|(p, _)| *p == path) {
            Some((_, f)) => f,
            None => {
                let Ok(text) = std::fs::read_to_string(&path) else { continue };
                parsed = crate::parse(&text);
                &parsed
            }
        };
        for (index, v) in file.header.variables.iter().enumerate() {
            for (_, start, end) in positions(&v.value, name) {
                out.push(Usage::FileVariable { path: path.clone(), index, name: v.name.clone(), start, end });
            }
        }
        for (index, req) in file.requests.iter().enumerate() {
            for (field, text, off) in request_fields(req) {
                for (bytes, start, end) in positions(text, name) {
                    // A disabled form field or multipart part is a `#~` line of the body (ADR-0003).
                    let disabled = off || (field == RequestField::Body && disabled_line(text, bytes.start));
                    out.push(Usage::Request {
                        path: path.clone(),
                        index,
                        name: req.display_name(),
                        method: req.method.clone(),
                        url: req.url.clone(),
                        field: field.clone(),
                        disabled,
                        start,
                        end,
                    });
                }
            }
        }
    }
    let below = crate::env::folders(root).unwrap_or_default();
    for (dir, set) in
        std::iter::once(root.to_path_buf()).chain(below).filter_map(|d| Some((d.clone(), crate::env::load(&d).ok()?)))
    {
        let envs = std::iter::once((crate::env::SHARED, &set.shared))
            .chain(set.environments.iter().map(|e| (e.name.as_str(), &e.variables)));
        for (env, vars) in envs {
            for v in vars {
                let path = dir.join(if v.secret { crate::env::PRIVATE_ENV_FILE } else { crate::env::ENV_FILE });
                for (_, start, end) in positions(&v.value, name) {
                    let (env, name, secret) = (env.to_string(), v.name.clone(), v.secret);
                    out.push(Usage::Environment { path: path.clone(), env, name, secret, start, end });
                }
            }
        }
    }
    out
}

/// What a workspace's Problems panel lists for one `.http` file, by line in the file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileProblems {
    pub path: PathBuf,
    /// The parser's problems ([`crate::text_problems`]) and each body file that doesn't
    /// exist, in line order.
    pub problems: Vec<Problem>,
    /// The lines that behave differently in VS Code or Rider: the constructs only one of
    /// them reads ([`Support::JetbrainsOnly`], [`Support::VscodeOnly`]). Portable lines
    /// and HttpDesk-only lines, which both ignore, aren't listed.
    pub portability: Vec<PortabilityMark>,
    /// What the text reads as, when it has a `{{reference}}` or a `@name`: the page finds
    /// the file's Undefined variables and shared `# @name`s in it itself, as it knows the
    /// selected environment and the Session. Its verbatim text places each in the file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<HttpFile>,
}

impl FileProblems {
    /// Nothing to list, nor anything for the page to look for.
    pub fn is_empty(&self) -> bool {
        self.problems.is_empty() && self.portability.is_empty() && self.file.is_none()
    }
}

/// [`FileProblems`] of the `.http` file at `path` whose text is `text` (as on disk, or
/// as the app has it). A body file is looked for as a send looks for it, relative to
/// `path`'s folder; one whose path has a `{{variable}}` isn't (its value depends on
/// the environment), so it's never reported missing.
pub fn file_problems(path: &Path, text: &str) -> FileProblems {
    // Read once: the file it reads as goes back with what was found in it.
    let (read, found) = crate::text_reading(text);
    let dir = path.parent().unwrap_or(path);
    let missing = found
        .files
        .into_iter()
        .filter(|f| !f.path.contains("{{") && !crate::exec::body_file_path(dir, &f.path).is_file())
        .map(|f| f.missing);
    let mut problems: Vec<Problem> = found.problems.into_iter().chain(missing).collect();
    problems.sort_by_key(|p| (p.line, p.column));
    let portability = crate::portability::portability(text)
        .into_iter()
        .filter(|m| matches!(m.support, Support::JetbrainsOnly | Support::VscodeOnly))
        .collect();
    let file = (text.contains("{{") || text.contains("@name")).then_some(read);
    FileProblems { path: path.to_path_buf(), problems, portability, file }
}

/// [`file_problems`] of every `.http` file under `root` (as [`http_files`] lists them)
/// that has any. `open` holds the text of documents as the app has them (unsaved edits
/// included); it's read instead of the file on disk at the same path. Unreadable
/// files are skipped.
pub fn problems(root: &Path, open: &[(PathBuf, String)]) -> Vec<FileProblems> {
    let mut out = Vec::new();
    for path in http_files(root) {
        let found = match open.iter().find(|(p, _)| *p == path) {
            Some((_, text)) => file_problems(&path, text),
            None => {
                let Ok(text) = std::fs::read_to_string(&path) else { continue };
                file_problems(&path, &text)
            }
        };
        if !found.is_empty() {
            out.push(found);
        }
    }
    out
}

/// The fields of a request that can hold references: (field, text, disabled).
fn request_fields(req: &Request) -> Vec<(RequestField, &str, bool)> {
    fn items(section: &KvSection, make: fn(usize, String, Part) -> RequestField) -> Vec<(RequestField, &str, bool)> {
        let mut out = Vec::new();
        for (i, kv) in section.items.iter().enumerate() {
            let off = !section.enabled || !kv.enabled;
            out.push((make(i, kv.name.clone(), Part::Name), kv.name.as_str(), off));
            out.push((make(i, kv.name.clone(), Part::Value), kv.value.as_str(), off));
        }
        out
    }
    let variables = req.variables.iter().enumerate();
    let mut out: Vec<_> = variables
        .map(|(index, v)| (RequestField::Variable { index, name: v.name.clone() }, v.value.as_str(), false))
        .collect();
    out.push((RequestField::Url, req.url.as_str(), false));
    out.extend(items(&req.query, |index, name, part| RequestField::Param { index, name, part }));
    out.extend(items(&req.headers, |index, name, part| RequestField::Header { index, name, part }));
    let auth = &req.auth;
    let auth_fields: &[(AuthPart, &str)] = match auth.kind {
        AuthKind::None => &[],
        AuthKind::Basic => &[(AuthPart::Username, &auth.username), (AuthPart::Password, &auth.password)],
        AuthKind::Bearer => &[(AuthPart::Token, &auth.token)],
        AuthKind::ApiKey if auth.key_location == ApiKeyLocation::Query => {
            &[(AuthPart::KeyName, &auth.key_name), (AuthPart::KeyValue, &auth.key_value)]
        }
        AuthKind::ApiKey => &[(AuthPart::KeyValue, &auth.key_value)],
    };
    out.extend(auth_fields.iter().map(|(part, text)| (RequestField::Auth { part: *part }, *text, !auth.enabled)));
    if req.body.mode != BodyMode::None {
        out.push((RequestField::Body, req.body.text.as_str(), !req.body.enabled));
    }
    out
}

/// Whether the line of `text` holding byte `at` is a disabled (`#~`) line.
fn disabled_line(text: &str, at: usize) -> bool {
    let line_start = text[..at].rfind('\n').map_or(0, |i| i + 1);
    text[line_start..].trim_start().starts_with(crate::parser::DISABLED_MARKER)
}

/// Where `{{name}}` occurs in `text`: its byte range, and its start and end as UTF-16 offsets.
fn positions<'a>(text: &'a str, name: &'a str) -> impl Iterator<Item = (std::ops::Range<usize>, usize, usize)> + 'a {
    let utf16 = |byte: usize| text[..byte].encode_utf16().count();
    crate::vars::references(text).filter(move |(_, n)| *n == name).map(move |(r, _)| {
        let (start, end) = (utf16(r.start), utf16(r.end));
        (r, start, end)
    })
}

/// Follows a chain of symlinks to the file it ends at (which may not exist yet).
/// Paths that aren't symlinks are returned unchanged.
pub fn resolve_symlinks(path: &Path) -> PathBuf {
    let mut path = path.to_path_buf();
    for _ in 0..40 {
        let Ok(link) = std::fs::read_link(&path) else { break };
        path = match path.parent() {
            Some(parent) if link.is_relative() => parent.join(link),
            _ => link,
        };
    }
    path
}

/// Writes via a temp file + rename so watchers never observe partial content.
/// A symlink is written through to its target, and an existing file keeps its
/// permissions.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let path = &resolve_symlinks(path);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_file_name(format!(
        ".{}.httpdesk-tmp",
        path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
    ));
    let permissions = std::fs::metadata(path).ok().map(|m| m.permissions());
    let write = || -> std::io::Result<()> {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp)?;
        // Apply the mode before any content lands, so a `chmod 600` file is never readable by others.
        if let Some(p) = permissions {
            f.set_permissions(p)?;
        }
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    };
    write().inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Cheap content fingerprint used for self-write suppression.
pub fn content_hash(bytes: &[u8]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut h);
    h.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tree_and_search() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("api/users")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/x")).unwrap();
        std::fs::write(
            root.join("api/users/users.http"),
            "### List users\nGET https://x/users\n\n### Create user\nPOST https://x/users\n",
        )
        .unwrap();
        std::fs::write(root.join("node_modules/x/a.http"), "GET https://ignored\n").unwrap();
        std::fs::write(root.join("readme.md"), "").unwrap();
        write_atomic(&root.join("a.rest"), b"GET https://x/a\n").unwrap();

        let t = tree(root, TreeOptions::default()).unwrap();
        let names: Vec<_> = t.children.as_ref().unwrap().iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, ["api", "a.rest"]);
        assert_eq!(http_files(root).len(), 2);

        let hits = search(root, "post users");
        assert_eq!(hits.len(), 1);
        assert_eq!((hits[0].name.as_str(), hits[0].index), ("Create user", 1));
        assert_eq!(search(root, "users.http").len(), 2);
    }

    #[test]
    fn a_folder_holding_an_openapi_import_record_is_marked() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (name, text) in [
            ("petstore/pet.http", "GET https://x/pets\n"),
            ("petstore/openapi-import.json", "{}"),
            ("other/pet.http", "GET https://x/pets\n"),
        ] {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        let t = tree(root, TreeOptions::default()).unwrap();
        let marked: Vec<_> = t.children.as_ref().unwrap().iter().map(|n| (n.name.as_str(), n.openapi_import)).collect();
        assert_eq!(marked, [("other", false), ("petstore", true)]);
        assert!(!t.openapi_import);
        let json = serde_json::to_value(&t.children.as_ref().unwrap()[1]).unwrap();
        assert_eq!(json["openapiImport"], true);
    }

    #[test]
    fn http_files_lists_only_request_files_beside_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (name, text) in [
            ("users.http", "GET https://x/users\n"),
            ("users.body.json", "{}"),
            (".env", "TOKEN=1"),
            ("http-client.env.json", "{}"),
            ("api/Orders.REST", "GET https://x/orders\n"),
            ("api/pre.js", "client.log(1)"),
            ("api/assets/logo.png", ""),
            ("node_modules/x/a.http", "GET https://ignored\n"),
            (".git/b.http", "GET https://ignored\n"),
        ] {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        assert_eq!(http_files(root), [root.join("api/Orders.REST"), root.join("users.http")]);
    }

    /// A workspace with Request files, environment files, dot-files, other files and
    /// files inside ignored folders.
    fn mixed_workspace() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in [
            ("users.http", "GET https://x/users\n"),
            ("users.body.json", "{}"),
            (".env", "TOKEN=1"),
            ("http-client.env.json", "{}"),
            ("http-client.private.env.json", "{}"),
            ("api/Orders.REST", "GET https://x/orders\n"),
            ("api/pre.js", "client.log(1)"),
            ("assets/logo.png", ""),
            ("node_modules/x/a.json", "{}"),
            (".git/config", ""),
            ("target/out.txt", ""),
        ] {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    /// (name, file kind) of each node, depth first, folders as `name/`.
    fn listing(node: &TreeNode) -> Vec<(String, Option<FileKind>)> {
        let mut out = Vec::new();
        for child in node.children.as_deref().unwrap_or_default() {
            match child.kind {
                NodeKind::Dir => {
                    out.push((format!("{}/", child.name), child.file_kind));
                    out.extend(listing(child).into_iter().map(|(n, k)| (format!("{}/{n}", child.name), k)));
                }
                NodeKind::File => out.push((child.name.clone(), child.file_kind)),
            }
        }
        out
    }

    fn owned(rows: &[(&str, Option<FileKind>)]) -> Vec<(String, Option<FileKind>)> {
        rows.iter().map(|(n, k)| (n.to_string(), *k)).collect()
    }

    #[test]
    fn the_default_tree_lists_only_folders_and_request_files() {
        let dir = mixed_workspace();
        let t = tree(dir.path(), TreeOptions::default()).unwrap();
        assert_eq!(
            listing(&t),
            owned(&[
                ("api/", None),
                ("api/Orders.REST", Some(FileKind::Request)),
                ("assets/", None),
                ("users.http", Some(FileKind::Request)),
            ])
        );
    }

    #[test]
    fn the_all_files_tree_lists_every_file_outside_ignored_folders_with_its_kind() {
        let dir = mixed_workspace();
        let t = tree(dir.path(), TreeOptions { all_files: true }).unwrap();
        assert_eq!(
            listing(&t),
            owned(&[
                ("api/", None),
                ("api/Orders.REST", Some(FileKind::Request)),
                ("api/pre.js", Some(FileKind::Other)),
                ("assets/", None),
                ("assets/logo.png", Some(FileKind::Other)),
                (".env", Some(FileKind::Other)),
                ("http-client.env.json", Some(FileKind::Environment)),
                ("http-client.private.env.json", Some(FileKind::Environment)),
                ("users.body.json", Some(FileKind::Other)),
                ("users.http", Some(FileKind::Request)),
            ])
        );
    }

    #[test]
    fn the_all_files_tree_ignores_gitignore() {
        let dir = mixed_workspace();
        std::fs::write(dir.path().join(".gitignore"), ".env\n*.json\nassets/\n").unwrap();
        let t = tree(dir.path(), TreeOptions { all_files: true }).unwrap();
        let names: Vec<_> = listing(&t).into_iter().map(|(n, _)| n).collect();
        for name in [".env", ".gitignore", "users.body.json", "http-client.private.env.json", "assets/logo.png"] {
            assert!(names.contains(&name.to_string()), "{name} missing from {names:?}");
        }
    }

    #[test]
    fn other_files_past_their_cap_are_left_out_but_never_push_out_request_files() {
        let dir = mixed_workspace();
        let many = dir.path().join("a-many");
        std::fs::create_dir(&many).unwrap();
        for i in 0..=MAX_OTHER_FILES {
            std::fs::write(many.join(format!("{i:05}.json")), "").unwrap();
        }
        std::fs::write(dir.path().join("zz.http"), "GET https://x/zz\n").unwrap();

        let t = tree(dir.path(), TreeOptions { all_files: true }).unwrap();
        let rows = listing(&t);
        let requests: Vec<_> =
            rows.iter().filter(|(_, k)| *k == Some(FileKind::Request)).map(|(n, _)| n.as_str()).collect();
        assert_eq!(requests, ["api/Orders.REST", "users.http", "zz.http"]);
        let others = rows.iter().filter(|(_, k)| *k == Some(FileKind::Other)).count();
        assert_eq!(others, MAX_OTHER_FILES);
        assert!(t.truncated);
    }

    /// A workspace whose folders and Request files fill [`MAX_ENTRIES`] exactly:
    /// folder `a/` holding both environment files, then `MAX_ENTRIES - 1` Request files.
    fn full_workspace() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("a")).unwrap();
        for name in [crate::env::ENV_FILE, crate::env::PRIVATE_ENV_FILE] {
            std::fs::write(dir.path().join("a").join(name), "{}").unwrap();
        }
        for i in 0..MAX_ENTRIES - 1 {
            std::fs::write(dir.path().join(format!("r{i:05}.http")), "").unwrap();
        }
        dir
    }

    fn request_count(node: &TreeNode) -> usize {
        listing(node).iter().filter(|(_, k)| *k == Some(FileKind::Request)).count()
    }

    #[test]
    fn environment_files_never_push_out_request_files() {
        let dir = full_workspace();
        let t = tree(dir.path(), TreeOptions { all_files: true }).unwrap();
        assert_eq!(request_count(&t), MAX_ENTRIES - 1);
        assert!(!t.truncated);
    }

    #[test]
    fn hitting_the_folder_and_request_file_cap_does_not_report_files_left_out() {
        let dir = full_workspace();
        std::fs::write(dir.path().join("zz.http"), "").unwrap();
        let t = tree(dir.path(), TreeOptions::default()).unwrap();
        assert_eq!(request_count(&t), MAX_ENTRIES - 1);
        assert!(!t.truncated);
    }

    #[test]
    fn a_tree_with_nothing_left_out_is_not_truncated() {
        let dir = mixed_workspace();
        assert!(!tree(dir.path(), TreeOptions { all_files: true }).unwrap().truncated);
        assert!(!tree(dir.path(), TreeOptions::default()).unwrap().truncated);
        let json = serde_json::to_value(tree(dir.path(), TreeOptions::default()).unwrap()).unwrap();
        assert!(json.get("truncated").is_none());
    }

    #[test]
    fn file_kinds_serialize_in_camel_case_on_file_nodes_only() {
        let dir = mixed_workspace();
        let t = tree(dir.path(), TreeOptions { all_files: true }).unwrap();
        let json = serde_json::to_value(&t).unwrap();
        let kinds: Vec<_> = json["children"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| (n["name"].as_str().unwrap().to_string(), n.get("fileKind").cloned()))
            .collect();
        assert_eq!(kinds[0], ("api".to_string(), None));
        assert!(kinds.contains(&("http-client.env.json".to_string(), Some("environment".into()))));
        assert!(kinds.contains(&(".env".to_string(), Some("other".into()))));
        assert!(kinds.contains(&("users.http".to_string(), Some("request".into()))));
    }
}

#[cfg(test)]
mod usage_tests {
    use super::*;

    fn workspace(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    /// (request name, field, disabled) of each reference in a request.
    fn fields(usages: &[Usage]) -> Vec<(String, RequestField, bool)> {
        usages
            .iter()
            .filter_map(|u| match u {
                Usage::Request { name, field, disabled, .. } => Some((name.clone(), field.clone(), *disabled)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn finds_references_in_url_params_and_headers_marking_disabled_ones() {
        let dir = workspace(&[(
            "api/users.http",
            "### List users\nGET {{host}}/users?page={{ host }}\n#~ &debug={{host}}\nX-Host: {{host}}\n#~ X-Off: {{host}}\nX-Other: {{hostname}}\n",
        )]);
        let usages = usages(dir.path(), "host", &[]);
        let header = |index, name: &str| RequestField::Header { index, name: name.into(), part: Part::Value };
        let param = |index, name: &str| RequestField::Param { index, name: name.into(), part: Part::Value };
        assert_eq!(
            fields(&usages),
            [
                ("List users".into(), RequestField::Url, false),
                ("List users".into(), param(0, "page"), false),
                ("List users".into(), param(1, "debug"), true),
                ("List users".into(), header(0, "X-Host"), false),
                ("List users".into(), header(1, "X-Off"), true),
            ]
        );
        let Usage::Request { path, index, method, url, .. } = &usages[0] else { panic!("{usages:?}") };
        assert_eq!(
            (path, *index, method.as_str(), url.as_str()),
            (&dir.path().join("api/users.http"), 0, "GET", "{{host}}/users")
        );
    }

    #[test]
    fn finds_references_in_auth_body_and_a_requests_own_variables() {
        let dir = workspace(&[(
            "a.http",
            "### Basic\nGET https://x\nAuthorization: Basic {{user}} {{user}}pw\n\n\
             ### Bearer\n@me = {{user}}-1\nGET https://x\nAuthorization: Bearer {{user}}\n\n\
             ### Form\nPOST https://x\nContent-Type: application/x-www-form-urlencoded\n\nname={{user}}\n#~ &alias={{user}}\n",
        )]);
        let got = fields(&usages(dir.path(), "user", &[]));
        assert_eq!(
            got,
            [
                ("Basic".into(), RequestField::Auth { part: AuthPart::Username }, false),
                ("Basic".into(), RequestField::Auth { part: AuthPart::Password }, false),
                ("Bearer".into(), RequestField::Variable { index: 0, name: "me".into() }, false),
                ("Bearer".into(), RequestField::Auth { part: AuthPart::Token }, false),
                ("Form".into(), RequestField::Body, false),
                ("Form".into(), RequestField::Body, true),
            ]
        );
    }

    #[test]
    fn finds_a_query_api_keys_name_which_is_resolved_at_send_but_not_a_header_keys() {
        let dir = workspace(&[(
            "a.http",
            "### Query\n# @httpdesk-auth apikey query {{keyName}}\nGET https://x?{{keyName}}={{keyName}}\n\n\
             ### Header\n# @httpdesk-auth apikey header {{keyName}}\nGET https://x\n{{keyName}}: {{keyName}}\n",
        )]);
        let got = fields(&usages(dir.path(), "keyName", &[]));
        assert_eq!(
            got,
            [
                ("Query".into(), RequestField::Auth { part: AuthPart::KeyName }, false),
                ("Query".into(), RequestField::Auth { part: AuthPart::KeyValue }, false),
                ("Header".into(), RequestField::Auth { part: AuthPart::KeyValue }, false),
            ]
        );
    }

    #[test]
    fn a_disabled_auth_or_body_is_marked_disabled() {
        let dir = workspace(&[(
            "a.http",
            "### Off\nPOST https://x\n#~ Authorization: Bearer {{t}}\nContent-Type: text/plain\n\n#~| hello {{t}}\n",
        )]);
        let got = fields(&usages(dir.path(), "t", &[]));
        assert_eq!(
            got,
            [
                ("Off".into(), RequestField::Auth { part: AuthPart::Token }, true),
                ("Off".into(), RequestField::Body, true)
            ]
        );
    }

    #[test]
    fn positions_are_utf16_offsets_into_the_fields_text() {
        let dir = workspace(&[("a.http", "GET https://x/é/{{ id }}/😀{{id}}\n")]);
        let got: Vec<_> = usages(dir.path(), "id", &[])
            .into_iter()
            .map(|u| match u {
                Usage::Request { start, end, .. } => (start, end),
                _ => panic!(),
            })
            .collect();
        // "https://x/é/" is 12 units, "{{ id }}" 8; "/😀" is 3 more.
        assert_eq!(got, [(12, 20), (23, 29)]);
    }

    #[test]
    fn finds_references_in_file_variables_and_environment_values() {
        let dir = workspace(&[
            ("a.http", "@base = {{host}}/api\n@other = x\n\n### One\nGET {{base}}\n"),
            (
                "http-client.env.json",
                r#"{ "$shared": { "api": "{{host}}/v1" }, "dev": { "host": "h", "url": "{{host}}" } }"#,
            ),
            ("http-client.private.env.json", r#"{ "dev": { "token": "{{ host }}-secret" } }"#),
        ]);
        let root = dir.path();
        let public = root.join("http-client.env.json");
        let private = root.join("http-client.private.env.json");
        assert_eq!(
            usages(root, "host", &[]),
            [
                Usage::FileVariable { path: root.join("a.http"), index: 0, name: "base".into(), start: 0, end: 8 },
                Usage::Environment {
                    path: public.clone(),
                    env: "$shared".into(),
                    name: "api".into(),
                    secret: false,
                    start: 0,
                    end: 8
                },
                Usage::Environment {
                    path: public,
                    env: "dev".into(),
                    name: "url".into(),
                    secret: false,
                    start: 0,
                    end: 8
                },
                Usage::Environment {
                    path: private,
                    env: "dev".into(),
                    name: "token".into(),
                    secret: true,
                    start: 0,
                    end: 10
                },
            ]
        );
    }

    #[test]
    fn finds_references_in_every_folders_env_files() {
        let dir = workspace(&[
            ("api/users/http-client.private.env.json", r#"{ "dev": { "token": "{{host}}" } }"#),
            ("api/http-client.env.json", r#"{ "$shared": { "base": "{{host}}/api" } }"#),
            ("http-client.env.json", r#"{ "dev": { "url": "{{host}}" } }"#),
            ("node_modules/x/http-client.env.json", r#"{ "dev": { "url": "{{host}}" } }"#),
        ]);
        let root = dir.path();
        let got: Vec<_> = usages(root, "host", &[])
            .into_iter()
            .map(|u| match u {
                Usage::Environment { path, env, name, .. } => {
                    (path.strip_prefix(root).unwrap().to_path_buf(), env, name)
                }
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(
            got,
            [
                ("http-client.env.json".into(), "dev".into(), "url".into()),
                ("api/http-client.env.json".into(), "$shared".into(), "base".into()),
                ("api/users/http-client.private.env.json".into(), "dev".into(), "token".into()),
            ]
        );
    }

    #[test]
    fn open_documents_are_searched_as_given_and_every_file_in_explorer_order() {
        let dir = workspace(&[
            ("b.http", "### B\nGET {{host}}/b\n"),
            ("a/one.http", "### On disk\nGET {{host}}/disk\n"),
            ("node_modules/x.http", "GET {{host}}\n"),
        ]);
        let root = dir.path();
        let edited = crate::parse("### Edited\nGET https://x/{{host}}\n\n### Also\nGET {{host}}\n");
        let got: Vec<_> = usages(root, "host", &[(root.join("a/one.http"), edited)])
            .into_iter()
            .map(|u| match u {
                Usage::Request { path, name, .. } => (path.strip_prefix(root).unwrap().to_path_buf(), name),
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(
            got,
            [
                ("a/one.http".into(), "Edited".to_string()),
                ("a/one.http".into(), "Also".to_string()),
                ("b.http".into(), "B".to_string())
            ]
        );
    }
}

#[cfg(test)]
mod run_check_tests {
    use super::*;

    fn file(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, "").unwrap();
        path
    }

    #[test]
    fn files_with_an_executable_extension_in_any_case_run_as_programs() {
        let dir = tempfile::tempdir().unwrap();
        for name in
            ["a.command", "a.sh", "a.bat", "a.cmd", "a.ps1", "a.exe", "a.app", "a.desktop", "a.lnk", "B.SH", "c.Exe"]
        {
            assert!(runs_as_program(&file(dir.path(), name)), "{name}");
        }
    }

    #[test]
    fn ordinary_files_dont_run_as_programs() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "body.json",
            "pre.js",
            ".env",
            "notes.md",
            "users.http",
            "http-client.env.json",
            "sh",
            "a.sh.txt",
            "Makefile",
        ] {
            assert!(!runs_as_program(&file(dir.path(), name)), "{name}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_file_with_the_executable_bit_runs_as_a_program() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        for mode in [0o700, 0o744, 0o654, 0o645] {
            let path = file(dir.path(), "tool");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
            assert!(runs_as_program(&path), "{mode:o}");
        }
        let plain = file(dir.path(), "data.json");
        std::fs::set_permissions(&plain, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!runs_as_program(&plain));
    }

    #[test]
    fn the_all_files_tree_says_which_other_files_run_as_programs() {
        let dir = tempfile::tempdir().unwrap();
        file(dir.path(), "deploy.sh");
        file(dir.path(), "body.json");
        file(dir.path(), "http-client.env.json");
        file(dir.path(), "users.http");
        let t = tree(dir.path(), TreeOptions { all_files: true }).unwrap();
        let json = serde_json::to_value(&t).unwrap();
        let runs: Vec<_> = json["children"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| (n["name"].as_str().unwrap().to_string(), n.get("runsAsProgram").cloned()))
            .collect();
        assert_eq!(
            runs,
            [
                ("body.json".to_string(), Some(false.into())),
                ("deploy.sh".to_string(), Some(true.into())),
                ("http-client.env.json".to_string(), None),
                ("users.http".to_string(), None),
            ]
        );
    }
}
