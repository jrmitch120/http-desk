//! The app's socket on Windows: a named pipe with a random name, made new each time
//! the app opens it. Its access list admits the user the app runs as and no one else,
//! and it refuses clients on other machines. Whoever can connect still needs a
//! Terminal's token.
//!
//! Each connection gets an instance of the pipe to itself. The next instance is made
//! before a connection is served, so while the app listens the pipe is never missing,
//! only busy for a moment (the CLI tries a busy pipe again).

use std::ffi::OsString;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    GetLastError, LocalFree, ERROR_BROKEN_PIPE, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PeekNamedPipe, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use super::Serve;

/// How long a connection has to send its request: a client that connects and says
/// nothing doesn't keep a thread for good.
const REQUEST_WITHIN: Duration = Duration::from_secs(5);

/// What a pipe instance holds of each direction before the writer waits for the reader.
const BUFFER_BYTES: u32 = 64 * 1024;

/// Nothing on Windows: a pipe is in no folder. (The Unix socket's is asked for here.)
pub fn folder() -> PathBuf {
    PathBuf::new()
}

/// A listening pipe. Dropping it stops listening, and the pipe is gone once the
/// connections already made have ended.
pub struct Socket {
    name: OsString,
    closed: Arc<AtomicBool>,
    listening: Option<JoinHandle<()>>,
}

impl Socket {
    /// Listens on a pipe with a new random name, handing each connection to `serve` on
    /// a thread of its own. `_folder` is the Unix socket's: a pipe has none.
    pub fn open(_folder: PathBuf, serve: Serve) -> io::Result<Self> {
        // As long as a token: a name no other program can make first, or find by guessing.
        let name = format!(r"\\.\pipe\httpdesk-{}", httpdesk_core::live::new_token());
        let pipe = Pipe { name: wide(&name), admitted: wide(&only(&user()?)) };
        let first = pipe.instance(true)?;
        let closed = Arc::new(AtomicBool::new(false));
        let stop = closed.clone();
        let listening = std::thread::spawn(move || {
            let mut next = first;
            loop {
                let connected = connect(&next);
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                // The instance after this one is there before this connection is served.
                let connection = match pipe.instance(false) {
                    Ok(instance) => std::mem::replace(&mut next, instance),
                    Err(_) => {
                        // No other instance could be made: this one hangs up and listens again.
                        // SAFETY: `next` is an open pipe handle of this thread's.
                        unsafe { DisconnectNamedPipe(raw(&next)) };
                        std::thread::sleep(Duration::from_millis(100));
                        continue;
                    }
                };
                if connected {
                    let serve = serve.clone();
                    std::thread::spawn(move || serve(Box::new(Connection::new(connection))));
                }
            }
        });
        Ok(Socket { name: name.into(), closed, listening: Some(listening) })
    }

    /// The pipe's name: what `HTTPDESK_SOCKET` holds.
    pub fn address(&self) -> OsString {
        self.name.clone()
    }
}

impl Drop for Socket {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::SeqCst);
        let Some(listening) = self.listening.take() else { return };
        // The listening thread is waiting for a connection: this one lets it see it's over.
        // It is waited for, so no instance is left listening once this returns.
        while !listening.is_finished() {
            drop(std::fs::OpenOptions::new().read(true).write(true).open(&self.name));
            std::thread::sleep(Duration::from_millis(1));
        }
        let _ = listening.join();
    }
}

/// The pipe's name and who may open it, as the system calls take them.
struct Pipe {
    name: Vec<u16>,
    /// The security descriptor, written out (SDDL).
    admitted: Vec<u16>,
}

impl Pipe {
    /// A new instance of the pipe, waiting for a connection. The `first` is made only if
    /// no pipe of this name exists: one that another program made is never joined.
    fn instance(&self, first: bool) -> io::Result<OwnedHandle> {
        let descriptor = Descriptor::read(&self.admitted)?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            // Not handed to the programs the app starts: a Terminal's shell reaches the pipe by its name.
            bInheritHandle: 0,
        };
        let only_first = if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        // SAFETY: `name` ends with a 0; `attributes` and the descriptor it points to
        // outlive the call, which copies what it keeps.
        let pipe = unsafe {
            CreateNamedPipeW(
                self.name.as_ptr(),
                PIPE_ACCESS_DUPLEX | only_first,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                BUFFER_BYTES,
                BUFFER_BYTES,
                0,
                &attributes,
            )
        };
        if pipe == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `pipe` is a handle just made, owned by nothing else.
        Ok(unsafe { OwnedHandle::from_raw_handle(pipe) })
    }
}

/// Waits for a client on `instance`. Whether one is connected.
fn connect(instance: &OwnedHandle) -> bool {
    // SAFETY: `instance` is an open pipe handle; with no OVERLAPPED the call waits.
    let connected = unsafe { ConnectNamedPipe(raw(instance), std::ptr::null_mut()) } != 0;
    // A client that connected before the call is connected all the same.
    // SAFETY: GetLastError takes nothing and reads this thread's last error.
    connected || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED
}

fn raw(handle: &OwnedHandle) -> HANDLE {
    handle.as_raw_handle()
}

/// `text` as the system calls take it: UTF-16 with a 0 at the end.
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// The security descriptor (SDDL) of a pipe that `user` owns and only `user` may open:
/// a protected access list with one entry, all access for that user.
fn only(user: &str) -> String {
    format!("O:{user}D:P(A;;GA;;;{user})")
}

/// The user the app runs as: its security identifier, written out (`S-1-5-21-…`).
fn user() -> io::Result<String> {
    let mut token: HANDLE = std::ptr::null_mut();
    // SAFETY: GetCurrentProcess can't fail; `token` is a place for the handle.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `token` is a handle just opened, owned by nothing else.
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let mut size = 0;
    // Fails, saying how much room the answer takes.
    // SAFETY: no buffer is given, and its length is 0.
    unsafe { GetTokenInformation(raw(&token), TokenUser, std::ptr::null_mut(), 0, &mut size) };
    // u64s, so the TOKEN_USER at the start is aligned.
    let mut buffer = vec![0u64; (size as usize).div_ceil(8).max(1)];
    let room = (buffer.len() * 8) as u32;
    // SAFETY: `buffer` is `room` writable bytes.
    if unsafe { GetTokenInformation(raw(&token), TokenUser, buffer.as_mut_ptr().cast(), room, &mut size) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the call succeeded, so `buffer` starts with a TOKEN_USER whose identifier
    // points into `buffer`, which lives to the end of this function.
    let sid = unsafe { (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid };
    let mut written: *mut u16 = std::ptr::null_mut();
    // SAFETY: `sid` is a valid identifier (above); `written` is a place for the text's address.
    if unsafe { ConvertSidToStringSidW(sid, &mut written) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `written` is 0-terminated UTF-16 the call allocated; it is read up to
    // the 0 and then freed, once, as the call's documentation says to.
    let text = unsafe {
        let length = (0..).take_while(|&i| *written.add(i) != 0).count();
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(written, length));
        LocalFree(written.cast());
        text
    };
    Ok(text)
}

/// A security descriptor the system allocated, freed when dropped.
struct Descriptor(PSECURITY_DESCRIPTOR);

impl Descriptor {
    /// The descriptor `sddl` (0-terminated) writes out.
    fn read(sddl: &[u16]) -> io::Result<Self> {
        let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        // SAFETY: `sddl` ends with a 0; `descriptor` is a place for the address; no size is asked for.
        let read = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        };
        if read == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Descriptor(descriptor))
    }
}

impl Drop for Descriptor {
    fn drop(&mut self) {
        // SAFETY: the address came from ConvertStringSecurityDescriptorToSecurityDescriptorW,
        // which says to free it this way; it is freed once.
        unsafe { LocalFree(self.0) };
    }
}

/// One client's end of the pipe. A read waits [`REQUEST_WITHIN`] at most.
struct Connection {
    pipe: File,
    /// Whether a reply was written, which the client is given time to read.
    replied: bool,
}

impl Connection {
    fn new(instance: OwnedHandle) -> Self {
        Connection { pipe: File::from(instance), replied: false }
    }

    /// How many bytes the client has sent that weren't read yet. An error once the
    /// client has closed its end and all it sent was read (`BrokenPipe`).
    fn unread(&self) -> io::Result<u32> {
        let mut unread = 0;
        // SAFETY: the handle is this connection's open pipe; nothing is copied out
        // (no buffer), and `unread` is a place for the count.
        let looked = unsafe {
            PeekNamedPipe(
                self.pipe.as_raw_handle(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut unread,
                std::ptr::null_mut(),
            )
        };
        if looked == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unread)
    }

    /// Waits, [`REQUEST_WITHIN`] at most, until `done` holds of what [`Connection::unread`]
    /// says. Whether it came to hold.
    fn wait_until(&self, done: impl Fn(&io::Result<u32>) -> bool) -> bool {
        let waited_until = Instant::now() + REQUEST_WITHIN;
        let mut pause = Duration::from_millis(1);
        while !done(&self.unread()) {
            if Instant::now() >= waited_until {
                return false;
            }
            std::thread::sleep(pause);
            pause = (pause * 2).min(Duration::from_millis(20));
        }
        true
    }
}

impl super::Connection for Connection {
    /// The client has closed its end once the pipe can't be looked into any more.
    fn hung_up(&mut self) -> bool {
        self.unread().is_err()
    }
}

impl Read for Connection {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        // Waited for here, where the wait has an end: a read of the pipe itself has none.
        if !self.wait_until(|unread| !matches!(unread, Ok(0))) {
            return Err(io::ErrorKind::TimedOut.into());
        }
        match self.unread() {
            Ok(_) => self.pipe.read(buffer),
            // The client closed its end: the end of what it sent.
            Err(e) if e.raw_os_error() == Some(ERROR_BROKEN_PIPE as i32) => Ok(0),
            Err(e) => Err(e),
        }
    }
}

impl Write for Connection {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let written = self.pipe.write(bytes)?;
        self.replied = true;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        if self.replied {
            // The client closes its end once it has read the reply: until then (and not
            // for good, should it never) this end stays open, so the reply isn't lost.
            self.wait_until(Result::is_err);
        }
    }
}
