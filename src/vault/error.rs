//! What can go wrong.

use std::fmt;
use std::io;
use std::path::PathBuf;

use crate::vault::path::CardPath;

/// Why a write was refused before anything was written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Refusal {
    /// The path is empty.
    Empty,
    /// The path is absolute.
    Absolute,
    /// The path holds a `..` component.
    ParentComponent,
    /// The path holds an empty or `.` component, a backslash, or a NUL.
    Malformed,
    /// A component starts with `.`: hidden files and folders such as `.hmd/`
    /// and `.git/` are not cards.
    Hidden,
    /// The path lies in the vault's `discussion/` folder, which only the
    /// discussion protocol writes.
    Discussion,
    /// The file name has no card extension (`.hmd`, `.md`, `.markdown`).
    NotACardExtension,
    /// The path, once symbolic links are followed, lies outside the vault.
    EscapesVault,
    /// The path lies in a nested vault, a directory with its own `.hmd/`.
    NestedVault,
    /// The card's directory does not exist, or is not a directory.
    NoDirectory,
    /// The file at the path is a symbolic link.
    Symlink,
    /// The path names something that is not a regular file.
    NotAFile,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Refusal::Empty => "the path is empty",
            Refusal::Absolute => "the path is absolute",
            Refusal::ParentComponent => "the path holds a `..` component",
            Refusal::Malformed => "the path holds an empty or `.` component, a backslash, or a NUL",
            Refusal::Hidden => "the path holds a hidden component",
            Refusal::Discussion => "the path lies in the discussion folder",
            Refusal::NotACardExtension => "the file name has no card extension",
            Refusal::EscapesVault => "the path leads outside the vault",
            Refusal::NestedVault => "the path lies in a nested vault",
            Refusal::NoDirectory => "the card's directory does not exist",
            Refusal::Symlink => "the file is a symbolic link",
            Refusal::NotAFile => "the path is not a regular file",
        })
    }
}

/// What can go wrong opening, reading or writing a vault.
#[derive(Debug)]
#[non_exhaustive]
pub enum VaultError {
    /// The directory holds no `.hmd/`.
    NotAVault(PathBuf),
    /// The vault's `location_path` names a directory outside the vault.
    NamespaceOutsideVault(PathBuf),
    /// `hypermarkdown` could not load the vault.
    Load(hypermarkdown::Error),
    /// A file could not be read or written.
    Io {
        /// The file or directory concerned.
        path: PathBuf,
        /// The failure.
        source: io::Error,
    },
    /// The vault has no card at this path.
    NotACard(CardPath),
    /// A write was refused, and nothing was written.
    Refused {
        /// The path as the caller gave it.
        path: String,
        /// Why it was refused.
        reason: Refusal,
    },
}

impl VaultError {
    pub(crate) fn io(path: impl Into<PathBuf>, source: io::Error) -> Self {
        VaultError::Io {
            path: path.into(),
            source,
        }
    }

    pub(crate) fn refused(path: &str, reason: Refusal) -> Self {
        VaultError::Refused {
            path: path.to_owned(),
            reason,
        }
    }

    /// The refusal, when this is a refused write.
    pub fn refusal(&self) -> Option<Refusal> {
        match self {
            VaultError::Refused { reason, .. } => Some(*reason),
            _ => None,
        }
    }
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            VaultError::NotAVault(path) => {
                write!(f, "{} holds no `.hmd/` directory", path.display())
            }
            VaultError::NamespaceOutsideVault(path) => write!(
                f,
                "the vault's `location_path` names {}, outside the vault",
                path.display()
            ),
            VaultError::Load(err) => write!(f, "cannot load the vault: {err}"),
            VaultError::Io { path, source } => write!(f, "{}: {source}", path.display()),
            VaultError::NotACard(path) => write!(f, "the vault has no card {path}"),
            VaultError::Refused { path, reason } => {
                write!(f, "refused to write {path:?}: {reason}")
            }
        }
    }
}

impl std::error::Error for VaultError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            VaultError::Load(err) => Some(err),
            VaultError::Io { source, .. } => Some(source),
            VaultError::NotAVault(_)
            | VaultError::NamespaceOutsideVault(_)
            | VaultError::NotACard(_)
            | VaultError::Refused { .. } => None,
        }
    }
}

impl From<hypermarkdown::Error> for VaultError {
    fn from(err: hypermarkdown::Error) -> Self {
        VaultError::Load(err)
    }
}
