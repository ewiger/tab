//! The server `tab open` starts in the background, and `tab stop` stops.
//!
//! For each address it starts a server on, Tab keeps two files in its
//! configuration directory, named after the address
//! (`server-127.0.0.1-7340.pid` and `.log`): the server's process id, and
//! what it printed. `tab stop` stops only the process recorded there, and
//! only while `/api/health` at that address answers with the same process
//! id.

use std::fs::{self, OpenOptions};
use std::io;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::server::{Health, probe};

/// How long a starting server has to answer `/api/health`, and a stopping
/// one to stop answering.
pub const WAIT: Duration = Duration::from_secs(5);

const POLL: Duration = Duration::from_millis(50);

/// What can go wrong starting or stopping the background server.
#[derive(Debug, thiserror::Error)]
pub enum BackgroundError {
    #[error("cannot {what} {path}: {source}")]
    File {
        what: &'static str,
        path: PathBuf,
        source: io::Error,
    },
    #[error("cannot start `tab serve`: {0}")]
    Spawn(io::Error),
    #[error(
        "the server did not answer at http://{addr} within {secs} s; see {log}",
        secs = WAIT.as_secs(),
        log = log.display()
    )]
    StartTimeout { addr: SocketAddr, log: PathBuf },
    #[error("the server exited before answering at http://{addr} ({status}); see {log}", log = log.display())]
    Exited {
        addr: SocketAddr,
        status: std::process::ExitStatus,
        log: PathBuf,
    },
    #[error("the server at http://{addr} was not started by `tab open`; stop it where it runs")]
    NotStartedByOpen { addr: SocketAddr },
    #[error(
        "the server at http://{addr} is not the one `tab open` started \
         (recorded process {recorded}, the server is {}); stop it where it runs",
        running.map_or_else(|| "unknown".to_owned(), |p| format!("process {p}"))
    )]
    OtherServer {
        addr: SocketAddr,
        recorded: u32,
        running: Option<u32>,
    },
    #[error("cannot stop process {pid}: {why}")]
    Kill { pid: u32, why: String },
    #[error(
        "the server at http://{addr} still answers {secs} s after it was told to stop",
        secs = WAIT.as_secs()
    )]
    StopTimeout { addr: SocketAddr },
}

type Result<T> = std::result::Result<T, BackgroundError>;

/// The stem of the files kept for a server at `addr`: its address with
/// anything but letters, digits and dots turned into `-`.
fn stem(addr: SocketAddr) -> String {
    let address: String = addr
        .ip()
        .to_string()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!("server-{address}-{}", addr.port())
}

/// The file that records the process id of the server at `addr`.
pub fn pid_file(config_dir: &Path, addr: SocketAddr) -> PathBuf {
    config_dir.join(format!("{}.pid", stem(addr)))
}

/// The file the server at `addr` writes its output to.
pub fn log_file(config_dir: &Path, addr: SocketAddr) -> PathBuf {
    config_dir.join(format!("{}.log", stem(addr)))
}

/// The recorded process id of the server at `addr`, if one is recorded.
pub fn recorded(config_dir: &Path, addr: SocketAddr) -> Result<Option<u32>> {
    let path = pid_file(config_dir, addr);
    match fs::read_to_string(&path) {
        // A file that does not hold a process id records nothing.
        Ok(text) => Ok(text.trim().parse().ok()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(source) => Err(BackgroundError::File {
            what: "read",
            path,
            source,
        }),
    }
}

fn forget(config_dir: &Path, addr: SocketAddr) -> Result<()> {
    let path = pid_file(config_dir, addr);
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(source) => Err(BackgroundError::File {
            what: "remove",
            path,
            source,
        }),
    }
}

/// How the server was found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    /// A server already answered.
    Running(Health),
    /// None answered, and this one was started, with its process id.
    Started { pid: u32, log: PathBuf },
}

/// Finds the server at `addr` through `/api/health`, or starts `tab serve`
/// there in the background, as a process of its own, and waits until it
/// answers.
pub fn find_or_start(config_dir: &Path, addr: SocketAddr) -> Result<Found> {
    if let Some(health) = probe(addr) {
        return Ok(Found::Running(health));
    }
    let log = log_file(config_dir, addr);
    let file_err = |what, source| BackgroundError::File {
        what,
        path: log.clone(),
        source,
    };
    fs::create_dir_all(config_dir).map_err(|e| file_err("create the directory of", e))?;
    let out = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log)
        .map_err(|e| file_err("open", e))?;
    let err = out.try_clone().map_err(|e| file_err("open", e))?;
    let exe = std::env::current_exe().map_err(BackgroundError::Spawn)?;
    let mut command = Command::new(exe);
    command
        .args(["serve", "--addr", &addr.to_string()])
        .current_dir(config_dir)
        .stdin(Stdio::null())
        .stdout(out)
        .stderr(err);
    detach(&mut command);
    let mut child = command.spawn().map_err(BackgroundError::Spawn)?;
    let pid = child.id();
    match wait_for_health(&mut child, addr, &log) {
        Ok(()) => {}
        // Another `tab open` won the race for the address: use its server.
        Err(e @ BackgroundError::Exited { .. }) => {
            return probe(addr).map(Found::Running).ok_or(e);
        }
        Err(e) => return Err(e),
    }
    let path = pid_file(config_dir, addr);
    fs::write(&path, format!("{pid}\n")).map_err(|source| BackgroundError::File {
        what: "write",
        path,
        source,
    })?;
    Ok(Found::Started { pid, log })
}

/// Waits until the child answers as the server at `addr`, and kills it when
/// it does not within [`WAIT`].
fn wait_for_health(child: &mut Child, addr: SocketAddr, log: &Path) -> Result<()> {
    let deadline = Instant::now() + WAIT;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(BackgroundError::Exited {
                addr,
                status,
                log: log.to_owned(),
            });
        }
        if probe(addr).is_some_and(|health| health.pid == Some(child.id())) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            // The child is ours and useless; a failure to kill it changes
            // nothing about the error.
            let _ = child.kill();
            let _ = child.wait();
            return Err(BackgroundError::StartTimeout {
                addr,
                log: log.to_owned(),
            });
        }
        sleep(POLL);
    }
}

/// Puts the server in a process group of its own, so the terminal's
/// interrupt does not reach it once `tab open` has returned.
#[cfg(unix)]
fn detach(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(windows)]
fn detach(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
}

#[cfg(not(any(unix, windows)))]
fn detach(_command: &mut Command) {}

/// What `stop` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stopped {
    /// The recorded server was stopped.
    Stopped { pid: u32 },
    /// Nothing answered at the address; a stale record was dropped.
    NotRunning,
}

/// Stops the server `tab open` started at `addr`: only the recorded
/// process, and only while `/api/health` there answers with its id.
pub fn stop(config_dir: &Path, addr: SocketAddr) -> Result<Stopped> {
    let recorded = recorded(config_dir, addr)?;
    let health = probe(addr);
    let (pid, health) = match (recorded, health) {
        (_, None) => {
            forget(config_dir, addr)?;
            return Ok(Stopped::NotRunning);
        }
        (None, Some(_)) => return Err(BackgroundError::NotStartedByOpen { addr }),
        (Some(pid), Some(health)) => (pid, health),
    };
    if health.pid != Some(pid) {
        // Only one process can listen at the address, so the record is
        // stale.
        forget(config_dir, addr)?;
        return Err(BackgroundError::OtherServer {
            addr,
            recorded: pid,
            running: health.pid,
        });
    }
    kill(pid)?;
    let deadline = Instant::now() + WAIT;
    while probe(addr).is_some() {
        if Instant::now() >= deadline {
            return Err(BackgroundError::StopTimeout { addr });
        }
        sleep(POLL);
    }
    forget(config_dir, addr)?;
    Ok(Stopped::Stopped { pid })
}

/// Asks the process to end, through the platform's own command, since the
/// workspace forbids the `unsafe` a system call would take.
fn kill(pid: u32) -> Result<()> {
    let pid_text = pid.to_string();
    let mut command = if cfg!(windows) {
        let mut c = Command::new("taskkill");
        c.args(["/PID", &pid_text, "/F"]);
        c
    } else {
        let mut c = Command::new("kill");
        c.args(["-TERM", &pid_text]);
        c
    };
    let output = command
        .stdin(Stdio::null())
        .output()
        .map_err(|e| BackgroundError::Kill {
            pid,
            why: e.to_string(),
        })?;
    if output.status.success() {
        Ok(())
    } else {
        Err(BackgroundError::Kill {
            pid,
            why: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        })
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn files_are_named_after_the_address() {
        let dir = Path::new("/c");
        let v4: SocketAddr = "127.0.0.1:7340".parse().unwrap();
        let v6: SocketAddr = "[::1]:7341".parse().unwrap();
        assert_eq!(pid_file(dir, v4), dir.join("server-127.0.0.1-7340.pid"));
        assert_eq!(log_file(dir, v6), dir.join("server---1-7341.log"));
    }

    #[test]
    fn a_record_is_read_and_a_bad_one_records_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let addr: SocketAddr = "127.0.0.1:1".parse().unwrap();
        assert_eq!(recorded(dir.path(), addr).unwrap(), None);
        fs::write(pid_file(dir.path(), addr), "42\n").unwrap();
        assert_eq!(recorded(dir.path(), addr).unwrap(), Some(42));
        fs::write(pid_file(dir.path(), addr), "nope").unwrap();
        assert_eq!(recorded(dir.path(), addr).unwrap(), None);
    }

    #[test]
    fn stopping_where_nothing_runs_drops_the_record() {
        let dir = tempfile::tempdir().unwrap();
        // Port 1 on loopback: nothing listens there.
        let addr: SocketAddr = "127.0.0.1:1".parse().unwrap();
        fs::write(pid_file(dir.path(), addr), "42\n").unwrap();
        assert_eq!(stop(dir.path(), addr).unwrap(), Stopped::NotRunning);
        assert!(!pid_file(dir.path(), addr).exists());
    }
}
