//! The test seam for the whole CLI: the built program, run as a process in a
//! fixture workspace, as an agent in a Terminal runs it. Tests read only what it
//! prints and how it exits.
//!
//! A [`Workspace`] is a temporary folder, filled from fixture folders
//! (`tests/fixtures/<name>/` here, or the core's shared fixtures) and single files.
//! Each one also has its own empty app config folder (`HTTPDESK_CONFIG_DIR`), so no
//! run reads the real app's settings.

use std::path::{Path, PathBuf};
use std::process::Command;

/// The CLI's own fixture workspaces, one folder each.
pub const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
/// The core's fixtures, which the Problems panel's tests read too.
pub const CORE_FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../httpdesk-core/tests/fixtures");

pub struct Workspace {
    dir: tempfile::TempDir,
    root: PathBuf,
    config: tempfile::TempDir,
}

impl Workspace {
    /// An empty workspace.
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        // Canonical, so paths compare with what the program prints (macOS's /var is /private/var).
        let root = dir.path().canonicalize().unwrap();
        Workspace { dir, root, config: tempfile::tempdir().unwrap() }
    }

    /// A workspace holding a copy of `tests/fixtures/<name>/`.
    pub fn fixture(name: &str) -> Self {
        let ws = Self::new();
        ws.copy(Path::new(FIXTURES).join(name), "");
        ws
    }

    /// Its folder (canonical).
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Copies the folder `from` (and everything in it) to `to`, relative to the root.
    pub fn copy(&self, from: impl AsRef<Path>, to: &str) -> &Self {
        copy_dir(from.as_ref(), &self.root.join(to));
        self
    }

    /// Writes `text` to the file at `rel`, making its folders.
    pub fn write(&self, rel: &str, text: &str) -> &Self {
        let path = self.root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
        self
    }

    /// Sets the app settings `fields` (as `settings.json` spells them) in this
    /// workspace's app config folder, keeping the ones set before.
    pub fn app_settings(&self, fields: serde_json::Value) -> &Self {
        let path = self.config.path().join("settings.json");
        let mut settings: serde_json::Value =
            std::fs::read_to_string(&path).map_or(serde_json::json!({}), |t| serde_json::from_str(&t).unwrap());
        for (key, value) in fields.as_object().expect("settings are an object") {
            settings[key] = value.clone();
        }
        std::fs::write(path, settings.to_string()).unwrap();
        self
    }

    /// Replaces this workspace's app settings file with `text`, as it is.
    pub fn app_settings_text(&self, text: &str) -> &Self {
        std::fs::write(self.config.path().join("settings.json"), text).unwrap();
        self
    }

    /// Records the folder `rel` as a workspace the app has opened, as the app's
    /// settings do.
    pub fn opened_in_app(&self, rel: &str) -> &Self {
        self.app_settings(serde_json::json!({ "recentWorkspaces": [self.root.join(rel)] }))
    }

    /// The workspace root as the app names it: on Windows without the `\\?\` a
    /// canonical path starts with there, which the app never sends or shows.
    pub fn app_root(&self) -> PathBuf {
        dunce::simplified(&self.root).to_path_buf()
    }

    /// Runs `httpdesk args…` in the workspace root.
    pub fn httpdesk(&self, args: &[&str]) -> Run {
        self.httpdesk_in("", args)
    }

    /// Runs `httpdesk args…` in the folder `rel` of the workspace.
    pub fn httpdesk_in(&self, rel: &str, args: &[&str]) -> Run {
        run(&self.root.join(rel), self.config.path(), args)
    }

    /// Runs `httpdesk args…` in the workspace root with the variables `env` besides,
    /// as a Terminal of the app sets them.
    pub fn httpdesk_with(&self, env: &[(&str, String)], args: &[&str]) -> Run {
        self.httpdesk_in_with("", env, args)
    }

    /// [`Workspace::httpdesk_with`], in the folder `rel` of the workspace.
    pub fn httpdesk_in_with(&self, rel: &str, env: &[(&str, String)], args: &[&str]) -> Run {
        self.httpdesk_at_with(&self.root.join(rel), env, args)
    }

    /// [`Workspace::httpdesk_with`], in the folder `cwd` as it is written there (on
    /// Windows, perhaps in another letter case than on disk).
    pub fn httpdesk_at_with(&self, cwd: &Path, env: &[(&str, String)], args: &[&str]) -> Run {
        let mut command = command(cwd, self.config.path(), args);
        command.envs(env.iter().map(|(name, value)| (name, value)));
        output(command)
    }

    /// Runs `httpdesk args…` in the workspace root without the config-folder override,
    /// as if `home` were the user's home folder: the app's settings are read from the
    /// OS's config folder in it (`.config`, macOS's `Library/Application Support`).
    #[cfg(unix)]
    pub fn httpdesk_with_home(&self, home: &Path, args: &[&str]) -> Run {
        let mut command = Command::new(env!("CARGO_BIN_EXE_httpdesk-cli"));
        command
            .args(args)
            .current_dir(&self.root)
            .env_remove("HTTPDESK_CONFIG_DIR")
            .env_remove("HTTPDESK_SOCKET")
            .env_remove("HTTPDESK_TOKEN")
            .env_remove("HTTPDESK_UNAVAILABLE")
            .env("HOME", home)
            .env("XDG_CONFIG_HOME", home.join(".config"));
        output(command)
    }

    /// Every file in the workspace with its bytes, by path relative to the root.
    pub fn snapshot(&self) -> Vec<(PathBuf, Vec<u8>)> {
        fn walk(dir: &Path, root: &Path, out: &mut Vec<(PathBuf, Vec<u8>)>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, root, out);
                } else {
                    out.push((path.strip_prefix(root).unwrap().to_path_buf(), std::fs::read(&path).unwrap()));
                }
            }
        }
        let mut out = Vec::new();
        walk(self.dir.path(), self.dir.path(), &mut out);
        out.sort();
        out
    }
}

/// What a run printed and how it exited.
#[derive(Debug)]
pub struct Run {
    pub stdout: String,
    pub stderr: String,
    pub code: i32,
}

impl Run {
    pub fn lines(&self) -> Vec<&str> {
        self.stdout.lines().collect()
    }

    /// The standard output, read as JSON.
    pub fn json(&self) -> serde_json::Value {
        serde_json::from_str(&self.stdout).unwrap_or_else(|e| panic!("not JSON ({e}): {}", self.stdout))
    }
}

/// Runs the built program in `cwd` with the app config folder `config`.
pub fn run(cwd: &Path, config: &Path, args: &[&str]) -> Run {
    output(command(cwd, config, args))
}

/// The built program in `cwd` with the app config folder `config`, outside any Terminal
/// of the app, wherever the tests themselves run.
fn command(cwd: &Path, config: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_httpdesk-cli"));
    command
        .args(args)
        .current_dir(cwd)
        .env("HTTPDESK_CONFIG_DIR", config)
        .env_remove("HTTPDESK_SOCKET")
        .env_remove("HTTPDESK_TOKEN")
        .env_remove("HTTPDESK_UNAVAILABLE");
    command
}

/// What `command` printed and how it exited.
fn output(mut command: Command) -> Run {
    let out = command.output().expect("the program runs");
    Run {
        stdout: String::from_utf8(out.stdout).expect("UTF-8 output"),
        stderr: String::from_utf8(out.stderr).expect("UTF-8 errors"),
        code: out.status.code().expect("an exit code"),
    }
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap_or_else(|e| panic!("{}: {e}", from.display())) {
        let path = entry.unwrap().path();
        let target = to.join(path.file_name().unwrap());
        if path.is_dir() {
            copy_dir(&path, &target);
        } else {
            std::fs::copy(&path, &target).unwrap();
        }
    }
}
