//! Derived search + graph + block/token index (SQLite, FTS5). Never synced;
//! rebuildable from the vault's Loro documents at any time.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::model::SearchHit;

pub const INDEX_SCHEMA: &str = "3";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedLink {
    pub target_key: String,
    pub target_raw: String,
    pub kind: String,
    pub anchor: Option<String>,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedBlock {
    pub id: String,
    pub parent: Option<String>,
    pub order_key: String,
    pub position: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedToken {
    pub block_id: String,
    pub take_id: String,
    pub ordinal: usize,
    pub kind: String,
    pub text: String,
    pub norm: String,
    pub start: usize,
    pub end: usize,
    pub embedded: bool,
}

/// One block's current text plus the timestamps the Gardener derives from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedBlockText {
    pub block_id: String,
    pub take_id: String,
    pub text: String,
    pub kind: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct IndexedNote {
    pub id: String,
    pub path: String,
    pub title: String,
    pub body: String,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub note_type: Option<String>,
    pub created: String,
    pub updated: String,
    pub created_ms: i64,
    pub updated_ms: i64,
    /// Unknown frontmatter fields (carries `state_history`, `rung`, ...).
    pub extra: std::collections::BTreeMap<String, serde_json::Value>,
    /// Saved moment timestamps (block + note moments) for growth events.
    pub moment_ms: Vec<i64>,
    pub content_hash: String,
    pub links: Vec<IndexedLink>,
    pub blocks: Vec<IndexedBlock>,
    pub tokens: Vec<IndexedToken>,
    /// Current text of each placed block (no embedded content).
    pub block_texts: Vec<IndexedBlockText>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteRow {
    pub id: String,
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub updated_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteInfoRow {
    pub id: String,
    pub title: String,
    pub path: String,
    pub note_type: Option<String>,
    pub created_ms: i64,
    pub updated_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkRow {
    pub from_id: String,
    pub target_key: String,
    pub target_raw: String,
    pub kind: String,
    pub anchor: Option<String>,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockRow {
    pub note_id: String,
    pub block_id: String,
    pub parent: Option<String>,
    pub order_key: String,
    pub position: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenRow {
    pub note_id: String,
    pub block_id: String,
    pub take_id: String,
    pub ordinal: usize,
    pub kind: String,
    pub text: String,
    pub norm: String,
    pub start: usize,
    pub end: usize,
    pub embedded: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WordUsageRow {
    pub note_id: String,
    pub block_id: String,
    pub embedded: bool,
    pub count: usize,
}

pub struct Index {
    pub(crate) conn: Connection,
    path: PathBuf,
}

fn drop_derived_tables(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "DROP TABLE IF EXISTS notes_fts;
         DROP TABLE IF EXISTS links;
         DROP TABLE IF EXISTS blocks;
         DROP TABLE IF EXISTS tokens;
         DROP TABLE IF EXISTS notes;
         DROP TABLE IF EXISTS block_texts;
         DROP TABLE IF EXISTS block_analysis;
         DROP TABLE IF EXISTS reasoning_chains;
         DROP TABLE IF EXISTS bonds;
         DROP TABLE IF EXISTS echo_ngrams;
         DROP TABLE IF EXISTS echo_phrases;
         DROP TABLE IF EXISTS echo_events;
         DROP TABLE IF EXISTS events;",
    )?;
    Ok(())
}

fn create_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS notes (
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
             CREATE TABLE IF NOT EXISTS links (
               from_id TEXT NOT NULL,
               target_key TEXT NOT NULL,
               target_raw TEXT NOT NULL,
               kind TEXT NOT NULL,
               anchor TEXT,
               count INTEGER NOT NULL DEFAULT 1,
               PRIMARY KEY (from_id, target_key, kind)
             );
             CREATE INDEX IF NOT EXISTS links_target_idx ON links(target_key);
             CREATE TABLE IF NOT EXISTS blocks (
               note_id TEXT NOT NULL,
               block_id TEXT NOT NULL,
               parent_id TEXT,
               order_key TEXT NOT NULL DEFAULT '',
               position INTEGER NOT NULL,
               PRIMARY KEY (note_id, block_id)
             );
             CREATE INDEX IF NOT EXISTS blocks_block_idx ON blocks(block_id);
             CREATE TABLE IF NOT EXISTS tokens (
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
             CREATE INDEX IF NOT EXISTS tokens_norm_idx ON tokens(norm);
             CREATE INDEX IF NOT EXISTS tokens_note_idx ON tokens(note_id);
             CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
               id UNINDEXED, title, body, tags,
               tokenize = 'unicode61 remove_diacritics 2'
             );
             CREATE TABLE IF NOT EXISTS block_texts (
               note_id TEXT NOT NULL,
               block_id TEXT NOT NULL,
               take_id TEXT NOT NULL,
               text TEXT NOT NULL,
               kind TEXT NOT NULL DEFAULT 'plain',
               created_at INTEGER NOT NULL DEFAULT 0,
               updated_at INTEGER NOT NULL DEFAULT 0,
               text_hash TEXT NOT NULL DEFAULT '',
               PRIMARY KEY (note_id, block_id)
             );
             CREATE INDEX IF NOT EXISTS block_texts_block_idx ON block_texts(block_id);
             CREATE TABLE IF NOT EXISTS block_analysis (
               note_id TEXT NOT NULL,
               block_id TEXT NOT NULL,
               take_id TEXT NOT NULL,
               text_hash TEXT NOT NULL,
               sentences_json TEXT NOT NULL,
               pos_json TEXT NOT NULL,
               connectives_json TEXT NOT NULL,
               phrases_json TEXT NOT NULL,
               chains_json TEXT NOT NULL,
               kind_suggestion TEXT,
               role TEXT,
               updated_ms INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (note_id, block_id)
             );
             CREATE INDEX IF NOT EXISTS block_analysis_block_idx ON block_analysis(block_id);
             CREATE TABLE IF NOT EXISTS reasoning_chains (
               note_id TEXT NOT NULL,
               block_id TEXT NOT NULL,
               target_block_id TEXT,
               sentence INTEGER NOT NULL DEFAULT 0,
               target_sentence INTEGER,
               role TEXT NOT NULL,
               connective TEXT NOT NULL DEFAULT '',
               start_byte INTEGER NOT NULL DEFAULT 0,
               end_byte INTEGER NOT NULL DEFAULT 0,
               edge_from TEXT,
               edge_to TEXT,
               edge_kind TEXT,
               confidence REAL NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS reasoning_chains_note_idx ON reasoning_chains(note_id);
             CREATE TABLE IF NOT EXISTS bonds (
               id TEXT PRIMARY KEY,
               from_block_id TEXT NOT NULL,
               to_block_id TEXT NOT NULL,
               from_note_id TEXT NOT NULL,
               to_note_id TEXT NOT NULL,
               kind TEXT NOT NULL,
               score REAL NOT NULL,
               confidence REAL NOT NULL,
               evidence_json TEXT NOT NULL,
               formed_at INTEGER NOT NULL DEFAULT 0,
               cross_note INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS bonds_from_idx ON bonds(from_block_id);
             CREATE INDEX IF NOT EXISTS bonds_to_idx ON bonds(to_block_id);
             CREATE INDEX IF NOT EXISTS bonds_note_idx ON bonds(from_note_id);
             CREATE INDEX IF NOT EXISTS bonds_formed_idx ON bonds(formed_at);
             CREATE TABLE IF NOT EXISTS echo_ngrams (
               note_id TEXT NOT NULL,
               n INTEGER NOT NULL,
               key TEXT NOT NULL,
               next_norm TEXT NOT NULL,
               next TEXT NOT NULL,
               is_source INTEGER NOT NULL DEFAULT 0,
               count INTEGER NOT NULL DEFAULT 1,
               last_seen_ms INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (note_id, n, key, next_norm)
             );
             CREATE INDEX IF NOT EXISTS echo_ngrams_lookup ON echo_ngrams(n, key, next_norm);
             CREATE INDEX IF NOT EXISTS echo_ngrams_next ON echo_ngrams(next_norm);
             CREATE TABLE IF NOT EXISTS echo_phrases (
               note_id TEXT NOT NULL,
               phrase_norm TEXT NOT NULL,
               surface TEXT NOT NULL,
               words INTEGER NOT NULL DEFAULT 2,
               is_source INTEGER NOT NULL DEFAULT 0,
               count INTEGER NOT NULL DEFAULT 1,
               last_seen_ms INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (note_id, phrase_norm)
             );
             CREATE INDEX IF NOT EXISTS echo_phrases_norm ON echo_phrases(phrase_norm);
             CREATE TABLE IF NOT EXISTS echo_events (
               suggestion_norm TEXT PRIMARY KEY,
               text TEXT NOT NULL,
               accepted INTEGER NOT NULL DEFAULT 0,
               rejected INTEGER NOT NULL DEFAULT 0,
               last_ms INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS events (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               kind TEXT NOT NULL,
               target_id TEXT NOT NULL,
               note_id TEXT,
               at_ms INTEGER NOT NULL,
               day TEXT NOT NULL,
               meta TEXT NOT NULL DEFAULT '{}'
             );
             CREATE INDEX IF NOT EXISTS events_day_idx ON events(day, kind);
             CREATE INDEX IF NOT EXISTS events_note_idx ON events(note_id);
             CREATE INDEX IF NOT EXISTS events_at_idx ON events(at_ms);",
    )?;
    Ok(())
}

impl Index {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )?;
        let stored: Option<String> = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if stored.as_deref() != Some(INDEX_SCHEMA) {
            // Everything here is derived state: an older schema marker means
            // the tables cannot be migrated in place, so drop and recreate.
            drop_derived_tables(&conn)?;
            create_schema(&conn)?;
            conn.execute(
                "INSERT INTO meta (key, value) VALUES ('schema_version', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![INDEX_SCHEMA],
            )?;
        } else {
            create_schema(&conn)?;
        }
        Ok(Index {
            conn,
            path: path.to_path_buf(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn get_meta(&self, key: &str) -> Result<Option<String>> {
        let mut stmt = self.conn.prepare("SELECT value FROM meta WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    /// Drop and recreate the derived tables (used before a full rebuild).
    pub fn reset(&mut self) -> Result<()> {
        let tx = self.conn.transaction()?;
        drop_derived_tables(&tx)?;
        create_schema(&tx)?;
        tx.execute("DELETE FROM meta WHERE key LIKE 'bonds_%'", [])?;
        tx.commit()?;
        Ok(())
    }

    pub fn upsert_note(&mut self, note: &IndexedNote) -> Result<()> {
        let tags_json = serde_json::to_string(&note.tags)?;
        let aliases_json = serde_json::to_string(&note.aliases)?;
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO notes (id, path, title, body, tags, aliases, note_type, created, updated, updated_ms, content_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               path = excluded.path,
               title = excluded.title,
               body = excluded.body,
               tags = excluded.tags,
               aliases = excluded.aliases,
               note_type = excluded.note_type,
               created = excluded.created,
               updated = excluded.updated,
               updated_ms = excluded.updated_ms,
               content_hash = excluded.content_hash",
            params![
                note.id,
                note.path,
                note.title,
                note.body,
                tags_json,
                aliases_json,
                note.note_type,
                note.created,
                note.updated,
                note.updated_ms,
                note.content_hash,
            ],
        )?;
        tx.execute("DELETE FROM links WHERE from_id = ?1", params![note.id])?;
        for link in &note.links {
            tx.execute(
                "INSERT INTO links (from_id, target_key, target_raw, kind, anchor, count)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(from_id, target_key, kind) DO UPDATE SET count = excluded.count, anchor = excluded.anchor",
                params![
                    note.id,
                    link.target_key,
                    link.target_raw,
                    link.kind,
                    link.anchor,
                    link.count as i64
                ],
            )?;
        }
        tx.execute("DELETE FROM blocks WHERE note_id = ?1", params![note.id])?;
        for block in &note.blocks {
            tx.execute(
                "INSERT INTO blocks (note_id, block_id, parent_id, order_key, position)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    note.id,
                    block.id,
                    block.parent,
                    block.order_key,
                    block.position as i64
                ],
            )?;
        }
        tx.execute("DELETE FROM tokens WHERE note_id = ?1", params![note.id])?;
        for token in &note.tokens {
            tx.execute(
                "INSERT INTO tokens (note_id, block_id, take_id, ordinal, kind, text, norm, start_byte, end_byte, embedded)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    note.id,
                    token.block_id,
                    token.take_id,
                    token.ordinal as i64,
                    token.kind,
                    token.text,
                    token.norm,
                    token.start as i64,
                    token.end as i64,
                    if token.embedded { 1i64 } else { 0i64 }
                ],
            )?;
        }
        tx.execute("DELETE FROM notes_fts WHERE id = ?1", params![note.id])?;
        tx.execute(
            "INSERT INTO notes_fts (id, title, body, tags) VALUES (?1, ?2, ?3, ?4)",
            params![note.id, note.title, note.body, note.tags.join(" ")],
        )?;
        tx.execute("DELETE FROM block_texts WHERE note_id = ?1", params![note.id])?;
        for b in &note.block_texts {
            tx.execute(
                "INSERT INTO block_texts (note_id, block_id, take_id, text, kind, created_at, updated_at, text_hash)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    note.id,
                    b.block_id,
                    b.take_id,
                    b.text,
                    b.kind,
                    b.created_at,
                    b.updated_at,
                    crate::store::sha256_hex(b.text.as_bytes())
                ],
            )?;
        }
        crate::parser::store_note_analysis(&tx, note)?;
        crate::echo::store_note_echo(&tx, note)?;
        crate::growth::store_note_events(&tx, note)?;
        tx.commit()?;
        Ok(())
    }

    pub fn remove_note(&mut self, id: &str) -> Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM notes WHERE id = ?1", params![id])?;
        tx.execute("DELETE FROM links WHERE from_id = ?1", params![id])?;
        tx.execute("DELETE FROM blocks WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM tokens WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM notes_fts WHERE id = ?1", params![id])?;
        tx.execute("DELETE FROM block_texts WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM block_analysis WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM reasoning_chains WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM echo_ngrams WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM echo_phrases WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM events WHERE note_id = ?1", params![id])?;
        tx.execute(
            "DELETE FROM bonds WHERE from_note_id = ?1 OR to_note_id = ?1",
            params![id],
        )?;
        tx.execute("DELETE FROM meta WHERE key LIKE 'bonds_%'", [])?;
        tx.commit()?;
        Ok(())
    }

    pub fn note_count(&self) -> Result<usize> {
        let n: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))?;
        Ok(n as usize)
    }

    pub fn token_count(&self) -> Result<usize> {
        let n: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM tokens", [], |row| row.get(0))?;
        Ok(n as usize)
    }

    pub fn get_content_hash(&self, id: &str) -> Result<Option<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT content_hash FROM notes WHERE id = ?1")?;
        let mut rows = stmt.query(params![id])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    /// `(content_hash, path)` for an indexed note, if present.
    pub fn get_stamp(&self, id: &str) -> Result<Option<(String, String)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT content_hash, path FROM notes WHERE id = ?1")?;
        let mut rows = stmt.query(params![id])?;
        if let Some(row) = rows.next()? {
            Ok(Some((row.get(0)?, row.get(1)?)))
        } else {
            Ok(None)
        }
    }

    pub fn path_in_use(&self, path: &str) -> Result<bool> {
        let n: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM notes WHERE path = ?1",
            params![path],
            |row| row.get(0),
        )?;
        Ok(n > 0)
    }

    pub fn all_notes(&self) -> Result<Vec<NoteRow>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, path, title, tags, aliases, updated_ms FROM notes ORDER BY id")?;
        let rows = stmt.query_map([], |row| {
            let tags_json: String = row.get(3)?;
            let aliases_json: String = row.get(4)?;
            Ok(NoteRow {
                id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                tags: serde_json::from_str(&tags_json).unwrap_or_default(),
                aliases: serde_json::from_str(&aliases_json).unwrap_or_default(),
                updated_ms: row.get(5)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn all_note_info(&self) -> Result<Vec<NoteInfoRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, path, note_type, created, updated_ms FROM notes ORDER BY id",
        )?;
        let rows = stmt.query_map([], |row| {
            let created: String = row.get(4)?;
            let updated_ms: i64 = row.get(5)?;
            let created_ms = chrono::DateTime::parse_from_rfc3339(&created)
                .map(|d| d.timestamp_millis())
                .unwrap_or(updated_ms);
            Ok(NoteInfoRow {
                id: row.get(0)?,
                title: row.get(1)?,
                path: row.get(2)?,
                note_type: row.get(3)?,
                created_ms,
                updated_ms,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    fn token_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TokenRow> {
        Ok(TokenRow {
            note_id: row.get(0)?,
            block_id: row.get(1)?,
            take_id: row.get(2)?,
            ordinal: row.get::<_, i64>(3)? as usize,
            kind: row.get(4)?,
            text: row.get(5)?,
            norm: row.get(6)?,
            start: row.get::<_, i64>(7)? as usize,
            end: row.get::<_, i64>(8)? as usize,
            embedded: row.get::<_, i64>(9)? != 0,
        })
    }

    /// Every word token (`kind = 'word'`) in the derived token index.
    pub fn word_tokens(&self) -> Result<Vec<TokenRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT note_id, block_id, take_id, ordinal, kind, text, norm, start_byte, end_byte, embedded
             FROM tokens WHERE kind = 'word' ORDER BY note_id, block_id, ordinal, embedded",
        )?;
        let rows = stmt.query_map([], Self::token_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Word tokens whose normalised form is in `norms` (non-embedded).
    pub fn word_tokens_for_norms(&self, norms: &[String]) -> Result<Vec<TokenRow>> {
        if norms.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = vec!["?"; norms.len()].join(",");
        let sql = format!(
            "SELECT note_id, block_id, take_id, ordinal, kind, text, norm, start_byte, end_byte, embedded
             FROM tokens WHERE kind = 'word' AND embedded = 0 AND norm IN ({placeholders})
             ORDER BY note_id, block_id, ordinal"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(norms.iter()), Self::token_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn all_links(&self) -> Result<Vec<LinkRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT from_id, target_key, target_raw, kind, anchor, count FROM links ORDER BY from_id, target_key, kind",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(LinkRow {
                from_id: row.get(0)?,
                target_key: row.get(1)?,
                target_raw: row.get(2)?,
                kind: row.get(3)?,
                anchor: row.get(4)?,
                count: row.get::<_, i64>(5)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn links_from(&self, from_id: &str) -> Result<Vec<LinkRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT from_id, target_key, target_raw, kind, anchor, count FROM links WHERE from_id = ?1 ORDER BY target_key, kind",
        )?;
        let rows = stmt.query_map(params![from_id], |row| {
            Ok(LinkRow {
                from_id: row.get(0)?,
                target_key: row.get(1)?,
                target_raw: row.get(2)?,
                kind: row.get(3)?,
                anchor: row.get(4)?,
                count: row.get::<_, i64>(5)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn all_blocks(&self) -> Result<Vec<BlockRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT note_id, block_id, parent_id, order_key, position FROM blocks ORDER BY note_id, position",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(BlockRow {
                note_id: row.get(0)?,
                block_id: row.get(1)?,
                parent: row.get(2)?,
                order_key: row.get(3)?,
                position: row.get::<_, i64>(4)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Note that currently owns a block id, if any.
    pub fn block_owner(&self, block_id: &str) -> Result<Option<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT note_id FROM blocks WHERE block_id = ?1 ORDER BY note_id LIMIT 1",
        )?;
        let mut rows = stmt.query(params![block_id])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    pub fn all_tokens(&self) -> Result<Vec<TokenRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT note_id, block_id, take_id, ordinal, kind, text, norm, start_byte, end_byte, embedded
             FROM tokens ORDER BY note_id, block_id, ordinal, embedded",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(TokenRow {
                note_id: row.get(0)?,
                block_id: row.get(1)?,
                take_id: row.get(2)?,
                ordinal: row.get::<_, i64>(3)? as usize,
                kind: row.get(4)?,
                text: row.get(5)?,
                norm: row.get(6)?,
                start: row.get::<_, i64>(7)? as usize,
                end: row.get::<_, i64>(8)? as usize,
                embedded: row.get::<_, i64>(9)? != 0,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn tokens_for_note(&self, note_id: &str) -> Result<Vec<TokenRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT note_id, block_id, take_id, ordinal, kind, text, norm, start_byte, end_byte, embedded
             FROM tokens WHERE note_id = ?1 ORDER BY block_id, embedded, ordinal",
        )?;
        let rows = stmt.query_map(params![note_id], |row| {
            Ok(TokenRow {
                note_id: row.get(0)?,
                block_id: row.get(1)?,
                take_id: row.get(2)?,
                ordinal: row.get::<_, i64>(3)? as usize,
                kind: row.get(4)?,
                text: row.get(5)?,
                norm: row.get(6)?,
                start: row.get::<_, i64>(7)? as usize,
                end: row.get::<_, i64>(8)? as usize,
                embedded: row.get::<_, i64>(9)? != 0,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Word usage across the token index: per `(note_id, block_id, embedded)`
    /// count of `kind = 'word'` tokens with the given normalised form.
    pub fn word_usage(&self, norm: &str) -> Result<Vec<WordUsageRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT note_id, block_id, embedded, COUNT(*) FROM tokens
             WHERE norm = ?1 AND kind = 'word'
             GROUP BY note_id, block_id, embedded
             ORDER BY note_id, block_id, embedded",
        )?;
        let rows = stmt.query_map(params![norm], |row| {
            Ok(WordUsageRow {
                note_id: row.get(0)?,
                block_id: row.get(1)?,
                embedded: row.get::<_, i64>(2)? != 0,
                count: row.get::<_, i64>(3)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Full-text search over title, body, and tags. Query terms are sanitized
    /// and matched as prefix terms joined with AND.
    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        let Some(match_query) = fts_query(query) else {
            return Ok(Vec::new());
        };
        let mut stmt = self.conn.prepare(
            "SELECT n.id, n.path, n.title,
                    snippet(notes_fts, 2, '[', ']', '…', 12) AS snip,
                    bm25(notes_fts, 0.0, 8.0, 1.0, 4.0) AS rank
             FROM notes_fts
             JOIN notes n ON n.id = notes_fts.id
             WHERE notes_fts MATCH ?1
             ORDER BY rank
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![match_query, limit as i64], |row| {
            Ok(SearchHit {
                note_id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                snippet: row.get(3)?,
                score: row.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }
}

fn fts_query(query: &str) -> Option<String> {
    let mut terms: Vec<String> = Vec::new();
    let mut current = String::new();
    for c in query.chars() {
        if c.is_alphanumeric() || c == '_' {
            current.push(c);
        } else if !current.is_empty() {
            terms.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        terms.push(current);
    }
    if terms.is_empty() {
        return None;
    }
    let parts: Vec<String> = terms
        .iter()
        .map(|t| format!("\"{}\"*", t.replace('"', "\"\"")))
        .collect();
    Some(parts.join(" AND "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fts_query_sanitizes_operators() {
        assert_eq!(fts_query("hello").as_deref(), Some("\"hello\"*"));
        assert_eq!(
            fts_query("hello world").as_deref(),
            Some("\"hello\"* AND \"world\"*")
        );
        assert_eq!(
            fts_query("foo OR bar\"baz").as_deref(),
            Some("\"foo\"* AND \"OR\"* AND \"bar\"* AND \"baz\"*")
        );
        assert_eq!(fts_query("   !!!  "), None);
        assert_eq!(fts_query(""), None);
    }
}
