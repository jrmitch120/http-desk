//! What `check` resolves the references of Request files against: each file's
//! workspace, read once ([`Workspaces`]), and in it the environment each folder gets
//! (ADR-0004) and the names its scripts store as Global variables. The check itself is
//! the core's ([`references::reference_problems`]), for one environment at a time.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use httpdesk_core::env::{self, EnvironmentSet};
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
    /// it is given no path.
    pub fn current_root(&self) -> PathBuf {
        self.settings.workspace_of(&self.cwd)
    }

    /// The root of the workspace the Request file `file` (canonical) is in: the nearest
    /// folder at or above it that the app has opened; else the working directory when
    /// the file is under it, as with no path; else the file's own folder.
    pub fn root_of(&self, file: &Path) -> PathBuf {
        let dir = file.parent().unwrap_or(file);
        match self.settings.opened_workspace_of(dir) {
            Some(root) => root,
            None if dir.starts_with(&self.cwd) => self.cwd.clone(),
            None => dir.to_path_buf(),
        }
    }

    /// Every environment name some folder defines in the workspaces `files` (Request
    /// files, canonical) are in, or in the one the working directory is in when there
    /// are none: what `--env` can name.
    pub fn environment_names(&mut self, files: &[PathBuf]) -> Result<Vec<String>, String> {
        let mut roots: Vec<PathBuf> = Vec::new();
        for root in files.iter().map(|file| self.root_of(file)) {
            if !roots.contains(&root) {
                roots.push(root);
            }
        }
        if roots.is_empty() {
            roots.push(self.current_root());
        }
        let mut names: Vec<String> = Vec::new();
        for root in roots {
            for name in &self.at(&root)?.environments {
                if !names.contains(name) {
                    names.push(name.clone());
                }
            }
        }
        Ok(names)
    }

    /// The workspace at `root`, read the first time; or why it can't be read.
    pub fn at(&mut self, root: &Path) -> Result<&mut Workspace, String> {
        if !self.read.contains_key(root) {
            self.read.insert(root.to_path_buf(), Workspace::read(root)?);
        }
        Ok(self.read.get_mut(root).expect("just read"))
    }
}

/// One workspace, as far as its Request files' references need it.
pub struct Workspace {
    root: PathBuf,
    /// Every environment name some folder of it defines, in the order first met from
    /// the root down.
    environments: Vec<String>,
    /// The names its scripts store as Global variables.
    globals: HashSet<String>,
    /// The environments each folder asked about gets ([`env::load_for`]).
    folders: HashMap<PathBuf, EnvironmentSet>,
}

impl Workspace {
    fn read(root: &Path) -> Result<Self, String> {
        let own = env::load(root).map_err(|e| e.to_string())?;
        let below = env::load_folders(root).map_err(|e| e.to_string())?;
        let mut environments: Vec<String> = Vec::new();
        for set in std::iter::once(&own).chain(below.iter().map(|folder| &folder.set)) {
            for environment in &set.environments {
                if !environments.contains(&environment.name) {
                    environments.push(environment.name.clone());
                }
            }
        }
        let folders = HashMap::from([(root.to_path_buf(), own)]);
        let globals = references::stored_globals(root);
        Ok(Workspace { root: root.to_path_buf(), environments, globals, folders })
    }

    /// The environments a request in folder `dir` is sent with: for each name, the
    /// nearest folder that defines it supplies all of it (ADR-0004).
    pub fn environments_of(&mut self, dir: &Path) -> Result<&EnvironmentSet, String> {
        if !self.folders.contains_key(dir) {
            let set = env::load_for(&self.root, dir).map_err(|e| e.to_string())?;
            self.folders.insert(dir.to_path_buf(), set);
        }
        Ok(&self.folders[dir])
    }

    /// Whether the folder `dir` gets an environment called `environment`.
    pub fn defines(&mut self, dir: &Path, environment: &str) -> Result<bool, String> {
        Ok(self.environments_of(dir)?.environments.iter().any(|e| e.name == environment))
    }

    /// The reference problems of `file`, read from the Request file at `path`
    /// (canonical), with `environment` selected. A folder that doesn't define it gets
    /// the shared variables alone, as a send there does.
    pub fn reference_problems(
        &mut self,
        path: &Path,
        file: &HttpFile,
        environment: Option<&str>,
    ) -> Result<Vec<ReferenceProblem>, String> {
        let dir = path.parent().unwrap_or(path);
        let environment = env::variables(self.environments_of(dir)?, environment);
        let scripts = ScriptFiles::new(Some(&self.root), dir);
        let outside = Outside { environment, globals: self.globals.clone(), scripts };
        Ok(references::reference_problems(file, &outside))
    }
}
