//! What `check` resolves the references of Request files against: each file's
//! workspace, read once ([`Workspaces`]), and in it the environment each folder gets
//! (ADR-0004) and the names its scripts store as Global variables. The check itself is
//! the core's ([`references::reference_problems`]), for one environment at a time.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use httpdesk_core::env::{self, EnvError, EnvironmentSet};
use httpdesk_core::references::{self, Outside, ReferenceProblem};
use httpdesk_core::script::ScriptFiles;
use httpdesk_core::HttpFile;

use crate::app_settings::AppSettings;

/// The workspaces the checked files are in, each read when a file of it is first met.
pub struct Workspaces {
    settings: AppSettings,
    /// The working directory (canonical).
    cwd: PathBuf,
    read: HashMap<PathBuf, Workspace>,
}

impl Workspaces {
    pub fn new(cwd: &Path, settings: AppSettings) -> Self {
        Workspaces { settings, cwd: cwd.to_path_buf(), read: HashMap::new() }
    }

    /// The root of the workspace the working directory is in: what `check` checks when
    /// it is given no path. See [`Self::enclosing_root`]; else the working directory.
    pub fn current_root(&self) -> PathBuf {
        self.enclosing_root(&self.cwd).unwrap_or_else(|| self.cwd.clone())
    }

    /// The root of the workspace the Request file `file` (canonical) is in. See
    /// [`Self::enclosing_root`]; else the working directory when the file is under it,
    /// as with no path; else the file's own folder.
    pub fn root_of(&self, file: &Path) -> PathBuf {
        let dir = file.parent().unwrap_or(file);
        match self.enclosing_root(dir) {
            Some(root) => root,
            None if dir.starts_with(&self.cwd) => self.cwd.clone(),
            None => dir.to_path_buf(),
        }
    }

    /// The workspace root the folder `dir` (canonical) is in, wherever in it `check` is
    /// run: the nearest folder at or above it that the app has opened, else the root of
    /// the Git repository it is in (a folder with `.git`), which is the folder a
    /// collection is opened at. None when it is in neither.
    fn enclosing_root(&self, dir: &Path) -> Option<PathBuf> {
        self.settings
            .opened_workspace_of(dir)
            .or_else(|| dir.ancestors().find(|a| a.join(".git").exists()).map(Path::to_path_buf))
    }

    /// Every environment name some folder defines in the workspaces `files` (Request
    /// files, canonical) are in, or in the one the working directory is in when there
    /// are none: what `--env` can name.
    pub fn environment_names(&mut self, files: &[PathBuf]) -> Result<EnvironmentNames, String> {
        let mut roots: Vec<PathBuf> = Vec::new();
        for root in files.iter().map(|file| self.root_of(file)) {
            if !roots.contains(&root) {
                roots.push(root);
            }
        }
        if roots.is_empty() {
            roots.push(self.current_root());
        }
        let mut known = EnvironmentNames { names: Vec::new(), complete: true };
        for root in roots {
            let workspace = self.at(&root)?;
            for name in &workspace.environments {
                if !known.names.contains(name) {
                    known.names.push(name.clone());
                }
            }
            known.complete &= workspace.broken.is_empty();
        }
        Ok(known)
    }

    /// The workspace at `root`, read the first time; or why it can't be read.
    pub fn at(&mut self, root: &Path) -> Result<&mut Workspace, String> {
        if !self.read.contains_key(root) {
            self.read.insert(root.to_path_buf(), Workspace::read(root)?);
        }
        Ok(self.read.get_mut(root).expect("just read"))
    }
}

/// The environment names some folder of a workspace defines.
pub struct EnvironmentNames {
    /// In the order first met from the root down.
    pub names: Vec<String>,
    /// Whether every environment file could be read: else a name not among them may be
    /// in one that couldn't.
    pub complete: bool,
}

/// An environment file that can't be read, so a request that uses it can't be sent
/// (the app fails the send on it) and its references can't be checked.
#[derive(Debug, Clone)]
pub struct BrokenFile {
    /// Canonical.
    pub path: PathBuf,
    /// Where it stops being valid JSON, 1-based; 1:1 when it can't be read at all.
    pub line: usize,
    pub column: usize,
    /// What is wrong, without the place (`trailing comma`).
    pub why: String,
    /// Whether it was read but isn't valid JSON (else it couldn't be read).
    pub invalid: bool,
}

impl From<EnvError> for BrokenFile {
    fn from(error: EnvError) -> Self {
        match error {
            EnvError::Json { path, source } => {
                let full = source.to_string();
                let place = format!(" at line {} column {}", source.line(), source.column());
                let why = full.strip_suffix(&place).unwrap_or(&full).to_string();
                BrokenFile { path, line: source.line().max(1), column: source.column().max(1), why, invalid: true }
            }
            EnvError::Io { path, source } => BrokenFile { path, line: 1, column: 1, why: source.to_string(), invalid: false },
        }
    }
}

/// One workspace, as far as its Request files' references need it.
pub struct Workspace {
    root: PathBuf,
    /// Every environment name some folder of it defines, in the order first met from
    /// the root down, in the environment files that can be read.
    environments: Vec<String>,
    /// Its environment files that can't be read.
    broken: Vec<BrokenFile>,
    /// The names its scripts store as Global variables.
    globals: HashSet<String>,
    /// The environments each folder asked about gets ([`env::load_for`]), or the
    /// environment file on its way up that can't be read.
    folders: HashMap<PathBuf, Result<EnvironmentSet, BrokenFile>>,
}

impl Workspace {
    fn read(root: &Path) -> Result<Self, String> {
        let below = env::folders(root).map_err(|e| e.to_string())?;
        let mut environments: Vec<String> = Vec::new();
        let mut broken = Vec::new();
        // Each folder's own pair of files, so one that can't be read leaves the names
        // in the others known.
        for dir in std::iter::once(root.to_path_buf()).chain(below) {
            match env::load(&dir) {
                Ok(set) => {
                    for environment in set.environments {
                        if !environments.contains(&environment.name) {
                            environments.push(environment.name);
                        }
                    }
                }
                Err(error) => broken.push(BrokenFile::from(error)),
            }
        }
        let globals = references::stored_globals(root);
        Ok(Workspace { root: root.to_path_buf(), environments, broken, globals, folders: HashMap::new() })
    }

    /// The environments a request in folder `dir` is sent with: for each name, the
    /// nearest folder that defines it supplies all of it (ADR-0004). Or the environment
    /// file on the way up that can't be read, as a send there fails on it.
    pub fn environments_of(&mut self, dir: &Path) -> Result<&EnvironmentSet, BrokenFile> {
        let root = &self.root;
        let found =
            self.folders.entry(dir.to_path_buf()).or_insert_with(|| env::load_for(root, dir).map_err(BrokenFile::from));
        found.as_ref().map_err(Clone::clone)
    }

    /// The reference problems of `file`, read from the Request file at `path`
    /// (canonical), with `environment` selected. A folder that doesn't define it gets
    /// the shared variables alone, as a send there does.
    pub fn reference_problems(
        &mut self,
        path: &Path,
        file: &HttpFile,
        environment: Option<&str>,
    ) -> Result<Vec<ReferenceProblem>, BrokenFile> {
        let dir = path.parent().unwrap_or(path);
        let environment = env::variables(self.environments_of(dir)?, environment);
        let scripts = ScriptFiles::new(Some(&self.root), dir);
        let outside = Outside { environment, globals: self.globals.clone(), scripts };
        Ok(references::reference_problems(file, &outside))
    }
}
