//! The values the store reads and writes, each valid by construction.

use serde::{Serialize, Serializer};

/// A person signed in to TabHub: their Supabase user id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PersonId(uuid::Uuid);

impl PersonId {
    pub fn new(id: uuid::Uuid) -> Self {
        Self(id)
    }

    pub fn uuid(self) -> uuid::Uuid {
        self.0
    }
}

impl Serialize for PersonId {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(s)
    }
}

/// A name for a URL, as GitHub's organisation and repository names are:
/// lowercase letters, digits and hyphens, starting with a letter or a digit,
/// at most 39 characters. The schema checks the same pattern.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Slug(String);

/// Why a slug was refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error(
    "a slug is 1 to 39 lowercase letters, digits or hyphens, starting with a letter or a digit: {0:?}"
)]
pub struct InvalidSlug(pub String);

impl Slug {
    pub const MAX_LEN: usize = 39;

    pub fn parse(s: &str) -> Result<Self, InvalidSlug> {
        let mut chars = s.chars();
        let first_ok = chars
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
        let rest_ok = chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        if first_ok && rest_ok && s.len() <= Self::MAX_LEN {
            Ok(Self(s.to_owned()))
        } else {
            Err(InvalidSlug(s.to_owned()))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl Serialize for Slug {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

/// A display name: 1 to 100 characters once trimmed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Name(String);

/// Why a name was refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("a name is 1 to 100 characters")]
pub struct InvalidName;

impl Name {
    pub const MAX_CHARS: usize = 100;

    pub fn parse(s: &str) -> Result<Self, InvalidName> {
        let t = s.trim();
        let n = t.chars().count();
        if n == 0 || n > Self::MAX_CHARS {
            Err(InvalidName)
        } else {
            Ok(Self(t.to_owned()))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// A person's role in an organisation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OrgRole {
    Owner,
    Admin,
    Member,
}

impl OrgRole {
    /// Reads the schema's `org_role`.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "owner" => Some(Self::Owner),
            "admin" => Some(Self::Admin),
            "member" => Some(Self::Member),
            _ => None,
        }
    }
}

/// A person's TabHub profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Profile {
    pub id: PersonId,
    /// The name the person writes feedback as.
    pub name: String,
}

/// An organisation, as one of its members sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Organization {
    pub slug: Slug,
    pub name: String,
    /// The reader's role in it.
    pub role: OrgRole,
}

/// A project, addressed as `<organization>/<slug>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Project {
    pub organization: Slug,
    pub slug: Slug,
    pub name: String,
    pub git_remote: Option<String>,
    pub vault_path: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_follow_the_url_rules() {
        for ok in [
            "tab",
            "a",
            "0day",
            "agent-teams",
            "a23456789012345678901234567890123456789",
        ] {
            assert!(Slug::parse(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "-tab",
            "Tab",
            "tab_hub",
            "tab hub",
            "ü",
            "a234567890123456789012345678901234567890",
        ] {
            assert!(Slug::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn names_are_trimmed_and_bounded() {
        assert_eq!(
            Name::parse("  Tab  ").map(|n| n.as_str().to_owned()),
            Ok("Tab".to_owned())
        );
        assert!(Name::parse("   ").is_err());
        assert!(Name::parse(&"x".repeat(101)).is_err());
        assert!(Name::parse(&"ü".repeat(100)).is_ok());
    }

    #[test]
    fn roles_read_the_schema_names() {
        assert_eq!(OrgRole::parse("owner"), Some(OrgRole::Owner));
        assert_eq!(OrgRole::parse("root"), None);
    }
}
