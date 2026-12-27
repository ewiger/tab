//! The Tab local application: the command line, the project registry, and
//! the HTTP API the web UI talks to under `/api`.

#![forbid(unsafe_code)]

pub mod agents;
pub mod background;
pub mod board;
pub mod cards;
pub mod cells;
pub mod cli;
pub mod config;
pub mod create;
pub mod diagrams;
pub mod discussion;
pub mod discussions;
pub mod error;
pub mod feedback;
pub mod follow;
pub mod hive;
pub mod index;
pub mod join;
pub mod model;
pub mod program;
pub mod projects;
pub mod protocol;
pub mod server;
pub mod settings;
pub mod stream;
pub mod ui;
pub mod vault;
pub mod workspace;
