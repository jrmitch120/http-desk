//! Deleting: `delete_path` only ever moves to the trash, and reports when the
//! trash is unavailable instead of unlinking; `delete_permanently` is the
//! explicit, confirmed fallback. The trash here is the Harness's fake (a temp
//! folder), never the user's real Trash.

use std::path::{Component, PathBuf};

use serde_json::json;

use super::Harness;

/// An open workspace holding `a.http` and `dir/inner.http`.
struct Fixture {
    h: Harness,
    _ws: tempfile::TempDir,
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let h = Harness::new();
        let ws = tempfile::tempdir().unwrap();
        let root = ws.path().canonicalize().unwrap();
        std::fs::write(root.join("a.http"), "GET https://a\n").unwrap();
        std::fs::create_dir(root.join("dir")).unwrap();
        std::fs::write(root.join("dir/inner.http"), "GET https://inner\n").unwrap();
        h.ok("open_workspace", json!({ "path": root }));
        Fixture { h, _ws: ws, root }
    }
}

#[test]
fn delete_moves_files_and_folders_to_the_trash() {
    let f = Fixture::new();

    assert_eq!(f.h.ok("delete_path", json!({ "path": f.root.join("a.http") }))["kind"], "trashed");
    assert_eq!(f.h.ok("delete_path", json!({ "path": f.root.join("dir") }))["kind"], "trashed");

    assert!(!f.root.join("a.http").exists() && !f.root.join("dir").exists());
    assert_eq!(f.h.trashed(), vec!["a.http", "dir"]);
}

#[test]
fn delete_reports_an_unavailable_trash_and_leaves_everything_in_place() {
    let f = Fixture::new();
    f.h.trash_unavailable();

    assert_eq!(f.h.ok("delete_path", json!({ "path": f.root.join("a.http") })), json!({ "kind": "trashUnavailable" }));
    assert_eq!(f.h.ok("delete_path", json!({ "path": f.root.join("dir") })), json!({ "kind": "trashUnavailable" }));

    assert_eq!(std::fs::read_to_string(f.root.join("a.http")).unwrap(), "GET https://a\n");
    assert_eq!(std::fs::read_to_string(f.root.join("dir/inner.http")).unwrap(), "GET https://inner\n");
}

impl Fixture {
    /// Moves `name` to the trash, returning the trash item `restore_from_trash` names.
    fn trash(&self, name: &str) -> serde_json::Value {
        let out = self.h.ok("delete_path", json!({ "path": self.root.join(name) }));
        assert_eq!(out["kind"], "trashed", "{out}");
        assert!(out["item"].is_string(), "the trash reported its item: {out}");
        out["item"].clone()
    }

    fn restore(&self, item: &serde_json::Value, name: &str) -> serde_json::Value {
        self.h.ok("restore_from_trash", json!({ "item": item, "path": self.root.join(name) }))
    }
}

#[test]
fn restore_puts_trashed_files_and_folders_back_at_their_paths() {
    let f = Fixture::new();
    let file = f.trash("a.http");
    let dir = f.trash("dir");

    assert_eq!(f.restore(&file, "a.http"), "restored");
    assert_eq!(f.restore(&dir, "dir"), "restored");

    assert_eq!(std::fs::read_to_string(f.root.join("a.http")).unwrap(), "GET https://a\n");
    assert_eq!(std::fs::read_to_string(f.root.join("dir/inner.http")).unwrap(), "GET https://inner\n");
    assert!(f.h.trashed().is_empty(), "nothing left in the trash");
}

#[test]
fn restore_never_overwrites_a_taken_path() {
    let f = Fixture::new();
    let file = f.trash("a.http");
    let dir = f.trash("dir");
    std::fs::write(f.root.join("a.http"), "GET https://newer\n").unwrap();
    std::fs::write(f.root.join("dir"), "a file where the folder was\n").unwrap();

    assert_eq!(f.restore(&file, "a.http"), "pathTaken");
    assert_eq!(f.restore(&dir, "dir"), "pathTaken");

    assert_eq!(std::fs::read_to_string(f.root.join("a.http")).unwrap(), "GET https://newer\n");
    assert_eq!(std::fs::read_to_string(f.root.join("dir")).unwrap(), "a file where the folder was\n");
    assert_eq!(f.h.trashed(), vec!["a.http", "dir"], "both stay in the trash");
}

#[test]
fn restore_reports_an_item_no_longer_in_the_trash() {
    let f = Fixture::new();
    let file = f.trash("a.http");
    std::fs::remove_file(f.h.trash_bin.path().join("a.http")).unwrap();

    assert_eq!(f.restore(&file, "a.http"), "notInTrash");
    assert_eq!(f.restore(&json!("never trashed"), "b.http"), "notInTrash");

    assert!(!f.root.join("a.http").exists());
}

#[test]
fn restore_takes_back_only_items_in_the_trash() {
    let f = Fixture::new();
    std::fs::write(f.root.join("b.http"), "GET https://b\n").unwrap();
    let file = f.trash("a.http");
    let nested = f.h.trash_bin.path().join("x");
    std::fs::create_dir(&nested).unwrap();
    std::fs::write(nested.join("c.http"), "GET https://c\n").unwrap();
    // The trash folder, then up to the root and down to b.http. Canonical, as the root
    // is: `..` follows the real folders (macOS's /var is /private/var), and on Windows
    // the walk ends at the drive's root, which keeps its prefix.
    let bin = f.h.trash_bin.path().canonicalize().unwrap();
    let below_root: PathBuf =
        f.root.join("b.http").components().filter(|c| matches!(c, Component::Normal(_))).collect();
    let up = bin
        .components()
        .filter(|c| matches!(c, Component::Normal(_)))
        .fold(bin.clone(), |p, _| p.join(".."))
        .join(below_root);
    assert!(up.exists(), "{}", up.display());

    // Paths that aren't items in the trash folder: a workspace file, a path the
    // trash folder's name only leads to, and something inside an item.
    for item in [json!(f.root.join("b.http")), json!(up), json!(nested.join("c.http")), json!("")] {
        assert_eq!(f.restore(&item, "c.http"), "notInTrash", "{item}");
    }

    assert_eq!(std::fs::read_to_string(f.root.join("b.http")).unwrap(), "GET https://b\n");
    assert!(nested.join("c.http").exists() && !f.root.join("c.http").exists());
    assert_eq!(f.restore(&file, "a.http"), "restored");
}

#[test]
fn entries_trashed_under_one_name_restore_to_their_own_paths() {
    let f = Fixture::new();
    std::fs::write(f.root.join("dir/a.http"), "GET https://dir-a\n").unwrap();
    let outer = f.trash("a.http");
    let inner = f.trash("dir/a.http");
    assert_ne!(outer, inner);

    assert_eq!(f.restore(&inner, "dir/a.http"), "restored");
    assert_eq!(f.restore(&outer, "a.http"), "restored");

    assert_eq!(std::fs::read_to_string(f.root.join("a.http")).unwrap(), "GET https://a\n");
    assert_eq!(std::fs::read_to_string(f.root.join("dir/a.http")).unwrap(), "GET https://dir-a\n");
}

#[test]
fn watcher_ignores_our_own_restores() {
    use std::time::Duration;
    use tauri::Listener;
    let f = Fixture::new();
    let file = f.trash("a.http");
    let dir = f.trash("dir");
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    f.h.webview.listen_any("workspace-changed", move |e| {
        let _ = tx.send(e.payload().to_string());
    });
    super::changed_paths(&rx, Duration::from_millis(600));

    f.restore(&file, "a.http");
    f.restore(&dir, "dir");

    let own = super::changed_paths(&rx, Duration::from_secs(2));
    assert!(own.is_empty(), "own restores were reported: {own:?}");
}

#[test]
fn delete_permanently_unlinks_files_and_folders() {
    let f = Fixture::new();

    f.h.ok("delete_permanently", json!({ "path": f.root.join("a.http") }));
    f.h.ok("delete_permanently", json!({ "path": f.root.join("dir") }));

    assert!(!f.root.join("a.http").exists() && !f.root.join("dir").exists());
    assert!(f.h.trashed().is_empty(), "nothing went through the trash");
    assert!(f.h.call("delete_permanently", json!({ "path": f.root.join("a.http") })).is_err(), "already gone");
}

#[test]
fn delete_permanently_stays_inside_the_workspace() {
    let f = Fixture::new();
    let out = tempfile::tempdir().unwrap();
    let outside = out.path().canonicalize().unwrap();
    std::fs::write(outside.join("x.http"), "GET https://x\n").unwrap();

    let err = f.h.call("delete_permanently", json!({ "path": outside.join("x.http") })).unwrap_err();
    assert!(err.as_str().unwrap().contains("outside the workspace"), "{err}");
    assert!(
        f.h.call("delete_permanently", json!({ "path": f.root })).is_err(),
        "the workspace itself can't be deleted"
    );
    assert!(f.root.join("a.http").exists() && outside.join("x.http").exists());

    // A symlinked folder pointing outside: only the link goes.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, f.root.join("link")).unwrap();
        f.h.ok("delete_permanently", json!({ "path": f.root.join("link") }));
        assert!(std::fs::symlink_metadata(f.root.join("link")).is_err());
        assert!(outside.join("x.http").exists(), "the link's target is untouched");
    }
}

#[test]
fn watcher_ignores_our_own_deletes() {
    use std::time::Duration;
    use tauri::Listener;
    let f = Fixture::new();
    std::fs::write(f.root.join("b.http"), "GET https://b\n").unwrap();
    std::fs::create_dir(f.root.join("gone")).unwrap();
    std::fs::write(f.root.join("gone/inner.http"), "GET https://gone\n").unwrap();
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    f.h.webview.listen_any("workspace-changed", move |e| {
        let _ = tx.send(e.payload().to_string());
    });
    super::changed_paths(&rx, Duration::from_millis(600));

    f.h.ok("delete_path", json!({ "path": f.root.join("a.http") }));
    f.h.ok("delete_path", json!({ "path": f.root.join("dir") }));
    f.h.ok("delete_permanently", json!({ "path": f.root.join("b.http") }));
    f.h.ok("delete_permanently", json!({ "path": f.root.join("gone") }));

    let own = super::changed_paths(&rx, Duration::from_secs(2));
    assert!(own.is_empty(), "own deletes were reported: {own:?}");
}
