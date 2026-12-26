//! Boards, the Kanban view of a project: the cards of its vault that are
//! typed as issues. The reading, through `hql`, and the one write, moving an
//! issue, are [`crate::board`]'s.

use std::sync::{Mutex, PoisonError};

use crate::board::{Board, HqlError, Move, MoveError};
use crate::vault::Vault;

use crate::error::{Error, Result};
use crate::workspace::OpenProject;

/// Held through a move, which reads the cards and writes some of them: two
/// moves at once would lose one of them.
static MOVING: Mutex<()> = Mutex::new(());

impl From<HqlError> for Error {
    fn from(e: HqlError) -> Self {
        Self::internal(e.to_string())
    }
}

/// The boards of `project`, ordered by path; none when its vault has none.
pub fn read(project: &OpenProject) -> Result<Vec<Board>> {
    let vault = Vault::open(&project.vault)?;
    Ok(crate::board::read_boards(&vault)?)
}

/// Moves an issue to a column and a priority, in its card's frontmatter, and
/// answers the board as read back.
pub fn move_issue(project: &OpenProject, request: &Move) -> Result<Board> {
    let _held = MOVING.lock().unwrap_or_else(PoisonError::into_inner);
    let mut vault = Vault::open(&project.vault)?;
    crate::board::move_issue(&mut vault, request).map_err(|e| match e {
        MoveError::NotFound(message) => Error::not_found(message),
        MoveError::Conflict(message) => Error::conflict(message),
        MoveError::Hql(e) => e.into(),
        MoveError::Vault(e) => e.into(),
    })
}
