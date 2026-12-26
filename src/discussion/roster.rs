//! The folder note: the discussion's title and its roster table.

use crate::model::{MemberKind, RuntimeSessionId};
use serde::{Deserialize, Serialize};

use crate::discussion::diagnostic::{Diagnostic, DiagnosticKind};
use crate::discussion::id::ParticipantName;
use crate::discussion::markdown::{Fences, level_one_heading};

/// Whether a participant is an agent or a person.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ParticipantKind {
    Agent,
    Human,
}

impl From<ParticipantKind> for MemberKind {
    fn from(kind: ParticipantKind) -> Self {
        match kind {
            ParticipantKind::Agent => Self::Agent,
            ParticipantKind::Human => Self::Human,
        }
    }
}

/// One row of the roster.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Participant {
    /// The name as the roster writes it, without emphasis.
    pub name: ParticipantName,
    pub kind: ParticipantKind,
    pub role: String,
    /// The runtime session an agent runs in; none for a person.
    pub session: Option<String>,
}

impl Participant {
    /// The runtime session, as the core's identity.
    pub fn runtime_session(&self) -> Option<RuntimeSessionId> {
        self.session.as_deref().map(RuntimeSessionId::new)
    }
}

/// What the folder note says.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FolderNote {
    /// The first level-one heading.
    pub title: Option<String>,
    /// The rows of the roster table, or none when there is no table.
    pub roster: Option<Vec<Participant>>,
    pub diagnostics: Vec<Diagnostic>,
}

/// Splits a table row into its cells, honouring `\|`.
fn cells(line: &str) -> Option<Vec<String>> {
    let row = line.trim();
    let row = row.strip_prefix('|')?;
    let row = row.strip_suffix('|').unwrap_or(row);
    let mut out = Vec::new();
    let mut cell = String::new();
    let mut chars = row.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => {
                cell.push('|');
                chars.next();
            }
            '|' => out.push(std::mem::take(&mut cell).trim().to_owned()),
            _ => cell.push(c),
        }
    }
    out.push(cell.trim().to_owned());
    Some(out)
}

fn is_separator(cells: &[String]) -> bool {
    cells.iter().all(|c| {
        let c = c.trim();
        !c.is_empty() && c.contains('-') && c.chars().all(|ch| matches!(ch, '-' | ':' | ' '))
    })
}

/// Strips emphasis and code marks around a cell's text.
fn plain(cell: &str) -> String {
    cell.trim()
        .trim_matches(|c| matches!(c, '*' | '_' | '`'))
        .trim()
        .to_owned()
}

/// A cell that says "none": empty or a dash.
fn is_none(text: &str) -> bool {
    matches!(text, "" | "-" | "\u{2014}" | "\u{2013}")
}

struct Columns {
    name: usize,
    kind: Option<usize>,
    role: Option<usize>,
    session: Option<usize>,
}

impl Columns {
    fn of(header: &[String]) -> Option<Self> {
        let find = |label: &str| {
            header
                .iter()
                .position(|c| plain(c).eq_ignore_ascii_case(label))
        };
        Some(Self {
            name: find("name")?,
            kind: find("kind"),
            role: find("role"),
            session: find("session"),
        })
    }
}

/// Reads a folder note. The roster is the first table outside a code fence
/// whose header has a `Name` column. `Kind`, `Role` and `Session` are read
/// when present; a table without `Kind`, as older discussions have, lists
/// agents.
pub fn parse_folder_note(path: &str, text: &str) -> FolderNote {
    let mut note = FolderNote::default();
    let mut fences = Fences::default();
    let lines: Vec<&str> = text.lines().collect();
    let mut index = 0;
    while let Some(line) = lines.get(index) {
        index += 1;
        if !fences.outside(line) {
            continue;
        }
        if note.title.is_none()
            && let Some(title) = level_one_heading(line)
        {
            note.title = Some(title.to_owned());
        }
        if note.roster.is_some() {
            continue;
        }
        let Some(header) = cells(line) else { continue };
        let Some(columns) = Columns::of(&header) else {
            continue;
        };
        if !lines
            .get(index)
            .and_then(|l| cells(l))
            .is_some_and(|c| is_separator(&c))
        {
            continue;
        }
        index += 1;
        let mut roster = Vec::new();
        while let Some(row) = lines.get(index).and_then(|l| cells(l)) {
            index += 1;
            let number = index;
            let cell = |col: Option<usize>| col.and_then(|c| row.get(c)).map(|c| plain(c));
            let name = cell(Some(columns.name)).unwrap_or_default();
            if is_none(&name) {
                note.diagnostics.push(
                    Diagnostic::new(
                        DiagnosticKind::InvalidRosterRow,
                        "a roster row without a name",
                    )
                    .at_path(path)
                    .at_line(number),
                );
                continue;
            }
            let kind = match cell(columns.kind).map(|k| k.to_lowercase()).as_deref() {
                None => ParticipantKind::Agent,
                Some("agent") => ParticipantKind::Agent,
                Some("human") => ParticipantKind::Human,
                Some(other) => {
                    note.diagnostics.push(
                        Diagnostic::new(
                            DiagnosticKind::InvalidRosterRow,
                            format!(
                                "roster kind {other:?} for {name:?} is neither agent nor human"
                            ),
                        )
                        .at_path(path)
                        .at_line(number),
                    );
                    continue;
                }
            };
            roster.push(Participant {
                name: ParticipantName::new(name),
                kind,
                role: cell(columns.role).unwrap_or_default(),
                session: cell(columns.session).filter(|s| !is_none(s)),
            });
        }
        note.roster = Some(roster);
    }
    if note.roster.is_none() {
        note.diagnostics.push(
            Diagnostic::new(
                DiagnosticKind::MissingRoster,
                "the folder note has no roster table with a Name column",
            )
            .at_path(path),
        );
    }
    note
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_roster_table_is_read() {
        let note = parse_folder_note(
            "index.hmd",
            "# UI shell\n\nBuild the shell.\n\n```markdown\n| Name | Kind |\n| --- | --- |\n| Fake | agent |\n```\n\n| Name | Kind | Role | Session |\n| --- | --- | --- | --- |\n| **Alice** | agent | orchestrator: assigns work | `tab-c2` |\n| **Bob** | Agent | the parser \\| tests | `tab-f0` |\n| **Jo** | human | decides | \u{2014} |\n| **Eve** | robot | ? | x |\n\nAfter.\n",
        );
        assert_eq!(note.title.as_deref(), Some("UI shell"));
        let roster = note.roster.unwrap_or_default();
        let names: Vec<&str> = roster.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["Alice", "Bob", "Jo"]);
        assert_eq!(
            roster.get(1).map(|p| p.role.as_str()),
            Some("the parser | tests")
        );
        assert_eq!(
            roster
                .first()
                .and_then(Participant::runtime_session)
                .map(|s| s.as_str().to_owned()),
            Some("tab-c2".to_owned())
        );
        assert_eq!(
            roster.get(2).map(|p| (p.kind, p.session.clone())),
            Some((ParticipantKind::Human, None))
        );
        assert_eq!(
            note.diagnostics
                .iter()
                .map(|d| (d.kind, d.line))
                .collect::<Vec<_>>(),
            [(DiagnosticKind::InvalidRosterRow, Some(16))]
        );
    }

    #[test]
    fn a_note_without_a_table_is_reported() {
        let note = parse_folder_note("index.hmd", "# Title\n\nNo table.\n");
        assert_eq!(note.roster, None);
        assert_eq!(
            note.diagnostics.iter().map(|d| d.kind).collect::<Vec<_>>(),
            [DiagnosticKind::MissingRoster]
        );
    }
}
