//! The Tab local application: the command line, the project registry, and
//! the HTTP API the web UI talks to under `/api`.

#![forbid(unsafe_code)]

pub mod cli;
pub mod config;
pub mod projects;
pub mod server;
