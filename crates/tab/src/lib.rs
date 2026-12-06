//! The Tab local application: the command line, the project registry, and
//! the HTTP API the web UI talks to under `/api`.

#![forbid(unsafe_code)]

pub mod agents;
pub mod background;
pub mod boards;
pub mod cards;
pub mod cli;
pub mod config;
pub mod create;
pub mod discussions;
pub mod error;
pub mod feedback;
pub mod follow;
pub mod hive;
pub mod index;
pub mod join;
pub mod projects;
pub mod protocol;
pub mod server;
pub mod settings;
pub mod stream;
pub mod ui;
pub mod workspace;
