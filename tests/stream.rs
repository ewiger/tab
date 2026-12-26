//! The live streams and the event index, and the endpoints that create a
//! discussion, print the join prompt and list the summaries' waiting lists,
//! over a temporary repository built from the fixtures.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tab::server::Options;
use tower::ServiceExt;

use common::{SHELL, set_name, setup};

const ADDR: &str = "127.0.0.1:7340";

fn app(config: &Path) -> Router {
    let addr: SocketAddr = ADDR.parse().unwrap();
    tab::server::app_with(config.to_path_buf(), addr, Options::default())
}

async fn call(app: &Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", ADDR);
    let body = match body {
        Some(value) => {
            request = request.header("content-type", "application/json");
            Body::from(serde_json::to_vec(&value).unwrap())
        }
        None => Body::empty(),
    };
    let response = app
        .clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| panic!("not JSON: {}", String::from_utf8_lossy(&bytes)));
    (status, value)
}

/// An open server-sent event stream, read event by event.
struct Stream {
    body: Body,
    buffer: String,
}

impl Stream {
    async fn open(app: &Router, uri: &str) -> Self {
        let request = Request::builder()
            .uri(uri)
            .header("host", ADDR)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()["content-type"].to_str().unwrap(),
            "text/event-stream"
        );
        Self {
            body: response.into_body(),
            buffer: String::new(),
        }
    }

    /// The next event that is not a comment, as its name and its data,
    /// within `wait`; `None` when none came.
    async fn next(&mut self, wait: Duration) -> Option<(String, Value)> {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            while let Some(end) = self.buffer.find("\n\n") {
                let block: String = self.buffer.drain(..end + 2).collect();
                let mut name = None;
                let mut data = String::new();
                for line in block.lines() {
                    if let Some(n) = line.strip_prefix("event:") {
                        name = Some(n.trim().to_owned());
                    } else if let Some(d) = line.strip_prefix("data:") {
                        data.push_str(d.trim_start());
                    }
                }
                if let Some(name) = name {
                    return Some((name, serde_json::from_str(&data).unwrap()));
                }
            }
            let frame = tokio::time::timeout_at(deadline, self.body.frame())
                .await
                .ok()??
                .unwrap();
            if let Ok(data) = frame.into_data() {
                self.buffer.push_str(std::str::from_utf8(&data).unwrap());
            }
        }
    }
}

const WAIT: Duration = Duration::from_secs(8);

fn append(path: &Path, text: &str) {
    let mut file = OpenOptions::new().append(true).open(path).unwrap();
    file.write_all(text.as_bytes()).unwrap();
}

fn shell(root: &Path) -> std::path::PathBuf {
    root.join("doc/discussion").join(SHELL)
}

#[tokio::test]
async fn a_discussion_stream_sends_new_entries_and_rewrites() {
    let (config, _work, root) = setup();
    set_name(config.path(), "jo");
    let app = app(config.path());
    let uri = format!("/api/projects/p/discussions/{SHELL}/events/stream");
    let mut stream = Stream::open(&app, &uri).await;

    // Nothing old is sent.
    assert!(stream.next(Duration::from_millis(1500)).await.is_none());

    let bob = shell(&root).join("bob.hmd");
    append(
        &bob,
        "\n## 23:00 \u{2014} fixtures next\n\n**To:** Carol\n\nThe fixtures are yours.\n",
    );
    let (name, data) = stream.next(WAIT).await.expect("an entry");
    assert_eq!(name, "entry");
    assert_eq!(data["id"], format!("{SHELL}/bob/3"));
    assert_eq!(data["discussion"], SHELL);
    assert_eq!(data["subject"], "fixtures next");
    assert_eq!(data["to"], json!(["Carol"]));

    let text = fs::read_to_string(&bob).unwrap();
    fs::write(&bob, text.replace("headings first", "header lines first")).unwrap();
    let (name, data) = stream.next(WAIT).await.expect("a diagnostic");
    assert_eq!(name, "diagnostic");
    assert_eq!(data["kind"], "entry_rewritten");
    assert_eq!(data["discussion"], SHELL);
    assert_eq!(data["event"], format!("{SHELL}/bob/1"));
    assert_eq!(data["path"], "bob.hmd");

    // The server's event index keeps the rewrite for the discussion's page.
    let (status, detail) = call(
        &app,
        "GET",
        &format!("/api/projects/p/discussions/{SHELL}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let kinds: Vec<&str> = detail["diagnostics"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["kind"].as_str().unwrap())
        .collect();
    assert!(kinds.contains(&"entry_rewritten"), "{kinds:?}");
}

#[tokio::test]
async fn the_event_index_reports_a_rewrite_between_two_reads() {
    let (config, _work, root) = setup();
    let app = app(config.path());
    let uri = format!("/api/projects/p/discussions/{SHELL}");
    let (_, first) = call(&app, "GET", &uri, None).await;
    let count = first["diagnostics"].as_array().unwrap().len();

    let bob = shell(&root).join("bob.hmd");
    let text = fs::read_to_string(&bob).unwrap();
    fs::write(&bob, text.replace("Done.", "Finished.")).unwrap();
    let (_, second) = call(&app, "GET", &uri, None).await;
    let diagnostics = second["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), count + 1);
    let last = diagnostics.last().unwrap();
    assert_eq!(last["kind"], "entry_rewritten");
    assert_eq!(last["event"], format!("{SHELL}/bob/2"));

    // Reported once, and kept while the server runs.
    let (_, third) = call(&app, "GET", &uri, None).await;
    assert_eq!(third["diagnostics"].as_array().unwrap().len(), count + 1);

    // A server that starts afresh has no earlier read to compare with.
    let (_, fresh) = call(&self::app(config.path()), "GET", &uri, None).await;
    assert_eq!(fresh["diagnostics"].as_array().unwrap().len(), count);
}

#[tokio::test]
async fn a_project_stream_carries_every_discussion() {
    let (config, _work, root) = setup();
    set_name(config.path(), "jo");
    let app = app(config.path());
    let mut stream = Stream::open(&app, "/api/projects/p/events/stream").await;
    assert!(stream.next(Duration::from_millis(1200)).await.is_none());

    append(
        &shell(&root).join("feedback/jo.hmd"),
        "\n## 23:10 \u{2014} one more\n\n**To:** Alice\n**Kind:** note\n\nA note.\n",
    );
    let (name, data) = stream.next(WAIT).await.expect("an entry");
    assert_eq!(name, "entry");
    assert_eq!(data["discussion"], SHELL);
    assert_eq!(data["line"], "human");

    let (status, created) = call(
        &app,
        "POST",
        "/api/projects/p/discussions",
        Some(json!({ "slug": "live", "goal": "Watch it appear." })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let (name, data) = stream.next(WAIT).await.expect("a discussion");
    assert_eq!(name, "discussion");
    assert_eq!(data["discussion"], created["id"]);
}

#[tokio::test]
async fn a_stream_of_an_unknown_discussion_is_404() {
    let (config, _work, _root) = setup();
    let app = app(config.path());
    let (status, body) = call(
        &app,
        "GET",
        "/api/projects/p/discussions/2026-01-01-nope-01/events/stream",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(body["error"].is_string());
    let request = Request::builder()
        .uri("/api/projects/p/events/stream")
        .header("host", "evil.example:7340")
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn the_waiting_lists_come_from_the_summaries() {
    let (config, _work, _root) = setup();
    set_name(config.path(), "jo");
    let app = app(config.path());
    let expected = json!([{
        "project": "p",
        "discussion": SHELL,
        "discussion_title": "UI shell",
        "items": ["Jo: the menu depth."],
    }]);
    let (status, body) = call(&app, "GET", "/api/projects/p/waiting", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, expected);
    let (_, body) = call(&app, "GET", "/api/waiting", None).await;
    assert_eq!(body, expected);
    let (_, detail) = call(
        &app,
        "GET",
        &format!("/api/projects/p/discussions/{SHELL}"),
        None,
    )
    .await;
    assert_eq!(detail["waiting_on"], json!(["Jo: the menu depth."]));
    // The inbox keeps its shape: an array of items.
    let (_, inbox) = call(&app, "GET", "/api/projects/p/inbox", None).await;
    assert!(inbox.is_array());
}

#[tokio::test]
async fn projects_show_their_latest_entry_and_recent_sessions() {
    let (config, _work, root) = setup();
    set_name(config.path(), "jo");
    let app = app(config.path());
    let (_, projects) = call(&app, "GET", "/api/projects", None).await;
    let p = &projects[0];
    // The shell fixture's last entry carries a date of its own.
    assert_eq!(p["last_entry_at"], "2026-11-30T00:05");
    assert!(p["recent_sessions"].is_array());

    let (status, created) = call(
        &app,
        "POST",
        "/api/projects/p/discussions",
        Some(json!({ "slug": "recent", "goal": "Be recent.", "orchestrator": "alice" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let id = created["id"].as_str().unwrap().to_owned();
    let now = jiff::ZonedDateTime::now().datetime();
    fs::write(
        root.join("doc/discussion").join(&id).join("alice.hmd"),
        format!(
            "# Alice\n\n## {:02}:{:02} \u{2014} hello\n\n**To:** all\n\nHi.\n",
            now.hour(),
            now.minute()
        ),
    )
    .unwrap();
    let (_, projects) = call(&app, "GET", "/api/projects", None).await;
    // Newest first: the new discussion's entry is the latest.
    assert_eq!(
        projects[0]["recent_sessions"][0],
        json!({ "id": id, "title": "Recent", "agents": 1 })
    );
    assert_eq!(
        projects[0]["last_entry_at"],
        format!("{}T{:02}:{:02}", now.date(), now.hour(), now.minute())
    );

    let (status, removed) = call(&app, "DELETE", "/api/projects/p", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(removed["name"], "p");
    assert!(removed["waiting"].is_number());
    assert_eq!(removed["recent_sessions"][0]["id"], id.as_str());
}

#[tokio::test]
async fn a_discussion_is_created_with_the_next_counter() {
    let (config, _work, root) = setup();
    set_name(config.path(), "jo");
    let app = app(config.path());
    let body =
        json!({ "slug": "Parser plan", "goal": "Plan the parser.", "orchestrator": "Alice" });
    let (status, first) = call(
        &app,
        "POST",
        "/api/projects/p/discussions",
        Some(body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    let (_, second) = call(&app, "POST", "/api/projects/p/discussions", Some(body)).await;
    let first_id = first["id"].as_str().unwrap();
    let second_id = second["id"].as_str().unwrap();
    assert!(first_id.ends_with("-parser-plan-01"), "{first_id}");
    assert!(second_id.ends_with("-parser-plan-02"), "{second_id}");
    assert_eq!(first["folder"], format!("doc/discussion/{first_id}"));
    assert_eq!(first["title"], "Parser plan");
    assert_eq!(first["goal"], "Plan the parser.");
    let roster: Vec<(&str, &str)> = first["roster"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["name"].as_str().unwrap(), p["kind"].as_str().unwrap()))
        .collect();
    assert_eq!(roster, [("Jo", "human"), ("Alice", "agent")]);
    assert_eq!(first["diagnostics"], json!([]));
    assert_eq!(first["waiting_on"], json!([]));
    assert_eq!(first["warnings"].as_array().unwrap().len(), 1);
    let folder = root.join(first["folder"].as_str().unwrap());
    assert!(folder.join("summary.hmd").is_file());
    assert!(folder.join("feedback").is_dir());

    let (status, _) = call(
        &app,
        "POST",
        "/api/projects/p/discussions",
        Some(json!({ "slug": "x", "goal": "" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn the_join_prompt_is_served_and_writes_nothing() {
    let (config, _work, root) = setup();
    let app = app(config.path());
    let before = fs::read_dir(shell(&root)).unwrap().count();
    let (status, body) = call(
        &app,
        "GET",
        &format!("/api/projects/p/discussions/{SHELL}/join?name=dave&role=reviewer"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let prompt = body["prompt"].as_str().unwrap();
    assert!(prompt.contains("`dave`"));
    assert!(prompt.contains("reviewer"));
    assert!(prompt.contains(&format!("doc/discussion/{SHELL}/")));
    assert!(prompt.contains("Decisions come only from the human line"));
    assert_eq!(fs::read_dir(shell(&root)).unwrap().count(), before);

    let (status, _) = call(
        &app,
        "GET",
        &format!("/api/projects/p/discussions/{SHELL}/join?name=jo&role=reviewer"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}
