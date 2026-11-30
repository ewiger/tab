//! Contained, atomic writes of a card.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::path::Path;

use common::{card, fixture_copy};
use tab_vault::{Refusal, Target, Vault};

/// Asserts that saving `path` is refused for `reason`, and that the vault's
/// files, and the directory around it, are as they were.
fn assert_refused(vault: &mut Vault, around: &Path, path: &str, reason: Refusal) {
    let before = snapshot(around);
    let err = vault
        .save_card(path, "# Written\n")
        .expect_err(&format!("{path:?} was written"));
    assert_eq!(err.refusal(), Some(reason), "{path:?}: {err}");
    assert_eq!(snapshot(around), before, "{path:?} changed the files");
}

/// Every file under `dir` with its contents, symbolic links not followed.
fn snapshot(dir: &Path) -> Vec<(String, Vec<u8>)> {
    let mut files = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(next) = stack.pop() {
        for entry in fs::read_dir(&next).unwrap() {
            let entry = entry.unwrap();
            let kind = entry.file_type().unwrap();
            let name = entry.path().display().to_string();
            if kind.is_dir() {
                stack.push(entry.path());
            } else if kind.is_file() {
                files.push((name, fs::read(entry.path()).unwrap()));
            } else {
                files.push((name, Vec::new()));
            }
        }
    }
    files.sort();
    files
}

#[test]
fn a_card_is_saved_and_the_vault_reloaded() {
    let (_temp, root) = fixture_copy();
    let mut vault = Vault::open(&root).unwrap();
    let text = "---\ntitle: Alpha again\n---\nNow it names [[missing]] only.\n";
    let saved = vault.save_card("alpha.hmd", text).unwrap();
    assert_eq!(saved, card("alpha.hmd"));
    assert_eq!(fs::read_to_string(root.join("alpha.hmd")).unwrap(), text);
    assert_eq!(vault.card_source(&saved).unwrap(), text);

    let refs = vault.references(&saved).unwrap();
    assert_eq!(refs.len(), 1);
    assert_eq!(refs[0].target, Target::NoCard);
    let alpha = vault.cards().into_iter().find(|c| c.path == saved).unwrap();
    assert_eq!(alpha.title, "Alpha again");
    // No temporary file is left behind.
    let leftovers: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
}

#[test]
fn a_new_card_is_created_in_an_existing_folder() {
    let (_temp, root) = fixture_copy();
    let mut vault = Vault::open(&root).unwrap();
    vault
        .save_card("guides/gamma.hmd", "# Gamma\n\nSee [[beta]].\n")
        .unwrap();
    assert!(vault.has_card(&card("guides/gamma.hmd")));
    let back = vault.backlinks(&card("guides/beta.hmd")).unwrap();
    assert!(back.iter().any(|b| b.source == card("guides/gamma.hmd")));
}

#[cfg(unix)]
#[test]
fn a_save_keeps_the_card_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let (_temp, root) = fixture_copy();
    let file = root.join("alpha.hmd");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
    let mut vault = Vault::open(&root).unwrap();
    vault.save_card("alpha.hmd", "# A\n").unwrap();
    let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o640);
}

#[test]
fn paths_outside_the_vault_are_refused() {
    let (temp, root) = fixture_copy();
    let mut vault = Vault::open(&root).unwrap();
    let outside = temp.path().join("outside.hmd");
    let absolute = outside.display().to_string();
    let inside_absolute = root.join("alpha.hmd").display().to_string();
    for (path, reason) in [
        (absolute.as_str(), Refusal::Absolute),
        (inside_absolute.as_str(), Refusal::Absolute),
        ("/etc/tab.hmd", Refusal::Absolute),
        ("../outside.hmd", Refusal::ParentComponent),
        ("guides/../../outside.hmd", Refusal::ParentComponent),
        ("guides/../alpha.hmd", Refusal::ParentComponent),
        ("..", Refusal::ParentComponent),
        ("", Refusal::Empty),
        ("./alpha.hmd", Refusal::Malformed),
        ("guides//beta.hmd", Refusal::Malformed),
        ("..\\outside.hmd", Refusal::Malformed),
    ] {
        assert_refused(&mut vault, temp.path(), path, reason);
    }
    assert!(!outside.exists());
}

#[test]
fn the_discussion_folder_is_refused() {
    let (temp, root) = fixture_copy();
    let mut vault = Vault::open(&root).unwrap();
    for path in [
        "discussion/2026-11-30-review/index.hmd",
        "discussion/2026-11-30-review/new.hmd",
        "discussion/new.hmd",
        "Discussion/new.hmd",
        "DISCUSSION/2026-11-30-review/index.hmd",
    ] {
        assert_refused(&mut vault, temp.path(), path, Refusal::Discussion);
    }
}

#[test]
fn hidden_and_non_card_paths_are_refused() {
    let (temp, root) = fixture_copy();
    let mut vault = Vault::open(&root).unwrap();
    for (path, reason) in [
        (".hmd/config.hmd", Refusal::Hidden),
        (".git/config.hmd", Refusal::Hidden),
        ("guides/.secret.hmd", Refusal::Hidden),
        (".hmd/config.toml", Refusal::Hidden),
        ("alpha.txt", Refusal::NotACardExtension),
        ("guides", Refusal::NotACardExtension),
        ("script.sh", Refusal::NotACardExtension),
    ] {
        assert_refused(&mut vault, temp.path(), path, reason);
    }
}

#[test]
fn a_missing_folder_or_a_folder_in_place_of_a_card_is_refused() {
    let (temp, root) = fixture_copy();
    fs::create_dir(root.join("folder.hmd")).unwrap();
    let mut vault = Vault::open(&root).unwrap();
    assert_refused(
        &mut vault,
        temp.path(),
        "new/card.hmd",
        Refusal::NoDirectory,
    );
    assert_refused(
        &mut vault,
        temp.path(),
        "alpha.hmd/card.hmd",
        Refusal::NoDirectory,
    );
    assert_refused(&mut vault, temp.path(), "folder.hmd", Refusal::NotAFile);
}

#[test]
fn a_nested_vault_is_refused() {
    let (temp, root) = fixture_copy();
    fs::create_dir_all(root.join("inner/.hmd")).unwrap();
    fs::create_dir_all(root.join("inner/deep")).unwrap();
    let mut vault = Vault::open(&root).unwrap();
    assert_refused(
        &mut vault,
        temp.path(),
        "inner/card.hmd",
        Refusal::NestedVault,
    );
    assert_refused(
        &mut vault,
        temp.path(),
        "inner/deep/card.hmd",
        Refusal::NestedVault,
    );
}

#[cfg(unix)]
mod symlinks {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn a_folder_link_out_of_the_vault_is_refused() {
        let (temp, root) = fixture_copy();
        let outside = temp.path().join("outside");
        fs::create_dir(&outside).unwrap();
        symlink(&outside, root.join("escape")).unwrap();
        let mut vault = Vault::open(&root).unwrap();
        assert_refused(
            &mut vault,
            temp.path(),
            "escape/card.hmd",
            Refusal::EscapesVault,
        );
        assert!(fs::read_dir(&outside).unwrap().next().is_none());
    }

    #[test]
    fn a_folder_link_into_the_discussion_is_refused() {
        let (temp, root) = fixture_copy();
        symlink(root.join("discussion"), root.join("talk")).unwrap();
        symlink(root.join("discussion"), root.join("guides/talk")).unwrap();
        let mut vault = Vault::open(&root).unwrap();
        assert_refused(&mut vault, temp.path(), "talk/new.hmd", Refusal::Discussion);
        assert_refused(
            &mut vault,
            temp.path(),
            "guides/talk/2026-11-30-review/index.hmd",
            Refusal::Discussion,
        );
    }

    #[test]
    fn a_folder_link_into_a_hidden_folder_is_refused() {
        let (temp, root) = fixture_copy();
        symlink(root.join(".hmd"), root.join("marker")).unwrap();
        let mut vault = Vault::open(&root).unwrap();
        assert_refused(&mut vault, temp.path(), "marker/x.hmd", Refusal::Hidden);
    }

    #[test]
    fn a_card_that_is_a_link_is_refused() {
        let (temp, root) = fixture_copy();
        let outside = temp.path().join("outside.hmd");
        fs::write(&outside, "# Outside\n").unwrap();
        symlink(&outside, root.join("linked.hmd")).unwrap();
        symlink(root.join("alpha.hmd"), root.join("inner-link.hmd")).unwrap();
        symlink(temp.path().join("dangling.hmd"), root.join("dangling.hmd")).unwrap();
        let mut vault = Vault::open(&root).unwrap();
        for path in ["linked.hmd", "inner-link.hmd", "dangling.hmd"] {
            assert_refused(&mut vault, temp.path(), path, Refusal::Symlink);
        }
        assert_eq!(fs::read_to_string(&outside).unwrap(), "# Outside\n");
        assert!(!temp.path().join("dangling.hmd").exists());
    }

    #[test]
    fn a_folder_link_inside_the_vault_is_followed() {
        let (_temp, root) = fixture_copy();
        symlink(root.join("guides"), root.join("docs")).unwrap();
        let mut vault = Vault::open(&root).unwrap();
        vault.save_card("docs/delta.hmd", "# Delta\n").unwrap();
        assert_eq!(
            fs::read_to_string(root.join("guides/delta.hmd")).unwrap(),
            "# Delta\n"
        );
    }

    #[test]
    fn a_vault_opened_through_a_link_still_contains_writes() {
        let (temp, root) = fixture_copy();
        let link = temp.path().join("vault-link");
        symlink(&root, &link).unwrap();
        let mut vault = Vault::open(&link).unwrap();
        vault.save_card("alpha.hmd", "# Via link\n").unwrap();
        assert_eq!(
            fs::read_to_string(root.join("alpha.hmd")).unwrap(),
            "# Via link\n"
        );
        let outside = temp.path().join("outside");
        fs::create_dir(&outside).unwrap();
        symlink(&outside, root.join("escape")).unwrap();
        assert_refused(
            &mut vault,
            temp.path(),
            "escape/x.hmd",
            Refusal::EscapesVault,
        );
    }
}
