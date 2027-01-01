//! W55 — local semantic engine: embedding, vector store, hybrid search,
//! tag clusters. Tests that need the 23 MB MiniLM model are skipped
//! (with a note) when the model is not installed on the machine.

use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::semantic::cosine;
use aswattha_core::{BondConfig, NewNote, Vault, VaultOptions};

struct TestVault {
    _dir: TempDir,
    root: PathBuf,
    state: PathBuf,
}

impl TestVault {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let state = dir.path().join("state");
        let vault = Vault::init_with_options(
            &root,
            Some("semantic-test"),
            VaultOptions {
                state_dir: Some(state.clone()),
                auto_reconcile: true,
            },
        )
        .unwrap();
        drop(vault);
        TestVault {
            _dir: dir,
            root,
            state,
        }
    }

    fn open(&self) -> Vault {
        Vault::open_with_options(
            &self.root,
            VaultOptions {
                state_dir: Some(self.state.clone()),
                auto_reconcile: true,
            },
        )
        .unwrap()
    }
}

fn note(vault: &mut Vault, title: &str, body: &str, tags: &[&str]) -> String {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            note_type: None,
            tags: tags.iter().map(|t| t.to_string()).collect(),
            aliases: Vec::new(),
            extra: Default::default(),
            path: None,
        })
        .unwrap()
        .id
}

fn seed(vault: &mut Vault) {
    note(
        vault,
        "Chain rule, geometrically",
        "If y changes three times as fast as u, and u changes twice as fast as x, then y changes six times as fast as x.",
        &["maths", "calculus"],
    );
    note(
        vault,
        "By parts without the table",
        "Integration by parts is the product rule read backwards. Pick u so that differentiating it makes things simpler.",
        &["maths", "calculus"],
    );
    note(
        vault,
        "Nodes and antinodes",
        "A node is a point of zero displacement; an antinode is a point of maximum displacement on a standing wave.",
        &["physics", "waves"],
    );
    note(
        vault,
        "Stationary waves on a string",
        "Two identical waves travelling in opposite directions superpose. The result looks still, but energy sloshes between the nodes.",
        &["physics", "waves"],
    );
    note(
        vault,
        "Weekly review — 29 Dec",
        "What moved this week and what stalled. One thing to cut next week: another reading queue.",
        &["review"],
    );
}

#[test]
fn cosine_is_bounded_and_symmetric() {
    let a = vec![1.0, 0.0, 0.0];
    let b = vec![0.0, 1.0, 0.0];
    let c = vec![1.0, 0.0, 0.0];
    assert!((cosine(&a, &b)).abs() < 1e-6);
    assert!((cosine(&a, &c) - 1.0).abs() < 1e-6);
    assert!((cosine(&a, &c) - cosine(&c, &a)).abs() < 1e-6);
    assert_eq!(cosine(&[0.0, 0.0], &a), 0.0);
}

#[test]
fn semantic_engine_embeds_ranks_and_clusters() {
    if !aswattha_core::model_present() {
        eprintln!("semantic model not installed — skipping engine test");
        return;
    }
    let tv = TestVault::new();
    let mut vault = tv.open();
    seed(&mut vault);
    let status = vault.semantic_status().unwrap();
    assert!(status.installed);
    assert_eq!(status.notes, 5);
    assert_eq!(status.embedded, 0);
    assert_eq!(status.pending, 5);

    let report = vault.semantic_vectorise(0).unwrap();
    assert_eq!(report.embedded, 5);
    assert_eq!(report.remaining, 0);

    // A paraphrase that shares almost no words with its target still lands first.
    let hits = vault
        .semantic_search("how a change ripples through chained quantities", 3)
        .unwrap();
    assert!(!hits.is_empty());
    assert_eq!(hits[0].title, "Chain rule, geometrically");

    // Hybrid search keeps lexical-only matches and lifts semantic ones.
    let hybrid = vault.search_hybrid("antinode", 5).unwrap();
    assert!(hybrid.iter().any(|h| h.title == "Nodes and antinodes"));
    let hybrid2 = vault
        .search_hybrid("a question about how fast rates multiply", 5)
        .unwrap();
    assert_eq!(hybrid2[0].title, "Chain rule, geometrically");

    // Editing a note invalidates only that note's vector.
    let notes = vault.list_notes().unwrap();
    let target = notes
        .iter()
        .find(|n| n.title == "Weekly review — 29 Dec")
        .unwrap();
    vault
        .set_body(&target.id, "What moved this week and what stalled. Two things to cut.\n")
        .unwrap();
    assert_eq!(vault.semantic_status().unwrap().pending, 1);
    let report = vault.semantic_vectorise(0).unwrap();
    assert_eq!(report.embedded, 1);

    // Clusters propose tags: the two waves notes share "physics".
    let clusters = vault.semantic_tag_suggestions().unwrap();
    assert!(!clusters.is_empty());
    assert!(clusters.iter().all(|c| !c.note_ids.is_empty() && !c.tag.is_empty()));
    assert!(clusters.iter().any(|c| c.note_ids.len() >= 2));
}

#[test]
fn hybrid_search_stays_lexical_without_a_model() {
    if aswattha_core::model_present() {
        eprintln!("semantic model installed — lexical fallback covered elsewhere");
        return;
    }
    let tv = TestVault::new();
    let mut vault = tv.open();
    seed(&mut vault);
    let hit = vault.search_hybrid("antinode", 5).unwrap();
    assert!(hit.iter().any(|h| h.title == "Nodes and antinodes"));
    assert!(vault.semantic_search("anything", 5).unwrap().is_empty());
    assert!(vault.semantic_vectorise(0).is_err());
}

#[test]
fn gardener_blend_lifts_semantically_related_blocks() {
    if !aswattha_core::model_present() {
        eprintln!("semantic model not installed — skipping gardener blend test");
        return;
    }
    let tv = TestVault::new();
    let mut vault = tv.open();
    note(
        &mut vault,
        "By parts",
        "Integration by parts reverses the product rule: integrate one part and differentiate the other.",
        &[],
    );
    note(
        &mut vault,
        "Product rule",
        "The product rule tells you how to differentiate a product of two functions.",
        &[],
    );
    let cfg = BondConfig::default();
    let report = vault.recompute_bonds_semantic(&cfg).unwrap();
    assert_eq!(report.provider, "tfidf+semantic");
    let bonds = vault.bonds().unwrap();
    assert!(!bonds.is_empty(), "the blend should still find the shared-term bond");
    assert!(bonds.iter().any(|b| b.evidence.embedding_similarity.is_some()));

    // Weight 0 turns the semantic component off: the Gardener is lexical again.
    vault.set_bond_semantic_weight(0.0).unwrap();
    let bonds = vault.bonds().unwrap();
    assert!(bonds.iter().all(|b| b.evidence.embedding_similarity.is_none()));

    // Back to the modest default.
    vault.set_bond_semantic_weight(0.30).unwrap();
    let bonds = vault.bonds().unwrap();
    assert!(bonds.iter().any(|b| b.evidence.embedding_similarity.is_some()));
}

#[test]
#[ignore = "downloads the 23 MB model from huggingface.co — run with --ignored"]
fn install_downloads_validates_and_loads_the_model() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("model");
    std::env::set_var("ASWATTHA_SEMANTIC_DIR", &target);

    let bytes = aswattha_core::install_model(&target).expect("download");
    assert!(bytes > 23_000_000, "downloaded {bytes} bytes");
    assert!(aswattha_core::model_present(), "model files present after install");
    assert!(
        target.join("model.onnx").is_file() && target.join("tokenizer.json").is_file(),
        "files land as model.onnx + tokenizer.json"
    );
    assert!(!target.join("model.part").exists(), "no .part left behind");

    // A second call is a no-op (files are already validated on disk).
    assert_eq!(aswattha_core::install_model(&target).unwrap(), 0);

    let engine = aswattha_core::SemanticEngine::load(&target).expect("engine loads");
    let v = engine.embed_one("how a slope behaves when two points close in").unwrap();
    assert_eq!(v.len(), 384);
}
