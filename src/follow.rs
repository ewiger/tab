//! Following discussions as their files grow, for `tab events --follow` and
//! the server-sent event streams.
//!
//! Changes are found by polling: every tick, the sizes and modification
//! times of a discussion's files are compared with those at the last read.
//! Polling needs no dependency, behaves the same on macOS and Linux, and
//! costs a few `stat` calls a tick for folders of a handful of files. A file
//! that changed is read again only once it has kept the same size and time
//! for one more tick, so an entry caught halfway through being written is
//! not mistaken for a rewrite when the rest of it lands.
//!
//! The work here is blocking; the server runs it on the blocking pool.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::discussion::{
    Discussion, DiscussionId, FEEDBACK_DIR, discussion_folder, list_discussions, load_discussion,
};

use crate::error::{Error, Result};
use crate::index::{Tracker, Update};

/// How often the files are looked at.
pub const POLL_INTERVAL: Duration = Duration::from_millis(500);

/// After this many ticks of a file still changing, it is read anyway.
const MAX_UNSTABLE_TICKS: u32 = 4;

/// The name, size and modification time of every file of a discussion.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fingerprint(Vec<(String, u64, Option<SystemTime>)>);

fn files_of(
    folder: &Path,
    prefix: &str,
    out: &mut Vec<(String, u64, Option<SystemTime>)>,
) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        out.push((format!("{prefix}{name}"), meta.len(), meta.modified().ok()));
    }
    Ok(())
}

/// The fingerprint of the discussion in `folder`: its own files and those in
/// `feedback/`.
pub fn fingerprint(folder: &Path) -> io::Result<Fingerprint> {
    let mut files = Vec::new();
    files_of(folder, "", &mut files)?;
    let feedback = folder.join(FEEDBACK_DIR);
    if feedback.is_dir() {
        files_of(&feedback, "feedback/", &mut files)?;
    }
    files.sort();
    Ok(Fingerprint(files))
}

/// A later read, and what it brought.
#[derive(Debug, Clone)]
pub struct Polled {
    pub discussion: Discussion,
    pub update: Update,
}

/// Follows one discussion folder.
#[derive(Debug)]
pub struct DiscussionWatcher {
    folder: PathBuf,
    tracker: Tracker,
    read_at: Option<Fingerprint>,
    pending: Option<Fingerprint>,
    unstable: u32,
}

fn io_error(folder: &Path) -> impl FnOnce(io::Error) -> Error + '_ {
    move |e| Error::internal(format!("{}: {e}", folder.display()))
}

impl DiscussionWatcher {
    /// Reads the discussion now, and follows it from this read on.
    pub fn start(folder: &Path) -> Result<(Self, Discussion)> {
        // The fingerprint is taken first: a write between the two shows as a
        // change at the next tick.
        let read_at = fingerprint(folder).map_err(io_error(folder))?;
        let discussion = load_discussion(folder)?;
        let watcher = Self {
            folder: folder.to_owned(),
            tracker: Tracker::new(discussion.clone()),
            read_at: Some(read_at),
            pending: None,
            unstable: 0,
        };
        Ok((watcher, discussion))
    }

    /// Follows a discussion not read yet: every event of its first read is
    /// new.
    pub fn unread(folder: &Path, id: DiscussionId) -> Self {
        Self {
            folder: folder.to_owned(),
            tracker: Tracker::empty(id),
            read_at: None,
            pending: None,
            unstable: 0,
        }
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// Looks at the files once. Reads the discussion again when they changed
    /// and have settled.
    pub fn poll(&mut self) -> Result<Option<Polled>> {
        let now = fingerprint(&self.folder).map_err(io_error(&self.folder))?;
        if self.read_at.as_ref() == Some(&now) {
            self.pending = None;
            self.unstable = 0;
            return Ok(None);
        }
        let settled = self.pending.as_ref() == Some(&now);
        if !settled && self.unstable < MAX_UNSTABLE_TICKS {
            self.pending = Some(now);
            self.unstable += 1;
            return Ok(None);
        }
        let discussion = load_discussion(&self.folder)?;
        self.read_at = Some(now);
        self.pending = None;
        self.unstable = 0;
        let update = self.tracker.update(&discussion);
        Ok(Some(Polled { discussion, update }))
    }
}

/// The folder by its canonical path, as the event index keys it; as given
/// when it cannot be resolved.
fn canonical(folder: PathBuf) -> PathBuf {
    folder.canonicalize().unwrap_or(folder)
}

/// What following a project's discussions found at one tick.
#[derive(Debug, Clone)]
pub enum ProjectChange {
    /// A discussion folder appeared.
    Appeared(DiscussionId),
    /// A discussion was read again.
    Read { folder: PathBuf, polled: Polled },
    /// A discussion could not be read.
    Failed {
        discussion: DiscussionId,
        error: Error,
    },
}

/// Follows every discussion of a vault, and the folders that appear.
#[derive(Debug)]
pub struct ProjectWatcher {
    vault: PathBuf,
    watchers: BTreeMap<String, (DiscussionId, DiscussionWatcher)>,
}

impl ProjectWatcher {
    /// Reads every discussion of the vault now, and follows them from these
    /// reads on. Returns the reads, with their folders.
    pub fn start(vault: &Path) -> Result<(Self, Vec<(PathBuf, Discussion)>)> {
        let mut watchers = BTreeMap::new();
        let mut reads = Vec::new();
        for id in list_discussions(vault)? {
            let folder = canonical(discussion_folder(vault, &id));
            let watcher = match DiscussionWatcher::start(&folder) {
                Ok((watcher, discussion)) => {
                    reads.push((folder, discussion));
                    watcher
                }
                Err(_) => DiscussionWatcher::unread(&folder, id.clone()),
            };
            watchers.insert(id.as_str().to_owned(), (id, watcher));
        }
        Ok((
            Self {
                vault: vault.to_owned(),
                watchers,
            },
            reads,
        ))
    }

    /// Looks at every discussion once.
    pub fn poll(&mut self) -> Result<Vec<ProjectChange>> {
        let ids = list_discussions(&self.vault)?;
        let mut changes = Vec::new();
        self.watchers
            .retain(|name, _| ids.iter().any(|id| id.as_str() == name));
        for id in ids {
            if !self.watchers.contains_key(id.as_str()) {
                let folder = canonical(discussion_folder(&self.vault, &id));
                changes.push(ProjectChange::Appeared(id.clone()));
                self.watchers.insert(
                    id.as_str().to_owned(),
                    (id.clone(), DiscussionWatcher::unread(&folder, id)),
                );
            }
        }
        for (id, watcher) in self.watchers.values_mut() {
            match watcher.poll() {
                Ok(Some(polled)) => changes.push(ProjectChange::Read {
                    folder: watcher.folder().to_owned(),
                    polled,
                }),
                Ok(None) => {}
                Err(error) => changes.push(ProjectChange::Failed {
                    discussion: id.clone(),
                    error,
                }),
            }
        }
        Ok(changes)
    }
}
