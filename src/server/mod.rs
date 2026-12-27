//! The local server: the HTTP API under `/api`, and the web UI from `/`.
//!
//! Every answer under `/api` is JSON, errors included, as
//! `{"error": "..."}`; any other path gets the UI, [`crate::ui`]. The `Host`
//! and `Origin` checks apply to every route. The
//! registry and the settings are read again on every request, so a change
//! from the command line shows without a restart, and the file work runs on
//! the blocking pool.

mod boards;
mod hive;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::create::NewDiscussion;
use crate::error::{self, Error, ErrorKind};
use crate::feedback::{EntryRequest, FeedbackRequest};
use crate::index::EventIndex;
use crate::projects::{Project, ProjectName, RegistryError};
use crate::settings::{PersonName, SettingsView};
use crate::ui::Ui;
use crate::workspace::{OpenProject, Workspace};
use crate::{agents, cards, cells, create, diagrams, discussions, feedback, join, stream};

/// The address the server binds when neither `--addr` nor `TAB_ADDR` names
/// one. Loopback only: the local application is not reachable from other
/// machines.
pub const DEFAULT_ADDR: &str = "127.0.0.1:7340";

/// The origins of the UI's development server, Vite, allowed with `--dev`.
pub const DEV_ORIGINS: [&str; 2] = ["http://localhost:5173", "http://127.0.0.1:5173"];

/// The body of `GET /api/health`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Health {
    pub name: String,
    pub version: String,
    /// The server's process id, so `tab stop` stops only the process it
    /// started.
    #[serde(default)]
    pub pid: Option<u32>,
    /// Where the server runs: `local` for `tab`. TabHub's server answers
    /// `hub`, so the one UI knows whether it must sign in.
    #[serde(default)]
    pub mode: ServerMode,
}

/// Where a server that serves Tab's API runs.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServerMode {
    /// `tab`, on the person's own machine.
    #[default]
    Local,
    /// TabHub, hosted.
    Hub,
}

/// How the server runs.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Options {
    /// Also allow the UI's development origins, [`DEV_ORIGINS`].
    pub dev: bool,
}

/// The `Host` values and origins the server answers: its bound address, and
/// `localhost` on the same port; with `--dev`, the development origins too.
#[derive(Debug)]
struct Allowed {
    hosts: Vec<String>,
    origins: Vec<String>,
}

impl Allowed {
    fn for_addr(addr: SocketAddr, options: Options) -> Self {
        let hosts = vec![addr.to_string(), format!("localhost:{}", addr.port())];
        let mut origins: Vec<String> = hosts.iter().map(|h| format!("http://{h}")).collect();
        if options.dev {
            origins.extend(DEV_ORIGINS.iter().map(|o| (*o).to_owned()));
        }
        Self { hosts, origins }
    }

    /// Why a request must be refused, if it must.
    fn check(&self, headers: &HeaderMap) -> Result<(), &'static str> {
        let host = headers
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .ok_or("missing or unreadable Host header")?;
        if !self.hosts.iter().any(|h| h.eq_ignore_ascii_case(host)) {
            return Err("Host header does not name this server");
        }
        if let Some(origin) = headers.get(header::ORIGIN) {
            let origin = origin.to_str().map_err(|_| "unreadable Origin header")?;
            if !self.origins.iter().any(|o| o.eq_ignore_ascii_case(origin)) {
                return Err("cross-origin requests are refused");
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
struct AppState {
    workspace: Workspace,
    /// The last read of every discussion the server has read.
    index: EventIndex,
    allowed: Arc<Allowed>,
    ui: Ui,
}

fn error_body(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into() }))).into_response()
}

fn error_response(e: &Error) -> Response {
    let status = match e.kind {
        ErrorKind::BadRequest => StatusCode::BAD_REQUEST,
        ErrorKind::Forbidden => StatusCode::FORBIDDEN,
        ErrorKind::NotFound => StatusCode::NOT_FOUND,
        ErrorKind::Conflict => StatusCode::CONFLICT,
        ErrorKind::Internal => StatusCode::INTERNAL_SERVER_ERROR,
    };
    let body = match e.reason {
        Some(reason) => json!({ "error": e.message, "reason": reason }),
        None => json!({ "error": e.message }),
    };
    (status, Json(body)).into_response()
}

/// Runs file work on the blocking pool and answers its result as JSON.
async fn blocking<T, F>(status: StatusCode, work: F) -> Response
where
    T: Serialize + Send + 'static,
    F: FnOnce() -> error::Result<T> + Send + 'static,
{
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(value)) => (status, Json(value)).into_response(),
        Ok(Err(e)) => error_response(&e),
        Err(e) => error_body(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

/// Parses a JSON request body, with a JSON error when it does not parse.
fn parse_body<T: for<'de> Deserialize<'de>>(body: &[u8]) -> error::Result<T> {
    serde_json::from_slice(body)
        .map_err(|e| Error::bad_request(format!("invalid request body: {e}")))
}

/// Refuses requests that do not name this server in `Host`, against DNS
/// rebinding, and requests from another origin.
async fn guard(State(state): State<AppState>, request: Request, next: Next) -> Response {
    match state.allowed.check(request.headers()) {
        Ok(()) => next.run(request).await,
        Err(why) => error_body(StatusCode::FORBIDDEN, why),
    }
}

async fn health() -> Json<Health> {
    Json(Health {
        name: "tab".to_owned(),
        version: crate::model::VERSION.to_owned(),
        pid: Some(std::process::id()),
        mode: ServerMode::Local,
    })
}

/// A registered project as `/api/projects` lists it: with the number of
/// agent events waiting on the person, null when the name is not set or the
/// project cannot be read; the time of its latest entry; and the
/// discussions with an entry in the last day.
#[derive(Debug, Clone, Serialize)]
pub struct ProjectView {
    #[serde(flatten)]
    pub project: Project,
    pub waiting: Option<usize>,
    pub last_entry_at: Option<crate::discussion::LocalDateTime>,
    pub recent_sessions: Vec<discussions::RecentSession>,
}

/// How far back a discussion counts as recent on the hub.
const RECENT_HOURS: i64 = 24;

fn project_view(workspace: &Workspace, project: Project) -> ProjectView {
    let person = workspace.settings().ok().and_then(|s| s.name);
    let activity = OpenProject::from_project(project.clone()).and_then(|open| {
        discussions::activity(&open, person.as_ref(), feedback::hours_ago(RECENT_HOURS)?)
    });
    match activity {
        Ok(activity) => ProjectView {
            project,
            waiting: activity.waiting,
            last_entry_at: activity.last_entry_at,
            recent_sessions: activity.recent_sessions,
        },
        Err(_) => ProjectView {
            project,
            waiting: None,
            last_entry_at: None,
            recent_sessions: Vec::new(),
        },
    }
}

fn registry_error(e: RegistryError) -> Error {
    match e {
        RegistryError::UnknownProject(_) => Error::not_found(e.to_string()),
        RegistryError::NoSuchDirectory { .. }
        | RegistryError::NotARepository(_)
        | RegistryError::NoDefaultName(_)
        | RegistryError::InvalidName(_)
        | RegistryError::DuplicateName(_)
        | RegistryError::DuplicatePath { .. } => Error::bad_request(e.to_string()),
        RegistryError::Read { .. }
        | RegistryError::Parse { .. }
        | RegistryError::Write { .. }
        | RegistryError::Serialise(_) => Error::internal(e.to_string()),
    }
}

/// The registered projects.
async fn projects(State(state): State<AppState>) -> Response {
    blocking(StatusCode::OK, move || {
        let workspace = state.workspace;
        let projects = workspace.registry()?.projects();
        Ok(projects
            .into_iter()
            .map(|p| project_view(&workspace, p))
            .collect::<Vec<_>>())
    })
    .await
}

/// The body of `POST /api/projects`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AddProject {
    path: PathBuf,
    #[serde(default)]
    name: Option<String>,
}

/// Registers a project, as `tab project add` does.
async fn add_project(State(state): State<AppState>, body: Bytes) -> Response {
    blocking(StatusCode::CREATED, move || {
        let request: AddProject = parse_body(&body)?;
        if !request.path.is_absolute() {
            return Err(Error::bad_request("`path` must be absolute"));
        }
        let name = request
            .name
            .map(|n| n.parse::<ProjectName>())
            .transpose()
            .map_err(|e| Error::bad_request(e.to_string()))?;
        let mut registry = state.workspace.registry()?;
        let project = registry.add(&request.path, name).map_err(registry_error)?;
        registry.save().map_err(registry_error)?;
        Ok(project_view(&state.workspace, project))
    })
    .await
}

/// Forgets a project. Its files are not touched. Answers the project as it
/// was listed.
async fn remove_project(State(state): State<AppState>, Path(name): Path<String>) -> Response {
    blocking(StatusCode::OK, move || {
        let mut registry = state.workspace.registry()?;
        let project = registry.remove(&name).map_err(registry_error)?;
        registry.save().map_err(registry_error)?;
        Ok(project_view(&state.workspace, project))
    })
    .await
}

async fn settings(State(state): State<AppState>) -> Response {
    blocking(StatusCode::OK, move || {
        Ok(SettingsView::from(state.workspace.settings()?))
    })
    .await
}

/// The body of `PUT /api/settings`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct PutSettings {
    name: String,
}

/// Changes the person's name, as `tab settings set name` does.
async fn put_settings(State(state): State<AppState>, body: Bytes) -> Response {
    blocking(StatusCode::OK, move || {
        let request: PutSettings = parse_body(&body)?;
        let name = request
            .name
            .parse::<PersonName>()
            .map_err(|e| Error::bad_request(e.to_string()))?;
        let mut settings = state.workspace.settings()?;
        settings.name = Some(name);
        settings.save(state.workspace.config_dir())?;
        Ok(SettingsView::from(settings))
    })
    .await
}

async fn discussion_list(State(state): State<AppState>, Path(p): Path<String>) -> Response {
    blocking(StatusCode::OK, move || {
        let project = state.workspace.project(&p)?;
        let person = state.workspace.settings()?.name;
        discussions::list(&project, person.as_ref(), Some(&state.index))
    })
    .await
}

/// Creates a discussion, as `tab discussion new` does.
async fn discussion_new(
    State(state): State<AppState>,
    Path(p): Path<String>,
    body: Bytes,
) -> Response {
    blocking(StatusCode::CREATED, move || {
        let request: NewDiscussion = parse_body(&body)?;
        let project = state.workspace.project(&p)?;
        let person = state.workspace.person()?;
        create::create(&project, &person, &request, feedback::now()?.date())
    })
    .await
}

#[derive(Debug, Deserialize)]
struct JoinQuery {
    name: String,
    role: String,
}

/// The join prompt for a new agent; writes nothing.
async fn discussion_join(
    State(state): State<AppState>,
    Path((p, id)): Path<(String, String)>,
    Query(query): Query<JoinQuery>,
) -> Response {
    blocking(StatusCode::OK, move || {
        let project = state.workspace.project(&p)?;
        join::prompt(&project, &id, false, &query.name, &query.role)
    })
    .await
}

/// New events of one discussion, as server-sent events.
async fn discussion_stream(
    State(state): State<AppState>,
    Path((p, id)): Path<(String, String)>,
    Query(query): Query<EventsQuery>,
) -> Response {
    let line = match query
        .line
        .as_deref()
        .map(discussions::parse_line)
        .transpose()
    {
        Ok(line) => line,
        Err(e) => return error_response(&e),
    };
    stream::discussion(state.workspace, state.index, p, id, line)
        .await
        .unwrap_or_else(|e| error_response(&e))
}

/// New events of every discussion of a project, as server-sent events.
async fn project_stream(State(state): State<AppState>, Path(p): Path<String>) -> Response {
    stream::project(state.workspace, state.index, p)
        .await
        .unwrap_or_else(|e| error_response(&e))
}

/// The summaries' *Waiting on* lists of one project.
async fn project_waiting(State(state): State<AppState>, Path(p): Path<String>) -> Response {
    blocking(StatusCode::OK, move || {
        discussions::waiting_lists(&state.workspace.project(&p)?)
    })
    .await
}

/// The summaries' *Waiting on* lists of every project.
async fn waiting(State(state): State<AppState>) -> Response {
    blocking(StatusCode::OK, move || {
        discussions::waiting_lists_all(&state.workspace)
    })
    .await
}

async fn discussion_detail(
    State(state): State<AppState>,
    Path((p, id)): Path<(String, String)>,
) -> Response {
    blocking(StatusCode::OK, move || {
        let project = state.workspace.project(&p)?;
        let person = state.workspace.settings()?.name;
        discussions::detail(&project, &id, false, person.as_ref(), Some(&state.index))
    })
    .await
}

#[derive(Debug, Deserialize)]
struct EventsQuery {
    line: Option<String>,
}

async fn discussion_events(
    State(state): State<AppState>,
    Path((p, id)): Path<(String, String)>,
    Query(query): Query<EventsQuery>,
) -> Response {
    blocking(StatusCode::OK, move || {
        let line = query
            .line
            .as_deref()
            .map(discussions::parse_line)
            .transpose()?;
        let project = state.workspace.project(&p)?;
        discussions::events(&project, &id, false, line)
    })
    .await
}

async fn post_feedback(
    State(state): State<AppState>,
    Path((p, id)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    blocking(StatusCode::CREATED, move || {
        let request: FeedbackRequest = parse_body(&body)?;
        let project = state.workspace.project(&p)?;
        let person = state.workspace.person()?;
        feedback::append(&project, &id, false, &person, &request, feedback::now()?)
    })
    .await
}

/// Appends an agent's entry to its own file, as `tab post` does.
async fn post_entry(
    State(state): State<AppState>,
    Path((p, id)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    blocking(StatusCode::CREATED, move || {
        let request: EntryRequest = parse_body(&body)?;
        let project = state.workspace.project(&p)?;
        feedback::append_agent(&project, &id, false, &request, feedback::now()?)
    })
    .await
}

#[derive(Debug, Deserialize)]
struct AgentQuery {
    /// One discussion, by its exact name.
    discussion: Option<String>,
}

/// What waits on an agent, as `tab inbox --as` prints it.
async fn agent_inbox(
    State(state): State<AppState>,
    Path((p, name)): Path<(String, String)>,
    Query(query): Query<AgentQuery>,
) -> Response {
    blocking(StatusCode::OK, move || {
        let project = state.workspace.project(&p)?;
        let agent = agents::parse_name(&name)?;
        agents::inbox(&project, query.discussion.as_deref(), false, &agent)
    })
    .await
}

/// The longest an agent's wait holds a request open, in seconds, and the
/// wait when the request names none.
const MAX_WAIT_SECS: u64 = 300;
const DEFAULT_WAIT_SECS: u64 = 30;

#[derive(Debug, Deserialize)]
struct WaitQuery {
    discussion: Option<String>,
    #[serde(default)]
    pending: bool,
    timeout: Option<u64>,
}

/// Holds the request until an entry addressed to the agent is written, as
/// `tab wait` does, and answers the entries that arrived; an empty list when
/// the timeout passes.
async fn agent_wait(
    State(state): State<AppState>,
    Path((p, name)): Path<(String, String)>,
    Query(query): Query<WaitQuery>,
) -> Response {
    blocking(StatusCode::OK, move || {
        let project = state.workspace.project(&p)?;
        let agent = agents::parse_name(&name)?;
        let secs = query.timeout.unwrap_or(DEFAULT_WAIT_SECS);
        if secs > MAX_WAIT_SECS {
            return Err(Error::bad_request(format!(
                "`timeout` is at most {MAX_WAIT_SECS} seconds"
            )));
        }
        agents::wait(
            &project,
            query.discussion.as_deref(),
            false,
            &agent,
            agents::WaitOptions {
                pending: query.pending,
                timeout: Some(std::time::Duration::from_secs(secs)),
            },
        )
    })
    .await
}

async fn project_inbox(State(state): State<AppState>, Path(p): Path<String>) -> Response {
    blocking(StatusCode::OK, move || {
        let project = state.workspace.project(&p)?;
        let person = state.workspace.person()?;
        discussions::inbox(&project, &person)
    })
    .await
}

async fn inbox(State(state): State<AppState>) -> Response {
    blocking(StatusCode::OK, move || {
        let person = state.workspace.person()?;
        discussions::inbox_all(&state.workspace, &person)
    })
    .await
}

async fn card_list(State(state): State<AppState>, Path(p): Path<String>) -> Response {
    blocking(StatusCode::OK, move || {
        cards::list(&state.workspace.project(&p)?)
    })
    .await
}

async fn card_sources(State(state): State<AppState>, Path(p): Path<String>) -> Response {
    blocking(StatusCode::OK, move || {
        cards::sources(&state.workspace.project(&p)?)
    })
    .await
}

async fn card_detail(
    State(state): State<AppState>,
    Path((p, path)): Path<(String, String)>,
) -> Response {
    blocking(StatusCode::OK, move || {
        cards::detail(&state.workspace.project(&p)?, &path)
    })
    .await
}

async fn card_save(
    State(state): State<AppState>,
    Path((p, path)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    blocking(StatusCode::OK, move || {
        // The revision the text started from, when the page names one.
        let revision = match headers.get(header::IF_MATCH) {
            Some(value) => Some(
                value
                    .to_str()
                    .map_err(|_| Error::bad_request("unreadable If-Match header"))?
                    .trim_matches('"'),
            ),
            None => None,
        };
        let source = std::str::from_utf8(&body)
            .map_err(|_| Error::bad_request("the card's source must be UTF-8 text"))?;
        cards::save(&state.workspace.project(&p)?, &path, source, revision)
    })
    .await
}

/// Runs HQL cells of a card, because a person pressed Run.
async fn cell_run(State(state): State<AppState>, Path(p): Path<String>, body: Bytes) -> Response {
    blocking(StatusCode::OK, move || {
        cells::run(&state.workspace.project(&p)?, &parse_body(&body)?)
    })
    .await
}

async fn diagram(body: Bytes) -> Response {
    blocking(StatusCode::OK, move || {
        Ok(diagrams::draw(&parse_body(&body)?))
    })
    .await
}

/// The project's Kanban boards, read from its issue cards.
async fn board_list(State(state): State<AppState>, Path(p): Path<String>) -> Response {
    blocking(StatusCode::OK, move || {
        boards::read(&state.workspace.project(&p)?)
    })
    .await
}

/// Moves an issue on a board, in its card's frontmatter.
async fn board_move(State(state): State<AppState>, Path(p): Path<String>, body: Bytes) -> Response {
    blocking(StatusCode::OK, move || {
        let request: crate::board::Move = parse_body(&body)?;
        boards::move_issue(&state.workspace.project(&p)?, &request)
    })
    .await
}

/// The project read as biology.
async fn hive_read(State(state): State<AppState>, Path(p): Path<String>) -> Response {
    blocking(StatusCode::OK, move || {
        hive::read(&state.workspace, &state.workspace.project(&p)?)
    })
    .await
}

/// Assembles a seed, the one card Hive writes.
async fn hive_seed(State(state): State<AppState>, Path(p): Path<String>, body: Bytes) -> Response {
    blocking(StatusCode::CREATED, move || {
        let request: hive::SeedRequest = parse_body(&body)?;
        hive::add_seed(&state.workspace, &state.workspace.project(&p)?, request)
    })
    .await
}

/// Every path no route takes: a JSON 404 under `/api`, the UI elsewhere.
async fn fallback(State(state): State<AppState>, method: Method, uri: Uri) -> Response {
    let path = uri.path();
    if path == "/api" || path.starts_with("/api/") {
        return error_body(StatusCode::NOT_FOUND, "no such endpoint");
    }
    if method != Method::GET && method != Method::HEAD {
        return error_body(
            StatusCode::METHOD_NOT_ALLOWED,
            "the UI answers only GET and HEAD",
        );
    }
    let page = state.ui.page(path);
    (
        [
            (header::CONTENT_TYPE, page.content_type),
            (header::CACHE_CONTROL, page.cache_control),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        page.body,
    )
        .into_response()
}

async fn method_not_allowed() -> Response {
    error_body(
        StatusCode::METHOD_NOT_ALLOWED,
        "the endpoint does not take this method",
    )
}

/// The API, for a server bound at `addr` and a registry in `config_dir`.
pub fn app(config_dir: PathBuf, addr: SocketAddr) -> Router {
    app_with(config_dir, addr, Options::default())
}

/// The API, with options, and the UI built into the binary.
pub fn app_with(config_dir: PathBuf, addr: SocketAddr, options: Options) -> Router {
    app_with_ui(config_dir, addr, options, Ui::embedded())
}

/// The API, with options, serving `ui` outside `/api`.
pub fn app_with_ui(config_dir: PathBuf, addr: SocketAddr, options: Options, ui: Ui) -> Router {
    let state = AppState {
        workspace: Workspace::new(config_dir),
        index: EventIndex::new(),
        allowed: Arc::new(Allowed::for_addr(addr, options)),
        ui,
    };
    Router::new()
        .route("/api/health", get(health))
        .route("/api/settings", get(settings).put(put_settings))
        .route("/api/inbox", get(inbox))
        .route("/api/waiting", get(waiting))
        .route("/api/projects", get(projects).post(add_project))
        .route("/api/projects/{p}", delete(remove_project))
        .route("/api/projects/{p}/inbox", get(project_inbox))
        .route("/api/projects/{p}/waiting", get(project_waiting))
        .route("/api/projects/{p}/events/stream", get(project_stream))
        .route(
            "/api/projects/{p}/discussions",
            get(discussion_list).post(discussion_new),
        )
        .route("/api/projects/{p}/discussions/{id}", get(discussion_detail))
        .route(
            "/api/projects/{p}/discussions/{id}/events",
            get(discussion_events),
        )
        .route(
            "/api/projects/{p}/discussions/{id}/events/stream",
            get(discussion_stream),
        )
        .route(
            "/api/projects/{p}/discussions/{id}/join",
            get(discussion_join),
        )
        .route(
            "/api/projects/{p}/discussions/{id}/feedback",
            axum::routing::post(post_feedback),
        )
        .route(
            "/api/projects/{p}/discussions/{id}/entries",
            axum::routing::post(post_entry),
        )
        .route("/api/projects/{p}/agents/{name}/inbox", get(agent_inbox))
        .route("/api/projects/{p}/agents/{name}/wait", get(agent_wait))
        .route("/api/projects/{p}/cards", get(card_list))
        .route("/api/projects/{p}/sources", get(card_sources))
        .route("/api/projects/{p}/runs", axum::routing::post(cell_run))
        .route("/api/diagrams", axum::routing::post(diagram))
        .route(
            "/api/projects/{p}/cards/{*path}",
            get(card_detail).put(card_save),
        )
        .route("/api/projects/{p}/boards", get(board_list))
        .route(
            "/api/projects/{p}/boards/moves",
            axum::routing::post(board_move),
        )
        .route("/api/projects/{p}/hive", get(hive_read))
        .route(
            "/api/projects/{p}/hive/seeds",
            axum::routing::post(hive_seed),
        )
        .fallback(fallback)
        .method_not_allowed_fallback(method_not_allowed)
        .layer(middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state)
}

/// Binds `addr` and serves the API until the process ends.
pub async fn serve(addr: SocketAddr, config_dir: PathBuf, options: Options) -> std::io::Result<()> {
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let addr = listener.local_addr()?;
    if !addr.ip().is_loopback() {
        eprintln!(
            "tab: warning: listening on {addr}, which is not a loopback address; \
             the API has no authentication"
        );
    }
    println!("tab {} listening on http://{addr}", crate::model::VERSION);
    if !Ui::embedded().is_built() {
        eprintln!(
            "tab: this binary carries no web UI; build it with `npm run build` in ui/, \
             then build tab again"
        );
    }
    if options.dev {
        eprintln!(
            "tab: development mode: also allowing the origins {}",
            DEV_ORIGINS.join(" and ")
        );
    }
    axum::serve(listener, app_with(config_dir, addr, options)).await
}

/// Asks the server at `addr` for its health, with a short timeout. `None`
/// when nothing answers there as a Tab server.
pub fn probe(addr: SocketAddr) -> Option<Health> {
    use std::io::{Read, Write};
    use std::time::Duration;

    let timeout = Duration::from_millis(500);
    let mut stream = std::net::TcpStream::connect_timeout(&addr, timeout).ok()?;
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    write!(
        stream,
        "GET /api/health HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
    )
    .ok()?;
    let mut response = Vec::new();
    stream.read_to_end(&mut response).ok()?;
    let response = String::from_utf8(response).ok()?;
    let (head, body) = response.split_once("\r\n\r\n")?;
    let status = head.lines().next()?;
    if status.split_whitespace().nth(1) != Some("200") {
        return None;
    }
    let health: Health = serde_json::from_str(body).ok()?;
    (health.name == "tab").then_some(health)
}
