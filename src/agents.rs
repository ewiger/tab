//! What Tab offers an agent so that it can take part in a discussion through
//! `tab` alone: its inbox, the entries waiting on it, and waiting for the
//! next one. Writing its entry is in [`crate::feedback`], beside a person's.
//!
//! Tab does not run agents. A runner outside Tab waits here, and starts or
//! resumes an agent's session when something is addressed to it.

use std::collections::HashSet;
use std::fmt;
use std::str::FromStr;
use std::time::{Duration, Instant};

use crate::discussion::{Discussion, Event, EventId, Line};
use serde::{Deserialize, Serialize};

use crate::discussions::{self, InboxItem};
use crate::error::{Error, Result};
use crate::follow::{DiscussionWatcher, POLL_INTERVAL, ProjectChange, ProjectWatcher};
use crate::settings::is_participant_stem;
use crate::workspace::OpenProject;

/// The stems a discussion keeps for its own documents.
const RESERVED: [&str; 4] = ["index", "summary", "plan", "readme"];

/// An agent's name as Tab writes it: the lowercase stem of its file in the
/// discussion folder. The rules are a person's name's, and it is never the
/// stem of one of the discussion's own documents.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct AgentName(String);

impl AgentName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for AgentName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// A text that cannot be an agent's name.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error(
    "{0:?} is not a valid agent name: it must start with a lowercase letter, \
     hold only lowercase letters, digits, `-` and `_`, be at most 64 characters, \
     and not be `all`, `index`, `summary`, `plan` or `readme`"
)]
pub struct InvalidAgentName(String);

impl TryFrom<String> for AgentName {
    type Error = InvalidAgentName;

    fn try_from(name: String) -> std::result::Result<Self, Self::Error> {
        if is_participant_stem(&name) && !RESERVED.contains(&name.as_str()) {
            Ok(Self(name))
        } else {
            Err(InvalidAgentName(name))
        }
    }
}

impl From<AgentName> for String {
    fn from(name: AgentName) -> Self {
        name.0
    }
}

impl FromStr for AgentName {
    type Err = InvalidAgentName;

    fn from_str(name: &str) -> std::result::Result<Self, Self::Err> {
        Self::try_from(name.to_owned())
    }
}

/// Parses an agent's name from a caller, as a bad request when it is not one.
pub fn parse_name(name: &str) -> Result<AgentName> {
    name.parse()
        .map_err(|e: InvalidAgentName| Error::bad_request(e.to_string()))
}

/// The events of a discussion that wait on an agent: on either line, by
/// anyone but the agent itself, whose `to` names it or `all`, and that no
/// entry of the agent's own answers with `re`.
pub fn waiting_on<'a>(
    discussion: &'a Discussion,
    agent: &'a AgentName,
) -> impl Iterator<Item = &'a Event> + 'a {
    let own = move |e: &&Event| e.line == Line::Agent && e.author.matches(agent.as_str());
    let answered: HashSet<&EventId> = discussion
        .events
        .iter()
        .filter(own)
        .filter_map(|e| e.re.as_ref())
        .collect();
    discussion
        .events
        .iter()
        .filter(move |e| !own(e) && e.is_addressed_to(agent.as_str()) && !answered.contains(&e.id))
}

fn items<'a>(
    project: &OpenProject,
    discussion: &'a Discussion,
    events: impl Iterator<Item = &'a Event>,
) -> Vec<InboxItem> {
    events
        .map(|event| InboxItem {
            project: project.name.clone(),
            discussion_title: discussion.title.clone(),
            event: event.clone(),
        })
        .collect()
}

/// What waits on an agent in one discussion, or with `discussion` left out,
/// in every discussion of the project; newest first.
pub fn inbox(
    project: &OpenProject,
    discussion: Option<&str>,
    allow_prefix: bool,
    agent: &AgentName,
) -> Result<Vec<InboxItem>> {
    let mut out = Vec::new();
    match discussion {
        Some(name) => {
            let d = discussions::load(project, name, allow_prefix)?.discussion;
            out.extend(items(project, &d, waiting_on(&d, agent)));
        }
        None => {
            for loaded in discussions::load_all(project)? {
                let d = &loaded.discussion;
                out.extend(items(project, d, waiting_on(d, agent)));
            }
        }
    }
    discussions::sort_newest_first(&mut out);
    Ok(out)
}

/// How to wait.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WaitOptions {
    /// Answer at once with what already waits on the agent, when anything
    /// does, instead of waiting for an entry written after the wait began.
    pub pending: bool,
    /// How long to wait before answering with nothing; forever when none.
    pub timeout: Option<Duration>,
}

/// The new events of a read that wait on the agent.
fn arrived(
    project: &OpenProject,
    discussion: &Discussion,
    new: &[Event],
    agent: &AgentName,
) -> Vec<InboxItem> {
    let new: HashSet<&EventId> = new.iter().map(|e| &e.id).collect();
    items(
        project,
        discussion,
        waiting_on(discussion, agent).filter(|e| new.contains(&e.id)),
    )
}

/// Blocks until an entry that waits on the agent is written, in one
/// discussion or in any discussion of the project, a new discussion
/// included, and answers with the entries that arrived, oldest first. With
/// `pending`, answers at once with what already waits, when anything does.
/// Answers with nothing when the timeout passes.
pub fn wait(
    project: &OpenProject,
    discussion: Option<&str>,
    allow_prefix: bool,
    agent: &AgentName,
    options: WaitOptions,
) -> Result<Vec<InboxItem>> {
    let deadline = options.timeout.map(|t| Instant::now() + t);
    let mut found = match discussion {
        Some(name) => wait_one(
            project,
            name,
            allow_prefix,
            agent,
            options.pending,
            deadline,
        )?,
        None => wait_all(project, agent, options.pending, deadline)?,
    };
    found.sort_by(|a, b| {
        a.event
            .at
            .cmp(&b.event.at)
            .then_with(|| a.event.id.cmp(&b.event.id))
    });
    Ok(found)
}

/// Sleeps one tick, or answers false when the deadline has passed.
fn tick(deadline: Option<Instant>) -> bool {
    match deadline {
        Some(deadline) => {
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            std::thread::sleep(POLL_INTERVAL.min(deadline - now));
            true
        }
        None => {
            std::thread::sleep(POLL_INTERVAL);
            true
        }
    }
}

fn wait_one(
    project: &OpenProject,
    name: &str,
    allow_prefix: bool,
    agent: &AgentName,
    pending: bool,
    deadline: Option<Instant>,
) -> Result<Vec<InboxItem>> {
    let (_, folder) = discussions::resolve(&project.vault, name, allow_prefix)?;
    let (mut watcher, first) = DiscussionWatcher::start(&folder)?;
    if pending {
        let now = items(project, &first, waiting_on(&first, agent));
        if !now.is_empty() {
            return Ok(now);
        }
    }
    while tick(deadline) {
        if let Some(polled) = watcher.poll()? {
            let found = arrived(
                project,
                &polled.discussion,
                &polled.update.new_events,
                agent,
            );
            if !found.is_empty() {
                return Ok(found);
            }
        }
    }
    Ok(Vec::new())
}

fn wait_all(
    project: &OpenProject,
    agent: &AgentName,
    pending: bool,
    deadline: Option<Instant>,
) -> Result<Vec<InboxItem>> {
    let (mut watcher, reads) = ProjectWatcher::start(&project.vault)?;
    if pending {
        let now: Vec<InboxItem> = reads
            .iter()
            .flat_map(|(_, d)| items(project, d, waiting_on(d, agent)))
            .collect();
        if !now.is_empty() {
            return Ok(now);
        }
    }
    while tick(deadline) {
        let mut found = Vec::new();
        for change in watcher.poll()? {
            // A discussion that cannot be read is read again at the next
            // tick; a new one is read there too, with every event new.
            if let ProjectChange::Read { polled, .. } = change {
                found.extend(arrived(
                    project,
                    &polled.discussion,
                    &polled.update.new_events,
                    agent,
                ));
            }
        }
        if !found.is_empty() {
            return Ok(found);
        }
    }
    Ok(Vec::new())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn names_are_validated() {
        for good in ["bob", "ada-2", "a_b"] {
            assert!(good.parse::<AgentName>().is_ok(), "{good}");
        }
        for bad in [
            "", "Bob", "all", "index", "summary", "plan", "readme", "../bob", "bob.hmd", "b b",
        ] {
            assert!(bad.parse::<AgentName>().is_err(), "{bad:?}");
        }
    }
}
