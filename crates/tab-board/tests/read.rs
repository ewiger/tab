//! Reading boards from a vault on disk, through `hql`: which cards are on a
//! board, their order, what each says, and what is wrong with one.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{card, column, ids, vault};
use tab_board::{Check, UNPLACED, read_boards};

fn typed(fields: &str) -> String {
    format!("---\ntype: TabKanbanCard\n{fields}---\n# 0001 — x\n")
}

#[test]
fn only_a_card_that_claims_the_type_is_on_a_board() {
    let (_dir, vault) = vault(&[
        ("issues/0001-a.hmd", card("0001", "todo", Some(1))),
        (
            "issues/0002-b.hmd",
            card("0002", "todo", Some(1)).replace("TabKanbanCard", "issue"),
        ),
        ("issues/index.hmd", "# The work in flight\n".to_owned()),
        ("notes.hmd", "# Notes\n\n**Column**: todo\n".to_owned()),
        ("discussion/s/0003-c.hmd", card("0003", "todo", Some(1))),
    ]);
    let boards = read_boards(&vault).unwrap();
    assert_eq!(boards.len(), 1);
    assert_eq!(boards[0].path, "issues");
    assert_eq!(boards[0].title, "The work in flight");
    assert_eq!(ids(&boards[0], "todo"), ["0001"]);
}

#[test]
fn a_vault_with_no_issue_has_no_board() {
    let (_dir, vault) = vault(&[("a.hmd", "# A\n".to_owned())]);
    assert_eq!(read_boards(&vault).unwrap(), []);
}

#[test]
fn each_folder_with_issues_is_a_board() {
    let (_dir, vault) = vault(&[
        ("team/0001-a.hmd", card("0001", "todo", Some(1))),
        ("issues/archive/0001-b.hmd", card("0001", "done", None)),
    ]);
    let boards = read_boards(&vault).unwrap();
    let paths: Vec<&str> = boards.iter().map(|b| b.path.as_str()).collect();
    assert_eq!(paths, ["issues", "team"]);
    assert_eq!(boards[0].title, "issues");
    assert!(column(&boards[0], "done").issues[0].archived);
}

#[test]
fn columns_are_in_flow_order_and_issues_in_priority_order() {
    let (_dir, vault) = vault(&[
        ("issues/0001-a.hmd", card("0001", "todo", Some(10))),
        ("issues/0002-b.hmd", card("0002", "todo", Some(9))),
        ("issues/0003-c.hmd", card("0003", "todo", None)),
        ("issues/0004-d.hmd", card("0004", "todo", Some(9))),
        ("issues/0005-e.hmd", card("0005", "done", None)),
        ("issues/archive/0006-f.hmd", card("0006", "done", None)),
    ]);
    let board = &read_boards(&vault).unwrap()[0];
    let names: Vec<&str> = board.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["backlog", "todo", "doing", "done"]);
    assert_eq!(ids(board, "todo"), ["0002", "0004", "0001", "0003"]);
    assert_eq!(ids(board, "done"), ["0006", "0005"], "newest first");
    assert!(column(board, "todo").prioritized);
    assert!(!column(board, "done").prioritized);
    assert!(!column(board, "todo").description.is_empty());
}

#[test]
fn an_issue_carries_what_its_card_says() {
    let source = "---\ntype: TabKanbanCard\ncolumn: doing\npriority: 1\nopened: 2026-11-29\nestimate: large\n---\n# 0001 — First\n\n## What\n\nSee [[/other]].\nThe first issue.\n\n## Related\n\n- [[/proposals/tab-0001|TAB-0001]]\n- [[/gone]]\n";
    let (_dir, vault) = vault(&[
        ("issues/0001-first.hmd", source.to_owned()),
        ("proposals/tab-0001.hmd", "# TAB-0001\n".to_owned()),
        ("other.hmd", "# Other\n".to_owned()),
    ]);
    let board = &read_boards(&vault).unwrap()[0];
    let issue = &column(board, "doing").issues[0];
    assert_eq!(issue.id, "0001");
    assert_eq!(issue.title, "First");
    assert_eq!(issue.card, "issues/0001-first.hmd");
    assert_eq!(issue.opened.as_deref(), Some("2026-11-29"));
    assert_eq!(issue.priority, Some(1));
    assert_eq!(
        issue.summary.as_deref(),
        Some("See [[/other]]. The first issue.")
    );
    assert!(issue.checks.is_empty(), "{:?}", issue.checks);
    let related: Vec<(&str, Option<&str>)> = issue
        .related
        .iter()
        .map(|r| (r.label.as_str(), r.card.as_deref()))
        .collect();
    assert_eq!(
        related,
        [
            ("TAB-0001", Some("proposals/tab-0001.hmd")),
            ("/gone", None)
        ]
    );
}

#[test]
fn a_broken_claim_is_shown_with_its_problems() {
    let (_dir, vault) = vault(&[
        (
            "issues/0001-a.hmd",
            typed("column: dong\npriority: 1\nopened: 2026-12-26\n"),
        ),
        ("issues/0002-b.hmd", typed("column: todo\npriority: high\n")),
        (
            "issues/0003-c.hmd",
            typed("column: [todo]\npriority: 1\nopened: 2026-12-26\n"),
        ),
    ]);
    let board = &read_boards(&vault).unwrap()[0];
    assert_eq!(ids(board, UNPLACED), ["0001", "0003"]);
    assert!(!column(board, UNPLACED).declared);
    let problems: Vec<&str> = column(board, "todo").issues[0]
        .checks
        .iter()
        .filter_map(|c| match c {
            Check::BrokenType { problem } => Some(problem.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(problems.len(), 2, "{problems:?}");
    assert!(problems.iter().any(|p| p.contains("opened")));
    assert!(problems.iter().any(|p| p.contains("priority")));
}

#[test]
fn a_card_that_does_not_read_is_a_problem_of_its_board() {
    let (_dir, vault) = vault(&[
        ("issues/0001-a.hmd", card("0001", "todo", Some(1))),
        ("issues/0002-b.hmd", typed("column: [todo\n")),
    ]);
    let board = &read_boards(&vault).unwrap()[0];
    assert_eq!(board.problems.len(), 1);
    assert!(board.problems[0].starts_with("issues/0002-b.hmd does not read"));
}

#[test]
fn ids_are_checked() {
    let (_dir, vault) = vault(&[
        ("issues/0001-a.hmd", card("0001", "todo", Some(1))),
        ("issues/archive/0001-b.hmd", card("0001", "done", None)),
        ("issues/0002-c.hmd", card("0009", "todo", Some(2))),
    ]);
    let board = &read_boards(&vault).unwrap()[0];
    let todo = &column(board, "todo").issues;
    assert_eq!(todo[0].checks, [Check::DuplicateId]);
    assert_eq!(
        todo[1].checks,
        [Check::NumberMismatch {
            heading: "0009".to_owned()
        }]
    );
}

#[test]
fn hql_that_a_project_brings_is_not_run() {
    let (_dir, vault) = vault(&[
        ("issues/0001-a.hmd", card("0001", "todo", Some(1))),
        (
            ".hql/config.toml",
            "[modules]\nroots = [\"lib\"]\n".to_owned(),
        ),
        (
            "lib/tab/kanban/mod.hql",
            "module tab.kanban\n\nthis is not hql\n".to_owned(),
        ),
    ]);
    assert_eq!(ids(&read_boards(&vault).unwrap()[0], "todo"), ["0001"]);
}

#[test]
fn checks_serialize_with_a_kind() {
    let json = serde_json::to_value(Check::BrokenType {
        problem: "x".to_owned(),
    })
    .unwrap();
    assert_eq!(
        json,
        serde_json::json!({ "kind": "broken-type", "problem": "x" })
    );
}

/// This repository's own issues hold to the type.
#[test]
fn every_issue_of_this_repository_is_a_kanban_card() {
    let doc = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../doc");
    let vault = tab_vault::Vault::open(&doc).unwrap();
    let boards = read_boards(&vault).unwrap();
    assert_eq!(boards.len(), 1);
    assert_eq!(boards[0].problems, Vec::<String>::new());
    let mut on_board: Vec<&str> = Vec::new();
    for issue in boards[0].columns.iter().flat_map(|c| &c.issues) {
        assert!(
            issue.checks.is_empty(),
            "{}: {:?}",
            issue.card,
            issue.checks
        );
        on_board.push(&issue.card);
    }
    on_board.sort_unstable();
    let cards = vault.cards();
    let files: Vec<&str> = cards
        .iter()
        .map(|c| c.path.as_str())
        .filter(|p| p.starts_with("issues/0") || p.starts_with("issues/archive/0"))
        .collect();
    assert_eq!(on_board, files, "every issue file is on the board");
}
