//! Moving an issue on a board, as TAB-0011 specifies under *Moving an
//! issue*: the `column` and the `priority` in its card's frontmatter, and the
//! `priority` of the cards that make room for it.

use std::fmt;

use crate::vault::{CardPath, Vault, VaultError};
use serde::Deserialize;

use crate::board::{Board, Column, HqlError, Issue, card, read_boards};

/// A move, as a person makes it: the issue, the column they saw it in, and
/// where it goes.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Move {
    /// The board's path relative to the namespace root.
    pub board: String,
    /// The issue's id.
    pub issue: String,
    /// The column the person saw the issue in. When it is no longer there,
    /// the move is refused.
    pub from: String,
    /// The column it goes to; the same one to change its priority only.
    pub to: String,
    /// The issue of `to` it goes above; the end of the column when none. A
    /// column with no priorities keeps its own order.
    #[serde(default)]
    pub before: Option<String>,
}

/// Why an issue was not moved.
#[derive(Debug)]
pub enum MoveError {
    /// The vault has no such board, or the board no such issue.
    NotFound(String),
    /// The cards are not in the state the move needs.
    Conflict(String),
    /// The board could not be read.
    Hql(HqlError),
    /// A card could not be read or written.
    Vault(VaultError),
}

impl fmt::Display for MoveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(message) | Self::Conflict(message) => f.write_str(message),
            Self::Hql(e) => e.fmt(f),
            Self::Vault(e) => e.fmt(f),
        }
    }
}

impl std::error::Error for MoveError {}

impl From<HqlError> for MoveError {
    fn from(e: HqlError) -> Self {
        Self::Hql(e)
    }
}

impl From<VaultError> for MoveError {
    fn from(e: VaultError) -> Self {
        Self::Vault(e)
    }
}

/// The board at `path`, as read now.
fn read_board(vault: &Vault, path: &str) -> Result<Board, MoveError> {
    read_boards(vault)?
        .into_iter()
        .find(|b| b.path == path)
        .ok_or_else(|| MoveError::NotFound(format!("no board {path}")))
}

/// The one place `id` has on the board: its column, its index, the issue.
fn locate<'a>(board: &'a Board, id: &str) -> Result<(&'a Column, usize, &'a Issue), MoveError> {
    let mut found = board.columns.iter().flat_map(|c| {
        c.issues
            .iter()
            .enumerate()
            .filter(|(_, i)| i.id == id)
            .map(move |(at, i)| (c, at, i))
    });
    match (found.next(), found.next()) {
        (Some(place), None) => Ok(place),
        (None, _) => Err(MoveError::NotFound(format!(
            "no issue {id} on {}",
            board.path
        ))),
        (Some(_), Some(_)) => Err(MoveError::Conflict(format!(
            "{} has more than one issue {id}; give each its own number first",
            board.path
        ))),
    }
}

/// Moves an issue and answers the board as read back. The caller must not run
/// two moves in one vault at once.
pub fn move_issue(vault: &mut Vault, request: &Move) -> Result<Board, MoveError> {
    let path = &request.board;
    let board = read_board(vault, path)?;
    let (column, index, issue) = locate(&board, &request.issue)?;
    let id = &issue.id;
    if column.name != request.from {
        return Err(MoveError::Conflict(format!(
            "issue {id} is in {} now, not in {}; look at the board again",
            column.name, request.from
        )));
    }
    let target = board
        .columns
        .iter()
        .find(|c| c.declared && c.name == request.to)
        .ok_or_else(|| MoveError::Conflict(format!("the board has no column {}", request.to)))?;
    let changes_column = target.name != column.name;
    if changes_column && issue.archived {
        return Err(MoveError::Conflict(format!(
            "issue {id} is archived; move its file out of archive/ to work on it again"
        )));
    }

    // The target column without the issue itself, and the place in it.
    let rest: Vec<&Issue> = target.issues.iter().filter(|i| i.id != *id).collect();
    let at = match &request.before {
        None => rest.len(),
        Some(before) => rest.iter().position(|i| i.id == *before).ok_or_else(|| {
            MoveError::Conflict(format!(
                "issue {before} is not in {} now; look at the board again",
                target.name
            ))
        })?,
    };
    if !changes_column && (at == index || !target.prioritized) {
        return Ok(board);
    }

    let places = if target.prioritized {
        priorities(&rest, at, issue)
    } else {
        vec![(issue, None)]
    };
    // Every edit is made before the first is written.
    let edits = places
        .into_iter()
        .map(|(issue, priority)| edit(vault, issue, &target.name, priority))
        .collect::<Result<Vec<_>, _>>()?;
    // The issue itself is last, after the cards that make room for it from
    // the bottom up. Stopped anywhere, the board still has its old order.
    for (card, source) in edits {
        vault.save_card(card.as_str(), &source)?;
    }
    read_board(vault, path)
}

/// The priorities to write so that `issue` comes at `at` among `rest`: one
/// more than the issue above it, with those below pushed down only as far as
/// they have to be. The pushed ones come first, from the bottom up.
fn priorities<'a>(
    rest: &[&'a Issue],
    at: usize,
    issue: &'a Issue,
) -> Vec<(&'a Issue, Option<u64>)> {
    let (above, below) = rest.split_at(at.min(rest.len()));
    let own = above.iter().filter_map(|i| i.priority).max().unwrap_or(0) + 1;
    let mut last = own;
    let mut places = vec![(issue, Some(own))];
    for next in below {
        // One without a priority is broken, and stays last.
        match next.priority {
            Some(p) if p <= last => {
                last += 1;
                places.push((next, Some(last)));
            }
            _ => break,
        }
    }
    places.reverse();
    places
}

/// The card of `issue` and its source with the new place.
fn edit(
    vault: &Vault,
    issue: &Issue,
    column: &str,
    priority: Option<u64>,
) -> Result<(CardPath, String), MoveError> {
    let path = CardPath::parse(&issue.card).map_err(|reason| VaultError::Refused {
        path: issue.card.clone(),
        reason,
    })?;
    let source = card::with_place(&vault.card_source(&path)?, column, priority).ok_or_else(
        || {
            MoveError::Conflict(format!(
                "{path} cannot be changed: write column and priority on lines of their own in its frontmatter"
            ))
        },
    )?;
    Ok((path, source))
}
