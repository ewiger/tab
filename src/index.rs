//! The event index, minimal: the last read of each discussion, kept in
//! memory while the server runs, so that a rewrite of an entry already read
//! is reported as a diagnostic.
//!
//! The index holds no database yet. It starts empty with every server, so
//! a rewrite is only noticed between two reads the same server made, and
//! there is no record of rewrites a person accepted.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::discussion::{
    Diagnostic, DiagnosticKind, Discussion, DiscussionId, Event, EventId, Layout, compare,
};

/// What a later read brought.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Update {
    /// Events the earlier reads did not have, in stream order.
    pub new_events: Vec<Event>,
    /// Rewrites, removals and shrunk files not reported before.
    pub diagnostics: Vec<Diagnostic>,
}

/// The reads of one discussion, folded into one: the latest read, except
/// that a rewritten or removed entry keeps its earlier text, as the event
/// record asks until a person accepts the change.
#[derive(Debug, Clone)]
pub struct Tracker {
    baseline: Discussion,
    reported: HashSet<String>,
    rewrites: Vec<Diagnostic>,
}

/// What tells one rewrite diagnostic from another, so each is reported once.
/// A file that shrinks twice is reported twice.
fn key(d: &Diagnostic) -> String {
    let message = match d.kind {
        DiagnosticKind::FileShrank => d.message.as_str(),
        _ => "",
    };
    format!(
        "{:?}|{}|{}|{message}",
        d.kind,
        d.path.as_deref().unwrap_or_default(),
        d.event.as_ref().map(EventId::as_str).unwrap_or_default()
    )
}

impl Tracker {
    /// A tracker whose first read is `first`.
    pub fn new(first: Discussion) -> Self {
        Self {
            baseline: first,
            reported: HashSet::new(),
            rewrites: Vec::new(),
        }
    }

    /// A tracker for a discussion not read yet: every event of its first
    /// read is new.
    pub fn empty(id: DiscussionId) -> Self {
        Self::new(Discussion {
            id,
            layout: Layout::Current,
            title: None,
            roster: Vec::new(),
            events: Vec::new(),
            files: Vec::new(),
            diagnostics: Vec::new(),
        })
    }

    /// Folds a later read in, and says what it brought.
    pub fn update(&mut self, current: &Discussion) -> Update {
        let comparison = compare(&self.baseline, current);
        let mut fresh = Vec::new();
        let mut held: HashSet<EventId> = HashSet::new();
        for d in comparison.diagnostics {
            if matches!(
                d.kind,
                DiagnosticKind::EntryRewritten | DiagnosticKind::EntryRemoved
            ) && let Some(id) = &d.event
            {
                held.insert(id.clone());
            }
            if self.reported.insert(key(&d)) {
                self.rewrites.push(d.clone());
                fresh.push(d);
            }
        }

        let mut earlier: HashMap<EventId, Event> = std::mem::take(&mut self.baseline.events)
            .into_iter()
            .filter(|e| held.contains(&e.id))
            .map(|e| (e.id.clone(), e))
            .collect();
        let mut events: Vec<Event> = current
            .events
            .iter()
            .map(|e| earlier.remove(&e.id).unwrap_or_else(|| e.clone()))
            .collect();
        // Removed entries stay, with their earlier text.
        let mut removed: Vec<Event> = earlier.into_values().collect();
        removed.sort_by(|a, b| a.id.cmp(&b.id));
        events.extend(removed);
        self.baseline = Discussion {
            events,
            ..current.clone()
        };

        Update {
            new_events: comparison.new_events,
            diagnostics: fresh,
        }
    }

    /// Every rewrite, removal and shrunk file reported so far.
    pub fn rewrites(&self) -> &[Diagnostic] {
        &self.rewrites
    }
}

/// The last read of every discussion the server has read, by folder.
#[derive(Debug, Clone, Default)]
pub struct EventIndex {
    reads: Arc<Mutex<HashMap<PathBuf, Tracker>>>,
}

impl EventIndex {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records a read of the discussion in `folder`, and returns every
    /// rewrite diagnostic known for it, in the order they were found.
    pub fn observe(&self, folder: &Path, discussion: &Discussion) -> Vec<Diagnostic> {
        // A panic while holding the lock leaves the map whole; keep using it.
        let mut reads = self
            .reads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match reads.get_mut(folder) {
            Some(tracker) if tracker.baseline.id == discussion.id => {
                tracker.update(discussion);
                tracker.rewrites().to_vec()
            }
            _ => {
                reads.insert(folder.to_owned(), Tracker::new(discussion.clone()));
                Vec::new()
            }
        }
    }
}
