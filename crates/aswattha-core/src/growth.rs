//! Time-travel — growth events and vault state at a date (framework §13.1).
//!
//! Growth events are derived from the vault's own records (note/block
//! timestamps, moments, bonds, explicit lifecycle transitions) and persisted
//! in the derived SQLite `events` table, so they rebuild with the index.
//! `Vault::growth` aggregates them per day; `Vault::vault_at` reconstructs
//! the vault as of a date (notes, blocks with text as of then, bonds,
//! clusters, concepts reached).

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::bonds::{detect_clusters, Bond, Cluster};
use crate::error::{AswatthaError, Result};
use crate::index::IndexedNote;
use crate::store::tombstones_path;
use crate::vault::Vault;

// ----- types ------------------------------------------------------------

/// One day of growth.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GrowthDay {
    pub date: String,
    pub notes_created: usize,
    pub notes_edited: usize,
    pub blocks_created: usize,
    pub words_added: usize,
    pub bonds_formed: usize,
    pub concepts_reached: usize,
}

/// Current totals for the vault.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct GrowthTotals {
    pub notes: usize,
    pub blocks: usize,
    pub words: usize,
    pub bonds: usize,
    pub clusters: usize,
    pub concepts: usize,
    pub notes_created: usize,
    pub bonds_formed: usize,
}

/// Growth report: per-day series plus totals.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GrowthReport {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    pub days: Vec<GrowthDay>,
    pub totals: GrowthTotals,
}

/// A growth event row (also exposed by `Vault::events`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GrowthEvent {
    pub kind: String,
    pub target_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    pub at_ms: i64,
    pub day: String,
    pub meta: JsonValue,
}

/// Vault counts as of a date.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct VaultCounts {
    pub notes: usize,
    pub blocks: usize,
    pub words: usize,
    pub bonds: usize,
    pub clusters: usize,
    pub concepts: usize,
}

/// A note as it existed at a date.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteAtDate {
    pub id: String,
    pub title: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_type: Option<String>,
    /// Lifecycle state at the date (`permanent` when unstated).
    pub state: String,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub block_count: usize,
    pub word_count: usize,
    /// True when the note was later deleted (tombstoned after the date).
    pub deleted_later: bool,
}

/// A block as it existed at a date, with the best-available text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockAtDate {
    pub block_id: String,
    pub note_id: String,
    pub text: String,
    pub kind: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// `moment` (from a saved moment at/before the date) or `current`
    /// (no moment existed, so the current text is the best reconstruction).
    pub text_source: String,
}

/// The vault as of a date.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VaultAtView {
    pub date: String,
    pub at_ms: i64,
    pub counts: VaultCounts,
    pub notes: Vec<NoteAtDate>,
    pub blocks: Vec<BlockAtDate>,
    pub bonds: Vec<Bond>,
    pub clusters: Vec<Cluster>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

// ----- date helpers -----------------------------------------------------

/// UTC day key (`YYYY-MM-DD`) for a timestamp in milliseconds.
pub fn day_key(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "1970-01-01".to_string())
}

/// Parse a date input (`YYYY-MM-DD`, RFC3339, or epoch ms) into the end of
/// that instant/day in UTC (so "as of 2026-12-30" includes that whole day).
pub fn parse_as_of_ms(input: &str) -> Result<(i64, String)> {
    let s = input.trim();
    if s.is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "a date is required (YYYY-MM-DD or RFC3339)".into(),
        ));
    }
    if let Ok(ms) = s.parse::<i64>() {
        return Ok((ms, day_key(ms)));
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        let dt = d
            .and_hms_milli_opt(23, 59, 59, 999)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("invalid date: {input}")))?;
        let ms = dt.and_utc().timestamp_millis();
        return Ok((ms, d.format("%Y-%m-%d").to_string()));
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        let ms = dt.timestamp_millis();
        return Ok((ms, day_key(ms)));
    }
    Err(AswatthaError::InvalidArgument(format!(
        "invalid date '{input}': use YYYY-MM-DD or RFC3339"
    )))
}

/// Parse a day filter (`YYYY-MM-DD` or RFC3339) into a day key.
pub fn parse_day_key(input: &str) -> Result<String> {
    let (_, day) = parse_as_of_ms(input)?;
    Ok(day)
}

fn parse_rfc3339_ms(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s.trim())
        .ok()
        .map(|d| d.timestamp_millis())
}

fn word_count(text: &str) -> usize {
    text.split_whitespace()
        .filter(|w| w.chars().any(|c| c.is_alphanumeric()))
        .count()
}

fn concept_states() -> &'static [&'static str] {
    &["permanent", "evergreen", "concept"]
}

fn extra_str<'a>(extra: &'a BTreeMap<String, JsonValue>, key: &str) -> Option<&'a str> {
    extra.get(key).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty())
}

/// Timestamps (ms) when a note reached a concept state, derived from
/// `extra.state_history` or an explicit note type / rung / state.
pub fn concept_reached_times(note_type: Option<&str>, extra: &BTreeMap<String, JsonValue>, fallback_ms: i64) -> Vec<(i64, String)> {
    let mut out: Vec<(i64, String)> = Vec::new();
    if let Some(hist) = extra.get("state_history").and_then(|v| v.as_array()) {
        for entry in hist {
            let to = entry.get("to").and_then(|v| v.as_str()).unwrap_or("");
            if !concept_states().contains(&to) {
                continue;
            }
            if let Some(at) = entry.get("at").and_then(|v| v.as_i64()) {
                out.push((at, to.to_string()));
            }
        }
    }
    if !out.is_empty() {
        out.sort_by_key(|(at, _)| *at);
        out.dedup_by_key(|(at, _)| *at);
        return out;
    }
    let state = note_type
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| concept_states().contains(&s.as_str()))
        .or_else(|| {
            extra_str(extra, "rung")
                .map(|s| s.to_ascii_lowercase())
                .filter(|s| s == "concept")
        })
        .or_else(|| {
            extra_str(extra, "state")
                .map(|s| s.to_ascii_lowercase())
                .filter(|s| concept_states().contains(&s.as_str()))
        });
    if let Some(state) = state {
        let at = extra
            .get("state_since")
            .and_then(|v| v.as_i64())
            .or_else(|| {
                extra
                    .get("concept_at")
                    .and_then(|v| v.as_str())
                    .and_then(parse_rfc3339_ms)
            })
            .unwrap_or(fallback_ms);
        out.push((at, state));
    }
    out
}

/// Lifecycle state of a note at a timestamp, using `state_history` when
/// present and the note type otherwise (missing type reads as permanent).
pub fn state_at(note_type: Option<&str>, extra: &BTreeMap<String, JsonValue>, at_ms: i64) -> String {
    if let Some(hist) = extra.get("state_history").and_then(|v| v.as_array()) {
        let mut best: Option<(i64, String)> = None;
        for entry in hist {
            let at = entry.get("at").and_then(|v| v.as_i64()).unwrap_or(0);
            if at > at_ms {
                continue;
            }
            if let Some(to) = entry.get("to").and_then(|v| v.as_str()) {
                if best.as_ref().map(|(b, _)| at >= *b).unwrap_or(true) {
                    best = Some((at, to.to_string()));
                }
            }
        }
        if let Some((_, s)) = best {
            return s;
        }
    }
    note_type
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "permanent".to_string())
}

// ----- event derivation -------------------------------------------------

pub(crate) fn clear_note_events(conn: &Connection, note_id: &str) -> Result<()> {
    conn.execute("DELETE FROM events WHERE note_id = ?1", params![note_id])?;
    Ok(())
}

pub(crate) fn store_note_events(conn: &Connection, note: &IndexedNote) -> Result<()> {
    clear_note_events(conn, &note.id)?;
    let mut seen: HashSet<(String, String, i64)> = HashSet::new();
    let mut insert = |kind: &str, target: &str, at_ms: i64, meta: JsonValue| -> Result<()> {
        if at_ms <= 0 {
            return Ok(());
        }
        if !seen.insert((kind.to_string(), target.to_string(), at_ms)) {
            return Ok(());
        }
        conn.execute(
            "INSERT INTO events (kind, target_id, note_id, at_ms, day, meta)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                kind,
                target,
                note.id,
                at_ms,
                day_key(at_ms),
                meta.to_string()
            ],
        )?;
        Ok(())
    };
    insert(
        "note_created",
        &note.id,
        note.created_ms,
        serde_json::json!({"title": note.title, "path": note.path}),
    )?;
    // Edits: latest update plus every saved moment timestamp.
    let mut edit_times: Vec<i64> = note.moment_ms.clone();
    if note.updated_ms > 0 && note.updated_ms != note.created_ms {
        edit_times.push(note.updated_ms);
    }
    // Initial moments captured at creation are not edits.
    edit_times.retain(|at| *at > note.created_ms);
    edit_times.sort_unstable();
    edit_times.dedup();
    for at in edit_times {
        insert("note_edited", &format!("note:{}", note.id), at, serde_json::json!({}))?;
    }
    for at in &note.note_moment_ms {
        insert(
            "note_moment",
            &format!("note:{}", note.id),
            *at,
            serde_json::json!({}),
        )?;
    }
    for b in &note.block_texts {
        insert(
            "block_created",
            &b.block_id,
            b.created_at,
            serde_json::json!({"words": word_count(&b.text), "kind": b.kind, "note_id": note.id}),
        )?;
    }
    for (at, state) in concept_reached_times(note.note_type.as_deref(), &note.extra, note.updated_ms) {
        insert(
            "concept_reached",
            &note.id,
            at,
            serde_json::json!({"state": state, "title": note.title}),
        )?;
    }
    Ok(())
}

// ----- queries ----------------------------------------------------------

fn read_events(conn: &Connection) -> Result<Vec<GrowthEvent>> {
    let mut stmt = conn.prepare(
        "SELECT kind, target_id, note_id, at_ms, day, meta FROM events ORDER BY at_ms, kind, target_id",
    )?;
    let rows = stmt.query_map([], |row| {
        let meta_s: String = row.get(5)?;
        Ok(GrowthEvent {
            kind: row.get(0)?,
            target_id: row.get(1)?,
            note_id: row.get(2)?,
            at_ms: row.get(3)?,
            day: row.get(4)?,
            meta: serde_json::from_str(&meta_s).unwrap_or(JsonValue::Null),
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

impl Vault {
    /// Growth events (optionally limited to a day range).
    pub fn events(&mut self, from: Option<&str>, to: Option<&str>) -> Result<Vec<GrowthEvent>> {
        self.ensure_bonds()?;
        let from_day = match from {
            Some(s) => Some(parse_day_key(s)?),
            None => None,
        };
        let to_day = match to {
            Some(s) => Some(parse_day_key(s)?),
            None => None,
        };
        let events = read_events(&self.index.conn)?;
        Ok(events
            .into_iter()
            .filter(|e| {
                from_day.as_ref().map(|d| &e.day >= d).unwrap_or(true)
                    && to_day.as_ref().map(|d| &e.day <= d).unwrap_or(true)
            })
            .collect())
    }

    /// Growth series per day plus current totals.
    pub fn growth(&mut self) -> Result<GrowthReport> {
        self.growth_range(None, None)
    }

    pub fn growth_range(&mut self, from: Option<&str>, to: Option<&str>) -> Result<GrowthReport> {
        self.ensure_bonds()?;
        let events = self.events(from, to)?;
        let mut days: BTreeMap<String, GrowthDay> = BTreeMap::new();
        let mut created_notes: HashSet<String> = HashSet::new();
        let mut edited_by_day: BTreeMap<String, HashSet<String>> = BTreeMap::new();
        let mut concepts_by_day: BTreeMap<String, HashSet<String>> = BTreeMap::new();
        for e in &events {
            let d = days.entry(e.day.clone()).or_insert_with(|| GrowthDay {
                date: e.day.clone(),
                notes_created: 0,
                notes_edited: 0,
                blocks_created: 0,
                words_added: 0,
                bonds_formed: 0,
                concepts_reached: 0,
            });
            match e.kind.as_str() {
                "note_created" => {
                    created_notes.insert(e.note_id.clone().unwrap_or_else(|| e.target_id.clone()));
                    d.notes_created += 1;
                }
                "note_edited" => {
                    if let Some(nid) = &e.note_id {
                        edited_by_day
                            .entry(e.day.clone())
                            .or_default()
                            .insert(nid.clone());
                    }
                }
                "block_created" => {
                    d.blocks_created += 1;
                    d.words_added += e
                        .meta
                        .get("words")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as usize;
                }
                "bond_formed" => d.bonds_formed += 1,
                "concept_reached" => {
                    let nid = e.note_id.clone().unwrap_or_else(|| e.target_id.clone());
                    concepts_by_day
                        .entry(e.day.clone())
                        .or_default()
                        .insert(nid);
                }
                _ => {}
            }
        }
        for (day, set) in &edited_by_day {
            if let Some(d) = days.get_mut(day) {
                d.notes_edited = set.len();
            }
        }
        for (day, set) in &concepts_by_day {
            if let Some(d) = days.get_mut(day) {
                d.concepts_reached = set.len();
            }
        }
        // Totals from current state.
        let notes: i64 = self
            .index
            .conn
            .query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let blocks: i64 = self
            .index
            .conn
            .query_row("SELECT COUNT(*) FROM block_texts", [], |r| r.get(0))?;
        let words = {
            let mut stmt = self.index.conn.prepare("SELECT text FROM block_texts")?;
            let texts = stmt.query_map([], |r| r.get::<_, String>(0))?;
            let mut words = 0usize;
            for t in texts {
                words += word_count(&t?);
            }
            words
        };
        let bonds = self.bonds()?;
        let clusters = self.clusters()?;
        let concept_notes: HashSet<String> = events
            .iter()
            .filter(|e| e.kind == "concept_reached")
            .map(|e| e.note_id.clone().unwrap_or_else(|| e.target_id.clone()))
            .collect();
        let totals = GrowthTotals {
            notes: notes.max(0) as usize,
            blocks: blocks.max(0) as usize,
            words,
            bonds: bonds.len(),
            clusters: clusters.len(),
            concepts: concept_notes.len(),
            notes_created: created_notes.len(),
            bonds_formed: events.iter().filter(|e| e.kind == "bond_formed").count(),
        };
        Ok(GrowthReport {
            from: from.map(|s| s.to_string()),
            to: to.map(|s| s.to_string()),
            days: days.into_values().collect(),
            totals,
        })
    }

    /// The vault as it was at the end of `date` (UTC): notes, blocks with
    /// their best-available text then, bonds, clusters and counts.
    pub fn vault_at(&mut self, date: &str) -> Result<VaultAtView> {
        let (at_ms, _day) = parse_as_of_ms(date)?;
        self.ensure_bonds()?;
        let tombstones: BTreeMap<String, crate::store::Tombstone> = std::fs::read_to_string(tombstones_path(self.root()))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let mut stmt = self.index.conn.prepare(
            "SELECT id, path, title, COALESCE(note_type, ''), created, updated_ms, tags FROM notes ORDER BY id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, String>(6)?,
            ))
        })?;
        let mut notes_at: Vec<NoteAtDate> = Vec::new();
        let mut blocks_at: Vec<BlockAtDate> = Vec::new();
        let mut warnings: Vec<String> = Vec::new();
        let mut concept_notes: HashSet<String> = HashSet::new();
        let mut block_created: HashMap<String, i64> = HashMap::new();
        let mut block_texts: HashMap<String, String> = HashMap::new();
        {
            let mut bstmt = self
                .index
                .conn
                .prepare("SELECT block_id, created_at, text FROM block_texts")?;
            let brows = bstmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            for r in brows {
                let (bid, ca, text) = r?;
                block_created.insert(bid.clone(), ca);
                block_texts.insert(bid, text);
            }
        }
        for r in rows {
            let (id, path, title, note_type_s, created_s, updated_ms, tags_s) = r?;
            let created_ms = parse_rfc3339_ms(&created_s).unwrap_or(0);
            if created_ms > at_ms {
                continue;
            }
            let deleted_later = tombstones
                .get(&id)
                .map(|t| t.deleted_at > at_ms)
                .unwrap_or(false);
            let deleted_before = tombstones
                .get(&id)
                .map(|t| t.deleted_at <= at_ms)
                .unwrap_or(false);
            if deleted_before {
                continue;
            }
            let note_type = if note_type_s.trim().is_empty() {
                None
            } else {
                Some(note_type_s.trim().to_string())
            };
            // Reconstruct blocks from the Loro doc.
            let mut note_block_count = 0usize;
            let mut note_words = 0usize;
            let mut state = note_type.clone().unwrap_or_else(|| "permanent".to_string());
            match self.load_doc(&id) {
                Ok(doc) => {
                    let meta = doc.meta()?;
                    state = state_at(meta.note_type.as_deref(), &meta.extra, at_ms);
                    let created_concept = concept_reached_times(
                        meta.note_type.as_deref(),
                        &meta.extra,
                        meta.updated_ms,
                    );
                    if created_concept.iter().any(|(t, _)| *t <= at_ms) {
                        concept_notes.insert(id.clone());
                    }
                    let blocks_meta = doc.blocks();
                    let choices = doc.choices();
                    let order = doc.order();
                    let moments = doc.moments();
                    let mut latest_by_take: HashMap<String, i64> = HashMap::new();
                    for m in &moments {
                        if m.created_at <= at_ms {
                            let e = latest_by_take.entry(m.take_id.clone()).or_insert(m.created_at);
                            if m.created_at >= *e {
                                *e = m.created_at;
                            }
                        }
                    }
                    for block_id in &order {
                        let Some(bm) = blocks_meta.get(block_id) else {
                            continue;
                        };
                        if bm.created_at > at_ms {
                            continue;
                        }
                        let chosen = choices
                            .get(block_id)
                            .cloned()
                            .unwrap_or_else(|| bm.default_take.clone());
                        // Latest moment among this block's takes at/before date.
                        // If the block was last edited at/before the date, its
                        // current text is the state then; otherwise fall back to
                        // the newest saved moment at/before the date.
                        let (text, source) = if bm.updated_at <= at_ms {
                            (
                                doc.take_text(&chosen).unwrap_or_default(),
                                "current".to_string(),
                            )
                        } else {
                            let best_moment = moments
                                .iter()
                                .filter(|m| {
                                    m.created_at <= at_ms
                                        && bm.takes.iter().any(|t| t.id == m.take_id)
                                })
                                .max_by_key(|m| m.created_at);
                            match best_moment {
                                Some(m) => (m.text.clone(), "moment".to_string()),
                                None => (
                                    doc.take_text(&chosen).unwrap_or_default(),
                                    "current".to_string(),
                                ),
                            }
                        };
                        note_block_count += 1;
                        note_words += word_count(&text);
                        blocks_at.push(BlockAtDate {
                            block_id: block_id.clone(),
                            note_id: id.clone(),
                            text,
                            kind: bm.kind.as_str().to_string(),
                            created_at: bm.created_at,
                            updated_at: bm.updated_at,
                            text_source: source,
                        });
                    }
                }
                Err(_) => {
                    warnings.push(format!("note {id} existed at {date} but its document is gone"));
                }
            }
            let _ = tags_s;
            notes_at.push(NoteAtDate {
                id,
                title,
                path,
                note_type,
                state,
                created_ms,
                updated_ms,
                block_count: note_block_count,
                word_count: note_words,
                deleted_later,
            });
        }
        // Bonds formed at/before the date.
        let mut bstmt = self.index.conn.prepare(
            "SELECT id, from_block_id, to_block_id, from_note_id, to_note_id, kind, score, confidence,
                    evidence_json, formed_at, cross_note
             FROM bonds WHERE formed_at <= ?1 ORDER BY score DESC, id ASC",
        )?;
        let brows = bstmt.query_map(params![at_ms], |row| {
            let kind_s: String = row.get(5)?;
            let evidence_json: String = row.get(8)?;
            Ok(Bond {
                id: row.get(0)?,
                from_block_id: row.get(1)?,
                to_block_id: row.get(2)?,
                from_note_id: row.get(3)?,
                to_note_id: row.get(4)?,
                kind: crate::bonds::BondKind::parse(&kind_s)
                    .unwrap_or(crate::bonds::BondKind::Similar),
                score: row.get(6)?,
                confidence: row.get(7)?,
                evidence: serde_json::from_str(&evidence_json).unwrap_or(crate::bonds::BondEvidence {
                    shared_tokens: vec![],
                    shared_phrases: vec![],
                    tfidf_cosine: 0.0,
                    jaccard: 0.0,
                    phrase_overlap: 0.0,
                    embedding_similarity: None,
                    provider: "unknown".into(),
                    explanation: String::new(),
                }),
                formed_at: row.get(9)?,
                cross_note: row.get::<_, i64>(10)? != 0,
            })
        })?;
        let mut bonds_at = Vec::new();
        for r in brows {
            bonds_at.push(r?);
        }
        let clusters = detect_clusters(&bonds_at, &block_created, &block_texts);
        let words: usize = blocks_at.iter().map(|b| word_count(&b.text)).sum();
        let counts = VaultCounts {
            notes: notes_at.len(),
            blocks: blocks_at.len(),
            words,
            bonds: bonds_at.len(),
            clusters: clusters.len(),
            concepts: concept_notes.len(),
        };
        Ok(VaultAtView {
            date: date.to_string(),
            at_ms,
            counts,
            notes: notes_at,
            blocks: blocks_at,
            bonds: bonds_at,
            clusters,
            warnings,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dates_as_end_of_day_utc() {
        let (ms, day) = parse_as_of_ms("2026-12-30").unwrap();
        assert_eq!(day, "2026-12-30");
        assert_eq!(day_key(ms), "2026-12-30");
        assert_eq!(ms, 1798675199999);
        assert!(parse_as_of_ms("not a date").is_err());
    }

    #[test]
    fn concept_reached_reads_state_history_then_type() {
        let mut extra = BTreeMap::new();
        extra.insert(
            "state_history".into(),
            serde_json::json!([
                {"from": "developing", "to": "permanent", "at": 1000},
                {"from": "permanent", "to": "evergreen", "at": 2000}
            ]),
        );
        let times = concept_reached_times(Some("evergreen"), &extra, 5000);
        assert_eq!(times, vec![(1000, "permanent".into()), (2000, "evergreen".into())]);
        let empty = BTreeMap::new();
        assert!(concept_reached_times(Some("fleeting"), &empty, 5000).is_empty());
        assert_eq!(
            concept_reached_times(Some("concept"), &empty, 5000),
            vec![(5000, "concept".into())]
        );
    }

    #[test]
    fn state_at_uses_history() {
        let mut extra = BTreeMap::new();
        extra.insert(
            "state_history".into(),
            serde_json::json!([{"from": "developing", "to": "permanent", "at": 1000}]),
        );
        assert_eq!(state_at(Some("permanent"), &extra, 500), "permanent");
        assert_eq!(state_at(Some("permanent"), &extra, 1500), "permanent");
        let mut e2 = BTreeMap::new();
        e2.insert(
            "state_history".into(),
            serde_json::json!([
                {"from": "developing", "to": "permanent", "at": 1000},
                {"from": "permanent", "to": "evergreen", "at": 2000}
            ]),
        );
        assert_eq!(state_at(Some("evergreen"), &e2, 1500), "permanent");
        assert_eq!(state_at(Some("evergreen"), &e2, 2500), "evergreen");
        assert_eq!(state_at(None, &BTreeMap::new(), 0), "permanent");
    }
}
