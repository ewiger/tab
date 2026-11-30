//! The local server: the HTTP API under `/api`.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router, routing::get};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::projects::{Project, Registry};

/// The address the server binds when neither `--addr` nor `TAB_ADDR` names
/// one. Loopback only: the local application is not reachable from other
/// machines.
pub const DEFAULT_ADDR: &str = "127.0.0.1:7340";

/// The body of `GET /api/health`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Health {
    pub name: String,
    pub version: String,
}

/// The `Host` values and origins the server answers: its bound address, and
/// `localhost` on the same port.
#[derive(Debug)]
struct Allowed {
    hosts: Vec<String>,
    origins: Vec<String>,
}

impl Allowed {
    fn for_addr(addr: SocketAddr) -> Self {
        let hosts = vec![addr.to_string(), format!("localhost:{}", addr.port())];
        let origins = hosts.iter().map(|h| format!("http://{h}")).collect();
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
    config_dir: Arc<PathBuf>,
    allowed: Arc<Allowed>,
}

fn error(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into() }))).into_response()
}

/// Refuses requests that do not name this server in `Host`, against DNS
/// rebinding, and requests from another origin.
async fn guard(State(state): State<AppState>, request: Request, next: Next) -> Response {
    match state.allowed.check(request.headers()) {
        Ok(()) => next.run(request).await,
        Err(why) => error(StatusCode::FORBIDDEN, why),
    }
}

async fn health() -> Json<Health> {
    Json(Health {
        name: "tab".to_owned(),
        version: tab_core::VERSION.to_owned(),
    })
}

/// The registered projects. The registry is read on every request, so a
/// project added or removed from the command line shows without a restart.
async fn projects(State(state): State<AppState>) -> Response {
    let dir = Arc::clone(&state.config_dir);
    let read = tokio::task::spawn_blocking(move || Registry::load(&dir).map(|r| r.projects()));
    match read.await {
        Ok(Ok(projects)) => Json::<Vec<Project>>(projects).into_response(),
        Ok(Err(e)) => error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        Err(e) => error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

/// The API, for a server bound at `addr` and a registry in `config_dir`.
pub fn app(config_dir: PathBuf, addr: SocketAddr) -> Router {
    let state = AppState {
        config_dir: Arc::new(config_dir),
        allowed: Arc::new(Allowed::for_addr(addr)),
    };
    Router::new()
        .route("/api/health", get(health))
        .route("/api/projects", get(projects))
        .layer(middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state)
}

/// Binds `addr` and serves the API until the process ends.
pub async fn serve(addr: SocketAddr, config_dir: PathBuf) -> std::io::Result<()> {
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let addr = listener.local_addr()?;
    if !addr.ip().is_loopback() {
        eprintln!(
            "tab: warning: listening on {addr}, which is not a loopback address; \
             the API has no authentication"
        );
    }
    println!("tab {} listening on http://{addr}", tab_core::VERSION);
    axum::serve(listener, app(config_dir, addr)).await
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
