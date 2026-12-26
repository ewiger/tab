//! The server-sent event streams: new events of one discussion, or of every
//! discussion of a project, as the files grow.
//!
//! On connect a stream sends nothing old; the client has read the events
//! already. Then each new entry is an `entry` event whose data is the Event
//! JSON, and each rewrite, removal or shrunk file a `diagnostic` event whose
//! data is the diagnostic with its `discussion`. The project stream also
//! sends `discussion` when a discussion folder appears. A read that fails
//! is an `error` event, once until the reads succeed again. A comment every
//! fifteen seconds keeps the connection open. The polling task ends when
//! the client goes away.

use std::convert::Infallible;
use std::time::Duration;

use crate::discussion::{Diagnostic, DiscussionId, Line};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use tokio::sync::mpsc;
use tokio::time::MissedTickBehavior;

use crate::discussions;
use crate::error::{Error, Result};
use crate::follow::{DiscussionWatcher, POLL_INTERVAL, ProjectChange, ProjectWatcher};
use crate::index::{EventIndex, Update};
use crate::workspace::Workspace;

/// How often a comment keeps an idle stream open.
pub const KEEP_ALIVE: Duration = Duration::from_secs(15);

/// The data of a `diagnostic` event.
#[derive(Debug, Serialize)]
struct StreamDiagnostic<'a> {
    discussion: &'a DiscussionId,
    #[serde(flatten)]
    diagnostic: &'a Diagnostic,
}

/// The data of an `error` event.
#[derive(Debug, Serialize)]
struct StreamError<'a> {
    discussion: Option<&'a DiscussionId>,
    error: &'a str,
}

/// The data of a `discussion` event.
#[derive(Debug, Serialize)]
struct Appeared<'a> {
    discussion: &'a DiscussionId,
}

fn sse(kind: &str, value: &impl Serialize) -> Option<SseEvent> {
    SseEvent::default().event(kind).json_data(value).ok()
}

fn update_events(id: &DiscussionId, update: &Update, line: Option<Line>) -> Vec<SseEvent> {
    let entries = update
        .new_events
        .iter()
        .filter(|e| line.is_none_or(|l| e.line == l))
        .filter_map(|e| sse("entry", e));
    let diagnostics = update.diagnostics.iter().filter_map(|d| {
        sse(
            "diagnostic",
            &StreamDiagnostic {
                discussion: id,
                diagnostic: d,
            },
        )
    });
    entries.chain(diagnostics).collect()
}

fn error_event(discussion: Option<&DiscussionId>, error: &Error) -> Option<SseEvent> {
    sse(
        "read_error",
        &StreamError {
            discussion,
            error: &error.message,
        },
    )
}

fn respond(rx: mpsc::Receiver<SseEvent>) -> Response {
    // A comment first, so a proxy that holds the headers until the first byte
    // of the body opens the stream at once rather than at the first event.
    let opened = futures_util::stream::once(async {
        Ok::<_, Infallible>(SseEvent::default().comment("connected"))
    });
    let events = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv()
            .await
            .map(|event| (Ok::<_, Infallible>(event), rx))
    });
    let stream = futures_util::StreamExt::chain(opened, events);
    Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(KEEP_ALIVE).text("keep-alive"))
        .into_response()
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| Error::internal(e.to_string()))?
}

/// Sends the events; false when the client is gone.
async fn send_all(tx: &mpsc::Sender<SseEvent>, events: Vec<SseEvent>) -> bool {
    for event in events {
        if tx.send(event).await.is_err() {
            return false;
        }
    }
    true
}

fn ticker() -> tokio::time::Interval {
    let mut ticker = tokio::time::interval(POLL_INTERVAL);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    ticker
}

/// The stream of one discussion, by its exact name; of one line with `line`.
pub async fn discussion(
    workspace: Workspace,
    index: EventIndex,
    project: String,
    name: String,
    line: Option<Line>,
) -> Result<Response> {
    let observer = index.clone();
    let (mut watcher, id) = blocking(move || {
        let project = workspace.project(&project)?;
        let (id, folder) = discussions::resolve(&project.vault, &name, false)?;
        let (watcher, first) = DiscussionWatcher::start(&folder)?;
        observer.observe(watcher.folder(), &first);
        Ok((watcher, id))
    })
    .await?;

    let (tx, rx) = mpsc::channel(64);
    tokio::spawn(async move {
        let mut ticker = ticker();
        let mut failing = false;
        loop {
            ticker.tick().await;
            if tx.is_closed() {
                return;
            }
            let index = index.clone();
            let Ok((back, result)) = tokio::task::spawn_blocking(move || {
                let result = watcher.poll();
                if let Ok(Some(polled)) = &result {
                    index.observe(watcher.folder(), &polled.discussion);
                }
                (watcher, result)
            })
            .await
            else {
                return;
            };
            watcher = back;
            let events = match result {
                Ok(None) => Vec::new(),
                Ok(Some(polled)) => {
                    failing = false;
                    update_events(&id, &polled.update, line)
                }
                Err(e) if !failing => {
                    failing = true;
                    error_event(Some(&id), &e).into_iter().collect()
                }
                Err(_) => Vec::new(),
            };
            if !send_all(&tx, events).await {
                return;
            }
        }
    });
    Ok(respond(rx))
}

/// The stream of every discussion of a project.
pub async fn project(workspace: Workspace, index: EventIndex, project: String) -> Result<Response> {
    let observer = index.clone();
    let mut watcher = blocking(move || {
        let project = workspace.project(&project)?;
        let (watcher, reads) = ProjectWatcher::start(&project.vault)?;
        for (folder, discussion) in &reads {
            observer.observe(folder, discussion);
        }
        Ok(watcher)
    })
    .await?;

    let (tx, rx) = mpsc::channel(256);
    tokio::spawn(async move {
        let mut ticker = ticker();
        let mut failing: Vec<String> = Vec::new();
        loop {
            ticker.tick().await;
            if tx.is_closed() {
                return;
            }
            let index = index.clone();
            let Ok((back, result)) = tokio::task::spawn_blocking(move || {
                let result = watcher.poll();
                if let Ok(changes) = &result {
                    for change in changes {
                        if let ProjectChange::Read { folder, polled } = change {
                            index.observe(folder, &polled.discussion);
                        }
                    }
                }
                (watcher, result)
            })
            .await
            else {
                return;
            };
            watcher = back;
            let mut events = Vec::new();
            match result {
                Ok(changes) => {
                    failing.retain(|f| !f.is_empty());
                    for change in changes {
                        match change {
                            ProjectChange::Appeared(id) => {
                                events.extend(sse("discussion", &Appeared { discussion: &id }));
                            }
                            ProjectChange::Read { polled, .. } => {
                                let id = &polled.discussion.id;
                                failing.retain(|f| f != id.as_str());
                                events.extend(update_events(id, &polled.update, None));
                            }
                            ProjectChange::Failed { discussion, error } => {
                                if !failing.iter().any(|f| f == discussion.as_str()) {
                                    failing.push(discussion.as_str().to_owned());
                                    events.extend(error_event(Some(&discussion), &error));
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    // The empty name stands for the project's own folder.
                    if !failing.iter().any(String::is_empty) {
                        failing.push(String::new());
                        events.extend(error_event(None, &e));
                    }
                }
            }
            if !send_all(&tx, events).await {
                return;
            }
        }
    });
    Ok(respond(rx))
}
