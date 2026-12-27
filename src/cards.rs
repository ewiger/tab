//! A project's cards as the API serves them, read and saved through
//! [`crate::vault`], which does every resolution and every write check.

use std::path::PathBuf;

use crate::vault::{
    Backlink, CardPath, CardSummary, OutgoingReference, Refusal, Target, Vault, VaultError,
};
use hypermarkdown::Mode;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};
use crate::workspace::OpenProject;

/// One card in the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CardItem {
    pub path: String,
    pub name: String,
    pub title: String,
}

impl From<CardSummary> for CardItem {
    fn from(card: CardSummary) -> Self {
        Self {
            path: card.path.as_str().to_owned(),
            name: card.name,
            title: card.title,
        }
    }
}

/// Where a reference leads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum TargetView {
    Card { path: String },
    NoCard,
    Ambiguous { candidates: Vec<String> },
    Escapes,
}

impl From<Target> for TargetView {
    fn from(target: Target) -> Self {
        match target {
            Target::Card(path) => Self::Card {
                path: path.as_str().to_owned(),
            },
            Target::NoCard => Self::NoCard,
            Target::Ambiguous(paths) => Self::Ambiguous {
                candidates: paths.iter().map(|p| p.as_str().to_owned()).collect(),
            },
            Target::Escapes => Self::Escapes,
        }
    }
}

/// One reference a card makes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReferenceView {
    pub raw: String,
    pub page: String,
    pub embed: bool,
    pub line: usize,
    pub column: usize,
    pub target: TargetView,
}

impl From<OutgoingReference> for ReferenceView {
    fn from(r: OutgoingReference) -> Self {
        Self {
            raw: r.raw,
            page: r.page,
            embed: r.embed,
            line: r.line,
            column: r.column,
            target: r.target.into(),
        }
    }
}

/// A reference from a card to this one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BacklinkView {
    pub source: String,
    pub raw: String,
    pub line: usize,
    pub column: usize,
}

impl From<Backlink> for BacklinkView {
    fn from(b: Backlink) -> Self {
        Self {
            source: b.source.as_str().to_owned(),
            raw: b.raw,
            line: b.line,
            column: b.column,
        }
    }
}

/// One card, with its source, its references resolved, and its backlinks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CardDetail {
    pub path: String,
    pub name: String,
    pub title: String,
    pub source: String,
    pub references: Vec<ReferenceView>,
    pub backlinks: Vec<BacklinkView>,
}

/// One card's text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CardSource {
    pub path: String,
    pub source: String,
}

/// Every card's text, with the settings its references are resolved with: what
/// a page needs to show a card together with the cards it embeds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VaultSources {
    pub autodiscovery: bool,
    /// `both` or `recursive`, as the vault's `config.toml` writes it.
    pub mode: &'static str,
    pub cards: Vec<CardSource>,
}

/// The short code of a refusal, and whether it is a refusal to escape (403)
/// rather than a malformed request (400).
fn refusal(reason: Refusal) -> (&'static str, bool) {
    match reason {
        Refusal::Empty => ("empty", false),
        Refusal::Absolute => ("absolute", true),
        Refusal::ParentComponent => ("parent-component", true),
        Refusal::Malformed => ("malformed", false),
        Refusal::Hidden => ("hidden", true),
        Refusal::Discussion => ("discussion", true),
        Refusal::NotACardExtension => ("not-a-card-extension", false),
        Refusal::EscapesVault => ("escapes-vault", true),
        Refusal::NestedVault => ("nested-vault", true),
        Refusal::NoDirectory => ("no-directory", false),
        Refusal::Symlink => ("symlink", true),
        Refusal::NotAFile => ("not-a-file", false),
    }
}

fn refused(path: &str, reason: Refusal) -> Error {
    let (code, forbidden) = refusal(reason);
    let message = format!("refused {path:?}: {reason}");
    let error = if forbidden {
        Error::forbidden(message)
    } else {
        Error::bad_request(message)
    };
    error.with_reason(code)
}

impl From<VaultError> for Error {
    fn from(e: VaultError) -> Self {
        match &e {
            VaultError::Refused { path, reason } => refused(path, *reason),
            VaultError::NotACard(path) => Error::not_found(format!("no card {path}")),
            _ => Error::internal(e.to_string()),
        }
    }
}

fn open(project: &OpenProject) -> Result<Vault> {
    Ok(Vault::open(&project.vault)?)
}

fn parse(path: &str) -> Result<CardPath> {
    CardPath::parse(path).map_err(|reason| refused(path, reason))
}

/// A project's cards, ordered by path.
pub fn list(project: &OpenProject) -> Result<Vec<CardItem>> {
    Ok(open(project)?.cards().into_iter().map(Into::into).collect())
}

/// The text of every card of a project, ordered by path.
pub fn sources(project: &OpenProject) -> Result<VaultSources> {
    let vault = open(project)?;
    let config = vault.config()?;
    let mut cards = Vec::new();
    for card in vault.cards() {
        cards.push(CardSource {
            source: vault.card_source(&card.path)?,
            path: card.path.as_str().to_owned(),
        });
    }
    Ok(VaultSources {
        autodiscovery: config.autodiscovery,
        mode: match config.mode {
            Mode::Both => "both",
            Mode::Recursive => "recursive",
        },
        cards,
    })
}

fn detail_in(vault: &Vault, path: &CardPath) -> Result<CardDetail> {
    let summary = vault
        .cards()
        .into_iter()
        .find(|c| &c.path == path)
        .ok_or_else(|| Error::not_found(format!("no card {path}")))?;
    Ok(CardDetail {
        source: vault.card_source(path)?,
        references: vault
            .references(path)?
            .into_iter()
            .map(Into::into)
            .collect(),
        backlinks: vault.backlinks(path)?.into_iter().map(Into::into).collect(),
        path: summary.path.as_str().to_owned(),
        name: summary.name,
        title: summary.title,
    })
}

/// One card, by its path relative to the vault's namespace root.
pub fn detail(project: &OpenProject, path: &str) -> Result<CardDetail> {
    let path = parse(path)?;
    detail_in(&open(project)?, &path)
}

/// The folder a card is in, which exists and is in the vault.
pub(crate) fn folder(project: &OpenProject, path: &str) -> Result<PathBuf> {
    let vault = open(project)?;
    let path = parse(path)?;
    if !vault.has_card(&path) {
        return Err(VaultError::NotACard(path).into());
    }
    let mut folder = vault.namespace_root().to_path_buf();
    folder.extend(path.parent_components());
    Ok(folder)
}

/// Refuses a save over a card that is no longer the text it started from,
/// which `revision` is the SHA-256 of, in hex.
fn unchanged(vault: &Vault, path: &str, revision: &str) -> Result<()> {
    let current = vault.card_source(&parse(path)?)?;
    let digest = Sha256::digest(current.as_bytes());
    let now: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    if now == revision {
        return Ok(());
    }
    Err(Error::conflict(format!("{path} has changed since it was read")).with_reason("changed"))
}

/// Saves a card's new source, creating it if it does not exist, and returns
/// it as read back.
///
/// With a `revision` it is saved only over the text of that revision.
pub fn save(
    project: &OpenProject,
    path: &str,
    source: &str,
    revision: Option<&str>,
) -> Result<CardDetail> {
    let mut vault = open(project)?;
    if let Some(revision) = revision {
        unchanged(&vault, path, revision)?;
    }
    let saved = vault.save_card(path, source)?;
    detail_in(&vault, &saved)
}
