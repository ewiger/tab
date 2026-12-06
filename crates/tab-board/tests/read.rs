//! Reading boards from a vault on disk: the columns in order, what each
//! issue's card adds, and every check.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::Path;

use tab_board::{Board, Check, Issue, read_boards};
use tab_vault::Vault;

fn write(root: &Path, path: &str, text: &str) {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, text).unwrap();
}

const BOARD: &str = r#"# A comment the reader ignores.
board:
  title: "doc/issues/ Kanban board"
  description: "The index of doc/issues/."
  columns: [
    { name: "backlog", description: "Not yet prioritized." },
    { name: "todo", description: "Ready." },
    { name: "doing", description: "In progress." },
    { name: "done", description: "Completed." }
  ]
  last_id: 4
  items:
    backlog: []
    todo:
      - id: "0002"
        title: "Second"
        file: "0002-second.hmd"
      - id: "0001"
        title: "First"
        file: "0001-first.hmd"
    doing:
      - id: "0004"
        title: "Has no card"
        file: "0004-missing.hmd"
      - id: 5
        title: "Unquoted and above last_id"
        file: "0001-first.hmd"
    done:
      - id: "0003"
        title: "Third"
        file: "archive/0003-third.hmd"
    review:
      - id: "0002"
        title: "Twice"
        file: "0002-second.hmd"
"#;

fn vault() -> (tempfile::TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".hmd/config.toml", "# defaults\n");
    write(root, ".hidden/kanban.yaml", "not: read\n");
    write(root, "issues/kanban.yaml", BOARD);
    write(
        root,
        "issues/0001-first.hmd",
        "# 0001 — First\n\n**Column**: todo\n**Opened**: 2026-11-29\n**Related**: [TAB-0001](../proposals/TAB-0001/index.hmd), [the web](https://example.org)\n\n## What\n\nThe first issue.\n",
    );
    write(
        root,
        "issues/0002-second.hmd",
        "# 0009 — Second\n\n**Column**: doing\n\n## What\n\nSays doing.\n",
    );
    write(
        root,
        "issues/archive/0003-third.hmd",
        "# 0003 — Third\n\n## What\n\nDone, with no column line.\n",
    );
    write(root, "proposals/TAB-0001/index.hmd", "# TAB-0001\n");
    write(root, "broken/kanban.yaml", "board: [not, a, mapping]\n");
    let vault = Vault::open(root).unwrap();
    (dir, vault)
}

fn board<'a>(boards: &'a [Board], path: &str) -> &'a Board {
    boards.iter().find(|b| b.path == path).unwrap()
}

fn issues<'a>(board: &'a Board, column: &str) -> &'a [Issue] {
    &board
        .columns
        .iter()
        .find(|c| c.name == column)
        .unwrap()
        .issues
}

#[test]
fn finds_every_board_but_hidden_ones() {
    let (_dir, vault) = vault();
    let paths: Vec<String> = read_boards(&vault).into_iter().map(|b| b.path).collect();
    assert_eq!(paths, vec!["broken/kanban.yaml", "issues/kanban.yaml"]);
}

#[test]
fn a_board_that_does_not_parse_says_so() {
    let (_dir, vault) = vault();
    let boards = read_boards(&vault);
    let broken = board(&boards, "broken/kanban.yaml");
    assert!(broken.columns.is_empty());
    assert_eq!(broken.problems.len(), 1);
    assert!(broken.problems[0].contains("not a board in the Kanban schema"));
}

#[test]
fn columns_keep_the_declared_order_then_the_undeclared() {
    let (_dir, vault) = vault();
    let boards = read_boards(&vault);
    let b = board(&boards, "issues/kanban.yaml");
    assert_eq!(b.title, "doc/issues/ Kanban board");
    assert_eq!(b.last_id, Some(4));
    let names: Vec<(&str, bool)> = b
        .columns
        .iter()
        .map(|c| (c.name.as_str(), c.declared))
        .collect();
    assert_eq!(
        names,
        vec![
            ("backlog", true),
            ("todo", true),
            ("doing", true),
            ("done", true),
            ("review", false)
        ]
    );
    assert_eq!(
        b.problems,
        vec!["items has a column review that columns does not declare"]
    );
}

#[test]
fn an_issue_carries_what_its_card_says() {
    let (_dir, vault) = vault();
    let boards = read_boards(&vault);
    let b = board(&boards, "issues/kanban.yaml");
    let todo = issues(b, "todo");
    assert_eq!(
        todo.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
        vec!["0002", "0001"],
        "the board's order is the priority"
    );
    let first = &todo[1];
    assert_eq!(first.card.as_deref(), Some("issues/0001-first.hmd"));
    assert_eq!(first.opened.as_deref(), Some("2026-11-29"));
    assert_eq!(first.summary.as_deref(), Some("The first issue."));
    assert!(first.checks.is_empty(), "{:?}", first.checks);
    assert_eq!(first.related.len(), 2);
    assert_eq!(
        first.related[0].card.as_deref(),
        Some("proposals/TAB-0001/index.hmd")
    );
    assert_eq!(first.related[1].card, None);
}

#[test]
fn every_disagreement_is_a_check() {
    let (_dir, vault) = vault();
    let boards = read_boards(&vault);
    let b = board(&boards, "issues/kanban.yaml");

    let second = &issues(b, "todo")[0];
    assert_eq!(
        second.checks,
        vec![
            Check::NumberMismatch {
                heading: "0009".to_owned()
            },
            Check::ColumnMismatch {
                line: "doing".to_owned()
            },
            Check::DuplicateId,
        ]
    );

    let doing = issues(b, "doing");
    assert_eq!(doing[0].checks, vec![Check::MissingCard]);
    assert_eq!(doing[0].card, None);
    assert_eq!(
        doing[1].checks,
        vec![
            Check::UnquotedId,
            Check::NumberMismatch {
                heading: "0001".to_owned()
            },
            Check::ColumnMismatch {
                line: "todo".to_owned()
            },
            Check::AboveLastId { last_id: 4 },
        ]
    );

    let third = &issues(b, "done")[0];
    assert!(third.archived);
    assert_eq!(third.card.as_deref(), Some("issues/archive/0003-third.hmd"));
    assert_eq!(third.checks, vec![Check::NoColumnLine]);
}

#[test]
fn checks_serialize_with_a_kind() {
    let json = serde_json::to_value(Check::ColumnMismatch {
        line: "doing".to_owned(),
    })
    .unwrap();
    assert_eq!(
        json,
        serde_json::json!({ "kind": "column-mismatch", "line": "doing" })
    );
}
