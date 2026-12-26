//! `tab inbox`, `tab post` and `tab wait`: a discussion with two agents and a
//! person, run end to end through `tab` alone, with no file edited by hand.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::io::Write;
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use std::time::Duration;

use serde_json::Value;

use common::{set_name, setup};

fn command(config: &Path, cwd: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_tab"));
    command
        .args(args)
        .current_dir(cwd)
        .env("TAB_CONFIG_DIR", config)
        .env_remove("TAB_ADDR")
        .env_remove("TAB_AGENT");
    command
}

fn tab_with_stdin(config: &Path, cwd: &Path, args: &[&str], stdin: &str) -> Output {
    let mut child = command(config, cwd, args)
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

fn ok(output: &Output) -> &Output {
    assert_eq!(
        output.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

fn json_lines(output: &Output) -> Vec<Value> {
    String::from_utf8(ok(output).stdout.clone())
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

fn ids(output: &Output) -> Vec<String> {
    json_lines(output)
        .iter()
        .map(|v| v["id"].as_str().unwrap().to_owned())
        .collect()
}

/// Kills the child when dropped, so a failing test leaves no process behind.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Waits for a running `tab wait` to exit, within a bound.
fn finish(mut running: Running) -> Output {
    for _ in 0..200 {
        if running.0.try_wait().unwrap().is_some() {
            let child = std::mem::replace(&mut running.0, Command::new("true").spawn().unwrap());
            return child.wait_with_output().unwrap();
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("tab wait did not return");
}

#[test]
fn two_agents_and_a_person_through_tab_alone() {
    let (config, _work, root) = setup();
    let (config, root) = (config.path(), root.as_path());
    set_name(config, "jo");

    let created = json_lines(&tab(
        config,
        root,
        &[
            "discussion",
            "new",
            "bus",
            "--goal",
            "Try the bus.",
            "--orchestrator",
            "ada",
            "--json",
        ],
    ));
    let id = created[0]["id"].as_str().unwrap().to_owned();
    let event = |author: &str, n: u32| format!("{id}/{author}/{n}");

    // Nothing waits on anyone yet.
    assert!(
        ids(&tab(
            config,
            root,
            &["inbox", "--as", "ada", "bus", "--json"]
        ))
        .is_empty()
    );
    let text = tab(config, root, &["inbox", "--as", "ada", "bus"]);
    assert!(String::from_utf8_lossy(&ok(&text).stdout).contains("nothing waits on ada"));

    // Bob waits; Ada writes to him; the wait returns with her entry.
    let waiting = Running(
        command(
            config,
            root,
            &["wait", "--as", "bob", "bus", "--timeout", "30", "--json"],
        )
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap(),
    );
    // Let the wait take its first read, so the entry below is new to it.
    std::thread::sleep(Duration::from_millis(1500));
    let posted = json_lines(&tab_with_stdin(
        config,
        root,
        &[
            "post",
            "bus",
            "--as",
            "ada",
            "--to",
            "Bob",
            "--subject",
            "take the parser",
            "--json",
        ],
        "Take the parser, please.\n",
    ));
    assert_eq!(posted[0]["id"], event("ada", 1));
    assert_eq!(posted[0]["line"], "agent");
    assert_eq!(posted[0]["kind"], Value::Null);
    let woke = finish(waiting);
    assert_eq!(ids(&woke), vec![event("ada", 1)]);
    assert_eq!(json_lines(&woke)[0]["project"], "p");

    assert_eq!(
        ids(&tab(
            config,
            root,
            &["inbox", "--as", "bob", "bus", "--json"]
        )),
        vec![event("ada", 1)]
    );
    // A sender's own entry never waits on it.
    assert!(
        ids(&tab(
            config,
            root,
            &["inbox", "--as", "ada", "bus", "--json"]
        ))
        .is_empty()
    );

    // Bob answers Ada and the person; his inbox empties.
    let re = event("ada", 1);
    let answer = json_lines(&tab_with_stdin(
        config,
        root,
        &[
            "post",
            "bus",
            "--as",
            "bob",
            "--to",
            "Ada, jo",
            "--re",
            &re,
            "--subject",
            "done",
            "--json",
        ],
        "Done; see the commit.\n",
    ));
    assert_eq!(answer[0]["re"], re);
    assert!(
        ids(&tab(
            config,
            root,
            &["inbox", "--as", "bob", "bus", "--json"]
        ))
        .is_empty()
    );
    assert_eq!(
        ids(&tab(
            config,
            root,
            &["inbox", "--as", "ada", "bus", "--json"]
        )),
        vec![event("bob", 1)]
    );
    // The person's inbox, through the same command.
    assert_eq!(
        ids(&tab(config, root, &["inbox", "bus", "--json"])),
        vec![event("bob", 1)]
    );

    // The person decides, addressed to Bob: it waits on him, on the human
    // line, and `--pending` hands it over at once.
    ok(&tab_with_stdin(
        config,
        root,
        &[
            "feedback",
            "bus",
            "--to",
            "Bob",
            "--kind",
            "decision",
            "--subject",
            "ship it",
        ],
        "Ship it.\n",
    ));
    let pending = json_lines(&tab(
        config,
        root,
        &[
            "wait",
            "--as",
            "bob",
            "bus",
            "--pending",
            "--timeout",
            "5",
            "--json",
        ],
    ));
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0]["id"], event("jo", 1));
    assert_eq!(pending[0]["line"], "human");
    assert_eq!(pending[0]["kind"], "decision");

    // A wait that times out prints nothing and succeeds.
    let quiet = tab(
        config,
        root,
        &["wait", "--as", "ada", "bus", "--timeout", "1", "--json"],
    );
    assert!(ok(&quiet).stdout.is_empty());

    // The record: three files, written by Tab, read back as three events.
    let folder = root.join("doc/discussion").join(&id);
    let ada = std::fs::read_to_string(folder.join("ada.hmd")).unwrap();
    assert!(ada.starts_with("# Ada\n\n## "), "{ada}");
    assert!(ada.contains("\u{2014} take the parser\n\n**To:** Bob\n\nTake the parser, please.\n"));
    assert!(!ada.contains("**Kind:**"));
    let bob = std::fs::read_to_string(folder.join("bob.hmd")).unwrap();
    assert!(bob.starts_with("# bob\n\n"), "{bob}");
    assert!(bob.contains("**To:** Ada, jo\n**Re:** Ada "));
    assert!(folder.join("feedback/jo.hmd").is_file());
    let all = ids(&tab(config, root, &["events", "bus", "--json"]));
    assert_eq!(all.len(), 3);
}

#[test]
fn post_refuses_a_person_a_reserved_name_and_a_kind() {
    let (config, _work, root) = setup();
    let (config, root) = (config.path(), root.as_path());
    let args = |name: &'static str| {
        vec![
            "post",
            "2026-11-29-ui",
            "--as",
            name,
            "--to",
            "all",
            "--subject",
            "x",
        ]
    };
    for (name, why) in [
        ("jo", "as a person"),
        ("summary", "not a valid agent name"),
        ("Bob", "not a valid agent name"),
        ("all", "not a valid agent name"),
    ] {
        let out = tab(config, root, &args(name));
        assert_eq!(out.status.code(), Some(1), "{name}");
        assert!(String::from_utf8_lossy(&out.stderr).contains(why), "{name}");
    }
    // No such flag: an agent makes no decision.
    let out = tab(
        config,
        root,
        &[
            "post",
            "2026-11-29-ui",
            "--as",
            "bob",
            "--to",
            "all",
            "--subject",
            "x",
            "--kind",
            "decision",
        ],
    );
    assert_eq!(out.status.code(), Some(2));
    // TAB_AGENT names the agent.
    let out = command(config, root, &["inbox", "--json"])
        .env("TAB_AGENT", "carol")
        .output()
        .unwrap();
    ok(&out);
}
