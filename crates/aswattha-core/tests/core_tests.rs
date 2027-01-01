//! Integration tests for the vault, projector, history, index, and graph.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::frontmatter::{parse_note_file, split_frontmatter};
use aswattha_core::history::{append_take_moment, KEEP_AUTO_MOMENTS, QUIET_RETENTION_MS};
use aswattha_core::model::*;
use aswattha_core::projector::render_note;
use aswattha_core::ulid::{is_ulid, now_ms};
use aswattha_core::{AswatthaError, NoteDoc, Vault, VaultOptions};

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
            Some("test"),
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

fn new_note(vault: &mut Vault, title: &str, body: &str) -> NoteSummary {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            ..Default::default()
        })
        .unwrap()
}

fn assert_projection_matches(vault: &Vault, note_id: &str) {
    let doc = vault.load_doc(note_id).unwrap();
    let meta = doc.meta().unwrap();
    let rendered = render_note(&doc).unwrap();
    let on_disk = fs::read_to_string(vault.root().join(&meta.path)).unwrap();
    assert_eq!(
        rendered, on_disk,
        "file must equal render(doc) byte-for-byte"
    );
}

#[test]
fn init_creates_layout_and_reopen_works() {
    let tv = TestVault::new();
    assert!(tv.path(".aswattha/vault.json").exists());
    assert!(tv.path(".aswattha/store").is_dir());
    assert!(tv.path(".aswattha/tombstones.json").exists());
    assert!(tv.path("notes").is_dir());
    let v = tv.open();
    assert_eq!(v.name(), "test");
    assert!(v.config().vault_id.len() == 26);
    let err = Vault::init_with_options(
        &tv.root,
        None,
        VaultOptions {
            state_dir: Some(tv.state.clone()),
            auto_reconcile: false,
        },
    )
    .unwrap_err();
    assert!(matches!(err, AswatthaError::AlreadyInitialized(_)));
    let err = Vault::open_with_options(
        tv.path("missing"),
        VaultOptions {
            state_dir: Some(tv.state.clone()),
            auto_reconcile: false,
        },
    )
    .unwrap_err();
    assert!(matches!(err, AswatthaError::NotInitialized(_)));
}

#[test]
fn create_note_projects_canonical_markdown_and_sidecar() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = v
        .create_note(NewNote {
            title: "First Note".into(),
            body: "# Heading\n\nHello [[World]] and [[World|again]].".into(),
            note_type: Some("concept".into()),
            tags: vec!["maths".into(), "test".into()],
            aliases: vec!["FN".into()],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(note.path, "notes/first-note.md");
    assert!(is_ulid(&note.id));
    assert_eq!(note.block_count, 2);

    let file = tv.path("notes/first-note.md");
    let content = fs::read_to_string(&file).unwrap();
    let (yaml, body) = split_frontmatter(&content);
    assert!(yaml.is_some());
    let (parsed, _) = parse_note_file(&content).unwrap();
    let parsed = parsed.unwrap();
    assert_eq!(parsed.id.as_deref(), Some(note.id.as_str()));
    assert_eq!(parsed.title.as_deref(), Some("First Note"));
    assert_eq!(parsed.note_type.as_deref(), Some("concept"));
    assert_eq!(parsed.tags, vec!["maths", "test"]);
    assert_eq!(parsed.aliases, vec!["FN"]);
    assert_eq!(body, "# Heading\n\nHello [[World]] and [[World|again]].\n");

    let doc = v.load_doc(&note.id).unwrap();
    assert_eq!(render_note(&doc).unwrap(), content);

    let sidecar: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(tv.path("notes/first-note.md.json")).unwrap())
            .unwrap();
    assert_eq!(sidecar["id"], note.id.as_str());
    assert_eq!(sidecar["block_count"], 2);
    assert_eq!(sidecar["links"][0]["target"], "World");
    assert_eq!(sidecar["links"][0]["count"], 2);
    assert_eq!(sidecar["history"]["moments"], 2);
    assert_eq!(sidecar["history"]["note_moments"], 1);

    let view = v.read_note(&note.id).unwrap();
    assert_eq!(view.blocks.len(), 2);
    assert_eq!(view.blocks[0].text, "# Heading");
    assert_eq!(view.blocks[1].text, "Hello [[World]] and [[World|again]].");
    assert_eq!(view.blocks[0].moment_count, 1);
    assert_projection_matches(&v, &note.id);
}

#[test]
fn projector_is_idempotent_and_equal_import_is_a_noop() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Idempotent", "Alpha.\n\nBeta.");
    let file = tv.path(&note.path);
    let content = fs::read_to_string(&file).unwrap();
    let store_path = tv.path(&format!(
        ".aswattha/store/{}.loro",
        hex::encode(note.id.as_bytes())
    ));
    let store_before = fs::read(&store_path).unwrap();

    let outcome = v.import_markdown(Some(&note.path), &content).unwrap();
    assert_eq!(outcome.status, ImportStatus::Noop);
    assert_eq!(outcome.note_id, note.id);
    assert_eq!(fs::read(&store_path).unwrap(), store_before);
    assert_eq!(fs::read_to_string(&file).unwrap(), content);

    let events = v.rescan().unwrap();
    assert!(events.is_empty(), "rescan should be a no-op: {events:?}");
    assert_eq!(fs::read_to_string(&file).unwrap(), content);

    // Re-rendering the loaded document gives the same bytes again.
    let doc = v.load_doc(&note.id).unwrap();
    assert_eq!(render_note(&doc).unwrap(), content);
}

#[test]
fn external_edit_preserves_block_identity_and_adds_moments() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Edited", "Alpha.\n\nBeta.\n\nGamma.");
    let before = v.read_note(&note.id).unwrap();
    let id_a = before.blocks[0].id.clone();
    let id_b = before.blocks[1].id.clone();
    let id_c = before.blocks[2].id.clone();

    let file = tv.path(&note.path);
    let mut content = fs::read_to_string(&file).unwrap();
    let new_body = "Alpha.\n\nBeta edited.\n\nDelta.\n";
    let (yaml, _) = split_frontmatter(&content);
    content = format!("---\n{}---\n{}", yaml.unwrap(), new_body);
    fs::write(&file, &content).unwrap();

    let events = v.rescan().unwrap();
    assert!(
        events.iter().any(|e| matches!(e, SyncEvent::Updated { note_id, blocks_changed, .. } if note_id == &note.id && *blocks_changed == 2)),
        "events: {events:?}"
    );
    let after = v.read_note(&note.id).unwrap();
    assert_eq!(after.blocks.len(), 3);
    assert_eq!(after.blocks[0].id, id_a);
    assert_eq!(after.blocks[0].text, "Alpha.");
    assert_eq!(after.blocks[1].id, id_b, "edited block keeps its id");
    assert_eq!(after.blocks[1].text, "Beta edited.");
    assert_eq!(
        after.blocks[2].id, id_c,
        "block edited in place keeps its id"
    );
    assert_eq!(after.blocks[2].text, "Delta.");
    assert_eq!(after.blocks[1].moment_count, 2);
    assert_eq!(after.blocks[2].moment_count, 2);
    assert_projection_matches(&v, &note.id);
    assert_eq!(
        fs::read_to_string(&file).unwrap(),
        render_note(&v.load_doc(&note.id).unwrap()).unwrap()
    );

    // Re-import is now a no-op.
    assert!(v.rescan().unwrap().is_empty());

    // Remove the last block externally: it is unplaced but kept in the doc.
    let current_content = fs::read_to_string(&file).unwrap();
    let (yaml, _) = split_frontmatter(&current_content);
    let removed_content = format!("---\n{}---\nAlpha.\n\nBeta edited.\n", yaml.unwrap());
    fs::write(&file, &removed_content).unwrap();
    let events = v.rescan().unwrap();
    assert!(
        events.iter().any(|e| matches!(e, SyncEvent::Updated { note_id, blocks_changed, .. } if note_id == &note.id && *blocks_changed == 1)),
        "events: {events:?}"
    );
    let after = v.read_note(&note.id).unwrap();
    assert_eq!(after.blocks.len(), 2);
    assert!(after.blocks.iter().all(|b| b.id != id_c));
    let doc = v.load_doc(&note.id).unwrap();
    assert!(doc.blocks().contains_key(&id_c));
    assert!(!doc.order().contains(&id_c));
    assert_projection_matches(&v, &note.id);
}

#[test]
fn external_file_deletion_is_restored_and_reported() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Restore Me", "Keep me around.");
    let file = tv.path(&note.path);
    let original = fs::read_to_string(&file).unwrap();
    fs::remove_file(&file).unwrap();
    assert!(!file.exists());

    let events = v.rescan().unwrap();
    assert_eq!(
        events,
        vec![SyncEvent::RestoredFromDeletion {
            note_id: note.id.clone(),
            path: note.path.clone()
        }]
    );
    assert!(file.exists());
    assert_eq!(fs::read_to_string(&file).unwrap(), original);
    assert_eq!(v.list_notes().unwrap().len(), 1);
}

#[test]
fn new_external_file_is_imported_with_minted_ulid() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let ext = tv.path("notes/external.md");
    fs::write(&ext, "# External Title\n\nSome text with [[Other]].\n").unwrap();

    let events = v.rescan().unwrap();
    assert!(
        matches!(events.as_slice(), [SyncEvent::Created { .. }]),
        "events: {events:?}"
    );
    let notes = v.list_notes().unwrap();
    assert_eq!(notes.len(), 1);
    let note = &notes[0];
    assert_eq!(note.title, "External Title");
    assert!(is_ulid(&note.id));
    assert_eq!(note.path, "notes/external.md");
    let content = fs::read_to_string(&ext).unwrap();
    assert!(content.starts_with("---\n"));
    let (parsed, body) = parse_note_file(&content).unwrap();
    let parsed = parsed.unwrap();
    assert_eq!(parsed.id.as_deref(), Some(note.id.as_str()));
    assert_eq!(body, "# External Title\n\nSome text with [[Other]].\n");
    assert_eq!(v.read_note(&note.id).unwrap().blocks.len(), 2);
    assert!(v.rescan().unwrap().is_empty());
}

#[test]
fn external_rename_keeps_note_id_and_updates_path() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Move Me", "Body.");
    let old_file = tv.path(&note.path);
    let new_file = tv.path("notes/moved-elsewhere.md");
    fs::rename(&old_file, &new_file).unwrap();
    let events = v.rescan().unwrap();
    assert!(
        events.iter().any(|e| matches!(e, SyncEvent::Moved { note_id, from, to } if note_id == &note.id && from == "notes/move-me.md" && to == "notes/moved-elsewhere.md")),
        "events: {events:?}"
    );
    let after = v.read_note(&note.id).unwrap();
    assert_eq!(after.note.path, "notes/moved-elsewhere.md");
    assert_eq!(after.note.id, note.id);
    assert!(new_file.exists());
    assert!(!old_file.exists());
    assert!(!tv.path("notes/move-me.md.json").exists());
    assert!(tv.path("notes/moved-elsewhere.md.json").exists());
    assert!(v.rescan().unwrap().is_empty());
}

#[test]
fn delete_note_tombstones_and_resists_resurrection() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Doomed", "Unique phrase xylophone.");
    let content = fs::read_to_string(tv.path(&note.path)).unwrap();
    assert_eq!(v.search("xylophone", 10).unwrap().len(), 1);

    v.delete_note(&note.id).unwrap();
    assert!(!tv.path(&note.path).exists());
    assert!(!tv.path("notes/doomed.md.json").exists());
    assert!(v.list_notes().unwrap().is_empty());
    assert!(v.search("xylophone", 10).unwrap().is_empty());

    // Resurrect the file from a copy: the sticky tombstone removes it again.
    fs::write(tv.path(&note.path), &content).unwrap();
    let events = v.rescan().unwrap();
    assert!(
        events.iter().any(
            |e| matches!(e, SyncEvent::TombstoneEnforced { note_id, .. } if note_id == &note.id)
        ),
        "events: {events:?}"
    );
    assert!(!tv.path(&note.path).exists());
    assert!(v.list_notes().unwrap().is_empty());
    assert!(v.resolve_note(&note.id).is_err());

    // Reopening keeps the tombstone.
    drop(v);
    let mut v2 = tv.open();
    assert!(v2.list_notes().unwrap().is_empty());
    assert!(v2.search("xylophone", 10).unwrap().is_empty());
}

#[test]
fn edit_block_validates_and_updates_projection() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Edits", "First block.\n\nSecond block.");
    let view = v.read_note(&note.id).unwrap();
    let b1 = view.blocks[0].id.clone();

    let updated = v.edit_block(&note.id, &b1, "First block, edited.").unwrap();
    assert_eq!(updated.text, "First block, edited.");
    assert_projection_matches(&v, &note.id);
    let content = fs::read_to_string(tv.path(&note.path)).unwrap();
    assert!(content.contains("First block, edited."));
    assert!(v.search("edited", 10).unwrap().len() == 1);

    // Block ids accept unique prefixes (on a single-block note the prefix is unambiguous).
    let solo = new_note(&mut v, "Solo", "Only block.");
    let solo_block = v.read_note(&solo.id).unwrap().blocks[0].id.clone();
    let prefix = &solo_block[..10];
    let updated_solo = v.edit_block(&solo.id, prefix, "Via prefix.").unwrap();
    assert_eq!(updated_solo.id, solo_block);
    assert_eq!(updated_solo.text, "Via prefix.");
    // Ambiguous prefixes are rejected rather than guessed.
    let prefix_two = &b1[..10];
    assert!(matches!(
        v.edit_block(&note.id, prefix_two, "x"),
        Err(AswatthaError::InvalidArgument(_))
    ));

    // Multi-paragraph or empty text is not a single block.
    assert!(matches!(
        v.edit_block(&note.id, &b1, "One\n\nTwo"),
        Err(AswatthaError::InvalidBlockText(_))
    ));
    assert!(matches!(
        v.edit_block(&note.id, &b1, "   "),
        Err(AswatthaError::InvalidBlockText(_))
    ));
    assert!(matches!(
        v.edit_block(&note.id, &b1, "# Heading\nbody"),
        Err(AswatthaError::InvalidBlockText(_))
    ));
    // Multi-line single block is fine.
    let multi = v.edit_block(&note.id, &b1, "Line one\nline two").unwrap();
    assert_eq!(multi.text, "Line one\nline two");
    assert_projection_matches(&v, &note.id);
    assert_eq!(
        v.edit_block(&note.id, "nope", "x").unwrap_err().to_string(),
        "block not found: nope"
    );
}

#[test]
fn set_body_aligns_blocks_like_import() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Body Edit", "A\n\nB\n\nC");
    let before = v.read_note(&note.id).unwrap();
    let ids: Vec<String> = before.blocks.iter().map(|b| b.id.clone()).collect();

    let outcome = v.set_body(&note.id, "A\n\nB two\n\nC\n\nD").unwrap();
    assert_eq!(outcome.status, ImportStatus::Updated);
    assert_eq!(outcome.blocks_added, 1);
    assert_eq!(outcome.blocks_updated, 1);
    assert_eq!(outcome.blocks_removed, 0);
    let after = v.read_note(&note.id).unwrap();
    assert_eq!(after.blocks.len(), 4);
    assert_eq!(after.blocks[0].id, ids[0]);
    assert_eq!(after.blocks[1].id, ids[1]);
    assert_eq!(after.blocks[2].id, ids[2]);
    assert_eq!(after.blocks[1].text, "B two");
    assert_eq!(after.blocks[3].text, "D");
    assert_projection_matches(&v, &note.id);

    let noop = v.set_body(&note.id, "A\n\nB two\n\nC\n\nD").unwrap();
    assert_eq!(noop.status, ImportStatus::Noop);

    let removed = v.set_body(&note.id, "A\n\nD").unwrap();
    assert_eq!(removed.blocks_removed, 2);
    assert_eq!(removed.blocks_updated, 0);
    assert_eq!(v.read_note(&note.id).unwrap().blocks.len(), 2);
    assert_projection_matches(&v, &note.id);
}

#[test]
fn structural_operations_project_and_capture_note_moments() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Structure", "First paragraph.\n\nSecond paragraph.");

    // Insert at the beginning.
    let inserted = v.insert_block(&note.id, 0, "Inserted head.").unwrap();
    assert_eq!(inserted.position, 0);
    let view = v.read_note(&note.id).unwrap();
    let texts: Vec<&str> = view.blocks.iter().map(|b| b.text.as_str()).collect();
    assert_eq!(
        texts,
        vec!["Inserted head.", "First paragraph.", "Second paragraph."]
    );
    assert_projection_matches(&v, &note.id);

    // Move to the end.
    v.move_block(&note.id, &inserted.id, 2).unwrap();
    let view = v.read_note(&note.id).unwrap();
    let texts: Vec<&str> = view.blocks.iter().map(|b| b.text.as_str()).collect();
    assert_eq!(
        texts,
        vec!["First paragraph.", "Second paragraph.", "Inserted head."]
    );
    assert_projection_matches(&v, &note.id);

    // Split at a character boundary.
    let first_id = view.blocks[0].id.clone();
    let (left, right) = v.split_block(&note.id, &first_id, 5).unwrap();
    assert_eq!(left.id, first_id);
    assert_eq!(left.text, "First");
    assert_eq!(right.text, "paragraph.");
    assert_eq!(right.position, 1);
    assert_projection_matches(&v, &note.id);

    // Merge the split halves back together.
    let merged = v.merge_blocks(&note.id, &left.id, &right.id).unwrap();
    assert_eq!(merged.id, first_id);
    assert_eq!(merged.text, "First\nparagraph.");
    assert_eq!(v.read_note(&note.id).unwrap().blocks.len(), 3);
    assert_projection_matches(&v, &note.id);

    // Delete a block: unplaced from the file, kept in the document history.
    let view = v.read_note(&note.id).unwrap();
    let deleted_id = view.blocks[1].id.clone();
    v.delete_block(&note.id, &deleted_id).unwrap();
    let view = v.read_note(&note.id).unwrap();
    assert_eq!(view.blocks.len(), 2);
    assert!(view.blocks.iter().all(|b| b.id != deleted_id));
    assert!(v
        .load_doc(&note.id)
        .unwrap()
        .blocks()
        .contains_key(&deleted_id));
    assert_projection_matches(&v, &note.id);

    // Structural acts captured auto note-moments.
    let history = v.history(&note.id, None).unwrap();
    let labels: Vec<&str> = history
        .note_moments
        .iter()
        .filter_map(|nm| nm.label.as_deref())
        .collect();
    assert!(labels.contains(&"insert note"), "labels: {labels:?}");
    assert!(labels.contains(&"reorder notes"), "labels: {labels:?}");
    assert!(labels.contains(&"split note"), "labels: {labels:?}");
    assert!(labels.contains(&"merge notes"), "labels: {labels:?}");
    assert!(labels.contains(&"delete note"), "labels: {labels:?}");
    assert!(history
        .note_moments
        .iter()
        .all(|nm| nm.kind == MomentKind::Auto));

    // Merge requires adjacency.
    let view = v.read_note(&note.id).unwrap();
    let a = view.blocks[0].id.clone();
    let b = view.blocks[1].id.clone();
    let c = v.insert_block(&note.id, 2, "Third.").unwrap();
    let err = v.merge_blocks(&note.id, &a, &c.id).unwrap_err();
    assert!(matches!(err, AswatthaError::InvalidArgument(_)));
    assert!(v.merge_blocks(&note.id, &b, &c.id).is_ok());
}

#[test]
fn lineage_edges_roundtrip() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Lineage", "Original idea.\n\nDerived idea.");
    let view = v.read_note(&note.id).unwrap();
    let a = view.blocks[0].id.clone();
    let b = view.blocks[1].id.clone();
    let edge = v.add_edge(&note.id, &b, &a, EdgeKind::DerivedFrom).unwrap();
    assert_eq!(edge.from, b);
    assert_eq!(edge.to, a);
    assert_eq!(edge.kind, EdgeKind::DerivedFrom);
    let reloaded = v.read_note(&note.id).unwrap();
    assert_eq!(reloaded.edges.len(), 1);
    assert_eq!(reloaded.edges[0].id, edge.id);
}

#[test]
fn search_fts5_queries_prefixes_and_sanitizes() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let calc = v
        .create_note(NewNote {
            title: "Calculus Notes".into(),
            body: "The derivative of x squared is 2x.\n\nIntegration is the reverse.".into(),
            tags: vec!["maths".into()],
            ..Default::default()
        })
        .unwrap();
    let phys = v
        .create_note(NewNote {
            title: "Physics".into(),
            body: "Force equals mass times acceleration.".into(),
            ..Default::default()
        })
        .unwrap();

    let hits = v.search("derivative", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].note_id, calc.id);
    assert!(
        hits[0].snippet.contains("[derivative]"),
        "snippet: {}",
        hits[0].snippet
    );

    // prefix match
    let hits = v.search("calcul", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].note_id, calc.id);

    // tag match
    let hits = v.search("maths", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].note_id, calc.id);

    // AND of terms
    let hits = v.search("force acceleration", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].note_id, phys.id);
    assert!(v.search("force derivative", 10).unwrap().is_empty());

    // limit
    let hits = v.search("the", 1).unwrap();
    assert_eq!(hits.len(), 1);

    // FTS operators and punctuation are sanitized, never a syntax error
    assert!(v.search("derivative OR (", 10).unwrap().len() <= 1);
    assert!(v.search("\"*()", 10).unwrap().is_empty());
    assert!(v.search("", 10).unwrap().is_empty());

    // updates are reflected in the index
    let view = v.read_note(&phys.id).unwrap();
    v.edit_block(
        &phys.id,
        &view.blocks[0].id,
        "Energy equals mass times c squared.",
    )
    .unwrap();
    assert!(v.search("acceleration", 10).unwrap().is_empty());
    assert_eq!(v.search("energy", 10).unwrap()[0].note_id, phys.id);
}

#[test]
fn graph_resolves_links_and_backlinks() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let alpha = v
        .create_note(NewNote {
            title: "Alpha Note".into(),
            body: "Root concept.".into(),
            tags: vec!["root".into()],
            aliases: vec!["Al".into()],
            ..Default::default()
        })
        .unwrap();
    let beta = v
        .create_note(NewNote {
            title: "Beta".into(),
            body: "See [[Alpha Note]], alias [[Al]], id [[ID_PLACEHOLDER]], path [[alpha-note]], missing [[Ghost]], and ![[Alpha Note]].".into(),
            ..Default::default()
        })
        .unwrap();
    // rewrite with the real id now that we know it
    let view = v.read_note(&beta.id).unwrap();
    let body = view.blocks[0].text.replace("ID_PLACEHOLDER", &alpha.id);
    v.set_body(&beta.id, &body).unwrap();

    let graph = v.graph().unwrap();
    assert_eq!(graph.nodes.len(), 2);
    let node_a = graph.nodes.iter().find(|n| n.id == alpha.id).unwrap();
    assert_eq!(node_a.tags, vec!["root"]);
    assert_eq!(
        node_a.backlink_count, 5,
        "two [[Alpha Note]] (one embed) + alias + id + path"
    );
    let node_b = graph.nodes.iter().find(|n| n.id == beta.id).unwrap();
    assert_eq!(node_b.link_count, 5);
    assert_eq!(graph.unresolved.len(), 1);
    assert_eq!(graph.unresolved[0].target, "Ghost");
    assert_eq!(graph.unresolved[0].from, beta.id);
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == beta.id && e.to == alpha.id && e.kind == "link"));
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == beta.id && e.to == alpha.id && e.kind == "embed"));

    let backlinks = v.backlinks(&alpha.id).unwrap();
    assert_eq!(backlinks.len(), 2);
    assert!(backlinks.iter().all(|b| b.from_id == beta.id));
    let outgoing = v.links(&beta.id).unwrap();
    assert!(outgoing
        .iter()
        .any(|l| l.target == "Alpha Note" && l.to_id.as_deref() == Some(alpha.id.as_str())));
    assert!(outgoing
        .iter()
        .any(|l| l.target == "Ghost" && l.to_id.is_none()));

    // resolve by title / alias / path
    assert_eq!(v.resolve_note("Alpha Note").unwrap().id, alpha.id);
    assert_eq!(v.resolve_note("al").unwrap().id, alpha.id);
    assert_eq!(v.resolve_note("notes/alpha-note.md").unwrap().id, alpha.id);
    assert_eq!(v.resolve_note(&alpha.id[..10]).unwrap().id, alpha.id);
}

#[test]
fn index_rebuilds_from_documents_identically() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let a = new_note(
        &mut v,
        "One",
        "First note about [[Two]] and unique term zebra.",
    );
    let b = new_note(&mut v, "Two", "Second note about zebra facts.");
    let hits_before = v.search("zebra", 10).unwrap();
    let graph_before = v.graph().unwrap();
    assert_eq!(hits_before.len(), 2);
    let index_path = v.index_path();
    drop(v);

    // Delete the derived index; reopening rebuilds it from the documents.
    let _ = fs::remove_file(&index_path);
    let _ = fs::remove_file(index_path.with_extension("sqlite-wal"));
    let _ = fs::remove_file(index_path.with_extension("sqlite-shm"));
    let mut v2 = tv.open();
    assert!(v2
        .take_events()
        .iter()
        .any(|e| matches!(e, SyncEvent::IndexRebuilt { notes } if *notes == 2)));
    assert_eq!(v2.search("zebra", 10).unwrap(), hits_before);
    assert_eq!(v2.graph().unwrap(), graph_before);

    // Explicit rebuild gives the same answer.
    let count = v2.rebuild_index().unwrap();
    assert_eq!(count, 2);
    assert_eq!(v2.search("zebra", 10).unwrap(), hits_before);
    assert_eq!(v2.graph().unwrap(), graph_before);

    // Index is derived: no search index lives inside the vault metadata.
    assert!(!tv.path(".aswattha/index.sqlite").exists());
    let _ = (a, b);
}

#[test]
fn commit_restore_roundtrip_keeps_all_moments() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Drafts", "Initial text.");
    let block = v.read_note(&note.id).unwrap().blocks[0].id.clone();

    v.edit_block(&note.id, &block, "Second text.").unwrap();
    let c1 = v
        .commit(
            &note.id,
            Some(&block),
            Some("draft one"),
            MomentKind::Manual,
        )
        .unwrap();
    assert_eq!(c1.moments.len(), 1);
    let m1 = c1.moments[0].clone();
    assert_eq!(m1.text, "Second text.");
    assert_eq!(m1.kind, MomentKind::Manual);
    assert_eq!(m1.label.as_deref(), Some("draft one"));

    v.edit_block(&note.id, &block, "Third text.").unwrap();
    let c2 = v
        .commit(
            &note.id,
            Some(&block),
            Some("draft two"),
            MomentKind::Manual,
        )
        .unwrap();
    let m2 = c2.moments[0].clone();

    v.edit_block(&note.id, &block, "Fourth text.").unwrap();
    let restored = v.restore(&note.id, &block, &m1.id).unwrap();
    assert_eq!(restored.text, "Second text.");
    assert_projection_matches(&v, &note.id);
    assert!(fs::read_to_string(tv.path(&note.path))
        .unwrap()
        .contains("Second text."));

    // All later moments still exist, plus the insurance moment for "Fourth text.".
    let history = v.history(&note.id, Some(&block)).unwrap();
    let moments = &history.blocks[0].takes[0].moments;
    assert!(moments.iter().any(|m| m.id == m1.id));
    assert!(moments.iter().any(|m| m.id == m2.id));
    assert!(moments.iter().any(|m| m.text == "Fourth text."
        && m.kind == MomentKind::Auto
        && m.label.as_deref() == Some("before restore")));

    // A new commit after restore appends (append-only history).
    let c3 = v
        .commit(
            &note.id,
            Some(&block),
            Some("after restore"),
            MomentKind::Manual,
        )
        .unwrap();
    assert_eq!(c3.moments[0].text, "Second text.");
    let history = v.history(&note.id, Some(&block)).unwrap();
    let moments = &history.blocks[0].takes[0].moments;
    assert_eq!(moments.len(), 5);
    assert!(moments.iter().any(|m| m.id == c3.moments[0].id));

    // Compare two moments and compare with now.
    let diff = v.compare_moments(&note.id, &block, &m1.id, &m2.id).unwrap();
    assert_eq!(diff.render_old(), "Second text.");
    assert_eq!(diff.render_new(), "Third text.");
    assert_eq!(diff.change_count, 1);
    let diff_now = v.compare_moments(&note.id, &block, &m1.id, "now").unwrap();
    assert_eq!(diff_now.render_new(), "Second text.");
    assert_eq!(diff_now.change_count, 0);

    // Restore a prefix of the moment id works too.
    let restored2 = v.restore(&note.id, &block, &m2.id[..16]).unwrap();
    assert_eq!(restored2.text, "Third text.");
    assert_eq!(
        v.restore(&note.id, &block, "mom_missing")
            .unwrap_err()
            .to_string(),
        "moment not found: mom_missing"
    );
}

#[test]
fn quiet_capture_saves_only_dirty_chosen_takes() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Quiet", "One.\n\nTwo.\n\nThree.");
    let view = v.read_note(&note.id).unwrap();
    let b1 = view.blocks[0].id.clone();
    let b2 = view.blocks[1].id.clone();
    let t1 = view.blocks[0].take_id.clone();
    let t2 = view.blocks[1].take_id.clone();
    let t3 = view.blocks[2].take_id.clone();
    assert_eq!(view.blocks[0].moment_count, 1, "initial baseline moment");

    v.edit_block(&note.id, &b1, "One edited.").unwrap();
    v.edit_block(&note.id, &b2, "Two edited.").unwrap();
    let captured = v.capture_quiet(&note.id).unwrap();
    assert_eq!(captured.len(), 2);
    assert!(captured.iter().all(|m| m.kind == MomentKind::Auto));
    assert_eq!(captured.iter().filter(|m| m.take_id == t1).count(), 1);
    assert_eq!(captured.iter().filter(|m| m.take_id == t2).count(), 1);
    assert_eq!(captured.iter().filter(|m| m.take_id == t3).count(), 0);
    assert!(captured.iter().any(|m| m.text == "One edited."));
    assert!(captured.iter().any(|m| m.text == "Two edited."));

    // Clean takes gain nothing on a second capture.
    assert!(v.capture_quiet(&note.id).unwrap().is_empty());
    let history = v.history(&note.id, None).unwrap();
    let count = |take: &str| -> usize {
        history
            .blocks
            .iter()
            .flat_map(|b| b.takes.iter())
            .filter(|t| t.take_id == take)
            .map(|t| t.moments.len())
            .sum()
    };
    assert_eq!(count(&t1), 2);
    assert_eq!(count(&t2), 2);
    assert_eq!(count(&t3), 1);
}

#[test]
fn idle_sweep_captures_once_after_window() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Idle", "Block one.\n\nBlock two.");
    let view = v.read_note(&note.id).unwrap();
    v.edit_block(&note.id, &view.blocks[0].id, "Block one edited.")
        .unwrap();

    let now = now_ms();
    let idle_ms = 15 * 60 * 1000;
    // Not idle yet: nothing captured.
    let early = v.sweep_idle(idle_ms, now + 5 * 60 * 1000).unwrap();
    assert!(early.is_empty());

    let captures = v.sweep_idle(idle_ms, now + 16 * 60 * 1000).unwrap();
    assert_eq!(captures.len(), 1);
    assert_eq!(captures[0].note_id, note.id);
    assert_eq!(captures[0].moments.len(), 1);
    assert_eq!(captures[0].moments[0].text, "Block one edited.");
    assert_eq!(captures[0].moments[0].kind, MomentKind::Auto);

    // A second sweep inside the window adds none.
    let again = v.sweep_idle(idle_ms, now + 17 * 60 * 1000).unwrap();
    assert!(again.is_empty());
    let history = v.history(&note.id, None).unwrap();
    let total: usize = history
        .blocks
        .iter()
        .flat_map(|b| b.takes.iter())
        .map(|t| t.moments.len())
        .sum();
    assert_eq!(total, 3, "two initial + one captured");
}

#[test]
fn prune_rule_and_never_policy() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Pruney", "Seed text.");
    let block = v.read_note(&note.id).unwrap().blocks[0].id.clone();

    // 15 extra auto moments (plus the pinned initial baseline = 16 auto), and
    // 3 manual moments that must never be pruned.
    for i in 0..15 {
        v.commit(
            &note.id,
            Some(&block),
            Some(&format!("auto {i}")),
            MomentKind::Auto,
        )
        .unwrap();
    }
    for i in 0..3 {
        v.commit(
            &note.id,
            Some(&block),
            Some(&format!("manual {i}")),
            MomentKind::Manual,
        )
        .unwrap();
    }
    let before = v.history(&note.id, Some(&block)).unwrap();
    let before_moments = &before.blocks[0].takes[0].moments;
    let manual_ids: Vec<String> = before_moments
        .iter()
        .filter(|m| m.kind == MomentKind::Manual)
        .map(|m| m.id.clone())
        .collect();
    let pinned_initial = before_moments
        .iter()
        .find(|m| m.label.as_deref() == Some("initial"))
        .unwrap()
        .id
        .clone();
    let auto_count = before_moments
        .iter()
        .filter(|m| m.kind == MomentKind::Auto)
        .count();
    assert_eq!(auto_count, 16);

    // Never policy prunes nothing.
    let report = v
        .prune(
            now_ms() + 200 * 24 * 60 * 60 * 1000,
            Some(PruningPolicy::Never),
        )
        .unwrap();
    assert!(report.pruned.is_empty());

    // Standard policy with a "now" 200 days ahead: all moments are older than 90 days.
    let future = now_ms() + 200 * 24 * 60 * 60 * 1000;
    let report = v.prune(future, Some(PruningPolicy::Standard)).unwrap();
    // 16 auto - newest 10 kept = 6 old; the initial moment is pinned by the
    // initial note-moment, so exactly 5 are pruned.
    assert_eq!(report.pruned.len(), 5, "pruned: {:?}", report.pruned);
    assert!(report.pruned.iter().all(|p| p.moment_id != pinned_initial));
    assert!(report
        .pruned
        .iter()
        .all(|p| !manual_ids.contains(&p.moment_id)));

    let after = v.history(&note.id, Some(&block)).unwrap();
    let after_moments = &after.blocks[0].takes[0].moments;
    assert_eq!(
        after_moments
            .iter()
            .filter(|m| m.kind == MomentKind::Manual)
            .count(),
        3
    );
    assert_eq!(
        after_moments
            .iter()
            .filter(|m| m.kind == MomentKind::Auto)
            .count(),
        11
    );
    assert!(after_moments.iter().any(|m| m.id == pinned_initial));
    // Note versions still render (their pinned moments survived).
    let history = v.history(&note.id, None).unwrap();
    for nm in &history.note_moments {
        let at = v.note_at(&note.id, &nm.id).unwrap();
        assert_eq!(at.blocks.len(), nm.entries.len());
    }
    assert_projection_matches(&v, &note.id);
}

#[test]
fn note_moments_snapshot_structure_and_choices() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Versions", "Alpha.\n\nBeta.");
    let b1 = v.read_note(&note.id).unwrap().blocks[0].id.clone();
    let b2 = v.read_note(&note.id).unwrap().blocks[1].id.clone();

    let v1 = v
        .capture_note_moment(&note.id, Some("v1"), MomentKind::Manual)
        .unwrap();
    assert_eq!(v1.entries.len(), 2);
    assert_eq!(v1.label.as_deref(), Some("v1"));

    v.edit_block(&note.id, &b1, "Alpha changed.").unwrap();
    let c = v.insert_block(&note.id, 2, "Gamma.").unwrap();
    let v2 = v
        .capture_note_moment(&note.id, Some("v2"), MomentKind::Manual)
        .unwrap();
    assert_eq!(v2.entries.len(), 3);
    // v2 pinned a fresh snapshot moment for the dirty take.
    assert!(v2.entries[0].moment_id != v1.entries[0].moment_id);

    let at1 = v.note_at(&note.id, &v1.id).unwrap();
    let texts1: Vec<&str> = at1.blocks.iter().map(|b| b.text.as_str()).collect();
    assert_eq!(texts1, vec!["Alpha.", "Beta."]);
    assert_eq!(at1.blocks[0].block_id, b1);
    assert_eq!(at1.blocks[1].block_id, b2);

    let at2 = v.note_at(&note.id, &v2.id).unwrap();
    let texts2: Vec<&str> = at2.blocks.iter().map(|b| b.text.as_str()).collect();
    assert_eq!(texts2, vec!["Alpha changed.", "Beta.", "Gamma."]);
    assert_eq!(at2.blocks[2].block_id, c.id);

    // Prefix resolution of note-moment ids.
    let at1_prefix = v.note_at(&note.id, &v1.id[..16]).unwrap();
    assert_eq!(at1_prefix.note_moment.id, v1.id);

    // Note-moment entries carry ids and positions only, no user words.
    let doc = v.load_doc(&note.id).unwrap();
    let nm = doc
        .note_moments()
        .into_iter()
        .find(|m| m.id == v1.id)
        .unwrap();
    for e in &nm.entries {
        assert!(e.moment_id.starts_with("mom_"));
        assert!(!e.moment_id.contains("Alpha"));
    }

    // Commit without --block saves all takes and captures a note-moment.
    let result = v
        .commit(&note.id, None, Some("all"), MomentKind::Manual)
        .unwrap();
    assert_eq!(result.moments.len(), 3);
    assert!(result.note_moment.is_some());
}

#[test]
fn import_preserves_existing_vault_frontmatter() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let src = "---\nid: legacy-note-42\ntitle: Legacy Note\ntype: concept\ntags:\n  - maths\n  - analysis\naliases: [LN]\ncreated: 2026-12-01\nupdated: 2026-12-02T10:00:00Z\nstatus: draft\nsource:\n  book: Analysis I\n---\n# Legacy Heading\n\nBody paragraph with [[Link Target]].\n";
    let outcome = v
        .import_markdown(Some("notes/legacy-note.md"), src)
        .unwrap();
    assert_eq!(outcome.status, ImportStatus::Created);
    assert_eq!(outcome.note_id, "legacy-note-42");
    assert_eq!(outcome.path, "notes/legacy-note.md");
    let view = v.read_note("legacy-note-42").unwrap();
    assert_eq!(view.note.title, "Legacy Note");
    assert_eq!(view.note.note_type.as_deref(), Some("concept"));
    assert_eq!(view.note.tags, vec!["maths", "analysis"]);
    assert_eq!(view.note.aliases, vec!["LN"]);
    assert_eq!(view.note.created, "2026-12-01");
    assert_eq!(view.blocks.len(), 2);
    let doc = v.load_doc("legacy-note-42").unwrap();
    let meta = doc.meta().unwrap();
    assert_eq!(meta.extra.get("status"), Some(&serde_json::json!("draft")));
    assert_eq!(
        meta.extra.get("source"),
        Some(&serde_json::json!({"book": "Analysis I"}))
    );
    let content = fs::read_to_string(tv.path("notes/legacy-note.md")).unwrap();
    let (yaml, body) = split_frontmatter(&content);
    let yaml = yaml.unwrap();
    assert!(yaml.contains("status: draft"));
    assert!(yaml.contains("book: Analysis I"));
    assert_eq!(
        body,
        "# Legacy Heading\n\nBody paragraph with [[Link Target]].\n"
    );
    assert_projection_matches(&v, "legacy-note-42");

    // Importing the same content again is a no-op.
    let again = v
        .import_markdown(Some("notes/legacy-note.md"), &content)
        .unwrap();
    assert_eq!(again.status, ImportStatus::Noop);
    assert!(v.rescan().unwrap().is_empty());
}

#[test]
fn two_note_documents_converge_via_loro_updates() {
    let meta = NoteMeta {
        id: "01ARZ3NDEKTSV4RRFFQ69G5FAV".into(),
        title: "CRDT".into(),
        note_type: None,
        tags: vec![],
        aliases: vec![],
        created: "2026-12-29T00:00:00Z".into(),
        updated: "2026-12-29T00:00:00Z".into(),
        created_ms: 1_000,
        updated_ms: 1_000,
        extra: BTreeMap::new(),
        path: "notes/crdt.md".into(),
    };
    let d1 = NoteDoc::new(&meta).unwrap();
    let (b1, t1) = d1.add_block_at(0, "First block.", 1_000).unwrap();
    let (b2, t2) = d1.add_block_at(1, "Second block.", 1_000).unwrap();
    d1.commit();

    // Second "device" starts from the same snapshot.
    let d2 = NoteDoc::from_bytes(&d1.to_bytes().unwrap()).unwrap();

    // Each edits a different block offline.
    d1.set_take_text(&t1.id, "First block, device one.")
        .unwrap();
    d1.commit();
    d2.set_take_text(&t2.id, "Second block, device two.")
        .unwrap();
    d2.commit();

    // Exchange incremental updates based on version vectors.
    let vv1 = d1.version_vector();
    let vv2 = d2.version_vector();
    let from_d1 = d1.export_updates(&vv2).unwrap();
    let from_d2 = d2.export_updates(&vv1).unwrap();
    d1.import(&from_d2).unwrap();
    d2.import(&from_d1).unwrap();

    let text1 = aswattha_core::projector::render_body(&d1);
    let text2 = aswattha_core::projector::render_body(&d2);
    assert_eq!(text1, text2);
    assert!(text1.contains("First block, device one."));
    assert!(text1.contains("Second block, device two."));

    // Concurrent edits to the same take converge to identical text too.
    let d3 = NoteDoc::from_bytes(&d1.to_bytes().unwrap()).unwrap();
    let d4 = NoteDoc::from_bytes(&d1.to_bytes().unwrap()).unwrap();
    d3.set_take_text(&t1.id, "First block, device one. A")
        .unwrap();
    d3.commit();
    d4.set_take_text(&t1.id, "First block, device one. B")
        .unwrap();
    d4.commit();
    let vv3 = d3.version_vector();
    let vv4 = d4.version_vector();
    d3.import(&d4.export_updates(&vv3).unwrap()).unwrap();
    d4.import(&d3.export_updates(&vv4).unwrap()).unwrap();
    assert_eq!(
        aswattha_core::projector::render_body(&d3),
        aswattha_core::projector::render_body(&d4)
    );
    let _ = (b1, b2);
}

#[test]
fn low_level_history_helpers_match_vault_rules() {
    // 15 auto + 3 manual seeded directly into a document gives exactly 5
    // prunable auto moments (15 - keep 10), never manual.
    let meta = NoteMeta {
        id: "01ARZ3NDEKTSV4RRFFQ69G5FAW".into(),
        title: "Direct".into(),
        note_type: None,
        tags: vec![],
        aliases: vec![],
        created: "2026-12-29T00:00:00Z".into(),
        updated: "2026-12-29T00:00:00Z".into(),
        created_ms: 1_000,
        updated_ms: 1_000,
        extra: BTreeMap::new(),
        path: "notes/direct.md".into(),
    };
    let doc = NoteDoc::new(&meta).unwrap();
    let (block, take) = doc.add_block_at(0, "seed", 1_000).unwrap();
    let day = 24 * 60 * 60 * 1000i64;
    for i in 0..15 {
        append_take_moment(
            &doc,
            &block.id,
            &take.id,
            &format!("auto {i}"),
            MomentKind::Auto,
            None,
            10 * day + i * 1000,
        )
        .unwrap();
    }
    for i in 0..3 {
        append_take_moment(
            &doc,
            &block.id,
            &take.id,
            &format!("manual {i}"),
            MomentKind::Manual,
            Some("m"),
            5 * day + i,
        )
        .unwrap();
    }
    let candidates = aswattha_core::history::prune_candidates(
        &doc,
        200 * day,
        KEEP_AUTO_MOMENTS,
        QUIET_RETENTION_MS,
    );
    assert_eq!(candidates.len(), 5);
    assert!(candidates.iter().all(|m| m.kind == MomentKind::Auto));
}

#[test]
fn rename_and_move_keep_id_and_links() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let alpha = new_note(&mut v, "Alpha", "Alpha body.");
    let beta = v
        .create_note(NewNote {
            title: "Beta".into(),
            body: "Links to [[Alpha]].".into(),
            ..Default::default()
        })
        .unwrap();
    let graph = v.graph().unwrap();
    assert_eq!(graph.edges.len(), 1);

    // Rename: id is kept, the file moves to the new slug in the same folder,
    // the old title becomes an alias, and title links are rewritten.
    let renamed = v.rename_note(&alpha.id, "Alpha Renamed").unwrap();
    assert_eq!(renamed.id, alpha.id);
    assert_eq!(renamed.title, "Alpha Renamed");
    assert_eq!(renamed.path, "notes/alpha-renamed.md");
    assert!(!tv.path(&alpha.path).exists());
    assert!(!tv.path("notes/alpha.md.json").exists());
    assert!(tv.path("notes/alpha-renamed.md").exists());
    assert!(tv.path("notes/alpha-renamed.md.json").exists());
    assert_eq!(renamed.aliases, vec!["Alpha"]);
    let content = fs::read_to_string(tv.path(&renamed.path)).unwrap();
    let (parsed, _) = parse_note_file(&content).unwrap();
    let parsed = parsed.unwrap();
    assert_eq!(parsed.title.as_deref(), Some("Alpha Renamed"));
    assert_eq!(parsed.aliases, vec!["Alpha"]);
    assert_projection_matches(&v, &alpha.id);

    // Title links are rewritten; the old title still resolves via the alias.
    let beta_body = aswattha_core::projector::render_body(&v.load_doc(&beta.id).unwrap());
    assert!(beta_body.contains("[[Alpha Renamed]]"), "{beta_body}");
    let graph = v.graph().unwrap();
    assert_eq!(graph.edges.len(), 1);
    assert_eq!(graph.edges[0].to, alpha.id);
    assert!(graph.unresolved.is_empty());
    let backlinks = v.backlinks(&alpha.id).unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].from_id, beta.id);

    // Move: id, title, aliases, and links all survive; old files are gone.
    let moved = v
        .move_note(&alpha.id, "notes/archive/alpha-renamed")
        .unwrap();
    assert_eq!(moved.id, alpha.id);
    assert_eq!(moved.path, "notes/archive/alpha-renamed.md");
    assert!(!tv.path(&alpha.path).exists());
    assert!(!tv.path("notes/alpha.md.json").exists());
    assert!(!tv.path("notes/alpha-renamed.md").exists());
    assert!(!tv.path("notes/alpha-renamed.md.json").exists());
    assert!(tv.path("notes/archive/alpha-renamed.md").exists());
    assert!(tv.path("notes/archive/alpha-renamed.md.json").exists());
    let graph = v.graph().unwrap();
    assert_eq!(graph.edges[0].to, alpha.id);
    assert_eq!(v.resolve_note("Alpha Renamed").unwrap().id, alpha.id);
    assert_eq!(v.resolve_note("Alpha").unwrap().id, alpha.id);
    assert_eq!(v.search("Alpha body", 5).unwrap()[0].note_id, alpha.id);
    assert_projection_matches(&v, &alpha.id);
    assert!(v.rescan().unwrap().is_empty());

    // Moving onto an occupied path is rejected.
    let err = v.move_note(&alpha.id, "notes/beta.md").unwrap_err();
    assert!(matches!(err, AswatthaError::InvalidArgument(_)));
}

#[test]
fn graph_export_three_note_fixture_with_typed_edges() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let a = new_note(&mut v, "Vectors", "Vectors have magnitude and direction.");
    let b = v
        .create_note(NewNote {
            title: "Dot Product".into(),
            body: "The dot product multiplies [[Vectors]].".into(),
            tags: vec!["algebra".into()],
            extra: BTreeMap::from([(
                "relations".into(),
                serde_json::json!({"prerequisite": ["Vectors"], "source": "[[Book One]]"}),
            )]),
            ..Default::default()
        })
        .unwrap();
    let c = v
        .create_note(NewNote {
            title: "Matrices".into(),
            body: "Matrices transform space; see [[Dot Product]] and [[Missing Topic]].".into(),
            extra: BTreeMap::from([("related".into(), serde_json::json!("Vectors"))]),
            ..Default::default()
        })
        .unwrap();

    let g = v.graph().unwrap();
    assert_eq!(g.nodes.len(), 3);
    assert_eq!(g.edges.len(), 4, "edges: {:?}", g.edges);
    assert!(g
        .edges
        .iter()
        .any(|e| e.from == b.id && e.to == a.id && e.kind == "link" && e.count == 1));
    assert!(g
        .edges
        .iter()
        .any(|e| e.from == b.id && e.to == a.id && e.kind == "prerequisite-of" && e.count == 1));
    assert!(g
        .edges
        .iter()
        .any(|e| e.from == c.id && e.to == b.id && e.kind == "link"));
    assert!(g
        .edges
        .iter()
        .any(|e| e.from == c.id && e.to == a.id && e.kind == "related"));

    assert_eq!(g.unresolved.len(), 2, "unresolved: {:?}", g.unresolved);
    assert!(g
        .unresolved
        .iter()
        .any(|u| u.from == b.id && u.target == "Book One" && u.kind == "source"));
    assert!(g
        .unresolved
        .iter()
        .any(|u| u.from == c.id && u.target == "Missing Topic" && u.kind == "link"));

    let node_a = g.nodes.iter().find(|n| n.id == a.id).unwrap();
    assert_eq!(node_a.backlink_count, 3);
    assert_eq!(node_a.link_count, 0);
    let node_b = g.nodes.iter().find(|n| n.id == b.id).unwrap();
    assert_eq!(node_b.link_count, 2, "body link + prerequisite");
    assert_eq!(node_b.backlink_count, 1);
    assert_eq!(node_b.tags, vec!["algebra"]);
    let node_c = g.nodes.iter().find(|n| n.id == c.id).unwrap();
    assert_eq!(node_c.link_count, 2, "body link + related");
    assert_eq!(node_c.backlink_count, 0);

    let bl = v.backlinks(&a.id).unwrap();
    assert!(bl
        .iter()
        .any(|x| x.from_id == b.id && x.kind == "prerequisite-of"));
    assert!(bl.iter().any(|x| x.from_id == c.id && x.kind == "related"));

    // Sidecar link cache includes frontmatter relations too.
    let sidecar: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(tv.path("notes/dot-product.md.json")).unwrap())
            .unwrap();
    assert!(sidecar["links"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l["target"] == "Book One" && l["kind"] == "source"));
    assert!(sidecar["links"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l["target"] == "Vectors" && l["kind"] == "prerequisite-of"));

    // Graph JSON round-trips through serde.
    let json = serde_json::to_string(&g).unwrap();
    let parsed: Graph = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed, g);
}

#[test]
fn version_diff_and_restore_whole_note() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Essay", "First para.\n\nSecond para.");
    let b1 = v.read_note(&note.id).unwrap().blocks[0].id.clone();

    let v1 = v
        .capture_note_moment(&note.id, Some("v1"), MomentKind::Manual)
        .unwrap();
    v.edit_block(&note.id, &b1, "First para revised.").unwrap();
    let extra = v.insert_block(&note.id, 2, "Third para.").unwrap();
    let v2 = v
        .capture_note_moment(&note.id, Some("v2"), MomentKind::Manual)
        .unwrap();

    // Whole-note version diff.
    let diff = v.compare_versions(&note.id, &v1.id, &v2.id).unwrap();
    assert!(diff.change_count >= 1);
    assert_eq!(diff.render_old(), "First para.\n\nSecond para.\n");
    assert_eq!(
        diff.render_new(),
        "First para revised.\n\nSecond para.\n\nThird para.\n"
    );
    let diff_now = v.compare_versions(&note.id, &v2.id, "now").unwrap();
    assert_eq!(diff_now.change_count, 0);

    // Restore v1: structure, choices, and text go back; history stays.
    let at = v.restore_version(&note.id, &v1.id).unwrap();
    let texts: Vec<&str> = at.blocks.iter().map(|b| b.text.as_str()).collect();
    assert_eq!(texts, vec!["First para.", "Second para."]);
    let view = v.read_note(&note.id).unwrap();
    let now_texts: Vec<&str> = view.blocks.iter().map(|b| b.text.as_str()).collect();
    assert_eq!(now_texts, vec!["First para.", "Second para."]);
    assert_projection_matches(&v, &note.id);

    // The block added after v1 is unplaced but kept in the document.
    let doc = v.load_doc(&note.id).unwrap();
    assert!(doc.blocks().contains_key(&extra.id));
    assert!(!doc.order().contains(&extra.id));

    let history = v.history(&note.id, None).unwrap();
    assert!(history.note_moments.iter().any(|nm| {
        nm.kind == MomentKind::Manual
            && nm
                .label
                .as_deref()
                .map(|l| l.starts_with("restored from v1"))
                .unwrap_or(false)
    }));
    assert!(history
        .note_moments
        .iter()
        .any(|nm| nm.label.as_deref() == Some("before restore")));
    assert!(history.note_moments.iter().any(|nm| nm.id == v2.id));

    // v2 still renders, and restoring it brings the added block back with its id.
    let at2 = v.note_at(&note.id, &v2.id).unwrap();
    let texts2: Vec<&str> = at2.blocks.iter().map(|b| b.text.as_str()).collect();
    assert_eq!(
        texts2,
        vec!["First para revised.", "Second para.", "Third para."]
    );
    let restored2 = v.restore_version(&note.id, &v2.id).unwrap();
    assert_eq!(restored2.blocks.len(), 3);
    let view = v.read_note(&note.id).unwrap();
    assert_eq!(view.blocks[2].id, extra.id);
    assert_eq!(view.blocks[2].text, "Third para.");
    assert_projection_matches(&v, &note.id);

    // History is append-only: every earlier version still exists.
    let history = v.history(&note.id, None).unwrap();
    assert!(history.note_moments.iter().any(|nm| nm.id == v1.id));
    assert!(history.note_moments.iter().any(|nm| nm.id == v2.id));
    assert!(v.restore_version(&note.id, "nmo_missing").is_err());
}

#[test]
fn daily_backstop_captures_once_per_day() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Daily", "Body.");
    let now = now_ms();

    // Freshly created: not due within the first day.
    assert!(v.daily_backstop(now + 60 * 60 * 1000).unwrap().is_empty());

    // One day later: one automatic whole-note moment.
    let captured = v.daily_backstop(now + 24 * 60 * 60 * 1000 + 5_000).unwrap();
    assert_eq!(captured.len(), 1);
    assert_eq!(captured[0].kind, MomentKind::Auto);
    assert_eq!(captured[0].label.as_deref(), Some("daily backstop"));
    let count_after = v.history(&note.id, None).unwrap().note_moments.len();

    // A second backstop the same day adds nothing.
    assert!(v
        .daily_backstop(now + 24 * 60 * 60 * 1000 + 6_000)
        .unwrap()
        .is_empty());
    assert_eq!(
        v.history(&note.id, None).unwrap().note_moments.len(),
        count_after
    );

    // Two days later: due again.
    let later = v.daily_backstop(now + 3 * 24 * 60 * 60 * 1000).unwrap();
    assert_eq!(later.len(), 1);
}
