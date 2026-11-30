//! Finding a vault, listing its cards, resolving and back-linking them.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;

use common::{card, fixture};
use tab_vault::{Target, Vault, VaultError, find_vault};

#[test]
fn the_vault_is_found_at_the_repository_root() {
    let repo = tempfile::tempdir().unwrap();
    fs::create_dir(repo.path().join(".hmd")).unwrap();
    assert_eq!(find_vault(repo.path()), Some(repo.path().to_path_buf()));
}

#[test]
fn the_vault_is_found_in_doc() {
    let repo = tempfile::tempdir().unwrap();
    fs::create_dir_all(repo.path().join("doc/.hmd")).unwrap();
    assert_eq!(find_vault(repo.path()), Some(repo.path().join("doc")));
}

#[test]
fn the_root_wins_over_doc() {
    let repo = tempfile::tempdir().unwrap();
    fs::create_dir(repo.path().join(".hmd")).unwrap();
    fs::create_dir_all(repo.path().join("doc/.hmd")).unwrap();
    assert_eq!(find_vault(repo.path()), Some(repo.path().to_path_buf()));
}

#[test]
fn a_repository_without_a_vault_has_none() {
    let repo = tempfile::tempdir().unwrap();
    fs::create_dir_all(repo.path().join("doc")).unwrap();
    // A file called `.hmd` is not the marker, and deeper folders are not looked at.
    fs::write(repo.path().join("doc/.hmd"), "").unwrap();
    fs::create_dir_all(repo.path().join("other/.hmd")).unwrap();
    assert_eq!(find_vault(repo.path()), None);
    assert!(Vault::open_project(repo.path()).unwrap().is_none());
    assert!(matches!(
        Vault::open(repo.path()),
        Err(VaultError::NotAVault(_))
    ));
}

#[test]
fn a_project_opens_on_its_vault() {
    let repo = tempfile::tempdir().unwrap();
    fs::create_dir_all(repo.path().join("doc/.hmd")).unwrap();
    fs::write(repo.path().join("doc/card.hmd"), "# Card\n").unwrap();
    let vault = Vault::open_project(repo.path()).unwrap().unwrap();
    let paths: Vec<_> = vault.cards().into_iter().map(|c| c.path).collect();
    assert_eq!(paths, [card("card.hmd")]);
}

#[test]
fn the_cards_are_listed_without_the_local_folders() {
    let vault = Vault::open(&fixture()).unwrap();
    let cards = vault.cards();
    let listed: Vec<(&str, &str, &str)> = cards
        .iter()
        .map(|c| (c.path.as_str(), c.name.as_str(), c.title.as_str()))
        .collect();
    assert_eq!(
        listed,
        [
            ("a/overview.hmd", "overview", "Overview of A"),
            ("alpha.hmd", "alpha", "Alpha, the first card"),
            ("b/overview.hmd", "overview", "Overview of B"),
            ("guides/beta.hmd", "beta", "Beta guide"),
            ("index.hmd", "index", "Fixture vault"),
        ]
    );
}

#[test]
fn a_card_source_is_read_as_written() {
    let vault = Vault::open(&fixture()).unwrap();
    let source = vault.card_source(&card("guides/beta.hmd")).unwrap();
    assert_eq!(
        source,
        fs::read_to_string(fixture().join("guides/beta.hmd")).unwrap()
    );
}

#[test]
fn only_cards_are_read() {
    let vault = Vault::open(&fixture()).unwrap();
    for path in [
        "discussion/2026-11-30-review/index.hmd",
        "notes/raw.hmd",
        "memory/decisions.hmd",
        "nowhere.hmd",
    ] {
        assert!(
            matches!(vault.card_source(&card(path)), Err(VaultError::NotACard(_))),
            "{path}"
        );
        assert!(vault.references(&card(path)).is_err(), "{path}");
        assert!(vault.backlinks(&card(path)).is_err(), "{path}");
    }
}

#[test]
fn references_are_resolved_by_hypermarkdown() {
    let vault = Vault::open(&fixture()).unwrap();
    let refs = vault.references(&card("index.hmd")).unwrap();
    let resolved: Vec<(&str, &Target)> = refs.iter().map(|r| (r.raw.as_str(), &r.target)).collect();
    assert_eq!(
        resolved,
        [
            ("[[alpha]]", &Target::Card(card("alpha.hmd"))),
            (
                "[[guides/beta|the beta guide]]",
                &Target::Card(card("guides/beta.hmd"))
            ),
            ("[[missing]]", &Target::NoCard),
            (
                "[[overview]]",
                &Target::Ambiguous(vec![card("a/overview.hmd"), card("b/overview.hmd")])
            ),
            ("[[raw]]", &Target::NoCard),
            ("[[session]]", &Target::NoCard),
        ]
    );
    assert_eq!(refs[1].page, "guides/beta");
    assert_eq!((refs[0].line, refs[0].column), (3, 35));
}

#[test]
fn fragments_and_embeds_are_kept() {
    let vault = Vault::open(&fixture()).unwrap();
    let refs = vault.references(&card("alpha.hmd")).unwrap();
    assert_eq!(refs.len(), 2);
    assert_eq!(refs[0].page, "beta");
    assert!(!refs[0].embed);
    assert_eq!(refs[0].target, Target::Card(card("guides/beta.hmd")));
    assert!(refs[1].embed);
    assert_eq!(refs[1].target, Target::Card(card("a/overview.hmd")));
}

#[test]
fn a_reference_in_a_code_block_is_no_reference() {
    let vault = Vault::open(&fixture()).unwrap();
    let refs = vault.references(&card("guides/beta.hmd")).unwrap();
    let raw: Vec<&str> = refs.iter().map(|r| r.raw.as_str()).collect();
    assert_eq!(raw, ["[[alpha]]", "[[/index]]"]);
}

#[test]
fn backlinks_come_from_cards_only() {
    let vault = Vault::open(&fixture()).unwrap();
    let alpha = vault.backlinks(&card("alpha.hmd")).unwrap();
    let sources: Vec<(&str, &str)> = alpha
        .iter()
        .map(|b| (b.source.as_str(), b.raw.as_str()))
        .collect();
    // Not from the discussion, the notes or the memory.
    assert_eq!(
        sources,
        [("guides/beta.hmd", "[[alpha]]"), ("index.hmd", "[[alpha]]")]
    );
}

#[test]
fn an_ambiguous_reference_is_no_backlink() {
    let vault = Vault::open(&fixture()).unwrap();
    let a = vault.backlinks(&card("a/overview.hmd")).unwrap();
    let sources: Vec<&str> = a.iter().map(|b| b.source.as_str()).collect();
    assert_eq!(sources, ["alpha.hmd"]);
    assert!(vault.backlinks(&card("b/overview.hmd")).unwrap().is_empty());
}

#[test]
fn a_location_path_outside_the_vault_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let vault = temp.path().join("vault");
    fs::create_dir_all(vault.join(".hmd")).unwrap();
    fs::create_dir_all(temp.path().join("outside")).unwrap();
    fs::write(
        vault.join(".hmd/config.toml"),
        "location_path = \"../outside\"\n",
    )
    .unwrap();
    assert!(matches!(
        Vault::open(&vault),
        Err(VaultError::NamespaceOutsideVault(_))
    ));
}
