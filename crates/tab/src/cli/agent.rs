//! `tab inbox`, `tab post` and `tab wait`: what an agent needs to take part
//! in a discussion through `tab` alone.

use std::io::{self, Read, Write};

use super::discussion::{project, write_event};
use super::{CliResult, print_json};
use crate::agents::{self, WaitOptions};
use crate::discussions::{self, InboxItem};
use crate::feedback::{self, EntryRequest};
use crate::workspace::Workspace;

fn print_items(items: &[InboxItem], json: bool, empty: Option<&str>) -> CliResult {
    if json {
        for item in items {
            print_json(item)?;
        }
    } else {
        let mut out = io::stdout().lock();
        if let (true, Some(empty)) = (items.is_empty(), empty) {
            writeln!(out, "{empty}")?;
        }
        for item in items {
            write_event(&mut out, &item.event)?;
        }
    }
    io::stdout().lock().flush()?;
    Ok(())
}

pub(super) fn inbox(
    agent: Option<&str>,
    discussion: Option<&str>,
    project_name: Option<&str>,
    json: bool,
) -> CliResult {
    let workspace = Workspace::from_env()?;
    let project = project(&workspace, project_name)?;
    let (items, who) = match agent {
        Some(agent) => {
            let agent = agents::parse_name(agent)?;
            let items = agents::inbox(&project, discussion, true, &agent)?;
            (items, agent.to_string())
        }
        None => {
            let person = workspace.person()?;
            let mut items = discussions::inbox(&project, &person)?;
            if let Some(name) = discussion {
                let (id, _) = discussions::resolve(&project.vault, name, true)?;
                items.retain(|i| i.event.discussion == id);
            }
            (items, person.to_string())
        }
    };
    print_items(&items, json, Some(&format!("nothing waits on {who}")))
}

pub(super) fn post(
    discussion: &str,
    mut request: EntryRequest,
    project_name: Option<&str>,
    json: bool,
) -> CliResult {
    let workspace = Workspace::from_env()?;
    let project = project(&workspace, project_name)?;
    io::stdin().lock().read_to_string(&mut request.body)?;
    let event = feedback::append_agent(&project, discussion, true, &request, feedback::now()?)?;
    if json {
        return print_json(&event);
    }
    writeln!(
        io::stdout().lock(),
        "appended {} to {}, lines {}-{}",
        event.id,
        event.source.path,
        event.source.first_line,
        event.source.last_line
    )?;
    Ok(())
}

pub(super) fn wait(
    agent: &str,
    discussion: Option<&str>,
    options: WaitOptions,
    project_name: Option<&str>,
    json: bool,
) -> CliResult {
    let workspace = Workspace::from_env()?;
    let project = project(&workspace, project_name)?;
    let agent = agents::parse_name(agent)?;
    let items = agents::wait(&project, discussion, true, &agent, options)?;
    print_items(&items, json, None)
}
