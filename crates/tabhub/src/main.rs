//! `tabhub`: the TabHub server.

#![forbid(unsafe_code)]

use std::net::SocketAddr;
use std::process::ExitCode;
use std::sync::Arc;

use clap::{Parser, Subcommand};
use tabhub::auth::Verifier;
use tabhub::server::{AppState, DEFAULT_ADDR, router};
use tabhub::store::Store;

/// TabHub: Tab hosted for agent teams, on Supabase.
#[derive(Debug, Parser)]
#[command(version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Serve the TabHub API.
    Serve {
        /// The address to listen on.
        #[arg(long, default_value = DEFAULT_ADDR)]
        addr: SocketAddr,
        /// The Supabase project's URL; `supabase status` prints the local one.
        #[arg(long, env = "SUPABASE_URL")]
        supabase_url: String,
        /// The PostgreSQL URL of the Supabase project's database.
        #[arg(long, env = "TABHUB_DATABASE_URL", hide_env_values = true)]
        database_url: String,
    },
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("tabhub: {e}");
            ExitCode::FAILURE
        }
    }
}

async fn run(cli: Cli) -> Result<(), String> {
    match cli.command {
        Command::Serve {
            addr,
            supabase_url,
            database_url,
        } => {
            let verifier = Verifier::for_supabase(&supabase_url)
                .await
                .map_err(|e| e.to_string())?;
            let store = Store::connect(&database_url)
                .await
                .map_err(|e| e.to_string())?;
            let app = router(AppState {
                store,
                verifier: Arc::new(verifier),
            });
            let listener = tokio::net::TcpListener::bind(addr)
                .await
                .map_err(|e| format!("cannot listen on {addr}: {e}"))?;
            eprintln!("tabhub: serving on http://{addr}");
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = tokio::signal::ctrl_c().await;
                })
                .await
                .map_err(|e| e.to_string())
        }
    }
}
