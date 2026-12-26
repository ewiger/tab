//! `tab status`.

use std::io::{self, Write};
use std::net::SocketAddr;

use serde::Serialize;

use super::{CliResult, print_json};
use crate::projects::{Project, Registry};
use crate::server::probe;

#[derive(Debug, Serialize)]
struct Status {
    server: Server,
    projects: Vec<Project>,
}

#[derive(Debug, Serialize)]
struct Server {
    url: String,
    running: bool,
    version: Option<String>,
}

pub(super) fn run(addr: SocketAddr, json: bool) -> CliResult {
    let projects = Registry::load(&crate::config::config_dir()?)?.projects();
    let health = probe(addr);
    let status = Status {
        server: Server {
            url: format!("http://{addr}"),
            running: health.is_some(),
            version: health.map(|h| h.version),
        },
        projects,
    };
    if json {
        return print_json(&status);
    }
    let mut out = io::stdout().lock();
    match &status.server.version {
        Some(v) => writeln!(out, "server: running at {} (tab {v})", status.server.url)?,
        None => writeln!(out, "server: not running at {}", status.server.url)?,
    }
    writeln!(out, "projects: {}", status.projects.len())?;
    for project in &status.projects {
        writeln!(out, "  {}", super::project::line(project))?;
    }
    Ok(())
}
