//! Embeds the built web UI, `ui/dist`, into the binary.
//!
//! The script walks `ui/dist` and writes `ui_assets.rs` into `OUT_DIR`: a
//! table of every file's path, relative to `dist/`, and its bytes through
//! `include_bytes!`. When `ui/dist` does not exist, the table is empty and
//! the server serves a page that says how to build the UI, so `cargo build`
//! works without Node.
//!
//! Cargo reruns the script when anything under `ui/dist` changes, or when it
//! appears or goes away.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn main() -> Result<()> {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?);
    let dist = manifest.join("../../ui/dist");
    // Cargo scans a watched directory recursively. It reruns the script on
    // every build for a path that is missing, which would recompile the
    // crate each time, so without `dist/` the script watches `ui/`, where
    // the build creates it.
    let mut files = Vec::new();
    if dist.is_dir() {
        println!("cargo::rerun-if-changed={}", dist.display());
        collect(&dist, &dist, &mut files)?;
    } else {
        println!(
            "cargo::rerun-if-changed={}",
            manifest.join("../../ui").display()
        );
    }
    files.sort();

    let mut table = String::from("&[\n");
    for (name, path) in &files {
        writeln!(table, "    ({name:?}, include_bytes!({path:?})),")?;
    }
    table.push_str("]\n");

    // Written only when it changed, so a rerun with nothing new does not
    // recompile the crate.
    let out = PathBuf::from(std::env::var("OUT_DIR")?).join("ui_assets.rs");
    if std::fs::read_to_string(&out).ok().as_deref() != Some(table.as_str()) {
        std::fs::write(out, table)?;
    }
    Ok(())
}

/// Every file under `dir`, as its `/`-separated path relative to `root` and
/// its absolute path.
fn collect(root: &Path, dir: &Path, files: &mut Vec<(String, String)>) -> Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            collect(root, &path, files)?;
            continue;
        }
        let relative = path.strip_prefix(root)?;
        let name = relative
            .components()
            .map(|c| c.as_os_str().to_str())
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| format!("not a UTF-8 path: {}", path.display()))?
            .join("/");
        let absolute = path
            .canonicalize()?
            .to_str()
            .ok_or_else(|| format!("not a UTF-8 path: {}", path.display()))?
            .to_owned();
        files.push((name, absolute));
    }
    Ok(())
}
