//! Derived search + graph + block/token index (SQLite, FTS5). Never synced;
//! rebuildable from the vault's Loro documents at any time.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::model::{NoteSummary, SearchHit, TagCount};

pub const INDEX_SCHEMA: &str = "5";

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
    /// Frontmatter tags (explicit).
    pub tags: Vec<String>,
    /// Inline `#hashtag` tags derived from the body (not frontmatter).
    pub inline_tags: Vec<String>,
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
    /// Saved note-level version timestamps (used by the Home summary).
    pub note_moment_ms: Vec<i64>,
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
         DROP TABLE IF EXISTS events;
         DROP TABLE IF EXISTS note_tags;
         DROP TABLE IF EXISTS tags;
         DROP TABLE IF EXISTS note_vectors;
         DROP TABLE IF EXISTS ai_cache;
         DROP TABLE IF EXISTS ai_usage;
         DROP TABLE IF EXISTS voice_cache;",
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
               inline_tags TEXT NOT NULL DEFAULT '[]',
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
             CREATE INDEX IF NOT EXISTS events_at_idx ON events(at_ms);
             CREATE TABLE IF NOT EXISTS note_tags (
               note_id TEXT NOT NULL,
               tag TEXT NOT NULL,
               source TEXT NOT NULL,
               PRIMARY KEY (note_id, tag, source)
             );
             CREATE INDEX IF NOT EXISTS note_tags_tag_idx ON note_tags(tag);
             CREATE INDEX IF NOT EXISTS note_tags_note_idx ON note_tags(note_id);
             CREATE TABLE IF NOT EXISTS tags (
               tag TEXT PRIMARY KEY,
               note_count INTEGER NOT NULL DEFAULT 0,
               frontmatter_count INTEGER NOT NULL DEFAULT 0,
               inline_count INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS note_vectors (
               note_id TEXT PRIMARY KEY,
               model TEXT NOT NULL,
               dim INTEGER NOT NULL,
               vec BLOB NOT NULL,
               content_hash TEXT NOT NULL,
               updated_at INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS note_vectors_model_idx ON note_vectors(model);
             CREATE TABLE IF NOT EXISTS ai_cache (
               key TEXT PRIMARY KEY,
               task TEXT NOT NULL,
               note_id TEXT,
               value TEXT NOT NULL,
               created_at INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS ai_usage (
               day TEXT PRIMARY KEY,
               calls INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS voice_cache (
               note_id TEXT PRIMARY KEY,
               fingerprint TEXT NOT NULL,
               report TEXT NOT NULL,
               updated_at INTEGER NOT NULL DEFAULT 0
             );",
    )?;
    Ok(())
}

impl Index {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        // Two windows or a background tick on the same index wait their turn
        // instead of failing with "database is locked".
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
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

    pub fn note_path(&self, note_id: &str) -> Result<Option<String>> {
        use rusqlite::OptionalExtension;
        Ok(self
            .conn
            .query_row(
                "SELECT path FROM notes WHERE id = ?1",
                params![note_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?)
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
        let tx = self.conn.transaction()?;
        upsert_note_rows(&tx, note)?;
        tx.commit()?;
        Ok(())
    }

    /// Write a batch of notes in one transaction — one commit per batch
    /// instead of one per note (the index rebuild path).
    pub fn upsert_notes(&mut self, notes: &[IndexedNote]) -> Result<()> {
        if notes.is_empty() {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        for note in notes {
            upsert_note_rows(&tx, note)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn remove_note(&mut self, id: &str) -> Result<()> {
        let old_tags: Vec<String> = {
            let mut stmt = self
                .conn
                .prepare("SELECT DISTINCT tag FROM note_tags WHERE note_id = ?1")?;
            let rows = stmt.query_map(params![id], |row| row.get(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };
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
        tx.execute("DELETE FROM note_tags WHERE note_id = ?1", params![id])?;
        for tag in &old_tags {
            let (count, fm, inline): (i64, i64, i64) = tx.query_row(
                "SELECT COUNT(DISTINCT note_id),
                        COALESCE(SUM(CASE WHEN source = 'frontmatter' THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN source = 'inline' THEN 1 ELSE 0 END), 0)
                 FROM note_tags WHERE tag = ?1",
                params![tag],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;
            if count == 0 {
                tx.execute("DELETE FROM tags WHERE tag = ?1", params![tag])?;
            } else {
                tx.execute(
                    "UPDATE tags SET note_count = ?2, frontmatter_count = ?3, inline_count = ?4 WHERE tag = ?1",
                    params![tag, count, fm, inline],
                )?;
            }
        }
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

    /// W65 — cached writing analysis for one stream: `(fingerprint, report json)`.
    pub fn get_voice_cache(&self, note_id: &str) -> Result<Option<(String, String)>> {
        use rusqlite::OptionalExtension;
        Ok(self
            .conn
            .query_row(
                "SELECT fingerprint, report FROM voice_cache WHERE note_id = ?1",
                params![note_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?)
    }

    pub fn put_voice_cache(
        &self,
        note_id: &str,
        fingerprint: &str,
        report: &str,
        updated_at: i64,
    ) -> Result<()> {
        self.conn.execute(
            "INSERT INTO voice_cache (note_id, fingerprint, report, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(note_id) DO UPDATE SET
               fingerprint = excluded.fingerprint,
               report = excluded.report,
               updated_at = excluded.updated_at",
            params![note_id, fingerprint, report, updated_at],
        )?;
        Ok(())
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

    /// Note summaries straight from the derived index (no Loro documents are
    /// loaded). Ordered most-recently-updated first.
    pub fn note_summaries(&self) -> Result<Vec<NoteSummary>> {
        let mut stmt = self.conn.prepare(
            "SELECT n.id, n.path, n.title, n.note_type, n.tags, n.aliases, n.created, n.updated,
                    n.updated_ms,
                    (SELECT COUNT(*) FROM blocks b WHERE b.note_id = n.id)
             FROM notes n
             ORDER BY n.updated_ms DESC, n.id ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let tags_json: String = row.get(4)?;
            let aliases_json: String = row.get(5)?;
            Ok(NoteSummary {
                id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                note_type: row.get(3)?,
                tags: serde_json::from_str(&tags_json).unwrap_or_default(),
                aliases: serde_json::from_str(&aliases_json).unwrap_or_default(),
                created: row.get(6)?,
                updated: row.get(7)?,
                updated_ms: row.get(8)?,
                block_count: row.get::<_, i64>(9)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Embed/transclude links that originate from notes other than `note_id`.
    pub fn embed_links_from_others(&self, note_id: &str) -> Result<Vec<(String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT from_id, target_raw FROM links
             WHERE from_id != ?1 AND (kind = 'embed' OR kind = 'transclude')",
        )?;
        let rows = stmt.query_map(params![note_id], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Count saved note-level versions since `since_ms`, excluding source notes.
    pub fn note_moments_since(&self, since_ms: i64) -> Result<usize> {
        let n: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM events e JOIN notes n ON n.id = e.note_id
             WHERE e.kind = 'note_moment' AND e.at_ms >= ?1
               AND COALESCE(n.note_type, '') != 'source'
               AND n.path NOT LIKE 'notes/sources/%'",
            params![since_ms],
            |row| row.get(0),
        )?;
        Ok(n as usize)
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

    /// Every tag in the vault with note counts, sorted by count (desc) then
    /// tag name. Includes frontmatter tags and inline `#hashtags`.
    pub fn tag_counts(&self) -> Result<Vec<TagCount>> {
        let mut stmt = self.conn.prepare(
            "SELECT tag, note_count, frontmatter_count, inline_count FROM tags
             ORDER BY note_count DESC, tag ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(TagCount {
                tag: row.get(0)?,
                count: row.get::<_, i64>(1)? as usize,
                frontmatter_count: row.get::<_, i64>(2)? as usize,
                inline_count: row.get::<_, i64>(3)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Ids of notes carrying `tag` (frontmatter or inline).
    pub fn notes_with_tag(&self, tag: &str) -> Result<Vec<String>> {
        let Some(tag) = crate::tags::normalize_tag(tag) else {
            return Ok(Vec::new());
        };
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT note_id FROM note_tags WHERE tag = ?1 ORDER BY note_id",
        )?;
        let rows = stmt.query_map(params![tag], |row| row.get(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Distinct tags carried by one note, sorted by name.
    pub fn tags_for_note(&self, note_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT tag FROM note_tags WHERE note_id = ?1 ORDER BY tag",
        )?;
        let rows = stmt.query_map(params![note_id], |row| row.get(0))?;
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

/// The row writes of one note inside an open transaction.
fn upsert_note_rows(tx: &rusqlite::Transaction<'_>, note: &IndexedNote) -> Result<()> {

    let fm_tags = crate::tags::normalize_tags(&note.tags);
    let inline_tags = crate::tags::normalize_tags(&note.inline_tags);
    let mut merged = fm_tags.clone();
    for t in &inline_tags {
        if !merged.contains(t) {
            merged.push(t.clone());
        }
    }
    let tags_json = serde_json::to_string(&merged)?;
    let inline_json = serde_json::to_string(&inline_tags)?;
    let aliases_json = serde_json::to_string(&note.aliases)?;
    let old_tags: Vec<String> = {
        let mut stmt = tx.prepare("SELECT DISTINCT tag FROM note_tags WHERE note_id = ?1")?;
        let rows = stmt.query_map(params![note.id], |row| row.get(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out
    };
    tx.execute(
        "INSERT INTO notes (id, path, title, body, tags, inline_tags, aliases, note_type, created, updated, updated_ms, content_hash)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(id) DO UPDATE SET
           path = excluded.path,
           title = excluded.title,
           body = excluded.body,
           tags = excluded.tags,
           inline_tags = excluded.inline_tags,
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
            inline_json,
            aliases_json,
            note.note_type,
            note.created,
            note.updated,
            note.updated_ms,
            note.content_hash,
        ],
    )?;
    tx.execute("DELETE FROM links WHERE from_id = ?1", params![note.id])?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO links (from_id, target_key, target_raw, kind, anchor, count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(from_id, target_key, kind) DO UPDATE SET count = excluded.count, anchor = excluded.anchor",
        )?;
        for link in &note.links {
            stmt.execute(params![
                note.id,
                link.target_key,
                link.target_raw,
                link.kind,
                link.anchor,
                link.count as i64
            ])?;
        }
    }
    tx.execute("DELETE FROM blocks WHERE note_id = ?1", params![note.id])?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO blocks (note_id, block_id, parent_id, order_key, position)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for block in &note.blocks {
            stmt.execute(params![
                note.id,
                block.id,
                block.parent,
                block.order_key,
                block.position as i64
            ])?;
        }
    }
    tx.execute("DELETE FROM tokens WHERE note_id = ?1", params![note.id])?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO tokens (note_id, block_id, take_id, ordinal, kind, text, norm, start_byte, end_byte, embedded)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )?;
        for token in &note.tokens {
            stmt.execute(params![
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
            ])?;
        }
    }
    tx.execute("DELETE FROM notes_fts WHERE id = ?1", params![note.id])?;
    tx.execute(
        "INSERT INTO notes_fts (id, title, body, tags) VALUES (?1, ?2, ?3, ?4)",
        params![note.id, note.title, note.body, merged.join(" ")],
    )?;
    tx.execute("DELETE FROM block_texts WHERE note_id = ?1", params![note.id])?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO block_texts (note_id, block_id, take_id, text, kind, created_at, updated_at, text_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        for b in &note.block_texts {
            stmt.execute(params![
                note.id,
                b.block_id,
                b.take_id,
                b.text,
                b.kind,
                b.created_at,
                b.updated_at,
                crate::store::sha256_hex(b.text.as_bytes())
            ])?;
        }
    }
    // Tag index: note_tags holds both explicit (frontmatter) and derived
    // (inline) rows; `tags` keeps per-tag counts recomputed for every
    // affected tag.
    tx.execute("DELETE FROM note_tags WHERE note_id = ?1", params![note.id])?;
    for tag in &fm_tags {
        tx.execute(
            "INSERT OR IGNORE INTO note_tags (note_id, tag, source) VALUES (?1, ?2, 'frontmatter')",
            params![note.id, tag],
        )?;
    }
    for tag in &inline_tags {
        tx.execute(
            "INSERT OR IGNORE INTO note_tags (note_id, tag, source) VALUES (?1, ?2, 'inline')",
            params![note.id, tag],
        )?;
    }
    let mut affected: Vec<String> = old_tags;
    for tag in fm_tags.iter().chain(inline_tags.iter()) {
        if !affected.contains(tag) {
            affected.push(tag.clone());
        }
    }
    for tag in &affected {
        let (count, fm, inline): (i64, i64, i64) = tx.query_row(
            "SELECT COUNT(DISTINCT note_id),
                    COALESCE(SUM(CASE WHEN source = 'frontmatter' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN source = 'inline' THEN 1 ELSE 0 END), 0)
             FROM note_tags WHERE tag = ?1",
            params![tag],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        if count == 0 {
            tx.execute("DELETE FROM tags WHERE tag = ?1", params![tag])?;
        } else {
            tx.execute(
                "INSERT INTO tags (tag, note_count, frontmatter_count, inline_count)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(tag) DO UPDATE SET
                   note_count = excluded.note_count,
                   frontmatter_count = excluded.frontmatter_count,
                   inline_count = excluded.inline_count",
                params![tag, count, fm, inline],
            )?;
        }
    }
    crate::parser::store_note_analysis(tx, note)?;
    crate::echo::store_note_echo(tx, note)?;
    crate::growth::store_note_events(tx, note)?;
    Ok(())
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
