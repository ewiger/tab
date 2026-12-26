//! A project's HyperMarkDown vault, as Tab reads and writes it.
//!
//! - [`find_vault`] finds a project's vault: the first of the repository root
//!   and its `doc/` that holds a `.hmd/` directory.
//! - [`Vault::open`] loads a vault through the `hypermarkdown` crate, which
//!   does every resolution; this crate never resolves a reference itself.
//! - [`Vault::cards`], [`Vault::card_source`], [`Vault::references`] and
//!   [`Vault::backlinks`] read it.
//! - [`Vault::save_card`] writes one card, atomically, and only inside the
//!   vault.
//!
//! The vault's `discussion/`, `notes/` and `memory/` folders are local working
//! material, not cards of the knowledge base: they are hidden from the
//! resolver, so they are neither listed nor reached by a reference.

mod discovery;
mod error;
mod path;
mod reader;
mod title;
mod write;

pub use discovery::{MARKER_DIR, VAULT_CANDIDATES, find_vault};
pub use error::{Refusal, VaultError};
pub use path::CardPath;
pub use reader::{
    Backlink, CardSummary, DISCUSSION_DIR, LOCAL_FOLDERS, OutgoingReference, Target, Vault,
};
