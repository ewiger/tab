//! The command line: parsing, and running each command.
//!
//! Every command that reads prints text for a person by default and JSON
//! with `--json`, a list as JSON Lines. The exit code is `0` on success, `1`
//! when the command failed, and `2` when it was called wrongly. Errors go to
//! standard error only.

mod discussion;
mod open;
mod project;
mod serve;
mod settings;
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
        /// Also allow the UI's development server (Vite, on port 5173) as an
        /// origin.
        #[arg(long)]
        dev: bool,
    },
    /// Open the UI on the project at PATH, or on the hub when PATH is in no
    /// registered project; start the server in the background first if none
    /// answers.
    Open {
        /// A directory inside a registered project; the innermost project
        /// that holds it is opened.
        #[arg(default_value = ".")]
        path: PathBuf,
        /// The address the server is looked for at, and started on.
        #[arg(long, env = "TAB_ADDR", default_value = DEFAULT_ADDR)]
        addr: SocketAddr,
        /// Print the URL without opening a browser.
        #[arg(long)]
        no_browser: bool,
    },
    /// Stop the server `tab open` started in the background.
    Stop {
        /// The address of the server to stop.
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
    /// Show and change the person's settings.
    #[command(subcommand)]
    Settings(SettingsCommand),
    /// The current project's discussions.
    #[command(subcommand)]
    Discussion(DiscussionCommand),
    /// Print a discussion's events, in stream order.
    Events {
        /// The discussion's folder name, or a unique prefix of it.
        discussion: String,
        /// Print one line only.
        #[arg(long, value_enum)]
        line: Option<LineArg>,
        /// Keep running, and print new events as the files grow, until
        /// interrupted. Diagnostics, such as a rewritten entry, go to
        /// standard error.
        #[arg(long)]
        follow: bool,
        /// The project; defaults to the one that holds the current directory.
        #[arg(long)]
        project: Option<String>,
    },
    /// Append the person's feedback to a discussion; the body is read from
    /// standard input.
    Feedback {
        /// The discussion's folder name, or a unique prefix of it.
        discussion: String,
        /// The participants it is addressed to, comma-separated, or `all`.
        #[arg(long, required = true, value_delimiter = ',')]
        to: Vec<String>,
        /// The identifier of the event it answers, `<discussion>/<author>/<n>`.
        #[arg(long)]
        re: Option<String>,
        /// The kind of feedback; `note` when left out.
        #[arg(long, value_enum)]
        kind: Option<KindArg>,
        /// The entry's subject, the text of its heading.
        #[arg(long)]
        subject: String,
        /// The project; defaults to the one that holds the current directory.
        #[arg(long)]
        project: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
enum SettingsCommand {
    /// The settings.
    Show,
    /// Change one setting.
    Set {
        /// The setting.
        #[arg(value_enum)]
        key: SettingKey,
        /// Its new value.
        value: String,
    },
}

/// The settings that can be set.
#[derive(Debug, Clone, Copy, clap::ValueEnum)]
enum SettingKey {
    /// The lowercase name the person writes feedback as.
    Name,
}

#[derive(Debug, Subcommand)]
enum DiscussionCommand {
    /// The project's discussions, newest first.
    List {
        /// The project; defaults to the one that holds the current directory.
        #[arg(long)]
        project: Option<String>,
    },
    /// Create a discussion folder from the template: `index.hmd` with the
    /// goal, the roster and the protocol, an empty `summary.hmd`, and
    /// `feedback/`.
    New {
        /// The subject's slug, such as `ui-shell`.
        slug: String,
        /// The discussion's goal, one paragraph.
        #[arg(long)]
        goal: String,
        /// The orchestrating agent's name, added to the roster.
        #[arg(long)]
        orchestrator: Option<String>,
        /// The title; from the slug when left out.
        #[arg(long)]
        title: Option<String>,
        /// The project; defaults to the one that holds the current directory.
        #[arg(long)]
        project: Option<String>,
    },
    /// Print the prompt that brings a new agent into a discussion. Writes
    /// nothing.
    Join {
        /// The discussion's folder name, or a unique prefix of it.
        discussion: String,
        /// The name the agent takes: the stem of its file.
        #[arg(long)]
        name: String,
        /// The agent's role, such as `orchestrator`, `worker: the parser` or
        /// `reviewer`.
        #[arg(long)]
        role: String,
        /// The project; defaults to the one that holds the current directory.
        #[arg(long)]
        project: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, clap::ValueEnum)]
enum LineArg {
    Agent,
    Human,
}

impl From<LineArg> for tab_discussion::Line {
    fn from(line: LineArg) -> Self {
        match line {
            LineArg::Agent => Self::Agent,
            LineArg::Human => Self::Human,
        }
    }
}

#[derive(Debug, Clone, Copy, clap::ValueEnum)]
enum KindArg {
    Decision,
    Correction,
    Approval,
    Question,
    Note,
}

impl From<KindArg> for tab_discussion::FeedbackKind {
    fn from(kind: KindArg) -> Self {
        match kind {
            KindArg::Decision => Self::Decision,
            KindArg::Correction => Self::Correction,
            KindArg::Approval => Self::Approval,
            KindArg::Question => Self::Question,
            KindArg::Note => Self::Note,
        }
    }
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
        Some(Command::Serve { addr, dev }) => serve::run(addr, dev),
        Some(Command::Open {
            path,
            addr,
            no_browser,
        }) => open::open(&path, addr, no_browser, cli.json),
        Some(Command::Stop { addr }) => open::stop(addr, cli.json),
        Some(Command::Status { addr }) => status::run(addr, cli.json),
        Some(Command::Project(command)) => project::run(command, cli.json),
        Some(Command::Settings(command)) => settings::run(command, cli.json),
        Some(Command::Discussion(DiscussionCommand::List { project })) => {
            discussion::list(project.as_deref(), cli.json)
        }
        Some(Command::Discussion(DiscussionCommand::New {
            slug,
            goal,
            orchestrator,
            title,
            project,
        })) => discussion::new(
            crate::create::NewDiscussion {
                slug,
                goal,
                orchestrator,
                title,
            },
            project.as_deref(),
            cli.json,
        ),
        Some(Command::Discussion(DiscussionCommand::Join {
            discussion,
            name,
            role,
            project,
        })) => discussion::join(&discussion, &name, &role, project.as_deref(), cli.json),
        Some(Command::Events {
            discussion,
            line,
            follow,
            project,
        }) => discussion::events(
            &discussion,
            line.map(Into::into),
            follow,
            project.as_deref(),
            cli.json,
        ),
        Some(Command::Feedback {
            discussion,
            to,
            re,
            kind,
            subject,
            project,
        }) => discussion::feedback(
            &discussion,
            crate::feedback::FeedbackRequest {
                to,
                re,
                kind: kind.map(Into::into),
                subject,
                body: String::new(),
                author: None,
            },
            project.as_deref(),
            cli.json,
        ),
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
