//! Boards' endpoint: the project's `kanban.yaml` boards, read from its
//! vault, and nothing written.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::path::Path;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tab::server::Options;
use tower::ServiceExt;

use common::setup;

const ADDR: &str = "127.0.0.1:7340";

async fn send(config: &Path, method: &str, uri: &str) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", ADDR)
        .body(Body::empty())
        .unwrap();
    let app = tab::server::app_with(
        config.to_path_buf(),
        ADDR.parse().unwrap(),
        Options::default(),
    );
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

const BOARD: &str = r#"board:
  title: "doc/issues/ Kanban board"
  description: "The index of doc/issues/."
  columns: [
    { name: "todo", description: "Ready." },
    { name: "doing", description: "In progress." }
  ]
  last_id: 2
  items:
    todo:
      - id: "0001"
        title: "First"
        file: "0001-first.hmd"
    doing:
      - id: "0002"
        title: "Second"
        file: "0002-second.hmd"
"#;

#[tokio::test]
async fn a_project_with_no_board_answers_none() {
    let (config, _work, _root) = setup();
    let (status, body) = send(config.path(), "GET", "/api/projects/p/boards").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!([]));
}

#[tokio::test]
async fn the_board_is_read_from_the_files_and_left_as_it_is() {
    let (config, _work, root) = setup();
    let issues = root.join("doc/issues");
    fs::create_dir_all(&issues).unwrap();
    fs::write(issues.join("kanban.yaml"), BOARD).unwrap();
    fs::write(
        issues.join("0001-first.hmd"),
        "# 0001 — First\n\n**Column**: todo\n\n## What\n\nThe first.\n",
    )
    .unwrap();
    fs::write(
        issues.join("0002-second.hmd"),
        "# 0002 — Second\n\n**Column**: todo\n\n## What\n\nMoved on the board only.\n",
    )
    .unwrap();

    let (status, body) = send(config.path(), "GET", "/api/projects/p/boards").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let board = &body[0];
    assert_eq!(board["path"], "issues/kanban.yaml");
    assert_eq!(board["columns"][0]["name"], "todo");
    assert_eq!(board["columns"][0]["issues"][0]["id"], "0001");
    assert_eq!(
        board["columns"][0]["issues"][0]["card"],
        "issues/0001-first.hmd"
    );
    assert_eq!(board["columns"][0]["issues"][0]["checks"], json!([]));
    assert_eq!(
        board["columns"][1]["issues"][0]["checks"],
        json!([{ "kind": "column-mismatch", "line": "todo" }])
    );
    assert_eq!(
        fs::read_to_string(issues.join("kanban.yaml")).unwrap(),
        BOARD
    );
}

#[tokio::test]
async fn boards_take_no_writes() {
    let (config, _work, _root) = setup();
    let (status, _) = send(config.path(), "POST", "/api/projects/p/boards").await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn an_unknown_project_is_not_found() {
    let (config, _work, _root) = setup();
    let (status, _) = send(config.path(), "GET", "/api/projects/nope/boards").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
