//! `tab serve`.

use std::net::SocketAddr;

use super::CliResult;

pub(super) fn run(addr: SocketAddr, dev: bool) -> CliResult {
    let config_dir = crate::config::config_dir()?;
    let runtime = tokio::runtime::Runtime::new()?;
    runtime.block_on(crate::server::serve(
        addr,
        config_dir,
        crate::server::Options { dev },
    ))?;
    Ok(())
}
