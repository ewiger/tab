//! The `tab` command line, run as a program.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Output, Stdio};

use serde_json::Value;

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

fn json_lines(output: &Output) -> Vec<Value> {
    stdout(output)
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

/// A temporary repository named `name`, with a vault in `doc/`.
fn repo_with_doc_vault(parent: &Path, name: &str) -> std::path::PathBuf {
    let root = parent.join(name);
    std::fs::create_dir_all(root.join(".git")).unwrap();
    std::fs::create_dir_all(root.join("doc/.hmd")).unwrap();
    std::fs::create_dir_all(root.join("src/deep")).unwrap();
    root.canonicalize().unwrap()
}

#[test]
fn add_in_a_repository_registers_the_root_and_finds_the_vault() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = repo_with_doc_vault(work.path(), "myrepo");

    let out = tab(
        config.path(),
        &root.join("src/deep"),
        &["project", "add", "--json"],
    );
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    let project: Value = serde_json::from_str(stdout(&out).trim()).unwrap();
    assert_eq!(project["name"], "myrepo");
    assert_eq!(project["path"], root.to_str().unwrap());
    assert_eq!(project["vault"], root.join("doc").to_str().unwrap());
    assert_eq!(project["status"], "ok");

    let file = std::fs::read_to_string(config.path().join("projects.toml")).unwrap();
    let parsed: toml::Table = toml::from_str(&file).unwrap();
    let entries = parsed["project"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["name"].as_str(), Some("myrepo"));
    assert_eq!(entries[0]["path"].as_str(), root.to_str());

    // The repository is read, never written.
    let mut names: Vec<_> = std::fs::read_dir(&root)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    names.sort();
    assert_eq!(names, [".git", "doc", "src"]);
}

#[test]
fn add_outside_a_repository_fails_with_exit_code_1() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let dir = work.path().canonicalize().unwrap();
    assert!(
        dir.ancestors().all(|d| !d.join(".git").exists()),
        "the temporary directory must not be inside a repository"
    );
    let out = tab(config.path(), &dir, &["project", "add"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(out.stdout.is_empty(), "errors go to standard error only");
    assert!(String::from_utf8_lossy(&out.stderr).contains("not inside a Git repository"));
    assert!(!config.path().join("projects.toml").exists());
}

#[test]
fn a_duplicate_name_is_refused() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let a = repo_with_doc_vault(&work.path().join("one"), "same");
    let b = repo_with_doc_vault(&work.path().join("two"), "same");
    assert_eq!(
        tab(config.path(), &a, &["project", "add"]).status.code(),
        Some(0)
    );
    let out = tab(config.path(), &b, &["project", "add"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&out.stderr).contains("already registered"));
    let named = tab(config.path(), &b, &["project", "add", "--name", "other"]);
    assert_eq!(named.status.code(), Some(0));
}

#[test]
fn list_and_remove() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let a = repo_with_doc_vault(work.path(), "alpha");
    let b = work.path().join("beta");
    std::fs::create_dir_all(b.join(".git")).unwrap();
    tab(config.path(), &a, &["project", "add"]);
    tab(
        config.path(),
        work.path(),
        &["project", "add", b.to_str().unwrap()],
    );

    let list = json_lines(&tab(
        config.path(),
        work.path(),
        &["project", "list", "--json"],
    ));
    assert_eq!(list.len(), 2);
    assert_eq!(list[0]["name"], "alpha");
    assert_eq!(list[1]["name"], "beta");
    assert_eq!(list[1]["vault"], Value::Null);
    assert_eq!(list[1]["status"], "no-vault");

    let text = stdout(&tab(config.path(), work.path(), &["project", "list"]));
    assert!(text.contains("alpha") && text.contains("no-vault"));

    let out = tab(config.path(), work.path(), &["project", "remove", "alpha"]);
    assert_eq!(out.status.code(), Some(0));
    assert!(a.exists(), "removing a project leaves its files alone");
    let list = json_lines(&tab(
        config.path(),
        work.path(),
        &["project", "list", "--json"],
    ));
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["name"], "beta");

    let out = tab(config.path(), work.path(), &["project", "remove", "alpha"]);
    assert_eq!(out.status.code(), Some(1));
}

#[test]
fn usage_errors_exit_with_2_and_bare_tab_prints_help() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let out = tab(config.path(), work.path(), &["no-such-command"]);
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
    let out = tab(config.path(), work.path(), &["project", "remove"]);
    assert_eq!(out.status.code(), Some(2));

    let out = tab(config.path(), work.path(), &[]);
    assert_eq!(out.status.code(), Some(0));
    assert!(stdout(&out).contains("Usage: tab"));
}

#[test]
fn status_without_a_server() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    // Port 9 (discard) on loopback: nothing listens there as a Tab server.
    let out = tab(
        config.path(),
        work.path(),
        &["status", "--json", "--addr", "127.0.0.1:9"],
    );
    assert_eq!(out.status.code(), Some(0));
    let status: Value = serde_json::from_str(stdout(&out).trim()).unwrap();
    assert_eq!(status["server"]["running"], false);
    assert_eq!(status["projects"], serde_json::json!([]));
}

/// `tab serve` on a free port, then `tab status` and `/api/projects` through
/// the real socket, with a project added from the command line meanwhile.
#[test]
fn serve_status_and_a_project_added_while_running() {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut server = Command::new(env!("CARGO_BIN_EXE_tab"))
        .args(["serve", "--addr", "127.0.0.1:0"])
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
        let status = tab(
            config.path(),
            work.path(),
            &["status", "--json", "--addr", &addr],
        );
        let status: Value = serde_json::from_str(stdout(&status).trim()).unwrap();
        assert_eq!(status["server"]["running"], true);

        let root = repo_with_doc_vault(work.path(), "live");
        assert_eq!(
            tab(config.path(), &root, &["project", "add"]).status.code(),
            Some(0)
        );

        let projects: Value = serde_json::from_str(&http_get(&addr, "/api/projects")).unwrap();
        assert_eq!(projects[0]["name"], "live");
        assert_eq!(projects[0]["status"], "ok");
    });
    server.kill().unwrap();
    server.wait().unwrap();
    if let Err(panic) = result {
        std::panic::resume_unwind(panic);
    }
}

fn http_get(addr: &str, path: &str) -> String {
    use std::io::{Read, Write};
    let mut stream = std::net::TcpStream::connect(addr).unwrap();
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let (head, body) = response.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    body.to_owned()
}

/// Without `TAB_CONFIG_DIR`, everything is kept in `.tab/` in the home
/// directory.
#[cfg(unix)]
#[test]
fn the_configuration_is_kept_in_the_home_directory() {
    let home = tempfile::tempdir().unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_tab"))
        .args(["settings", "set", "name", "jo"])
        .current_dir(home.path())
        .env("HOME", home.path())
        .env_remove("TAB_CONFIG_DIR")
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(home.path().join(".tab/settings.toml").is_file());
    let entries = std::fs::read_dir(home.path()).unwrap().count();
    assert_eq!(entries, 1, "nothing else is written to the home directory");
}
