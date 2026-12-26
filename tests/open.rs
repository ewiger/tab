//! `tab open` and `tab stop`, run as programs against a real server on a
//! free loopback port. Every server a test starts is stopped when it ends.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::net::{SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use serde_json::Value;
use tab::background::pid_file;
use tab::server::probe;

fn tab(config: &Path, cwd: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_tab"))
        .args(args)
        .current_dir(cwd)
        .env("TAB_CONFIG_DIR", config)
        .env_remove("TAB_ADDR")
        .output()
        .unwrap()
}

fn stdout(output: &Output) -> String {
    String::from_utf8(output.stdout.clone()).unwrap()
}

/// A loopback address nothing listens on, as far as anyone can tell.
fn free_addr() -> SocketAddr {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
}

/// Kills, when dropped, the server `tab open` recorded for an address, in
/// case the test failed before `tab stop` did it.
struct Recorded {
    pid_file: PathBuf,
}

impl Drop for Recorded {
    fn drop(&mut self) {
        if let Ok(pid) = std::fs::read_to_string(&self.pid_file) {
            let _ = Command::new("kill").arg(pid.trim()).status();
        }
    }
}

/// Kills a child process when dropped.
struct Killed(Child);

impl Drop for Killed {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn open_starts_a_server_then_reuses_it_and_stop_stops_it() {
    let (config, work, root) = common::setup();
    let addr = free_addr();
    let a = addr.to_string();
    let _guard = Recorded {
        pid_file: pid_file(config.path(), addr),
    };
    assert!(probe(addr).is_none());

    let out = tab(
        config.path(),
        &root.join("src"),
        &["open", "--no-browser", "--addr", &a],
    );
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    assert_eq!(stdout(&out), format!("http://{a}/#/p/p/boards\n"));
    let health = probe(addr).expect("the server answers");
    let pid: u32 = std::fs::read_to_string(pid_file(config.path(), addr))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert_eq!(health.pid, Some(pid));
    let log = config
        .path()
        .join(format!("server-127.0.0.1-{}.log", addr.port()));
    assert!(
        std::fs::read_to_string(log)
            .unwrap()
            .contains("listening on")
    );

    // A second call finds the running server and starts none.
    let out = tab(
        config.path(),
        &root,
        &["open", "--no-browser", "--json", "--addr", &a],
    );
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    let opened: Value = serde_json::from_str(stdout(&out).trim()).unwrap();
    assert_eq!(opened["url"], format!("http://{a}/#/p/p/boards"));
    assert_eq!(opened["project"], "p");
    assert_eq!(opened["started"], false);
    assert_eq!(probe(addr).unwrap().pid, Some(pid));

    // Outside every project: the hub.
    let outside = work.path().canonicalize().unwrap();
    let out = tab(
        config.path(),
        &outside,
        &["open", "--no-browser", "--addr", &a],
    );
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    assert_eq!(stdout(&out), format!("http://{a}/#/\n"));
    let out = tab(
        config.path(),
        &outside,
        &[
            "open",
            &root.join("doc").to_string_lossy(),
            "--no-browser",
            "--addr",
            &a,
        ],
    );
    assert_eq!(
        stdout(&out),
        format!("http://{a}/#/p/p/boards\n"),
        "{out:?}"
    );

    let out = tab(config.path(), &outside, &["stop", "--addr", &a]);
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    assert!(stdout(&out).contains(&format!("process {pid}")));
    assert!(probe(addr).is_none());
    assert!(!pid_file(config.path(), addr).exists());

    // Stopping again is not an error.
    let out = tab(config.path(), &outside, &["stop", "--addr", &a]);
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    assert!(stdout(&out).contains("no server is running"));
}

#[test]
fn stop_leaves_a_server_it_did_not_start() {
    let config = tempfile::tempdir().unwrap();
    let addr = free_addr();
    let a = addr.to_string();
    let server = Killed(
        Command::new(env!("CARGO_BIN_EXE_tab"))
            .args(["serve", "--addr", &a])
            .env("TAB_CONFIG_DIR", config.path())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    wait_until("the server", || probe(addr).is_some());

    let out = tab(config.path(), config.path(), &["stop", "--addr", &a]);
    assert_eq!(out.status.code(), Some(1), "{out:?}");
    assert!(String::from_utf8_lossy(&out.stderr).contains("not started by `tab open`"));
    assert!(probe(addr).is_some());

    // A record that names another process is stale: refused, and dropped.
    std::fs::write(pid_file(config.path(), addr), "1\n").unwrap();
    let out = tab(config.path(), config.path(), &["stop", "--addr", &a]);
    assert_eq!(out.status.code(), Some(1), "{out:?}");
    assert!(String::from_utf8_lossy(&out.stderr).contains("not the one `tab open` started"));
    assert!(probe(addr).is_some());
    assert!(!pid_file(config.path(), addr).exists());

    // `tab open` reuses it.
    let out = tab(
        config.path(),
        config.path(),
        &["open", "--no-browser", "--json", "--addr", &a],
    );
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    let opened: Value = serde_json::from_str(stdout(&out).trim()).unwrap();
    assert_eq!(opened["started"], false);
    assert_eq!(opened["url"], format!("http://{a}/#/"));
    drop(server);
}

#[test]
fn open_fails_when_the_address_is_taken_by_something_else() {
    let config = tempfile::tempdir().unwrap();
    let taken = TcpListener::bind("127.0.0.1:0").unwrap();
    let a = taken.local_addr().unwrap().to_string();
    let out = tab(
        config.path(),
        config.path(),
        &["open", "--no-browser", "--addr", &a],
    );
    assert_eq!(out.status.code(), Some(1), "{out:?}");
    assert!(stdout(&out).is_empty());
    assert!(String::from_utf8_lossy(&out.stderr).contains("server-127.0.0.1-"));
    drop(taken);
}
