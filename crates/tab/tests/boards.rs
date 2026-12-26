//! Boards' endpoint: the project's boards, read from the issue cards of its
//! vault, and an issue moved in its card.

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
    send_body(config, method, uri, Body::empty()).await
}

async fn send_body(config: &Path, method: &str, uri: &str, body: Body) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", ADDR)
        .body(body)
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

fn card(id: &str, column: &str, priority: u64) -> String {
    format!(
        "---\ntype: TabKanbanCard\ncolumn: {column}\npriority: {priority}\nopened: 2026-12-26\n---\n# {id} — Issue\n\n## What\n\nThe work.\n"
    )
}

#[tokio::test]
async fn a_project_with_no_board_answers_none() {
    let (config, _work, _root) = setup();
    let (status, body) = send(config.path(), "GET", "/api/projects/p/boards").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!([]));
}

#[tokio::test]
async fn the_board_is_read_from_the_cards_and_leaves_them_as_they_are() {
    let (config, _work, root) = setup();
    let issues = root.join("doc/issues");
    fs::create_dir_all(&issues).unwrap();
    fs::write(issues.join("0001-first.hmd"), card("0001", "todo", 1)).unwrap();
    fs::write(issues.join("0002-second.hmd"), card("0002", "todo", 0)).unwrap();

    let (status, body) = send(config.path(), "GET", "/api/projects/p/boards").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let board = &body[0];
    assert_eq!(board["path"], "issues");
    let todo = &board["columns"][1];
    assert_eq!(todo["name"], "todo");
    assert_eq!(todo["issues"][1]["id"], "0001");
    assert_eq!(todo["issues"][1]["card"], "issues/0001-first.hmd");
    assert_eq!(todo["issues"][1]["checks"], json!([]));
    assert_eq!(todo["issues"][0]["checks"][0]["kind"], "broken-type");
    assert_eq!(
        fs::read_to_string(issues.join("0001-first.hmd")).unwrap(),
        card("0001", "todo", 1)
    );
}

#[tokio::test]
async fn the_boards_themselves_take_no_writes() {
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

#[tokio::test]
async fn an_issue_moves_in_its_card() {
    let (config, _work, root) = setup();
    let issues = root.join("doc/issues");
    fs::create_dir_all(&issues).unwrap();
    fs::write(issues.join("0001-first.hmd"), card("0001", "todo", 1)).unwrap();
    fs::write(issues.join("0002-second.hmd"), card("0002", "doing", 1)).unwrap();
    let uri = "/api/projects/p/boards/moves";
    let request = json!({
        "board": "issues", "issue": "0001",
        "from": "todo", "to": "doing", "before": "0002",
    });

    let (status, body) =
        send_body(config.path(), "POST", uri, Body::from(request.to_string())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["columns"][1]["issues"], json!([]));
    assert_eq!(body["columns"][2]["issues"][0]["id"], "0001");
    assert_eq!(
        fs::read_to_string(issues.join("0001-first.hmd")).unwrap(),
        card("0001", "doing", 1)
    );

    // The same move again finds the issue gone from where it was seen.
    let (status, body) =
        send_body(config.path(), "POST", uri, Body::from(request.to_string())).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");

    let (status, _) = send_body(config.path(), "POST", uri, Body::from("{}")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}
