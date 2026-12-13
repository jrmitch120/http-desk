//! The app's socket on macOS and Linux: a Unix domain socket named by the app's
//! process id, in a folder only the user can open. The folder is what keeps other
//! users out; whoever can connect still needs a Terminal's token.

use std::ffi::OsString;
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::Serve;

/// How long a connection has to send its request: a client that connects and says
/// nothing doesn't keep a thread for good.
const REQUEST_WITHIN: Duration = Duration::from_secs(5);

/// The folder the socket goes in: `httpdesk-<user id>` under `$XDG_RUNTIME_DIR`, else
/// `$TMPDIR`, else `/tmp`. Not the config folder: a socket's path is at most 104 bytes
/// on macOS, and that one is long already.
pub fn folder() -> PathBuf {
    let variable = |name| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = variable("XDG_RUNTIME_DIR").or_else(|| variable("TMPDIR")).unwrap_or_else(|| PathBuf::from("/tmp"));
    base.join(format!("httpdesk-{}", user()))
}

/// The user the app runs as.
fn user() -> u32 {
    // SAFETY: geteuid takes nothing, touches no memory and can't fail.
    unsafe { libc::geteuid() }
}

impl super::Connection for UnixStream {
    /// The other end has closed when there is nothing more to read, asked without waiting
    /// for more (so a client that only stops writing counts as gone: the CLI never does).
    fn hung_up(&mut self) -> bool {
        let mut byte = 0u8;
        let look = libc::MSG_PEEK | libc::MSG_DONTWAIT;
        // SAFETY: recv writes at most one byte, into `byte`, from a socket this holds open;
        // with these flags it takes nothing off the connection and doesn't wait.
        let read = unsafe { libc::recv(self.as_raw_fd(), std::ptr::addr_of_mut!(byte).cast(), 1, look) };
        match read {
            0 => true,
            read if read > 0 => false,
            _ => !matches!(io::Error::last_os_error().kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted),
        }
    }
}

/// A listening socket. Dropping it stops listening and removes the socket's file.
pub struct Socket {
    path: PathBuf,
    closed: Arc<AtomicBool>,
    /// The folder [`new_folder`] made for the socket, which goes with it.
    made: Option<PathBuf>,
}

impl Socket {
    /// Listens on `<folder>/<process id>.sock`, handing each connection to `serve` on a
    /// thread of its own. Makes `folder` if it isn't there, for the user alone, and
    /// refuses one that is someone else's (`/tmp` is everyone's to write in). A socket a
    /// crashed run left under this name, or any whose process has gone, is removed first.
    ///
    /// When `folder` is refused (another user made it first), the socket goes in a new
    /// folder beside it with a random name instead, made here for the user alone and
    /// removed with the socket (ADR-0016, #350).
    pub fn open(folder: PathBuf, serve: Serve) -> io::Result<Self> {
        let (folder, made) = match private_folder(&folder) {
            Ok(()) => (folder, false),
            Err(refused) => {
                let beside = new_folder(&folder).map_err(|e| {
                    io::Error::new(
                        refused.kind(),
                        format!("{refused}, and a new folder couldn't be made beside it: {e}"),
                    )
                })?;
                (beside, true)
            }
        };
        let opened = Self::listen(&folder, serve);
        if made && opened.is_err() {
            let _ = std::fs::remove_dir(&folder);
        }
        let mut socket = opened?;
        socket.made = made.then_some(folder);
        Ok(socket)
    }

    fn listen(folder: &Path, serve: Serve) -> io::Result<Self> {
        remove_stale(folder);
        let path = folder.join(format!("{}.sock", std::process::id()));
        let listener = UnixListener::bind(&path).map_err(|e| unbound(&path, e))?;
        let closed = Arc::new(AtomicBool::new(false));
        let stop = closed.clone();
        std::thread::spawn(move || {
            for connection in listener.incoming() {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(connection) = connection else { continue };
                let _ = connection.set_read_timeout(Some(REQUEST_WITHIN));
                let serve = serve.clone();
                std::thread::spawn(move || serve(Box::new(connection)));
            }
        });
        Ok(Socket { path, closed, made: None })
    }

    /// The socket's path: what `HTTPDESK_SOCKET` holds.
    pub fn address(&self) -> OsString {
        self.path.clone().into_os_string()
    }
}

impl Drop for Socket {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::SeqCst);
        // The listening thread is waiting for a connection: this one lets it see it's over.
        let _ = UnixStream::connect(&self.path);
        let _ = std::fs::remove_file(&self.path);
        if let Some(folder) = &self.made {
            let _ = std::fs::remove_dir(folder);
        }
    }
}

/// Makes a new folder beside `refused`, named after it with a random end, for this user
/// alone. Only a folder this call creates is used: one that is there already is someone
/// else's, whatever it looks like, so another name is tried. No one can guess the name
/// before it is made, and in a sticky folder such as `/tmp` no one else can move it away.
fn new_folder(refused: &Path) -> io::Result<PathBuf> {
    let name = refused.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let mut tries = 0;
    loop {
        // 16 hex digits: unguessable, and short, since the socket's path has a limit.
        let random = &httpdesk_core::live::new_token()[..16];
        let folder = refused.with_file_name(format!("{name}-{random}"));
        match std::fs::DirBuilder::new().mode(0o700).create(&folder) {
            Ok(()) => return Ok(folder),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && tries < 8 => tries += 1,
            Err(e) => return Err(e),
        }
    }
}

/// Why the socket couldn't be made at `path`, said with the path.
fn unbound(path: &Path, e: io::Error) -> io::Error {
    let message = match e.kind() {
        // What a path longer than a socket's may be is refused with (104 bytes on macOS, 108 on Linux).
        io::ErrorKind::InvalidInput => format!("the socket's path is too long: {}", path.display()),
        _ => format!("a socket couldn't be made at {}: {e}", path.display()),
    };
    io::Error::new(e.kind(), message)
}

/// Makes sure `folder` is a real folder of this user's that no one else can open.
fn private_folder(folder: &Path) -> io::Result<()> {
    match std::fs::DirBuilder::new().mode(0o700).create(folder) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    // Not followed: a link someone else put there is not our folder.
    let meta = std::fs::symlink_metadata(folder)?;
    if !meta.is_dir() || meta.uid() != user() {
        let message = format!("{} isn't a folder of this user's", folder.display());
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, message));
    }
    if meta.mode() & 0o077 != 0 {
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Removes the sockets in `folder` that no running app listens on: this process's own
/// name (a crashed run had the same process id) and those of processes that have gone.
fn remove_stale(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for path in entries.flatten().map(|e| e.path()) {
        let process = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_suffix(".sock"))
            .and_then(|pid| pid.parse::<u32>().ok());
        if process.is_some_and(|pid| pid == std::process::id() || gone(pid)) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Whether no process has id `pid`.
fn gone(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else { return true };
    if pid <= 0 {
        return true;
    }
    // SAFETY: kill with signal 0 sends nothing; it only says whether `pid` (above 0: one
    // process, never a group) could be signalled.
    let missing = unsafe { libc::kill(pid, 0) } == -1;
    missing && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
}
