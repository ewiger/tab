//! Comparing two reads of one discussion: what is new, and what was
//! rewritten. Files are append-only, so a rewrite breaks the protocol.
//!
//! The comparison is pure. Whoever keeps the earlier read (Tab's event
//! index) decides what to store; the protocol says the stored event keeps
//! its earlier text until a person accepts the change.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::discussion::diagnostic::{Diagnostic, DiagnosticKind};
use crate::discussion::event::Event;
use crate::discussion::id::EventId;
use crate::discussion::reader::Discussion;

/// What changed between two reads.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Comparison {
    /// Events the earlier read did not have, in stream order.
    pub new_events: Vec<Event>,
    /// Events whose text is unchanged but whose resolved `re` changed,
    /// because entries that arrived since made a reference match or made it
    /// ambiguous. They carry the new resolution.
    pub re_changed: Vec<Event>,
    /// Rewritten and removed entries, and shrunk files.
    pub diagnostics: Vec<Diagnostic>,
}

/// Compares an earlier read of a discussion with a later one.
pub fn compare(previous: &Discussion, current: &Discussion) -> Comparison {
    let mut out = Comparison::default();
    let before: HashMap<&EventId, &Event> = previous.events.iter().map(|e| (&e.id, e)).collect();
    let after: HashMap<&EventId, &Event> = current.events.iter().map(|e| (&e.id, e)).collect();

    for file in &previous.files {
        let now = current.files.iter().find(|f| f.path == file.path);
        let bytes = now.map_or(0, |f| f.bytes);
        if bytes < file.bytes {
            let message = match now {
                Some(_) => format!("the file shrank from {} to {bytes} bytes", file.bytes),
                None => format!(
                    "the file, {} bytes at the earlier read, is gone",
                    file.bytes
                ),
            };
            out.diagnostics
                .push(Diagnostic::new(DiagnosticKind::FileShrank, message).at_path(&file.path));
        }
    }

    for event in &previous.events {
        match after.get(&event.id) {
            None => out.diagnostics.push(
                Diagnostic::new(
                    DiagnosticKind::EntryRemoved,
                    format!("the entry {:?} is no longer in the file", event.subject),
                )
                .at_path(&event.source.path)
                .at_line(event.source.first_line)
                .for_event(&event.id),
            ),
            Some(now) if !event.same_text(now) => out.diagnostics.push(
                Diagnostic::new(
                    DiagnosticKind::EntryRewritten,
                    format!(
                        "the entry {:?} differs from the earlier read; entries are append-only",
                        event.subject
                    ),
                )
                .at_path(&now.source.path)
                .at_line(now.source.first_line)
                .for_event(&event.id),
            ),
            Some(now) if event.re != now.re => out.re_changed.push((*now).clone()),
            Some(_) => {}
        }
    }

    out.new_events = current
        .events
        .iter()
        .filter(|e| !before.contains_key(&e.id))
        .cloned()
        .collect();
    out
}
