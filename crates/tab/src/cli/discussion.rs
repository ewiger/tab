//! `tab discussion list`, `tab events` and `tab feedback`.

use std::io::{self, Read, Write};

use tab_discussion::{Event, Line};

use super::{CliResult, print_json};
use crate::discussions;
use crate::feedback::{self, FeedbackRequest};
use crate::workspace::{OpenProject, Workspace};

fn project(workspace: &Workspace, name: Option<&str>) -> Result<OpenProject, crate::error::Error> {
    workspace.project_for(
        name,
        &std::env::current_dir().map_err(|e| {
            crate::error::Error::internal(format!("cannot read the current directory: {e}"))
        })?,
    )
}

pub(super) fn list(project_name: Option<&str>, json: bool) -> CliResult {
    let workspace = Workspace::from_env()?;
    let project = project(&workspace, project_name)?;
    let person = workspace.settings()?.name;
    let list = discussions::list(&project, person.as_ref())?;
    if json {
        for discussion in &list {
            print_json(discussion)?;
        }
        return Ok(());
    }
    let mut out = io::stdout().lock();
    if list.is_empty() {
        writeln!(out, "no discussions in {}", project.name)?;
    }
    for d in &list {
        let last = d
            .last_entry_at
            .map_or_else(|| "no entries".to_owned(), |at| format!("last {at}"));
        let waiting = d
            .waiting
            .map_or_else(String::new, |n| format!("  waiting on you: {n}"));
        writeln!(
            out,
            "{}  {}  {} events, {last}{waiting}",
            d.id,
            d.title.as_deref().unwrap_or("(untitled)"),
            d.events
        )?;
    }
    Ok(())
}

/// One event, for a person: a header line, then the body indented.
fn write_event(out: &mut impl Write, event: &Event) -> io::Result<()> {
    let to: Vec<&str> = event.to.iter().map(|n| n.as_str()).collect();
    let kind = match (event.line, event.kind) {
        (Line::Human, Some(kind)) => format!(" ({kind})"),
        _ => String::new(),
    };
    writeln!(
        out,
        "{}  {}  {}{kind} -> {}  {}  [{}]",
        event.at,
        event.line,
        event.author,
        if to.is_empty() {
            "?".to_owned()
        } else {
            to.join(", ")
        },
        event.subject,
        event.id
    )?;
    if let Some(re) = &event.re_text {
        writeln!(out, "    re: {re}")?;
    }
    for line in event.body.lines() {
        if line.is_empty() {
            writeln!(out)?;
        } else {
            writeln!(out, "    {line}")?;
        }
    }
    writeln!(out)
}

pub(super) fn events(
    discussion: &str,
    line: Option<Line>,
    project_name: Option<&str>,
    json: bool,
) -> CliResult {
    let workspace = Workspace::from_env()?;
    let project = project(&workspace, project_name)?;
    let events = discussions::events(&project, discussion, true, line)?;
    if json {
        for event in &events {
            print_json(event)?;
        }
        return Ok(());
    }
    let mut out = io::stdout().lock();
    for event in &events {
        write_event(&mut out, event)?;
    }
    Ok(())
}

pub(super) fn feedback(
    discussion: &str,
    mut request: FeedbackRequest,
    project_name: Option<&str>,
    json: bool,
) -> CliResult {
    let workspace = Workspace::from_env()?;
    let person = workspace.person()?;
    let project = project(&workspace, project_name)?;
    io::stdin().lock().read_to_string(&mut request.body)?;
    let event = feedback::append(
        &project,
        discussion,
        true,
        &person,
        &request,
        feedback::now()?,
    )?;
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
