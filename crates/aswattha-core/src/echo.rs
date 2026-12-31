//! Echo — suggestions learned only from your own writing (framework §10).
//!
//! Every block you wrote (source notes excluded by default) feeds a local
//! n-gram index (orders 1–5 plus unigrams) and a phrase table in the derived
//! SQLite index. `echo_suggest` takes the text before the cursor and returns
//! ranked next-word / next-phrase / word-completion suggestions using
//! interpolated backoff, recency, phrase-completion bonus, acceptance
//! learning and diversity. Nothing comes from an external model or network.

use std::collections::HashMap;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::index::{IndexedNote, IndexedBlockText};
use crate::tokenize::{tokenize, TokenKind};
use crate::ulid::now_ms;
use crate::vault::Vault;

/// Options for an Echo query.
#[derive(Debug, Clone)]
pub struct EchoOptions {
    pub limit: usize,
    /// Include blocks from `source` notes in the suggestions.
    pub include_sources: bool,
    /// Normalised words/phrases to down-rank (e.g. the last accepted one).
    pub exclude: Vec<String>,
}

impl Default for EchoOptions {
    fn default() -> Self {
        Self {
            limit: 9,
            include_sources: false,
            exclude: Vec::new(),
        }
    }
}

/// One ranked Echo suggestion.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EchoSuggestion {
    /// Full word or phrase (surface form from your corpus).
    pub text: String,
    /// Text to insert at the cursor (the remainder after the current partial
    /// word; equals `text` when no partial word is being completed).
    pub insert: String,
    /// `"word"` or `"phrase"`.
    pub kind: String,
    pub score: f64,
    pub count: usize,
    /// True when the suggestion replaces the partial word under the cursor.
    pub replaces_partial: bool,
}

/// Echo corpus statistics (for the cold-start hint: "Echo is learning your
/// voice — 412 words so far").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EchoStats {
    pub notes: usize,
    pub blocks: usize,
    pub words: usize,
    pub phrases: usize,
    pub ngrams: usize,
    pub source_blocks: usize,
}

// ----- indexing ---------------------------------------------------------

pub(crate) fn clear_note_echo(conn: &Connection, note_id: &str) -> Result<()> {
    conn.execute("DELETE FROM echo_ngrams WHERE note_id = ?1", params![note_id])?;
    conn.execute("DELETE FROM echo_phrases WHERE note_id = ?1", params![note_id])?;
    Ok(())
}

fn is_source_note(note: &IndexedNote) -> bool {
    if note.note_type.as_deref() == Some("source") {
        return true;
    }
    note.tags.iter().any(|t| t.eq_ignore_ascii_case("source"))
}

/// Split a block's tokens into sentence-like word sequences.
fn word_sequences(text: &str) -> Vec<Vec<(String, String)>> {
    let mut out: Vec<Vec<(String, String)>> = Vec::new();
    let mut cur: Vec<(String, String)> = Vec::new();
    for t in tokenize(text) {
        match t.kind {
            TokenKind::Word => cur.push((t.norm, t.text)),
            TokenKind::Number => cur.push((t.norm, t.text)),
            TokenKind::Punctuation => {
                if matches!(t.text.as_str(), "." | "!" | "?" | "…" | "。" | "！" | "？" | ":" | ";")
                    && !cur.is_empty()
                {
                    out.push(std::mem::take(&mut cur));
                }
            }
            TokenKind::Code | TokenKind::Link | TokenKind::Tag => {}
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

pub(crate) fn store_note_echo(conn: &Connection, note: &IndexedNote) -> Result<()> {
    clear_note_echo(conn, &note.id)?;
    let is_source = is_source_note(note);
    // Aggregate per note in memory before inserting.
    let mut ng: HashMap<(i64, String, String), (String, i64, i64)> = HashMap::new();
    let mut ph: HashMap<String, (String, i64, i64, i64)> = HashMap::new();
    for b in &note.block_texts {
        let last_seen = if b.updated_at > 0 { b.updated_at } else { note.updated_ms };
        for seq in word_sequences(&b.text) {
            let len = seq.len();
            if len == 0 {
                continue;
            }
            for i in 0..len {
                let (norm, surface) = &seq[i];
                let e = ng.entry((0, String::new(), norm.clone())).or_insert_with(|| {
                    (surface.clone(), 0, last_seen)
                });
                e.1 += 1;
                e.2 = e.2.max(last_seen);
                let max_n = 5.min(i);
                for n in 1..=max_n {
                    let key = seq[i - n..i]
                        .iter()
                        .map(|(n, _)| n.as_str())
                        .collect::<Vec<_>>()
                        .join(" ");
                    let e = ng
                        .entry((n as i64, key, norm.clone()))
                        .or_insert_with(|| (surface.clone(), 0, last_seen));
                    e.1 += 1;
                    e.2 = e.2.max(last_seen);
                }
            }
            for wlen in 2..=5.min(len) {
                for i in 0..=(len - wlen) {
                    let phrase_norm = seq[i..i + wlen]
                        .iter()
                        .map(|(n, _)| n.as_str())
                        .collect::<Vec<_>>()
                        .join(" ");
                    let surface = seq[i..i + wlen]
                        .iter()
                        .map(|(_, s)| s.as_str())
                        .collect::<Vec<_>>()
                        .join(" ");
                    let e = ph
                        .entry(phrase_norm)
                        .or_insert_with(|| (surface, wlen as i64, 0, last_seen));
                    e.2 += 1;
                    e.3 = e.3.max(last_seen);
                }
            }
        }
    }
    for ((n, key, next_norm), (next, count, last_seen)) in ng {
        conn.execute(
            "INSERT INTO echo_ngrams (note_id, n, key, next_norm, next, is_source, count, last_seen_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                note.id,
                n,
                key,
                next_norm,
                next,
                if is_source { 1i64 } else { 0i64 },
                count,
                last_seen
            ],
        )?;
    }
    for (phrase_norm, (surface, words, count, last_seen)) in ph {
        conn.execute(
            "INSERT INTO echo_phrases (note_id, phrase_norm, surface, words, is_source, count, last_seen_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                note.id,
                phrase_norm,
                surface,
                words,
                if is_source { 1i64 } else { 0i64 },
                count,
                last_seen
            ],
        )?;
    }
    Ok(())
}

/// Rebuild the Echo tables from the indexed block texts (derived; useful
/// after toggling options or for older indexes).
pub fn rebuild_echo(conn: &Connection) -> Result<usize> {
    conn.execute("DELETE FROM echo_ngrams", [])?;
    conn.execute("DELETE FROM echo_phrases", [])?;
    let mut notes: HashMap<String, (String, i64, bool)> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, COALESCE(note_type, ''), updated_ms, tags FROM notes",
        )?;
        let rows = stmt.query_map([], |row| {
            let tags_json: String = row.get(3)?;
            let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
            let is_source = row.get::<_, String>(1)? == "source"
                || tags.iter().any(|t| t.eq_ignore_ascii_case("source"));
            Ok((row.get::<_, String>(0)?, (row.get::<_, String>(1)?, row.get::<_, i64>(2)?, is_source)))
        })?;
        for r in rows {
            let (id, v) = r?;
            notes.insert(id, v);
        }
    }
    let mut per_note: HashMap<String, Vec<IndexedBlockText>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT note_id, block_id, take_id, text, kind, created_at, updated_at
             FROM block_texts ORDER BY note_id, block_id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                IndexedBlockText {
                    block_id: row.get(1)?,
                    take_id: row.get(2)?,
                    text: row.get(3)?,
                    kind: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                },
            ))
        })?;
        for r in rows {
            let (note_id, b) = r?;
            per_note.entry(note_id).or_default().push(b);
        }
    }
    let mut count = 0usize;
    for (note_id, blocks) in per_note {
        let (note_type, updated_ms, is_source) = notes
            .get(&note_id)
            .cloned()
            .unwrap_or_else(|| (String::new(), 0, false));
        let indexed = IndexedNote {
            id: note_id.clone(),
            path: String::new(),
            title: String::new(),
            body: String::new(),
            tags: if is_source { vec!["source".into()] } else { vec![] },
            inline_tags: vec![],
            aliases: vec![],
            note_type: if note_type.is_empty() { None } else { Some(note_type) },
            created: String::new(),
            updated: String::new(),
            created_ms: 0,
            updated_ms,
            extra: Default::default(),
            moment_ms: vec![],
            note_moment_ms: vec![],
            content_hash: String::new(),
            links: vec![],
            blocks: vec![],
            tokens: vec![],
            block_texts: blocks,
        };
        store_note_echo(conn, &indexed)?;
        count += 1;
    }
    Ok(count)
}

// ----- querying ---------------------------------------------------------

#[derive(Debug, Clone)]
struct NextRow {
    next_norm: String,
    next: String,
    count: i64,
    last_seen_ms: i64,
}

fn query_next(
    conn: &Connection,
    n: usize,
    key: &str,
    prefix: Option<&str>,
    include_sources: bool,
) -> Result<Vec<NextRow>> {
    let sql = if prefix.is_some() {
        "SELECT next_norm, next, SUM(count) AS c, MAX(last_seen_ms) AS ls
         FROM echo_ngrams
         WHERE n = ?1 AND key = ?2 AND next_norm LIKE ?3 AND (is_source = 0 OR ?4 = 1)
         GROUP BY next_norm, next
         ORDER BY c DESC
         LIMIT 200"
    } else {
        "SELECT next_norm, next, SUM(count) AS c, MAX(last_seen_ms) AS ls
         FROM echo_ngrams
         WHERE n = ?1 AND key = ?2 AND (is_source = 0 OR ?3 = 1)
         GROUP BY next_norm, next
         ORDER BY c DESC
         LIMIT 200"
    };
    let mut rows: Vec<(String, String, i64, i64)> = Vec::new();
    if let Some(p) = prefix {
        let like = format!("{}%", escape_like(p));
        let mut stmt = conn.prepare(sql)?;
        let mapped = stmt.query_map(
            params![n as i64, key, like, if include_sources { 1i64 } else { 0i64 }],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )?;
        for r in mapped {
            rows.push(r?);
        }
    } else {
        let mut stmt = conn.prepare(sql)?;
        let mapped = stmt.query_map(
            params![n as i64, key, if include_sources { 1i64 } else { 0i64 }],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )?;
        for r in mapped {
            rows.push(r?);
        }
    }
    // Merge rows that differ only in surface casing.
    let mut merged: HashMap<String, NextRow> = HashMap::new();
    for (norm, surface, count, last) in rows {
        let e = merged.entry(norm.clone()).or_insert_with(|| NextRow {
            next_norm: norm.clone(),
            next: surface.clone(),
            count: 0,
            last_seen_ms: last,
        });
        e.count += count;
        e.last_seen_ms = e.last_seen_ms.max(last);
        if surface != e.next && count > 0 {
            // Prefer the surface seen most often; tie-break deterministically.
            if surface.to_lowercase() == e.next.to_lowercase() && surface < e.next {
                e.next = surface;
            }
        }
    }
    let mut out: Vec<NextRow> = merged.into_values().collect();
    out.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| b.last_seen_ms.cmp(&a.last_seen_ms))
            .then_with(|| a.next_norm.cmp(&b.next_norm))
    });
    Ok(out)
}

fn query_phrases(
    conn: &Connection,
    like_prefix: &str,
    include_sources: bool,
) -> Result<Vec<(String, String, i64, i64)>> {
    let like = format!("{}%", escape_like(like_prefix));
    let mut stmt = conn.prepare(
        "SELECT phrase_norm, surface, SUM(count) AS c, MAX(last_seen_ms) AS ls
         FROM echo_phrases
         WHERE phrase_norm LIKE ?1 AND (is_source = 0 OR ?2 = 1)
         GROUP BY phrase_norm, surface
         ORDER BY c DESC
         LIMIT 100",
    )?;
    let mapped = stmt.query_map(
        params![like, if include_sources { 1i64 } else { 0i64 }],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        },
    )?;
    let mut rows = Vec::new();
    for r in mapped {
        rows.push(r?);
    }
    Ok(rows)
}

fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn events_map(conn: &Connection) -> Result<HashMap<String, (i64, i64)>> {
    let mut stmt = conn.prepare("SELECT suggestion_norm, accepted, rejected FROM echo_events")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            (row.get::<_, i64>(1)?, row.get::<_, i64>(2)?),
        ))
    })?;
    let mut out = HashMap::new();
    for r in rows {
        let (k, v) = r?;
        out.insert(k, v);
    }
    Ok(out)
}

fn recency_factor(last_seen_ms: i64, now: i64) -> f64 {
    let age_days = ((now - last_seen_ms).max(0) as f64) / 86_400_000.0;
    1.0 + 0.25 * (-age_days / 14.0).exp()
}

fn acceptance_factor(events: &HashMap<String, (i64, i64)>, norm: &str) -> f64 {
    let (acc, rej) = events.get(norm).copied().unwrap_or((0, 0));
    (1.0 + 0.15 * acc as f64 - 0.25 * rej as f64).clamp(0.1, 2.5)
}

/// Context parsed from the text before the cursor.
struct CursorContext {
    base: Vec<String>,
    partial: String,
    partial_surface: String,
}

fn parse_context(context: &str) -> CursorContext {
    let tokens = tokenize(context);
    let mut words: Vec<(String, String)> = Vec::new();
    for t in &tokens {
        match t.kind {
            TokenKind::Word => words.push((t.norm.clone(), t.text.clone())),
            TokenKind::Number => words.push((t.norm.clone(), t.text.clone())),
            TokenKind::Punctuation => {
                if matches!(t.text.as_str(), "." | "!" | "?" | "…" | "。" | "！" | "？" | ":" | ";") {
                    words.clear();
                }
            }
            _ => {}
        }
    }
    let ends_alnum = context
        .chars()
        .last()
        .map(|c| c.is_alphanumeric())
        .unwrap_or(false);
    let mut base: Vec<String> = words.iter().map(|(n, _)| n.clone()).collect();
    let mut partial = String::new();
    let mut partial_surface = String::new();
    if ends_alnum {
        if let Some((n, s)) = words.pop() {
            partial = n;
            partial_surface = s;
            base = words.iter().map(|(n, _)| n.clone()).collect();
        }
    }
    if base.len() > 5 {
        base = base[base.len() - 5..].to_vec();
    }
    CursorContext {
        base,
        partial,
        partial_surface,
    }
}

#[derive(Debug, Clone)]
struct Candidate {
    norm: String,
    surface: String,
    kind: &'static str,
    score: f64,
    count: i64,
    last_seen_ms: i64,
}

fn context_key(base: &[String], k: usize) -> String {
    if k == 0 {
        return String::new();
    }
    let start = base.len().saturating_sub(k);
    base[start..].join(" ")
}

/// Rank Echo suggestions for the text before the cursor.
pub fn suggest_with(
    conn: &Connection,
    context: &str,
    opts: &EchoOptions,
) -> Result<Vec<EchoSuggestion>> {
    let ctx = parse_context(context);
    let now = now_ms();
    let events = events_map(conn)?;
    let exclude: Vec<String> = opts.exclude.iter().map(|s| s.to_lowercase()).collect();
    let is_excluded = |norm: &str| exclude.iter().any(|e| e == norm || norm.starts_with(e));
    let limit = opts.limit.max(1);
    let mut cands: Vec<Candidate> = Vec::new();

    if ctx.partial.is_empty() {
        // --- next word / next phrase ---------------------------------
        let max_k = ctx.base.len().min(5);
        // Gather context rows once per k (no prefix filter).
        let mut per_k: Vec<(usize, Vec<NextRow>, i64)> = Vec::new();
        for k in 0..=max_k {
            let key = context_key(&ctx.base, k);
            let rows = query_next(conn, k, &key, None, opts.include_sources)?;
            let total: i64 = rows.iter().map(|r| r.count).sum();
            if total > 0 {
                per_k.push((k, rows, total));
            }
        }
        // Accumulate interpolated scores per candidate.
        let mut acc: HashMap<String, Candidate> = HashMap::new();
        for (k, rows, total) in &per_k {
            let weight = if *k == 0 {
                0.06
            } else {
                0.85 * 0.35_f64.powi((max_k - *k) as i32)
            };
            for r in rows {
                let p = r.count as f64 / *total as f64;
                let e = acc.entry(r.next_norm.clone()).or_insert_with(|| Candidate {
                    norm: r.next_norm.clone(),
                    surface: r.next.clone(),
                    kind: "word",
                    score: 0.0,
                    count: 0,
                    last_seen_ms: r.last_seen_ms,
                });
                e.score += weight * p;
                e.count += r.count;
                e.last_seen_ms = e.last_seen_ms.max(r.last_seen_ms);
            }
        }
        let mut words: Vec<Candidate> = acc
            .into_values()
            .map(|mut c| {
                c.score *= recency_factor(c.last_seen_ms, now);
                c.score *= acceptance_factor(&events, &c.norm);
                if is_excluded(&c.norm) {
                    c.score *= 0.15;
                }
                c
            })
            .collect();
        words.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.count.cmp(&a.count))
                .then_with(|| a.norm.cmp(&b.norm))
        });
        // Phrase extension for the strongest next-word candidates.
        for w in words.iter().take(10) {
            let mut cur = ctx.base.clone();
            cur.push(w.norm.clone());
            let mut phrase_words = vec![w.norm.clone()];
            let mut surface_parts = vec![w.surface.clone()];
            let mut phrase_score = w.score;
            let mut phrase_count = w.count;
            let mut extended = false;
            for _ in 0..3 {
                let k = cur.len().min(5);
                let key = context_key(&cur, k);
                let rows = query_next(conn, k, &key, None, opts.include_sources)?;
                let total: i64 = rows.iter().map(|r| r.count).sum();
                if total == 0 {
                    break;
                }
                let best = rows
                    .iter()
                    .filter(|r| !is_excluded(&r.next_norm))
                    .max_by(|a, b| {
                        a.count
                            .cmp(&b.count)
                            .then_with(|| b.last_seen_ms.cmp(&a.last_seen_ms))
                    });
                let Some(best) = best else { break };
                let p = best.count as f64 / total as f64;
                if best.count < 2 || p < 0.35 {
                    break;
                }
                cur.push(best.next_norm.clone());
                phrase_words.push(best.next_norm.clone());
                surface_parts.push(best.next.clone());
                phrase_score *= 0.75 + 0.25 * p;
                phrase_count = phrase_count.min(best.count);
                extended = true;
            }
            if extended {
                let phrase_norm = phrase_words.join(" ");
                phrase_score *= 1.08 * acceptance_factor(&events, &phrase_norm);
                if is_excluded(&phrase_norm) {
                    phrase_score *= 0.15;
                }
                cands.push(Candidate {
                    norm: phrase_norm,
                    surface: surface_parts.join(" "),
                    kind: "phrase",
                    score: phrase_score,
                    count: phrase_count,
                    last_seen_ms: w.last_seen_ms,
                });
            } else {
                cands.push(Candidate {
                    norm: w.norm.clone(),
                    surface: w.surface.clone(),
                    kind: "word",
                    score: w.score,
                    count: w.count,
                    last_seen_ms: w.last_seen_ms,
                });
            }
        }
    } else {
        // --- word / phrase completion ---------------------------------
        let max_k = ctx.base.len().min(5);
        let mut acc: HashMap<String, Candidate> = HashMap::new();
        // Context-conditioned next words starting with the partial.
        for k in 0..=max_k {
            let key = context_key(&ctx.base, k);
            let rows = query_next(conn, k, &key, Some(&ctx.partial), opts.include_sources)?;
            let all_rows = query_next(conn, k, &key, None, opts.include_sources)?;
            let total: i64 = all_rows.iter().map(|r| r.count).sum();
            if total == 0 {
                continue;
            }
            let weight = if k == 0 {
                0.3
            } else {
                1.0 * 0.45_f64.powi((max_k - k) as i32) + 0.1
            };
            for r in rows {
                let p = r.count as f64 / total as f64;
                let e = acc.entry(r.next_norm.clone()).or_insert_with(|| Candidate {
                    norm: r.next_norm.clone(),
                    surface: r.next.clone(),
                    kind: "word",
                    score: 0.0,
                    count: 0,
                    last_seen_ms: r.last_seen_ms,
                });
                e.score += weight * p;
                e.count += r.count;
                e.last_seen_ms = e.last_seen_ms.max(r.last_seen_ms);
            }
        }
        for mut c in acc.into_values() {
            c.score *= recency_factor(c.last_seen_ms, now);
            c.score *= acceptance_factor(&events, &c.norm);
            if is_excluded(&c.norm) {
                c.score *= 0.15;
            }
            cands.push(c);
        }
        // Phrase completions: phrases starting with the partial, and phrases
        // continuing the current context then the partial.
        let mut phrase_hits: HashMap<String, (String, i64, i64, f64)> = HashMap::new();
        for (norm, surface, count, last) in
            query_phrases(conn, &ctx.partial, opts.include_sources)?
        {
            let e = phrase_hits
                .entry(norm.clone())
                .or_insert_with(|| (surface.clone(), 0, last, 1.0));
            e.1 += count;
            e.2 = e.2.max(last);
        }
        for k in 1..=max_k {
            let key = context_key(&ctx.base, k);
            let pref = format!("{} {}", key, ctx.partial);
            for (norm, surface, count, last) in
                query_phrases(conn, &pref, opts.include_sources)?
            {
                let e = phrase_hits
                    .entry(norm.clone())
                    .or_insert_with(|| (surface.clone(), 0, last, 1.6));
                e.1 += count;
                e.2 = e.2.max(last);
                e.3 = e.3.max(1.6);
            }
        }
        let phrase_total: f64 = phrase_hits.values().map(|v| v.1 as f64).sum::<f64>().max(1.0);
        for (norm, (surface, count, last, boost)) in phrase_hits {
            let words = norm.split(' ').count();
            if words < 2 {
                continue;
            }
            let freq = (count as f64 / phrase_total).sqrt();
            let mut score = (0.25 + freq) * boost * recency_factor(last, now);
            score *= acceptance_factor(&events, &norm);
            if is_excluded(&norm) {
                score *= 0.15;
            }
            cands.push(Candidate {
                norm,
                surface,
                kind: "phrase",
                score: score * 1.15,
                count,
                last_seen_ms: last,
            });
        }
    }

    // Merge duplicates by lowercased surface, keep highest score.
    let mut merged: HashMap<String, Candidate> = HashMap::new();
    for c in cands {
        let key = c.surface.to_lowercase();
        match merged.get(&key) {
            Some(existing) if existing.score >= c.score => {}
            _ => {
                merged.insert(key, c);
            }
        }
    }
    let mut out: Vec<Candidate> = merged.into_values().collect();
    out.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.count.cmp(&a.count))
            .then_with(|| a.surface.to_lowercase().cmp(&b.surface.to_lowercase()))
    });
    out.truncate(limit);
    let partial_lower = ctx.partial.to_lowercase();
    let partial_chars = ctx.partial_surface.chars().count();
    let result: Vec<EchoSuggestion> = out
        .into_iter()
        .map(|c| {
            let replaces_partial = !ctx.partial.is_empty();
            let insert = if replaces_partial {
                let lower = c.surface.to_lowercase();
                if lower.starts_with(&partial_lower) {
                    c.surface
                        .char_indices()
                        .nth(partial_chars)
                        .map(|(idx, _)| c.surface[idx..].to_string())
                        .unwrap_or_default()
                } else {
                    c.surface.clone()
                }
            } else {
                c.surface.clone()
            };
            EchoSuggestion {
                text: c.surface,
                insert,
                kind: c.kind.to_string(),
                score: (c.score * 1000.0).round() / 1000.0,
                count: c.count.max(0) as usize,
                replaces_partial,
            }
        })
        .collect();
    Ok(result)
}

impl Vault {
    /// Suggestions for the text before the cursor (default options, 9 max).
    pub fn echo_suggest(&self, context: &str, limit: usize) -> Result<Vec<EchoSuggestion>> {
        self.echo_suggest_with(
            context,
            &EchoOptions {
                limit,
                ..EchoOptions::default()
            },
        )
    }

    pub fn echo_suggest_with(
        &self,
        context: &str,
        opts: &EchoOptions,
    ) -> Result<Vec<EchoSuggestion>> {
        suggest_with(&self.index.conn, context, opts)
    }

    /// Record that a suggestion was accepted (nudges future ranking).
    pub fn echo_accept(&self, suggestion: &str) -> Result<()> {
        self.record_echo_event(suggestion, true)?;
        Ok(())
    }

    /// Record that a suggestion was rejected/dismissed (decays it).
    pub fn echo_reject(&self, suggestion: &str) -> Result<()> {
        self.record_echo_event(suggestion, false)?;
        Ok(())
    }

    fn record_echo_event(&self, suggestion: &str, accepted: bool) -> Result<()> {
        let norm = suggestion.trim().to_lowercase();
        if norm.is_empty() {
            return Ok(());
        }
        let now = now_ms();
        self.index.conn.execute(
            "INSERT INTO echo_events (suggestion_norm, text, accepted, rejected, last_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(suggestion_norm) DO UPDATE SET
               text = excluded.text,
               accepted = accepted + excluded.accepted,
               rejected = rejected + excluded.rejected,
               last_ms = excluded.last_ms",
            params![
                norm,
                suggestion.trim(),
                if accepted { 1i64 } else { 0i64 },
                if accepted { 0i64 } else { 1i64 },
                now
            ],
        )?;
        Ok(())
    }

    /// Corpus statistics for the cold-start hint.
    pub fn echo_stats(&self) -> Result<EchoStats> {
        let conn = &self.index.conn;
        let notes: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT note_id) FROM echo_ngrams WHERE n = 0 AND is_source = 0",
            [],
            |r| r.get(0),
        )?;
        let words: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT next_norm) FROM echo_ngrams WHERE n = 0 AND is_source = 0",
            [],
            |r| r.get(0),
        )?;
        let source_blocks: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT block_id) FROM block_texts WHERE note_id IN (SELECT id FROM notes WHERE note_type = 'source')",
            [],
            |r| r.get(0),
        )?;
        let blocks: i64 = conn.query_row("SELECT COUNT(*) FROM block_texts", [], |r| r.get(0))?;
        let phrases: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT phrase_norm) FROM echo_phrases WHERE is_source = 0",
            [],
            |r| r.get(0),
        )?;
        let ngrams: i64 = conn.query_row("SELECT COUNT(*) FROM echo_ngrams", [], |r| r.get(0))?;
        Ok(EchoStats {
            notes: notes.max(0) as usize,
            blocks: blocks.max(0) as usize,
            words: words.max(0) as usize,
            phrases: phrases.max(0) as usize,
            ngrams: ngrams.max(0) as usize,
            source_blocks: source_blocks.max(0) as usize,
        })
    }

    /// Rebuild the Echo n-gram/phrase tables from the indexed block texts.
    pub fn rebuild_echo(&mut self) -> Result<usize> {
        rebuild_echo(&self.index.conn)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cursor_context_with_partial_and_sentence_reset() {
        let c = parse_context("the careful gard");
        assert_eq!(c.base, vec!["the", "careful"]);
        assert_eq!(c.partial, "gard");
        let c2 = parse_context("the careful gardener ");
        assert_eq!(c2.base, vec!["the", "careful", "gardener"]);
        assert_eq!(c2.partial, "");
        let c3 = parse_context("First sentence. Second");
        assert_eq!(c3.base, Vec::<String>::new());
        assert_eq!(c3.partial, "second");
    }

    #[test]
    fn word_sequences_split_on_sentence_punctuation() {
        let seqs = word_sequences("Cells convert fuel. They store energy!");
        assert_eq!(seqs.len(), 2);
        assert_eq!(seqs[0].len(), 3);
        assert_eq!(seqs[1].len(), 3);
    }
}
