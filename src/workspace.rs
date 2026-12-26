//! What the API and the command line share: Tab's configuration directory,
//! the registered projects found by name or by a directory inside one, and
//! the person's name.

use std::path::{Path, PathBuf};

use crate::error::{Error, Result};
use crate::projects::{Project, ProjectEntry, ProjectName, ProjectStatus, Registry};
use crate::settings::{PersonName, Settings};

/// Tab's configuration, read afresh for every request or command, so a
/// change from the command line shows without a restart.
#[derive(Debug, Clone)]
pub struct Workspace {
    config_dir: PathBuf,
}

/// A registered project that has a vault, ready to be read.
#[derive(Debug, Clone)]
pub struct OpenProject {
    pub name: ProjectName,
    pub root: PathBuf,
    /// The vault's root, the directory with `.hmd/`.
    pub vault: PathBuf,
}

impl OpenProject {
    /// The project, ready to be read, or why it cannot be: it is missing or
    /// has no vault.
    pub fn from_project(project: Project) -> Result<Self> {
        match (project.status, project.vault) {
            (ProjectStatus::Ok, Some(vault)) => Ok(Self {
                name: project.name,
                root: project.path,
                vault,
            }),
            (ProjectStatus::Missing, _) => Err(Error::conflict(format!(
                "project {} is missing: {} is not a directory",
                project.name,
                project.path.display()
            ))),
            _ => Err(Error::conflict(format!(
                "project {} has no vault at its root or in doc/",
                project.name
            ))),
        }
    }
}

impl Workspace {
    pub fn new(config_dir: PathBuf) -> Self {
        Self { config_dir }
    }

    /// The workspace in Tab's configuration directory.
    pub fn from_env() -> Result<Self> {
        Ok(Self::new(crate::config::config_dir()?))
    }

    pub fn config_dir(&self) -> &Path {
        &self.config_dir
    }

    pub fn registry(&self) -> Result<Registry> {
        Ok(Registry::load(&self.config_dir)?)
    }

    pub fn settings(&self) -> Result<Settings> {
        Ok(Settings::load(&self.config_dir)?)
    }

    /// The person's name, or a conflict when it is not set.
    pub fn person(&self) -> Result<PersonName> {
        self.settings()?.require_name()
    }

    /// The registered project with this name.
    pub fn project(&self, name: &str) -> Result<OpenProject> {
        let registry = self.registry()?;
        let entry = registry
            .entries()
            .iter()
            .find(|e| e.name.as_str() == name)
            .ok_or_else(|| Error::not_found(format!("no project named {name:?} is registered")))?;
        OpenProject::from_project(Project::inspect(entry))
    }

    /// The registered project with this name, or else the one whose
    /// repository holds `dir`; the innermost, when they nest.
    pub fn project_for(&self, name: Option<&str>, dir: &Path) -> Result<OpenProject> {
        if let Some(name) = name {
            return self.project(name);
        }
        let entry = self.registered_at(dir)?.ok_or_else(|| {
            Error::not_found(format!(
                "{} is not inside a registered project; give one with --project NAME, \
                 or register it with `tab project add`",
                dir.display()
            ))
        })?;
        OpenProject::from_project(Project::inspect(&entry))
    }

    /// The registered project whose repository holds `dir`, the innermost
    /// when they nest, whether or not it has a vault; `None` when `dir` is in
    /// none.
    pub fn registered_at(&self, dir: &Path) -> Result<Option<ProjectEntry>> {
        let dir = dir
            .canonicalize()
            .map_err(|e| Error::internal(format!("cannot open {}: {e}", dir.display())))?;
        Ok(self
            .registry()?
            .entries()
            .iter()
            .filter(|e| dir.starts_with(&e.path))
            .max_by_key(|e| e.path.components().count())
            .cloned())
    }

    /// Every registered project with a vault, in the registry's order. The
    /// others are left out.
    pub fn open_projects(&self) -> Result<Vec<OpenProject>> {
        Ok(self
            .registry()?
            .projects()
            .into_iter()
            .filter_map(|p| OpenProject::from_project(p).ok())
            .collect())
    }
}
