//! The person's settings, kept in `settings.toml` in Tab's configuration
//! directory: the name they write feedback as.

use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// The name of the file that holds the settings, inside Tab's configuration
/// directory.
pub const SETTINGS_FILE: &str = "settings.toml";

/// The longest name a person can have.
const MAX_NAME_LEN: usize = 64;

/// The name a person writes feedback as: a lowercase participant name, which
/// is also the stem of their file under a discussion's `feedback/`.
///
/// It starts with a lowercase ASCII letter and holds only lowercase ASCII
/// letters, digits, `-` and `_`, so it can never name a path outside
/// `feedback/`. It is never `all`, which addresses everyone.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct PersonName(String);

impl PersonName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for PersonName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Whether `name` can be a participant's file stem: it starts with a
/// lowercase ASCII letter, holds only lowercase ASCII letters, digits, `-`
/// and `_`, is at most 64 characters, and is not `all`. Such a name can never
/// name a path outside the folder it is joined to.
pub fn is_participant_stem(name: &str) -> bool {
    name.len() <= MAX_NAME_LEN
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
        && name != "all"
}

/// A text that cannot be a person's name.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error(
    "{0:?} is not a valid person name: it must start with a lowercase letter, \
     hold only lowercase letters, digits, `-` and `_`, be at most 64 characters, \
     and not be `all`"
)]
pub struct InvalidPersonName(String);

impl TryFrom<String> for PersonName {
    type Error = InvalidPersonName;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        if is_participant_stem(&name) {
            Ok(Self(name))
        } else {
            Err(InvalidPersonName(name))
        }
    }
}

impl From<PersonName> for String {
    fn from(name: PersonName) -> Self {
        name.0
    }
}

impl FromStr for PersonName {
    type Err = InvalidPersonName;

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        Self::try_from(name.to_owned())
    }
}

/// The person's settings: the object `GET /api/settings` returns and
/// `tab settings show --json` prints.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// The name the person writes feedback as; none until it is set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<PersonName>,
}

/// The settings as the API and `--json` show them, with an unset name as
/// `null`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SettingsView {
    pub name: Option<PersonName>,
}

impl From<Settings> for SettingsView {
    fn from(settings: Settings) -> Self {
        Self {
            name: settings.name,
        }
    }
}

/// What can go wrong reading or writing the settings.
#[derive(Debug, thiserror::Error)]
pub enum SettingsError {
    #[error("cannot read {path}: {source}")]
    Read { path: PathBuf, source: io::Error },
    #[error("cannot parse {path}: {source}")]
    Parse {
        path: PathBuf,
        source: Box<toml::de::Error>,
    },
    #[error("cannot write {path}: {source}")]
    Write { path: PathBuf, source: io::Error },
    #[error("cannot serialise the settings: {0}")]
    Serialise(#[from] toml::ser::Error),
}

impl Settings {
    /// Reads the settings in a configuration directory. A missing file is
    /// the default settings.
    pub fn load(config_dir: &Path) -> Result<Self, SettingsError> {
        let path = config_dir.join(SETTINGS_FILE);
        match std::fs::read_to_string(&path) {
            Ok(text) => toml::from_str(&text).map_err(|source| SettingsError::Parse {
                path,
                source: Box::new(source),
            }),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(source) => Err(SettingsError::Read { path, source }),
        }
    }

    /// Writes the settings back, creating the configuration directory if it
    /// is missing, through a temporary file.
    pub fn save(&self, config_dir: &Path) -> Result<(), SettingsError> {
        let path = config_dir.join(SETTINGS_FILE);
        let text = toml::to_string(self)?;
        let write_err = |source| SettingsError::Write {
            path: path.clone(),
            source,
        };
        std::fs::create_dir_all(config_dir).map_err(write_err)?;
        let tmp = path.with_extension("toml.tmp");
        std::fs::write(&tmp, text).map_err(write_err)?;
        std::fs::rename(&tmp, &path).map_err(write_err)
    }

    /// The person's name, or the error that says it must be set first.
    pub fn require_name(&self) -> crate::error::Result<PersonName> {
        self.name.clone().ok_or_else(|| {
            crate::error::Error::conflict(
                "the person's name is not set; set it with `tab settings set name NAME`",
            )
        })
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn names_are_validated() {
        for good in ["jo", "jo-2", "a_b", "x1"] {
            assert!(good.parse::<PersonName>().is_ok(), "{good}");
        }
        for bad in [
            "", "Jo", "all", "1jo", "jo/x", "../jo", "jo.hmd", "jo x", "-jo",
        ] {
            assert!(bad.parse::<PersonName>().is_err(), "{bad:?}");
        }
        assert!("a".repeat(65).parse::<PersonName>().is_err());
    }

    #[test]
    fn save_and_load() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(Settings::load(dir.path()).unwrap(), Settings::default());
        assert!(Settings::default().require_name().is_err());
        let settings = Settings {
            name: Some("jo".parse().unwrap()),
        };
        settings.save(dir.path()).unwrap();
        assert_eq!(Settings::load(dir.path()).unwrap(), settings);
        std::fs::write(dir.path().join(SETTINGS_FILE), "name = \"Bad\"\n").unwrap();
        assert!(Settings::load(dir.path()).is_err());
    }
}
