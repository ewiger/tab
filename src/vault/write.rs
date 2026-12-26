//! Contained, atomic writes of one card.
//!
//! A write stays inside the vault whatever path it is given. The path is
//! checked as written (relative, no `..`, no hidden component, a card
//! extension, not in `discussion/`), then again after symbolic links are
//! followed: the card's directory must exist, lie inside the namespace root,
//! outside `discussion/` and outside any nested vault, and the file itself
//! must not be a symbolic link. The text goes to a temporary file in the same
//! directory, which is synced and renamed over the card, so a reader sees the
//! old card or the new one and never a part of either.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::vault::discovery::MARKER_DIR;
use crate::vault::error::{Refusal, VaultError};
use crate::vault::path::CardPath;
use crate::vault::reader::{DISCUSSION_DIR, Vault};

impl Vault {
    /// Writes `contents` to the card at `relative_path`, relative to the
    /// namespace root, creating the card if it does not exist, and reloads
    /// the vault.
    ///
    /// Refuses, writing nothing, any path that leads outside the vault or
    /// into its `discussion/` folder; see [`Refusal`] for every reason. The
    /// card's directory must already exist.
    pub fn save_card(
        &mut self,
        relative_path: &str,
        contents: &str,
    ) -> Result<CardPath, VaultError> {
        let refuse = |reason| VaultError::refused(relative_path, reason);
        let path = CardPath::parse(relative_path).map_err(refuse)?;
        if is_discussion(path.components().next()) {
            return Err(refuse(Refusal::Discussion));
        }

        let directory = self.card_directory(&path).map_err(refuse)?;
        let target = directory.join(path.file_name());
        match fs::symlink_metadata(&target) {
            Ok(meta) if meta.file_type().is_symlink() => return Err(refuse(Refusal::Symlink)),
            Ok(meta) if !meta.is_file() => return Err(refuse(Refusal::NotAFile)),
            Ok(_) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(VaultError::io(&target, err)),
        }

        write_atomically(&directory, path.file_name(), contents)?;
        self.reload()?;
        Ok(path)
    }

    /// The card's directory on disk, with symbolic links followed, once it is
    /// known to lie in the vault, outside `discussion/` and outside any nested
    /// vault.
    fn card_directory(&self, path: &CardPath) -> Result<PathBuf, Refusal> {
        let root = self.namespace_root();
        let mut lexical = root.to_path_buf();
        lexical.extend(path.parent_components());
        let directory = lexical.canonicalize().map_err(|_| Refusal::NoDirectory)?;
        if !directory.is_dir() {
            return Err(Refusal::NoDirectory);
        }
        let inside = directory
            .strip_prefix(root)
            .map_err(|_| Refusal::EscapesVault)?;

        // The path as written was checked; this is where it actually leads.
        let mut parts = Vec::new();
        for component in inside.components() {
            match component {
                Component::Normal(part) => parts.push(part),
                _ => return Err(Refusal::EscapesVault),
            }
        }
        if is_discussion(parts.first().and_then(|part| part.to_str())) {
            return Err(Refusal::Discussion);
        }
        if parts
            .iter()
            .any(|part| part.to_str().is_none_or(|part| part.starts_with('.')))
        {
            return Err(Refusal::Hidden);
        }
        let mut below = root.to_path_buf();
        for part in parts {
            below.push(part);
            if below.join(MARKER_DIR).exists() {
                return Err(Refusal::NestedVault);
            }
        }
        Ok(directory)
    }
}

/// Whether a first component names the discussion folder. Compared without
/// case, since a case-insensitive file system reaches the folder either way.
fn is_discussion(first: Option<&str>) -> bool {
    first.is_some_and(|first| first.eq_ignore_ascii_case(DISCUSSION_DIR))
}

/// Writes `contents` to `directory/name` through a temporary file in the same
/// directory and a rename.
fn write_atomically(directory: &Path, name: &str, contents: &str) -> Result<(), VaultError> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let target = directory.join(name);

    let (temp, file) = loop {
        let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
        // A leading dot keeps the resolver from ever listing it.
        let temp = directory.join(format!(".{name}.{}.{unique}.tmp", std::process::id()));
        match OpenOptions::new().write(true).create_new(true).open(&temp) {
            Ok(file) => break (temp, file),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(VaultError::io(&temp, err)),
        }
    };

    if let Err(err) = fill_and_rename(file, contents, &temp, &target) {
        let _ = fs::remove_file(&temp);
        return Err(VaultError::io(&target, err));
    }

    // Make the rename itself durable where a directory can be synced.
    #[cfg(unix)]
    if let Ok(dir) = fs::File::open(directory) {
        let _ = dir.sync_all();
    }
    Ok(())
}

/// Writes the text to the temporary file, gives it the card's permissions
/// when the card exists, syncs it, and renames it over the card.
fn fill_and_rename(
    mut file: fs::File,
    contents: &str,
    temp: &Path,
    target: &Path,
) -> io::Result<()> {
    file.write_all(contents.as_bytes())?;
    if let Ok(meta) = fs::metadata(target) {
        file.set_permissions(meta.permissions())?;
    }
    file.sync_all()?;
    drop(file);
    fs::rename(temp, target)
}
