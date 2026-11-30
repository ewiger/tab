//! Where a project's vault is.

use std::path::{Path, PathBuf};

/// The directory that marks a vault's root.
pub const MARKER_DIR: &str = hypermarkdown::MARKER_DIR;

/// The directories, relative to a repository root and in the order tried,
/// that may hold a project's vault: the root itself, then `doc/`.
pub const VAULT_CANDIDATES: [&str; 2] = ["", "doc"];

/// The vault of the repository at `repo_root`: the first of the root and its
/// `doc/` that holds a `.hmd/` directory, or `None` when neither does.
pub fn find_vault(repo_root: &Path) -> Option<PathBuf> {
    VAULT_CANDIDATES
        .iter()
        .map(|candidate| {
            if candidate.is_empty() {
                repo_root.to_path_buf()
            } else {
                repo_root.join(candidate)
            }
        })
        .find(|dir| dir.join(MARKER_DIR).is_dir())
}
