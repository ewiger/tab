//! Running `hql` over a vault. The program and its module are Tab's own,
//! `doc/.hql/lib/tab/kanban/` in Tab's repository, carried in the binary: a
//! project needs no HQL of its own, and reading its boards never runs HQL that
//! it brought.

use std::fmt;
use std::fs;
use std::io;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use crate::program::{self, RunError};

/// The environment variable that names the `hql` program, for one that is
/// not on the `PATH`.
pub const HQL_ENV: &str = "TAB_HQL";

/// What a person without a working `hql` is told.
const NEEDS_HQL: &str = "Boards needs hql 0.8.0 or later: install it with `cargo install hql`, \
     or name it in TAB_HQL";

/// How long a read may take before `hql` is stopped.
const TIMEOUT: Duration = Duration::from_secs(30);

/// The files of the module root, as `hql` finds them.
const FILES: [(&str, &str); 2] = [
    (
        "mod.hql",
        include_str!("../../doc/.hql/lib/tab/kanban/mod.hql"),
    ),
    (
        PROGRAM,
        include_str!("../../doc/.hql/lib/tab/kanban/tab.hql"),
    ),
];
const PROGRAM: &str = "tab.hql";

/// `hql` could not answer.
#[derive(Debug)]
pub struct HqlError(String);

impl fmt::Display for HqlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for HqlError {}

impl From<io::Error> for HqlError {
    fn from(e: io::Error) -> Self {
        Self(format!("hql did not run: {e}"))
    }
}

/// What `tab.hql` answers.
#[derive(Debug, Deserialize)]
pub(crate) struct Answer {
    pub columns: Vec<ColumnRow>,
    pub issues: Vec<IssueRow>,
    /// The documents `hql` could not read, from its diagnostics.
    #[serde(skip)]
    pub skipped: Vec<Skipped>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct ColumnRow {
    pub name: String,
    pub description: String,
}

/// A card that claims to be a `TabKanbanCard`. When the claim is broken a
/// field holds whatever the author wrote, so each is read as any value.
#[derive(Debug, Deserialize)]
pub(crate) struct IssueRow {
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub column: Value,
    #[serde(default)]
    pub priority: Value,
    #[serde(default)]
    pub opened: Value,
    pub problems: Vec<String>,
}

#[derive(Debug)]
pub(crate) struct Skipped {
    pub path: String,
    pub message: String,
}

/// One line of `hql --diagnostics-format json`.
#[derive(Debug, Deserialize)]
struct Diagnostic {
    kind: String,
    message: String,
    #[serde(default)]
    origin: Option<String>,
}

/// Reads the vault at `root` through `hql`.
pub(crate) fn read(root: &Path) -> Result<Answer, HqlError> {
    let modules = tempfile::tempdir()?;
    let directory = modules.path().join("tab/kanban");
    fs::create_dir_all(&directory)?;
    for (name, text) in FILES {
        fs::write(directory.join(name), text)?;
    }

    let hql = std::env::var_os(HQL_ENV)
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| "hql".into());
    let mut command = Command::new(hql);
    command
        .args(["run", "--bare", "--to", "json", "--compact"])
        .args(["--diagnostics-format", "json", "--vault"])
        .arg(root)
        .arg("--modules")
        .arg(modules.path())
        .arg(directory.join(PROGRAM))
        .current_dir(modules.path())
        .env_remove("HQL_CONTEXT")
        .env_remove("HQL_BACKEND");
    let output = program::run(&mut command, &[], TIMEOUT).map_err(|e| match e {
        RunError::Io(e) if e.kind() == io::ErrorKind::NotFound => {
            HqlError(format!("hql is not installed. {NEEDS_HQL}"))
        }
        RunError::Io(e) => HqlError(format!("hql did not run: {e}. {NEEDS_HQL}")),
        RunError::TooLong(limit) => HqlError(format!(
            "hql took longer than {} seconds to read the board",
            limit.as_secs()
        )),
    })?;
    let out = String::from_utf8_lossy(&output.stdout);
    let err = String::from_utf8_lossy(&output.stderr);
    let diagnostics: Vec<Diagnostic> = err
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect();
    if !output.status.success() {
        let why = diagnostics
            .iter()
            .map(|d| d.message.as_str())
            .next()
            .or_else(|| err.lines().find(|l| !l.trim().is_empty()))
            .unwrap_or("it gave no reason");
        return Err(HqlError(format!(
            "hql could not read the board: {why}. {NEEDS_HQL}"
        )));
    }
    let mut answer: Answer = serde_json::from_str(&out)
        .map_err(|e| HqlError(format!("hql gave an answer Tab does not read: {e}")))?;
    answer.skipped = diagnostics
        .into_iter()
        .filter(|d| d.kind == "skipped-document")
        .filter_map(|d| {
            d.origin.map(|path| Skipped {
                path,
                message: d.message,
            })
        })
        .collect();
    Ok(answer)
}
