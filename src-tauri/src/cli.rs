//! The `httpdesk` CLI (`crates/httpdesk-cli`) as the app's Terminals find it. The
//! app carries the program in a folder of its own, `cli/`, holding nothing else: on
//! PATH, a folder with the app's own program in it would put that on PATH too, and on
//! Windows `httpdesk.exe` beside `HttpDesk.exe` is the same file name.
//!
//! An installed app has the folder in its resources (`tauri.cli.conf.json`, filled by
//! `scripts/build-cli.mjs --bundle`); in development it is beside the app's own program,
//! in Cargo's target folder (`pnpm build:cli`). A Terminal gets the folder first on its
//! PATH and the program's path in `HTTPDESK_CLI` (`terminal_env`); nothing outside the
//! app's own files is written, and the app's own PATH is left as it is.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use tauri::Manager;

/// The folder the CLI is in, under the app's resources (or beside its program).
const FOLDER: &str = "cli";

/// The CLI's file name.
pub const PROGRAM: &str = if cfg!(windows) { "httpdesk.exe" } else { "httpdesk" };

/// The variable that holds the CLI's absolute path in a Terminal, for shells whose
/// startup files reset PATH.
pub const VARIABLE: &str = "HTTPDESK_CLI";

/// The app's `httpdesk` program, if this app carries one: under its resources, else
/// beside its own program (a development build). None for a build without it.
///
/// The Standalone build has no resources: it carries the program in its own file and
/// writes it beside its settings ([`install`]). None when that can't be written.
pub fn locate<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    #[cfg(feature = "standalone")]
    if let Some(bytes) = embedded(app) {
        return install(&crate::config_dir(app)?, &bytes).ok();
    }
    let beside_program = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf));
    find_in([app.path().resource_dir().ok(), beside_program].into_iter().flatten())
}

/// The CLI the Standalone build carries in its program file, from the file build.rs
/// names (`HTTPDESK_EMBED_CLI`, else `src-tauri/cli/`). None if that wasn't built.
#[cfg(feature = "standalone")]
const EMBEDDED: Option<&[u8]> = include!(concat!(env!("OUT_DIR"), "/embedded_cli.rs"));

/// What tests have the Standalone build carry as its CLI, in place of [`EMBEDDED`].
#[cfg(all(test, feature = "standalone"))]
pub struct Embedded(pub Vec<u8>);

/// The CLI this Standalone build carries, if any.
#[cfg(feature = "standalone")]
fn embedded<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) -> Option<std::borrow::Cow<'static, [u8]>> {
    #[cfg(test)]
    if let Some(embedded) = _app.try_state::<Embedded>() {
        return Some(embedded.0.clone().into());
    }
    EMBEDDED.map(Into::into)
}

/// Puts `program` (the CLI's bytes) in the `cli` folder under `dir` and returns its
/// path. A copy that is already this one is left as it is, so later Terminals reuse it
/// (and on Windows, one a Terminal is running isn't touched); any other, from another
/// version, is replaced. The new copy is written beside it and renamed into place, so a
/// failed write never leaves half a program.
#[cfg(feature = "standalone")]
fn install(dir: &Path, program: &[u8]) -> std::io::Result<PathBuf> {
    let folder = dir.join(FOLDER);
    let path = folder.join(PROGRAM);
    let same = std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() == program.len() as u64)
        && std::fs::read(&path).is_ok_and(|on_disk| on_disk == program);
    if same {
        return Ok(path);
    }
    std::fs::create_dir_all(&folder)?;
    let partial = folder.join(format!(".{PROGRAM}.{}.partial", std::process::id()));
    let written = write_program(&partial, program).and_then(|()| std::fs::rename(&partial, &path));
    if written.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    written.map(|()| path)
}

/// Writes `bytes` to a new file at `path` that can be run.
#[cfg(feature = "standalone")]
fn write_program(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::File::options();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o755);
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// The CLI in the `cli` folder of the first of `bases` that has one.
fn find_in(bases: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    bases.into_iter().map(|base| base.join(FOLDER).join(PROGRAM)).find(|program| program.is_file())
}

/// What a Terminal's shell is given so it finds `program`: PATH with the program's
/// folder first and then `path` (the app's own PATH, if any), and `HTTPDESK_CLI`.
pub fn terminal_env(program: &Path, path: Option<&OsStr>) -> [(&'static str, OsString); 2] {
    let folder = program.parent().unwrap_or(program).to_path_buf();
    let rest = path.map(|p| std::env::split_paths(p).collect::<Vec<_>>()).unwrap_or_default();
    // A folder can't hold the separator on any OS we build for, so joining can't fail;
    // if it somehow did, the folder alone still finds the CLI.
    let path = std::env::join_paths(std::iter::once(folder.clone()).chain(rest)).unwrap_or_else(|_| folder.into());
    [("PATH", path), (VARIABLE, program.as_os_str().to_os_string())]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_cli(base: &Path) -> PathBuf {
        let program = base.join("cli").join(PROGRAM);
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, b"").unwrap();
        program
    }

    #[test]
    fn the_cli_is_found_in_the_cli_folder_of_the_first_base_that_has_one() {
        let resources = tempfile::tempdir().unwrap();
        let beside_program = tempfile::tempdir().unwrap();
        let first = with_cli(resources.path());
        with_cli(beside_program.path());

        let found = find_in([resources.path().to_path_buf(), beside_program.path().to_path_buf()]);

        assert_eq!(found, Some(first));
    }

    #[test]
    fn a_base_without_the_cli_is_passed_over_and_none_found_is_none() {
        let empty = tempfile::tempdir().unwrap();
        let beside_program = tempfile::tempdir().unwrap();
        // Not the program: a folder of its name.
        std::fs::create_dir_all(empty.path().join("cli").join(PROGRAM)).unwrap();

        assert_eq!(find_in([empty.path().to_path_buf()]), None);
        let second = with_cli(beside_program.path());
        assert_eq!(find_in([empty.path().to_path_buf(), beside_program.path().to_path_buf()]), Some(second));
    }
}
