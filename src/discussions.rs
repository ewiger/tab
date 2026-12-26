//! A project's discussions as the API and the command line show them: the
//! list, one discussion, its events, and the inbox of what waits on the
//! person. Every read goes through [`crate::discussion`].

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::discussion::{
    DISCUSSIONS_DIR, Diagnostic, Discussion, DiscussionId, Event, EventId, FileRead, Layout, Line,
    LocalDateTime, MAX_FILE_BYTES, Participant, discussion_folder, list_discussions,
    load_discussion, read_plan, read_summary, waiting_on as summary_waiting_on,
};
use serde::Serialize;

use crate::error::{Error, Result};
use crate::index::EventIndex;
use crate::projects::ProjectName;
use crate::settings::PersonName;
use crate::workspace::{OpenProject, Workspace};

/// One discussion in a project's list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DiscussionSummary {
    pub id: DiscussionId,
    pub title: Option<String>,
    /// The first paragraph of the folder note after its title.
    pub goal: Option<String>,
    pub layout: Layout,
    /// The roster.
    pub participants: Vec<Participant>,
    /// The number of events, on both lines.
    pub events: usize,
    pub diagnostics: usize,
    /// The time of the latest entry, on either line.
    pub last_entry_at: Option<LocalDateTime>,
    /// The number of agent events waiting on the person; null when the
    /// person's name is not set.
    pub waiting: Option<usize>,
}

/// One discussion, with its documents and its diagnostics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DiscussionDetail {
    pub id: DiscussionId,
    pub title: Option<String>,
    pub goal: Option<String>,
    pub layout: Layout,
    pub roster: Vec<Participant>,
    /// `summary.hmd` as written, or null.
    pub summary: Option<String>,
    /// `plan.hmd` as written, or null.
    pub plan: Option<String>,
    /// The items of the summary's *Waiting on* list.
    pub waiting_on: Vec<String>,
    pub files: Vec<FileRead>,
    /// The reader's diagnostics, then the rewrites the server's event index
    /// found since it started.
    pub diagnostics: Vec<Diagnostic>,
    pub events: usize,
    pub last_entry_at: Option<LocalDateTime>,
    pub waiting: Option<usize>,
}

/// An agent event waiting on the person, labelled with its project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct InboxItem {
    pub project: ProjectName,
    pub discussion_title: Option<String>,
    #[serde(flatten)]
    pub event: Event,
}

/// A summary's *Waiting on* list: the orchestrator's open questions for the
/// person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WaitingList {
    pub project: ProjectName,
    pub discussion: DiscussionId,
    pub discussion_title: Option<String>,
    pub items: Vec<String>,
}

/// A discussion with an entry in the last day, as the hub shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RecentSession {
    pub id: DiscussionId,
    pub title: Option<String>,
    /// The number of agents in the roster.
    pub agents: usize,
}

/// What the hub shows of one project, from one read of its discussions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Activity {
    /// The number of agent events waiting on the person; null when the
    /// person's name is not set.
    pub waiting: Option<usize>,
    /// The time of the latest entry in any discussion.
    pub last_entry_at: Option<LocalDateTime>,
    /// The discussions with an entry at or after the cutoff, newest first.
    pub recent_sessions: Vec<RecentSession>,
}

/// A discussion, read, with where its folder is.
#[derive(Debug)]
pub struct LoadedDiscussion {
    pub folder: PathBuf,
    pub discussion: Discussion,
}

/// The agent events of a discussion that wait on the person: those whose
/// `to` names them or `all`, that no entry on the person's human line
/// answers with `re`.
pub fn waiting_on<'a>(
    discussion: &'a Discussion,
    person: &'a PersonName,
) -> impl Iterator<Item = &'a Event> + 'a {
    let answered: HashSet<&EventId> = discussion
        .line(Line::Human)
        .filter(|e| e.author.matches(person.as_str()))
        .filter_map(|e| e.re.as_ref())
        .collect();
    discussion
        .line(Line::Agent)
        .filter(move |e| e.is_addressed_to(person.as_str()) && !answered.contains(&e.id))
}

/// The folder under the vault's `discussion/` of the discussion named
/// `name`: the exact folder name, or with `allow_prefix` (the command line),
/// a unique prefix of one, or else a slug, which names the newest discussion
/// with that slug, so `ui-shell` finds `2026-11-30-ui-shell-01`.
pub fn resolve(vault: &Path, name: &str, allow_prefix: bool) -> Result<(DiscussionId, PathBuf)> {
    // Newest first, so the first discussion with a slug is its newest.
    let ids = list_discussions(vault)?;
    let id = match ids.iter().find(|id| id.as_str() == name) {
        Some(id) => id.clone(),
        None if allow_prefix && !name.is_empty() => {
            let mut matches = ids.iter().filter(|id| id.as_str().starts_with(name));
            match (matches.next(), matches.next()) {
                (Some(id), None) => id.clone(),
                (Some(_), Some(_)) => {
                    return Err(Error::bad_request(format!(
                        "{name:?} is the prefix of more than one discussion"
                    )));
                }
                (None, _) => match ids.iter().find(|id| id.slug() == name) {
                    Some(id) => id.clone(),
                    None => return Err(no_discussion(name)),
                },
            }
        }
        None => return Err(no_discussion(name)),
    };
    let folder = discussion_folder(vault, &id);
    // The name has no separator, as its pattern requires; check where a
    // symbolic link would lead all the same.
    let inside = vault
        .join(DISCUSSIONS_DIR)
        .canonicalize()
        .map_err(|e| Error::internal(format!("cannot open the discussions: {e}")))?;
    let canonical = folder
        .canonicalize()
        .map_err(|e| Error::internal(format!("cannot open {}: {e}", folder.display())))?;
    if canonical.parent() != Some(inside.as_path()) {
        return Err(Error::forbidden(format!(
            "discussion {id} leads outside the vault's discussion folder"
        )));
    }
    Ok((id, canonical))
}

fn no_discussion(name: &str) -> Error {
    Error::not_found(format!("no discussion named {name:?}"))
}

/// Reads the discussion named `name` in a project.
pub fn load(project: &OpenProject, name: &str, allow_prefix: bool) -> Result<LoadedDiscussion> {
    let (_, folder) = resolve(&project.vault, name, allow_prefix)?;
    let discussion = load_discussion(&folder)?;
    Ok(LoadedDiscussion { folder, discussion })
}

fn last_entry_at(discussion: &Discussion) -> Option<LocalDateTime> {
    discussion.events.iter().map(|e| e.at).max()
}

/// The first paragraph after the folder note's level-one heading, unless it
/// is a table or a heading.
fn goal(folder: &Path, layout: Layout) -> Option<String> {
    let note = folder.join(match layout {
        Layout::Current => "index.hmd",
        Layout::Legacy => "README.md",
    });
    if std::fs::metadata(&note).ok()?.len() > MAX_FILE_BYTES {
        return None;
    }
    let text = std::fs::read_to_string(note).ok()?;
    let mut lines = text.lines().skip_while(|l| !l.starts_with("# ")).skip(1);
    let first = lines.find(|l| !l.trim().is_empty())?;
    let first = first.trim();
    if first.starts_with('|') || first.starts_with('#') || first.starts_with("```") {
        return None;
    }
    let mut paragraph = vec![first];
    paragraph.extend(lines.take_while(|l| !l.trim().is_empty()).map(str::trim));
    Some(paragraph.join(" "))
}

fn summary_of(
    loaded: &LoadedDiscussion,
    person: Option<&PersonName>,
    index: Option<&EventIndex>,
) -> DiscussionSummary {
    let d = &loaded.discussion;
    let rewrites = index.map_or(0, |i| i.observe(&loaded.folder, d).len());
    DiscussionSummary {
        id: d.id.clone(),
        title: d.title.clone(),
        goal: goal(&loaded.folder, d.layout),
        layout: d.layout,
        participants: d.roster.clone(),
        events: d.events.len(),
        diagnostics: d.diagnostics.len() + rewrites,
        last_entry_at: last_entry_at(d),
        waiting: person.map(|p| waiting_on(d, p).count()),
    }
}

/// Every discussion of a project, read, newest first.
pub fn load_all(project: &OpenProject) -> Result<Vec<LoadedDiscussion>> {
    let mut out = Vec::new();
    for id in list_discussions(&project.vault)? {
        let folder = discussion_folder(&project.vault, &id);
        out.push(LoadedDiscussion {
            discussion: load_discussion(&folder)?,
            folder,
        });
    }
    Ok(out)
}

/// A project's discussions, newest first. With the server's event index,
/// each read is recorded there and its rewrites are counted.
pub fn list(
    project: &OpenProject,
    person: Option<&PersonName>,
    index: Option<&EventIndex>,
) -> Result<Vec<DiscussionSummary>> {
    Ok(load_all(project)?
        .iter()
        .map(|loaded| summary_of(loaded, person, index))
        .collect())
}

/// One discussion of a project, by its exact name, or with `allow_prefix`
/// a unique prefix of one. With the server's event index, the read is
/// recorded there and the rewrites it knows join the diagnostics.
pub fn detail(
    project: &OpenProject,
    name: &str,
    allow_prefix: bool,
    person: Option<&PersonName>,
    index: Option<&EventIndex>,
) -> Result<DiscussionDetail> {
    let loaded = load(project, name, allow_prefix)?;
    let summary = read_summary(&loaded.folder)?;
    let plan = read_plan(&loaded.folder)?;
    let goal = goal(&loaded.folder, loaded.discussion.layout);
    let rewrites = index.map_or_else(Vec::new, |i| i.observe(&loaded.folder, &loaded.discussion));
    let mut d = loaded.discussion;
    d.diagnostics.extend(rewrites);
    Ok(DiscussionDetail {
        waiting: person.map(|p| waiting_on(&d, p).count()),
        last_entry_at: last_entry_at(&d),
        events: d.events.len(),
        id: d.id,
        title: d.title,
        goal,
        layout: d.layout,
        roster: d.roster,
        waiting_on: summary
            .as_deref()
            .map(summary_waiting_on)
            .unwrap_or_default(),
        summary,
        plan,
        files: d.files,
        diagnostics: d.diagnostics,
    })
}

/// A discussion's events in stream order, of one line or both.
pub fn events(
    project: &OpenProject,
    name: &str,
    allow_prefix: bool,
    line: Option<Line>,
) -> Result<Vec<Event>> {
    let d = load(project, name, allow_prefix)?.discussion;
    Ok(d.events
        .into_iter()
        .filter(|e| line.is_none_or(|l| e.line == l))
        .collect())
}

/// Parses the `line` a caller asked for.
pub fn parse_line(text: &str) -> Result<Line> {
    match text {
        "agent" => Ok(Line::Agent),
        "human" => Ok(Line::Human),
        other => Err(Error::bad_request(format!(
            "unknown line {other:?}: use agent or human"
        ))),
    }
}

/// What waits on the person in one project, newest first.
pub fn inbox(project: &OpenProject, person: &PersonName) -> Result<Vec<InboxItem>> {
    let mut items = Vec::new();
    for loaded in load_all(project)? {
        let d = &loaded.discussion;
        items.extend(waiting_on(d, person).map(|event| InboxItem {
            project: project.name.clone(),
            discussion_title: d.title.clone(),
            event: event.clone(),
        }));
    }
    sort_newest_first(&mut items);
    Ok(items)
}

/// What waits on the person in every project with a vault, newest first.
pub fn inbox_all(workspace: &Workspace, person: &PersonName) -> Result<Vec<InboxItem>> {
    let mut items = Vec::new();
    for project in workspace.open_projects()? {
        items.extend(inbox(&project, person)?);
    }
    sort_newest_first(&mut items);
    Ok(items)
}

/// The non-empty *Waiting on* lists of a project's summaries, newest
/// discussion first.
pub fn waiting_lists(project: &OpenProject) -> Result<Vec<WaitingList>> {
    let mut out = Vec::new();
    for id in list_discussions(&project.vault)? {
        let folder = discussion_folder(&project.vault, &id);
        // A summary that cannot be read has no list to show; the discussion's
        // own page reports why.
        let items = read_summary(&folder)
            .ok()
            .flatten()
            .map(|summary| summary_waiting_on(&summary))
            .unwrap_or_default();
        if items.is_empty() {
            continue;
        }
        let title = load_discussion(&folder).ok().and_then(|d| d.title);
        out.push(WaitingList {
            project: project.name.clone(),
            discussion: id,
            discussion_title: title,
            items,
        });
    }
    Ok(out)
}

/// The *Waiting on* lists of every project with a vault, project by
/// project.
pub fn waiting_lists_all(workspace: &Workspace) -> Result<Vec<WaitingList>> {
    let mut out = Vec::new();
    for project in workspace.open_projects()? {
        out.extend(waiting_lists(&project)?);
    }
    Ok(out)
}

pub fn sort_newest_first(items: &mut [InboxItem]) {
    items.sort_by(|a, b| {
        b.event
            .at
            .cmp(&a.event.at)
            .then_with(|| a.project.as_str().cmp(b.project.as_str()))
            .then_with(|| a.event.id.cmp(&b.event.id))
    });
}

/// What the hub shows of a project: the waiting count, the latest entry,
/// and the discussions with an entry at or after `since`.
pub fn activity(
    project: &OpenProject,
    person: Option<&PersonName>,
    since: LocalDateTime,
) -> Result<Activity> {
    let all = load_all(project)?;
    let waiting = person.map(|p| {
        all.iter()
            .map(|l| waiting_on(&l.discussion, p).count())
            .sum()
    });
    let mut recent: Vec<(LocalDateTime, RecentSession)> = all
        .iter()
        .filter_map(|l| {
            let d = &l.discussion;
            let last = last_entry_at(d)?;
            (last >= since).then(|| {
                (
                    last,
                    RecentSession {
                        id: d.id.clone(),
                        title: d.title.clone(),
                        agents: d
                            .roster
                            .iter()
                            .filter(|p| p.kind == crate::discussion::ParticipantKind::Agent)
                            .count(),
                    },
                )
            })
        })
        .collect();
    recent.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.id.as_str().cmp(b.1.id.as_str()))
    });
    Ok(Activity {
        waiting,
        last_entry_at: all
            .iter()
            .filter_map(|l| last_entry_at(&l.discussion))
            .max(),
        recent_sessions: recent.into_iter().map(|(_, r)| r).collect(),
    })
}
