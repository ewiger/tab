//! The names of discussions, participants and events.

use std::fmt;

use crate::model::{CollaborationSessionId, MemberId};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::discussion::time::Date;

/// A discussion's folder name, `YYYY-MM-DD-<slug>-NN`. The name is the
/// collaboration session's identifier.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct DiscussionId {
    name: String,
    date: Date,
    counter: u8,
}

/// A folder name that is not of the form `YYYY-MM-DD-<slug>-NN`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidDiscussionName(pub String);

impl fmt::Display for InvalidDiscussionName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "not a discussion folder name (YYYY-MM-DD-<slug>-NN): {:?}",
            self.0
        )
    }
}

impl std::error::Error for InvalidDiscussionName {}

impl DiscussionId {
    /// Parses a folder name. The slug is lowercase letters and digits in
    /// words joined by single hyphens, and the counter is two digits from
    /// `01`.
    pub fn parse(name: &str) -> Result<Self, InvalidDiscussionName> {
        let invalid = || InvalidDiscussionName(name.to_owned());
        let date = name.get(..10).and_then(Date::parse).ok_or_else(invalid)?;
        let rest = name.get(10..).ok_or_else(invalid)?;
        let rest = rest.strip_prefix('-').ok_or_else(invalid)?;
        let (slug, counter) = rest.rsplit_once('-').ok_or_else(invalid)?;
        let slug_ok = !slug.is_empty()
            && slug.split('-').all(|word| {
                !word.is_empty()
                    && word
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            });
        let counter_ok = counter.len() == 2 && counter.bytes().all(|b| b.is_ascii_digit());
        if !slug_ok || !counter_ok {
            return Err(invalid());
        }
        let counter: u8 = counter.parse().map_err(|_| invalid())?;
        if counter == 0 {
            return Err(invalid());
        }
        Ok(Self {
            name: name.to_owned(),
            date,
            counter,
        })
    }

    /// The folder name.
    pub fn as_str(&self) -> &str {
        &self.name
    }

    /// The date the discussion opened.
    pub fn date(&self) -> Date {
        self.date
    }

    /// The subject's slug.
    pub fn slug(&self) -> &str {
        // The name is the date (10 bytes), a hyphen, the slug, a hyphen and
        // two digits, as `parse` checked.
        self.name.get(11..self.name.len() - 3).unwrap_or_default()
    }

    /// The counter that tells apart discussions of one day and subject.
    pub fn counter(&self) -> u8 {
        self.counter
    }

    /// The collaboration session this discussion is.
    pub fn session_id(&self) -> CollaborationSessionId {
        CollaborationSessionId::new(self.name.clone())
    }
}

impl fmt::Display for DiscussionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.name)
    }
}

impl Serialize for DiscussionId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.name)
    }
}

impl<'de> Deserialize<'de> for DiscussionId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text).map_err(serde::de::Error::custom)
    }
}

/// A participant's name: in the roster as written (`Alice`), or as an author,
/// the file name without its extension (`alice`). Names compare
/// case-insensitively with [`ParticipantName::matches`].
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ParticipantName(String);

impl ParticipantName {
    pub fn new(name: impl Into<String>) -> Self {
        Self(name.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Whether two names name the same participant, ignoring case.
    pub fn matches(&self, other: &str) -> bool {
        self.0.to_lowercase() == other.to_lowercase()
    }

    /// The participant as a member of the project.
    pub fn member_id(&self) -> MemberId {
        MemberId::new(self.0.to_lowercase())
    }
}

impl fmt::Display for ParticipantName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// An event's identifier, `<discussion>/<author>/<ordinal>`. It does not
/// change as files grow.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct EventId(String);

impl EventId {
    pub fn new(discussion: &DiscussionId, author: &ParticipantName, ordinal: usize) -> Self {
        Self(format!("{discussion}/{author}/{ordinal}"))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for EventId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discussion_names_follow_the_pattern() -> Result<(), InvalidDiscussionName> {
        let id = DiscussionId::parse("2026-11-29-ui-shell-01")?;
        assert_eq!(id.date().to_string(), "2026-11-29");
        assert_eq!(id.slug(), "ui-shell");
        assert_eq!(id.counter(), 1);
        assert_eq!(id.session_id().as_str(), "2026-11-29-ui-shell-01");
        for bad in [
            "2026-11-29-ui-shell",
            "2026-11-29-ui-shell-1",
            "2026-11-29-ui-shell-00",
            "2026-11-29-UI-01",
            "2026-11-29--01",
            "2026-11-29-ui--shell-01",
            "2026-02-30-ui-01",
            "notes",
        ] {
            assert!(DiscussionId::parse(bad).is_err(), "{bad}");
        }
        Ok(())
    }

    #[test]
    fn names_match_ignoring_case() {
        let name = ParticipantName::new("Alice");
        assert!(name.matches("alice"));
        assert!(!name.matches("alicia"));
        assert_eq!(name.member_id().as_str(), "alice");
    }
}
