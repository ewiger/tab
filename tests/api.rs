//! The per-project API: settings, projects, discussions, events, the inbox,
//! feedback and cards, over a temporary repository built from the fixtures.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::net::SocketAddr;
use std::path::Path;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tab::server::Options;
use tower::ServiceExt;

use common::{SHELL, register, repo, set_name, setup};

const ADDR: &str = "127.0.0.1:7340";

fn addr() -> SocketAddr {
    ADDR.parse().unwrap()
}

struct Call<'a> {
    method: &'a str,
    uri: &'a str,
    body: Vec<u8>,
    headers: Vec<(&'a str, &'a str)>,
    dev: bool,
}

impl<'a> Call<'a> {
    fn new(method: &'a str, uri: &'a str) -> Self {
        Self {
            method,
            uri,
            body: Vec::new(),
            headers: vec![("host", ADDR)],
            dev: false,
        }
    }

    fn json(mut self, value: &Value) -> Self {
        self.body = serde_json::to_vec(value).unwrap();
        self.headers.push(("content-type", "application/json"));
        self
    }

    fn text(mut self, text: &str) -> Self {
        self.body = text.as_bytes().to_vec();
        self
    }

    fn header(mut self, name: &'a str, value: &'a str) -> Self {
        self.headers.push((name, value));
        self
    }

    fn dev(mut self) -> Self {
        self.dev = true;
        self
    }

    async fn send(self, config: &Path) -> (StatusCode, Value) {
        let mut request = Request::builder().method(self.method).uri(self.uri);
        for (name, value) in &self.headers {
            request = request.header(*name, *value);
        }
        let app = tab::server::app_with(config.to_path_buf(), addr(), Options { dev: self.dev });
        let response = app
            .oneshot(request.body(Body::from(self.body)).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let value = serde_json::from_slice(&body)
            .unwrap_or_else(|_| panic!("not JSON: {}", String::from_utf8_lossy(&body)));
        (status, value)
    }
}

async fn get(config: &Path, uri: &str) -> (StatusCode, Value) {
    Call::new("GET", uri).send(config).await
}

fn ids(items: &Value) -> Vec<String> {
    items
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_str().unwrap().to_owned())
        .collect()
}

fn shell_event(n: &str) -> String {
    format!("{SHELL}/{n}")
}

#[tokio::test]
async fn settings_show_the_name_or_null() {
    let config = tempfile::tempdir().unwrap();
    let (status, body) = get(config.path(), "/api/settings").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "name": null }));
    set_name(config.path(), "jo");
    let (_, body) = get(config.path(), "/api/settings").await;
    assert_eq!(body, json!({ "name": "jo" }));
}

#[tokio::test]
async fn settings_put_sets_a_valid_name() {
    let config = tempfile::tempdir().unwrap();
    let (status, body) = Call::new("PUT", "/api/settings")
        .json(&json!({ "name": "jo" }))
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "name": "jo" }));
    let (_, body) = get(config.path(), "/api/settings").await;
    assert_eq!(body, json!({ "name": "jo" }));
    let saved = tab::settings::Settings::load(config.path()).unwrap();
    assert_eq!(saved.name.unwrap().as_str(), "jo");

    for bad in [
        json!({ "name": "all" }),
        json!({ "name": "Jo" }),
        json!({ "name": "../jo" }),
        json!({ "name": "" }),
        json!({ "name": null }),
        json!({}),
        json!({ "name": "kim", "extra": 1 }),
    ] {
        let (status, body) = Call::new("PUT", "/api/settings")
            .json(&bad)
            .send(config.path())
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        assert!(body["error"].is_string(), "{bad}");
    }
    let (_, body) = get(config.path(), "/api/settings").await;
    assert_eq!(
        body,
        json!({ "name": "jo" }),
        "a refused write changes nothing"
    );
}

#[tokio::test]
async fn settings_put_is_refused_from_another_origin_or_host() {
    let config = tempfile::tempdir().unwrap();
    let (status, _) = Call::new("PUT", "/api/settings")
        .json(&json!({ "name": "eve" }))
        .header("origin", "http://evil.example")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let mut call = Call::new("PUT", "/api/settings").json(&json!({ "name": "eve" }));
    call.headers.retain(|(n, _)| *n != "host");
    let (status, _) = call
        .header("host", "evil.example:7340")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (_, body) = get(config.path(), "/api/settings").await;
    assert_eq!(body, json!({ "name": null }));
}

#[tokio::test]
async fn projects_count_what_waits_on_the_person() {
    let (config, _work, _root) = setup();
    let (status, body) = get(config.path(), "/api/projects").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body[0]["name"], "p");
    assert_eq!(body[0]["waiting"], Value::Null, "no name, no count");

    set_name(config.path(), "jo");
    let (_, body) = get(config.path(), "/api/projects").await;
    let (_, inbox) = get(config.path(), "/api/projects/p/inbox").await;
    let waiting = body[0]["waiting"].as_u64().unwrap();
    assert!(waiting >= 3);
    assert_eq!(waiting, inbox.as_array().unwrap().len() as u64);
}

#[tokio::test]
async fn an_unknown_project_is_404_everywhere() {
    let (config, _work, _root) = setup();
    set_name(config.path(), "jo");
    for uri in [
        "/api/projects/nope/discussions".to_owned(),
        format!("/api/projects/nope/discussions/{SHELL}"),
        format!("/api/projects/nope/discussions/{SHELL}/events"),
        "/api/projects/nope/inbox".to_owned(),
        "/api/projects/nope/cards".to_owned(),
        "/api/projects/nope/cards/alpha.hmd".to_owned(),
    ] {
        let (status, body) = get(config.path(), &uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        assert!(body["error"].as_str().unwrap().contains("nope"), "{uri}");
    }
    let (status, body) = Call::new("DELETE", "/api/projects/nope")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(body["error"].is_string());
    let (status, body) = get(config.path(), "/api/no/such/endpoint").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(body["error"].is_string());
}

#[tokio::test]
async fn discussions_are_listed_newest_first() {
    let (config, _work, _root) = setup();
    set_name(config.path(), "jo");
    let (status, body) = get(config.path(), "/api/projects/p/discussions").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        ids(&body),
        [
            SHELL,
            "2026-11-28-malformed-01",
            "2026-11-27-no-note-01",
            "2026-10-02-release-plan-01"
        ]
    );
    let shell = &body[0];
    assert_eq!(shell["title"], "UI shell");
    assert_eq!(
        shell["goal"],
        "Build the first shell of the web UI: the menu, the session view and the inbox."
    );
    assert_eq!(shell["participants"].as_array().unwrap().len(), 4);
    assert_eq!(shell["participants"][0]["name"], "Alice");
    assert_eq!(shell["last_entry_at"], "2026-11-30T00:05");
    assert_eq!(shell["waiting"], 3);
    assert_eq!(shell["layout"], "current");
    assert_eq!(body[3]["layout"], "legacy");
}

#[tokio::test]
async fn one_discussion_with_its_documents() {
    let (config, _work, _root) = setup();
    let (status, body) = get(
        config.path(),
        &format!("/api/projects/p/discussions/{SHELL}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["id"], SHELL);
    assert_eq!(body["roster"].as_array().unwrap().len(), 4);
    assert!(body["summary"].as_str().unwrap().contains("### Waiting on"));
    assert!(body["plan"].as_str().unwrap().contains("- [x] the parser"));
    assert!(body["diagnostics"].is_array());
    assert_eq!(body["waiting"], Value::Null);

    let (status, body) = get(
        config.path(),
        "/api/projects/p/discussions/2026-11-28-malformed-01",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!body["diagnostics"].as_array().unwrap().is_empty());

    for missing in ["2026-01-01-nothing-01", "2026-11-29-ui", "notes"] {
        let (status, body) = get(
            config.path(),
            &format!("/api/projects/p/discussions/{missing}"),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{missing}");
        assert!(body["error"].is_string());
    }
}

#[tokio::test]
async fn events_by_line() {
    let (config, _work, _root) = setup();
    let base = format!("/api/projects/p/discussions/{SHELL}/events");
    let (status, all) = get(config.path(), &base).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(all.as_array().unwrap().len(), 14);

    let (_, human) = get(config.path(), &format!("{base}?line=human")).await;
    let human = human.as_array().unwrap();
    assert_eq!(human.len(), 5);
    assert!(
        human
            .iter()
            .all(|e| e["line"] == "human" && e["author"] == "jo")
    );
    assert_eq!(human[1]["kind"], "decision");
    assert_eq!(human[1]["re"], shell_event("alice/2"));

    let (_, agent) = get(config.path(), &format!("{base}?line=agent")).await;
    assert_eq!(agent.as_array().unwrap().len(), 9);

    let (status, body) = get(config.path(), &format!("{base}?line=robot")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap().contains("robot"));
}

#[tokio::test]
async fn the_inbox_holds_what_is_addressed_and_unanswered() {
    let (config, work, _root) = setup();
    let (status, body) = get(config.path(), "/api/projects/p/inbox").await;
    assert_eq!(status, StatusCode::CONFLICT, "no name set");
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("tab settings set name")
    );
    let (status, _) = get(config.path(), "/api/inbox").await;
    assert_eq!(status, StatusCode::CONFLICT);

    set_name(config.path(), "jo");
    let (status, body) = get(config.path(), "/api/projects/p/inbox").await;
    assert_eq!(status, StatusCode::OK);
    let shell: Vec<&Value> = body
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["discussion"] == SHELL)
        .collect();
    let shell_ids: Vec<&str> = shell.iter().map(|e| e["id"].as_str().unwrap()).collect();
    // Newest first: Alice's wrap-up to Jo, Bob's report to Alice and Jo,
    // and Alice's kick-off to all. Alice 22:31 and 23:10 are answered.
    assert_eq!(
        shell_ids,
        [
            shell_event("alice/4"),
            shell_event("bob/2"),
            shell_event("alice/1")
        ]
    );
    assert!(
        shell
            .iter()
            .all(|e| e["line"] == "agent" && e["project"] == "p")
    );
    assert_eq!(shell[0]["discussion_title"], "UI shell");
    assert_eq!(shell[2]["to"], json!(["all"]));

    let other = repo(work.path(), "other");
    register(config.path(), &other, "q");
    let (status, all) = get(config.path(), "/api/inbox").await;
    assert_eq!(status, StatusCode::OK);
    let all = all.as_array().unwrap();
    assert_eq!(all.len(), body.as_array().unwrap().len() * 2);
    assert!(all.iter().any(|e| e["project"] == "p"));
    assert!(all.iter().any(|e| e["project"] == "q"));
}

fn feedback_uri(discussion: &str) -> String {
    format!("/api/projects/p/discussions/{discussion}/feedback")
}

#[tokio::test]
async fn feedback_appends_one_entry_read_back_on_the_human_line() {
    let (config, _work, root) = setup();
    set_name(config.path(), "jo");
    let folder = root.join("doc/discussion").join(SHELL);
    let before = tab::discussion::load_discussion(&folder).unwrap();
    let file_before = std::fs::read_to_string(folder.join("feedback/jo.hmd")).unwrap();

    let (status, event) = Call::new("POST", &feedback_uri(SHELL))
        .json(&json!({
            "to": ["Alice"],
            "re": shell_event("alice/1"),
            "kind": "decision",
            "subject": "start with the parser",
            "body": "Bob starts.\n\nCarol follows.\n",
        }))
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::CREATED, "{event}");
    assert_eq!(event["id"], shell_event("jo/6"));
    assert_eq!(event["line"], "human");
    assert_eq!(event["author"], "jo");
    assert_eq!(event["kind"], "decision");
    assert_eq!(event["re"], shell_event("alice/1"));
    assert_eq!(event["re_text"], "Alice 22:05");
    assert_eq!(event["to"], json!(["Alice"]));
    assert_eq!(event["subject"], "start with the parser");
    assert_eq!(event["body"], "Bob starts.\n\nCarol follows.");

    // One entry, appended: the old text is kept as it was.
    let file_after = std::fs::read_to_string(folder.join("feedback/jo.hmd")).unwrap();
    let added = file_after.strip_prefix(&file_before).unwrap();
    assert_eq!(
        added.matches("\n## ").count() + usize::from(added.starts_with("## ")),
        1
    );
    assert!(added.contains("\u{2014} start with the parser\n\n**To:** Alice\n**Re:** Alice 22:05\n**Kind:** decision\n\nBob starts.\n\nCarol follows.\n"));

    // The discussion reader reads it back with nothing new to report.
    let after = tab::discussion::load_discussion(&folder).unwrap();
    assert_eq!(after.events.len(), before.events.len() + 1);
    assert_eq!(after.diagnostics, before.diagnostics);
    let read: Value = serde_json::to_value(
        after
            .event(&serde_json::from_value(json!(shell_event("jo/6"))).unwrap())
            .unwrap(),
    )
    .unwrap();
    assert_eq!(read, event);

    // The kick-off is answered, so it leaves the inbox.
    let (_, inbox) = get(config.path(), "/api/projects/p/inbox").await;
    assert!(!ids(&inbox).contains(&shell_event("alice/1")));
}

#[tokio::test]
async fn feedback_creates_the_file_with_a_preamble_and_defaults_to_a_note() {
    let (config, _work, root) = setup();
    set_name(config.path(), "kim");
    let (status, event) = Call::new("POST", &feedback_uri(SHELL))
        .json(&json!({ "to": ["all"], "subject": "hello" }))
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::CREATED, "{event}");
    assert_eq!(event["id"], shell_event("kim/1"));
    assert_eq!(event["kind"], "note");
    assert_eq!(event["re"], Value::Null);
    let text = std::fs::read_to_string(
        root.join("doc/discussion")
            .join(SHELL)
            .join("feedback/kim.hmd"),
    )
    .unwrap();
    assert!(text.starts_with("# kim\n\n## "), "{text}");
    assert!(
        text.ends_with("\u{2014} hello\n\n**To:** all\n**Kind:** note\n"),
        "{text}"
    );

    // A discussion without feedback/ gets the folder.
    let no_note = root.join("doc/discussion/2026-11-27-no-note-01");
    assert!(!no_note.join("feedback").exists());
    let (status, _) = Call::new("POST", &feedback_uri("2026-11-27-no-note-01"))
        .json(&json!({ "to": ["frank"], "subject": "seen" }))
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(no_note.join("feedback/kim.hmd").is_file());
}

#[tokio::test]
async fn feedback_refusals() {
    let (config, _work, root) = setup();
    let file = root
        .join("doc/discussion")
        .join(SHELL)
        .join("feedback/jo.hmd");
    let original = std::fs::read_to_string(&file).unwrap();
    let ok = json!({ "to": ["Alice"], "subject": "x" });

    let (status, body) = Call::new("POST", &feedback_uri(SHELL))
        .json(&ok)
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "no name set");
    assert!(body["error"].as_str().unwrap().contains("name"));

    set_name(config.path(), "jo");
    let cases = [
        (
            json!({ "to": ["Alice"], "subject": "x", "author": "alice" }),
            StatusCode::FORBIDDEN,
        ),
        (json!({ "to": [], "subject": "x" }), StatusCode::BAD_REQUEST),
        (
            json!({ "to": ["Alice"], "subject": "" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "to": ["Alice"], "subject": "a\nb" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "to": ["Alice"], "subject": "x", "kind": "veto" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "to": ["Alice"], "subject": "x", "re": "nope/alice/1" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "to": ["Alice"], "subject": "x", "body": "a\n## 10:00 \u{2014} b\n" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "to": ["Alice"], "subject": "x", "body": "**Re:** Bob 22:10\n" }),
            StatusCode::BAD_REQUEST,
        ),
        // Carol wrote two entries at 22:50: neither can be named by time.
        (
            json!({ "to": ["Carol"], "subject": "x", "re": shell_event("carol/2") }),
            StatusCode::CONFLICT,
        ),
    ];
    for (request, expected) in cases {
        let (status, body) = Call::new("POST", &feedback_uri(SHELL))
            .json(&request)
            .send(config.path())
            .await;
        assert_eq!(status, expected, "{request}");
        assert!(body["error"].is_string(), "{request}");
    }
    let (status, body) = Call::new("POST", &feedback_uri(SHELL))
        .text("not json")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].is_string());
    let (status, _) = Call::new("POST", &feedback_uri("../../etc"))
        .json(&ok)
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = Call::new("POST", &feedback_uri("2026-10-02-release-plan-01"))
        .json(&ok)
        .send(config.path())
        .await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "the older layout has no human line"
    );

    assert_eq!(std::fs::read_to_string(&file).unwrap(), original);
}

#[tokio::test]
async fn cards_are_listed_read_and_saved() {
    let (config, _work, root) = setup();
    let (status, body) = get(config.path(), "/api/projects/p/cards").await;
    assert_eq!(status, StatusCode::OK);
    let paths: Vec<&str> = body
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["path"].as_str().unwrap())
        .collect();
    assert!(paths.contains(&"alpha.hmd") && paths.contains(&"guides/beta.hmd"));
    assert!(!paths.iter().any(|p| p.starts_with("discussion/")));

    let (status, alpha) = get(config.path(), "/api/projects/p/cards/alpha.hmd").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(alpha["title"], "Alpha, the first card");
    assert!(
        alpha["source"]
            .as_str()
            .unwrap()
            .contains("Alpha points at")
    );
    assert_eq!(alpha["references"][0]["target"]["kind"], "card");
    assert_eq!(alpha["references"][0]["target"]["path"], "guides/beta.hmd");
    let sources: Vec<&str> = alpha["backlinks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["source"].as_str().unwrap())
        .collect();
    assert!(sources.contains(&"guides/beta.hmd") && sources.contains(&"index.hmd"));

    let (status, index) = get(config.path(), "/api/projects/p/cards/index.hmd").await;
    assert_eq!(status, StatusCode::OK);
    let kinds: Vec<&str> = index["references"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["target"]["kind"].as_str().unwrap())
        .collect();
    assert!(kinds.contains(&"no-card") && kinds.contains(&"ambiguous"));

    let (status, _) = get(config.path(), "/api/projects/p/cards/nope.hmd").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, saved) = Call::new("PUT", "/api/projects/p/cards/guides/gamma.hmd")
        .text("# Gamma\n\nSee [[alpha]].\n")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["path"], "guides/gamma.hmd");
    assert_eq!(saved["title"], "Gamma");
    assert_eq!(
        std::fs::read_to_string(root.join("doc/guides/gamma.hmd")).unwrap(),
        "# Gamma\n\nSee [[alpha]].\n"
    );
    let (_, alpha) = get(config.path(), "/api/projects/p/cards/alpha.hmd").await;
    assert!(
        alpha["backlinks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["source"] == "guides/gamma.hmd")
    );
}

#[tokio::test]
async fn the_text_of_every_card_is_served_at_once() {
    let (config, _work, root) = setup();
    let (status, body) = get(config.path(), "/api/projects/p/sources").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["autodiscovery"], true);
    assert_eq!(body["mode"], "both");
    let cards = body["cards"].as_array().unwrap();
    let alpha = cards.iter().find(|c| c["path"] == "alpha.hmd").unwrap();
    assert_eq!(
        alpha["source"].as_str().unwrap(),
        std::fs::read_to_string(root.join("doc/alpha.hmd")).unwrap()
    );
    let (_, list) = get(config.path(), "/api/projects/p/cards").await;
    assert_eq!(cards.len(), list.as_array().unwrap().len());
    assert!(
        !cards
            .iter()
            .any(|c| c["path"].as_str().unwrap().starts_with("discussion/"))
    );
}

#[tokio::test]
async fn a_save_that_names_a_revision_is_refused_over_a_changed_card() {
    let (config, _work, root) = setup();
    let file = root.join("doc/alpha.hmd");
    std::fs::write(&file, "one\n").unwrap();
    // The SHA-256 of "one\n".
    let revision = "2c8b08da5ce60398e1f19af0e5dccc744df274b826abe585eaba68c525434806";
    let save = |text: &str| {
        Call::new("PUT", "/api/projects/p/cards/alpha.hmd")
            .header("if-match", revision)
            .text(text)
    };
    let (status, body) = save("two\n").send(config.path()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = save("three\n").send(config.path()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["reason"], "changed");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "two\n");
}

async fn run_cell(config: &std::path::Path, source: &str) -> (StatusCode, serde_json::Value) {
    Call::new("POST", "/api/projects/p/runs")
        .json(&serde_json::json!({ "path": "alpha.hmd", "source": source }))
        .send(config)
        .await
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn a_cell_runs_and_reaches_nothing_but_the_project() {
    let (config, work, root) = setup();
    let before = std::fs::read_to_string(root.join("doc/alpha.hmd")).unwrap();
    let cell = |code: &str| format!("# A\n\n```hql#eval\n{code}\n```\n");
    let (status, body) = run_cell(config.path(), &cell("1 + 2")).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["cells"][0]["status"], "ok", "{body}");
    assert_eq!(body["cells"][0]["markdown"], "3");

    let work = work.path().canonicalize().unwrap();
    std::fs::write(work.join("secret.txt"), "secret\n").unwrap();
    std::fs::write(root.join("doc/.env"), "secret\n").unwrap();
    std::fs::write(root.join("doc/open.txt"), "open\n").unwrap();
    let read = |path: std::path::PathBuf| {
        cell(&format!(
            "source(file({:?}), Lines) | List",
            path.display().to_string()
        ))
    };
    let (_, body) = run_cell(
        config.path(),
        &read(root.canonicalize().unwrap().join("doc/open.txt")),
    )
    .await;
    assert_eq!(body["cells"][0]["status"], "ok", "{body}");
    for path in [
        work.join("secret.txt"),
        root.canonicalize().unwrap().join("doc/.env"),
    ] {
        let (_, body) = run_cell(config.path(), &read(path)).await;
        assert_eq!(body["cells"][0]["status"], "error", "{body}");
    }
    let written = root.canonicalize().unwrap().join("written.txt");
    let (_, body) = run_cell(
        config.path(),
        &cell(&format!(
            "[\"a\"] | target(file({:?}), Lines)",
            written.display().to_string()
        )),
    )
    .await;
    assert_eq!(body["cells"][0]["status"], "error", "{body}");
    assert!(!written.exists());
    let (_, body) = run_cell(
        config.path(),
        &cell("from io.process import *\nrun(command(\"/bin/echo\", [\"hi\"]))"),
    )
    .await;
    assert!(!body.to_string().contains("ok(Output"), "{body}");
    assert_eq!(
        std::fs::read_to_string(root.join("doc/alpha.hmd")).unwrap(),
        before
    );
}

#[cfg(not(target_os = "macos"))]
#[tokio::test]
async fn no_cell_runs_without_a_sandbox() {
    let (config, _work, _root) = setup();
    let (status, _) = run_cell(config.path(), "```hql#eval\n1\n```\n").await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn a_run_names_a_card_of_the_vault_and_a_cell_by_its_name() {
    let (config, _work, _root) = setup();
    for body in [
        serde_json::json!({ "path": "../outside.hmd", "source": "" }),
        serde_json::json!({ "path": "nope.hmd", "source": "" }),
        serde_json::json!({ "path": "alpha.hmd", "source": "", "cell": "--write=x" }),
    ] {
        let (status, answer) = Call::new("POST", "/api/projects/p/runs")
            .json(&body)
            .send(config.path())
            .await;
        assert!(status.is_client_error(), "{answer}");
    }
}

#[tokio::test]
async fn card_writes_outside_the_vault_or_into_discussions_are_refused() {
    let (config, work, root) = setup();
    let cases = [
        ("../x.hmd", StatusCode::FORBIDDEN, "parent-component"),
        ("%2E%2E/x.hmd", StatusCode::FORBIDDEN, "parent-component"),
        (
            "guides/..%2F..%2Fx.hmd",
            StatusCode::FORBIDDEN,
            "parent-component",
        ),
        (
            "discussion/2026-11-29-ui-shell-01/alice.hmd",
            StatusCode::FORBIDDEN,
            "discussion",
        ),
        ("discussion/x.hmd", StatusCode::FORBIDDEN, "discussion"),
        (".hmd/x.hmd", StatusCode::FORBIDDEN, "hidden"),
        ("x.txt", StatusCode::BAD_REQUEST, "not-a-card-extension"),
        ("nowhere/x.hmd", StatusCode::BAD_REQUEST, "no-directory"),
    ];
    for (path, expected, reason) in cases {
        let uri = format!("/api/projects/p/cards/{path}");
        let (status, body) = Call::new("PUT", &uri)
            .text("# pwned\n")
            .send(config.path())
            .await;
        assert_eq!(status, expected, "{path}: {body}");
        assert_eq!(body["reason"], reason, "{path}");
        assert!(body["error"].is_string());
    }
    assert!(!work.path().join("x.hmd").exists());
    assert!(!root.join("x.hmd").exists());
    assert!(!root.join("doc/discussion/x.hmd").exists());
    let alice =
        std::fs::read_to_string(root.join("doc/discussion").join(SHELL).join("alice.hmd")).unwrap();
    assert!(alice.starts_with("# Alice"));
}

#[tokio::test]
async fn the_development_origin_is_allowed_only_with_dev() {
    let (config, _work, _root) = setup();
    for origin in ["http://localhost:5173", "http://127.0.0.1:5173"] {
        let (status, _) = Call::new("GET", "/api/projects")
            .header("origin", origin)
            .send(config.path())
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{origin} without --dev");
        let (status, _) = Call::new("PUT", "/api/projects/p/cards/alpha.hmd")
            .text("# Alpha\n")
            .header("origin", origin)
            .send(config.path())
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{origin} without --dev");

        let (status, _) = Call::new("GET", "/api/projects")
            .header("origin", origin)
            .dev()
            .send(config.path())
            .await;
        assert_eq!(status, StatusCode::OK, "{origin} with --dev");
        let (status, _) = Call::new("PUT", "/api/projects/p/cards/alpha.hmd")
            .text("# Alpha\n")
            .header("origin", origin)
            .dev()
            .send(config.path())
            .await;
        assert_eq!(status, StatusCode::OK, "{origin} with --dev");
    }
    // --dev opens the Vite origins only.
    let (status, _) = Call::new("GET", "/api/projects")
        .header("origin", "http://evil.example")
        .dev()
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = Call::new("GET", "/api/projects")
        .header("origin", "http://localhost:5174")
        .dev()
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn projects_are_added_and_removed_over_the_api() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = repo(work.path(), "hub");

    let (status, project) = Call::new("POST", "/api/projects")
        .json(&json!({ "path": root.join("src") }))
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::CREATED, "{project}");
    assert_eq!(project["name"], "hub");
    assert_eq!(project["path"], root.to_str().unwrap());
    assert_eq!(project["vault"], root.join("doc").to_str().unwrap());
    assert_eq!(project["status"], "ok");

    let (status, body) = Call::new("POST", "/api/projects")
        .json(&json!({ "path": root }))
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("already registered")
    );

    let (status, project) = Call::new("POST", "/api/projects")
        .json(&json!({ "path": repo(work.path(), "two"), "name": "second" }))
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(project["name"], "second");

    let bare = work.path().join("bare");
    std::fs::create_dir(&bare).unwrap();
    for request in [
        json!({ "path": "relative/path" }),
        json!({ "path": work.path().join("absent") }),
        json!({ "path": root, "name": "a/b" }),
        json!({ "nope": 1 }),
    ] {
        let (status, body) = Call::new("POST", "/api/projects")
            .json(&request)
            .send(config.path())
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{request}");
        assert!(body["error"].is_string());
    }
    if bare
        .canonicalize()
        .unwrap()
        .ancestors()
        .all(|d| !d.join(".git").exists())
    {
        let (status, body) = Call::new("POST", "/api/projects")
            .json(&json!({ "path": bare }))
            .send(config.path())
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(
            body["error"]
                .as_str()
                .unwrap()
                .contains("not inside a Git repository")
        );
    }

    let (_, list) = get(config.path(), "/api/projects").await;
    assert_eq!(list.as_array().unwrap().len(), 2);

    let (status, removed) = Call::new("DELETE", "/api/projects/hub")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(removed["name"], "hub");
    assert!(
        root.join("doc/index.hmd").is_file(),
        "files are not touched"
    );
    let (_, list) = get(config.path(), "/api/projects").await;
    assert_eq!(ids_by_name(&list), ["second"]);
    let (status, _) = Call::new("DELETE", "/api/projects/hub")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Writes carry the request checks.
    let (status, _) = Call::new("DELETE", "/api/projects/second")
        .header("origin", "http://evil.example")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = Call::new("POST", "/api/projects")
        .json(&json!({ "path": root }))
        .header("origin", "http://localhost:5173")
        .send(config.path())
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

fn ids_by_name(list: &Value) -> Vec<&str> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn an_agent_posts_reads_its_inbox_and_waits() {
    let (config, _work, _root) = setup();
    let config = config.path();
    let entries = format!("/api/projects/p/discussions/{SHELL}/entries");
    let (status, posted) = Call::new("POST", &entries)
        .json(&json!({ "author": "carol", "to": ["Bob"], "subject": "fixtures ready", "body": "All of them." }))
        .send(config)
        .await;
    assert_eq!(status, StatusCode::CREATED, "{posted}");
    assert_eq!(posted["line"], "agent");
    assert_eq!(posted["author"], "carol");
    let carol = posted["id"].as_str().unwrap().to_owned();

    let inbox = |name: &str| format!("/api/projects/p/agents/{name}/inbox?discussion={SHELL}");
    let (status, bob) = get(config, &inbox("bob")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(ids(&bob).contains(&carol));
    assert!(bob.as_array().unwrap().iter().all(|e| e["project"] == "p"));
    let (_, own) = get(config, &inbox("carol")).await;
    assert!(!ids(&own).contains(&carol));

    // Pending answers at once; a quiet agent's wait ends empty at the timeout.
    let (status, woke) = get(
        config,
        &format!("/api/projects/p/agents/bob/wait?discussion={SHELL}&pending=true&timeout=5"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(ids(&woke).contains(&carol));
    let (status, quiet) = get(
        config,
        &format!("/api/projects/p/agents/dave/wait?discussion={SHELL}&timeout=0"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(quiet, json!([]));

    // Refusals: a timeout over the bound, a bad name, a person, a kind.
    let (status, _) = get(config, "/api/projects/p/agents/bob/wait?timeout=301").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = get(config, "/api/projects/p/agents/Bob/inbox").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, body) = Call::new("POST", &entries)
        .json(&json!({ "author": "jo", "to": ["all"], "subject": "x" }))
        .send(config)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    let (status, _) = Call::new("POST", &entries)
        .json(&json!({ "author": "bob", "to": ["all"], "subject": "x", "kind": "decision" }))
        .send(config)
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}
