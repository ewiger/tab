//! What breaks the protocol. A diagnostic is reported, never turned into an
//! event.

use serde::{Deserialize, Serialize};

use crate::discussion::id::EventId;

/// The kind of a diagnostic.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticKind {
    /// A level-two heading not of the form `HH:MM — subject` or
    /// `YYYY-MM-DD HH:MM — subject`. Its text stays in the entry before it.
    MalformedHeading,
    /// An entry without a `**To:**` line, or with an empty one. It is read
    /// with `to` empty.
    MissingTo,
    /// A `**Kind:**` line on the agent line. It is ignored.
    KindOnAgentLine,
    /// A `**Kind:**` value that is not one of the five kinds. The kind is
    /// read as `note`.
    UnknownKind,
    /// A second `**To:**`, `**Re:**` or `**Kind:**` line in one entry. The
    /// first is kept and the later one ignored.
    DuplicateHeader,
    /// A file larger than the size bound. It is not read.
    FileTooLarge,
    /// A file that is not UTF-8 text. It is not read.
    NotUtf8,
    /// A participant file whose name is not lowercase.
    NameNotLowercase,
    /// Two participant files by the same author, one on each line. Their
    /// event identifiers collide.
    DuplicateAuthor,
    /// The discussion has neither `index.hmd` nor `README.md`.
    MissingFolderNote,
    /// The folder note has no roster table.
    MissingRoster,
    /// A roster row that cannot be read: no name, or a kind other than
    /// `agent` or `human`.
    InvalidRosterRow,
    /// A participant file whose author is not in the roster.
    AuthorNotInRoster,
    /// A participant file on one line whose author the roster lists with
    /// the other kind. The line still follows from where the file sits.
    LineKindMismatch,
    /// An entry whose text differs from an earlier read.
    EntryRewritten,
    /// An entry that an earlier read had and this read does not.
    EntryRemoved,
    /// A file that is shorter than at an earlier read, or gone.
    FileShrank,
}

/// One diagnostic, with where it was found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Diagnostic {
    pub kind: DiagnosticKind,
    /// The file, relative to the discussion folder, when there is one.
    pub path: Option<String>,
    /// The line in the file, counted from 1, when there is one.
    pub line: Option<usize>,
    /// The event concerned, when there is one.
    pub event: Option<EventId>,
    pub message: String,
}

impl Diagnostic {
    pub(crate) fn new(kind: DiagnosticKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            path: None,
            line: None,
            event: None,
            message: message.into(),
        }
    }

    pub(crate) fn at_path(mut self, path: &str) -> Self {
        self.path = Some(path.to_owned());
        self
    }

    pub(crate) fn at_line(mut self, line: usize) -> Self {
        self.line = Some(line);
        self
    }

    pub(crate) fn for_event(mut self, event: &EventId) -> Self {
        self.event = Some(event.clone());
        self
    }
}
