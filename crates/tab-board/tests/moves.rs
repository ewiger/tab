//! Moving issues in a vault on disk: the frontmatter changes and nothing
//! else, and a refused move changes nothing.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{card, ids, read, vault, write};
use tab_board::{Move, MoveError, move_issue};
use tab_vault::Vault;

fn board() -> (tempfile::TempDir, Vault) {
    vault(&[
        ("issues/0001-a.hmd", card("0001", "todo", Some(1))),
        ("issues/0002-b.hmd", card("0002", "todo", Some(2))),
        ("issues/0003-c.hmd", card("0003", "todo", Some(3))),
        ("issues/0004-d.hmd", card("0004", "doing", Some(1))),
        ("issues/0005-e.hmd", card("0005", "doing", Some(5))),
        ("issues/archive/0006-f.hmd", card("0006", "done", None)),
    ])
}

fn request(issue: &str, from: &str, to: &str, before: Option<&str>) -> Move {
    Move {
        board: "issues".to_owned(),
        issue: issue.to_owned(),
        from: from.to_owned(),
        to: to.to_owned(),
        before: before.map(str::to_owned),
    }
}

#[test]
fn a_move_to_the_end_changes_one_card() {
    let (dir, mut vault) = board();
    let board = move_issue(&mut vault, &request("0002", "todo", "doing", None)).unwrap();
    assert_eq!(ids(&board, "todo"), ["0001", "0003"]);
    assert_eq!(ids(&board, "doing"), ["0004", "0005", "0002"]);
    assert_eq!(
        read(dir.path(), "issues/0002-b.hmd"),
        card("0002", "doing", Some(6))
    );
    assert_eq!(
        read(dir.path(), "issues/0003-c.hmd"),
        card("0003", "todo", Some(3))
    );
}

#[test]
fn only_the_cards_in_the_way_make_room() {
    let (dir, mut vault) = board();
    let board = move_issue(&mut vault, &request("0003", "todo", "doing", Some("0004"))).unwrap();
    assert_eq!(ids(&board, "doing"), ["0003", "0004", "0005"]);
    assert_eq!(
        read(dir.path(), "issues/0004-d.hmd"),
        card("0004", "doing", Some(2))
    );
    // There was room before 0005 already.
    assert_eq!(
        read(dir.path(), "issues/0005-e.hmd"),
        card("0005", "doing", Some(5))
    );
}

#[test]
fn a_priority_changes_within_a_column() {
    let (_dir, mut vault) = board();
    for (issue, before, order) in [
        ("0003", Some("0001"), ["0003", "0001", "0002"]),
        ("0003", Some("0002"), ["0001", "0003", "0002"]),
        ("0001", None, ["0003", "0002", "0001"]),
        ("0001", None, ["0003", "0002", "0001"]),
    ] {
        let board = move_issue(&mut vault, &request(issue, "todo", "todo", before)).unwrap();
        assert_eq!(ids(&board, "todo"), order);
    }
}

#[test]
fn a_done_issue_loses_its_priority_and_one_taken_up_again_gets_one() {
    let (dir, mut vault) = board();
    let board = move_issue(&mut vault, &request("0001", "todo", "done", None)).unwrap();
    assert_eq!(ids(&board, "done"), ["0006", "0001"]);
    assert_eq!(
        read(dir.path(), "issues/0001-a.hmd"),
        card("0001", "done", None)
    );
    let board = move_issue(&mut vault, &request("0001", "done", "backlog", None)).unwrap();
    assert_eq!(ids(&board, "backlog"), ["0001"]);
    assert_eq!(
        read(dir.path(), "issues/0001-a.hmd"),
        card("0001", "backlog", Some(1))
    );
}

#[test]
fn an_unplaced_issue_is_mended_by_a_move() {
    let (dir, mut vault) = vault(&[("issues/0001-a.hmd", card("0001", "dong", Some(1)))]);
    let board = move_issue(&mut vault, &request("0001", "unplaced", "doing", None)).unwrap();
    assert_eq!(ids(&board, "doing"), ["0001"]);
    assert_eq!(
        read(dir.path(), "issues/0001-a.hmd"),
        card("0001", "doing", Some(1))
    );
}

#[test]
fn a_refused_move_changes_nothing() {
    let (dir, _) = board();
    // One card of the column cannot be edited, so none of it is.
    let odd = "---\n{type: TabKanbanCard, column: todo, priority: 1, opened: 2026-12-26}\n---\n# 0001 — x\n";
    write(dir.path(), "issues/0001-a.hmd", odd);
    let mut vault = Vault::open(dir.path()).unwrap();
    for (request, why) in [
        (request("0002", "doing", "done", None), "is in todo now"),
        (request("0002", "todo", "nowhere", None), "has no column"),
        (request("0002", "todo", "unplaced", None), "has no column"),
        (
            request("0002", "todo", "doing", Some("0003")),
            "is not in doing",
        ),
        (request("0006", "done", "todo", None), "is archived"),
        (
            request("0003", "todo", "todo", Some("0001")),
            "cannot be changed",
        ),
    ] {
        let error = move_issue(&mut vault, &request).unwrap_err();
        assert!(matches!(error, MoveError::Conflict(_)), "{error:?}");
        assert!(error.to_string().contains(why), "{error}");
    }
    let mut elsewhere = request("0001", "todo", "doing", None);
    elsewhere.board = "../issues".to_owned();
    for request in [elsewhere, request("0099", "todo", "doing", None)] {
        let error = move_issue(&mut vault, &request).unwrap_err();
        assert!(matches!(error, MoveError::NotFound(_)), "{error:?}");
    }
    assert_eq!(read(dir.path(), "issues/0001-a.hmd"), odd);
    for (file, id, priority) in [("0002-b", "0002", 2), ("0003-c", "0003", 3)] {
        assert_eq!(
            read(dir.path(), &format!("issues/{file}.hmd")),
            card(id, "todo", Some(priority))
        );
    }
}
