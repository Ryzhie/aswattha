//! Derived search + graph + block/token index (SQLite, FTS5). Never synced;
//! rebuildable from the vault's Loro documents at any time.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::model::SearchHit;

pub const INDEX_SCHEMA: &str = "2";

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
    pub updated_ms: i64,
    pub content_hash: String,
    pub links: Vec<IndexedLink>,
    pub blocks: Vec<IndexedBlock>,
    pub tokens: Vec<IndexedToken>,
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
    conn: Connection,
    path: PathBuf,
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
             );",
        )?;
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

    /// Wipe derived tables (used before a full rebuild).
    pub fn reset(&mut self) -> Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM notes", [])?;
        tx.execute("DELETE FROM links", [])?;
        tx.execute("DELETE FROM blocks", [])?;
        tx.execute("DELETE FROM tokens", [])?;
        tx.execute("DELETE FROM notes_fts", [])?;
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
