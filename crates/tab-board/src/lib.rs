//! Reads a vault's Kanban boards, as TAB-0011 specifies under *What Boards
//! reads*.
//!
//! A board is a `kanban.yaml` file anywhere in the vault, in the schema of
//! the Kanban convention (`doc/wiki/kanban.hmd`): a `board` mapping with a
//! `title`, a `description`, the `columns` in flow order, `last_id`, and
//! `items`, each column's ordered list of `{ id, title, file }` cards. Each
//! card's issue file is read for what the board shows of it: its `Opened`
//! and `Related` lines and the first paragraph of its *What*.
//!
//! The files are the only state. Nothing here writes, and nothing is
//! cached: every read is of the files as they are now. Where the board and a
//! card disagree, the answer says so in [`Check`]s instead of choosing one.

#![forbid(unsafe_code)]

mod card;

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_yaml_ng::Value;
use tab_vault::{CardPath, Vault};

/// The file name of a board.
pub const BOARD_FILE: &str = "kanban.yaml";
/// The largest board file read, in bytes: 1 MiB.
pub const MAX_BOARD_BYTES: u64 = 1024 * 1024;
/// How deep under the namespace root a board is looked for.
pub const MAX_DEPTH: usize = 6;
/// The most boards one vault answers.
pub const MAX_BOARDS: usize = 32;

/// One `kanban.yaml`, with the issues it lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Board {
    /// The file's path relative to the namespace root, `issues/kanban.yaml`.
    pub path: String,
    pub title: String,
    pub description: String,
    pub last_id: Option<u64>,
    /// The declared columns in flow order, then any column `items` uses
    /// without declaring it.
    pub columns: Vec<Column>,
    /// What is wrong with the board as a whole, one sentence each.
    pub problems: Vec<String>,
}

/// A column and its issues, highest priority first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Column {
    pub name: String,
    pub description: String,
    /// False for a column that `items` uses and `columns` does not declare.
    pub declared: bool,
    pub issues: Vec<Issue>,
}

/// An issue as the board lists it, with what its card adds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Issue {
    /// The persistent identifier, `0007`, as the board writes it.
    pub id: String,
    /// The title the board gives it.
    pub title: String,
    /// The `file` the board gives, relative to the board.
    pub file: String,
    /// The card's path relative to the namespace root, when it is a card of
    /// the vault.
    pub card: Option<String>,
    /// Whether the file is under the board's `archive/`.
    pub archived: bool,
    /// The card's `**Opened**:` line.
    pub opened: Option<String>,
    /// The card's `**Column**:` line.
    pub column_line: Option<String>,
    /// The links of the card's `**Related**:` line.
    pub related: Vec<Related>,
    /// The first paragraph of the card's *What*, on one line.
    pub summary: Option<String>,
    /// Where the board and the card disagree, or the card is missing.
    pub checks: Vec<Check>,
}

/// A link of an issue's `**Related**:` line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Related {
    pub label: String,
    /// The link as the card writes it.
    pub href: String,
    /// The card it leads to, relative to the namespace root, when it is one.
    pub card: Option<String>,
}

/// A disagreement the board shows on an issue. The convention requires each
/// of them not to happen; the files decide which side is right.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Check {
    /// The `file` is not a card of the vault.
    MissingCard,
    /// The card has no `**Column**:` line.
    NoColumnLine,
    /// The card's `**Column**:` line names another column.
    ColumnMismatch { line: String },
    /// The number in the card's heading is not the board's id.
    NumberMismatch { heading: String },
    /// Another issue on the board has the same id.
    DuplicateId,
    /// The id is above the board's `last_id`.
    AboveLastId { last_id: u64 },
    /// The id is not written as a quoted string, so its leading zeros may
    /// have been lost.
    UnquotedId,
}

// The file, as the convention writes it. Everything is optional, so that a
// board with a gap still reads.

#[derive(Debug, Deserialize)]
struct BoardFile {
    board: RawBoard,
}

#[derive(Debug, Deserialize)]
struct RawBoard {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    columns: Vec<RawColumn>,
    #[serde(default)]
    last_id: Option<u64>,
    #[serde(default)]
    items: BTreeMap<String, Option<Vec<RawIssue>>>,
}

#[derive(Debug, Deserialize)]
struct RawColumn {
    name: String,
    #[serde(default)]
    description: String,
}

#[derive(Debug, Deserialize)]
struct RawIssue {
    id: Value,
    #[serde(default)]
    title: String,
    #[serde(default)]
    file: String,
}

/// Every board of the vault, ordered by path. A board that does not read is
/// answered with its problem and no columns, never left out.
pub fn read_boards(vault: &Vault) -> Vec<Board> {
    let root = vault.namespace_root();
    let mut found = Vec::new();
    find_boards(root, root, 0, &mut found);
    found.sort();
    found.truncate(MAX_BOARDS);
    found
        .into_iter()
        .map(|path| read_board(vault, &path))
        .collect()
}

/// The paths of the `kanban.yaml` files under `dir`, relative to `root`.
/// Hidden folders and symbolic links are not followed.
fn find_boards(root: &Path, dir: &Path, depth: usize, found: &mut Vec<String>) {
    if depth > MAX_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            find_boards(root, &path, depth + 1, found);
        } else if kind.is_file()
            && name == BOARD_FILE
            && let Some(rel) = path.strip_prefix(root).ok().and_then(Path::to_str)
        {
            found.push(rel.replace('\\', "/"));
        }
    }
}

/// The board at `path`, relative to the namespace root.
pub fn read_board(vault: &Vault, path: &str) -> Board {
    let mut board = Board {
        path: path.to_owned(),
        title: path.to_owned(),
        description: String::new(),
        last_id: None,
        columns: Vec::new(),
        problems: Vec::new(),
    };
    let file = vault.namespace_root().join(path);
    match fs::symlink_metadata(&file) {
        Ok(meta) if meta.len() > MAX_BOARD_BYTES => {
            board.problems.push(format!(
                "{path} is larger than {MAX_BOARD_BYTES} bytes, so it is not read"
            ));
            return board;
        }
        Ok(meta) if !meta.is_file() => {
            board.problems.push(format!("{path} is not a file"));
            return board;
        }
        Ok(_) => {}
        Err(e) => {
            board.problems.push(format!("{path} does not read: {e}"));
            return board;
        }
    }
    let text = match fs::read_to_string(&file) {
        Ok(text) => text,
        Err(e) => {
            board.problems.push(format!("{path} does not read: {e}"));
            return board;
        }
    };
    let raw = match serde_yaml_ng::from_str::<BoardFile>(&text) {
        Ok(file) => file.board,
        Err(e) => {
            board
                .problems
                .push(format!("{path} is not a board in the Kanban schema: {e}"));
            return board;
        }
    };
    fill(vault, &mut board, raw);
    board
}

/// The directory of a board's path, `issues` for `issues/kanban.yaml`.
fn board_dir(path: &str) -> Vec<&str> {
    let mut parts: Vec<&str> = path.split('/').collect();
    parts.pop();
    parts
}

fn fill(vault: &Vault, board: &mut Board, raw: RawBoard) {
    if let Some(title) = raw.title.filter(|t| !t.trim().is_empty()) {
        board.title = title;
    }
    board.description = raw.description.unwrap_or_default();
    board.last_id = raw.last_id;
    let dir = board_dir(&board.path);

    let mut items = raw.items;
    for column in raw.columns {
        if board.columns.iter().any(|c| c.name == column.name) {
            board
                .problems
                .push(format!("the column {} is declared twice", column.name));
            continue;
        }
        let issues = items.remove(&column.name).flatten().unwrap_or_default();
        board.columns.push(Column {
            issues: issues.into_iter().map(|i| issue(vault, &dir, i)).collect(),
            name: column.name,
            description: column.description,
            declared: true,
        });
    }
    for (name, issues) in items {
        board.problems.push(format!(
            "items has a column {name} that columns does not declare"
        ));
        board.columns.push(Column {
            issues: issues
                .unwrap_or_default()
                .into_iter()
                .map(|i| issue(vault, &dir, i))
                .collect(),
            name,
            description: String::new(),
            declared: false,
        });
    }
    check_board(board);
}

/// The id as the board writes it, and whether it was quoted.
fn id_text(id: &Value) -> (String, bool) {
    match id {
        Value::String(s) => (s.clone(), true),
        Value::Number(n) => (n.to_string(), false),
        Value::Bool(b) => (b.to_string(), false),
        _ => (String::new(), false),
    }
}

/// `dir` joined with the relative `href`, `..` resolved; `None` when it
/// leaves the namespace root or is not relative.
fn join(dir: &[&str], href: &str) -> Option<String> {
    let href = href.split(['#', '?']).next().unwrap_or_default();
    if href.is_empty() || href.contains("://") || href.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = dir.to_vec();
    for part in href.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    Some(parts.join("/"))
}

/// The card at `path`, when the vault has one there.
fn vault_card(vault: &Vault, path: &str) -> Option<CardPath> {
    CardPath::parse(path).ok().filter(|p| vault.has_card(p))
}

fn issue(vault: &Vault, dir: &[&str], raw: RawIssue) -> Issue {
    let (id, quoted) = id_text(&raw.id);
    let archived = raw.file.split('/').next() == Some("archive");
    let mut issue = Issue {
        id,
        title: raw.title,
        card: None,
        archived,
        opened: None,
        column_line: None,
        related: Vec::new(),
        summary: None,
        checks: Vec::new(),
        file: raw.file,
    };
    if !quoted {
        issue.checks.push(Check::UnquotedId);
    }
    let card_path = join(dir, &issue.file).and_then(|p| vault_card(vault, &p));
    let Some(card_path) = card_path else {
        issue.checks.push(Check::MissingCard);
        return issue;
    };
    let Ok(source) = vault.card_source(&card_path) else {
        issue.checks.push(Check::MissingCard);
        return issue;
    };
    let parsed = card::parse(&source);
    let card_dir: Vec<&str> = card_path.parent_components();
    issue.related = parsed
        .related
        .into_iter()
        .map(|(label, href)| {
            let card = join(&card_dir, &href)
                .and_then(|p| vault_card(vault, &p))
                .map(|p| p.as_str().to_owned());
            Related { label, href, card }
        })
        .collect();
    if let Some(heading) = parsed.number.filter(|n| *n != issue.id) {
        issue.checks.push(Check::NumberMismatch { heading });
    }
    issue.opened = parsed.opened;
    issue.column_line = parsed.column;
    issue.summary = parsed.summary;
    issue.card = Some(card_path.as_str().to_owned());
    issue
}

/// The checks that need the whole board: the column lines, duplicate ids,
/// and ids above `last_id`.
fn check_board(board: &mut Board) {
    let mut seen: HashMap<String, usize> = HashMap::new();
    for column in &board.columns {
        for issue in &column.issues {
            *seen.entry(issue.id.clone()).or_default() += 1;
        }
    }
    let last_id = board.last_id;
    for column in &mut board.columns {
        let name = column.name.clone();
        for issue in &mut column.issues {
            if issue.card.is_some() {
                match &issue.column_line {
                    None => issue.checks.push(Check::NoColumnLine),
                    Some(line) if !line.eq_ignore_ascii_case(&name) => {
                        issue
                            .checks
                            .push(Check::ColumnMismatch { line: line.clone() });
                    }
                    Some(_) => {}
                }
            }
            if seen.get(&issue.id).copied().unwrap_or_default() > 1 {
                issue.checks.push(Check::DuplicateId);
            }
            if let (Some(last), Ok(n)) = (last_id, issue.id.parse::<u64>())
                && n > last
            {
                issue.checks.push(Check::AboveLastId { last_id: last });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_resolves_parent_components() {
        assert_eq!(
            join(&["issues"], "archive/0008-x.hmd").as_deref(),
            Some("issues/archive/0008-x.hmd")
        );
        assert_eq!(
            join(&["issues"], "../proposals/TAB-0001/index.hmd#goals").as_deref(),
            Some("proposals/TAB-0001/index.hmd")
        );
        assert_eq!(join(&["issues"], "../../outside.hmd"), None);
        assert_eq!(join(&["issues"], "https://example.org/x"), None);
        assert_eq!(join(&["issues"], "/abs.hmd"), None);
    }

    #[test]
    fn board_dir_drops_the_file_name() {
        assert_eq!(board_dir("issues/kanban.yaml"), vec!["issues"]);
        assert!(board_dir("kanban.yaml").is_empty());
    }
}
