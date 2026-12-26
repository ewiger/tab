//! Reads a vault's Kanban boards, as TAB-0011 specifies under *What Boards
//! reads*.
//!
//! An issue is a card whose frontmatter is a `TabKanbanCard`, a type written
//! in HQL (`doc/.hql/lib/tab/kanban/mod.hql`). `hql` applies the type, and
//! says which cards claim it, what is wrong with a broken claim, and the
//! board's order; nothing here repeats its rules. A board is a folder with
//! such cards in it, or in its `archive/`.
//!
//! The cards are the only state, and nothing is cached: every read is of the
//! files as they are now. The one write is [`move_issue`], which changes the
//! `column` and the `priority` of cards.

#![forbid(unsafe_code)]

mod card;
mod hql;
mod moves;

pub use hql::{HQL_ENV, HqlError};
pub use moves::{Move, MoveError, move_issue};

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use tab_vault::{CardPath, Target, Vault};

use crate::hql::{Answer, IssueRow};

/// The folder of a board that holds its finished issues.
pub const ARCHIVE_DIR: &str = "archive";
/// The column whose issues have no priority.
pub const DONE: &str = "done";
/// The name of the lane for the issues whose card names no column of the
/// board. It is not a column: nothing can be moved to it.
pub const UNPLACED: &str = "unplaced";

/// A folder of issue cards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Board {
    /// The folder's path relative to the namespace root, `issues`; `.` for
    /// the root itself.
    pub path: String,
    /// The title of the folder's note, or the path when it has none.
    pub title: String,
    /// The board's columns in flow order, then the unplaced issues when there
    /// are any.
    pub columns: Vec<Column>,
    /// What is wrong with the board as a whole, one sentence each.
    pub problems: Vec<String>,
}

/// A column and its issues, highest priority first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Column {
    pub name: String,
    pub description: String,
    /// False for the lane of the unplaced issues.
    pub declared: bool,
    /// Whether its issues have a priority a person can change.
    pub prioritized: bool,
    pub issues: Vec<Issue>,
}

/// An issue, as its card says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Issue {
    /// The persistent identifier, `0007`: the number the file name starts
    /// with, or the card's name when it has none.
    pub id: String,
    /// The card's title, without the number.
    pub title: String,
    /// The card's path relative to the namespace root.
    pub card: String,
    /// Whether the card is in the board's `archive/`.
    pub archived: bool,
    pub opened: Option<String>,
    pub priority: Option<u64>,
    /// The references of the card's *Related* section.
    pub related: Vec<Related>,
    /// The first paragraph of the card's *What*, on one line.
    pub summary: Option<String>,
    /// What is wrong with the card.
    pub checks: Vec<Check>,
}

/// A reference of an issue's *Related* section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Related {
    pub label: String,
    /// The reference as the card writes it.
    pub raw: String,
    /// The card it leads to, when it leads to one.
    pub card: Option<String>,
}

/// Something wrong with an issue's card, shown on the issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Check {
    /// The card claims to be a `TabKanbanCard`, and this keeps it from being
    /// one.
    BrokenType { problem: String },
    /// The number in the card's heading is not the one in its file name.
    NumberMismatch { heading: String },
    /// Another issue of the board has the same id.
    DuplicateId,
}

/// Every board of the vault, ordered by path.
pub fn read_boards(vault: &Vault) -> Result<Vec<Board>, HqlError> {
    let answer = hql::read(vault.root())?;
    Ok(build(vault, answer))
}

fn build(vault: &Vault, answer: Answer) -> Vec<Board> {
    let Answer {
        columns,
        issues,
        skipped,
    } = answer;
    let titles: HashMap<String, String> = vault
        .cards()
        .into_iter()
        .map(|c| (c.path.as_str().to_owned(), c.title))
        .collect();

    let mut boards: BTreeMap<String, Board> = BTreeMap::new();
    for row in issues {
        // `hql` also reads the vault's local folders, whose files are not
        // cards of the vault.
        let Some(path) = CardPath::parse(&row.path)
            .ok()
            .filter(|p| vault.has_card(p))
        else {
            continue;
        };
        let (folder, archived) = place(&path);
        let board = boards.entry(folder.clone()).or_insert_with(|| Board {
            title: titles
                .get(&format!("{folder}/index.hmd"))
                .unwrap_or(&folder)
                .clone(),
            path: folder,
            columns: columns
                .iter()
                .map(|c| Column {
                    name: c.name.clone(),
                    description: c.description.clone(),
                    declared: true,
                    prioritized: c.name != DONE,
                    issues: Vec::new(),
                })
                .collect(),
            problems: Vec::new(),
        });
        let name = row.column.as_str().unwrap_or_default().to_owned();
        let issue = issue(vault, &path, archived, row);
        let known = board
            .columns
            .iter()
            .position(|c| c.declared && c.name == name);
        let at = known.unwrap_or(columns.len());
        if known.is_none() && board.columns.len() == at {
            board.columns.push(Column {
                name: UNPLACED.to_owned(),
                description: "Cards that name no column of the board.".to_owned(),
                declared: false,
                prioritized: false,
                issues: Vec::new(),
            });
        }
        if let Some(column) = board.columns.get_mut(at) {
            column.issues.push(issue);
        }
    }
    for lost in skipped {
        let Ok(path) = CardPath::parse(&lost.path) else {
            continue;
        };
        if let Some(board) = boards.get_mut(&place(&path).0) {
            board
                .problems
                .push(format!("{} does not read: {}", lost.path, lost.message));
        }
    }
    let mut boards: Vec<Board> = boards.into_values().collect();
    boards.iter_mut().for_each(check_ids);
    boards
}

/// The board a card is on, by its folder, and whether it is archived there.
fn place(path: &CardPath) -> (String, bool) {
    let mut folder = path.parent_components();
    let archived = folder.last() == Some(&ARCHIVE_DIR);
    if archived {
        folder.pop();
    }
    let folder = if folder.is_empty() {
        ".".to_owned()
    } else {
        folder.join("/")
    };
    (folder, archived)
}

fn issue(vault: &Vault, path: &CardPath, archived: bool, row: IssueRow) -> Issue {
    let body = vault
        .card_source(path)
        .map(|source| card::parse(&source))
        .unwrap_or_default();
    let number = card::leading_digits(path.file_name());
    let mut checks: Vec<Check> = row
        .problems
        .into_iter()
        .map(|problem| Check::BrokenType { problem })
        .collect();
    if let (Some(heading), Some(number)) = (body.number, &number)
        && heading != *number
    {
        checks.push(Check::NumberMismatch { heading });
    }
    let related = body.related.map_or_else(Vec::new, |lines| {
        vault
            .references(path)
            .unwrap_or_default()
            .into_iter()
            .filter(|r| lines.contains(&r.line))
            .map(|r| Related {
                label: label(&r.raw, &r.page),
                card: match r.target {
                    Target::Card(card) => Some(card.as_str().to_owned()),
                    _ => None,
                },
                raw: r.raw,
            })
            .collect()
    });
    Issue {
        id: number.unwrap_or_else(|| path.name().to_owned()),
        title: card::plain_title(&row.title).to_owned(),
        card: path.as_str().to_owned(),
        archived,
        opened: row.opened.as_str().map(str::to_owned),
        priority: row.priority.as_u64(),
        related,
        summary: body.summary,
        checks,
    }
}

/// The display text of a reference, `TAB-0008` in `[[tab-0008|TAB-0008]]`, or
/// the page it names.
fn label(raw: &str, page: &str) -> String {
    raw.trim_end_matches(']')
        .split_once('|')
        .map_or(page, |(_, text)| text)
        .trim()
        .to_owned()
}

/// Flags the issues of a board that share an id.
fn check_ids(board: &mut Board) {
    let mut seen: HashMap<String, usize> = HashMap::new();
    for issue in board.columns.iter().flat_map(|c| &c.issues) {
        *seen.entry(issue.id.clone()).or_default() += 1;
    }
    for issue in board.columns.iter_mut().flat_map(|c| &mut c.issues) {
        if seen.get(&issue.id).copied().unwrap_or_default() > 1 {
            issue.checks.push(Check::DuplicateId);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_label_is_the_display_text_or_the_page() {
        assert_eq!(label("[[/a/b|The record]]", "/a/b"), "The record");
        assert_eq!(label("[[/a/b]]", "/a/b"), "/a/b");
    }

    #[test]
    fn a_card_is_on_the_board_of_its_folder() {
        let at = |p: &str| place(&CardPath::parse(p).unwrap());
        assert_eq!(at("issues/0001-x.hmd"), ("issues".to_owned(), false));
        assert_eq!(at("issues/archive/0001-x.hmd"), ("issues".to_owned(), true));
        assert_eq!(at("0001-x.hmd"), (".".to_owned(), false));
    }
}
