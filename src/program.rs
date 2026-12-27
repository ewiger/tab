//! Running a program Tab does not carry: `hql`, `d2` and `merman-cli`. Each
//! is found, run without a shell, given its input, and stopped when it takes
//! too long. What a card's own code does happens in a [`Sandbox`].

use std::ffi::OsString;
use std::fmt::Write as _;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Why a program gave no answer.
#[derive(Debug)]
pub enum RunError {
    TooLong(Duration),
    Io(io::Error),
}

impl From<io::Error> for RunError {
    fn from(e: io::Error) -> Self {
        Self::Io(e)
    }
}

/// The person's home directory, with symbolic links followed.
fn home() -> Option<PathBuf> {
    std::env::home_dir()?.canonicalize().ok()
}

/// Finds a program: the one `variable` names, else the one on the `PATH`,
/// else the one the HyperMarkDown extension of VS Code carries.
pub fn find(name: &str, variable: &str) -> Option<PathBuf> {
    if let Some(named) = std::env::var_os(variable).filter(|p| !p.is_empty()) {
        return PathBuf::from(named).canonicalize().ok();
    }
    let on_path = std::env::var_os("PATH")
        .into_iter()
        .flat_map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name));
    on_path
        .chain(carried(name))
        .find_map(|p| p.canonicalize().ok().filter(|p| p.is_file()))
}

/// The program in each installed version of the extension, the newest first.
fn carried(name: &str) -> Vec<PathBuf> {
    let Some(extensions) = home().map(|h| h.join(".vscode/extensions")) else {
        return Vec::new();
    };
    let mut found: Vec<_> = std::fs::read_dir(extensions)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("hypermarkdown.hmd-")
        })
        .map(|e| {
            let written = e.metadata().and_then(|m| m.modified()).ok();
            (written, e.path().join("toolchain/bin").join(name))
        })
        .collect();
    found.sort();
    found.into_iter().rev().map(|(_, path)| path).collect()
}

/// What a program may reach: the system, the folders named here, and nothing
/// else of the person's. It writes no file, starts no program and has no
/// network, whatever the text it is given says.
#[derive(Debug, Default)]
pub struct Sandbox {
    /// Folders below the home or a temporary directory it may read.
    pub reads: Vec<PathBuf>,
}

/// The tool that applies a profile. It is a part of macOS.
const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

impl Sandbox {
    /// Whether this system can hold a program to a sandbox.
    pub fn available() -> bool {
        cfg!(target_os = "macos") && Path::new(SANDBOX_EXEC).is_file()
    }

    fn profile(&self, program: &Path) -> String {
        let program = quoted(program);
        let mut p = String::from("(version 1)\n(allow default)\n(deny network*)\n");
        p.push_str("(deny process-fork)\n(deny process-exec*)\n");
        let _ = writeln!(p, "(allow process-exec* (literal {program}))");
        p.push_str("(deny file-write*)\n(allow file-write* (literal \"/dev/null\"))\n");
        p.push_str("(deny appleevent-send)\n(deny signal)\n");
        // Other programs' services, the clipboard and the keychain among them.
        p.push_str("(deny mach-lookup)\n(allow mach-lookup (global-name \"com.apple.system.opendirectoryd.libinfo\") (global-name \"com.apple.fonts\"))\n");
        p.push_str("(deny file-read-data (subpath \"/Users\") (subpath \"/Volumes\") (subpath \"/private/tmp\") (subpath \"/private/var/folders\")");
        if let Some(home) = home() {
            let _ = write!(p, " (subpath {})", quoted(&home));
        }
        let _ = write!(p, ")\n(allow file-read-data (literal {program})");
        for folder in &self.reads {
            let _ = write!(p, " (subpath {})", quoted(folder));
        }
        // Secrets of a project stay closed, as they are in the editor.
        p.push_str(")\n(deny file-read-data (regex #\"/\\.env[^/]*$\") (regex #\"/\\.git/\"))\n");
        p
    }

    /// The command that runs `program` in the sandbox, with none of Tab's
    /// environment but what a program needs to start.
    pub fn command(&self, program: &Path) -> Command {
        let mut command = if Self::available() {
            let mut c = Command::new(SANDBOX_EXEC);
            c.arg("-p").arg(self.profile(program)).arg(program);
            c
        } else {
            Command::new(program)
        };
        let keep = ["PATH", "HOME", "LANG", "LC_ALL", "TZ"];
        let kept: Vec<(&str, OsString)> = keep
            .iter()
            .filter_map(|name| std::env::var_os(name).map(|value| (*name, value)))
            .collect();
        command.env_clear().envs(kept);
        command
    }
}

/// A path as a string of a sandbox profile.
fn quoted(path: &Path) -> String {
    let text = path.to_string_lossy();
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Runs a command, giving it `input`, and ends it when it takes longer than
/// `limit`.
pub fn run(command: &mut Command, input: &[u8], limit: Duration) -> Result<Output, RunError> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdin = child.stdin.take();
    let input = input.to_vec();
    // A program that ends before it has read everything closes the pipe. Its
    // exit status says what happened, so the failed write does not matter.
    let writer = thread::spawn(move || {
        if let Some(mut stdin) = stdin {
            let _ = stdin.write_all(&input);
        }
    });
    let output = finish(child, limit);
    let _ = writer.join();
    output
}

/// Waits for the child, reading both of its outputs.
fn finish(mut child: Child, limit: Duration) -> Result<Output, RunError> {
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() > limit {
            child.kill()?;
            child.wait()?;
            return Err(RunError::TooLong(limit));
        }
        thread::sleep(Duration::from_millis(2));
    };
    Ok(Output {
        status,
        stdout: collect(out)?,
        stderr: collect(err)?,
    })
}

type Reader = JoinHandle<io::Result<Vec<u8>>>;

fn drain(pipe: Option<impl Read + Send + 'static>) -> Reader {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            pipe.read_to_end(&mut bytes)?;
        }
        Ok(bytes)
    })
}

fn collect(reader: Reader) -> io::Result<Vec<u8>> {
    reader
        .join()
        .map_err(|_| io::Error::other("the program's output could not be read"))?
}
