//! `tab settings`, `tab discussion list`, `new` and `join`, `tab events`
//! with and without `--follow`, and `tab feedback`, run as a program over a temporary repository built from the fixtures.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Command, Output, Stdio};

use serde_json::Value;
use tab::discussion::{Line, load_discussion};

use common::{SHELL, set_name, setup};

fn tab_with_stdin(config: &Path, cwd: &Path, args: &[&str], stdin: &str) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_tab"))
        .args(args)
        .current_dir(cwd)
        .env("TAB_CONFIG_DIR", config)
        .env_remove("TAB_ADDR")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(stdin.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

fn tab(config: &Path, cwd: &Path, args: &[&str]) -> Output {
    tab_with_stdin(config, cwd, args, "")
}

fn stdout(output: &Output) -> String {
    String::from_utf8(output.stdout.clone()).unwrap()
}

fn stderr(output: &Output) -> String {
    String::from_utf8(output.stderr.clone()).unwrap()
}

fn json_lines(output: &Output) -> Vec<Value> {
    stdout(output)
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

#[test]
fn settings_show_and_set() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let out = tab(config.path(), work.path(), &["settings", "show", "--json"]);
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(stdout(&out).trim(), r#"{"name":null}"#);
    assert!(stdout(&tab(config.path(), work.path(), &["settings", "show"])).contains("not set"));

    let out = tab(
        config.path(),
        work.path(),
        &["settings", "set", "name", "jo"],
    );
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    assert_eq!(stdout(&out).trim(), "name: jo");
    let out = tab(config.path(), work.path(), &["settings", "show", "--json"]);
    assert_eq!(stdout(&out).trim(), r#"{"name":"jo"}"#);

    let out = tab(
        config.path(),
        work.path(),
        &["settings", "set", "name", "Jo"],
    );
    assert_eq!(out.status.code(), Some(1));
    assert!(out.stdout.is_empty());
    assert!(stderr(&out).contains("not a valid person name"));
    let out = tab(
        config.path(),
        work.path(),
        &["settings", "set", "colour", "x"],
    );
    assert_eq!(out.status.code(), Some(2));
}

#[test]
fn discussion_list_from_inside_the_project_or_by_name() {
    let (config, work, root) = setup();
    let out = tab(
        config.path(),
        &root.join("src"),
        &["discussion", "list", "--json"],
    );
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    let list = json_lines(&out);
    assert_eq!(list.len(), 4);
    assert_eq!(list[0]["id"], SHELL);
    assert_eq!(list[0]["waiting"], Value::Null);

    set_name(config.path(), "jo");
    let out = tab(
        config.path(),
        work.path(),
        &["discussion", "list", "--project", "p"],
    );
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    let text = stdout(&out);
    assert!(text.lines().next().unwrap().starts_with(SHELL));
    assert!(text.contains("UI shell") && text.contains("waiting on you: 3"));

    let out = tab(config.path(), work.path(), &["discussion", "list"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(stderr(&out).contains("not inside a registered project"));
    let out = tab(
        config.path(),
        work.path(),
        &["discussion", "list", "--project", "nope"],
    );
    assert_eq!(out.status.code(), Some(1));
}

#[test]
fn events_json_line_human_prints_exactly_the_human_events() {
    let (config, _work, root) = setup();
    let out = tab(
        config.path(),
        &root,
        &["events", "2026-11-29-ui", "--json", "--line", "human"],
    );
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    let printed = json_lines(&out);

    let discussion = load_discussion(&root.join("doc/discussion").join(SHELL)).unwrap();
    let expected: Vec<Value> = discussion
        .line(Line::Human)
        .map(|e| serde_json::to_value(e).unwrap())
        .collect();
    assert_eq!(expected.len(), 5);
    assert_eq!(printed, expected);

    let all = json_lines(&tab(config.path(), &root, &["events", SHELL, "--json"]));
    assert_eq!(all.len(), discussion.events.len());

    let text = stdout(&tab(
        config.path(),
        &root,
        &["events", SHELL, "--line", "agent"],
    ));
    assert!(text.contains("alice -> all  kick-off"));
    assert!(!text.contains(" human "));

    // An ambiguous prefix, an unknown name, and a wrong line.
    let out = tab(config.path(), &root, &["events", "2026-11-2"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(stderr(&out).contains("more than one"));
    let out = tab(config.path(), &root, &["events", "2027"]);
    assert_eq!(out.status.code(), Some(1));
    let out = tab(config.path(), &root, &["events", SHELL, "--line", "robot"]);
    assert_eq!(out.status.code(), Some(2));
}

#[test]
fn feedback_from_standard_input() {
    let (config, _work, root) = setup();
    let file = root
        .join("doc/discussion")
        .join(SHELL)
        .join("feedback/jo.hmd");
    let before = std::fs::read_to_string(&file).unwrap();
    let args = [
        "feedback",
        "2026-11-29-ui",
        "--to",
        "Alice,Bob",
        "--re",
        "2026-11-29-ui-shell-01/bob/2",
        "--kind",
        "approval",
        "--subject",
        "parser accepted",
        "--json",
    ];

    let out = tab_with_stdin(config.path(), &root, &args, "Merge it.\n");
    assert_eq!(out.status.code(), Some(1), "the name is not set");
    assert!(out.stdout.is_empty());
    assert!(stderr(&out).contains("tab settings set name"));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), before);

    set_name(config.path(), "jo");
    let out = tab_with_stdin(config.path(), &root, &args, "Merge it.\n");
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    let event: Value = serde_json::from_str(stdout(&out).trim()).unwrap();
    assert_eq!(event["id"], format!("{SHELL}/jo/6"));
    assert_eq!(event["kind"], "approval");
    assert_eq!(event["re"], format!("{SHELL}/bob/2"));
    assert_eq!(event["re_text"], "Bob 22:45");
    assert_eq!(event["to"], serde_json::json!(["Alice", "Bob"]));
    assert_eq!(event["body"], "Merge it.");

    let after = std::fs::read_to_string(&file).unwrap();
    let added = after.strip_prefix(&before).unwrap();
    assert!(added.ends_with(
        "\u{2014} parser accepted\n\n**To:** Alice, Bob\n**Re:** Bob 22:45\n**Kind:** approval\n\nMerge it.\n"
    ));
    let discussion = load_discussion(&root.join("doc/discussion").join(SHELL)).unwrap();
    let last = discussion.line(Line::Human).last().unwrap();
    assert_eq!(serde_json::to_value(last).unwrap(), event);

    let out = tab_with_stdin(
        config.path(),
        &root,
        &[
            "feedback",
            SHELL,
            "--to",
            "Alice",
            "--subject",
            "x",
            "--kind",
            "veto",
        ],
        "",
    );
    assert_eq!(out.status.code(), Some(2));
    let out = tab_with_stdin(
        config.path(),
        &root,
        &["feedback", SHELL, "--subject", "x"],
        "",
    );
    assert_eq!(out.status.code(), Some(2), "--to is required");
}

/// `tab serve --dev` allows the Vite origin through the real socket, and
/// `tab serve` without it does not.
#[test]
fn serve_dev_allows_the_vite_origin() {
    let config = tempfile::tempdir().unwrap();
    for (dev, expected) in [(true, "200"), (false, "403")] {
        let mut args = vec!["serve", "--addr", "127.0.0.1:0"];
        if dev {
            args.push("--dev");
        }
        let mut server = Command::new(env!("CARGO_BIN_EXE_tab"))
            .args(&args)
            .env("TAB_CONFIG_DIR", config.path())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut first = String::new();
        BufReader::new(server.stdout.take().unwrap())
            .read_line(&mut first)
            .unwrap();
        let addr = first.trim().rsplit("http://").next().unwrap().to_owned();
        let result = std::panic::catch_unwind(|| {
            let mut stream = std::net::TcpStream::connect(&addr).unwrap();
            write!(
                stream,
                "GET /api/settings HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://localhost:5173\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).unwrap();
            let status = response.split_whitespace().nth(1).unwrap().to_owned();
            assert_eq!(status, expected, "dev: {dev}");
        });
        server.kill().unwrap();
        server.wait().unwrap();
        if let Err(panic) = result {
            std::panic::resume_unwind(panic);
        }
    }
}

/// Kills the child when dropped, so a failing test leaves no process behind.
struct Running(std::process::Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn events_follow_prints_new_entries_as_they_are_appended() {
    let (config, _work, root) = setup();
    let folder = root.join("doc/discussion").join(SHELL);
    let existing = load_discussion(&folder).unwrap().events.len();
    let mut child = Running(
        Command::new(env!("CARGO_BIN_EXE_tab"))
            .args(["events", "2026-11-29-ui", "--follow", "--json"])
            .current_dir(&root)
            .env("TAB_CONFIG_DIR", config.path())
            .env_remove("TAB_ADDR")
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let out = child.0.stdout.take().unwrap();
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines() {
            let Ok(line) = line else { return };
            if tx.send(line).is_err() {
                return;
            }
        }
    });
    let wait = std::time::Duration::from_secs(10);
    for _ in 0..existing {
        rx.recv_timeout(wait).expect("the existing events");
    }

    let mut bob = std::fs::OpenOptions::new()
        .append(true)
        .open(folder.join("bob.hmd"))
        .unwrap();
    write!(
        bob,
        "\n## 23:30 \u{2014} followed\n\n**To:** all\n\nSeen live.\n"
    )
    .unwrap();
    drop(bob);
    let line = rx.recv_timeout(wait).expect("the new event");
    let event: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(event["id"], format!("{SHELL}/bob/3"));
    assert_eq!(event["subject"], "followed");
    // Still running until interrupted.
    assert!(child.0.try_wait().unwrap().is_none());
}

#[test]
fn discussion_new_creates_the_folder_with_the_next_counter() {
    let (config, _work, root) = setup();
    set_name(config.path(), "jo");
    let args = [
        "discussion",
        "new",
        "release-notes",
        "--goal",
        "Write the release notes.",
        "--orchestrator",
        "alice",
    ];
    let out = tab(config.path(), &root, &args);
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    assert!(
        stderr(&out).contains("tab: warning: doc/discussion/ is not ignored by Git"),
        "{}",
        stderr(&out)
    );
    let today = tab::feedback::now().unwrap().date();
    let first = format!("{today}-release-notes-01");
    assert!(stdout(&out).contains(&first), "{}", stdout(&out));
    let folder = root.join("doc/discussion").join(&first);
    let index = std::fs::read_to_string(folder.join("index.hmd")).unwrap();
    assert!(index.starts_with("# Release notes\n\nWrite the release notes.\n"));
    assert!(index.contains("| **Jo** | human | decides |"));
    assert!(index.contains("| **Alice** | agent | orchestrator"));
    assert!(index.contains("feedback/"));
    let summary = std::fs::read_to_string(folder.join("summary.hmd")).unwrap();
    assert!(summary.contains("## Current state") && summary.contains("## Log"));
    assert!(folder.join("feedback").is_dir());
    let read = load_discussion(&folder).unwrap();
    assert!(read.diagnostics.is_empty(), "{:?}", read.diagnostics);
    assert_eq!(read.roster.len(), 2);

    // With the folder ignored, no warning, and the next counter.
    std::fs::write(root.join(".gitignore"), "target/\ndoc/discussion/\n").unwrap();
    let out = tab(config.path(), &root, &[&args[..], &["--json"]].concat());
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    assert!(!stderr(&out).contains("warning"), "{}", stderr(&out));
    let created = &json_lines(&out)[0];
    assert_eq!(created["id"], format!("{today}-release-notes-02"));
    assert_eq!(created["warnings"], serde_json::json!([]));

    // The vault's own ignore file counts too.
    std::fs::remove_file(root.join(".gitignore")).unwrap();
    std::fs::write(root.join("doc/.gitignore"), "discussion/\n").unwrap();
    let out = tab(config.path(), &root, &args);
    assert!(!stderr(&out).contains("warning"), "{}", stderr(&out));
}

#[test]
fn a_slug_names_the_newest_discussion_with_it() {
    let (config, _work, root) = setup();
    set_name(config.path(), "jo");
    let new = [
        "discussion",
        "new",
        "release-notes",
        "--goal",
        "Write them.",
    ];
    for _ in 0..2 {
        let out = tab(config.path(), &root, &new);
        assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    }
    let today = tab::feedback::now().unwrap().date();

    let out = tab_with_stdin(
        config.path(),
        &root,
        &[
            "feedback",
            "release-notes",
            "--to",
            "all",
            "--subject",
            "go",
            "--json",
        ],
        "Go ahead.\n",
    );
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    assert_eq!(
        json_lines(&out)[0]["id"],
        format!("{today}-release-notes-02/jo/1")
    );

    let out = tab(config.path(), &root, &["events", "no-such-slug"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(
        stderr(&out).contains("no discussion named"),
        "{}",
        stderr(&out)
    );
}

#[test]
fn discussion_join_prints_the_prompt() {
    let (config, _work, root) = setup();
    let out = tab(
        config.path(),
        &root,
        &[
            "discussion",
            "join",
            "2026-11-29-ui",
            "--name",
            "Dave",
            "--role",
            "worker: the inbox",
        ],
    );
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    let prompt = stdout(&out);
    assert!(prompt.contains("as the agent Dave"), "{prompt}");
    assert!(prompt.contains("`dave`"));
    assert!(prompt.contains("worker: the inbox"));
    assert!(prompt.contains(&format!("doc/discussion/{SHELL}/dave.hmd")));
    assert!(prompt.contains("doc/memory/"));
    assert!(prompt.contains("index.hmd"));
    assert!(prompt.contains("summary.hmd"));
    assert!(prompt.contains("Decisions come only from the human line"));
    assert!(prompt.contains(&format!("doc/discussion/{SHELL}/feedback/")));
    assert!(prompt.contains("addressed to Alice"), "{prompt}");
    assert!(
        !root
            .join("doc/discussion")
            .join(SHELL)
            .join("dave.hmd")
            .exists()
    );

    let out = tab(
        config.path(),
        &root,
        &[
            "discussion",
            "join",
            SHELL,
            "--name",
            "dave",
            "--role",
            "reviewer",
            "--json",
        ],
    );
    let body = &json_lines(&out)[0];
    assert!(body["prompt"].as_str().unwrap().contains("reviewer"));

    let out = tab(
        config.path(),
        &root,
        &["discussion", "join", SHELL, "--name", "all", "--role", "x"],
    );
    assert_eq!(out.status.code(), Some(1));
}
