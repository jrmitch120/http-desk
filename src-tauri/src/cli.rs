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
pub fn locate<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    let beside_program = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf));
    find_in([app.path().resource_dir().ok(), beside_program].into_iter().flatten())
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
