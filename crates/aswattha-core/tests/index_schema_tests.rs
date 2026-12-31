//! Regression tests for derived-index schema upgrades: an index file created
//! by an older build must self-heal on open instead of failing on first write.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use rusqlite::Connection;

use aswattha_core::index::{Index, IndexedBlockText, IndexedLink, IndexedNote, INDEX_SCHEMA};
use aswattha_core::model::NewNote;
use aswattha_core::{Vault, VaultOptions};

/// Schema as shipped in v0.1.0: `links` has no `anchor` column and none of the
/// W14 tables exist.
const V1_SCHEMA: &str = "
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL,
  aliases TEXT NOT NULL,
  note_type TEXT,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  updated_ms INTEGER NOT NULL,
  content_hash TEXT NOT NULL
);
CREATE TABLE links (
  from_id TEXT NOT NULL,
  target_key TEXT NOT NULL,
  target_raw TEXT NOT NULL,
  kind TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (from_id, target_key, kind)
);
CREATE INDEX links_target_idx ON links(target_key);
CREATE TABLE blocks (
  note_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  parent_id TEXT,
  order_key TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  PRIMARY KEY (note_id, block_id)
);
CREATE INDEX blocks_block_idx ON blocks(block_id);
CREATE TABLE tokens (
  note_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  take_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  norm TEXT NOT NULL,
  start_byte INTEGER NOT NULL,
  end_byte INTEGER NOT NULL,
  embedded INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX tokens_norm_idx ON tokens(norm);
CREATE INDEX tokens_note_idx ON tokens(note_id);
CREATE VIRTUAL TABLE notes_fts USING fts5(
  id UNINDEXED, title, body, tags,
  tokenize = 'unicode61 remove_diacritics 2'
);
";

/// Schema as shipped in v0.1.1: `links.anchor` exists but the W14 tables
/// (`block_texts`, `block_analysis`, `reasoning_chains`, `bonds`, `echo_*`,
/// `events`) do not.
const V2_SCHEMA: &str = "
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL,
  aliases TEXT NOT NULL,
  note_type TEXT,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  updated_ms INTEGER NOT NULL,
  content_hash TEXT NOT NULL
);
CREATE TABLE links (
  from_id TEXT NOT NULL,
  target_key TEXT NOT NULL,
  target_raw TEXT NOT NULL,
  kind TEXT NOT NULL,
  anchor TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (from_id, target_key, kind)
);
CREATE INDEX links_target_idx ON links(target_key);
CREATE TABLE blocks (
  note_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  parent_id TEXT,
  order_key TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  PRIMARY KEY (note_id, block_id)
);
CREATE INDEX blocks_block_idx ON blocks(block_id);
CREATE TABLE tokens (
  note_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  take_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  norm TEXT NOT NULL,
  start_byte INTEGER NOT NULL,
  end_byte INTEGER NOT NULL,
  embedded INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX tokens_norm_idx ON tokens(norm);
CREATE INDEX tokens_note_idx ON tokens(note_id);
CREATE VIRTUAL TABLE notes_fts USING fts5(
  id UNINDEXED, title, body, tags,
  tokenize = 'unicode61 remove_diacritics 2'
);
";

fn write_old_index(path: &Path, schema_sql: &str, version: &str, vault_id: &str) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(schema_sql).unwrap();
    conn.execute(
        "INSERT INTO meta (key, value) VALUES ('vault_id', ?1), ('schema_version', ?2)",
        rusqlite::params![vault_id, version],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO links (from_id, target_key, target_raw, kind, count)
         VALUES ('stale-note', 'target', 'Target', 'wikilink', 1)",
        [],
    )
    .unwrap();
}

fn sample_note(id: &str, anchor: Option<&str>) -> IndexedNote {
    IndexedNote {
        id: id.to_string(),
        path: format!("notes/{id}.md"),
        title: "Hello note".into(),
        body: "Hello world".into(),
        tags: vec!["test".into()],
        inline_tags: vec![],
        aliases: vec![],
        note_type: None,
        created: "2026-01-01T00:00:00Z".into(),
        updated: "2026-01-01T00:00:00Z".into(),
        created_ms: 1_767_225_600_000,
        updated_ms: 1_767_225_600_000,
        extra: BTreeMap::new(),
        moment_ms: vec![],
        note_moment_ms: vec![],
        content_hash: "hash".into(),
        links: vec![IndexedLink {
            target_key: "target".into(),
            target_raw: "Target".into(),
            kind: "wikilink".into(),
            anchor: anchor.map(str::to_string),
            count: 1,
        }],
        blocks: vec![],
        tokens: vec![],
        block_texts: vec![IndexedBlockText {
            block_id: "block-1".into(),
            take_id: "take-1".into(),
            text: "Hello world".into(),
            kind: "plain".into(),
            created_at: 1_767_225_600_000,
            updated_at: 1_767_225_600_000,
        }],
    }
}

fn assert_healed(index: &mut Index) {
    assert_eq!(
        index.get_meta("schema_version").unwrap().as_deref(),
        Some(INDEX_SCHEMA)
    );
    assert!(
        index.links_from("stale-note").unwrap().is_empty(),
        "old-schema rows are dropped"
    );
    assert_eq!(index.note_count().unwrap(), 0);
    index
        .upsert_note(&sample_note("note-1", Some("block-1")))
        .unwrap();
    let links = index.links_from("note-1").unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].anchor.as_deref(), Some("block-1"));
    assert_eq!(index.note_count().unwrap(), 1);
    assert_eq!(index.search("hello", 5).unwrap().len(), 1);
}

#[test]
fn open_heals_v1_index_without_anchor_column() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.sqlite");
    write_old_index(&path, V1_SCHEMA, "1", "vault-1");

    let mut index = Index::open(&path).unwrap();
    assert_eq!(
        index.get_meta("vault_id").unwrap().as_deref(),
        Some("vault-1"),
        "meta survives the schema drop"
    );
    assert_healed(&mut index);
}

#[test]
fn open_heals_v2_index_without_w14_tables() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.sqlite");
    write_old_index(&path, V2_SCHEMA, "2", "vault-1");

    let mut index = Index::open(&path).unwrap();
    assert_healed(&mut index);
}

#[test]
fn reset_drops_and_recreates_tables_but_keeps_meta() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.sqlite");
    let mut index = Index::open(&path).unwrap();
    index.set_meta("vault_id", "vault-1").unwrap();
    index
        .upsert_note(&sample_note("note-1", Some("block-1")))
        .unwrap();

    index.reset().unwrap();

    assert_eq!(index.note_count().unwrap(), 0);
    assert!(index.links_from("note-1").unwrap().is_empty());
    assert_eq!(
        index.get_meta("vault_id").unwrap().as_deref(),
        Some("vault-1")
    );
    assert_eq!(
        index.get_meta("schema_version").unwrap().as_deref(),
        Some(INDEX_SCHEMA)
    );
    index
        .upsert_note(&sample_note("note-2", Some("block-2")))
        .unwrap();
    assert_eq!(index.links_from("note-2").unwrap().len(), 1);
}

#[test]
fn reopen_with_current_schema_keeps_data() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.sqlite");
    {
        let mut index = Index::open(&path).unwrap();
        index
            .upsert_note(&sample_note("note-1", Some("block-1")))
            .unwrap();
    }
    let index = Index::open(&path).unwrap();
    assert_eq!(index.note_count().unwrap(), 1);
    assert_eq!(index.links_from("note-1").unwrap().len(), 1);
}

#[test]
fn vault_open_heals_an_index_left_by_a_previous_release() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let options = || VaultOptions {
        state_dir: Some(state.clone()),
        auto_reconcile: true,
    };
    let (vault_id, note_id) = {
        let mut vault = Vault::init_with_options(&root, Some("test"), options()).unwrap();
        let note = vault
            .create_note(NewNote {
                title: "Progressive waves".into(),
                body: "A progressive wave transfers energy. See [[Phase difference]].".into(),
                ..Default::default()
            })
            .unwrap();
        (vault.config().vault_id.clone(), note.id)
    };

    // Replace the index with one written by v0.1.0 (schema 1, no anchor column).
    let index_path = state.join("index.sqlite");
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(state.join(format!("index.sqlite{suffix}")));
    }
    let _ = fs::remove_file(&index_path);
    write_old_index(&index_path, V1_SCHEMA, "1", &vault_id);

    let mut vault = Vault::open_with_options(&root, options())
        .expect("vault opens when its derived index is from an older schema");
    let notes = vault.list_notes().unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].id, note_id);

    let index = Index::open(&index_path).unwrap();
    assert_eq!(
        index.get_meta("schema_version").unwrap().as_deref(),
        Some(INDEX_SCHEMA)
    );
    assert_eq!(
        index.get_meta("vault_id").unwrap().as_deref(),
        Some(vault_id.as_str())
    );
    assert_eq!(index.note_count().unwrap(), 1);
    let links = index.links_from(&note_id).unwrap();
    assert!(
        links
            .iter()
            .any(|l| l.kind == "link" && l.target_raw == "Phase difference"),
        "wikilink rebuilt: {links:?}"
    );
}
