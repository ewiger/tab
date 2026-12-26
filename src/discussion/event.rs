//! Events: entries, parsed, with where they came from.

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::discussion::id::{DiscussionId, EventId, ParticipantName};
use crate::discussion::time::LocalDateTime;

/// The line an event belongs to, decided by where its file sits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Line {
    /// Files directly in the discussion folder, one per agent.
    Agent,
    /// Files under `feedback/`, one per person. The only line that carries a
    /// person's decisions.
    Human,
}

impl Line {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Agent => "agent",
            Self::Human => "human",
        }
    }

    /// The rank of the line among events at the same minute: human first.
    pub(crate) fn rank(self) -> u8 {
        match self {
            Self::Human => 0,
            Self::Agent => 1,
        }
    }
}

impl fmt::Display for Line {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The kind of a person's feedback entry, from its `**Kind:**` line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FeedbackKind {
    Decision,
    Correction,
    Approval,
    Question,
    /// The kind of an entry without a `**Kind:**` line.
    #[default]
    Note,
}

impl FeedbackKind {
    /// Parses a kind, ignoring case.
    pub fn parse(text: &str) -> Option<Self> {
        match text.trim().to_lowercase().as_str() {
            "decision" => Some(Self::Decision),
            "correction" => Some(Self::Correction),
            "approval" => Some(Self::Approval),
            "question" => Some(Self::Question),
            "note" => Some(Self::Note),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Decision => "decision",
            Self::Correction => "correction",
            Self::Approval => "approval",
            Self::Question => "question",
            Self::Note => "note",
        }
    }
}

impl fmt::Display for FeedbackKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Where an event was read: the file, relative to the discussion folder with
/// `/` separators, and its first and last lines, counted from 1.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SourceRange {
    pub path: String,
    pub first_line: usize,
    pub last_line: usize,
}

/// One entry in a participant's file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Event {
    /// `<discussion>/<author>/<ordinal>`.
    pub id: EventId,
    pub discussion: DiscussionId,
    pub line: Line,
    /// The file name without its extension.
    pub author: ParticipantName,
    /// 1 for the first entry in the author's file, then 2, 3, ...
    pub ordinal: usize,
    /// The entry's local date and time.
    pub at: LocalDateTime,
    /// The text after the dash in the heading.
    pub subject: String,
    /// The names on the `**To:**` line, or `["all"]`. Empty when the line is
    /// missing.
    pub to: Vec<ParticipantName>,
    /// The event the entry answers, when its `**Re:**` line resolves to
    /// exactly one.
    pub re: Option<EventId>,
    /// The `**Re:**` line as written.
    pub re_text: Option<String>,
    /// The feedback kind, on the human line only.
    pub kind: Option<FeedbackKind>,
    /// The entry's text after the header lines, as HyperMarkDown.
    pub body: String,
    pub source: SourceRange,
}

impl Event {
    /// Whether the entry is addressed to the participant, by name or to
    /// `all`, ignoring case.
    pub fn is_addressed_to(&self, name: &str) -> bool {
        self.to
            .iter()
            .any(|to| to.matches(name) || to.matches("all"))
    }

    /// Whether two reads of the same entry say the same thing. The resolved
    /// `re` and the source lines are left out: they follow from the rest of
    /// the discussion, not from the entry's text.
    pub fn same_text(&self, other: &Self) -> bool {
        self.at == other.at
            && self.subject == other.subject
            && self.to == other.to
            && self.re_text == other.re_text
            && self.kind == other.kind
            && self.body == other.body
    }
}
