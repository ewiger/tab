//! Reads a project's vault as biology, as TAB-0010 specifies under *What
//! Hive reads*.
//!
//! - **Genomes**, organism and product, each with the genes of the first
//!   table in its body that has a `Gene` column.
//! - **Organisms**, the folders `organisms/<name>/`, with their generations
//!   `g<N>/` and the seal of each, [`check_seal`].
//! - **Runs** under a generation's `runs/`, **leaps**, and **seeds** under
//!   `seeds/`.
//! - The **Sovereign's operations**, the decision entries of the Sovereign's
//!   feedback file in the vault's discussions.
//!
//! Cards are read through `tab-vault`, so a path in the answer is a card path,
//! relative to the vault's namespace root. A card that does not parse is
//! skipped, never fatal. [`write_seed`] is the one write.

#![forbid(unsafe_code)]

mod frontmatter;
mod genes;
mod operations;
mod seal;
mod seed;

use std::fs;
use std::path::Path;

use serde::Serialize;
use tab_vault::{CardPath, CardSummary, Vault};

use crate::frontmatter::{Card, number, split, text, texts, yes};

pub use genes::{Gene, parse_genes};
pub use operations::{DEFAULT_SOVEREIGN, Operation, read_operations};
pub use seal::{SEAL_FILE, Seal, check_seal, sha256_hex};
pub use seed::{InvalidSeedName, NewSeed, SeedError, SeedName, write_seed};

/// The card that makes a vault a hive.
pub const HIVE_CARD: &str = "hive/index.hmd";
/// The folder of the organisms.
pub const ORGANISMS_DIR: &str = "organisms";
/// The folder of the seeds.
pub const SEEDS_DIR: &str = "seeds";
/// A generation's genome card, in its folder.
pub const GENERATION_GENOME: &str = "genome.hmd";
/// A generation's folder of runs.
pub const RUNS_DIR: &str = "runs";

/// A vault read as biology. Every field is always present.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hive {
    /// Whether the vault holds `hive/index.hmd` or `organisms/`.
    pub is_hive: bool,
    /// The `sovereign:` of `hive/index.hmd`.
    pub sovereign: Option<String>,
    pub genomes: Vec<Genome>,
    pub organisms: Vec<Organism>,
    pub runs: Vec<Run>,
    pub leaps: Vec<Leap>,
    pub seeds: Vec<Seed>,
    pub operations: Vec<Operation>,
}

/// What a genome describes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GenomeKind {
    /// Who builds: an organism's abilities, its nucleus.
    Organism,
    /// How it acts: an organism's runtime compartment, whose genes are the
    /// prompts it gives an external agent system.
    Runtime,
    /// What is built: a product's features.
    Product,
}

/// A card whose frontmatter has a `genome:` mapping.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Genome {
    pub path: String,
    /// `genome.name`, else the card's name.
    pub name: String,
    pub kind: GenomeKind,
    /// The registered project the genome was read from.
    pub project: String,
    pub generation: Option<u32>,
    /// `genome.parent`, else the card's `parent`; `none` reads as null.
    pub parent: Option<String>,
    pub gives_rise_to: Vec<String>,
    pub genes: Vec<Gene>,
}

/// An organism, the folder `organisms/<name>/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Organism {
    pub name: String,
    /// In order of their number.
    pub generations: Vec<Generation>,
}

/// One generation, the folder `organisms/<name>/g<N>/` with its
/// `genome.hmd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Generation {
    pub number: u32,
    /// The generation's genome card, `organisms/<name>/g<N>/genome.hmd`.
    pub path: String,
    /// The genome's `parent`: `<organism>/g<N>` or a genome card's path.
    pub parent: Option<String>,
    pub seal: Seal,
    /// How many genes its genome lists.
    pub genes: usize,
}

/// A card under `organisms/<name>/g<N>/runs/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Run {
    pub path: String,
    pub organism: String,
    pub generation: u32,
    /// The product gene, `<genome>#<gene>`.
    pub expresses: Option<String>,
    /// `expressed`, `partial` or `failed`, as written.
    pub outcome: Option<String>,
    pub title: String,
}

/// A card whose frontmatter has a `leap:` mapping.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Leap {
    pub path: String,
    pub name: String,
    pub from: String,
    /// `true`, or a text that starts with `yes`.
    pub authorized: bool,
}

/// A card under `seeds/` whose frontmatter has a `seed:` mapping.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Seed {
    pub path: String,
    pub name: String,
    /// The genome cards it gathers, as paths.
    pub genomes: Vec<String>,
    pub note: String,
}

/// What `hive/index.hmd` says.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HiveCard {
    /// The Sovereign's name as written.
    pub sovereign: Option<String>,
    /// The registered projects the hive works on.
    pub works_on: Vec<String>,
}

impl HiveCard {
    /// The name of the Sovereign's feedback file, without its extension:
    /// the name in lowercase, or [`DEFAULT_SOVEREIGN`].
    pub fn sovereign_file(&self) -> String {
        self.sovereign
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_SOVEREIGN.to_owned())
    }
}

/// Reads `hive/index.hmd`; `None` when the vault has none.
pub fn read_hive_card(vault: &Vault) -> Option<HiveCard> {
    let source = fs::read_to_string(vault.namespace_root().join(HIVE_CARD)).ok()?;
    let card = split(&source);
    Some(HiveCard {
        sovereign: text(card.value("sovereign")),
        works_on: texts(card.value("works_on")),
    })
}

/// Whether the vault is a hive: it holds `hive/index.hmd` or `organisms/`.
pub fn is_hive(vault: &Vault) -> bool {
    let root = vault.namespace_root();
    root.join(HIVE_CARD).is_file() || root.join(ORGANISMS_DIR).is_dir()
}

/// Reads the vault as biology. Genomes are tagged with `project`.
pub fn read_hive(vault: &Vault, project: &str) -> Hive {
    let hive_card = read_hive_card(vault);
    let organisms_dir = vault.namespace_root().join(ORGANISMS_DIR);
    let is_hive = is_hive(vault);

    let mut hive = Hive {
        is_hive,
        sovereign: hive_card.as_ref().and_then(|c| c.sovereign.clone()),
        genomes: Vec::new(),
        organisms: read_all_organisms(vault.namespace_root(), &organisms_dir),
        runs: Vec::new(),
        leaps: Vec::new(),
        seeds: Vec::new(),
        operations: Vec::new(),
    };
    for (summary, source) in hmd_cards(vault) {
        let card = split(&source);
        let path = &summary.path;
        if let Some(genome) = genome_of(path, &card, project) {
            hive.genomes.push(genome);
        }
        if let Some(leap) = leap_of(path, &card) {
            hive.leaps.push(leap);
        }
        if let Some(seed) = seed_of(path, &card) {
            hive.seeds.push(seed);
        }
        if let Some(run) = run_of(path, &card, &summary.title) {
            hive.runs.push(run);
        }
    }
    let block_runs = block_runs(vault.namespace_root(), &hive.organisms);
    hive.runs.extend(block_runs);
    resolve_parents(&mut hive.genomes);
    if is_hive {
        let sovereign = hive_card.unwrap_or_default().sovereign_file();
        hive.operations = read_operations(vault.root(), &sovereign);
    }
    hive
}

/// The vault's genomes alone, tagged with `project`.
pub fn read_genomes(vault: &Vault, project: &str) -> Vec<Genome> {
    hmd_cards(vault)
        .filter_map(|(summary, source)| genome_of(&summary.path, &split(&source), project))
        .collect()
}

/// The vault's seeds alone.
pub fn read_seeds(vault: &Vault) -> Vec<Seed> {
    hmd_cards(vault)
        .filter_map(|(summary, source)| seed_of(&summary.path, &split(&source)))
        .collect()
}

/// The vault's `.hmd` cards, ordered by path, with their sources; a card that
/// does not read is skipped.
fn hmd_cards(vault: &Vault) -> impl Iterator<Item = (CardSummary, String)> + '_ {
    vault
        .cards()
        .into_iter()
        .filter(|c| {
            Path::new(c.path.as_str())
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("hmd"))
        })
        // The harness's scratch: workspaces and caches are not the hive.
        .filter(|c| {
            let p = c.path.as_str();
            !(p.starts_with("runtime/work/") || p.starts_with("runtime/cache/"))
        })
        .filter_map(|c| vault.card_source(&c.path).ok().map(|source| (c, source)))
}

fn none_is_null(text: Option<String>) -> Option<String> {
    text.filter(|t| !t.eq_ignore_ascii_case("none"))
}

fn genome_of(path: &CardPath, card: &Card<'_>, project: &str) -> Option<Genome> {
    let Some(genome) = card.mapping("genome") else {
        return leap_genome_of(path, card, project);
    };
    let kind = match text(genome.get("kind"))
        .map(|k| k.to_lowercase())
        .as_deref()
    {
        None | Some("organism") => GenomeKind::Organism,
        Some("product") => GenomeKind::Product,
        Some("runtime") => GenomeKind::Runtime,
        Some(_) => return None,
    };
    Some(Genome {
        path: path.as_str().to_owned(),
        name: text(genome.get("name")).unwrap_or_else(|| path.name().to_owned()),
        kind,
        project: project.to_owned(),
        generation: number(genome.get("generation")),
        parent: none_is_null(text(genome.get("parent")).or_else(|| text(card.value("parent")))),
        gives_rise_to: texts(genome.get("gives_rise_to")),
        genes: parse_genes(card.body),
    })
}

/// A leap design whose body holds a gene table is also an organism genome:
/// the designed configuration, named after the leap, whose parent is the
/// genome it leaps from.
fn leap_genome_of(path: &CardPath, card: &Card<'_>, project: &str) -> Option<Genome> {
    let leap = card.mapping("leap")?;
    let genes = parse_genes(card.body);
    if genes.is_empty() {
        return None;
    }
    Some(Genome {
        path: path.as_str().to_owned(),
        name: text(leap.get("name")).unwrap_or_else(|| path.name().to_owned()),
        kind: GenomeKind::Organism,
        project: project.to_owned(),
        generation: None,
        parent: none_is_null(text(leap.get("from"))),
        gives_rise_to: texts(leap.get("gives_rise_to")),
        genes,
    })
}

/// Points a parent that names a genome, such as `genesis` or `genesis at the
/// tag seal/genesis/g0`, at that genome's path. A parent that is already a
/// path, or names nothing known, stays as written.
fn resolve_parents(genomes: &mut [Genome]) {
    let by_name: Vec<(String, String)> = genomes
        .iter()
        .map(|g| (g.name.clone(), g.path.clone()))
        .collect();
    for genome in genomes.iter_mut() {
        let Some(parent) = genome.parent.as_deref() else {
            continue;
        };
        if by_name.iter().any(|(_, path)| path == parent) {
            continue;
        }
        let first = parent.split_whitespace().next().unwrap_or_default();
        if let Some((_, path)) = by_name
            .iter()
            .find(|(name, path)| name == first && *path != genome.path)
        {
            genome.parent = Some(path.clone());
        }
    }
}

fn leap_of(path: &CardPath, card: &Card<'_>) -> Option<Leap> {
    let leap = card.mapping("leap")?;
    Some(Leap {
        path: path.as_str().to_owned(),
        name: text(leap.get("name")).unwrap_or_else(|| path.name().to_owned()),
        from: text(leap.get("from")).unwrap_or_default(),
        authorized: yes(leap.get("authorized")),
    })
}

fn seed_of(path: &CardPath, card: &Card<'_>) -> Option<Seed> {
    if path.components().next() != Some(SEEDS_DIR) {
        return None;
    }
    let seed = card.mapping("seed")?;
    Some(Seed {
        path: path.as_str().to_owned(),
        name: text(seed.get("name")).unwrap_or_else(|| path.name().to_owned()),
        genomes: texts(seed.get("genomes")),
        note: text(seed.get("note")).unwrap_or_default(),
    })
}

/// The number of a generation folder's name, `g<N>`.
fn generation_number(name: &str) -> Option<u32> {
    let digits = name.strip_prefix('g')?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

fn run_of(path: &CardPath, card: &Card<'_>, title: &str) -> Option<Run> {
    let parts: Vec<&str> = path.components().collect();
    let [ORGANISMS_DIR, organism, generation, RUNS_DIR, _, ..] = parts.as_slice() else {
        return None;
    };
    Some(Run {
        path: path.as_str().to_owned(),
        organism: (*organism).to_owned(),
        generation: generation_number(generation)?,
        expresses: text(card.value("expresses")),
        outcome: text(card.value("outcome")),
        title: title.to_owned(),
    })
}

/// The folder names under `dir`, sorted; symbolic links and hidden folders
/// are left out.
fn folders(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .collect();
    names.sort();
    names
}

/// A generation's nucleus genome card: `genome.hmd`, or else the first card
/// in the folder whose frontmatter has an organism `genome:` mapping.
fn nucleus_card(dir: &Path) -> Option<(String, String)> {
    let named = dir.join(GENERATION_GENOME);
    if named.is_file() {
        let source = fs::read_to_string(&named).ok()?;
        return Some((GENERATION_GENOME.to_owned(), source));
    }
    let mut files: Vec<String> = fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.ends_with(".hmd"))
        .collect();
    files.sort();
    files.into_iter().find_map(|name| {
        let source = fs::read_to_string(dir.join(&name)).ok()?;
        let card = split(&source);
        let genome = card.mapping("genome")?;
        let kind = text(genome.get("kind")).map(|k| k.to_lowercase());
        matches!(kind.as_deref(), None | Some("organism")).then(|| (name, source))
    })
}

fn generation_in(organism_dir: &Path, prefix: &str, folder: &str) -> Option<Generation> {
    let number = generation_number(folder)?;
    let dir = organism_dir.join(folder);
    let Some((file, source)) = nucleus_card(&dir) else {
        // A generation that lived from a sealed genome elsewhere, such as
        // generation 0 read from the seed's tag, keeps only its records.
        let lived = dir.join(RUNS_DIR).is_dir() || dir.join("acquired").is_dir();
        return lived.then(|| Generation {
            number,
            path: format!("{prefix}/{folder}"),
            parent: None,
            seal: check_seal(&dir),
            genes: 0,
        });
    };
    let card = split(&source);
    let parent = text(card.value("parent"))
        .or_else(|| card.mapping("genome").and_then(|g| text(g.get("parent"))));
    Some(Generation {
        number,
        path: format!("{prefix}/{folder}/{file}"),
        parent: none_is_null(parent),
        seal: check_seal(&dir),
        genes: parse_genes(card.body).len(),
    })
}

/// The organisms under `dir`, whose card paths start with `prefix`.
fn read_organisms_in(dir: &Path, prefix: &str) -> Vec<Organism> {
    folders(dir)
        .into_iter()
        .filter_map(|name| {
            let organism_dir = dir.join(&name);
            let organism_prefix = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            let mut generations: Vec<Generation> = folders(&organism_dir)
                .iter()
                .filter_map(|folder| generation_in(&organism_dir, &organism_prefix, folder))
                .collect();
            generations.sort_by_key(|g| g.number);
            if let Some(first) = generations.first_mut()
                && first.parent.is_none()
                && first.genes == 0
                && name != "genesis"
            {
                first.parent = Some("genesis/g0/genesis.hmd".to_owned());
            }
            // A generation that names no parent descends from the one before.
            for i in 1..generations.len() {
                if generations[i].parent.is_none() {
                    let before = generations[i - 1].path.clone();
                    generations[i].parent = Some(before);
                }
            }
            (!generations.is_empty()).then_some(Organism { name, generations })
        })
        .collect()
}

/// The organisms under `organisms/`, and those whose folders sit at the
/// vault's root as `<name>/g<N>/`, such as a hive that keeps each organism
/// beside its seed.
fn read_all_organisms(root: &Path, organisms_dir: &Path) -> Vec<Organism> {
    let mut all = read_organisms_in(organisms_dir, ORGANISMS_DIR);
    for organism in read_organisms_in(root, "") {
        if organism.name != ORGANISMS_DIR
            && organism.name != "runtime"
            && !all.iter().any(|o| o.name == organism.name)
        {
            all.push(organism);
        }
    }
    all.sort_by(|a, b| a.name.cmp(&b.name));
    all
}

/// The block records of a generation, `runs/<stamp>/block.yaml`, as runs:
/// the outcome is the block's status and the title its task.
fn block_runs(root: &Path, organisms: &[Organism]) -> Vec<Run> {
    let mut runs = Vec::new();
    for organism in organisms {
        for generation in &organism.generations {
            let path = Path::new(&generation.path);
            let gen_dir = if path.extension().is_some() {
                match path.parent() {
                    Some(p) => p,
                    None => continue,
                }
            } else {
                path
            };
            let runs_dir = root.join(gen_dir).join(RUNS_DIR);
            for stamp in folders(&runs_dir) {
                let file = runs_dir.join(&stamp).join("block.yaml");
                let Ok(source) = fs::read_to_string(&file) else {
                    continue;
                };
                let Ok(value) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(&source) else {
                    continue;
                };
                let field = |k: &str| value.get(k).and_then(|v| v.as_str()).map(str::to_owned);
                runs.push(Run {
                    path: format!("{}/{RUNS_DIR}/{stamp}/block.yaml", gen_dir.display()),
                    organism: organism.name.clone(),
                    generation: generation.number,
                    expresses: field("expresses"),
                    outcome: field("status"),
                    title: field("task").unwrap_or(stamp),
                });
            }
        }
    }
    runs
}

#[cfg(test)]
mod tests {
    use super::*;

    fn genome(path: &str, name: &str, parent: Option<&str>) -> Genome {
        Genome {
            path: path.to_owned(),
            name: name.to_owned(),
            kind: GenomeKind::Organism,
            project: "hive".to_owned(),
            generation: None,
            parent: parent.map(str::to_owned),
            gives_rise_to: Vec::new(),
            genes: Vec::new(),
        }
    }

    #[test]
    fn a_parent_named_by_a_genome_points_at_its_path() {
        let mut genomes = vec![
            genome("genesis/genesis.hmd", "genesis", None),
            genome(
                "leaps/protoagent.hmd",
                "protoagent",
                Some("genesis at the tag hive/genesis/g0"),
            ),
            genome(
                "organisms/a/g0/genome.hmd",
                "a",
                Some("genesis/genesis.hmd"),
            ),
            genome("x.hmd", "x", Some("unknown")),
        ];
        resolve_parents(&mut genomes);
        let parents: Vec<_> = genomes.iter().map(|g| g.parent.as_deref()).collect();
        assert_eq!(
            parents,
            vec![
                None,
                Some("genesis/genesis.hmd"),
                Some("genesis/genesis.hmd"),
                Some("unknown"),
            ]
        );
    }
}
