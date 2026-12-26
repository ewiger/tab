//! `tab settings show` and `tab settings set`.

use std::io::{self, Write};

use super::{CliResult, SettingKey, SettingsCommand, print_json};
use crate::settings::{PersonName, SettingsView};
use crate::workspace::Workspace;

pub(super) fn run(command: SettingsCommand, json: bool) -> CliResult {
    let workspace = Workspace::from_env()?;
    let mut settings = workspace.settings()?;
    if let SettingsCommand::Set { key, value } = command {
        match key {
            SettingKey::Name => settings.name = Some(value.parse::<PersonName>()?),
        }
        settings.save(workspace.config_dir())?;
    }
    let view = SettingsView::from(settings);
    if json {
        return print_json(&view);
    }
    let name = view.name.as_ref().map_or("(not set)", PersonName::as_str);
    writeln!(io::stdout().lock(), "name: {name}")?;
    Ok(())
}
