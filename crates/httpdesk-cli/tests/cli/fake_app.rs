//! A stand-in for the running app, for the live commands (ADR-0016): a socket that
//! answers each request line with a reply line, as the app's does, and keeps what
//! it was asked. Also reads the sample forwarded commands the shell's and the
//! page's suites read (`forwarded-commands.json` in the core's fixtures), so the
//! CLI is tested on the replies the page really gives.
//!
//! Unix only until the Windows pipe exists (#331).

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::support::CORE_FIXTURES;

/// The token the fake app's Terminal has.
pub const TOKEN: &str = "the-terminals-token";

pub struct FakeApp {
    _dir: tempfile::TempDir,
    socket: PathBuf,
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
        let socket = dir.path().join("app.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        // Ends with the test process.
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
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
                }
            }
        });
        FakeApp { _dir: dir, socket, requests }
    }

    /// What a Terminal of this app gives its shell.
    pub fn env(&self) -> Vec<(&'static str, String)> {
        vec![("HTTPDESK_SOCKET", self.socket.to_string_lossy().into_owned()), ("HTTPDESK_TOKEN", TOKEN.to_string())]
    }

    /// Every request the app got, in order.
    pub fn requests(&self) -> Vec<Value> {
        self.requests.lock().unwrap().clone()
    }
}

/// A Terminal whose app has quit: the variables are set and no socket is there.
pub fn gone() -> Vec<(&'static str, String)> {
    vec![("HTTPDESK_SOCKET", "/nonexistent/httpdesk/1.sock".to_string()), ("HTTPDESK_TOKEN", TOKEN.to_string())]
}

/// A reply refusing a command.
pub fn refusal(code: &str, message: &str) -> Value {
    json!({ "error": { "code": code, "message": message } })
}

/// One sample forwarded command: what the app forwards, the page's reply, and what
/// the CLI shows for it.
pub struct Case {
    pub name: String,
    pub message: Value,
    pub reply: Value,
    pub args: Vec<String>,
    pub stdout: Vec<String>,
    pub json: Value,
    pub exit: i32,
}

/// The shared sample commands, with `root` as the workspace root in place of the mock's `/demo`.
pub fn cases(root: &std::path::Path) -> Vec<Case> {
    let text = std::fs::read_to_string(format!("{CORE_FIXTURES}/forwarded-commands.json")).unwrap();
    let root = serde_json::to_string(&root.to_string_lossy()).unwrap();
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
            json: case["cli"]["json"].clone(),
            exit: case["cli"]["exit"].as_i64().unwrap() as i32,
        })
        .collect()
}
