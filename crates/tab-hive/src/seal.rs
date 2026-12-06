//! A generation's seal: its `SHA256SUMS`, checked against the files it
//! lists.

use std::fmt::Write as _;
use std::fs;
use std::io;
use std::path::{Component, Path};

use serde::Serialize;
use sha2::{Digest, Sha256};

/// The file that seals a generation.
pub const SEAL_FILE: &str = "SHA256SUMS";

/// The state of a generation's seal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Seal {
    /// No `SHA256SUMS`: the generation is still open.
    Open,
    /// Every file listed matches its hash.
    Intact,
    /// A listed file is missing, unreadable, outside the generation's
    /// folder, or does not match; or the list itself does not read.
    Broken,
}

/// The seal of the generation in `dir`. Reports and never repairs. A listed
/// path that leaves `dir`, as written or through a symbolic link, makes the
/// seal broken, and is never read.
pub fn check_seal(dir: &Path) -> Seal {
    let sums = dir.join(SEAL_FILE);
    match fs::symlink_metadata(&sums) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Seal::Open,
        Err(_) => return Seal::Broken,
        Ok(_) => {}
    }
    let Ok(list) = fs::read_to_string(&sums) else {
        return Seal::Broken;
    };
    let Ok(root) = dir.canonicalize() else {
        return Seal::Broken;
    };
    let intact = list
        .lines()
        .filter(|line| !line.trim().is_empty())
        .all(|line| matches(&root, line));
    if intact { Seal::Intact } else { Seal::Broken }
}

/// Whether one line, `<hash>  <path>` or `<hash> *<path>`, names a file
/// inside `root` whose hash it is.
fn matches(root: &Path, line: &str) -> bool {
    let line = line.trim_end_matches('\r');
    let (Some(hash), Some(rest)) = (line.get(..64), line.get(64..)) else {
        return false;
    };
    if !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let Some(rest) = rest.strip_prefix(' ') else {
        return false;
    };
    let name = rest
        .strip_prefix(' ')
        .or_else(|| rest.strip_prefix('*'))
        .unwrap_or(rest);
    let path = Path::new(name);
    if name.is_empty()
        || !path
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return false;
    }
    let Ok(file) = root.join(path).canonicalize() else {
        return false;
    };
    if !file.starts_with(root) || !file.is_file() {
        return false;
    }
    fs::read(&file).is_ok_and(|bytes| sha256_hex(&bytes).eq_ignore_ascii_case(hash))
}

/// The SHA-256 of `bytes`, in lowercase hexadecimal.
pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .fold(String::with_capacity(64), |mut out, b| {
            let _ = write!(out, "{b:02x}");
            out
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sealed(files: &[(&str, &str)], sums: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = dir.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        fs::write(dir.path().join(SEAL_FILE), sums).unwrap();
        dir
    }

    #[test]
    fn a_folder_without_sums_is_open() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(check_seal(dir.path()), Seal::Open);
    }

    #[test]
    fn matching_files_are_intact_and_a_change_breaks_the_seal() {
        let sums = format!(
            "{}  genome.hmd\n{} *genes/a.hmd\n",
            sha256_hex(b"genome"),
            sha256_hex(b"a")
        );
        let dir = sealed(&[("genome.hmd", "genome"), ("genes/a.hmd", "a")], &sums);
        assert_eq!(check_seal(dir.path()), Seal::Intact);
        fs::write(dir.path().join("genes/a.hmd"), "changed").unwrap();
        assert_eq!(check_seal(dir.path()), Seal::Broken);
    }

    #[test]
    fn a_missing_file_or_a_malformed_line_breaks_the_seal() {
        let missing = sealed(&[], &format!("{}  gone.hmd\n", sha256_hex(b"x")));
        assert_eq!(check_seal(missing.path()), Seal::Broken);
        let malformed = sealed(&[("a", "a")], "not a hash  a\n");
        assert_eq!(check_seal(malformed.path()), Seal::Broken);
    }

    #[test]
    fn a_path_that_leaves_the_folder_breaks_the_seal() {
        let outer = tempfile::tempdir().unwrap();
        fs::write(outer.path().join("secret"), "s").unwrap();
        let generation = outer.path().join("g0");
        fs::create_dir(&generation).unwrap();
        let hash = sha256_hex(b"s");
        for name in ["../secret", "/etc/hosts"] {
            fs::write(generation.join(SEAL_FILE), format!("{hash}  {name}\n")).unwrap();
            assert_eq!(check_seal(&generation), Seal::Broken, "{name}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outer.path().join("secret"), generation.join("link"))
                .unwrap();
            fs::write(generation.join(SEAL_FILE), format!("{hash}  link\n")).unwrap();
            assert_eq!(check_seal(&generation), Seal::Broken);
        }
    }
}
