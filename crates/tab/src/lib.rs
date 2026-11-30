//! The Tab local application: the command line, the project registry, and
//! the HTTP API the web UI talks to under `/api`.

#![forbid(unsafe_code)]

pub mod background;
pub mod cards;
pub mod cli;
pub mod config;
pub mod discussions;
pub mod error;
pub mod feedback;
pub mod projects;
pub mod server;
pub mod settings;
pub mod ui;
pub mod workspace;
