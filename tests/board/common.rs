//! A vault of issue cards on disk.

#![allow(dead_code, clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::Path;

use tab::board::{Board, Column};
use tab::vault::Vault;

pub fn write(root: &Path, path: &str, text: &str) {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, text).unwrap();
}

pub fn read(root: &Path, path: &str) -> String {
    fs::read_to_string(root.join(path)).unwrap()
}

/// A card with a valid claim; `priority` is left out for none.
pub fn card(id: &str, column: &str, priority: Option<u64>) -> String {
    let priority = priority.map_or(String::new(), |p| format!("priority: {p}\n"));
    format!(
        "---\ntype: TabKanbanCard\ncolumn: {column}\n{priority}opened: 2026-12-26\n---\n# {id} — Issue {id}\n\n## What\n\nText.\n"
    )
}

/// A vault with these files.
pub fn vault(files: &[(&str, String)]) -> (tempfile::TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), ".hmd/config.toml", "# defaults\n");
    for (path, text) in files {
        write(dir.path(), path, text);
    }
    let vault = Vault::open(dir.path()).unwrap();
    (dir, vault)
}

pub fn column<'a>(board: &'a Board, name: &str) -> &'a Column {
    board.columns.iter().find(|c| c.name == name).unwrap()
}

pub fn ids(board: &Board, name: &str) -> Vec<String> {
    column(board, name)
        .issues
        .iter()
        .map(|i| i.id.clone())
        .collect()
}
