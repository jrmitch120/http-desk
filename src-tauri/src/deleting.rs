//! Deleting workspace entries. `delete_path` only ever moves to the OS trash;
//! when the trash can't take an entry it reports that instead of unlinking,
//! and the UI asks before calling `delete_permanently`. Undo of a Delete brings
//! a trashed entry back with `restore`, never over anything at its path.

use std::path::{Path, PathBuf};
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
        let bin: Arc<dyn TrashBin> = os::trash_bin();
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

/// A trash that is a folder, whose items are the paths entries were moved to in it:
/// the macOS Trash. `put` moves an entry in (the OS half); taking it back is
/// a rename here, refused for anything that isn't directly in a trash folder.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // Only macOS trashes this way; tests use it everywhere.
pub trait TrashFolder: Send + Sync {
    /// Moves `path` into the trash. Returns where it went, or None if the trash didn't say.
    fn put(&self, path: &Path) -> Result<Option<PathBuf>, String>;

    /// Whether `dir` is a trash folder `put` moves entries into.
    fn is_trash(&self, dir: &Path) -> bool;
}

/// The [`TrashBin`] over a [`TrashFolder`]. Its items are paths in the trash folder.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // Only macOS trashes this way; tests use it everywhere.
pub struct FolderTrash<F>(pub F);

impl<F: TrashFolder> TrashBin for FolderTrash<F> {
    fn trash(&self, path: &Path) -> Result<Option<String>, String> {
        // An item that isn't text can't be named to restore_from_trash; Undo then
        // names it as in the Trash instead.
        Ok(self.0.put(path)?.and_then(|item| item.into_os_string().into_string().ok()))
    }

    fn restore(&self, item: &str, to: &Path) -> Result<RestoreOutcome, String> {
        let item = Path::new(item);
        // Only an entry directly in a trash folder: never `..`, nor anything inside
        // an item, nor any other path the frontend might name.
        let in_trash = item.is_absolute()
            && matches!(item.components().next_back(), Some(std::path::Component::Normal(_)))
            && item.parent().is_some_and(|dir| self.0.is_trash(dir));
        if !in_trash || std::fs::symlink_metadata(item).is_err() {
            return Ok(RestoreOutcome::NotInTrash);
        }
        match rename_no_replace(item, to) {
            Ok(()) => Ok(RestoreOutcome::Restored),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(RestoreOutcome::PathTaken),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && std::fs::symlink_metadata(item).is_err() => {
                Ok(RestoreOutcome::NotInTrash)
            }
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Renames `from` to `to`, failing with `AlreadyExists` when anything is at `to`,
/// an empty folder included (which a plain rename would replace). Atomic where the
/// file system can do it; elsewhere a check just before the rename.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn rename_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(done) = rename_excl(from, to) {
        return done;
    }
    if std::fs::symlink_metadata(to).is_ok() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    std::fs::rename(from, to)
}

/// An atomic rename that never replaces `to`, or None where the system or the
/// file system has none.
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn rename_excl(from: &Path, to: &Path) -> Option<std::io::Result<()>> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let (Ok(from), Ok(to)) = (CString::new(from.as_os_str().as_bytes()), CString::new(to.as_os_str().as_bytes()))
    else {
        return Some(Err(std::io::ErrorKind::InvalidInput.into()));
    };
    // SAFETY: both are NUL-terminated paths that live across the call.
    #[cfg(target_os = "linux")]
    let status =
        unsafe { libc::renameat2(libc::AT_FDCWD, from.as_ptr(), libc::AT_FDCWD, to.as_ptr(), libc::RENAME_NOREPLACE) };
    // SAFETY: as above.
    #[cfg(target_os = "macos")]
    let status = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    if status == 0 {
        return Some(Ok(()));
    }
    let err = std::io::Error::last_os_error();
    match err.raw_os_error() {
        Some(libc::EINVAL | libc::ENOSYS | libc::ENOTSUP) => None,
        _ => Some(Err(err)),
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
#[allow(dead_code)]
fn rename_excl(_: &Path, _: &Path) -> Option<std::io::Result<()>> {
    None
}

/// The OS trash on Windows and Linux, through the `trash` crate, which lists and
/// restores its items.
#[cfg(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android"))))]
#[cfg_attr(test, allow(dead_code))]
mod os {
    use std::path::Path;
    use std::sync::Arc;

    use trash::os_limited;

    use super::{RestoreOutcome, TrashBin};

    pub fn trash_bin() -> Arc<dyn TrashBin> {
        Arc::new(OsTrash)
    }

    struct OsTrash;

    impl TrashBin for OsTrash {
        fn trash(&self, path: &Path) -> Result<Option<String>, String> {
            trash::delete(path).map_err(|e| e.to_string())?;
            Ok(item_of(path))
        }

        fn restore(&self, item: &str, to: &Path) -> Result<RestoreOutcome, String> {
            restore(item, to)
        }
    }

    /// The trash item `path` just became: the latest one trashed from that path.
    /// None if the trash can't be listed.
    fn item_of(path: &Path) -> Option<String> {
        let path = canonical_parent(path);
        os_limited::list()
            .ok()?
            .into_iter()
            .filter(|i| i.original_path() == path)
            .max_by_key(|i| i.time_deleted)
            .map(|i| i.id.to_string_lossy().into_owned())
    }

    fn restore(item: &str, to: &Path) -> Result<RestoreOutcome, String> {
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

/// The macOS Trash, through NSFileManager, which says where each entry went (the
/// `trash` crate asks Finder, which doesn't): a [`FolderTrash`], so Undo renames
/// the item back.
#[cfg(target_os = "macos")]
#[cfg_attr(test, allow(dead_code))]
mod os {
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    use objc2_foundation::{NSFileManager, NSSearchPathDirectory, NSSearchPathDomainMask, NSURL};

    use super::{FolderTrash, TrashBin, TrashFolder};

    pub fn trash_bin() -> Arc<dyn TrashBin> {
        Arc::new(FolderTrash(MacTrash))
    }

    struct MacTrash;

    impl TrashFolder for MacTrash {
        fn put(&self, path: &Path) -> Result<Option<PathBuf>, String> {
            let url = NSURL::from_file_path(path).ok_or_else(|| format!("{} is not a file path", path.display()))?;
            let mut went = None;
            NSFileManager::defaultManager()
                .trashItemAtURL_resultingItemURL_error(&url, Some(&mut went))
                .map_err(|e| e.localizedDescription().to_string())?;
            Ok(went.and_then(|u| u.to_file_path()))
        }

        /// Whether `dir` is the Trash of its volume: ~/.Trash on the startup disk,
        /// .Trashes/<uid> on others.
        fn is_trash(&self, dir: &Path) -> bool {
            let Some(url) = NSURL::from_directory_path(dir) else { return false };
            let trash = NSFileManager::defaultManager().URLForDirectory_inDomain_appropriateForURL_create_error(
                NSSearchPathDirectory::TrashDirectory,
                NSSearchPathDomainMask::UserDomainMask,
                Some(&url),
                false,
            );
            match (trash.ok().and_then(|t| t.to_file_path()), dir.canonicalize()) {
                (Some(trash), Ok(dir)) => trash.canonicalize().is_ok_and(|t| t == dir),
                _ => false,
            }
        }
    }
}

/// Elsewhere (iOS, Android) there's no trash to restore from: Undo names the items
/// as in the trash instead.
#[cfg(not(any(windows, target_os = "macos", all(unix, not(target_os = "ios"), not(target_os = "android")))))]
#[cfg_attr(test, allow(dead_code))]
mod os {
    use std::path::Path;
    use std::sync::Arc;

    use super::{RestoreOutcome, TrashBin};

    pub fn trash_bin() -> Arc<dyn TrashBin> {
        Arc::new(CrateTrash)
    }

    struct CrateTrash;

    impl TrashBin for CrateTrash {
        fn trash(&self, path: &Path) -> Result<Option<String>, String> {
            trash::delete(path).map_err(|e| e.to_string())?;
            Ok(None)
        }

        fn restore(&self, _: &str, _: &Path) -> Result<RestoreOutcome, String> {
            Err("Restoring from the trash isn't supported on this system".into())
        }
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

/// Moves trash item `item` back to `to`, its path before. Never over anything at `to`,
/// a dangling symlink included: checked here first, and again by the trash's own
/// `restore` as it moves the item, for anything that appears in between.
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

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use super::{FolderTrash, RestoreOutcome, TrashBin, TrashFolder};

    struct Folder(PathBuf);

    impl TrashFolder for Folder {
        fn put(&self, path: &Path) -> Result<Option<PathBuf>, String> {
            let item = self.0.join(path.file_name().unwrap());
            std::fs::rename(path, &item).map_err(|e| e.to_string())?;
            Ok(Some(item))
        }
        fn is_trash(&self, dir: &Path) -> bool {
            dir == self.0
        }
    }

    /// A trash whose restore must never be reached.
    #[cfg(unix)]
    struct Untouched;

    #[cfg(unix)]
    impl TrashBin for Untouched {
        fn trash(&self, _: &Path) -> Result<Option<String>, String> {
            unreachable!()
        }
        fn restore(&self, _: &str, _: &Path) -> Result<RestoreOutcome, String> {
            unreachable!("restore over a taken path")
        }
    }

    /// The path counts as taken by anything there, a symlink to nothing included, before
    /// the trash is asked at all.
    #[cfg(unix)]
    #[test]
    fn restore_refuses_a_path_a_dangling_symlink_holds() {
        let ws = tempfile::tempdir().unwrap();
        let to = ws.path().join("a.http");
        std::os::unix::fs::symlink(ws.path().join("gone"), &to).unwrap();
        assert_eq!(super::restore(&Untouched, "item", &to), Ok(RestoreOutcome::PathTaken));
    }

    /// Something turning up at the path between the check and the move is still never
    /// replaced: not a file, and not an empty folder, which a plain rename replaces.
    #[test]
    fn folder_trash_restore_never_replaces_what_is_at_the_path() {
        let ws = tempfile::tempdir().unwrap();
        let bin = tempfile::tempdir().unwrap();
        let trash = FolderTrash(Folder(bin.path().canonicalize().unwrap()));
        let (file, dir) = (ws.path().join("a.http"), ws.path().join("dir"));
        std::fs::write(&file, "old").unwrap();
        std::fs::create_dir(&dir).unwrap();
        let file_item = trash.trash(&file).unwrap().unwrap();
        let dir_item = trash.trash(&dir).unwrap().unwrap();
        std::fs::write(&file, "new").unwrap();
        std::fs::create_dir(&dir).unwrap();

        assert_eq!(trash.restore(&file_item, &file), Ok(RestoreOutcome::PathTaken));
        assert_eq!(trash.restore(&dir_item, &dir), Ok(RestoreOutcome::PathTaken));

        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
        assert!(Path::new(&file_item).exists() && Path::new(&dir_item).is_dir(), "both stay in the trash");
    }

    #[cfg(unix)]
    #[test]
    fn folder_trash_names_no_item_it_cannot_name_as_text() {
        struct Unnamed;
        impl TrashFolder for Unnamed {
            fn put(&self, _: &Path) -> Result<Option<PathBuf>, String> {
                use std::os::unix::ffi::OsStrExt;
                Ok(Some(PathBuf::from(std::ffi::OsStr::from_bytes(b"/trash/\xff.http"))))
            }
            fn is_trash(&self, _: &Path) -> bool {
                true
            }
        }
        assert_eq!(FolderTrash(Unnamed).trash(Path::new("/x/a.http")), Ok(None));
    }
}
