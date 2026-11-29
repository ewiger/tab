//! `tab` — the TabHub local application.
//!
//! A thin binary: it binds the HTTP API on a loopback address. The web UI in
//! `ui/` talks to it under `/api`.

#![forbid(unsafe_code)]

use std::net::SocketAddr;

use axum::{Json, Router, routing::get};
use serde_json::{Value, json};

/// The address the server binds when `TAB_ADDR` is not set. Loopback only:
/// the local application is not reachable from other machines.
const DEFAULT_ADDR: &str = "127.0.0.1:7340";

async fn health() -> Json<Value> {
    Json(json!({ "name": "tabhub", "version": tab_core::VERSION }))
}

fn app() -> Router {
    Router::new().route("/api/health", get(health))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let addr: SocketAddr = std::env::var("TAB_ADDR")
        .unwrap_or_else(|_| DEFAULT_ADDR.to_owned())
        .parse()?;
    let listener = tokio::net::TcpListener::bind(addr).await?;
    println!("tab {} listening on http://{addr}", tab_core::VERSION);
    axum::serve(listener, app()).await?;
    Ok(())
}
