//! Running the HQL cells of a card, when a person asks for it.
//!
//! HQL can read and write files, use the network and start programs, so a
//! cell runs in a sandbox that leaves it the project to read and nothing
//! more. Without a sandbox no cell runs: the server's address would else be
//! a way to run anything on this machine. The page writes the output into the
//! card, through the vault's write checks.

use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use crate::board::HQL_ENV;
use crate::cards;
use crate::error::{Error, Result};
use crate::program::{self, RunError, Sandbox};
use crate::workspace::OpenProject;

const LIMIT: Duration = Duration::from_secs(30);

/// The body of `POST /api/projects/{p}/runs`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunRequest {
    /// The card, relative to the vault's namespace root.
    pub path: String,
    /// The card's text, with the fences that are not to run marked so.
    pub source: String,
    /// The one cell to run with the cells it reads; all of them without it.
    #[serde(default)]
    pub cell: Option<String>,
}

/// Runs a card's cells and answers what `hql` answered: each cell, with its
/// output or what is wrong with it. Writes nothing.
pub fn run(project: &OpenProject, request: &RunRequest) -> Result<Value> {
    if !Sandbox::available() {
        return Err(Error::conflict(
            "Tab runs HQL cells only in a sandbox, which it has on macOS alone so far. \
             `hql render --in-place --emit after` runs them from the command line",
        ));
    }
    // It goes on hql's command line, so it must not read as an option.
    let is_name = |c: &String| {
        !c.is_empty()
            && !c.starts_with('-')
            && c.chars()
                .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
    };
    if !request.cell.iter().all(is_name) {
        return Err(Error::bad_request("that is not the name of a cell"));
    }
    let folder = cards::folder(project, &request.path)?;
    let hql = program::find("hql", HQL_ENV).ok_or_else(|| {
        Error::conflict("hql is not installed: `cargo install hql`, or name it in TAB_HQL")
    })?;

    let root = project
        .root
        .canonicalize()
        .map_err(|e| Error::internal(format!("the project cannot be read: {e}")))?;
    let mut reads = vec![root];
    // What the person set for every run of hql.
    if let Some(home) = std::env::home_dir().and_then(|h| h.canonicalize().ok()) {
        reads.extend([home.join(".hql"), home.join(".config/hql")]);
    }
    let mut command = Sandbox { reads }.command(&hql);
    command.arg("--vault").arg(&project.vault).args([
        "render",
        "--emit",
        "after",
        "--envelope",
        "json",
    ]);
    if let Some(cell) = &request.cell {
        command.args(["--cell", cell]);
    }
    command.arg("-").current_dir(folder);

    let out = match program::run(&mut command, request.source.as_bytes(), LIMIT) {
        Ok(out) => out,
        Err(RunError::TooLong(limit)) => {
            return Err(Error::conflict(format!(
                "the cell was ended after {} seconds",
                limit.as_secs()
            )));
        }
        Err(RunError::Io(e)) => return Err(Error::internal(format!("hql did not run: {e}"))),
    };
    // A cell that fails makes hql exit with an error and still answer.
    serde_json::from_slice(&out.stdout).map_err(|_| {
        let said = String::from_utf8_lossy(&out.stderr);
        Error::conflict(format!("hql did not run the card: {}", said.trim()))
    })
}
