//! Boards, the Kanban view of a project: every `kanban.yaml` of its vault,
//! with the issue cards each one lists. The reading and the checks are
//! `tab-board`'s; Boards writes nothing.

use tab_board::Board;
use tab_vault::Vault;

use crate::error::Result;
use crate::workspace::OpenProject;

/// The boards of `project`, ordered by path; none when its vault has none.
pub fn read(project: &OpenProject) -> Result<Vec<Board>> {
    let vault = Vault::open(&project.vault)?;
    Ok(tab_board::read_boards(&vault))
}
