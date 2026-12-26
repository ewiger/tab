//! Running `hql` over a vault. The program and its module are Tab's own,
//! `doc/.hql/lib/tab/kanban/` in Tab's repository, carried in the binary: a
//! project needs no HQL of its own, and reading its boards never runs HQL that
//! it brought.

use std::fmt;
use std::fs;
use std::io::{self, Read};
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;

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
        include_str!("../../../doc/.hql/lib/tab/kanban/mod.hql"),
    ),
    (
        PROGRAM,
        include_str!("../../../doc/.hql/lib/tab/kanban/tab.hql"),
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

    let program = std::env::var_os(HQL_ENV)
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| "hql".into());
    let child = Command::new(program)
        .args(["run", "--bare", "--to", "json", "--compact"])
        .args(["--diagnostics-format", "json", "--vault"])
        .arg(root)
        .arg("--modules")
        .arg(modules.path())
        .arg(directory.join(PROGRAM))
        .current_dir(modules.path())
        .env_remove("HQL_CONTEXT")
        .env_remove("HQL_BACKEND")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => HqlError(format!("hql is not installed. {NEEDS_HQL}")),
            _ => HqlError(format!("hql did not start: {e}. {NEEDS_HQL}")),
        })?;
    let (status, out, err) = finish(child)?;
    let diagnostics: Vec<Diagnostic> = err
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect();
    if !status.success() {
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

/// Waits for the child, reading both of its outputs, and stops it when it
/// takes longer than [`TIMEOUT`].
fn finish(mut child: Child) -> Result<(ExitStatus, String, String), HqlError> {
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() > TIMEOUT {
            child.kill()?;
            child.wait()?;
            return Err(HqlError(format!(
                "hql took longer than {} seconds to read the board",
                TIMEOUT.as_secs()
            )));
        }
        thread::sleep(Duration::from_millis(2));
    };
    Ok((status, collect(out)?, collect(err)?))
}

type Reader = JoinHandle<io::Result<Vec<u8>>>;

fn drain(pipe: Option<impl Read + Send + 'static>) -> Reader {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            pipe.read_to_end(&mut bytes)?;
        }
        Ok(bytes)
    })
}

fn collect(reader: Reader) -> Result<String, HqlError> {
    let bytes = reader
        .join()
        .map_err(|_| HqlError("hql's output could not be read".to_owned()))??;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}
