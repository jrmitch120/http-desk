//! Deleting workspace entries. `delete_path` only ever moves to the OS trash;
//! when the trash can't take an entry it reports that instead of unlinking,
//! and the UI asks before calling `delete_permanently`. Undo of a Delete brings
//! a trashed entry back with `restore`, never over anything at its path.

use std::path::Path;
use std::sync::{Arc, RwLock};

use serde::Serialize;

/// The trash `delete_path` moves entries to, and `restore_from_trash` takes them back from.
pub trait TrashBin: Send + Sync {
    /// Moves one file or folder to the trash. Returns the identifier of its item there,
    /// which `restore` takes, or None where the item can't be found again to restore.
    fn trash(&self, path: &Path) -> Result<Option<String>, String>;

    /// Moves trash item `item` back to `to`, its path before it was trashed: never over
    /// anything there (`PathTaken`), and `NotInTrash` when the trash no longer holds it.
    fn restore(&self, item: &str, to: &Path) -> Result<RestoreOutcome, String>;
}

/// The trash `delete_path` and `restore_from_trash` use. Replaceable, so tests never
/// touch the user's real Trash: test builds start with a trash that always fails.
pub struct Trash(RwLock<Arc<dyn TrashBin>>);

impl Default for Trash {
    fn default() -> Self {
        #[cfg(not(test))]
        let bin: Arc<dyn TrashBin> = Arc::new(OsTrash);
        #[cfg(test)]
        let bin: Arc<dyn TrashBin> = Arc::new(NoTrash);
        Trash(RwLock::new(bin))
    }
}

impl Trash {
    #[cfg(test)]
    pub fn replace(&self, bin: impl TrashBin + 'static) {
        *self.0.write().unwrap() = Arc::new(bin);
    }

    /// The current trash, for moving entries off the calling thread.
    pub fn get(&self) -> Arc<dyn TrashBin> {
        self.0.read().unwrap().clone()
    }
}

/// A trash that takes nothing, like a volume without one.
#[cfg(test)]
pub struct NoTrash;

#[cfg(test)]
impl TrashBin for NoTrash {
    fn trash(&self, _: &Path) -> Result<Option<String>, String> {
        Err("the OS trash is off in tests".to_string())
    }
    fn restore(&self, _: &str, _: &Path) -> Result<RestoreOutcome, String> {
        Ok(RestoreOutcome::NotInTrash)
    }
}

/// The OS trash, through the `trash` crate. On Windows and Linux its items can be
/// listed and restored; on macOS the crate can't find them again (#417), so nothing
/// trashed there names an item.
#[cfg_attr(test, allow(dead_code))]
pub struct OsTrash;

impl TrashBin for OsTrash {
    fn trash(&self, path: &Path) -> Result<Option<String>, String> {
        trash::delete(path).map_err(|e| e.to_string())?;
        Ok(os::item_of(path))
    }

    fn restore(&self, item: &str, to: &Path) -> Result<RestoreOutcome, String> {
        os::restore(item, to)
    }
}

#[cfg(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android"))))]
#[cfg_attr(test, allow(dead_code))]
mod os {
    use std::path::Path;

    use trash::os_limited;

    use super::RestoreOutcome;

    /// The trash item `path` just became: the latest one trashed from that path.
    /// None if the trash can't be listed.
    pub fn item_of(path: &Path) -> Option<String> {
        let path = canonical_parent(path);
        os_limited::list()
            .ok()?
            .into_iter()
            .filter(|i| i.original_path() == path)
            .max_by_key(|i| i.time_deleted)
            .map(|i| i.id.to_string_lossy().into_owned())
    }

    pub fn restore(item: &str, to: &Path) -> Result<RestoreOutcome, String> {
        let list = os_limited::list().map_err(|e| e.to_string())?;
        let Some(found) = list.into_iter().find(|i| i.id.to_string_lossy() == item) else {
            return Ok(RestoreOutcome::NotInTrash);
        };
        if found.original_path() != canonical_parent(to) {
            return Ok(RestoreOutcome::NotInTrash);
        }
        // The crate reserves the path before moving (create_new on Linux, an existence
        // check on Windows) and reports a collision instead of overwriting.
        match os_limited::restore_all([found]) {
            Ok(()) => Ok(RestoreOutcome::Restored),
            Err(trash::Error::RestoreCollision { .. }) => Ok(RestoreOutcome::PathTaken),
            Err(e) => Err(e.to_string()),
        }
    }

    /// `path` with its folder resolved, as the trash records where an item came from.
    fn canonical_parent(path: &Path) -> std::path::PathBuf {
        match (path.parent().and_then(|p| p.canonicalize().ok()), path.file_name()) {
            (Some(parent), Some(name)) => parent.join(name),
            _ => path.to_path_buf(),
        }
    }
}

/// macOS: the `trash` crate can't list or restore items (#417 adds it), so Undo
/// names what's in the Trash instead.
#[cfg(not(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android")))))]
#[cfg_attr(test, allow(dead_code))]
mod os {
    use std::path::Path;

    use super::RestoreOutcome;

    pub fn item_of(_: &Path) -> Option<String> {
        None
    }

    pub fn restore(_: &str, _: &Path) -> Result<RestoreOutcome, String> {
        Err("Restoring from the Trash isn't supported on this system".into())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DeleteOutcome {
    /// In the trash: `item` names it for `restore_from_trash`, where it can be found again.
    Trashed { item: Option<String> },
    /// The trash refused the entry; it is still in place.
    TrashUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RestoreOutcome {
    Restored,
    /// Something is at the path now; it was left alone and the item stays in the trash.
    PathTaken,
    /// The trash no longer holds the item (emptied, or restored already).
    NotInTrash,
}

/// Moves `path` to the trash. Never unlinks anything.
pub fn to_trash(trash: &dyn TrashBin, path: &Path) -> Result<DeleteOutcome, String> {
    std::fs::symlink_metadata(path).map_err(|e| format!("Could not delete {}: {e}", path.display()))?;
    Ok(match trash.trash(path) {
        Ok(item) => DeleteOutcome::Trashed { item },
        Err(_) => DeleteOutcome::TrashUnavailable,
    })
}

/// Moves trash item `item` back to `to`, its path before. Never over anything at `to`.
pub fn restore(trash: &dyn TrashBin, item: &str, to: &Path) -> Result<RestoreOutcome, String> {
    if std::fs::symlink_metadata(to).is_ok() {
        return Ok(RestoreOutcome::PathTaken);
    }
    trash.restore(item, to).map_err(|e| format!("Could not restore {}: {e}", to.display()))
}

/// Unlinks `path` for good. A symlink is removed itself, never what it points to.
pub fn delete_permanently(path: &Path) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("Could not delete {}: {e}", path.display());
    if std::fs::symlink_metadata(path).map_err(fail)?.is_dir() {
        std::fs::remove_dir_all(path).map_err(fail)
    } else {
        std::fs::remove_file(path).map_err(fail)
    }
}
