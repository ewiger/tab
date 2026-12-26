//! `tab project add`, `list`, and `remove`.

use std::io::{self, Write};

use super::{CliResult, ProjectCommand, print_json};
use crate::projects::{Project, Registry};

pub(super) fn run(command: ProjectCommand, json: bool) -> CliResult {
    let mut registry = Registry::load(&crate::config::config_dir()?)?;
    match command {
        ProjectCommand::Add { path, name } => {
            let project = registry.add(&path, name)?;
            registry.save()?;
            if json {
                return print_json(&project);
            }
            writeln!(io::stdout().lock(), "registered {}", line(&project))?;
        }
        ProjectCommand::List => {
            let projects = registry.projects();
            if json {
                for project in &projects {
                    print_json(project)?;
                }
                return Ok(());
            }
            let mut out = io::stdout().lock();
            if projects.is_empty() {
                writeln!(out, "no projects registered")?;
            }
            for project in &projects {
                writeln!(out, "{}", line(project))?;
            }
        }
        ProjectCommand::Remove { name } => {
            let project = registry.remove(&name)?;
            registry.save()?;
            if json {
                return print_json(&project);
            }
            writeln!(
                io::stdout().lock(),
                "removed {} ({})",
                project.name,
                project.path.display()
            )?;
        }
    }
    Ok(())
}

/// One project, on one line, for a person.
pub(super) fn line(project: &Project) -> String {
    let vault = match &project.vault {
        Some(v) => v.display().to_string(),
        None => "none".to_owned(),
    };
    format!(
        "{}  {}  {}  vault: {vault}",
        project.name,
        project.status,
        project.path.display()
    )
}
