//! Assembling a seed: the one card Hive writes.

use std::fmt;
use std::fs;
use std::io;
use std::str::FromStr;

use crate::vault::{Vault, VaultError};
use serde::Serialize;

use crate::hive::{SEEDS_DIR, Seed, is_hive, read_genomes, read_seeds};

/// The longest seed name.
const MAX_NAME: usize = 60;

/// A seed's name: a slug, lowercase ASCII letters and digits in words joined
/// by single hyphens, at most 60 characters. It is also the card's file
/// name.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SeedName(String);

/// A name that is not a slug.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidSeedName(pub String);

impl fmt::Display for InvalidSeedName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{:?} is not a seed name: use lowercase letters and digits joined by single \
             hyphens, at most {MAX_NAME} characters",
            self.0
        )
    }
}

impl std::error::Error for InvalidSeedName {}

impl FromStr for SeedName {
    type Err = InvalidSeedName;

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        let slug = !name.is_empty()
            && name.len() <= MAX_NAME
            && name.split('-').all(|word| {
                !word.is_empty()
                    && word
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            });
        if slug {
            Ok(Self(name.to_owned()))
        } else {
            Err(InvalidSeedName(name.to_owned()))
        }
    }
}

impl SeedName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for SeedName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// A seed to assemble.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewSeed {
    pub name: SeedName,
    /// Paths of genome cards of this vault.
    pub genomes: Vec<String>,
    /// Why they belong together.
    pub note: String,
}

/// Why a seed was not written.
#[derive(Debug)]
pub enum SeedError {
    /// The vault is not a hive.
    NotAHive,
    /// The seed names no genome.
    NoGenomes,
    /// A path that is not a genome card of this vault.
    NotAGenome(String),
    /// A seed of that name exists.
    Exists(SeedName),
    /// The frontmatter did not serialise.
    Yaml(String),
    /// The folder could not be made.
    Io(io::Error),
    /// The vault refused or failed the write.
    Vault(VaultError),
}

impl fmt::Display for SeedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotAHive => {
                f.write_str("the project is not a hive: it has no hive/index.hmd or organisms/")
            }
            Self::NoGenomes => f.write_str("a seed needs at least one genome"),
            Self::NotAGenome(path) => write!(f, "{path:?} is not a genome card of this hive"),
            Self::Exists(name) => write!(f, "a seed named {name} already exists"),
            Self::Yaml(e) => write!(f, "cannot write the seed's frontmatter: {e}"),
            Self::Io(e) => write!(f, "cannot make the {SEEDS_DIR}/ folder: {e}"),
            Self::Vault(e) => e.fmt(f),
        }
    }
}

impl std::error::Error for SeedError {}

impl From<VaultError> for SeedError {
    fn from(e: VaultError) -> Self {
        Self::Vault(e)
    }
}

#[derive(Serialize)]
struct Front<'a> {
    seed: Fields<'a>,
}

#[derive(Serialize)]
struct Fields<'a> {
    name: &'a str,
    genomes: &'a [String],
    note: &'a str,
}

/// The card's text: the `seed:` frontmatter and a short body.
fn card_text(name: &SeedName, genomes: &[String], note: &str) -> Result<String, SeedError> {
    let front = serde_yaml_ng::to_string(&Front {
        seed: Fields {
            name: name.as_str(),
            genomes,
            note,
        },
    })
    .map_err(|e| SeedError::Yaml(e.to_string()))?;
    let mut text = format!("---\n{front}---\n\n# Seed {name}\n\n");
    if !note.is_empty() {
        text.push_str(note);
        text.push_str("\n\n");
    }
    text.push_str("The genomes it gathers:\n\n");
    for genome in genomes {
        text.push_str(&format!("- `{genome}`\n"));
    }
    Ok(text)
}

/// Writes `seeds/<name>.hmd`, and nothing else but the `seeds/` folder when
/// it is missing. Refuses a vault that is not a hive, a seed without
/// genomes, a path that is neither a genome card of this vault nor one of
/// `also_known` (such as the genomes of the projects the hive works on, as
/// `<project>:<path>`), and a name already taken.
pub fn write_seed(
    vault: &mut Vault,
    seed: &NewSeed,
    also_known: &[String],
) -> Result<Seed, SeedError> {
    if !is_hive(vault) {
        return Err(SeedError::NotAHive);
    }
    let mut genomes: Vec<String> = Vec::new();
    for path in &seed.genomes {
        let path = path.trim().to_owned();
        if !genomes.contains(&path) {
            genomes.push(path);
        }
    }
    if genomes.is_empty() {
        return Err(SeedError::NoGenomes);
    }
    let known = read_genomes(vault, "");
    if let Some(foreign) = genomes
        .iter()
        .find(|path| !known.iter().any(|g| &g.path == *path) && !also_known.contains(path))
    {
        return Err(SeedError::NotAGenome(foreign.clone()));
    }

    let relative = format!("{SEEDS_DIR}/{}.hmd", seed.name);
    let taken = fs::symlink_metadata(vault.namespace_root().join(&relative)).is_ok()
        || read_seeds(vault)
            .iter()
            .any(|s| s.name == seed.name.as_str());
    if taken {
        return Err(SeedError::Exists(seed.name.clone()));
    }

    let note = seed.note.trim();
    let text = card_text(&seed.name, &genomes, note)?;
    match fs::create_dir(vault.namespace_root().join(SEEDS_DIR)) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(SeedError::Io(e)),
    }
    let path = vault.save_card(&relative, &text)?;
    Ok(Seed {
        path: path.as_str().to_owned(),
        name: seed.name.as_str().to_owned(),
        genomes,
        note: note.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_seed_name_is_a_slug() {
        for good in ["first", "tab-and-genesis", "g1-2026"] {
            assert!(good.parse::<SeedName>().is_ok(), "{good}");
        }
        for bad in ["", "First", "a b", "-a", "a-", "a--b", "../a", "a.hmd", "é"] {
            assert!(bad.parse::<SeedName>().is_err(), "{bad}");
        }
        assert!("a".repeat(60).parse::<SeedName>().is_ok());
        assert!("a".repeat(61).parse::<SeedName>().is_err());
    }
}
