//! Where Tab keeps its configuration.

use std::path::PathBuf;

/// The environment variable that overrides Tab's configuration directory.
pub const CONFIG_DIR_ENV: &str = "TAB_CONFIG_DIR";

/// Tab's configuration directory could not be found.
#[derive(Debug, thiserror::Error)]
#[error("cannot find the configuration directory; set {CONFIG_DIR_ENV}")]
pub struct NoConfigDir;

/// Tab's configuration directory: `TAB_CONFIG_DIR` when it is set, else
/// `tab/` under the operating system's configuration directory
/// (`~/.config/tab/` on Linux, `~/Library/Application Support/tab/` on
/// macOS).
pub fn config_dir() -> Result<PathBuf, NoConfigDir> {
    match std::env::var_os(CONFIG_DIR_ENV) {
        Some(dir) if !dir.is_empty() => Ok(PathBuf::from(dir)),
        _ => dirs::config_dir().map(|d| d.join("tab")).ok_or(NoConfigDir),
    }
}
