//! The HTTP API: `/api/projects`, and the Host and Origin checks.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::net::SocketAddr;
use std::path::Path;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use tab::projects::Registry;
use tower::ServiceExt;

const ADDR: &str = "127.0.0.1:7340";

fn addr() -> SocketAddr {
    ADDR.parse().unwrap()
}

async fn get(config: &Path, uri: &str, headers: &[(&str, &str)]) -> (StatusCode, Value) {
    let mut request = Request::get(uri);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = tab::server::app(config.to_path_buf(), addr())
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&body).unwrap())
}

fn repo(vault: Option<&str>) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    if let Some(v) = vault {
        std::fs::create_dir_all(dir.path().join(v).join(".hmd")).unwrap();
    }
    dir
}

#[tokio::test]
async fn health_answers_on_the_bound_host() {
    let config = tempfile::tempdir().unwrap();
    let (status, body) = get(config.path(), "/api/health", &[("host", ADDR)]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "tab");
    assert_eq!(body["mode"], "local");
}

#[tokio::test]
async fn projects_lists_the_registry_and_sees_changes_without_restart() {
    let config = tempfile::tempdir().unwrap();
    let (status, body) = get(config.path(), "/api/projects", &[("host", ADDR)]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, serde_json::json!([]));

    let with_vault = repo(Some("doc"));
    let without = repo(None);
    let mut registry = Registry::load(config.path()).unwrap();
    registry
        .add(with_vault.path(), Some("a".parse().unwrap()))
        .unwrap();
    registry
        .add(without.path(), Some("b".parse().unwrap()))
        .unwrap();
    registry.save().unwrap();
    drop(without);

    let (status, body) = get(config.path(), "/api/projects", &[("host", ADDR)]).await;
    assert_eq!(status, StatusCode::OK);
    let root = with_vault.path().canonicalize().unwrap();
    assert_eq!(body[0]["name"], "a");
    assert_eq!(body[0]["path"], root.to_str().unwrap());
    assert_eq!(body[0]["vault"], root.join("doc").to_str().unwrap());
    assert_eq!(body[0]["status"], "ok");
    assert_eq!(body[1]["name"], "b");
    assert_eq!(body[1]["vault"], Value::Null);
    assert_eq!(body[1]["status"], "missing");
}

#[tokio::test]
async fn localhost_on_the_same_port_is_accepted() {
    let config = tempfile::tempdir().unwrap();
    let (status, _) = get(config.path(), "/api/health", &[("host", "localhost:7340")]).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn a_foreign_or_missing_host_is_refused() {
    let config = tempfile::tempdir().unwrap();
    for host in [
        "evil.example:7340",
        "localhost:9999",
        "127.0.0.1",
        "attacker.test",
    ] {
        let (status, body) = get(config.path(), "/api/projects", &[("host", host)]).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{host}");
        assert!(body["error"].is_string());
    }
    let (status, _) = get(config.path(), "/api/health", &[]).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn the_own_origin_is_accepted() {
    let config = tempfile::tempdir().unwrap();
    for origin in ["http://127.0.0.1:7340", "http://localhost:7340"] {
        let (status, _) = get(
            config.path(),
            "/api/health",
            &[("host", ADDR), ("origin", origin)],
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{origin}");
    }
}

#[tokio::test]
async fn a_cross_origin_request_is_refused() {
    let config = tempfile::tempdir().unwrap();
    for origin in [
        "http://evil.example",
        "https://127.0.0.1:7340",
        "http://localhost:5173",
        "null",
    ] {
        let (status, body) = get(
            config.path(),
            "/api/projects",
            &[("host", ADDR), ("origin", origin)],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{origin}");
        assert!(body["error"].is_string());
    }
}
