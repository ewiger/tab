//! Writing an entry for a participant: a person's feedback, appended to
//! their own file under the discussion's `feedback/`, or an agent's entry,
//! appended to its own file in the discussion folder when the agent asks Tab
//! to write it. Tab writes nothing else in a discussion.
//!
//! Tab writes the heading, `**To:**`, `**Re:**` and, for a person,
//! `**Kind:**` itself from the request, then reads the discussion back
//! through [`crate::discussion`] and returns the new entry as the reader sees it.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::discussion::{
    Date, Discussion, Event, FEEDBACK_DIR, FeedbackKind, Line, LocalDateTime, MAX_FILE_BYTES,
    ParticipantKind, Time, load_discussion,
};
use serde::Deserialize;

use crate::agents::AgentName;
use crate::discussions;
use crate::error::{Error, Result};
use crate::settings::PersonName;
use crate::workspace::OpenProject;

/// One write at a time, so the entry read back is the one just written.
/// Two `tab` processes writing to the same file at once are not serialised
/// by this; each participant writes only its own file, one entry at a time.
static WRITING: Mutex<()> = Mutex::new(());

/// A feedback entry to append: the body of
/// `POST /api/projects/{p}/discussions/{id}/feedback`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FeedbackRequest {
    /// The participants the entry is addressed to, or `["all"]`.
    pub to: Vec<String>,
    /// The identifier of the event the entry answers.
    #[serde(default)]
    pub re: Option<String>,
    /// The kind; `note` when left out.
    #[serde(default)]
    pub kind: Option<FeedbackKind>,
    pub subject: String,
    #[serde(default)]
    pub body: String,
    /// The author, when the caller states one: it must be the person's name.
    #[serde(default)]
    pub author: Option<String>,
}

/// An agent's entry to append: the body of
/// `POST /api/projects/{p}/discussions/{id}/entries`. An agent's entry has no
/// `kind`, since an agent makes no decision.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EntryRequest {
    /// The agent writing: the stem of its file.
    pub author: String,
    /// The participants the entry is addressed to, or `["all"]`.
    pub to: Vec<String>,
    /// The identifier of the event the entry answers.
    #[serde(default)]
    pub re: Option<String>,
    pub subject: String,
    #[serde(default)]
    pub body: String,
}

/// Who an entry is written for, and so which file it goes to.
#[derive(Debug, Clone, Copy)]
enum Author<'a> {
    /// A person: `feedback/<name>.hmd`, with a `**Kind:**` line.
    Person(&'a PersonName),
    /// An agent: `<name>.hmd` in the discussion folder, without one.
    Agent(&'a AgentName),
}

impl Author<'_> {
    fn stem(&self) -> &str {
        match self {
            Self::Person(name) => name.as_str(),
            Self::Agent(name) => name.as_str(),
        }
    }

    fn line(&self) -> Line {
        match self {
            Self::Person(_) => Line::Human,
            Self::Agent(_) => Line::Agent,
        }
    }

    fn kind(&self) -> ParticipantKind {
        match self {
            Self::Person(_) => ParticipantKind::Human,
            Self::Agent(_) => ParticipantKind::Agent,
        }
    }
}

/// The fields of an entry, whoever writes it; `kind` is set for a person
/// only.
struct Draft<'a> {
    to: &'a [String],
    re: Option<&'a str>,
    kind: Option<FeedbackKind>,
    subject: &'a str,
    body: &'a str,
}

/// The current local date and time, to the minute.
pub fn now() -> Result<LocalDateTime> {
    local(jiff::ZonedDateTime::now().datetime())
}

/// The local date and time `hours` hours ago, to the minute.
pub fn hours_ago(hours: i64) -> Result<LocalDateTime> {
    local(
        jiff::ZonedDateTime::now()
            .saturating_sub(jiff::SignedDuration::from_hours(hours))
            .datetime(),
    )
}

fn local(now: jiff::civil::DateTime) -> Result<LocalDateTime> {
    let date = u16::try_from(now.year())
        .ok()
        .zip(u8::try_from(now.month()).ok())
        .zip(u8::try_from(now.day()).ok())
        .and_then(|((y, m), d)| Date::new(y, m, d));
    let time = u8::try_from(now.hour())
        .ok()
        .zip(u8::try_from(now.minute()).ok())
        .and_then(|(h, m)| Time::new(h, m));
    match (date, time) {
        (Some(date), Some(time)) => Ok(LocalDateTime::new(date, time)),
        _ => Err(Error::internal(format!(
            "the local time {now} is out of range"
        ))),
    }
}

/// Whether a line of the body would be read as a header line or a heading.
fn is_header_line(line: &str) -> bool {
    let lower = line.trim_start().to_lowercase();
    ["**to:**", "**re:**", "**kind:**"]
        .iter()
        .any(|key| lower.starts_with(key))
}

fn is_level_two_heading(line: &str) -> bool {
    let trimmed = line.trim_start_matches(' ');
    // Up to three spaces of indentation still make a heading.
    line.len() - trimmed.len() <= 3 && (trimmed == "##" || trimmed.starts_with("## "))
}

fn single_line(field: &str, text: &str) -> Result<()> {
    if text.contains(['\n', '\r']) {
        return Err(Error::bad_request(format!("{field} must be one line")));
    }
    Ok(())
}

/// The `To` names, checked: each one line, without a comma, not empty.
fn recipients(to: &[String]) -> Result<Vec<String>> {
    let names: Vec<String> = to.iter().map(|n| n.trim().to_owned()).collect();
    if names.is_empty() {
        return Err(Error::bad_request(
            "`to` must name at least one participant",
        ));
    }
    for name in &names {
        if name.is_empty() || name.contains([',', '\n', '\r', '*']) {
            return Err(Error::bad_request(format!(
                "{name:?} is not a participant name"
            )));
        }
    }
    Ok(names)
}

/// The `Re` line for the event `id`: `Name HH:MM` with the author's name as
/// the roster writes it, with the date when the reference needs it to name
/// exactly one entry.
fn reference(discussion: &Discussion, id: &str) -> Result<String> {
    let event = discussion
        .events
        .iter()
        .find(|e| e.id.as_str() == id)
        .ok_or_else(|| {
            Error::bad_request(format!("`re` names no event of {}: {id:?}", discussion.id))
        })?;
    let name = discussion
        .roster
        .iter()
        .find(|p| p.name.matches(event.author.as_str()))
        .map_or_else(|| event.author.to_string(), |p| p.name.to_string());
    let same_time =
        |e: &&Event| e.author.matches(event.author.as_str()) && e.at.time() == event.at.time();
    let undated = discussion.events.iter().filter(same_time).count();
    if undated == 1 {
        return Ok(format!("{name} {}", event.at.time()));
    }
    let dated = discussion
        .events
        .iter()
        .filter(same_time)
        .filter(|e| e.at.date() == event.at.date())
        .count();
    if dated == 1 {
        return Ok(format!("{name} {} {}", event.at.date(), event.at.time()));
    }
    Err(Error::conflict(format!(
        "{id} cannot be referenced: {} has more than one entry at {}",
        event.author, event.at
    )))
}

/// The entry's text, from its heading to its last line, with a final newline.
fn render(discussion: &Discussion, draft: &Draft<'_>, at: LocalDateTime) -> Result<String> {
    let subject = draft.subject.trim();
    if subject.is_empty() {
        return Err(Error::bad_request("`subject` must not be empty"));
    }
    single_line("`subject`", subject)?;
    let to = recipients(draft.to)?;
    let re = draft.re.map(|id| reference(discussion, id)).transpose()?;

    let body = draft.body.trim_matches(|c| c == '\n' || c == '\r');
    if body.lines().any(is_level_two_heading) {
        return Err(Error::bad_request(
            "the body must not hold a level-two heading: it would start another entry",
        ));
    }
    if body
        .lines()
        .find(|l| !l.trim().is_empty())
        .is_some_and(is_header_line)
    {
        return Err(Error::bad_request(
            "the body must not start with a **To:**, **Re:** or **Kind:** line",
        ));
    }

    let heading = if at.date() == discussion.id.date() {
        format!("## {} \u{2014} {subject}", at.time())
    } else {
        format!("## {} {} \u{2014} {subject}", at.date(), at.time())
    };
    let mut entry = format!("{heading}\n\n**To:** {}\n", to.join(", "));
    if let Some(re) = re {
        entry.push_str(&format!("**Re:** {re}\n"));
    }
    if let Some(kind) = draft.kind {
        entry.push_str(&format!("**Kind:** {kind}\n"));
    }
    if !body.trim().is_empty() {
        entry.push('\n');
        entry.push_str(body);
        entry.push('\n');
    }
    Ok(entry)
}

fn io_error(path: &Path) -> impl FnOnce(io::Error) -> Error + '_ {
    move |e| Error::internal(format!("{}: {e}", path.display()))
}

/// Appends a feedback entry by `person` to the discussion named `name`, and
/// returns it as read back. `allow_prefix` lets `name` be a unique prefix.
pub fn append(
    project: &OpenProject,
    name: &str,
    allow_prefix: bool,
    person: &PersonName,
    request: &FeedbackRequest,
    at: LocalDateTime,
) -> Result<Event> {
    if let Some(author) = &request.author
        && author != person.as_str()
    {
        return Err(Error::forbidden(format!(
            "feedback is written as {person}, the name in Tab's settings, not as {author:?}"
        )));
    }
    let draft = Draft {
        to: &request.to,
        re: request.re.as_deref(),
        kind: Some(request.kind.unwrap_or_default()),
        subject: &request.subject,
        body: &request.body,
    };
    write_entry(
        project,
        name,
        allow_prefix,
        Author::Person(person),
        &draft,
        at,
    )
}

/// Appends an agent's entry to its own file in the discussion named `name`,
/// and returns it as read back. The name must not be one the roster gives a
/// person, nor one with a file under `feedback/`.
pub fn append_agent(
    project: &OpenProject,
    name: &str,
    allow_prefix: bool,
    request: &EntryRequest,
    at: LocalDateTime,
) -> Result<Event> {
    let agent: AgentName = request
        .author
        .parse()
        .map_err(|e: crate::agents::InvalidAgentName| Error::bad_request(e.to_string()))?;
    let draft = Draft {
        to: &request.to,
        re: request.re.as_deref(),
        kind: None,
        subject: &request.subject,
        body: &request.body,
    };
    write_entry(
        project,
        name,
        allow_prefix,
        Author::Agent(&agent),
        &draft,
        at,
    )
}

/// The folder an author's file sits in: `feedback/` for a person, created
/// when missing, or the discussion folder for an agent.
fn folder_for(folder: &Path, discussion: &Discussion, author: Author<'_>) -> Result<PathBuf> {
    match author {
        Author::Agent(agent) => {
            if discussion
                .roster
                .iter()
                .any(|p| p.kind == ParticipantKind::Human && p.name.matches(agent.as_str()))
            {
                return Err(Error::forbidden(format!(
                    "the roster of {} names {agent} as a person: an agent cannot write as them",
                    discussion.id
                )));
            }
            let theirs = folder.join(FEEDBACK_DIR).join(format!("{agent}.hmd"));
            if fs::symlink_metadata(&theirs).is_ok() {
                return Err(Error::forbidden(format!(
                    "{agent} has a feedback file in {}: an agent cannot write as a person",
                    discussion.id
                )));
            }
            Ok(folder.to_owned())
        }
        Author::Person(_) => {
            let feedback = folder.join(FEEDBACK_DIR);
            match fs::symlink_metadata(&feedback) {
                Ok(meta) if !meta.is_dir() => {
                    return Err(Error::forbidden(format!(
                        "{} is not a folder",
                        feedback.display()
                    )));
                }
                Ok(_) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    fs::create_dir(&feedback).map_err(io_error(&feedback))?;
                }
                Err(e) => return Err(io_error(&feedback)(e)),
            }
            let feedback = feedback.canonicalize().map_err(io_error(&feedback))?;
            if feedback.parent() != Some(folder) {
                return Err(Error::forbidden(
                    "the discussion's feedback/ leads outside the discussion",
                ));
            }
            Ok(feedback)
        }
    }
}

fn write_entry(
    project: &OpenProject,
    name: &str,
    allow_prefix: bool,
    author: Author<'_>,
    draft: &Draft<'_>,
    at: LocalDateTime,
) -> Result<Event> {
    let _guard = WRITING
        .lock()
        .map_err(|_| Error::internal("a previous entry write failed midway"))?;

    let loaded = discussions::load(project, name, allow_prefix)?;
    let (folder, discussion) = (loaded.folder, loaded.discussion);
    if discussion.layout == crate::discussion::Layout::Legacy {
        return Err(Error::conflict(format!(
            "{} is in the older layout, which Tab does not write to",
            discussion.id
        )));
    }
    let entry = render(&discussion, draft, at)?;

    let parent = folder_for(&folder, &discussion, author)?;
    let stem = author.stem();
    let file = parent.join(format!("{stem}.hmd"));
    if file.parent() != Some(parent.as_path()) {
        return Err(Error::forbidden(
            "the participant's file leads outside its folder",
        ));
    }

    let existing = match fs::symlink_metadata(&file) {
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
            return Err(Error::forbidden(format!(
                "{} is not a regular file",
                file.display()
            )));
        }
        Ok(meta) if meta.len() > MAX_FILE_BYTES => {
            return Err(Error::conflict(format!(
                "{} is over the bound of {MAX_FILE_BYTES} bytes",
                file.display()
            )));
        }
        Ok(_) => Some(fs::read_to_string(&file).map_err(io_error(&file))?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(io_error(&file)(e)),
    };

    let text = match &existing {
        None => {
            let title = discussion
                .roster
                .iter()
                .find(|p| p.kind == author.kind() && p.name.matches(stem))
                .map_or_else(|| stem.to_owned(), |p| p.name.to_string());
            format!("# {title}\n\n{entry}")
        }
        Some(text) if text.is_empty() => entry,
        Some(text) if text.ends_with("\n\n") => entry,
        Some(text) if text.ends_with('\n') => format!("\n{entry}"),
        Some(_) => format!("\n\n{entry}"),
    };
    let mut handle = OpenOptions::new()
        .append(true)
        .create_new(existing.is_none())
        .open(&file)
        .map_err(io_error(&file))?;
    handle
        .write_all(text.as_bytes())
        .and_then(|()| handle.sync_all())
        .map_err(io_error(&file))?;

    let after = load_discussion(&folder)?;
    after
        .line(author.line())
        .filter(|e| e.author.as_str() == stem)
        .max_by_key(|e| e.ordinal)
        .cloned()
        .ok_or_else(|| Error::internal("the entry was written but cannot be read back"))
}
