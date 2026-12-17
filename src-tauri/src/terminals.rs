//! Terminals (ADR-0012): the user's login shell in a real PTY, started only when
//! the user opens one, or confirms Ask agent (ADR-0018), which then types their Agent
//! command into it. This module owns every live Terminal, by id.
//!
//! Each Terminal has three threads. A reader takes what the PTY writes, a batcher
//! joins those reads into batches (so a noisy program costs the page a message
//! every few milliseconds, not one per read) and hands them to the Terminal's
//! output sink, and a waiter reaps the shell when it exits. Nothing a Terminal
//! writes is kept here or written to disk.
//!
//! The page says how much of a Terminal's output it has drawn (`ack`). The batcher
//! hands over no more than `UNDRAWN` bytes beyond that, so a program that writes
//! faster than the page draws is held back by its PTY, as in any terminal, and
//! its output doesn't pile up in the page.
//!
//! The list of Terminals is locked only to find one. A write then takes that
//! Terminal's own lock, so a write a full PTY blocks never stalls another Terminal.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::AppHandle;

use crate::{live, off_main, CmdResult};

mod agent;
#[cfg(unix)]
mod naming;

/// A batch is handed over once it's this big, however much more is coming.
const BATCH_BYTES: usize = 64 * 1024;
/// A batch is handed over once the PTY has been quiet this long.
const BATCH_QUIET: Duration = Duration::from_millis(4);
/// Reads waiting for the batcher. When it's full the reader stops reading, and the PTY
/// fills up and holds the program back. It fills when the batcher waits: for the page
/// to draw what it was sent (`UNDRAWN`).
const READS_WAITING: usize = 32;
/// How much output the page may have been sent and not yet drawn before the batcher
/// sends no more. The page acknowledges in steps much smaller than this.
const UNDRAWN: usize = 1024 * 1024;
/// How long a shell that exited by itself waits for the last of its output before
/// its exit is reported (the PTY may be held open by a program it left running).
const LAST_OUTPUT: Duration = Duration::from_millis(250);
/// How long a closed Terminal's shell gets to end by itself before it's killed outright.
const GRACE: Duration = Duration::from_secs(1);
/// Ask agent types its line once the shell has written something and then nothing for this
/// long: it has settled at its prompt, not at a question its startup files ask.
const AGENT_QUIET: Duration = Duration::from_millis(300);
/// How long Ask agent waits for the shell to settle before it types anyway.
const AGENT_WAIT: Duration = Duration::from_secs(5);

/// What a Terminal sends to its output sink, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Output {
    /// Bytes the PTY wrote, as they came: a multi-byte character can be split
    /// between two of these, so the reader decodes them as one stream.
    Data(Vec<u8>),
    /// The shell exited by itself, with this exit code if known. Nothing follows.
    /// A Terminal that was closed sends none.
    Exit(Option<u32>),
}

/// A Terminal that has just started.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Started {
    pub id: u32,
    /// The shell's name, without its folder or `.exe` (`zsh`, `pwsh`): what the
    /// Terminal is called while nothing else runs in it.
    pub shell: String,
}

/// Where a Terminal's output goes: the page's channel, or a test's.
pub type Sink = Arc<dyn Fn(Output) + Send + Sync>;

/// Every live Terminal.
#[derive(Default)]
pub struct Terminals(Arc<Live>);

#[derive(Default)]
struct Live {
    last_id: AtomicU32,
    terminals: Mutex<HashMap<u32, Arc<Terminal>>>,
    /// How many times access has been turned off ([`Terminals::end_access`]). Changed only
    /// with `terminals` locked, so a Terminal listed after it changed sees that it did.
    access_ended: AtomicU64,
    /// The shell tests run instead of the user's, with its arguments.
    #[cfg(test)]
    shell: Mutex<Option<(String, Vec<String>)>>,
    /// What tests have the app's own `LANG` be (none inside: unset).
    #[cfg(test)]
    lang: Mutex<Option<Option<String>>>,
    /// The `httpdesk` CLI tests have the app carry (none inside: it carries none).
    #[cfg(test)]
    cli: Mutex<Option<Option<PathBuf>>>,
    /// Sees every Terminal's output, with its id: the mock runtime delivers no channel message.
    #[cfg(test)]
    tap: Mutex<Option<Tap>>,
    /// What tests do while the next Terminal starts, between reading the socket's address
    /// and listing the Terminal.
    #[cfg(test)]
    while_starting: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

#[cfg(test)]
type Tap = Arc<dyn Fn(u32, Output) + Send + Sync>;

struct Terminal {
    writer: Mutex<Box<dyn Write + Send>>,
    /// Whether anything was typed into it (`write`), the emulator's own answers apart.
    /// Changed and read with `writer` locked: Ask agent types nothing after the user has.
    typed: AtomicBool,
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    /// The shell's process id.
    #[cfg_attr(not(unix), allow(dead_code))]
    pid: Option<u32>,
    /// What lets programs in this Terminal use the app (ADR-0016), given to its shell as
    /// `HTTPDESK_TOKEN`. Kept nowhere else, so it ends with the Terminal. None when the
    /// app has no socket for them to reach, and once access is turned off ([`Terminals::end_access`]).
    token: Mutex<Option<String>>,
    /// Set when the Terminal is closed: nothing more goes to its sink.
    closed: Arc<AtomicBool>,
    exited: Arc<Exited>,
    undrawn: Arc<Undrawn>,
}

/// How many bytes the page was sent and hasn't said it has drawn, and whether the
/// Terminal has ended (nothing waits for the page then).
#[derive(Default)]
struct Undrawn(Mutex<(usize, bool)>, Condvar);

impl Undrawn {
    /// `bytes` more went to the page. Waits while it has too much still to draw.
    fn sent(&self, bytes: usize) {
        let mut state = self.0.lock().unwrap();
        state.0 += bytes;
        drop(self.1.wait_while(state, |(undrawn, ended)| *undrawn >= UNDRAWN && !*ended).unwrap());
    }

    /// The page has drawn `bytes` more.
    fn drawn(&self, bytes: usize) {
        let mut state = self.0.lock().unwrap();
        state.0 = state.0.saturating_sub(bytes);
        self.1.notify_all();
    }

    /// The Terminal has ended: nothing waits for the page any more.
    fn end(&self) {
        self.0.lock().unwrap().1 = true;
        self.1.notify_all();
    }

    /// Whether output is waiting for the page to draw what it has.
    fn waiting(&self) -> bool {
        let state = self.0.lock().unwrap();
        state.0 >= UNDRAWN && !state.1
    }
}

/// Whether the shell has exited and been reaped; `wait` blocks until then.
#[derive(Default)]
struct Exited(Mutex<bool>, Condvar);

impl Exited {
    fn set(&self) {
        *self.0.lock().unwrap() = true;
        self.1.notify_all();
    }

    /// True once the shell has been reaped, waiting up to `limit` for it.
    fn wait(&self, limit: Duration) -> bool {
        let (done, _) = self.1.wait_timeout_while(self.0.lock().unwrap(), limit, |done| !*done).unwrap();
        *done
    }

    /// Waits until the shell has been reaped, however long that takes.
    fn wait_until_reaped(&self) {
        drop(self.1.wait_while(self.0.lock().unwrap(), |done| !*done).unwrap());
    }
}

/// How to start a Terminal: every Terminal, an Ask agent one too, starts from one of these.
pub struct Launch<'a, Cli, Access>
where
    Cli: FnOnce() -> Option<PathBuf>,
    Access: FnOnce() -> live::Access,
{
    /// The folder the shell starts in.
    pub cwd: &'a Path,
    /// The PTY's size.
    pub cols: u16,
    pub rows: u16,
    /// Finds the `httpdesk` CLI (`cli::locate`), which the shell then finds on its PATH.
    pub cli: Cli,
    /// Finds how programs in the Terminal reach the app (`live::Server::access`).
    pub access: Access,
    /// Where the Terminal's output goes.
    pub sink: Sink,
}

impl Terminals {
    /// Starts a shell in `launch.cwd` in a PTY of `cols` by `rows`, its output going to
    /// `sink`, and returns the new Terminal's id and its shell's name. The shell is the user's login
    /// shell (`$SHELL -l`); on Windows `pwsh.exe` if it's on PATH, else `powershell.exe`.
    /// `cli` finds the `httpdesk` CLI, which the shell then finds on its PATH.
    /// `access` finds how programs in the Terminal reach the app:
    /// with a socket, the shell gets its address with a token of its own; without one,
    /// while access is on, why not. If access is turned off while the Terminal starts,
    /// its token is dead once it is listed, as every other Terminal's is, also when
    /// access is turned back on meanwhile.
    pub fn start(
        &self,
        launch: Launch<impl FnOnce() -> Option<PathBuf>, impl FnOnce() -> live::Access>,
    ) -> Result<Started, String> {
        let Launch { cwd, cols, rows, cli, access, sink } = launch;
        if !cwd.is_dir() {
            return Err(format!("{} is not a folder", cwd.display()));
        }
        let (program, args) = self.shell();
        let cli = self.cli(cli);
        // Read before the socket's address: a switch-off after it changes it. A count of
        // switch-offs rather than a comparison of the address before and after: switched
        // off and on again meanwhile, the socket can come back at the same path.
        let access_from = self.0.access_ended.load(Ordering::SeqCst);
        let access = access();
        let failed = |e: &dyn std::fmt::Display| format!("Could not start {program}: {e}");
        let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| failed(&e))?;
        // Both ends of our side first: once the shell runs, nothing here fails and leaves it behind.
        let mut reader = pair.master.try_clone_reader().map_err(|e| failed(&e))?;
        let writer = pair.master.take_writer().map_err(|e| failed(&e))?;
        #[cfg(test)]
        if let Some(meanwhile) = self.0.while_starting.lock().unwrap().take() {
            meanwhile();
        }
        let token = matches!(access, live::Access::Socket(_)).then(httpdesk_core::live::new_token);
        let cmd = command(&program, &args, cwd, self.lang(), cli.as_deref(), &access, token.as_deref());
        let child = pair.slave.spawn_command(cmd).map_err(|e| failed(&e))?;
        // The shell has the PTY's other end now; ours would keep it open after the shell exits.
        drop(pair.slave);

        let id = self.0.last_id.fetch_add(1, Ordering::Relaxed) + 1;
        let closed = Arc::new(AtomicBool::new(false));
        let exited = Arc::new(Exited::default());
        let undrawn = Arc::new(Undrawn::default());
        let terminal = Arc::new(Terminal {
            writer: Mutex::new(writer),
            typed: AtomicBool::new(false),
            master: Mutex::new(pair.master),
            killer: Mutex::new(child.clone_killer()),
            pid: child.process_id(),
            token: Mutex::new(token),
            closed: closed.clone(),
            exited: exited.clone(),
            undrawn: undrawn.clone(),
        });
        let mut terminals = self.0.terminals.lock().unwrap();
        if self.0.access_ended.load(Ordering::SeqCst) != access_from {
            // Access was turned off since the shell was given its token: it ends as the others' did.
            terminal.token.lock().unwrap().take();
        }
        terminals.insert(id, terminal);
        drop(terminals);

        #[cfg(test)]
        let tap = self.0.tap.lock().unwrap().clone();
        let send: Sink = {
            let closed = closed.clone();
            Arc::new(move |output: Output| {
                if closed.load(Ordering::SeqCst) {
                    return;
                }
                #[cfg(test)]
                if let Some(tap) = &tap {
                    tap(id, output.clone());
                }
                sink(output);
            })
        };

        let (reads, waiting) = mpsc::sync_channel::<Vec<u8>>(READS_WAITING);
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            // Ends when the PTY closes (a read of nothing, or an error), or the batcher has gone.
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || reads.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let (drained, last_output) = mpsc::channel::<()>();
        let batches = send.clone();
        let page = undrawn.clone();
        std::thread::spawn(move || {
            while let Ok(mut batch) = waiting.recv() {
                while batch.len() < BATCH_BYTES {
                    match waiting.recv_timeout(BATCH_QUIET) {
                        Ok(more) => batch.extend_from_slice(&more),
                        Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
                    }
                }
                let bytes = batch.len();
                batches(Output::Data(batch));
                // Here the batcher waits for the page, the reads pile up behind it, and the reader stops.
                page.sent(bytes);
            }
            let _ = drained.send(());
        });
        let live = self.0.clone();
        let mut child = child;
        std::thread::spawn(move || {
            let status = child.wait();
            exited.set();
            if closed.load(Ordering::SeqCst) {
                return;
            }
            // The shell exited by itself: what it wrote last comes first, however long the
            // page takes to draw what is before it.
            while last_output.recv_timeout(LAST_OUTPUT) == Err(RecvTimeoutError::Timeout)
                && undrawn.waiting()
                && !closed.load(Ordering::SeqCst)
            {}
            // Dropping the Terminal closes the PTY, which ends the reader where the shell's exit didn't.
            live.terminals.lock().unwrap().remove(&id);
            send(Output::Exit(status.ok().map(|s| s.exit_code())));
            closed.store(true, Ordering::SeqCst);
            undrawn.end();
        });
        let shell = Path::new(&program).file_stem().unwrap_or_default().to_string_lossy().into_owned();
        Ok(Started { id, shell })
    }

    /// Ask agent (ADR-0018): starts a Terminal exactly as [`Terminals::start`] does, then types
    /// one line into its shell, the Agent command `template` with `prompt` quoted for that
    /// shell, or with no prompt for Start Agent (`agent::line`), and Enter. It is typed once the shell has written output and
    /// then been quiet for [`AGENT_QUIET`], or after [`AGENT_WAIT`] if it never is; never if
    /// anything was typed into the Terminal first. Returns as `start` does, before the line
    /// is typed.
    pub fn start_agent(
        &self,
        launch: Launch<impl FnOnce() -> Option<PathBuf>, impl FnOnce() -> live::Access>,
        template: &str,
        prompt: Option<&str>,
    ) -> Result<Started, String> {
        if template.trim().is_empty() {
            return Err("No Agent command is set".to_string());
        }
        let (wrote, output) = mpsc::channel::<()>();
        let sink = launch.sink;
        let sink: Sink = Arc::new(move |written: Output| {
            if matches!(written, Output::Data(_)) {
                let _ = wrote.send(());
            }
            sink(written);
        });
        let started = self.start(Launch { sink, ..launch })?;
        let mut line = agent::line(template, prompt, agent::Quoting::of(&started.shell)).into_bytes();
        // Enter, as the emulator sends it.
        line.push(b'\r');
        // Not kept alive by the wait: a Terminal that ends meanwhile lets go of its PTY as ever.
        let terminal = self.get(started.id).ok().map(|t| Arc::downgrade(&t));
        std::thread::spawn(move || {
            if !settled(&output) {
                return;
            }
            let Some(terminal) = terminal.and_then(|t| t.upgrade()) else { return };
            let mut writer = terminal.writer.lock().unwrap();
            if !terminal.typed.load(Ordering::SeqCst) {
                let _ = writer.write_all(&line).and_then(|()| writer.flush());
            }
        });
        Ok(started)
    }

    /// The program running in Terminal `id`'s foreground (`sleep`, `claude`), or
    /// none while only its shell is. Always none on Windows, which can't tell.
    /// Takes no lock a write holds, so it answers while a write waits on a full PTY.
    pub fn foreground(&self, id: u32) -> Result<Option<String>, String> {
        Ok(self.get(id)?.foreground())
    }

    /// Sends `data` to Terminal `id`, as typed.
    pub fn write(&self, id: u32, data: &[u8]) -> Result<(), String> {
        let terminal = self.get(id)?;
        let mut writer = terminal.writer.lock().unwrap();
        if !agent::is_report(data) {
            terminal.typed.store(true, Ordering::SeqCst);
        }
        writer
            .write_all(data)
            .and_then(|()| writer.flush())
            .map_err(|e| format!("Could not write to the Terminal: {e}"))
    }

    /// The page has drawn `bytes` more of Terminal `id`'s output: that much more may be
    /// sent to it. Nothing to do for a Terminal that's gone.
    pub fn ack(&self, id: u32, bytes: usize) {
        if let Ok(terminal) = self.get(id) {
            terminal.undrawn.drawn(bytes);
        }
    }

    /// Tells Terminal `id`'s shell its window is now `cols` by `rows`.
    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        let terminal = self.get(id)?;
        let master = terminal.master.lock().unwrap();
        master.resize(size(cols, rows)).map_err(|e| format!("Could not resize the Terminal: {e}"))
    }

    /// Ends Terminal `id`: kills its shell and returns once it has been reaped,
    /// never before. Nothing to do for a Terminal that's already gone.
    pub fn close(&self, id: u32) {
        let terminal = self.0.terminals.lock().unwrap().remove(&id);
        if let Some(terminal) = terminal {
            terminal.hang_up();
            terminal.reap();
        }
    }

    /// Ends every Terminal, as `close` does (another workspace opens, the page
    /// reloads, the app exits).
    pub fn close_all(&self) {
        let all: Vec<Arc<Terminal>> = self.0.terminals.lock().unwrap().drain().map(|(_, t)| t).collect();
        // All told to end before any is waited for.
        all.iter().for_each(|t| t.hang_up());
        all.iter().for_each(|t| t.reap());
    }

    /// Ends every open Terminal's access to the app: their tokens stop working for good,
    /// also once access is turned back on (that is for Terminals started afterwards).
    /// A Terminal that is starting meanwhile loses its access once it is listed.
    pub fn end_access(&self) {
        let terminals = self.0.terminals.lock().unwrap();
        self.0.access_ended.fetch_add(1, Ordering::SeqCst);
        for terminal in terminals.values() {
            terminal.token.lock().unwrap().take();
        }
    }

    /// The Terminal `token` was given to, while it is running: none once it has closed,
    /// or another workspace has opened.
    pub fn holding(&self, token: &str) -> Option<u32> {
        let terminals = self.0.terminals.lock().unwrap();
        // Every token is compared, so the time taken says nothing about any of them.
        terminals.iter().fold(None, |found, (id, terminal)| {
            let held = terminal
                .token
                .lock()
                .unwrap()
                .as_deref()
                .is_some_and(|held| httpdesk_core::live::same_token(token, held));
            if held {
                Some(*id)
            } else {
                found
            }
        })
    }

    fn get(&self, id: u32) -> Result<Arc<Terminal>, String> {
        self.0
            .terminals
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or_else(|| "The Terminal is no longer running".to_string())
    }

    fn shell(&self) -> (String, Vec<String>) {
        #[cfg(test)]
        if let Some(shell) = self.0.shell.lock().unwrap().clone() {
            return shell;
        }
        login_shell()
    }

    /// The app's own `LANG`.
    fn lang(&self) -> Option<String> {
        #[cfg(test)]
        if let Some(lang) = self.0.lang.lock().unwrap().clone() {
            return lang;
        }
        std::env::var("LANG").ok()
    }

    /// The `httpdesk` CLI the app carries, as `locate` finds it.
    fn cli(&self, locate: impl FnOnce() -> Option<PathBuf>) -> Option<PathBuf> {
        #[cfg(test)]
        if let Some(cli) = self.0.cli.lock().unwrap().clone() {
            return cli;
        }
        locate()
    }

    /// Makes every Terminal started from now on find `cli` as the app's `httpdesk` CLI
    /// (none: the app carries none).
    #[cfg(test)]
    pub fn use_cli(&self, cli: Option<&Path>) {
        *self.0.cli.lock().unwrap() = Some(cli.map(Path::to_path_buf));
    }

    /// Makes every Terminal started from now on take `lang` for the app's own `LANG` (none: unset).
    #[cfg(all(test, unix))]
    pub fn use_lang(&self, lang: Option<&str>) {
        *self.0.lang.lock().unwrap() = Some(lang.map(str::to_string));
    }

    /// Makes every Terminal started from now on run `program args` instead of the user's shell.
    #[cfg(test)]
    pub fn use_shell(&self, program: &str, args: &[&str]) {
        *self.0.shell.lock().unwrap() = Some((program.to_string(), args.iter().map(|a| a.to_string()).collect()));
    }

    /// Gives `tap` everything the Terminals started from now on send to their sinks.
    #[cfg(test)]
    pub fn tap(&self, tap: impl Fn(u32, Output) + Send + Sync + 'static) {
        *self.0.tap.lock().unwrap() = Some(Arc::new(tap));
    }

    /// Runs `meanwhile` while the next Terminal starts: once it has the socket's address,
    /// before it is in the list of Terminals.
    #[cfg(test)]
    pub fn while_next_starts(&self, meanwhile: impl FnOnce() + Send + 'static) {
        *self.0.while_starting.lock().unwrap() = Some(Box::new(meanwhile));
    }

    /// The process id of Terminal `id`'s shell.
    #[cfg(all(test, unix))]
    pub fn pid(&self, id: u32) -> Option<u32> {
        self.get(id).ok()?.pid
    }
}

impl Terminal {
    /// Tells the shell, and the program running in it, to end. Nothing more reaches the sink.
    fn hang_up(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.undrawn.end();
        #[cfg(unix)]
        self.signal_foreground(libc::SIGHUP);
        // SIGHUP on Unix, which an interactive shell passes on to its jobs; TerminateProcess on Windows.
        let _ = self.killer.lock().unwrap().kill();
    }

    /// Returns once the shell has been reaped, and not before. A shell that outlasts
    /// the grace period is killed outright, which no process can refuse, so the wait
    /// after that is for the OS alone and has no limit.
    fn reap(&self) {
        if self.exited.wait(GRACE) {
            return;
        }
        #[cfg(unix)]
        {
            self.signal_foreground(libc::SIGKILL);
            if let Some(pid) = self.pid {
                signal(pid as libc::pid_t, libc::SIGKILL);
            }
        }
        // TerminateProcess once more: there is nothing stronger to send.
        #[cfg(not(unix))]
        let _ = self.killer.lock().unwrap().kill();
        self.exited.wait_until_reaped();
    }

    /// Signals the PTY's foreground process group: the program the shell is
    /// running, or the shell itself at its prompt.
    #[cfg(unix)]
    fn signal_foreground(&self, sig: libc::c_int) {
        if let Some(group) = self.foreground_group() {
            signal(-group, sig);
        }
    }

    /// The PTY's foreground process group, which is the process id of its leader.
    #[cfg(unix)]
    fn foreground_group(&self) -> Option<libc::pid_t> {
        self.master.lock().unwrap().process_group_leader().filter(|g| *g > 1)
    }

    /// The name of the program in the foreground, unless that is the shell itself
    /// (the shell leads its own group, so the group is then its process id). A
    /// program is named after its group's leader, or, once that has exited (the
    /// `cat` of `cat file | less`), after the first of the group that is left.
    #[cfg(unix)]
    fn foreground(&self) -> Option<String> {
        let group = self.foreground_group()?;
        if u32::try_from(group).ok() == self.pid {
            return None;
        }
        naming::program_name(group).or_else(|| naming::group_members(group).into_iter().find_map(naming::program_name))
    }

    /// Windows has no foreground process group to ask about.
    #[cfg(not(unix))]
    fn foreground(&self) -> Option<String> {
        None
    }
}

/// `kill(2)`: `to` is a process id, or a negated process group id.
#[cfg(unix)]
fn signal(to: libc::pid_t, sig: libc::c_int) {
    // SAFETY: kill takes two integers and touches no memory. `to` is never 0 or -1
    // (which would signal our own group or everything): callers pass a spawned
    // shell's pid, or a foreground group above 1, negated.
    unsafe {
        libc::kill(to, sig);
    }
}

/// Waits for a shell to settle: until it has written output (each a message on `output`)
/// and then nothing for [`AGENT_QUIET`], or until [`AGENT_WAIT`] is over. False if its
/// Terminal ended meanwhile.
fn settled(output: &mpsc::Receiver<()>) -> bool {
    let until = Instant::now() + AGENT_WAIT;
    let mut wrote = false;
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return true;
        }
        match output.recv_timeout(if wrote { left.min(AGENT_QUIET) } else { left }) {
            Ok(()) => wrote = true,
            Err(RecvTimeoutError::Timeout) => return true,
            Err(RecvTimeoutError::Disconnected) => return false,
        }
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(1), rows: rows.max(1), pixel_width: 0, pixel_height: 0 }
}

/// The user's shell and the arguments that make it a login shell.
fn login_shell() -> (String, Vec<String>) {
    #[cfg(windows)]
    {
        let on_path = |exe: &str| {
            std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|dir| dir.join(exe).is_file()))
        };
        (if on_path("pwsh.exe") { "pwsh.exe" } else { "powershell.exe" }.to_string(), Vec::new())
    }
    #[cfg(not(windows))]
    {
        let fallback = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
        let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| fallback.to_string());
        (shell, vec!["-l".to_string()])
    }
}

/// `program args` in `cwd`, with the app's environment and what tells programs which terminal this is.
/// `lang` is the app's own `LANG`; `cli` the `httpdesk` CLI the app carries, if any;
/// `access` how programs in it reach the app, with `token` this Terminal's token when that is
/// through the socket.
fn command(
    program: &str,
    args: &[String],
    cwd: &Path,
    lang: Option<String>,
    cli: Option<&Path>,
    access: &live::Access,
    token: Option<&str>,
) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(program);
    // Never the ones the app itself was started with (from a Terminal of another HttpDesk).
    cmd.env_remove(httpdesk_core::live::SOCKET_VARIABLE);
    cmd.env_remove(httpdesk_core::live::TOKEN_VARIABLE);
    cmd.env_remove(httpdesk_core::live::UNAVAILABLE_VARIABLE);
    match (access, token) {
        (live::Access::Socket(socket), Some(token)) => {
            cmd.env(httpdesk_core::live::SOCKET_VARIABLE, socket);
            cmd.env(httpdesk_core::live::TOKEN_VARIABLE, token);
        }
        (live::Access::Unavailable(why), _) => {
            cmd.env(httpdesk_core::live::UNAVAILABLE_VARIABLE, why);
        }
        _ => {}
    }
    // The builder starts from the app's environment; on Windows it finds `Path` by any case.
    if let Some(cli) = cli {
        for (name, value) in crate::cli::terminal_env(cli, cmd.get_env("PATH")) {
            cmd.env(name, value);
        }
    }
    cmd.args(args);
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "HttpDesk");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    // An app started from the Dock or Finder has no locale; without one, programs take the terminal for ASCII.
    cmd.env("LANG", lang.filter(|lang| !lang.is_empty() && lang != "C").unwrap_or_else(|| "en_US.UTF-8".to_string()));
    cmd
}

// ------------------------------------------------------------------ commands

/// Starts a Terminal in `cwd` and returns its id and its shell's name. Its output arrives on
/// `on_output`: raw bytes (an `ArrayBuffer`) as the shell writes, then
/// `{ "exit": code | null }` if the shell exits by itself.
#[tauri::command]
pub async fn terminal_start<R: tauri::Runtime>(
    app: AppHandle<R>,
    cwd: std::path::PathBuf,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
) -> CmdResult<Started> {
    let sink = page_sink(on_output);
    let locating = app.clone();
    off_main(app, move |state| {
        let launch = Launch {
            cwd: &cwd,
            cols,
            rows,
            cli: || crate::cli::locate(&locating),
            access: || state.live.access(),
            sink,
        };
        state.terminals.start(launch)
    })
    .await
}

/// Ask agent (ADR-0018): starts a Terminal as `terminal_start` does and types the Agent
/// command `command` into its shell with `prompt` (none for Start Agent), once the shell has settled
/// ([`Terminals::start_agent`]). Like any Terminal, not gated by Trusted workspaces.
#[tauri::command]
pub async fn terminal_start_agent<R: tauri::Runtime>(
    app: AppHandle<R>,
    cwd: std::path::PathBuf,
    cols: u16,
    rows: u16,
    command: String,
    prompt: Option<String>,
    on_output: Channel<InvokeResponseBody>,
) -> CmdResult<Started> {
    let sink = page_sink(on_output);
    let locating = app.clone();
    off_main(app, move |state| {
        let launch = Launch {
            cwd: &cwd,
            cols,
            rows,
            cli: || crate::cli::locate(&locating),
            access: || state.live.access(),
            sink,
        };
        state.terminals.start_agent(launch, &command, prompt.as_deref())
    })
    .await
}

/// A Terminal's output on the page's channel: raw bytes, then `{ "exit": code | null }`.
fn page_sink(on_output: Channel<InvokeResponseBody>) -> Sink {
    Arc::new(move |output| {
        let _ = on_output.send(match output {
            Output::Data(bytes) => InvokeResponseBody::Raw(bytes),
            Output::Exit(code) => InvokeResponseBody::Json(serde_json::json!({ "exit": code }).to_string()),
        });
    })
}

/// Sends `data` to Terminal `id` as typed. Off the main thread: a full PTY blocks the write.
/// `data` is bytes, not text: what a program asked for may be no UTF-8 (a mouse report).
#[tauri::command]
pub async fn terminal_write<R: tauri::Runtime>(app: AppHandle<R>, id: u32, data: Vec<u8>) -> CmdResult<()> {
    off_main(app, move |state| state.terminals.write(id, &data)).await
}

/// The page has drawn `bytes` more of Terminal `id`'s output (see `UNDRAWN`).
#[tauri::command]
pub fn terminal_ack(state: tauri::State<'_, crate::AppState>, id: u32, bytes: usize) {
    state.terminals.ack(id, bytes);
}

#[tauri::command]
pub async fn terminal_resize<R: tauri::Runtime>(app: AppHandle<R>, id: u32, cols: u16, rows: u16) -> CmdResult<()> {
    off_main(app, move |state| state.terminals.resize(id, cols, rows)).await
}

/// Ends Terminal `id` and waits until its shell is gone.
#[tauri::command]
pub async fn terminal_close<R: tauri::Runtime>(app: AppHandle<R>, id: u32) -> CmdResult<()> {
    off_main(app, move |state| {
        state.terminals.close(id);
        Ok(())
    })
    .await
}

/// The program running in Terminal `id`'s foreground, or null while only its shell is
/// (always null on Windows).
#[tauri::command]
pub async fn terminal_foreground<R: tauri::Runtime>(app: AppHandle<R>, id: u32) -> CmdResult<Option<String>> {
    off_main(app, move |state| state.terminals.foreground(id)).await
}
