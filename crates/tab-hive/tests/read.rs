//! The fixture hive, and Tab's own product genome, read as biology.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use tab_hive::{
    GenomeKind, NewSeed, Seal, SeedError, read_genomes, read_hive, read_hive_card, write_seed,
};
use tab_vault::Vault;

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/hive")
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), &target).unwrap();
        }
    }
}

#[test]
fn the_fixture_hive_reads_into_its_biology() {
    let vault = Vault::open(&fixture()).unwrap();
    let hive = read_hive(&vault, "hive");
    let hive = serde_json::to_value(&hive).unwrap();

    assert_eq!(hive["is_hive"], json!(true));
    assert_eq!(hive["sovereign"], json!("God"));

    let genomes = hive["genomes"].as_array().unwrap();
    let paths: Vec<&str> = genomes
        .iter()
        .map(|g| g["path"].as_str().unwrap())
        .collect();
    assert_eq!(
        paths,
        [
            "genesis/genesis.hmd",
            "genome/widget.hmd",
            "organisms/ada/g0/genome.hmd",
            "organisms/ada/g1/genome.hmd",
            "organisms/bea/g0/genome.hmd",
        ],
        "the card whose frontmatter does not parse is skipped"
    );
    assert_eq!(
        genomes[0],
        json!({
            "path": "genesis/genesis.hmd",
            "name": "genesis",
            "kind": "organism",
            "project": "hive",
            "generation": 0,
            "parent": null,
            "gives_rise_to": ["software developer agent"],
            "genes": [
                { "name": "Expression", "contract": "", "active": true, "expressed": null, "record": "" },
                { "name": "Reflection", "contract": "", "active": true, "expressed": null, "record": "" },
                { "name": "Leap", "contract": "", "active": false, "expressed": null, "record": "" },
            ],
        })
    );
    assert_eq!(genomes[1]["kind"], json!("product"));
    assert_eq!(genomes[1]["parent"], Value::Null);
    assert_eq!(
        genomes[1]["genes"][1],
        json!({ "name": "Import", "contract": "Imports a widget from a file",
                "active": true, "expressed": false, "record": "W-2" })
    );
    assert_eq!(genomes[3]["parent"], json!("ada/g0"));

    assert_eq!(
        hive["organisms"],
        json!([
            { "name": "ada", "generations": [
                { "number": 0, "path": "organisms/ada/g0/genome.hmd",
                  "parent": "genesis/genesis.hmd", "seal": "intact", "genes": 2 },
                { "number": 1, "path": "organisms/ada/g1/genome.hmd",
                  "parent": "ada/g0", "seal": "open", "genes": 3 },
            ]},
            { "name": "bea", "generations": [
                { "number": 0, "path": "organisms/bea/g0/genome.hmd",
                  "parent": "ada/g0", "seal": "broken", "genes": 1 },
            ]},
        ])
    );
    assert_eq!(
        hive["runs"],
        json!([{
            "path": "organisms/ada/g1/runs/2026-12-06-export.hmd",
            "organism": "ada",
            "generation": 1,
            "expresses": "widget#Export",
            "outcome": "expressed",
            "title": "Ada exports a widget",
        }])
    );
    assert_eq!(
        hive["leaps"],
        json!([{ "path": "leaps/jump.hmd", "name": "jump",
                 "from": "genesis at the tag seal/genesis/g0", "authorized": false }])
    );
    assert_eq!(
        hive["seeds"],
        json!([{ "path": "seeds/first.hmd", "name": "first",
                 "genomes": ["genesis/genesis.hmd", "genome/widget.hmd"],
                 "note": "Genesis and the widget worked together." }])
    );
    assert_eq!(
        hive["operations"],
        json!([
            { "time": "2026-12-06T15:40", "operation": "genesis", "subject": "ada",
              "title": "Ada begins" },
            { "time": "2026-12-06T15:50", "operation": "fork", "subject": "ada/g0",
              "title": "fork Bea from Ada" },
            { "time": "2026-12-06T16:00", "operation": null, "subject": null,
              "title": "keep the budget" },
        ]),
        "decisions of the Sovereign's file only, in time order"
    );

    let card = read_hive_card(&vault).unwrap();
    assert_eq!(card.works_on, ["prod", "missing"]);
    assert_eq!(card.sovereign_file(), "god");
}

#[test]
fn a_vault_that_is_not_a_hive_shows_its_genomes_only() {
    let dir = tempfile::tempdir().unwrap();
    copy_dir(&fixture().join(".hmd"), &dir.path().join(".hmd"));
    copy_dir(&fixture().join("genome"), &dir.path().join("genome"));
    let hive = read_hive(&Vault::open(dir.path()).unwrap(), "p");
    assert!(!hive.is_hive);
    assert_eq!(hive.sovereign, None);
    assert_eq!(hive.genomes.len(), 1);
    assert!(hive.organisms.is_empty() && hive.operations.is_empty());
}

#[test]
fn tabs_own_genome_reads_into_its_genes() {
    let doc = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../doc");
    let vault = Vault::open(&doc).unwrap();
    let genomes = read_genomes(&vault, "tab");
    let tab = genomes.iter().find(|g| g.path == "genome/tab.hmd").unwrap();
    assert_eq!(tab.name, "tab");
    assert_eq!(tab.kind, GenomeKind::Product);
    assert_eq!(tab.parent, None);
    assert_eq!(tab.genes.len(), 24);
    let gene = |name: &str| tab.genes.iter().find(|g| g.name == name).unwrap();
    assert_eq!(gene("Identity").active, Some(true));
    assert_eq!(gene("Identity").expressed, Some(true));
    assert_eq!(gene("Identity").record, "TAB-0001");
    assert_eq!(gene("Hive").active, Some(true));
    assert_eq!(gene("Hive").expressed, Some(false));
    assert_eq!(gene("Agent Relay").active, Some(false));
    assert_eq!(gene("Agent Relay").expressed, Some(false));
}

#[test]
fn a_seed_is_written_once_from_genomes_of_the_hive() {
    let dir = tempfile::tempdir().unwrap();
    copy_dir(&fixture(), dir.path());
    let mut vault = Vault::open(dir.path()).unwrap();
    let seed = NewSeed {
        name: "ada-and-widget".parse().unwrap(),
        genomes: vec![
            "organisms/ada/g1/genome.hmd".into(),
            "genome/widget.hmd".into(),
        ],
        note: "Ada expressed the widget's export.".into(),
    };
    let written = write_seed(&mut vault, &seed, &[]).unwrap();
    assert_eq!(written.path, "seeds/ada-and-widget.hmd");

    let hive = read_hive(&vault, "hive");
    let read = hive
        .seeds
        .iter()
        .find(|s| s.name == "ada-and-widget")
        .unwrap();
    assert_eq!(read, &written);

    assert!(matches!(
        write_seed(&mut vault, &seed, &[]),
        Err(SeedError::Exists(_))
    ));
    let foreign = NewSeed {
        name: "other".parse().unwrap(),
        genomes: vec!["leaps/jump.hmd".into()],
        note: String::new(),
    };
    assert!(matches!(
        write_seed(&mut vault, &foreign, &[]),
        Err(SeedError::NotAGenome(p)) if p == "leaps/jump.hmd"
    ));
    assert!(!dir.path().join("seeds/other.hmd").exists());
}

#[test]
fn seals_are_checked_on_the_fixture() {
    let root = fixture().join("organisms");
    assert_eq!(tab_hive::check_seal(&root.join("ada/g0")), Seal::Intact);
    assert_eq!(tab_hive::check_seal(&root.join("ada/g1")), Seal::Open);
    assert_eq!(tab_hive::check_seal(&root.join("bea/g0")), Seal::Broken);
}
