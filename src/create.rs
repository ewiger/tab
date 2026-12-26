//! Creating a discussion: the folder `YYYY-MM-DD-<slug>-NN` with the next
//! free counter, an `index.hmd` from the template with the goal, the roster
//! and the protocol in short, an empty `summary.hmd`, and `feedback/`.
//!
//! Tab writes nothing else in a discussion but a person's feedback. The
//! vault's repository must ignore `discussion/`; Tab cannot ask Git, so it
//! reads the ignore files and warns when none ignores it.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::discussion::{DISCUSSIONS_DIR, Date, DiscussionId, FEEDBACK_DIR, list_discussions};
use serde::{Deserialize, Serialize};

use crate::discussions::{self, DiscussionDetail};
use crate::error::{Error, Result};
use crate::protocol::{display_name, numbered};
use crate::settings::PersonName;
use crate::workspace::OpenProject;

/// The longest slug a new discussion takes.
const MAX_SLUG_LEN: usize = 60;

/// A discussion to create: the body of `POST /api/projects/{p}/discussions`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewDiscussion {
    /// The subject's slug; other characters than letters and digits become
    /// hyphens, and letters are lowercased.
    pub slug: String,
    /// The goal, one paragraph.
    pub goal: String,
    /// The orchestrating agent's name, when there is one yet.
    #[serde(default)]
    pub orchestrator: Option<String>,
    /// The title; from the slug when left out.
    #[serde(default)]
    pub title: Option<String>,
}

/// A discussion just created.
#[derive(Debug, Clone, Serialize)]
pub struct Created {
    #[serde(flatten)]
    pub discussion: DiscussionDetail,
    /// The folder, relative to the repository root, with `/` separators.
    pub folder: String,
    /// What the person should know, such as a `discussion/` Git does not
    /// ignore.
    pub warnings: Vec<String>,
}

/// The slug, normalised: lowercase ASCII letters and digits, in words
/// joined by single hyphens.
pub fn slugify(text: &str) -> Result<String> {
    let mut slug = String::new();
    for c in text.trim().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-').to_owned();
    if slug.is_empty() {
        return Err(Error::bad_request(format!(
            "{text:?} has no letters or digits to make a slug of"
        )));
    }
    if slug.len() > MAX_SLUG_LEN {
        return Err(Error::bad_request(format!(
            "the slug is longer than {MAX_SLUG_LEN} characters"
        )));
    }
    Ok(slug)
}

/// An agent's name, checked: what a participant file may be named.
pub fn agent_name(text: &str) -> Result<PersonName> {
    text.trim()
        .to_lowercase()
        .parse::<PersonName>()
        .map_err(|_| {
            Error::bad_request(format!(
                "{text:?} is not a participant name: it must start with a letter, hold only \
                 letters, digits, `-` and `_`, be at most 64 characters, and not be `all`"
            ))
        })
}

/// One line of text, trimmed and not empty.
fn one_line(field: &str, text: &str) -> Result<String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(Error::bad_request(format!("{field} must not be empty")));
    }
    if text.contains(['\n', '\r']) {
        return Err(Error::bad_request(format!("{field} must be one line")));
    }
    Ok(text.to_owned())
}

/// The goal as one paragraph.
fn goal_paragraph(goal: &str) -> Result<String> {
    let paragraph = goal.split_whitespace().collect::<Vec<_>>().join(" ");
    if paragraph.is_empty() {
        return Err(Error::bad_request("`goal` must not be empty"));
    }
    if paragraph.starts_with(['#', '|', '`', '~', '-', '*', '>']) {
        return Err(Error::bad_request(
            "`goal` must be a paragraph of text, not a heading, a table, a list or code",
        ));
    }
    Ok(paragraph)
}

fn roster_cell(text: &str) -> String {
    text.replace('|', "\\|")
}

/// The folder note of a new discussion.
pub fn index_note(
    title: &str,
    goal: &str,
    person: &PersonName,
    orchestrator: Option<&PersonName>,
) -> String {
    let mut note = format!(
        "# {title}\n\n{goal}\n\n| Name | Kind | Role | Session |\n| --- | --- | --- | --- |\n\
         | **{}** | human | decides | \u{2014} |\n",
        display_name(person.as_str())
    );
    if let Some(orchestrator) = orchestrator {
        note.push_str(&format!(
            "| **{}** | agent | {} | \u{2014} |\n",
            display_name(orchestrator.as_str()),
            roster_cell("orchestrator: assigns work, keeps the summary and the plan")
        ));
    }
    note.push_str(
        "\nAn agent joins with the prompt `tab discussion join` prints, and the \
         orchestrator adds it to the roster, with the runtime session it runs in.\n\n\
         ## Protocol\n\nThe rules of talking here, in short.\n\n",
    );
    note.push_str(&numbered());
    note
}

/// The summary of a new discussion: a *Current state* with nothing waiting,
/// and an empty *Log*.
pub fn summary_note(goal: &str) -> String {
    format!(
        "# Summary\n\n## Current state\n\n{goal}\n\nNobody holds any paths yet.\n\n\
         ### Waiting on\n\nNothing yet.\n\n## Log\n"
    )
}

/// A title from a slug: its words, the first capitalised.
fn title_of(slug: &str) -> String {
    display_name(&slug.replace('-', " "))
}

fn io_error(path: &Path) -> impl FnOnce(io::Error) -> Error + '_ {
    move |e| Error::internal(format!("{}: {e}", path.display()))
}

fn write_new(path: &Path, text: &str) -> Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(io_error(path))?;
    file.write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(io_error(path))
}

/// Matches a glob of one path segment, with `*` and `?`.
fn glob(pattern: &[u8], text: &[u8]) -> bool {
    match (pattern.first(), text.first()) {
        (None, None) => true,
        (Some(b'*'), _) => {
            glob(pattern.get(1..).unwrap_or_default(), text)
                || (!text.is_empty() && glob(pattern, text.get(1..).unwrap_or_default()))
        }
        (Some(b'?'), Some(_)) => glob(
            pattern.get(1..).unwrap_or_default(),
            text.get(1..).unwrap_or_default(),
        ),
        (Some(p), Some(t)) if p == t => glob(
            pattern.get(1..).unwrap_or_default(),
            text.get(1..).unwrap_or_default(),
        ),
        _ => false,
    }
}

fn glob_path(pattern: &str, path: &str) -> bool {
    let p: Vec<&str> = pattern.split('/').collect();
    let t: Vec<&str> = path.split('/').collect();
    p.len() == t.len()
        && p.iter()
            .zip(&t)
            .all(|(p, t)| glob(p.as_bytes(), t.as_bytes()))
}

/// Whether one ignore rule matches the directory `path`, relative to the
/// ignore file's folder, or a folder above it, which ignores it too.
fn rule_matches(rule: &str, path: &str) -> bool {
    let rule = rule.trim_end_matches("/**").trim_end_matches("/*");
    let rule = rule.trim_end_matches('/');
    if rule.is_empty() {
        return false;
    }
    let segments: Vec<&str> = path.split('/').collect();
    let prefixes = (1..=segments.len()).map(|n| segments.get(..n).unwrap_or_default().join("/"));
    if let Some(rest) = rule.strip_prefix("**/") {
        return prefixes.clone().any(|prefix| {
            let parts: Vec<&str> = prefix.split('/').collect();
            let n = rest.split('/').count();
            parts.len() >= n
                && glob_path(
                    rest,
                    &parts.get(parts.len() - n..).unwrap_or_default().join("/"),
                )
        });
    }
    if rule.contains('/') {
        let anchored = rule.trim_start_matches('/');
        return prefixes.clone().any(|prefix| glob_path(anchored, &prefix));
    }
    segments
        .iter()
        .any(|segment| glob(rule.as_bytes(), segment.as_bytes()))
}

/// Whether the rules of one ignore file, read top to bottom, leave `path`
/// ignored: `None` when no rule speaks of it.
fn ignored_by(text: &str, path: &str) -> Option<bool> {
    let mut verdict = None;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (negated, rule) = match line.strip_prefix('!') {
            Some(rule) => (true, rule),
            None => (false, line),
        };
        if rule_matches(rule, path) {
            verdict = Some(!negated);
        }
    }
    verdict
}

/// Whether the repository's ignore files ignore the vault's `discussion/`:
/// the root's `.gitignore`, `.git/info/exclude`, and the vault's own
/// `.gitignore` when the vault is not the root. A rule in the vault's file
/// overrides the root's, as in Git.
pub fn discussions_ignored(root: &Path, vault: &Path) -> bool {
    let read = |path: PathBuf| fs::read_to_string(path).ok();
    let from_root = vault
        .strip_prefix(root)
        .ok()
        .map(|rel| {
            let rel = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            if rel.is_empty() {
                DISCUSSIONS_DIR.to_owned()
            } else {
                format!("{rel}/{DISCUSSIONS_DIR}")
            }
        })
        .unwrap_or_else(|| DISCUSSIONS_DIR.to_owned());
    let mut verdict = None;
    for file in [root.join(".git/info/exclude"), root.join(".gitignore")] {
        if let Some(v) = read(file).and_then(|t| ignored_by(&t, &from_root)) {
            verdict = Some(v);
        }
    }
    if vault != root
        && let Some(v) =
            read(vault.join(".gitignore")).and_then(|t| ignored_by(&t, DISCUSSIONS_DIR))
    {
        verdict = Some(v);
    }
    verdict.unwrap_or(false)
}

/// The path from the repository root, with `/` separators.
pub fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).map_or_else(
        |_| path.display().to_string(),
        |rel| {
            rel.components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/")
        },
    )
}

/// Creates a discussion in the project's vault, opened on `today`.
pub fn create(
    project: &OpenProject,
    person: &PersonName,
    request: &NewDiscussion,
    today: Date,
) -> Result<Created> {
    let slug = slugify(&request.slug)?;
    let goal = goal_paragraph(&request.goal)?;
    let title = match &request.title {
        Some(title) => one_line("`title`", title)?,
        None => title_of(&slug),
    };
    let orchestrator = request
        .orchestrator
        .as_deref()
        .map(agent_name)
        .transpose()?;
    if orchestrator.as_ref() == Some(person) {
        return Err(Error::bad_request(format!(
            "{person} is the person; the orchestrator is an agent with a name of its own"
        )));
    }

    let dir = project.vault.join(DISCUSSIONS_DIR);
    fs::create_dir_all(&dir).map_err(io_error(&dir))?;
    let vault = project
        .vault
        .canonicalize()
        .map_err(io_error(&project.vault))?;
    let dir = dir.canonicalize().map_err(io_error(&dir))?;
    if dir.parent() != Some(vault.as_path()) {
        return Err(Error::forbidden(
            "the vault's discussion/ leads outside the vault",
        ));
    }

    let used = list_discussions(&project.vault)?
        .into_iter()
        .filter(|id| id.date() == today && id.slug() == slug)
        .map(|id| id.counter())
        .max()
        .unwrap_or(0);
    let mut created = None;
    for counter in used.saturating_add(1)..=99 {
        let name = format!("{today}-{slug}-{counter:02}");
        let id = DiscussionId::parse(&name).map_err(|e| Error::bad_request(e.to_string()))?;
        let folder = dir.join(id.as_str());
        match fs::create_dir(&folder) {
            Ok(()) => {
                created = Some((id, folder));
                break;
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(io_error(&folder)(e)),
        }
    }
    let (id, folder) = created.ok_or_else(|| {
        Error::conflict(format!(
            "{today} already has 99 discussions on {slug}; pick another slug"
        ))
    })?;

    write_new(
        &folder.join("index.hmd"),
        &index_note(&title, &goal, person, orchestrator.as_ref()),
    )?;
    write_new(&folder.join("summary.hmd"), &summary_note(&goal))?;
    let feedback = folder.join(FEEDBACK_DIR);
    fs::create_dir(&feedback).map_err(io_error(&feedback))?;

    let root = project
        .root
        .canonicalize()
        .map_err(io_error(&project.root))?;
    let mut warnings = Vec::new();
    if !discussions_ignored(&root, &vault) {
        let rel = relative(&root, &dir);
        warnings.push(format!(
            "{rel}/ is not ignored by Git: discussions must never be committed; add \
             `{rel}/` to the repository's .gitignore"
        ));
    }
    let discussion = discussions::detail(project, id.as_str(), false, Some(person), None)?;
    Ok(Created {
        folder: relative(&root, &folder),
        discussion,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_are_normalised() -> Result<()> {
        assert_eq!(slugify("UI shell")?, "ui-shell");
        assert_eq!(slugify("  parser -- plan! ")?, "parser-plan");
        assert!(slugify("--").is_err());
        Ok(())
    }

    #[test]
    fn ignore_rules_are_read_like_git() {
        for (rules, path, ignored) in [
            ("discussion/\n", "doc/discussion", Some(true)),
            ("/doc/discussion/\n", "doc/discussion", Some(true)),
            ("doc/discussion\n", "doc/discussion", Some(true)),
            ("**/discussion/\n", "doc/discussion", Some(true)),
            ("doc/\n", "doc/discussion", Some(true)),
            ("doc/discussion/*\n", "doc/discussion", Some(true)),
            ("disc*\n", "doc/discussion", Some(true)),
            ("/discussion/\n", "doc/discussion", None),
            (
                "discussion/\n!doc/discussion\n",
                "doc/discussion",
                Some(false),
            ),
            ("# discussion/\nnotes/\n", "doc/discussion", None),
        ] {
            assert_eq!(ignored_by(rules, path), ignored, "{rules:?}");
        }
    }
}
