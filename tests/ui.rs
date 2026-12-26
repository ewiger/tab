//! The web UI served from `/`, next to the API under `/api`.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::net::SocketAddr;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use tab::server::Options;
use tab::ui::{PLACEHOLDER, Ui};
use tower::ServiceExt;

const ADDR: &str = "127.0.0.1:7340";

const BUILT: &[(&str, &[u8])] = &[
    ("index.html", b"<!doctype html><title>Tab</title>"),
    ("assets/index-abc123.js", b"export const x = 1;"),
    ("assets/index-abc123.css", b"body { margin: 0 }"),
    (
        "favicon.svg",
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
    ),
];

struct Answer {
    status: StatusCode,
    content_type: String,
    body: Vec<u8>,
}

async fn call(ui: Ui, method: &str, uri: &str, headers: &[(&str, &str)]) -> Answer {
    let config = tempfile::tempdir().unwrap();
    let addr: SocketAddr = ADDR.parse().unwrap();
    let mut request = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response =
        tab::server::app_with_ui(config.path().to_path_buf(), addr, Options::default(), ui)
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
    let status = response.status();
    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .map(|v| v.to_str().unwrap().to_owned())
        .unwrap_or_default();
    let body = response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec();
    Answer {
        status,
        content_type,
        body,
    }
}

async fn get(ui: Ui, uri: &str) -> Answer {
    call(ui, "GET", uri, &[("host", ADDR)]).await
}

#[tokio::test]
async fn an_embedded_asset_is_served_with_its_content_type() {
    let ui = Ui::new(BUILT);
    for (uri, content_type, body) in [
        (
            "/assets/index-abc123.js",
            "text/javascript; charset=utf-8",
            BUILT[1].1,
        ),
        (
            "/assets/index-abc123.css",
            "text/css; charset=utf-8",
            BUILT[2].1,
        ),
        ("/favicon.svg", "image/svg+xml", BUILT[3].1),
        ("/", "text/html; charset=utf-8", BUILT[0].1),
        ("/index.html", "text/html; charset=utf-8", BUILT[0].1),
    ] {
        let answer = get(ui, uri).await;
        assert_eq!(answer.status, StatusCode::OK, "{uri}");
        assert_eq!(answer.content_type, content_type, "{uri}");
        assert_eq!(answer.body, body, "{uri}");
    }
}

#[tokio::test]
async fn unknown_paths_outside_the_api_get_the_index() {
    let ui = Ui::new(BUILT);
    for uri in ["/p/tab/inbox", "/nowhere", "/assets/gone.js?v=1"] {
        let answer = get(ui, uri).await;
        assert_eq!(answer.status, StatusCode::OK, "{uri}");
        assert_eq!(answer.content_type, "text/html; charset=utf-8");
        assert_eq!(answer.body, BUILT[0].1, "{uri}");
    }
}

#[tokio::test]
async fn an_unknown_api_path_stays_a_json_404() {
    let ui = Ui::new(BUILT);
    for uri in ["/api/nope", "/api", "/api/projects/p/nothing/here"] {
        let answer = get(ui, uri).await;
        assert_eq!(answer.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(answer.content_type, "application/json", "{uri}");
        let body: serde_json::Value = serde_json::from_slice(&answer.body).unwrap();
        assert!(body["error"].is_string(), "{uri}");
    }
}

#[tokio::test]
async fn without_the_ui_the_placeholder_is_served() {
    let ui = Ui::new(&[]);
    for uri in ["/", "/p/tab/inbox"] {
        let answer = get(ui, uri).await;
        assert_eq!(answer.status, StatusCode::OK);
        assert_eq!(answer.content_type, "text/html; charset=utf-8");
        assert_eq!(answer.body, PLACEHOLDER.as_bytes());
    }
}

#[tokio::test]
async fn the_binary_serves_html_from_the_root_either_way() {
    // The real or the placeholder page, depending on whether `ui/dist` was
    // built when the crate was compiled.
    let answer = get(Ui::embedded(), "/").await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.content_type, "text/html; charset=utf-8");
    if !Ui::embedded().is_built() {
        assert_eq!(answer.body, PLACEHOLDER.as_bytes());
    }
}

#[tokio::test]
async fn the_host_and_origin_checks_cover_the_ui() {
    let ui = Ui::new(BUILT);
    let foreign = call(ui, "GET", "/", &[("host", "evil.example:7340")]).await;
    assert_eq!(foreign.status, StatusCode::FORBIDDEN);
    let missing = call(ui, "GET", "/assets/index-abc123.js", &[]).await;
    assert_eq!(missing.status, StatusCode::FORBIDDEN);
    let cross = call(
        ui,
        "GET",
        "/",
        &[("host", ADDR), ("origin", "http://evil.example")],
    )
    .await;
    assert_eq!(cross.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn the_ui_answers_only_reads() {
    let ui = Ui::new(BUILT);
    let answer = call(ui, "POST", "/", &[("host", ADDR)]).await;
    assert_eq!(answer.status, StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(answer.content_type, "application/json");
}
