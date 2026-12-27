//! Drawing the diagrams of cards with `d2` and `merman-cli`, in a sandbox:
//! a diagram's text comes from a card, and nobody has vetted it.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::program::{self, RunError, Sandbox};

/// The most a diagram's text may hold, as in HyperMarkDown.
const MAX_SOURCE: usize = 64 * 1024;
const LIMIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    D2,
    Mermaid,
}

/// The body of `POST /api/diagrams`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiagramRequest {
    pub engine: Engine,
    pub source: String,
}

/// A drawing, or why there is none. A page shows the drawing as an image,
/// where nothing it contains can run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Drawing {
    Svg(String),
    Failure(String),
}

impl Engine {
    fn program(self) -> (&'static str, &'static str) {
        match self {
            Self::D2 => ("d2", "TAB_D2"),
            Self::Mermaid => ("merman-cli", "TAB_MERMAN"),
        }
    }

    fn install(self) -> &'static str {
        match self {
            Self::D2 => {
                "D2 diagrams are drawn by d2, which is not installed: see https://d2lang.com, or name it in TAB_D2"
            }
            Self::Mermaid => {
                "Mermaid diagrams are drawn by merman-cli, which is not installed: `cargo install merman-cli`, or name it in TAB_MERMAN"
            }
        }
    }

    /// The arguments that make it read the source from its input and write
    /// SVG to its output, and leave out what the source points at.
    fn args(self) -> &'static [&'static str] {
        match self {
            Self::D2 => &["--bundle=false", "-", "-"],
            // Labels as SVG text, since an image shows no HTML; measured with
            // the fonts of this machine, since a box is as wide as its label.
            Self::Mermaid => &[
                "render",
                "-",
                "--format",
                "svg",
                "--svg-pipeline",
                "resvg-safe",
                "--font-measurement",
                "native",
                "--resource-profile",
                "constrained",
                "--resource-limit",
                "max_layout_work_units=250000",
                "--quiet",
            ],
        }
    }
}

/// Draws one diagram.
pub fn draw(request: &DiagramRequest) -> Drawing {
    let engine = request.engine;
    if request.source.len() > MAX_SOURCE {
        return Drawing::Failure("the diagram is longer than 64 KiB".to_owned());
    }
    let (name, variable) = engine.program();
    let Some(path) = program::find(name, variable) else {
        return Drawing::Failure(engine.install().to_owned());
    };
    let fonts = std::env::home_dir().map(|h| h.join("Library/Fonts"));
    let sandbox = Sandbox {
        reads: fonts.into_iter().collect(),
    };
    let mut command = sandbox.command(&path);
    command.args(engine.args()).current_dir("/");
    match program::run(&mut command, request.source.as_bytes(), LIMIT) {
        Ok(out) if out.status.success() => {
            Drawing::Svg(String::from_utf8_lossy(&out.stdout).into_owned())
        }
        Ok(out) => {
            let said = String::from_utf8_lossy(&out.stderr);
            let said = said.trim();
            Drawing::Failure(if said.is_empty() {
                format!("{name} did not draw it, and gave no reason")
            } else {
                said.to_owned()
            })
        }
        Err(RunError::TooLong(limit)) => Drawing::Failure(format!(
            "{name} was ended after {} seconds",
            limit.as_secs()
        )),
        Err(RunError::Io(e)) => Drawing::Failure(format!("{name} did not run: {e}")),
    }
}
