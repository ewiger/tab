//! Hive's endpoints: the read, with the product genomes of the projects a
//! hive works on, and the seed write with its refusals.

#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::path::{Path, PathBuf};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tab::server::Options;
use tower::ServiceExt;

use common::{copy_dir, register};

const ADDR: &str = "127.0.0.1:7340";

async fn send(
    config: &Path,
    method: &str,
    uri: &str,
    body: Option<&Value>,
    origin: Option<&str>,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", ADDR);
    if let Some(origin) = origin {
        request = request.header("origin", origin);
    }
    let body = match body {
        Some(value) => {
            request = request.header("content-type", "application/json");
            Body::from(serde_json::to_vec(value).unwrap())
        }
        None => Body::empty(),
    };
    let app = tab::server::app_with(
        config.to_path_buf(),
        ADDR.parse().unwrap(),
        Options::default(),
    );
    let response = app.oneshot(request.body(body).unwrap()).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

async fn get(config: &Path, uri: &str) -> (StatusCode, Value) {
    send(config, "GET", uri, None, None).await
}

async fn post_seed(config: &Path, project: &str, body: &Value) -> (StatusCode, Value) {
    let uri = format!("/api/projects/{project}/hive/seeds");
    send(config, "POST", &uri, Some(body), None).await
}

fn hive_fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../tab-hive/tests/fixtures/hive")
}

const PRODUCT_GENOME: &str = "\
---
genome:
    name: prod
    kind: product
    parent: none
    gives_rise_to: [a product]
---

# The product's genome

| Gene | Contract | Active | Expressed | Record |
|---|---|---|---|---|
| [[prod#Search]] | Finds things | yes | no | P-1 |
";

const AGENT_GENOME: &str = "\
---
genome:
    name: helper
---

# An organism genome in a product's vault, which the hive does not read
";

/// A configuration directory and a work directory, with the fixture hive
/// registered as `hive` and a product project as `prod`; and the hive's
/// vault.
fn setup() -> (tempfile::TempDir, tempfile::TempDir, PathBuf) {
    let (config, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());

    let hive = work.path().join("hive");
    fs::create_dir_all(hive.join(".git")).unwrap();
    copy_dir(&hive_fixture(), &hive.join("doc"));
    register(config.path(), &hive, "hive");

    let prod = work.path().join("prod");
    fs::create_dir_all(prod.join(".git")).unwrap();
    fs::create_dir_all(prod.join("doc/.hmd")).unwrap();
    fs::create_dir_all(prod.join("doc/genome")).unwrap();
    fs::write(prod.join("doc/genome/prod.hmd"), PRODUCT_GENOME).unwrap();
    fs::write(prod.join("doc/genome/helper.hmd"), AGENT_GENOME).unwrap();
    register(config.path(), &prod, "prod");

    let vault = hive.join("doc").canonicalize().unwrap();
    (config, work, vault)
}

#[tokio::test]
async fn the_hive_reads_with_the_product_genomes_it_works_on() {
    let (config, _work, _vault) = setup();
    let (status, hive) = get(config.path(), "/api/projects/hive/hive").await;
    assert_eq!(status, StatusCode::OK, "{hive}");

    let mut keys: Vec<&str> = hive
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "genomes",
            "is_hive",
            "leaps",
            "operations",
            "organisms",
            "runs",
            "seeds",
            "sovereign"
        ]
    );
    assert_eq!(hive["is_hive"], json!(true));
    assert_eq!(hive["sovereign"], json!("God"));

    let genomes: Vec<(&str, &str)> = hive["genomes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| (g["project"].as_str().unwrap(), g["path"].as_str().unwrap()))
        .collect();
    assert_eq!(
        genomes,
        [
            ("hive", "genesis/genesis.hmd"),
            ("hive", "genome/widget.hmd"),
            ("hive", "organisms/ada/g0/genome.hmd"),
            ("hive", "organisms/ada/g1/genome.hmd"),
            ("hive", "organisms/bea/g0/genome.hmd"),
            ("prod", "prod:genome/prod.hmd"),
        ],
        "the product genome of prod, not its organism genome; `missing` is not registered"
    );
    let prod = &hive["genomes"][5];
    assert_eq!(prod["kind"], json!("product"));
    assert_eq!(prod["gives_rise_to"], json!(["a product"]));
    assert_eq!(
        prod["genes"],
        json!([{ "name": "Search", "contract": "Finds things", "active": true,
                 "expressed": false, "record": "P-1" }])
    );

    let seals: Vec<(&str, &str)> = hive["organisms"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|o| o["generations"].as_array().unwrap().iter())
        .map(|g| (g["path"].as_str().unwrap(), g["seal"].as_str().unwrap()))
        .collect();
    assert_eq!(
        seals,
        [
            ("organisms/ada/g0/genome.hmd", "intact"),
            ("organisms/ada/g1/genome.hmd", "open"),
            ("organisms/bea/g0/genome.hmd", "broken"),
        ]
    );
    assert_eq!(hive["runs"].as_array().unwrap().len(), 1);
    assert_eq!(hive["leaps"][0]["authorized"], json!(false));
    assert_eq!(hive["seeds"][0]["name"], json!("first"));
    assert_eq!(hive["operations"].as_array().unwrap().len(), 3);
    assert_eq!(hive["operations"][0]["operation"], json!("genesis"));
}

#[tokio::test]
async fn a_project_that_is_not_a_hive_shows_its_own_genomes() {
    let (config, _work, _vault) = setup();
    let (status, hive) = get(config.path(), "/api/projects/prod/hive").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(hive["is_hive"], json!(false));
    assert_eq!(hive["sovereign"], Value::Null);
    assert_eq!(hive["genomes"].as_array().unwrap().len(), 2);
    for empty in ["organisms", "runs", "leaps", "seeds", "operations"] {
        assert_eq!(hive[empty], json!([]), "{empty}");
    }
}

#[tokio::test]
async fn an_unknown_project_is_404() {
    let (config, _work, _vault) = setup();
    let (status, body) = get(config.path(), "/api/projects/nope/hive").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(body["error"].is_string());
    let (status, _) = post_seed(
        config.path(),
        "nope",
        &json!({ "name": "a", "genomes": [] }),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_seed_is_written_and_read_back() {
    let (config, _work, vault) = setup();
    let request = json!({
        "name": "ada-and-widget",
        "genomes": ["organisms/ada/g1/genome.hmd", "genome/widget.hmd"],
        "note": "Ada expressed the widget's export.",
    });
    let (status, seed) = post_seed(config.path(), "hive", &request).await;
    assert_eq!(status, StatusCode::CREATED, "{seed}");
    let expected = json!({
        "path": "seeds/ada-and-widget.hmd",
        "name": "ada-and-widget",
        "genomes": ["organisms/ada/g1/genome.hmd", "genome/widget.hmd"],
        "note": "Ada expressed the widget's export.",
    });
    assert_eq!(seed, expected);

    let text = fs::read_to_string(vault.join("seeds/ada-and-widget.hmd")).unwrap();
    assert!(text.starts_with("---\nseed:\n"), "{text}");

    let (_, hive) = get(config.path(), "/api/projects/hive/hive").await;
    assert!(hive["seeds"].as_array().unwrap().contains(&expected));
}

#[tokio::test]
async fn a_seed_with_a_name_that_is_not_a_slug_is_400() {
    let (config, _work, vault) = setup();
    for name in ["Ada", "../escape", "a b", "", "seed.hmd"] {
        let request = json!({ "name": name, "genomes": ["genome/widget.hmd"], "note": "" });
        let (status, body) = post_seed(config.path(), "hive", &request).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{name}");
        assert!(body["error"].is_string(), "{name}");
    }
    assert_eq!(fs::read_dir(vault.join("seeds")).unwrap().count(), 1);
}

#[tokio::test]
async fn a_seed_with_a_path_that_is_not_a_genome_card_of_the_hive_is_400() {
    let (config, _work, vault) = setup();
    for path in [
        "leaps/jump.hmd",
        "genome/broken.hmd",
        "genome/prod.hmd",
        "hive:genome/widget.hmd",
        "prod:genome/helper.hmd",
        "missing:genome/prod.hmd",
        "../prod/doc/genome/prod.hmd",
        "/etc/passwd",
        "organisms/ada/g0/SHA256SUMS",
    ] {
        let request = json!({ "name": "other", "genomes": ["genome/widget.hmd", path] });
        let (status, body) = post_seed(config.path(), "hive", &request).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
        assert!(
            body["error"].as_str().unwrap().contains(path),
            "{path}: {body}"
        );
    }
    let (status, _) = post_seed(
        config.path(),
        "hive",
        &json!({ "name": "other", "genomes": [] }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(!vault.join("seeds/other.hmd").exists());
}

#[tokio::test]
async fn a_seed_that_exists_is_409() {
    let (config, _work, vault) = setup();
    let before = fs::read_to_string(vault.join("seeds/first.hmd")).unwrap();
    let request = json!({ "name": "first", "genomes": ["genome/widget.hmd"], "note": "again" });
    let (status, body) = post_seed(config.path(), "hive", &request).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["error"].is_string());
    assert_eq!(
        fs::read_to_string(vault.join("seeds/first.hmd")).unwrap(),
        before
    );
}

#[tokio::test]
async fn a_seed_body_that_does_not_parse_or_comes_from_another_origin_is_refused() {
    let (config, _work, _vault) = setup();
    let (status, body) = post_seed(
        config.path(),
        "hive",
        &json!({ "name": "x", "genomes": ["genome/widget.hmd"], "extra": 1 }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].is_string());

    let request = json!({ "name": "x", "genomes": ["genome/widget.hmd"] });
    let (status, _) = send(
        config.path(),
        "POST",
        "/api/projects/hive/hive/seeds",
        Some(&request),
        Some("http://evil.example"),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_seed_may_name_a_genome_of_a_project_the_hive_works_on() {
    let (config, _work, vault) = setup();
    let request = json!({
        "name": "across",
        "genomes": ["genesis/genesis.hmd", "prod:genome/prod.hmd"],
        "note": "Genesis builds the product.",
    });
    let (status, seed) = post_seed(config.path(), "hive", &request).await;
    assert_eq!(status, StatusCode::CREATED, "{seed}");
    assert_eq!(
        seed["genomes"],
        json!(["genesis/genesis.hmd", "prod:genome/prod.hmd"])
    );
    assert!(vault.join("seeds/across.hmd").is_file());
}

#[tokio::test]
async fn a_seed_in_a_project_that_is_not_a_hive_is_409() {
    let (config, work, _vault) = setup();
    let request = json!({ "name": "x", "genomes": ["genome/prod.hmd"] });
    let (status, body) = post_seed(config.path(), "prod", &request).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["error"].is_string());
    assert!(!work.path().join("prod/doc/seeds").exists());
}
