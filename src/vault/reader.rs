//! An open vault: its cards, their references, and their backlinks.

use std::cell::RefCell;
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use hypermarkdown::{Config, Entry, EntryKind, FsHost, Host, Resolution};

use crate::vault::discovery::{MARKER_DIR, find_vault};
use crate::vault::error::VaultError;
use crate::vault::path::CardPath;
use crate::vault::title::title;

/// The folder of the vault that holds the discussions. Nothing but the
/// discussion protocol writes into it.
pub const DISCUSSION_DIR: &str = "discussion";

/// The folders at the top of the vault that hold local working material, not
/// cards: the discussions, the raw notes and the memory. They are hidden from
/// the resolver, so no card list holds them and no reference reaches them.
pub const LOCAL_FOLDERS: [&str; 3] = [DISCUSSION_DIR, "notes", "memory"];

/// One card in the vault's card list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardSummary {
    /// The card's path, relative to the namespace root.
    pub path: CardPath,
    /// The name a reference calls it by.
    pub name: String,
    /// The card's title: its frontmatter `title`, else its first level-one
    /// heading, else its name.
    pub title: String,
}

/// Where a reference leads, as `hypermarkdown` resolved it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// One card.
    Card(CardPath),
    /// No card.
    NoCard,
    /// Several cards, none chosen; the candidates are sorted.
    Ambiguous(Vec<CardPath>),
    /// The reference leaves the vault's namespace.
    Escapes,
}

impl From<Resolution> for Target {
    fn from(resolution: Resolution) -> Self {
        match resolution {
            Resolution::Resolved { path, .. } => Target::Card(CardPath::from_resolver(&path)),
            Resolution::Unresolved => Target::NoCard,
            Resolution::Ambiguous { candidates } => Target::Ambiguous(
                candidates
                    .iter()
                    .map(|path| CardPath::from_resolver(path))
                    .collect(),
            ),
            Resolution::Escapes => Target::Escapes,
        }
    }
}

/// One reference a card makes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutgoingReference {
    /// The reference as written, brackets included.
    pub raw: String,
    /// The page part of the reference, without fragment or display text.
    pub page: String,
    /// Whether it is an embed, `![[...]]`.
    pub embed: bool,
    /// The line it starts on, from 1.
    pub line: usize,
    /// The column it starts at, from 1, in code points.
    pub column: usize,
    /// Where it leads.
    pub target: Target,
}

/// A reference from another card that resolves to a card.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Backlink {
    /// The card that holds the reference.
    pub source: CardPath,
    /// The reference as written.
    pub raw: String,
    /// The line it starts on, from 1.
    pub line: usize,
    /// The column it starts at, from 1.
    pub column: usize,
}

/// An open vault.
///
/// It holds the resolver's view of the vault as loaded; [`Vault::reload`]
/// reads the files again, and [`Vault::save_card`] reloads after it writes.
#[derive(Debug)]
pub struct Vault {
    /// The vault's root, the directory with `.hmd/`, canonical.
    root: PathBuf,
    /// The namespace root the cards are relative to, canonical.
    namespace_root: PathBuf,
    resolver: hypermarkdown::Vault,
    titles: HashMap<String, String>,
}

impl Vault {
    /// Opens the vault whose root is `vault_root`, the directory with
    /// `.hmd/`.
    pub fn open(vault_root: &Path) -> Result<Vault, VaultError> {
        if !vault_root.join(MARKER_DIR).is_dir() {
            return Err(VaultError::NotAVault(vault_root.to_path_buf()));
        }
        let root = vault_root
            .canonicalize()
            .map_err(|err| VaultError::io(vault_root, err))?;
        let config = Config::read(&root)?;
        let namespace = config.namespace_root(&root);
        let namespace_root = namespace
            .canonicalize()
            .map_err(|err| VaultError::io(&namespace, err))?;
        if !namespace_root.starts_with(&root) {
            return Err(VaultError::NamespaceOutsideVault(namespace_root));
        }

        let (resolver, titles) = read_vault(&root, &namespace_root)?;
        Ok(Vault {
            root,
            namespace_root,
            resolver,
            titles,
        })
    }

    /// Opens the vault of the repository at `repo_root`, found as
    /// [`find_vault`] finds it; `None` when the repository has no vault.
    pub fn open_project(repo_root: &Path) -> Result<Option<Vault>, VaultError> {
        find_vault(repo_root)
            .map(|root| Vault::open(&root))
            .transpose()
    }

    /// Reads the vault's files again.
    pub fn reload(&mut self) -> Result<(), VaultError> {
        let (resolver, titles) = read_vault(&self.root, &self.namespace_root)?;
        self.resolver = resolver;
        self.titles = titles;
        Ok(())
    }

    /// The vault's root, the directory with `.hmd/`.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The directory card paths are relative to: the vault root, or the
    /// directory its `location_path` setting names.
    pub fn namespace_root(&self) -> &Path {
        &self.namespace_root
    }

    /// The vault's cards, ordered by path.
    pub fn cards(&self) -> Vec<CardSummary> {
        self.resolver
            .pages()
            .iter()
            .map(|page| {
                let path = CardPath::from_resolver(&page.path);
                let name = path.name().to_owned();
                let title = self
                    .titles
                    .get(&page.path)
                    .cloned()
                    .unwrap_or_else(|| name.clone());
                CardSummary { path, name, title }
            })
            .collect()
    }

    /// Whether the vault has a card at `path`.
    pub fn has_card(&self, path: &CardPath) -> bool {
        self.resolver.page(path.as_str()).is_some()
    }

    /// The source of the card at `path`, read from disk now.
    pub fn card_source(&self, path: &CardPath) -> Result<String, VaultError> {
        if !self.has_card(path) {
            return Err(VaultError::NotACard(path.clone()));
        }
        FsHost::new(&self.namespace_root)
            .read(path.as_str())
            .map_err(|err| VaultError::io(self.namespace_root.join(path.as_str()), err))
    }

    /// The settings the vault's references are resolved with.
    pub fn config(&self) -> Result<Config, VaultError> {
        Ok(Config::read(&self.root)?)
    }

    /// The references the card at `path` makes, in order, each resolved.
    pub fn references(&self, path: &CardPath) -> Result<Vec<OutgoingReference>, VaultError> {
        let page = self
            .resolver
            .page(path.as_str())
            .ok_or_else(|| VaultError::NotACard(path.clone()))?;
        Ok(page
            .links
            .iter()
            .map(|link| OutgoingReference {
                raw: link.raw.clone(),
                page: link.page.clone(),
                embed: link.embed,
                line: link.line,
                column: link.column,
                target: self.resolver.resolve(&page.path, &link.page).into(),
            })
            .collect())
    }

    /// The references of other cards, and of the card itself, that resolve to
    /// the card at `path`, ordered by source card and position. A reference
    /// that is ambiguous between this card and another is not a backlink.
    pub fn backlinks(&self, path: &CardPath) -> Result<Vec<Backlink>, VaultError> {
        if !self.has_card(path) {
            return Err(VaultError::NotACard(path.clone()));
        }
        let mut backlinks = Vec::new();
        for page in self.resolver.pages() {
            for link in &page.links {
                if self.resolver.resolve(&page.path, &link.page).path() == Some(path.as_str()) {
                    backlinks.push(Backlink {
                        source: CardPath::from_resolver(&page.path),
                        raw: link.raw.clone(),
                        line: link.line,
                        column: link.column,
                    });
                }
            }
        }
        Ok(backlinks)
    }
}

/// Loads the vault at `root` through the resolver, with the title of every
/// card that states one.
fn read_vault(
    root: &Path,
    namespace_root: &Path,
) -> Result<(hypermarkdown::Vault, HashMap<String, String>), VaultError> {
    let host = WorkingHost {
        inner: FsHost::new(namespace_root),
        texts: RefCell::new(HashMap::new()),
    };
    let resolver = hypermarkdown::Vault::open_with(root, |_| &host)?;
    let titles = host
        .texts
        .into_inner()
        .into_iter()
        .filter_map(|(path, text)| title(&text).map(|title| (path, title)))
        .collect();
    Ok((resolver, titles))
}

/// The host the resolver reads the vault through: the files on disk, with the
/// local folders hidden, keeping the text of every card it reads so the titles
/// come from the same reading as the resolution.
struct WorkingHost {
    inner: FsHost,
    texts: RefCell<HashMap<String, String>>,
}

impl Host for WorkingHost {
    fn list(&self, dir: &str) -> io::Result<Vec<Entry>> {
        let mut entries = self.inner.list(dir)?;
        if dir.is_empty() {
            entries.retain(|entry| {
                !(matches!(entry.kind, EntryKind::Directory | EntryKind::LeavesRoot)
                    && LOCAL_FOLDERS.contains(&entry.name.as_str()))
            });
        }
        Ok(entries)
    }

    fn read(&self, path: &str) -> io::Result<String> {
        let text = self.inner.read(path)?;
        self.texts
            .borrow_mut()
            .insert(path.to_owned(), text.clone());
        Ok(text)
    }
}
