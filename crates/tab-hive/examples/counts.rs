//! Reads the vault at the path given and prints what Hive finds in it:
//! `cargo run -p tab-hive --example counts -- <vault>`. Reads only.

use std::path::PathBuf;
use std::process::ExitCode;

use tab_hive::read_hive;
use tab_vault::Vault;

fn main() -> ExitCode {
    let Some(path) = std::env::args_os().nth(1).map(PathBuf::from) else {
        eprintln!("usage: counts <vault>");
        return ExitCode::FAILURE;
    };
    let vault = match Vault::open(&path) {
        Ok(vault) => vault,
        Err(e) => {
            eprintln!("cannot open {}: {e}", path.display());
            return ExitCode::FAILURE;
        }
    };
    let hive = read_hive(&vault, "hive");
    println!("is_hive: {}", hive.is_hive);
    println!("sovereign: {}", hive.sovereign.as_deref().unwrap_or("-"));
    println!("genomes: {}", hive.genomes.len());
    for genome in &hive.genomes {
        let active = genome
            .genes
            .iter()
            .filter(|g| g.active == Some(true))
            .count();
        let expressed = genome
            .genes
            .iter()
            .filter(|g| g.expressed == Some(true))
            .count();
        println!(
            "  {} ({:?}, {}): {} genes, {active} active, {expressed} expressed",
            genome.name,
            genome.kind,
            genome.path,
            genome.genes.len()
        );
    }
    let generations: usize = hive.organisms.iter().map(|o| o.generations.len()).sum();
    println!(
        "organisms: {}, generations: {generations}",
        hive.organisms.len()
    );
    println!("runs: {}", hive.runs.len());
    println!("leaps: {}", hive.leaps.len());
    for leap in &hive.leaps {
        println!(
            "  {} from {:?}, authorized: {}",
            leap.name, leap.from, leap.authorized
        );
    }
    println!("seeds: {}", hive.seeds.len());
    println!("operations: {}", hive.operations.len());
    ExitCode::SUCCESS
}
