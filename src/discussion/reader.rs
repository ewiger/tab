//! A whole discussion, read from its files' texts: the roster, the events in
//! stream order, and the diagnostics. Pure; the filesystem loader in
//! [`crate::discussion::fs`] gathers the texts.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

use crate::discussion::diagnostic::{Diagnostic, DiagnosticKind};
use crate::discussion::entry::{FileContext, parse_entries};
use crate::discussion::event::{Event, Line};
use crate::discussion::id::{DiscussionId, EventId, ParticipantName};
use crate::discussion::roster::{Participant, ParticipantKind, parse_folder_note};
use crate::discussion::time::{Date, Time};

/// The layout of a discussion folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    /// `index.hmd`, `.hmd` participant files, and `feedback/`.
    Current,
    /// `README.md` and `.md` participant files, with no human line.
    Legacy,
}

/// A file's content, as the loader found it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Content {
    Text(String),
    /// Over the size bound, and not read.
    TooLarge {
        bytes: u64,
    },
    /// Not UTF-8 text.
    NotUtf8 {
        bytes: u64,
    },
}

impl Content {
    fn bytes(&self) -> u64 {
        match self {
            Self::Text(text) => u64::try_from(text.len()).unwrap_or(u64::MAX),
            Self::TooLarge { bytes } | Self::NotUtf8 { bytes } => *bytes,
        }
    }

    /// The text, or the diagnostic that says why there is none.
    fn text(&self, path: &str) -> Result<&str, Diagnostic> {
        match self {
            Self::Text(text) => Ok(text),
            Self::TooLarge { bytes } => Err(Diagnostic::new(
                DiagnosticKind::FileTooLarge,
                format!(
                    "{bytes} bytes is over the bound of {} bytes; not read",
                    crate::discussion::MAX_FILE_BYTES
                ),
            )
            .at_path(path)),
            Self::NotUtf8 { .. } => Err(Diagnostic::new(
                DiagnosticKind::NotUtf8,
                "the file is not UTF-8 text; not read",
            )
            .at_path(path)),
        }
    }
}

/// A file, relative to the discussion folder with `/` separators.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceFile {
    pub path: String,
    pub content: Content,
}

/// A participant's file and the line its location puts it on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParticipantFile {
    pub line: Line,
    /// The file name without its extension.
    pub author: ParticipantName,
    pub file: SourceFile,
}

/// Everything the reader needs from a discussion folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscussionFiles {
    pub id: DiscussionId,
    pub layout: Layout,
    pub folder_note: Option<SourceFile>,
    pub participants: Vec<ParticipantFile>,
}

/// What one read found in one participant file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileRead {
    pub path: String,
    pub line: Line,
    pub author: ParticipantName,
    /// The file's size in bytes.
    pub bytes: u64,
    /// Whether the file was read; not when it was too large or not text.
    pub read: bool,
    /// The number of entries read.
    pub entries: usize,
}

/// A discussion, read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Discussion {
    pub id: DiscussionId,
    pub layout: Layout,
    /// The folder note's level-one heading.
    pub title: Option<String>,
    pub roster: Vec<Participant>,
    /// Every entry, in stream order.
    pub events: Vec<Event>,
    pub files: Vec<FileRead>,
    pub diagnostics: Vec<Diagnostic>,
}

impl Discussion {
    /// The events of one line, in stream order.
    pub fn line(&self, line: Line) -> impl Iterator<Item = &Event> {
        self.events.iter().filter(move |e| e.line == line)
    }

    /// The event with this identifier.
    pub fn event(&self, id: &EventId) -> Option<&Event> {
        self.events.iter().find(|e| &e.id == id)
    }
}

/// A `Re:` line that names an entry: the author, the time, and maybe a date.
#[derive(Debug, PartialEq, Eq)]
struct Reference<'a> {
    name: &'a str,
    date: Option<Date>,
    time: Time,
}

/// Parses `Name HH:MM`, `Name, HH:MM`, or either with `YYYY-MM-DD` before
/// the time. The whole line must be the reference, but for a final period.
fn parse_reference(text: &str) -> Option<Reference<'_>> {
    let text = text.trim();
    let text = text.strip_suffix('.').unwrap_or(text);
    let (rest, time) = text.rsplit_once(char::is_whitespace)?;
    let time = Time::parse(time)?;
    let rest = rest.trim_end();
    let (rest, date) = match rest.rsplit_once(char::is_whitespace) {
        Some((before, last)) => match Date::parse(last.trim_end_matches(',')) {
            Some(date) => (before, Some(date)),
            None => (rest, None),
        },
        None => (rest, None),
    };
    let name = rest.trim_end().trim_end_matches(',').trim();
    (!name.is_empty()).then_some(Reference { name, date, time })
}

/// Resolves a `Re:` line to the one entry it names, when exactly one
/// matches.
pub(crate) fn resolve(text: &str, events: &[Event]) -> Option<EventId> {
    let reference = parse_reference(text)?;
    let mut matches = events.iter().filter(|e| {
        e.author.matches(reference.name)
            && e.at.time() == reference.time
            && reference.date.is_none_or(|d| e.at.date() == d)
    });
    let first = matches.next()?;
    matches.next().is_none().then(|| first.id.clone())
}

/// The order of events at the heads of their files.
fn stream_order(a: &Event, b: &Event) -> Ordering {
    a.at.cmp(&b.at)
        .then(a.line.rank().cmp(&b.line.rank()))
        .then_with(|| a.author.cmp(&b.author))
        .then(a.ordinal.cmp(&b.ordinal))
}

/// Merges each file's events by time, keeping each file's own order even
/// where its times go backwards.
pub(crate) fn merge(files: Vec<Vec<Event>>) -> Vec<Event> {
    let total = files.iter().map(Vec::len).sum();
    let mut queues: Vec<std::iter::Peekable<std::vec::IntoIter<Event>>> = files
        .into_iter()
        .map(|f| f.into_iter().peekable())
        .collect();
    let mut out = Vec::with_capacity(total);
    loop {
        let mut best: Option<(usize, &Event)> = None;
        for (index, queue) in queues.iter_mut().enumerate() {
            if let Some(head) = queue.peek()
                && best.is_none_or(|(_, b)| stream_order(head, b) == Ordering::Less)
            {
                best = Some((index, head));
            }
        }
        let Some((index, _)) = best else { break };
        match queues.get_mut(index).and_then(Iterator::next) {
            Some(event) => out.push(event),
            None => break,
        }
    }
    out
}

/// Reads a discussion from its files' texts.
pub fn read_discussion(files: DiscussionFiles) -> Discussion {
    let DiscussionFiles {
        id,
        layout,
        folder_note,
        participants,
    } = files;
    let mut diagnostics = Vec::new();

    let mut title = None;
    let mut roster = None;
    match &folder_note {
        None => diagnostics.push(Diagnostic::new(
            DiagnosticKind::MissingFolderNote,
            "the discussion has neither index.hmd nor README.md",
        )),
        Some(note) => match note.content.text(&note.path) {
            Err(diagnostic) => diagnostics.push(diagnostic),
            Ok(text) => {
                let parsed = parse_folder_note(&note.path, text);
                title = parsed.title;
                roster = parsed.roster;
                diagnostics.extend(parsed.diagnostics.into_iter().filter(|d| {
                    layout == Layout::Current || d.kind != DiagnosticKind::MissingRoster
                }));
            }
        },
    }

    let mut per_file = Vec::new();
    let mut reads = Vec::new();
    for (index, participant) in participants.iter().enumerate() {
        let ParticipantFile { line, author, file } = participant;
        let path = file.path.as_str();
        if author.as_str() != author.as_str().to_lowercase() {
            diagnostics.push(
                Diagnostic::new(
                    DiagnosticKind::NameNotLowercase,
                    format!("participant file {path:?} is not named in lowercase"),
                )
                .at_path(path),
            );
        }
        if participants
            .iter()
            .take(index)
            .any(|other| other.author.matches(author.as_str()))
        {
            diagnostics.push(
                Diagnostic::new(
                    DiagnosticKind::DuplicateAuthor,
                    format!("another participant file is also by {author}; their event identifiers collide"),
                )
                .at_path(path),
            );
        }
        if let Some(roster) = &roster {
            match roster.iter().find(|p| p.name.matches(author.as_str())) {
                None => diagnostics.push(
                    Diagnostic::new(
                        DiagnosticKind::AuthorNotInRoster,
                        format!("{author} is not in the roster"),
                    )
                    .at_path(path),
                ),
                Some(p) => {
                    let expected = match line {
                        Line::Agent => ParticipantKind::Agent,
                        Line::Human => ParticipantKind::Human,
                    };
                    if p.kind != expected {
                        diagnostics.push(
                            Diagnostic::new(
                                DiagnosticKind::LineKindMismatch,
                                format!(
                                    "{author}'s file is on the {line} line, but the roster lists them as {}",
                                    match p.kind {
                                        ParticipantKind::Agent => "an agent",
                                        ParticipantKind::Human => "a person",
                                    }
                                ),
                            )
                            .at_path(path),
                        );
                    }
                }
            }
        }

        let (events, read) = match file.content.text(path) {
            Err(diagnostic) => {
                diagnostics.push(diagnostic);
                (Vec::new(), false)
            }
            Ok(text) => {
                let cx = FileContext {
                    discussion: &id,
                    line: *line,
                    author,
                    path,
                };
                let parsed = parse_entries(&cx, text);
                diagnostics.extend(parsed.diagnostics);
                (parsed.events, true)
            }
        };
        reads.push(FileRead {
            path: path.to_owned(),
            line: *line,
            author: author.clone(),
            bytes: file.content.bytes(),
            read,
            entries: events.len(),
        });
        per_file.push(events);
    }

    let mut events = merge(per_file);
    let resolved: Vec<Option<EventId>> = events
        .iter()
        .map(|e| e.re_text.as_deref().and_then(|text| resolve(text, &events)))
        .collect();
    for (event, re) in events.iter_mut().zip(resolved) {
        event.re = re;
    }

    Discussion {
        id,
        layout,
        title,
        roster: roster.unwrap_or_default(),
        events,
        files: reads,
        diagnostics,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type TestResult = Result<(), Box<dyn std::error::Error>>;

    fn file(line: Line, author: &str, text: &str) -> ParticipantFile {
        let path = match line {
            Line::Agent => format!("{author}.hmd"),
            Line::Human => format!("feedback/{author}.hmd"),
        };
        ParticipantFile {
            line,
            author: ParticipantName::new(author),
            file: SourceFile {
                path,
                content: Content::Text(text.to_owned()),
            },
        }
    }

    fn read(participants: Vec<ParticipantFile>) -> Result<Discussion, Box<dyn std::error::Error>> {
        Ok(read_discussion(DiscussionFiles {
            id: DiscussionId::parse("2026-11-29-ui-shell-01")?,
            layout: Layout::Current,
            folder_note: Some(SourceFile {
                path: "index.hmd".to_owned(),
                content: Content::Text(
                    "# Shell\n\n| Name | Kind | Role | Session |\n| --- | --- | --- | --- |\n| **Alice** | agent | lead | `c2` |\n| **Bob** | agent | parser | `f0` |\n| **Jo** | human | decides | \u{2014} |\n"
                        .to_owned(),
                ),
            }),
            participants,
        }))
    }

    fn ids(discussion: &Discussion) -> Vec<&str> {
        discussion.events.iter().map(|e| e.id.as_str()).collect()
    }

    #[test]
    fn references_take_two_forms() {
        let r = parse_reference("Alice 22:31");
        assert_eq!(r.map(|r| r.name), Some("Alice"));
        assert_eq!(parse_reference("bob, 22:10.").map(|r| r.name), Some("bob"));
        let dated = parse_reference("Bob 2026-11-30 00:05");
        assert_eq!(dated.and_then(|r| r.date), Date::new(2026, 11, 30));
        assert_eq!(parse_reference("22:31"), None);
        assert_eq!(parse_reference("TAB-0004"), None);
        assert_eq!(parse_reference("Alice 22:31, the menu"), None);
    }

    #[test]
    fn re_resolves_a_match_no_match_and_two_matches() -> TestResult {
        let discussion = read(vec![
            file(
                Line::Agent,
                "alice",
                "## 22:31 \u{2014} menu\n\n**To:** Jo\n\nx\n\n## 22:50 \u{2014} a\n\n**To:** all\n\n## 22:50 \u{2014} b\n\n**To:** all\n",
            ),
            file(
                Line::Human,
                "jo",
                "## 22:40 \u{2014} flat\n\n**To:** Alice\n**Re:** alice, 22:31\n\n## 22:41 \u{2014} none\n\n**To:** Alice\n**Re:** Alice 21:00\n\n## 22:55 \u{2014} two\n\n**To:** Alice\n**Re:** Alice 22:50\n\n## 22:56 \u{2014} card\n\n**To:** Alice\n**Re:** TAB-0004\n",
            ),
        ])?;
        let re: Vec<(Option<&str>, Option<&str>)> = discussion
            .line(Line::Human)
            .map(|e| (e.re.as_ref().map(EventId::as_str), e.re_text.as_deref()))
            .collect();
        assert_eq!(
            re,
            [
                (Some("2026-11-29-ui-shell-01/alice/1"), Some("alice, 22:31")),
                (None, Some("Alice 21:00")),
                (None, Some("Alice 22:50")),
                (None, Some("TAB-0004")),
            ]
        );
        Ok(())
    }

    #[test]
    fn same_minute_orders_human_first_then_author_then_ordinal() -> TestResult {
        let entry = |subject: &str| format!("## 22:15 \u{2014} {subject}\n\n**To:** all\n\n");
        let discussion = read(vec![
            file(Line::Agent, "bob", &entry("b1")),
            file(
                Line::Agent,
                "alice",
                &format!("{}{}", entry("a1"), entry("a2")),
            ),
            file(Line::Human, "jo", &entry("j1")),
        ])?;
        assert_eq!(
            ids(&discussion),
            [
                "2026-11-29-ui-shell-01/jo/1",
                "2026-11-29-ui-shell-01/alice/1",
                "2026-11-29-ui-shell-01/alice/2",
                "2026-11-29-ui-shell-01/bob/1",
            ]
        );
        Ok(())
    }

    #[test]
    fn a_file_keeps_its_order_where_times_go_backwards() -> TestResult {
        let discussion = read(vec![
            file(
                Line::Agent,
                "alice",
                "## 22:30 \u{2014} late\n\n**To:** all\n\n## 22:10 \u{2014} early\n\n**To:** all\n",
            ),
            file(Line::Agent, "bob", "## 22:20 \u{2014} mid\n\n**To:** all\n"),
        ])?;
        assert_eq!(
            ids(&discussion),
            [
                "2026-11-29-ui-shell-01/bob/1",
                "2026-11-29-ui-shell-01/alice/1",
                "2026-11-29-ui-shell-01/alice/2",
            ]
        );
        Ok(())
    }

    #[test]
    fn files_are_checked_against_the_roster() -> TestResult {
        let discussion = read(vec![
            file(Line::Agent, "jo", "x"),
            file(Line::Agent, "Carol", "x"),
            ParticipantFile {
                line: Line::Agent,
                author: ParticipantName::new("bob"),
                file: SourceFile {
                    path: "bob.hmd".to_owned(),
                    content: Content::TooLarge { bytes: 8_388_609 },
                },
            },
            file(Line::Human, "bob", "x"),
        ])?;
        let kinds: Vec<(DiagnosticKind, Option<&str>)> = discussion
            .diagnostics
            .iter()
            .map(|d| (d.kind, d.path.as_deref()))
            .collect();
        assert_eq!(
            kinds,
            [
                (DiagnosticKind::LineKindMismatch, Some("jo.hmd")),
                (DiagnosticKind::NameNotLowercase, Some("Carol.hmd")),
                (DiagnosticKind::AuthorNotInRoster, Some("Carol.hmd")),
                (DiagnosticKind::FileTooLarge, Some("bob.hmd")),
                (DiagnosticKind::DuplicateAuthor, Some("feedback/bob.hmd")),
                (DiagnosticKind::LineKindMismatch, Some("feedback/bob.hmd")),
            ]
        );
        let too_large = discussion.files.get(2).ok_or("a file")?;
        assert!(!too_large.read);
        assert_eq!(too_large.bytes, 8_388_609);
        Ok(())
    }
}
