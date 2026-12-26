//! The Sovereign's operations: the decision entries of the Sovereign's
//! feedback file in each of the hive's discussions.

use std::fs;
use std::path::Path;

use crate::discussion::{
    DiscussionId, FEEDBACK_DIR, FeedbackKind, FileContext, Line, MAX_FILE_BYTES, ParticipantName,
    discussion_folder, list_discussions, parse_entries,
};
use serde::Serialize;

/// The Sovereign's name when the hive card names none.
pub const DEFAULT_SOVEREIGN: &str = "god";

/// One decision of the Sovereign.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Operation {
    /// When it was written, `YYYY-MM-DDTHH:MM`, in the author's local time.
    pub time: String,
    /// The `**Operation:**` line, such as `fork`.
    pub operation: Option<String>,
    /// The `**Subject:**` line: the organism or generation it applies to.
    pub subject: Option<String>,
    /// The entry's heading text.
    pub title: String,
}

/// A `**Key:** value` line, as its key and value.
fn header(line: &str) -> Option<(&str, &str)> {
    let rest = line.trim().strip_prefix("**")?;
    let (name, value) = rest.split_once(":**")?;
    Some((name.trim(), value.trim()))
}

/// The value of a `**Key:**` line among the entry's leading header lines,
/// which end at the first other line that is not blank.
fn field<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    body.lines()
        .filter(|line| !line.trim().is_empty())
        .map_while(header)
        .find(|(name, value)| name.eq_ignore_ascii_case(key) && !value.is_empty())
        .map(|(_, value)| value)
}

/// The Sovereign's operations across every discussion of the vault at
/// `vault_root`, in time order. A file or discussion that does not read is
/// skipped.
pub fn read_operations(vault_root: &Path, sovereign: &str) -> Vec<Operation> {
    let author = sovereign.trim().to_lowercase();
    let Ok(discussions) = list_discussions(vault_root) else {
        return Vec::new();
    };
    let mut operations: Vec<Operation> = discussions
        .iter()
        .flat_map(|id| operations_in(vault_root, id, &author))
        .collect();
    operations.sort_by(|a, b| a.time.cmp(&b.time));
    operations
}

fn operations_in(vault_root: &Path, id: &DiscussionId, author: &str) -> Vec<Operation> {
    let relative = format!("{FEEDBACK_DIR}/{author}.hmd");
    let file = discussion_folder(vault_root, id).join(&relative);
    let readable = fs::metadata(&file).is_ok_and(|m| m.is_file() && m.len() <= MAX_FILE_BYTES);
    let Some(text) = readable.then(|| fs::read_to_string(&file).ok()).flatten() else {
        return Vec::new();
    };
    let name = ParticipantName::new(author);
    let context = FileContext {
        discussion: id,
        line: Line::Human,
        author: &name,
        path: &relative,
    };
    parse_entries(&context, &text)
        .events
        .into_iter()
        .filter(|event| {
            event.kind == Some(FeedbackKind::Decision)
                || field(&event.body, "kind").is_some_and(|k| k.eq_ignore_ascii_case("decision"))
        })
        .map(|event| Operation {
            time: event.at.to_string(),
            operation: field(&event.body, "operation").map(str::to_owned),
            subject: field(&event.body, "subject").map(str::to_owned),
            title: event.subject,
        })
        .collect()
}
