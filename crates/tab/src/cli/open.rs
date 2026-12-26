//! `tab open` and `tab stop`.

use std::io::{self, Write};
use std::net::SocketAddr;
use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;

use super::{CliResult, print_json};
use crate::background::{self, Found, Stopped};
use crate::projects::ProjectName;
use crate::workspace::Workspace;

/// What `tab open --json` prints.
#[derive(Debug, Serialize)]
struct Opened {
    url: String,
    project: Option<ProjectName>,
    /// Whether this call started the server.
    started: bool,
}

/// The address a browser reaches the server at: the bound one, or
/// `localhost` on its port when it binds every address, since the server
/// answers only a `Host` that names it.
fn browser_host(addr: SocketAddr) -> String {
    if addr.ip().is_unspecified() {
        format!("localhost:{}", addr.port())
    } else {
        addr.to_string()
    }
}

/// Percent-encodes anything but the characters a URL path segment keeps
/// as they are.
fn encode_segment(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The UI's address for a project's boards, or for the hub.
pub(super) fn url(addr: SocketAddr, project: Option<&ProjectName>) -> String {
    let host = browser_host(addr);
    match project {
        Some(name) => format!("http://{host}/#/p/{}/boards", encode_segment(name.as_str())),
        None => format!("http://{host}/#/"),
    }
}

pub(super) fn open(path: &Path, addr: SocketAddr, no_browser: bool, json: bool) -> CliResult {
    let workspace = Workspace::from_env()?;
    let project = workspace.registered_at(path)?.map(|e| e.name);
    let found = background::find_or_start(workspace.config_dir(), addr)?;
    if let Found::Started { pid, log } = &found {
        eprintln!(
            "tab: started the server at http://{addr} (process {pid}, log {}); \
             stop it with `tab stop`",
            log.display()
        );
    }
    let opened = Opened {
        url: url(addr, project.as_ref()),
        project,
        started: matches!(found, Found::Started { .. }),
    };
    if json {
        print_json(&opened)?;
    } else {
        writeln!(io::stdout().lock(), "{}", opened.url)?;
    }
    if !no_browser {
        browse(&opened.url)?;
    }
    Ok(())
}

/// Opens the URL in the default browser, through the platform's command.
fn browse(url: &str) -> CliResult {
    let mut command = if cfg!(target_os = "macos") {
        Command::new("open")
    } else if cfg!(windows) {
        let mut c = Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else {
        Command::new("xdg-open")
    };
    let status = command
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("cannot open a browser: {e}; open {url} yourself"))?;
    if !status.success() {
        return Err(format!("cannot open a browser ({status}); open {url} yourself").into());
    }
    Ok(())
}

pub(super) fn stop(addr: SocketAddr, json: bool) -> CliResult {
    let workspace = Workspace::from_env()?;
    let stopped = background::stop(workspace.config_dir(), addr)?;
    if json {
        let pid = match stopped {
            Stopped::Stopped { pid } => Some(pid),
            Stopped::NotRunning => None,
        };
        return print_json(&serde_json::json!({
            "url": format!("http://{addr}"),
            "stopped": pid.is_some(),
            "pid": pid,
        }));
    }
    let mut out = io::stdout().lock();
    match stopped {
        Stopped::Stopped { pid } => {
            writeln!(out, "stopped the server at http://{addr} (process {pid})")?;
        }
        Stopped::NotRunning => writeln!(out, "no server is running at http://{addr}")?,
    }
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn urls_for_a_project_and_the_hub() {
        let addr: SocketAddr = "127.0.0.1:7340".parse().unwrap();
        let name: ProjectName = "tab".parse().unwrap();
        assert_eq!(
            url(addr, Some(&name)),
            "http://127.0.0.1:7340/#/p/tab/boards"
        );
        assert_eq!(url(addr, None), "http://127.0.0.1:7340/#/");
        let odd: ProjectName = "my proj#1".parse().unwrap();
        assert_eq!(
            url(addr, Some(&odd)),
            "http://127.0.0.1:7340/#/p/my%20proj%231/boards"
        );
        let any: SocketAddr = "0.0.0.0:7000".parse().unwrap();
        assert_eq!(url(any, None), "http://localhost:7000/#/");
    }
}
