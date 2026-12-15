//! A stand-in for the running app, for the live commands (ADR-0016): a socket that
//! answers each request line with a reply line, as the app's does, and keeps what
//! it was asked. Also reads the sample forwarded commands the shell's and the
//! page's suites read (`forwarded-commands.json` in the core's fixtures), so the
//! CLI is tested on the replies the page really gives.
//! The socket is a Unix domain socket, and on Windows a named pipe, as the app's is.

use std::io::{BufRead, BufReader, Write};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::support::CORE_FIXTURES;

/// The token the fake app's Terminal has.
pub const TOKEN: &str = "the-terminals-token";

pub struct FakeApp {
    _dir: tempfile::TempDir,
    socket: String,
    requests: Arc<Mutex<Vec<Value>>>,
}

impl FakeApp {
    /// An app that answers every request with `reply` (`{"result":…}` or `{"error":…}`).
    pub fn replying(reply: Value) -> Self {
        Self::answering(move |_| Some(reply.clone()))
    }

    /// An app that answers each request with what `answer` makes of it, or, for none,
    /// closes the connection without a word.
    pub fn answering(answer: impl Fn(&Value) -> Option<Value> + Send + 'static) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let (socket, mut listener) = transport::listen(dir.path());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        // Ends with the test process.
        std::thread::spawn(move || {
            while let Some(mut stream) = listener.accept() {
                let mut line = String::new();
                // A connection that sends nothing is the CLI asking whether the app
                // answers (`guide`, `check`): not a request.
                if BufReader::new(&stream).read_line(&mut line).is_err() || line.is_empty() {
                    continue;
                }
                let request: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                let reply = answer(&request);
                seen.lock().unwrap().push(request);
                if let Some(reply) = reply {
                    let _ = writeln!(stream, "{reply}");
                    transport::sent(&stream);
                }
            }
        });
        FakeApp { _dir: dir, socket, requests }
    }

    /// What a Terminal of this app gives its shell.
    pub fn env(&self) -> Vec<(&'static str, String)> {
        vec![("HTTPDESK_SOCKET", self.socket.clone()), ("HTTPDESK_TOKEN", TOKEN.to_string())]
    }

    /// Every request the app got, in order.
    pub fn requests(&self) -> Vec<Value> {
        self.requests.lock().unwrap().clone()
    }
}

/// The fake app's socket: where it listens, and each connection made to it.
#[cfg(unix)]
mod transport {
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::Path;

    pub struct Listener(UnixListener);

    /// Listens in `dir`. Returns what `HTTPDESK_SOCKET` holds for it.
    pub fn listen(dir: &Path) -> (String, Listener) {
        let socket = dir.join("app.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        (socket.to_string_lossy().into_owned(), Listener(listener))
    }

    impl Listener {
        pub fn accept(&mut self) -> Option<UnixStream> {
            self.0.accept().ok().map(|(stream, _)| stream)
        }
    }

    /// A reply was written to `stream`: nothing more to do before it is closed.
    pub fn sent(_stream: &UnixStream) {}
}

/// The fake app's socket on Windows: a named pipe, one instance per connection.
#[cfg(windows)]
mod transport {
    use std::fs::File;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::Path;
    use std::sync::atomic::{AtomicU32, Ordering};

    use windows_sys::Win32::Foundation::{GetLastError, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };

    pub struct Listener {
        name: Vec<u16>,
        /// The instance the next connection is made to.
        next: OwnedHandle,
    }

    /// Listens on a pipe of this fake app's own. Returns what `HTTPDESK_SOCKET` holds for it.
    pub fn listen(_dir: &Path) -> (String, Listener) {
        static APPS: AtomicU32 = AtomicU32::new(0);
        let app = APPS.fetch_add(1, Ordering::Relaxed);
        let socket = format!(r"\\.\pipe\httpdesk-fake-app-{}-{app}", std::process::id());
        let name: Vec<u16> = socket.encode_utf16().chain([0]).collect();
        let next = instance(&name);
        (socket, Listener { name, next })
    }

    fn instance(name: &[u16]) -> OwnedHandle {
        // SAFETY: `name` ends with a 0 and outlives the call; no security attributes are passed.
        let pipe = unsafe {
            CreateNamedPipeW(
                name.as_ptr(),
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                PIPE_UNLIMITED_INSTANCES,
                65536,
                65536,
                0,
                std::ptr::null(),
            )
        };
        assert_ne!(pipe, INVALID_HANDLE_VALUE, "the fake app's pipe opens: {}", std::io::Error::last_os_error());
        // SAFETY: `pipe` is a handle just made, owned by nothing else.
        unsafe { OwnedHandle::from_raw_handle(pipe) }
    }

    impl Listener {
        pub fn accept(&mut self) -> Option<File> {
            // SAFETY: `next` is an open pipe handle; without an OVERLAPPED the call waits for a client.
            let connected = unsafe { ConnectNamedPipe(self.next.as_raw_handle(), std::ptr::null_mut()) } != 0
                // A client that connected before the call.
                || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
            // The next instance exists before this one is served: the pipe is never missing.
            let pipe = std::mem::replace(&mut self.next, instance(&self.name));
            connected.then(|| File::from(pipe))
        }
    }

    /// A reply was written to `stream`: waits until the CLI has read it, as the app does.
    pub fn sent(stream: &File) {
        let _ = stream.sync_all();
    }
}

/// A Terminal whose app has quit: the variables are set and no socket is there.
pub fn gone() -> Vec<(&'static str, String)> {
    let socket = if cfg!(windows) { r"\\.\pipe\httpdesk-nonexistent" } else { "/nonexistent/httpdesk/1.sock" };
    vec![("HTTPDESK_SOCKET", socket.to_string()), ("HTTPDESK_TOKEN", TOKEN.to_string())]
}

/// A reply refusing a command.
pub fn refusal(code: &str, message: &str) -> Value {
    json!({ "error": { "code": code, "message": message } })
}

/// A reply letting go of a command before it finished (a Pending send): why it still
/// waits, on which dialog when it is the user, and the sentence saying so.
pub fn pending(reason: &str, dialog: Option<&str>, message: &str) -> Value {
    let mut reply = json!({ "pending": { "reason": reason, "message": message } });
    if let Some(dialog) = dialog {
        reply["pending"]["dialog"] = json!(dialog);
    }
    reply
}

/// One sample forwarded command: what the app forwards, the page's reply, and what
/// the CLI shows for it.
pub struct Case {
    pub name: String,
    pub message: Value,
    pub reply: Value,
    pub args: Vec<String>,
    pub stdout: Vec<String>,
    /// The lines on standard error, for a case that says them.
    pub stderr: Option<Vec<String>>,
    pub json: Value,
    pub exit: i32,
}

/// `value` with every `\\` in its text a `/`, on Windows: the sample commands write paths
/// with `/`, and there the CLI sends them with `\\`. Elsewhere, `value` as it is.
pub fn slashed(value: &Value) -> Value {
    match value {
        Value::String(text) if cfg!(windows) => Value::String(text.replace('\\', "/")),
        Value::Array(all) => all.iter().map(slashed).collect(),
        Value::Object(all) => all.iter().map(|(key, value)| (key.clone(), slashed(value))).collect(),
        other => other.clone(),
    }
}

/// The shared sample commands, with `root` as the workspace root in place of the mock's `/demo`.
pub fn cases(root: &std::path::Path) -> Vec<Case> {
    let text = std::fs::read_to_string(format!("{CORE_FIXTURES}/forwarded-commands.json")).unwrap();
    // Without Windows' `\\?\`, and with `/` there too, as the rest of each sample path has.
    let root = slashed(&Value::from(dunce::simplified(root).to_string_lossy())).to_string();
    let text = text.replace("/demo", root.trim_matches('"'));
    let file: Value = serde_json::from_str(&text).unwrap();
    let strings = |v: &Value| v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect();
    file["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| Case {
            name: case["name"].as_str().unwrap().to_string(),
            message: case["message"].clone(),
            reply: case["reply"].clone(),
            args: strings(&case["cli"]["args"]),
            stdout: strings(&case["cli"]["stdout"]),
            stderr: case["cli"].get("stderr").map(strings),
            json: case["cli"]["json"].clone(),
            exit: case["cli"]["exit"].as_i64().unwrap() as i32,
        })
        .collect()
}
