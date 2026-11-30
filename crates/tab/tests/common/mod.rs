//! Helpers shared by the integration tests: a temporary repository with a
//! vault in `doc/`, filled from the fixtures of `tab-vault` and
//! `tab-discussion`.

#![allow(dead_code, clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::{Path, PathBuf};

use tab::projects::Registry;
use tab::settings::Settings;

/// The discussion the tests mostly read: three agents and a person, `jo`.
pub const SHELL: &str = "2026-11-29-ui-shell-01";

fn fixtures(krate: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join(krate)
        .join("tests/fixtures/vault")
}

pub fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), &target).unwrap();
        }
    }
}

/// A repository named `name` under `parent`, with `.git/` and a vault in
/// `doc/` holding the vault fixture's cards and the discussion fixtures.
/// Returns its canonical root.
pub fn repo(parent: &Path, name: &str) -> PathBuf {
    let root = parent.join(name);
    fs::create_dir_all(root.join(".git")).unwrap();
    let doc = root.join("doc");
    copy_dir(&fixtures("tab-vault"), &doc);
    copy_dir(
        &fixtures("tab-discussion").join("discussion"),
        &doc.join("discussion"),
    );
    fs::create_dir_all(root.join("src")).unwrap();
    root.canonicalize().unwrap()
}

/// Registers `root` as `name` in the configuration directory.
pub fn register(config: &Path, root: &Path, name: &str) {
    let mut registry = Registry::load(config).unwrap();
    registry.add(root, Some(name.parse().unwrap())).unwrap();
    registry.save().unwrap();
}

/// Sets the person's name.
pub fn set_name(config: &Path, name: &str) {
    Settings {
        name: Some(name.parse().unwrap()),
    }
    .save(config)
    .unwrap();
}

/// A configuration directory and a work directory, with one project `p`
/// registered at `work/repo`, and its root.
pub fn setup() -> (tempfile::TempDir, tempfile::TempDir, PathBuf) {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = repo(work.path(), "repo");
    register(config.path(), &root, "p");
    (config, work, root)
}
