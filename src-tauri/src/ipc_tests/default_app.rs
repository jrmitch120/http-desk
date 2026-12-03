//! Open in default app (#290): the shell opens a file the Explorer lists in the app
//! the OS opens it with, only inside the workspace and never one the OS would run.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::Manager;

use super::Harness;

/// Records what the opener is asked to open, instead of opening it.
fn recording_opener(h: &Harness) -> Arc<Mutex<Vec<PathBuf>>> {
    let opened = Arc::new(Mutex::new(Vec::new()));
    let record = opened.clone();
    h.app.state::<crate::AppState>().opener.replace(move |path| {
        record.lock().unwrap().push(path.to_path_buf());
        Ok(())
    });
    opened
}

/// An open workspace (inside a folder that also holds `outside.json`) with `files` in it.
fn workspace(h: &Harness, files: &[&str]) -> (tempfile::TempDir, PathBuf) {
    let outer = tempfile::tempdir().unwrap();
    let root = outer.path().join("ws");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(outer.path().join("outside.json"), "{}").unwrap();
    for name in files {
        let path = root.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "").unwrap();
    }
    h.ok("open_workspace", json!({ "path": root }));
    let root = crate::paths::canonicalize(&root).unwrap();
    (outer, root)
}

fn open(h: &Harness, path: &Path) -> Result<Value, Value> {
    h.call("open_in_default_app", json!({ "path": path }))
}

#[test]
fn a_file_in_the_workspace_opens_in_its_default_app() {
    let h = Harness::new();
    let opened = recording_opener(&h);
    let (_outer, root) = workspace(&h, &["samples/body.json", ".env"]);
    open(&h, &root.join("samples/body.json")).unwrap();
    open(&h, &root.join(".env")).unwrap();
    assert_eq!(*opened.lock().unwrap(), [root.join("samples/body.json"), root.join(".env")]);
}

#[test]
fn a_file_the_system_would_run_is_never_opened() {
    let h = Harness::new();
    let opened = recording_opener(&h);
    let (_outer, root) = workspace(&h, &["deploy.sh", "run.COMMAND"]);
    for name in ["deploy.sh", "run.COMMAND"] {
        let e = open(&h, &root.join(name)).unwrap_err();
        assert_eq!(e, json!(format!("{name} would run as a program, so HttpDesk doesn't open it")));
    }
    assert!(opened.lock().unwrap().is_empty());
}

#[cfg(unix)]
#[test]
fn a_file_with_the_executable_bit_is_never_opened() {
    use std::os::unix::fs::PermissionsExt;
    let h = Harness::new();
    let opened = recording_opener(&h);
    let (_outer, root) = workspace(&h, &["tool"]);
    std::fs::set_permissions(root.join("tool"), std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(open(&h, &root.join("tool")).is_err());
    assert!(opened.lock().unwrap().is_empty());
}

#[test]
fn only_an_existing_file_inside_the_workspace_is_opened() {
    let h = Harness::new();
    let opened = recording_opener(&h);
    let (outer, root) = workspace(&h, &["api/a.json"]);
    assert!(open(&h, &outer.path().join("outside.json")).is_err());
    assert!(open(&h, &root.join("api/../../outside.json")).is_err());
    assert!(open(&h, &root.join("missing.json")).is_err());
    assert!(open(&h, &root.join("api")).is_err(), "a folder isn't opened");
    assert!(opened.lock().unwrap().is_empty());
}
