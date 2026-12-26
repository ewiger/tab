//! Where Tab keeps its configuration.

use std::path::PathBuf;

/// The environment variable that overrides Tab's configuration directory.
pub const CONFIG_DIR_ENV: &str = "TAB_CONFIG_DIR";

/// Tab's configuration directory could not be found.
#[derive(Debug, thiserror::Error)]
#[error("cannot find the configuration directory; set {CONFIG_DIR_ENV}")]
pub struct NoConfigDir;

/// Tab's configuration directory: `TAB_CONFIG_DIR` when it is set, else
/// `.tab/` in the person's home directory, on every operating system.
pub fn config_dir() -> Result<PathBuf, NoConfigDir> {
    match std::env::var_os(CONFIG_DIR_ENV) {
        Some(dir) if !dir.is_empty() => Ok(PathBuf::from(dir)),
        _ => dirs::home_dir().map(|d| d.join(".tab")).ok_or(NoConfigDir),
    }
}
