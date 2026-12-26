//! The path of a card inside a vault.

use std::fmt;
use std::path::Path;

use crate::vault::error::Refusal;

/// The extensions a card file may have, as `hypermarkdown` binds them.
pub(crate) const CARD_EXTENSIONS: [&str; 3] = [".hmd", ".md", ".markdown"];

/// A card's path, relative to the vault's namespace root, with `/` between
/// components.
///
/// A path parsed with [`CardPath::parse`] is relative, has no empty, `.` or
/// `..` component, no hidden component, no backslash or NUL, and ends in a
/// card extension. It says nothing about the file system: whether the file
/// exists, or where symbolic links lead, is checked where it matters.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CardPath(String);

impl CardPath {
    /// Parses a card path as a caller wrote it.
    pub fn parse(path: &str) -> Result<CardPath, Refusal> {
        if path.is_empty() {
            return Err(Refusal::Empty);
        }
        if path.starts_with('/') || path.starts_with('\\') || Path::new(path).is_absolute() {
            return Err(Refusal::Absolute);
        }
        if path.contains('\\') || path.contains('\0') || path.contains(':') {
            return Err(Refusal::Malformed);
        }
        for component in path.split('/') {
            match component {
                ".." => return Err(Refusal::ParentComponent),
                "" | "." => return Err(Refusal::Malformed),
                hidden if hidden.starts_with('.') => return Err(Refusal::Hidden),
                _ => {}
            }
        }
        if !CARD_EXTENSIONS.iter().any(|ext| {
            path.len() > ext.len()
                && path
                    .get(path.len() - ext.len()..)
                    .is_some_and(|tail| tail.eq_ignore_ascii_case(ext))
        }) {
            return Err(Refusal::NotACardExtension);
        }
        Ok(CardPath(path.to_owned()))
    }

    /// A path as the resolver reported it; the resolver only reports cards it
    /// walked to, so no check is repeated.
    pub(crate) fn from_resolver(path: &str) -> CardPath {
        CardPath(path.to_owned())
    }

    /// The path as a string.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The path's components.
    pub fn components(&self) -> impl Iterator<Item = &str> {
        self.0.split('/')
    }

    /// The file name, the last component.
    pub fn file_name(&self) -> &str {
        self.0.rsplit('/').next().unwrap_or(&self.0)
    }

    /// The directory components, without the file name.
    pub fn parent_components(&self) -> Vec<&str> {
        let mut parts: Vec<&str> = self.components().collect();
        parts.pop();
        parts
    }

    /// The name a reference calls the card by: the file name without its
    /// extension, or the directory's name for a folder note (`index`).
    pub fn name(&self) -> &str {
        let file = self.file_name();
        let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
        if stem == "index"
            && let Some(directory) = self.parent_components().last()
        {
            return directory;
        }
        stem
    }
}

impl fmt::Display for CardPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl AsRef<str> for CardPath {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn a_plain_relative_card_path_parses() {
        let path = CardPath::parse("wiki/kanban.hmd").unwrap();
        assert_eq!(path.as_str(), "wiki/kanban.hmd");
        assert_eq!(path.file_name(), "kanban.hmd");
        assert_eq!(path.name(), "kanban");
        assert_eq!(path.parent_components(), ["wiki"]);
        assert!(CardPath::parse("README.md").is_ok());
        assert!(CardPath::parse("a/b.markdown").is_ok());
    }

    #[test]
    fn a_folder_note_is_named_by_its_directory() {
        assert_eq!(CardPath::parse("wiki/index.hmd").unwrap().name(), "wiki");
        assert_eq!(CardPath::parse("index.hmd").unwrap().name(), "index");
    }

    #[test]
    fn malformed_paths_are_refused() {
        let cases = [
            ("", Refusal::Empty),
            ("/etc/passwd.hmd", Refusal::Absolute),
            ("\\x.hmd", Refusal::Absolute),
            ("../x.hmd", Refusal::ParentComponent),
            ("a/../../x.hmd", Refusal::ParentComponent),
            ("a/..", Refusal::ParentComponent),
            ("a//b.hmd", Refusal::Malformed),
            ("./a.hmd", Refusal::Malformed),
            ("a/./b.hmd", Refusal::Malformed),
            ("a/", Refusal::Malformed),
            ("a\\..\\b.hmd", Refusal::Malformed),
            ("a\0.hmd", Refusal::Malformed),
            ("C:x.hmd", Refusal::Malformed),
            (".hmd/config.hmd", Refusal::Hidden),
            ("a/.git/x.hmd", Refusal::Hidden),
            (".hidden.hmd", Refusal::Hidden),
            ("a.txt", Refusal::NotACardExtension),
            ("a", Refusal::NotACardExtension),
            (".hmd", Refusal::Hidden),
            ("dir/.md", Refusal::Hidden),
        ];
        for (path, expected) in cases {
            assert_eq!(CardPath::parse(path), Err(expected), "{path:?}");
        }
    }
}
