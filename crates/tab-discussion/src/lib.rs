//! Reads a discussion folder into its roster, its events and its
//! diagnostics.
//!
//! A discussion is a folder under a vault's `discussion/` directory. Each
//! agent writes entries in its own file directly in the folder, the agent
//! line; each person writes in their own file under `feedback/`, the human
//! line. Every entry becomes one [`Event`], and whatever breaks the protocol
//! becomes a [`Diagnostic`], never an event.
//!
//! The parsing is pure over strings: [`read_discussion`] takes the files'
//! texts, and [`parse_entries`] and [`parse_folder_note`] take one file each.
//! [`load_discussion`] is the thin loader that gathers the texts from disk.
//! [`compare`] tells what is new and what was rewritten between two reads.
//! [`waiting_on`] reads the *Waiting on* list of a summary.

#![forbid(unsafe_code)]

mod compare;
mod diagnostic;
mod discussion;
mod entry;
mod event;
mod fs;
mod id;
mod markdown;
mod roster;
mod summary;
mod time;

pub use compare::{Comparison, compare};
pub use diagnostic::{Diagnostic, DiagnosticKind};
pub use discussion::{
    Content, Discussion, DiscussionFiles, FileRead, Layout, ParticipantFile, SourceFile,
    read_discussion,
};
pub use entry::{FileContext, ParsedFile, parse_entries};
pub use event::{Event, FeedbackKind, Line, SourceRange};
pub use fs::{
    DISCUSSIONS_DIR, Document, Error, FEEDBACK_DIR, discussion_folder, list_discussions,
    load_discussion, load_files, read_document, read_plan, read_summary,
};
pub use id::{DiscussionId, EventId, InvalidDiscussionName, ParticipantName};
pub use roster::{FolderNote, Participant, ParticipantKind, parse_folder_note};
pub use summary::waiting_on;
pub use time::{Date, InvalidDateTime, LocalDateTime, Time};

/// The largest file the reader reads: 8 MiB. A larger file is reported and
/// not read.
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
