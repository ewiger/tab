//! The registry of projects, kept in `projects.toml` in Tab's configuration
//! directory.
//!
//! A project is a Git repository, registered by the path of its root. Its
//! vault is not stored: it is found again each time the registry is read, so
//! the list stays configuration and nothing in it can go stale.

use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// The name of the file that holds the registry, inside Tab's configuration
/// directory.
pub const PROJECTS_FILE: &str = "projects.toml";

/// The directories, relative to a repository's root, where a vault is looked
/// for, in order. The first that holds a `.hmd/` folder is the vault.
const VAULT_CANDIDATES: [&str; 2] = ["", "doc"];

/// A project's name: unique among the registered projects, and the segment
/// that addresses the project in the API, `/api/projects/{name}`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ProjectName(String);

impl ProjectName {
    /// The name as text.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for ProjectName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl TryFrom<String> for ProjectName {
    type Error = InvalidName;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        let valid = !name.is_empty()
            && name != "."
            && name != ".."
            && name.trim() == name
            && !name
                .chars()
                .any(|c| c == '/' || c == '\\' || c.is_control());
        if valid {
            Ok(Self(name))
        } else {
            Err(InvalidName(name))
        }
    }
}

impl From<ProjectName> for String {
    fn from(name: ProjectName) -> Self {
        name.0
    }
}

impl FromStr for ProjectName {
    type Err = InvalidName;

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        Self::try_from(name.to_owned())
    }
}

/// A text that cannot be a project's name.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error(
    "{0:?} is not a valid project name: it must be non-empty, without slashes, \
     control characters, or surrounding spaces, and not `.` or `..`"
)]
pub struct InvalidName(String);

/// One registered project, as `projects.toml` stores it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectEntry {
    pub name: ProjectName,
    pub path: PathBuf,
}

/// Where a registered project stands now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectStatus {
    /// The repository is there, with a vault.
    Ok,
    /// The registered path is no longer a directory.
    Missing,
    /// The repository is there, without a vault at its root or in `doc/`.
    NoVault,
}

impl ProjectStatus {
    /// The status as the API and the command line spell it.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Missing => "missing",
            Self::NoVault => "no-vault",
        }
    }
}

impl fmt::Display for ProjectStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A registered project with what is found at its path: the object the API
/// returns and `--json` prints.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Project {
    pub name: ProjectName,
    pub path: PathBuf,
    pub vault: Option<PathBuf>,
    pub status: ProjectStatus,
}

impl Project {
    /// Looks at a registered project's path now.
    pub fn inspect(entry: &ProjectEntry) -> Self {
        let (vault, status) = if !entry.path.is_dir() {
            (None, ProjectStatus::Missing)
        } else {
            match find_vault(&entry.path) {
                Some(vault) => (Some(vault), ProjectStatus::Ok),
                None => (None, ProjectStatus::NoVault),
            }
        };
        Self {
            name: entry.name.clone(),
            path: entry.path.clone(),
            vault,
            status,
        }
    }
}

/// What can go wrong reading or changing the registry.
#[derive(Debug, thiserror::Error)]
pub enum RegistryError {
    #[error("cannot read {path}: {source}")]
    Read { path: PathBuf, source: io::Error },
    #[error("cannot parse {path}: {source}")]
    Parse {
        path: PathBuf,
        source: Box<toml::de::Error>,
    },
    #[error("cannot write {path}: {source}")]
    Write { path: PathBuf, source: io::Error },
    #[error("cannot serialise the registry: {0}")]
    Serialise(#[from] toml::ser::Error),
    #[error("cannot open {path}: {source}")]
    NoSuchDirectory { path: PathBuf, source: io::Error },
    #[error("{0} is not inside a Git repository")]
    NotARepository(PathBuf),
    #[error("the repository root {0} has no usable directory name; give one with --name")]
    NoDefaultName(PathBuf),
    #[error(transparent)]
    InvalidName(#[from] InvalidName),
    #[error("a project named {0} is already registered")]
    DuplicateName(ProjectName),
    #[error("{path} is already registered, as {name}")]
    DuplicatePath { path: PathBuf, name: ProjectName },
    #[error("no project named {0} is registered")]
    UnknownProject(String),
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct ProjectsFile {
    #[serde(default, rename = "project")]
    projects: Vec<ProjectEntry>,
}

/// The registered projects, read from and written to one `projects.toml`.
#[derive(Debug)]
pub struct Registry {
    file: PathBuf,
    entries: Vec<ProjectEntry>,
}

impl Registry {
    /// Reads the registry in a configuration directory. A missing file is an
    /// empty registry.
    pub fn load(config_dir: &Path) -> Result<Self, RegistryError> {
        let file = config_dir.join(PROJECTS_FILE);
        let entries = match std::fs::read_to_string(&file) {
            Ok(text) => {
                toml::from_str::<ProjectsFile>(&text)
                    .map_err(|source| RegistryError::Parse {
                        path: file.clone(),
                        source: Box::new(source),
                    })?
                    .projects
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(source) => {
                return Err(RegistryError::Read {
                    path: file.clone(),
                    source,
                });
            }
        };
        Ok(Self { file, entries })
    }

    /// The registered projects, in the order they were added.
    pub fn entries(&self) -> &[ProjectEntry] {
        &self.entries
    }

    /// The registered projects, each with what is found at its path now.
    pub fn projects(&self) -> Vec<Project> {
        self.entries.iter().map(Project::inspect).collect()
    }

    /// Registers the repository that contains `dir`, by its root. The name
    /// defaults to the root directory's name. Nothing is written until
    /// [`Registry::save`].
    pub fn add(&mut self, dir: &Path, name: Option<ProjectName>) -> Result<Project, RegistryError> {
        let dir = dir
            .canonicalize()
            .map_err(|source| RegistryError::NoSuchDirectory {
                path: dir.to_owned(),
                source,
            })?;
        let root =
            find_repo_root(&dir).ok_or_else(|| RegistryError::NotARepository(dir.clone()))?;
        let name = match name {
            Some(name) => name,
            None => root
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| RegistryError::NoDefaultName(root.clone()))?
                .parse()?,
        };
        if let Some(existing) = self.entries.iter().find(|e| e.path == root) {
            return Err(RegistryError::DuplicatePath {
                path: root,
                name: existing.name.clone(),
            });
        }
        if self.entries.iter().any(|e| e.name == name) {
            return Err(RegistryError::DuplicateName(name));
        }
        let entry = ProjectEntry { name, path: root };
        let project = Project::inspect(&entry);
        self.entries.push(entry);
        Ok(project)
    }

    /// Forgets a project. Its files are not touched. Nothing is written until
    /// [`Registry::save`].
    pub fn remove(&mut self, name: &str) -> Result<Project, RegistryError> {
        let index = self
            .entries
            .iter()
            .position(|e| e.name.as_str() == name)
            .ok_or_else(|| RegistryError::UnknownProject(name.to_owned()))?;
        let entry = self.entries.remove(index);
        Ok(Project::inspect(&entry))
    }

    /// Writes the registry back, creating the configuration directory if it
    /// is missing. The file is replaced whole, through a temporary file, so a
    /// reader never sees half of it.
    pub fn save(&self) -> Result<(), RegistryError> {
        let text = toml::to_string(&ProjectsFile {
            projects: self.entries.clone(),
        })?;
        let write_err = |source| RegistryError::Write {
            path: self.file.clone(),
            source,
        };
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir).map_err(write_err)?;
        }
        let tmp = self.file.with_extension("toml.tmp");
        std::fs::write(&tmp, text).map_err(write_err)?;
        std::fs::rename(&tmp, &self.file).map_err(write_err)
    }
}

/// The root of the Git repository that contains `dir`: the nearest directory,
/// from `dir` upwards, that has a `.git` entry. A `.git` file counts too, as
/// in a worktree or a submodule.
pub fn find_repo_root(dir: &Path) -> Option<PathBuf> {
    dir.ancestors()
        .find(|d| d.join(".git").exists())
        .map(Path::to_path_buf)
}

/// The vault of the repository at `root`: the first of the root and `doc/`
/// that holds a `.hmd/` directory.
pub fn find_vault(root: &Path) -> Option<PathBuf> {
    VAULT_CANDIDATES
        .iter()
        .map(|rel| {
            if rel.is_empty() {
                root.to_path_buf()
            } else {
                root.join(rel)
            }
        })
        .find(|d| d.join(".hmd").is_dir())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn repo(vault: Option<&str>) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join(".git")).unwrap();
        if let Some(v) = vault {
            std::fs::create_dir_all(dir.path().join(v).join(".hmd")).unwrap();
        }
        dir
    }

    #[test]
    fn names_are_validated() {
        assert!("tab".parse::<ProjectName>().is_ok());
        assert!("my project".parse::<ProjectName>().is_ok());
        for bad in ["", ".", "..", "a/b", "a\\b", " tab", "tab\n"] {
            assert!(bad.parse::<ProjectName>().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_root_vault_wins_over_doc() {
        let dir = repo(Some("doc"));
        std::fs::create_dir(dir.path().join(".hmd")).unwrap();
        assert_eq!(find_vault(dir.path()), Some(dir.path().to_path_buf()));
    }

    #[test]
    fn the_vault_is_found_in_doc() {
        let dir = repo(Some("doc"));
        assert_eq!(find_vault(dir.path()), Some(dir.path().join("doc")));
    }

    #[test]
    fn no_vault_elsewhere() {
        let dir = repo(Some("notes"));
        assert_eq!(find_vault(dir.path()), None);
    }

    #[test]
    fn the_root_is_found_from_a_subdirectory_and_a_git_file_counts() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".git"), "gitdir: elsewhere").unwrap();
        let sub = dir.path().join("a/b");
        std::fs::create_dir_all(&sub).unwrap();
        assert_eq!(find_repo_root(&sub), Some(dir.path().to_path_buf()));
    }

    #[test]
    fn add_save_load_remove() {
        let config = tempfile::tempdir().unwrap();
        let dir = repo(Some("doc"));
        let root = dir.path().canonicalize().unwrap();
        let sub = root.join("src");
        std::fs::create_dir(&sub).unwrap();

        let mut reg = Registry::load(config.path()).unwrap();
        assert!(reg.entries().is_empty());
        let name: ProjectName = "p".parse().unwrap();
        let added = reg.add(&sub, Some(name.clone())).unwrap();
        assert_eq!(added.path, root);
        assert_eq!(added.vault, Some(root.join("doc")));
        assert_eq!(added.status, ProjectStatus::Ok);
        reg.save().unwrap();

        let mut reg = Registry::load(config.path()).unwrap();
        assert_eq!(
            reg.entries(),
            &[ProjectEntry {
                name: name.clone(),
                path: root.clone()
            }]
        );
        assert!(matches!(
            reg.add(&root, Some("q".parse().unwrap())),
            Err(RegistryError::DuplicatePath { .. })
        ));
        reg.remove("p").unwrap();
        assert!(matches!(
            reg.remove("p"),
            Err(RegistryError::UnknownProject(_))
        ));
    }

    #[test]
    fn duplicate_names_are_refused() {
        let mut reg = Registry::load(tempfile::tempdir().unwrap().path()).unwrap();
        let (a, b) = (repo(None), repo(None));
        reg.add(a.path(), Some("x".parse().unwrap())).unwrap();
        assert!(matches!(
            reg.add(b.path(), Some("x".parse().unwrap())),
            Err(RegistryError::DuplicateName(_))
        ));
    }

    #[test]
    fn status_reflects_the_disk() {
        let dir = repo(None);
        let entry = ProjectEntry {
            name: "n".parse().unwrap(),
            path: dir.path().to_path_buf(),
        };
        assert_eq!(Project::inspect(&entry).status, ProjectStatus::NoVault);
        let gone = ProjectEntry {
            name: "g".parse().unwrap(),
            path: dir.path().join("gone"),
        };
        assert_eq!(Project::inspect(&gone).status, ProjectStatus::Missing);
    }

    #[test]
    fn outside_a_repository_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let mut reg = Registry::load(dir.path()).unwrap();
        // The temporary directory may itself sit inside a repository on
        // some machines; only assert when it does not.
        if find_repo_root(&dir.path().canonicalize().unwrap()).is_none() {
            assert!(matches!(
                reg.add(dir.path(), None),
                Err(RegistryError::NotARepository(_))
            ));
        }
    }
}
