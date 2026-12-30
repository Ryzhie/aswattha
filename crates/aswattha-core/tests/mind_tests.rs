//! Integration tests for the W14 Gardener engine: Parser, bonds/clusters,
//! Echo, time-travel, and versioned export/import.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::bundle::{read_bundle_archive, write_bundle_archive};
use aswattha_core::growth::{day_key, parse_as_of_ms};
use aswattha_core::model::*;
use aswattha_core::ulid::now_ms;
use aswattha_core::{
    BondConfig, BondKind, ChainRole, EchoOptions, EmbeddingProvider, ExportOptions, ImportOptions,
    LocalEmbeddingProvider, NewNote, Pos, Vault, VaultOptions,
};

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
            Some("mind-test"),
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

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

fn new_note(v: &mut Vault, title: &str, body: &str) -> NoteSummary {
    v.create_note(NewNote {
        title: title.into(),
        body: body.into(),
        ..Default::default()
    })
    .unwrap()
}

fn count_table(vault: &Vault, table: &str) -> i64 {
    let conn = rusqlite::Connection::open(vault.index_path()).unwrap();
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

// ----- Parser -----------------------------------------------------------

#[test]
fn parser_tags_pos_and_chains_and_persists_in_index() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(
        &mut v,
        "Energy",
        "Cells convert fuel into usable energy.\n\nBecause mitochondria release stored energy, the cell can work. Therefore energy is conserved.\n\nHowever, the cell does not create energy from nothing.",
    );

    let parse = v.parse_note(&note.id).unwrap();
    assert_eq!(parse.blocks.len(), 3);
    let first = &parse.blocks[0];
    let pos = |w: &str| {
        first
            .tokens
            .iter()
            .find(|t| t.norm == w)
            .map(|t| t.pos)
            .unwrap()
    };
    assert_eq!(pos("cells"), Pos::Noun);
    assert_eq!(pos("convert"), Pos::Verb);
    assert_eq!(pos("usable"), Pos::Adjective);
    assert_eq!(pos("energy"), Pos::Noun);
    assert_eq!(pos("into"), Pos::Preposition);
    assert_eq!(first.kind_suggestion, Some(BlockKind::Claim));

    // Second block: because → Reason; sentence-level chain; role Reason.
    let second = &parse.blocks[1];
    assert_eq!(second.role, Some(ChainRole::Reason));
    assert!(second
        .connectives
        .iter()
        .any(|c| c.norm == "because" && c.role == ChainRole::Reason));
    // Third block: however → Contrast.
    let third = &parse.blocks[2];
    assert_eq!(third.role, Some(ChainRole::Contrast));
    assert!(third.connectives.iter().any(|c| c.role == ChainRole::Contrast));

    // Cross-block chains with suggested typed edges.
    let reason_link = parse
        .chains
        .iter()
        .find(|c| c.block_id == second.block_id && c.role == ChainRole::Reason)
        .expect("reason chain");
    assert_eq!(reason_link.target_block_id.as_deref(), Some(first.block_id.as_str()));
    let edge = reason_link.suggested_edge.as_ref().unwrap();
    assert_eq!(edge.kind, "grounds");
    assert_eq!(edge.from, second.block_id);
    assert_eq!(edge.to, first.block_id);

    let contrast_link = parse
        .chains
        .iter()
        .find(|c| c.block_id == third.block_id && c.role == ChainRole::Contrast)
        .expect("contrast chain");
    assert_eq!(
        contrast_link.suggested_edge.as_ref().unwrap().kind,
        "contrasts"
    );

    // Intra-block sentence chain: "Therefore" in the second sentence of block 2.
    let intra = parse
        .chains
        .iter()
        .find(|c| c.block_id == second.block_id && c.sentence == 1 && c.role == ChainRole::Implication)
        .expect("intra-block implication");
    assert_eq!(intra.target_sentence, Some(0));
    assert!(intra.suggested_edge.is_none());

    // Stored in SQLite alongside the token index.
    assert!(count_table(&v, "block_analysis") >= 3);
    assert!(count_table(&v, "reasoning_chains") >= 2);
    assert!(count_table(&v, "tokens") > 0);

    // parse_block and reasoning_chains read the stored rows.
    let one = v.parse_block(&note.id, &second.block_id).unwrap();
    assert_eq!(one.text, second.text);
    assert!(!v.reasoning_chains(&note.id).unwrap().is_empty());

    // Rebuildable: rebuild_index reproduces identical analysis.
    v.rebuild_index().unwrap();
    let again = v.parse_note(&note.id).unwrap();
    assert_eq!(again, parse);

    // Index wipe + reopen reproduces the analysis from the Loro docs.
    let index_path = v.index_path();
    drop(v);
    let _ = fs::remove_file(&index_path);
    let _ = fs::remove_file(index_path.with_extension("sqlite-wal"));
    let _ = fs::remove_file(index_path.with_extension("sqlite-shm"));
    let mut v2 = tv.open();
    let reopened = v2.parse_note(&note.id).unwrap();
    assert_eq!(reopened, parse);
}

// ----- Bonds & clusters -------------------------------------------------

#[test]
fn bonds_clusters_explain_and_graph_export() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let n1 = new_note(
        &mut v,
        "Photosynthesis",
        "Photosynthesis converts light energy into chemical energy.",
    );
    let n2 = new_note(
        &mut v,
        "Plants",
        "Plants use photosynthesis to convert light into sugar.",
    );
    let n3 = new_note(
        &mut v,
        "Quantum",
        "Quantum mechanics describes tiny particles and fields.",
    );

    let bonds = v.bonds().unwrap();
    assert_eq!(bonds.len(), 1, "bonds: {bonds:?}");
    let b = &bonds[0];
    assert_eq!(b.from_note_id, n1.id);
    assert_eq!(b.to_note_id, n2.id);
    assert!(matches!(b.kind, BondKind::Bond | BondKind::Similar));
    assert!(b.cross_note);
    assert!(b.confidence > 0.0 && b.confidence <= 1.0);
    assert!(b.evidence.shared_tokens.iter().any(|t| t.token == "photosynthesis"));
    assert!(b.evidence.explanation.contains("shared terms"));
    assert!(b.id.starts_with("bnd_"));

    // Explain by id.
    let explained = v.explain_bond(&b.id).unwrap();
    assert_eq!(&explained, b);
    assert!(v.explain_bond(&b.id[..8]).is_ok());

    // Filter by note.
    assert_eq!(v.bonds_for_note(&n1.id).unwrap().len(), 1);
    assert!(v.bonds_for_note(&n3.id).unwrap().is_empty());

    // Clusters: one community containing both blocks, stable id.
    let clusters = v.clusters().unwrap();
    assert_eq!(clusters.len(), 1);
    let c = &clusters[0];
    assert!(c.id.starts_with("cl_"));
    assert_eq!(c.size, 2);
    assert!(c.note_ids.contains(&n1.id));
    assert!(c.note_ids.contains(&n2.id));
    assert!(c.keywords.iter().any(|k| k == "photosynthesis" || k == "energy"));
    assert!(c.cohesion > 0.0);

    // Graph export carries typed edges, bonds and clusters.
    let graph = v.graph().unwrap();
    assert_eq!(graph.nodes.len(), 3);
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == n1.id && e.to == n2.id && e.kind == b.kind.as_str()));
    assert_eq!(graph.bonds.len(), 1);
    assert_eq!(graph.clusters.len(), 1);
    assert_eq!(graph.clusters[0].id, c.id);

    // Note similarity.
    let sim = v.similar_notes(&n1.id, 5).unwrap();
    assert_eq!(sim.len(), 1);
    assert_eq!(sim[0].note_id, n2.id);
    assert!(sim[0].score > 0.0);
    assert!(sim[0].shared_tokens.contains(&"photosynthesis".to_string()));

    // Rebuild is deterministic: deleting the index and reopening gives the
    // same bonds, clusters and graph.
    let graph_before = graph.clone();
    let index_path = v.index_path();
    drop(v);
    let _ = fs::remove_file(&index_path);
    let _ = fs::remove_file(index_path.with_extension("sqlite-wal"));
    let _ = fs::remove_file(index_path.with_extension("sqlite-shm"));
    let mut v2 = tv.open();
    assert_eq!(v2.graph().unwrap(), graph_before);
    assert_eq!(v2.bonds().unwrap(), bonds);
    assert_eq!(v2.clusters().unwrap(), clusters);
}

#[test]
fn contrasts_are_typed_edges_and_excluded_from_cluster_membership() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let _claim = new_note(
        &mut v,
        "Claim",
        "The plan works because the evidence is strong and reliable.",
    );
    let _counter = new_note(
        &mut v,
        "Counter",
        "However, the plan does not work because the evidence is weak.",
    );
    let bonds = v.bonds().unwrap();
    let contrast = bonds
        .iter()
        .find(|b| b.kind == BondKind::Contrasts)
        .expect("contrast bond");
    assert!(contrast.evidence.explanation.contains("shared terms"));
    // The contrast edge does not join the two blocks into one cluster.
    let clusters = v.clusters().unwrap();
    assert!(clusters.iter().all(|c| c.size == 1));
}

#[test]
fn optional_local_embedding_provider_offline() {
    let tv = TestVault::new();
    fs::create_dir_all(tv.path(".aswattha")).unwrap();
    fs::write(
        tv.path(".aswattha/embeddings.txt"),
        "photosynthesis 1.0 0.0 0.0\nlight 0.8 0.2 0.0\nplant 0.9 0.1 0.0\nquantum 0.0 0.0 1.0\nparticles 0.0 0.0 1.0\n",
    )
    .unwrap();
    let mut v = tv.open();
    new_note(
        &mut v,
        "Photosynthesis",
        "Photosynthesis converts light energy into chemical energy.",
    );
    new_note(
        &mut v,
        "Plants",
        "Plants use photosynthesis to convert light into sugar.",
    );
    new_note(&mut v, "Quantum", "Quantum mechanics describes tiny particles.");

    let provider = LocalEmbeddingProvider::discover(Some(v.root())).expect("local vectors");
    assert!(provider.available());
    assert_eq!(provider.len(), 5);
    let report = v
        .recompute_bonds_with(&BondConfig::default(), Some(&provider))
        .unwrap();
    assert_eq!(report.provider, "tfidf+local-embeddings");
    let bonds = v.bonds().unwrap();
    assert!(!bonds.is_empty());
    assert!(bonds
        .iter()
        .any(|b| b.evidence.embedding_similarity.is_some()));
    assert!(bonds.iter().all(|b| b.evidence.provider.contains("local-embeddings")));
}

// ----- Echo -------------------------------------------------------------

#[test]
fn echo_suggests_from_own_writing_only() {
    let tv = TestVault::new();
    let mut v = tv.open();
    new_note(
        &mut v,
        "Foxes",
        "The quick brown fox jumps over the lazy dog. The quick brown fox sleeps in the sun.",
    );
    new_note(
        &mut v,
        "Turtles",
        "A slow green turtle walks past the quiet pond.",
    );
    // Source notes are excluded by default.
    v.create_note(NewNote {
        title: "Source Book".into(),
        body: "The quick brown zebra is a quotation from a source.".into(),
        note_type: Some("source".into()),
        ..Default::default()
    })
    .unwrap();

    // Next word / phrase after a space.
    let next = v.echo_suggest("The quick ", 9).unwrap();
    assert!(!next.is_empty(), "suggestions: {next:?}");
    assert_eq!(next[0].text.to_lowercase(), "brown fox");
    assert_eq!(next[0].kind, "phrase");
    assert_eq!(next[0].insert, "brown fox");
    assert!(next.iter().all(|s| !s.text.to_lowercase().contains("zebra")));

    // Word completion for a partial word.
    let comp = v.echo_suggest("The quick br", 9).unwrap();
    assert!(!comp.is_empty(), "suggestions: {comp:?}");
    assert_eq!(comp[0].text.to_lowercase(), "brown");
    assert_eq!(comp[0].insert, "own");
    assert!(comp[0].replaces_partial);
    assert!(comp.iter().all(|s| !s.text.to_lowercase().contains("zebra")));

    // Include sources toggles the excluded source text in.
    let with_sources = v
        .echo_suggest_with(
            "The quick br",
            &EchoOptions {
                limit: 9,
                include_sources: true,
                exclude: vec![],
            },
        )
        .unwrap();
    assert!(with_sources.iter().any(|s| s.text.to_lowercase() == "brown"));

    // Stats + cold start message data.
    let stats = v.echo_stats().unwrap();
    assert!(stats.words >= 8);
    assert!(stats.notes >= 2);
    assert!(stats.phrases >= 2);
    assert_eq!(stats.source_blocks, 1);

    // Acceptance learning: reject "brown fox" repeatedly, accept another.
    for _ in 0..8 {
        v.echo_reject("brown fox").unwrap();
    }
    let after_reject = v.echo_suggest("The quick ", 9).unwrap();
    assert!(!after_reject.is_empty());
    assert!(after_reject[0].text.to_lowercase() != "brown fox" || after_reject[0].score < next[0].score);
    v.echo_accept("brown fox").unwrap();

    // Rebuild echo tables from block texts.
    let before = v.echo_suggest("The quick br", 9).unwrap();
    v.rebuild_echo().unwrap();
    let after = v.echo_suggest("The quick br", 9).unwrap();
    assert_eq!(
        before.iter().map(|s| s.text.clone()).collect::<Vec<_>>(),
        after.iter().map(|s| s.text.clone()).collect::<Vec<_>>()
    );
    assert!(count_table(&v, "echo_ngrams") > 0);
    assert!(count_table(&v, "echo_phrases") > 0);
}

// ----- Time-travel ------------------------------------------------------

#[test]
fn growth_events_and_vault_at_date() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let n1 = new_note(
        &mut v,
        "Photosynthesis",
        "Photosynthesis converts light energy into chemical energy.",
    );
    let n2 = new_note(
        &mut v,
        "Plants",
        "Plants use photosynthesis to convert light into sugar.",
    );
    // A concept note with a state_history transition on a fixed day.
    let (concept_at, _) = parse_as_of_ms("2026-12-05").unwrap();
    let concept_ms = concept_at - 3_600_000;
    // format_rfc3339 truncates to whole seconds, so use a whole-second stamp.
    let created_ms = (parse_as_of_ms("2026-12-01").unwrap().0 - 12 * 3_600_000) / 1000 * 1000;
    let created_iso = aswattha_core::ulid::format_rfc3339(created_ms);
    let concept_md = format!(
        "---\ntitle: Energy Concept\nid: 01ARZ3NDEKTSV4RRFFQ69G5FAV\ntype: concept\ncreated: {created_iso}\nstate_history:\n  - from: developing\n    to: permanent\n    at: {concept_ms}\n---\nEnergy is the capacity to do work.\n"
    );
    v.import_markdown(Some("notes/energy-concept.md"), &concept_md)
        .unwrap();

    let report = v.growth().unwrap();
    let today = day_key(now_ms());
    let today_row = report
        .days
        .iter()
        .find(|d| d.date == today)
        .expect("today row");
    assert!(today_row.notes_created >= 2);
    assert!(today_row.blocks_created >= 2);
    assert!(today_row.words_added > 0);
    assert!(today_row.bonds_formed >= 1);
    assert!(report.totals.notes >= 3);
    assert!(report.totals.bonds >= 1);
    assert!(report.totals.clusters >= 1);
    assert!(report.totals.concepts >= 1);

    // Historical day events: note created 2026-12-01, concept reached 2026-12-05.
    let dec1 = v.growth_range(Some("2026-12-01"), Some("2026-12-01")).unwrap();
    assert_eq!(dec1.days.len(), 1);
    assert_eq!(dec1.days[0].notes_created, 1);
    let dec5 = v.growth_range(Some("2026-12-05"), Some("2026-12-05")).unwrap();
    assert_eq!(dec5.days.len(), 1);
    assert_eq!(dec5.days[0].concepts_reached, 1);

    // vault_at before the vault existed → empty.
    let ancient = v.vault_at("2000-01-01").unwrap();
    assert_eq!(ancient.counts.notes, 0);
    assert_eq!(ancient.counts.blocks, 0);
    assert_eq!(ancient.counts.bonds, 0);
    assert_eq!(ancient.counts.concepts, 0);

    // vault_at in the future → full current state.
    let future = v.vault_at("2999-01-01").unwrap();
    assert_eq!(future.counts.notes, 3);
    assert!(future.counts.blocks >= 3);
    assert!(future.counts.words > 0);
    assert!(future.counts.bonds >= 1);
    assert!(future.counts.clusters >= 1);
    assert_eq!(future.counts.concepts, 1);
    assert!(future.notes.iter().any(|n| n.id == n1.id));
    assert!(future.notes.iter().any(|n| n.id == n2.id));
    assert!(future
        .notes
        .iter()
        .any(|n| n.title == "Energy Concept" && n.state == "permanent"));
    let concept_note = future
        .notes
        .iter()
        .find(|n| n.title == "Energy Concept")
        .unwrap();
    assert!(concept_note.created_ms == created_ms);
    assert!(future
        .blocks
        .iter()
        .any(|b| b.text.contains("Photosynthesis converts")));
    assert!(!future.bonds.is_empty());

    // Editing a block keeps vault_at(today) on the current text.
    std::thread::sleep(std::time::Duration::from_millis(5));
    let view = v.read_note(&n2.id).unwrap();
    v.edit_block(
        &n2.id,
        &view.blocks[0].id,
        "Plants use photosynthesis to convert light into sugar and stored energy.",
    )
    .unwrap();
    let today_view = v.vault_at(&today).unwrap();
    assert!(today_view
        .blocks
        .iter()
        .any(|b| b.text == "Plants use photosynthesis to convert light into sugar and stored energy."));
    // The edit adds a note_edited event for today.
    let report2 = v.growth().unwrap();
    let today_row2 = report2.days.iter().find(|d| d.date == today).unwrap();
    assert!(today_row2.notes_edited >= 1);

    // events() exposes the persisted event rows.
    let events = v.events(None, None).unwrap();
    assert!(events.iter().any(|e| e.kind == "note_created"));
    assert!(events.iter().any(|e| e.kind == "block_created"));
    assert!(events.iter().any(|e| e.kind == "bond_formed"));
    assert!(events.iter().any(|e| e.kind == "concept_reached"));
    assert!(count_table(&v, "events") > 0);
}

// ----- Export / import --------------------------------------------------

fn build_sample_vault(tv: &TestVault) -> Vault {
    let mut v = tv.open();
    let n1 = new_note(
        &mut v,
        "Photosynthesis",
        "Photosynthesis converts light energy into chemical energy.\n\nBecause mitochondria release stored energy, the cell can work.",
    );
    let _n2 = new_note(
        &mut v,
        "Plants",
        "Plants use photosynthesis to convert light into sugar.",
    );
    // Save a moment so history travels with the document.
    let view = v.read_note(&n1.id).unwrap();
    v.commit(&n1.id, Some(&view.blocks[0].id), Some("baseline"), MomentKind::Manual)
        .unwrap();
    v.edit_block(
        &n1.id,
        &view.blocks[0].id,
        "Photosynthesis converts light energy into chemical energy stored in glucose.",
    )
    .unwrap();
    // Board + metadata sidecars.
    fs::create_dir_all(tv.path("boards")).unwrap();
    fs::write(tv.path("boards/board-1.json"), r#"{"nodes":[{"id":"n1","x":10,"y":20}]}"#).unwrap();
    fs::write(
        tv.path(".aswattha/register.json"),
        r#"{"entries":[{"keyword":"energy","trailheads":["b1"]}]}"#,
    )
    .unwrap();
    // Local secrets that must never be exported.
    fs::write(tv.path(".aswattha/keyring.json"), r#"{"keys":["secret"]}"#).unwrap();
    fs::create_dir_all(tv.path(".aswattha/sync")).unwrap();
    fs::write(tv.path(".aswattha/sync/state.json"), r#"{"token":"nope"}"#).unwrap();
    v
}

#[test]
fn export_import_roundtrip_is_byte_identical_and_idempotent() {
    let src_tv = TestVault::new();
    let mut src = build_sample_vault(&src_tv);
    let src_notes: BTreeMap<String, Vec<u8>> = fs::read_dir(src_tv.path("notes"))
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map(|x| x == "md").unwrap_or(false))
        .map(|e| {
            (
                e.file_name().to_string_lossy().to_string(),
                fs::read(e.path()).unwrap(),
            )
        })
        .collect();
    assert_eq!(src_notes.len(), 2);
    let src_note_views: Vec<NoteView> = src
        .list_notes()
        .unwrap()
        .iter()
        .map(|n| src.read_note(&n.id).unwrap())
        .collect();
    let src_graph = src.graph().unwrap();
    let src_bonds = src.bonds().unwrap();

    let bundle_path = src_tv.path("export/aswattha-vault.tar");
    let report = src.export_bundle(&bundle_path).unwrap();
    assert_eq!(report.format, "aswattha-vault/1");
    assert_eq!(report.notes, 2);
    assert_eq!(report.boards, 1);
    assert_eq!(report.documents, 2);
    assert!(report.bytes > 1024);

    // Manifest inspection.
    let manifest = Vault::inspect_bundle(&bundle_path).unwrap();
    assert_eq!(manifest.format, "aswattha-vault/1");
    assert_eq!(manifest.format_version.major, 1);
    assert_eq!(manifest.counts.notes, 2);
    assert_eq!(manifest.counts.boards, 1);
    assert!(manifest.checksums.contains_key("notes/photosynthesis.md"));
    assert!(!manifest.checksums.keys().any(|k| k.contains("keyring")));
    assert!(!manifest.checksums.keys().any(|k| k.contains("sync/")));
    assert!(manifest.checksums.contains_key("boards/board-1.json"));
    assert!(manifest.checksums.contains_key(".aswattha/register.json"));
    // Secrets are not in the archive bytes at all.
    let raw = fs::read(&bundle_path).unwrap();
    assert!(!raw.windows(b"keyring.json".len()).any(|w| w == b"keyring.json"));
    assert!(!raw.windows(b"\"secret\"".len()).any(|w| w == b"\"secret\""));

    // Dry-run import into a fresh vault writes nothing.
    let dst_tv = TestVault::new();
    let mut dry = dst_tv.open();
    let dry_report = dry
        .import_bundle_with(&bundle_path, &ImportOptions { dry_run: true })
        .unwrap();
    assert!(dry_report.dry_run);
    assert_eq!(dry_report.notes_added, 2);
    assert!(dry.list_notes().unwrap().is_empty());
    assert!(!dst_tv.path("boards/board-1.json").exists());
    assert!(!dst_tv.path(".aswattha/register.json").exists());
    drop(dry);

    // Real import into the fresh vault.
    let mut dst = dst_tv.open();
    let imported = dst.import_bundle(&bundle_path).unwrap();
    assert_eq!(imported.format, "aswattha-vault/1");
    assert_eq!(imported.notes_added, 2);
    assert_eq!(imported.notes_updated, 0);
    assert_eq!(imported.notes_unchanged, 0);
    assert_eq!(imported.boards_imported, 1);
    assert_eq!(imported.metadata_imported, 1);
    assert_eq!(imported.checksums_verified, manifest.checksums.len());
    assert!(imported.warnings.is_empty(), "warnings: {:?}", imported.warnings);

    // Notes are byte-identical projections and keep ids, blocks, moments.
    let dst_notes: BTreeMap<String, Vec<u8>> = fs::read_dir(dst_tv.path("notes"))
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map(|x| x == "md").unwrap_or(false))
        .map(|e| {
            (
                e.file_name().to_string_lossy().to_string(),
                fs::read(e.path()).unwrap(),
            )
        })
        .collect();
    assert_eq!(dst_notes, src_notes);
    for view in &src_note_views {
        let got = dst.read_note(&view.note.id).unwrap();
        assert_eq!(got.note.title, view.note.title);
        assert_eq!(got.blocks.len(), view.blocks.len());
        for (a, b) in got.blocks.iter().zip(view.blocks.iter()) {
            assert_eq!(a.text, b.text);
            assert_eq!(a.take_id, b.take_id);
            assert_eq!(a.moment_count, b.moment_count);
        }
    }
    // Boards and metadata imported; secrets not.
    assert_eq!(
        fs::read(dst_tv.path("boards/board-1.json")).unwrap(),
        fs::read(src_tv.path("boards/board-1.json")).unwrap()
    );
    assert!(dst_tv.path(".aswattha/register.json").exists());
    assert!(!dst_tv.path(".aswattha/keyring.json").exists());
    assert!(!dst_tv.path(".aswattha/sync/state.json").exists());

    // Derived state is rebuilt identically on import (index, bonds, parse, echo).
    let dst_graph = dst.graph().unwrap();
    assert_eq!(dst_graph.nodes, src_graph.nodes);
    assert_eq!(dst_graph.edges, src_graph.edges);
    assert_eq!(dst_graph.bonds.len(), src_graph.bonds.len());
    assert_eq!(dst_graph.clusters.len(), src_graph.clusters.len());
    assert_eq!(dst.bonds().unwrap().len(), src_bonds.len());
    assert!(!dst.parse_note(&src_note_views[0].note.id).unwrap().blocks.is_empty());
    assert!(!dst.echo_suggest("Photosynthesis conv", 5).unwrap().is_empty());

    // Importing the same bundle twice is a no-op.
    let again = dst.import_bundle(&bundle_path).unwrap();
    assert_eq!(again.notes_added, 0);
    assert_eq!(again.notes_updated, 0);
    assert_eq!(again.notes_unchanged, 2);
    assert_eq!(again.boards_imported, 0);
    assert_eq!(again.boards_unchanged, 1);
    assert_eq!(again.metadata_imported, 0);
    assert_eq!(again.metadata_unchanged, 1);
    // Still byte-identical after the second import.
    let dst_notes2: BTreeMap<String, Vec<u8>> = fs::read_dir(dst_tv.path("notes"))
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map(|x| x == "md").unwrap_or(false))
        .map(|e| {
            (
                e.file_name().to_string_lossy().to_string(),
                fs::read(e.path()).unwrap(),
            )
        })
        .collect();
    assert_eq!(dst_notes2, src_notes);
}

#[test]
fn import_upgrades_v0_and_refuses_newer_major_and_bad_checksums() {
    let src_tv = TestVault::new();
    let mut src = build_sample_vault(&src_tv);
    let bundle_path = src_tv.path("bundle.tar");
    src.export_bundle_with(
        &bundle_path,
        &ExportOptions {
            include_store: false,
            include_sidecars: false,
        },
    )
    .unwrap();
    let raw = fs::read(&bundle_path).unwrap();
    let files = read_bundle_archive(&raw).unwrap();
    assert!(!files.keys().any(|k| k.starts_with(".aswattha/store/")));

    // --- v0 bundle: legacy manifest, markdown-only notes ---------------
    let mut v0_files = files.clone();
    v0_files.insert(
        "manifest.json".into(),
        serde_json::to_vec(&serde_json::json!({
            "version": 0,
            "format": "aswattha-vault/0",
            "created_at": "2026-01-01T00:00:00Z"
        }))
        .unwrap(),
    );
    let v0_tar = write_bundle_archive(&v0_files).unwrap();
    let v0_path = src_tv.path("v0.tar");
    fs::write(&v0_path, v0_tar).unwrap();

    let dst_tv = TestVault::new();
    let mut dst = dst_tv.open();
    let report = dst.import_bundle(&v0_path).unwrap();
    assert_eq!(report.format, "aswattha-vault/1");
    assert_eq!(report.migrated_from.as_deref(), Some("aswattha-vault/0"));
    assert_eq!(report.notes_added, 2);
    assert_eq!(report.boards_imported, 1);
    assert_eq!(dst.list_notes().unwrap().len(), 2);
    // Markdown notes were imported with their ids preserved.
    let titles: Vec<String> = dst.list_notes().unwrap().into_iter().map(|n| n.title).collect();
    assert!(titles.contains(&"Photosynthesis".to_string()));
    assert!(titles.contains(&"Plants".to_string()));

    // --- newer major is refused with a clear message --------------------
    let mut v2_files = files.clone();
    let mut manifest: serde_json::Value =
        serde_json::from_slice(files.get("manifest.json").unwrap()).unwrap();
    manifest["format"] = serde_json::json!("aswattha-vault/2");
    manifest["format_version"] = serde_json::json!({"major": 2, "minor": 0});
    v2_files.insert("manifest.json".into(), serde_json::to_vec(&manifest).unwrap());
    let v2_path = src_tv.path("v2.tar");
    fs::write(&v2_path, write_bundle_archive(&v2_files).unwrap()).unwrap();
    let fresh_tv = TestVault::new();
    let mut fresh = fresh_tv.open();
    let err = fresh.import_bundle(&v2_path).unwrap_err();
    let msg = err.to_string();
    assert!(msg.contains("newer than supported"), "unexpected error: {msg}");
    assert!(msg.contains("update the app"));
    assert!(fresh.list_notes().unwrap().is_empty());

    // --- checksum mismatch is rejected ----------------------------------
    let mut bad_files = files.clone();
    let note_key = bad_files
        .keys()
        .find(|k| k.starts_with("notes/") && k.ends_with(".md"))
        .cloned()
        .unwrap();
    let mut content = bad_files.get(&note_key).unwrap().clone();
    content.extend_from_slice(b"\nTampered.");
    bad_files.insert(note_key.clone(), content);
    let bad_path = src_tv.path("bad.tar");
    fs::write(&bad_path, write_bundle_archive(&bad_files).unwrap()).unwrap();
    let err = fresh.import_bundle(&bad_path).unwrap_err();
    assert!(err.to_string().contains("checksum mismatch"), "unexpected: {err}");
    assert!(fresh.list_notes().unwrap().is_empty());

    // --- missing manifest is rejected -----------------------------------
    let mut no_manifest = files.clone();
    no_manifest.remove("manifest.json");
    let nm_path = src_tv.path("nomanifest.tar");
    fs::write(&nm_path, write_bundle_archive(&no_manifest).unwrap()).unwrap();
    let err = fresh.import_bundle(&nm_path).unwrap_err();
    assert!(err.to_string().contains("missing manifest.json"));
}
