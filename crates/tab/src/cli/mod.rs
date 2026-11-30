//! The command line: parsing, and running each command.
//!
//! Every command that reads prints text for a person by default and JSON
//! with `--json`, a list as JSON Lines. The exit code is `0` on success, `1`
//! when the command failed, and `2` when it was called wrongly. Errors go to
//! standard error only.

mod project;
mod serve;
mod status;

use std::io::{self, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;

use clap::{CommandFactory, Parser, Subcommand};
use serde::Serialize;

use crate::projects::ProjectName;
use crate::server::DEFAULT_ADDR;

type CliResult = Result<(), Box<dyn std::error::Error>>;

/// Tab: coordinate several agents and people on one project.
#[derive(Debug, Parser)]
#[command(name = "tab", version)]
pub struct Cli {
    /// Print JSON for programs instead of text; lists as JSON Lines.
    #[arg(long, global = true)]
    json: bool,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Run the local server in the foreground.
    Serve {
        /// The address to bind. Binding anything but loopback exposes an API
        /// without authentication.
        #[arg(long, env = "TAB_ADDR", default_value = DEFAULT_ADDR)]
        addr: SocketAddr,
    },
    /// Whether the server runs, where, and the registered projects.
    Status {
        /// The address the server is looked for at.
        #[arg(long, env = "TAB_ADDR", default_value = DEFAULT_ADDR)]
        addr: SocketAddr,
    },
    /// Register, list, and forget projects.
    #[command(subcommand)]
    Project(ProjectCommand),
}

#[derive(Debug, Subcommand)]
enum ProjectCommand {
    /// Register the Git repository that contains PATH, by its root.
    Add {
        /// A directory inside the repository.
        #[arg(default_value = ".")]
        path: PathBuf,
        /// The project's name; defaults to the repository directory's name.
        #[arg(long)]
        name: Option<ProjectName>,
    },
    /// The registered projects.
    List,
    /// Forget a project. Its files are not touched.
    Remove {
        /// The project's name.
        name: String,
    },
}

/// Parses the arguments and runs the command.
pub fn main() -> ExitCode {
    // clap prints usage errors itself, to standard error, with exit code 2.
    let cli = Cli::parse();
    let result = match cli.command {
        None => print_help(),
        Some(Command::Serve { addr }) => serve::run(addr),
        Some(Command::Status { addr }) => status::run(addr, cli.json),
        Some(Command::Project(command)) => project::run(command, cli.json),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("tab: error: {e}");
            ExitCode::FAILURE
        }
    }
}

fn print_help() -> CliResult {
    let help = Cli::command().render_help();
    write!(io::stdout().lock(), "{help}")?;
    Ok(())
}

/// Prints one value as one line of JSON.
fn print_json(value: &impl Serialize) -> CliResult {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, value)?;
    writeln!(out)?;
    Ok(())
}
