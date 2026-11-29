//! What the program in a Terminal's foreground is called: the word the user typed
//! to start it, as far as the OS can say.
//!
//! The OS's own name for a process is its executable's, which is the interpreter's
//! for a script the OS started through its `#!` line by way of `env`: `node` for
//! `npm` and most CLIs written in JavaScript, `python3` for those in Python. So
//! a process that is its interpreter running an executable script is named after
//! the script. A process that gave itself a title is named by the title's first
//! word (npm calls itself "npm run dev").

use std::path::{Path, PathBuf};

/// The name of process `pid`'s program, if the process is there and still running.
pub fn program_name(pid: libc::pid_t) -> Option<String> {
    let own = os::own_name(pid)?;
    let args = os::args(pid);
    Some(typed_name(&own, &args, |script| first_line(&os::resolve(pid, script)?)))
}

/// The running processes of process group `group`, the oldest first as far as
/// process ids tell.
pub fn group_members(group: libc::pid_t) -> Vec<libc::pid_t> {
    let mut members = os::group_members(group);
    members.sort_unstable();
    members
}

/// What the user typed to start a process the OS calls `own`, started with `args`
/// (the first is the program as it was run). `shebang` gives the `#!` line of an
/// executable script, if the file named is one.
fn typed_name(own: &str, args: &[String], shebang: impl Fn(&str) -> Option<String>) -> String {
    let script = args.iter().skip(1).find(|arg| !arg.starts_with('-'));
    if let (Some(program), Some(script)) = (args.first(), script) {
        // Only a script this very program is running: `vim deploy.sh` is `vim`.
        if shebang(script).and_then(|line| interpreter(&line)).is_some_and(|i| i == base(program)) {
            return base(script).to_string();
        }
    }
    own.split_whitespace().next().unwrap_or(own).to_string()
}

/// The name of the program a `#!` line has run the script: the one it names, or
/// the one it has `env` find (`#!/usr/bin/env -S node --no-warnings`).
fn interpreter(shebang: &str) -> Option<String> {
    let mut words = shebang.strip_prefix("#!")?.split_whitespace();
    let named = base(words.next()?);
    if named != "env" {
        return Some(named.to_string());
    }
    // After `env`'s own options and the variables it sets.
    words.find(|word| !word.starts_with('-') && !word.contains('=')).map(|word| base(word).to_string())
}

/// A path's last part.
fn base(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// The `#!` line of `path`, if it is a file that can be run and starts with one.
fn first_line(path: &Path) -> Option<String> {
    use std::io::Read;
    use std::os::unix::fs::PermissionsExt;

    let mut file = std::fs::File::open(path).ok()?;
    let about = file.metadata().ok()?;
    if !about.is_file() || about.permissions().mode() & 0o111 == 0 {
        return None;
    }
    let mut start = [0u8; 256];
    let read = file.read(&mut start).ok()?;
    let line = start[..read].split(|b| *b == b'\n').next()?;
    Some(String::from_utf8_lossy(line).into_owned()).filter(|line| line.starts_with("#!"))
}

#[cfg(target_os = "linux")]
mod os {
    use super::*;

    /// A process's name, state (`Z`: exited, not yet reaped) and process group, from `/proc/<pid>/stat`.
    fn stat(pid: libc::pid_t) -> Option<(String, char, libc::pid_t)> {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        // `pid (name) state ppid pgrp …`: the name may itself have spaces and brackets in it.
        let (before, after) = stat.rsplit_once(')')?;
        let name = before.split_once('(')?.1.to_string();
        let mut fields = after.split_whitespace();
        let state = fields.next()?.chars().next()?;
        let group = fields.nth(1)?.parse().ok()?;
        Some((name, state, group))
    }

    pub fn own_name(pid: libc::pid_t) -> Option<String> {
        stat(pid).filter(|(name, state, _)| *state != 'Z' && !name.is_empty()).map(|(name, ..)| name)
    }

    pub fn args(pid: libc::pid_t) -> Vec<String> {
        let args = std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
        args.split(|b| *b == 0)
            .filter(|arg| !arg.is_empty())
            .map(|arg| String::from_utf8_lossy(arg).into_owned())
            .collect()
    }

    /// `path` as process `pid` means it: from the folder it is in, if not from the root.
    pub fn resolve(pid: libc::pid_t, path: &str) -> Option<PathBuf> {
        Some(PathBuf::from(format!("/proc/{pid}/cwd")).join(path))
    }

    pub fn group_members(group: libc::pid_t) -> Vec<libc::pid_t> {
        let Ok(processes) = std::fs::read_dir("/proc") else { return Vec::new() };
        processes
            .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse::<libc::pid_t>().ok())
            .filter(|pid| stat(*pid).is_some_and(|(_, state, of)| of == group && state != 'Z'))
            .collect()
    }
}

#[cfg(target_os = "macos")]
mod os {
    use super::*;

    pub fn own_name(pid: libc::pid_t) -> Option<String> {
        let mut name = [0u8; 256];
        // SAFETY: proc_name writes at most the given size into the buffer, which is that long.
        let len = unsafe { libc::proc_name(pid, name.as_mut_ptr().cast(), name.len() as u32) };
        let len = usize::try_from(len).ok().filter(|l| *l > 0)?;
        Some(String::from_utf8_lossy(&name[..len.min(name.len())]).into_owned())
    }

    pub fn args(pid: libc::pid_t) -> Vec<String> {
        let mut name = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
        // As long as arguments and environment together may be; what the process has is shorter.
        let mut buf = vec![0u8; 1024 * 1024];
        let mut len = buf.len();
        // SAFETY: sysctl reads the three integers of `name`, and writes at most `len` bytes
        // (the buffer's length) into `buf`, setting `len` to how many it wrote.
        let failed = unsafe {
            libc::sysctl(
                name.as_mut_ptr(),
                name.len() as libc::c_uint,
                buf.as_mut_ptr().cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        };
        if failed != 0 {
            return Vec::new();
        }
        procargs(&buf[..len.min(buf.len())])
    }

    /// Only a path from the root: where another process is isn't asked.
    pub fn resolve(_pid: libc::pid_t, path: &str) -> Option<PathBuf> {
        Some(PathBuf::from(path)).filter(|path| path.is_absolute())
    }

    pub fn group_members(group: libc::pid_t) -> Vec<libc::pid_t> {
        let mut pids = [0 as libc::pid_t; 1024];
        // SAFETY: proc_listpgrppids writes at most the given number of bytes into the buffer, which is that long.
        unsafe {
            libc::proc_listpgrppids(group, pids.as_mut_ptr().cast(), std::mem::size_of_val(&pids) as libc::c_int)
        };
        // What it wrote is the process ids; the rest is still zero.
        pids.into_iter().filter(|pid| *pid > 0).collect()
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
mod os {
    use super::*;

    /// No way to ask on this OS.
    pub fn own_name(_pid: libc::pid_t) -> Option<String> {
        None
    }

    pub fn args(_pid: libc::pid_t) -> Vec<String> {
        Vec::new()
    }

    pub fn resolve(_pid: libc::pid_t, _path: &str) -> Option<PathBuf> {
        None
    }

    pub fn group_members(_group: libc::pid_t) -> Vec<libc::pid_t> {
        Vec::new()
    }
}

/// A process's arguments from what macOS's `KERN_PROCARGS2` gives: how many there
/// are, the executable's path, zero bytes, then the arguments and the environment,
/// each ended by a zero byte.
#[cfg(any(target_os = "macos", test))]
fn procargs(buf: &[u8]) -> Vec<String> {
    let Some((count, rest)) = buf.split_first_chunk::<4>() else { return Vec::new() };
    let count = usize::try_from(i32::from_ne_bytes(*count)).unwrap_or(0);
    let after_path = rest.iter().position(|b| *b == 0).unwrap_or(rest.len());
    let args = &rest[after_path..];
    let args = &args[args.iter().position(|b| *b != 0).unwrap_or(args.len())..];
    if args.is_empty() {
        return Vec::new();
    }
    args.split(|b| *b == 0).take(count).map(|arg| String::from_utf8_lossy(arg).into_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(args: &[&str]) -> Vec<String> {
        args.iter().map(|a| a.to_string()).collect()
    }

    /// The scripts there are, by path, with their `#!` lines.
    fn scripts(path: &str) -> Option<String> {
        match path {
            "/opt/homebrew/bin/npm" => Some("#!/usr/bin/env node".into()),
            "/usr/local/bin/tool" => Some("#!/usr/bin/env -S FORCE_COLOR=1 node --no-warnings".into()),
            "/usr/bin/pip" => Some("#!/usr/bin/python3".into()),
            "./deploy.sh" => Some("#! /bin/sh -e".into()),
            _ => None,
        }
    }

    #[test]
    fn a_script_its_interpreter_runs_is_named_after_the_script() {
        assert_eq!(typed_name("node", &args(&["node", "/opt/homebrew/bin/npm", "run", "dev"]), scripts), "npm");
        assert_eq!(typed_name("node", &args(&["node", "--no-warnings", "/usr/local/bin/tool"]), scripts), "tool");
        assert_eq!(typed_name("python3.12", &args(&["/usr/bin/python3", "/usr/bin/pip", "list"]), scripts), "pip");
        assert_eq!(typed_name("sh", &args(&["/bin/sh", "-e", "./deploy.sh"]), scripts), "deploy.sh");
    }

    #[test]
    fn a_program_given_a_script_to_read_keeps_its_own_name() {
        assert_eq!(typed_name("vim", &args(&["vim", "./deploy.sh"]), scripts), "vim");
        assert_eq!(typed_name("less", &args(&["less", "/opt/homebrew/bin/npm"]), scripts), "less");
        // Not a script the OS could have started.
        assert_eq!(typed_name("node", &args(&["node", "server.js"]), scripts), "node");
        assert_eq!(typed_name("sleep", &args(&["sleep", "600"]), scripts), "sleep");
    }

    #[test]
    fn a_title_a_process_gave_itself_is_cut_to_its_first_word() {
        assert_eq!(typed_name("npm run dev", &args(&["npm run dev"]), scripts), "npm");
        assert_eq!(typed_name("claude", &args(&["claude"]), scripts), "claude");
        assert_eq!(typed_name("sleep", &[], scripts), "sleep");
    }

    #[test]
    fn the_arguments_macos_gives_are_the_ones_after_the_executable_path() {
        let mut buf = 3i32.to_ne_bytes().to_vec();
        buf.extend_from_slice(
            b"/opt/homebrew/bin/node\0\0\0\0node\0/opt/homebrew/bin/npm\0run\0PATH=/bin\0HOME=/Users/me\0",
        );

        assert_eq!(procargs(&buf), args(&["node", "/opt/homebrew/bin/npm", "run"]));
        assert_eq!(procargs(&[]), Vec::<String>::new());
        assert_eq!(procargs(&2i32.to_ne_bytes()), Vec::<String>::new());
    }
}
