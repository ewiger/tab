//! Hive, the biology view of a project: the read, with the product genomes
//! of the projects the hive works on, and the seed write. The reading and
//! the write's checks are [`crate::hive`]'s.

use crate::hive::{Genome, GenomeKind, Hive, NewSeed, Seed, SeedError, SeedName};
use crate::vault::Vault;
use serde::Deserialize;

use crate::error::{Error, Result};
use crate::workspace::{OpenProject, Workspace};

/// The body of `POST /api/projects/{p}/hive/seeds`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SeedRequest {
    pub name: String,
    pub genomes: Vec<String>,
    #[serde(default)]
    pub note: String,
}

fn open(project: &OpenProject) -> Result<Vault> {
    Ok(Vault::open(&project.vault)?)
}

/// The product genomes of each registered project that the hive card of
/// `vault` names under `works_on`, each tagged with its project and with the
/// path `<project>:<path>`, so a seed can name it. A project that is not
/// registered or does not read is left out, as is `project` itself.
fn works_on_genomes(workspace: &Workspace, project: &OpenProject, vault: &Vault) -> Vec<Genome> {
    let works_on = crate::hive::read_hive_card(vault)
        .map(|card| card.works_on)
        .unwrap_or_default();
    let mut seen = vec![project.name.as_str().to_owned()];
    let mut genomes = Vec::new();
    for name in works_on {
        if seen.contains(&name) {
            continue;
        }
        seen.push(name.clone());
        let Ok(other) = workspace.project(&name) else {
            continue;
        };
        let Ok(other_vault) = open(&other) else {
            continue;
        };
        genomes.extend(
            crate::hive::read_genomes(&other_vault, other.name.as_str())
                .into_iter()
                .filter(|g| g.kind == GenomeKind::Product)
                .map(|mut g| {
                    g.path = format!("{}:{}", g.project, g.path);
                    g
                }),
        );
    }
    genomes
}

/// The Sovereign's operations written in the discussions of the projects
/// the hive works on: a hive's discussions may live where its organisms
/// work, rather than in the hive's own vault.
fn works_on_operations(
    workspace: &Workspace,
    project: &OpenProject,
    vault: &Vault,
) -> Vec<crate::hive::Operation> {
    let Some(card) = crate::hive::read_hive_card(vault) else {
        return Vec::new();
    };
    let sovereign = card.clone().sovereign_file();
    let mut operations = Vec::new();
    for name in card
        .works_on
        .iter()
        .filter(|n| **n != project.name.as_str())
    {
        let Ok(other) = workspace.project(name) else {
            continue;
        };
        let Ok(other_vault) = open(&other) else {
            continue;
        };
        operations.extend(crate::hive::read_operations(other_vault.root(), &sovereign));
    }
    operations
}

/// The hive of `project`: its own genomes, then the product genomes of the
/// projects it works on, whose paths read `<project>:<path>`.
pub fn read(workspace: &Workspace, project: &OpenProject) -> Result<Hive> {
    let vault = open(project)?;
    let mut hive = crate::hive::read_hive(&vault, project.name.as_str());
    hive.genomes
        .extend(works_on_genomes(workspace, project, &vault));
    if hive.is_hive {
        hive.operations
            .extend(works_on_operations(workspace, project, &vault));
        hive.operations.sort_by(|a, b| a.time.cmp(&b.time));
    }
    Ok(hive)
}

impl From<SeedError> for Error {
    fn from(e: SeedError) -> Self {
        match e {
            SeedError::NoGenomes | SeedError::NotAGenome(_) => Error::bad_request(e.to_string()),
            SeedError::Exists(_) | SeedError::NotAHive => Error::conflict(e.to_string()),
            SeedError::Vault(e) => e.into(),
            SeedError::Yaml(_) | SeedError::Io(_) => Error::internal(e.to_string()),
        }
    }
}

/// Assembles a seed: writes `seeds/<name>.hmd` in the project's vault and
/// answers it as read back. A genome of a project the hive works on is
/// named `<project>:<path>`, as the read gives it.
pub fn add_seed(
    workspace: &Workspace,
    project: &OpenProject,
    request: SeedRequest,
) -> Result<Seed> {
    let name: SeedName = request
        .name
        .parse()
        .map_err(|e: crate::hive::InvalidSeedName| Error::bad_request(e.to_string()))?;
    let mut vault = open(project)?;
    let also_known: Vec<String> = works_on_genomes(workspace, project, &vault)
        .into_iter()
        .map(|g| g.path)
        .collect();
    Ok(crate::hive::write_seed(
        &mut vault,
        &NewSeed {
            name,
            genomes: request.genomes,
            note: request.note,
        },
        &also_known,
    )?)
}
