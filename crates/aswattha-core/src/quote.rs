//! W64 — quote the source, then write your synthesis.
//!
//! The quote is a thought form of its own: a block whose kind is `Quote`
//! carries a borrowed passage (its text), the source it was taken from (a
//! `SourceRef` on the block), and the writer's own synthesis in a separate
//! field. The two halves are never merged.
//!
//! This module also holds the word-for-word guard: it detects when text typed
//! in a stream closely matches a passage held in the vault's sources or their
//! transcripts (an n-gram run of at least `min_words` words) and names the
//! source so the stream can offer to quote it instead.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::history;
use crate::model::{BlockKind, MomentKind, SourceRef};
use crate::sources::{load_sources, load_transcript, SourceKind};
use crate::ulid::now_ms;
use crate::vault::Vault;

/// How many words in a row must match before the guard speaks up.
pub const DEFAULT_MIN_WORDS: usize = 8;

/// A passage in a source (or its transcript) that a typed block repeats.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuoteMatch {
    pub source_id: String,
    pub source_title: String,
    #[serde(default)]
    pub source_author: Option<String>,
    pub source_kind: SourceKind,
    /// The source block (or transcript segment id) holding the passage.
    pub block_id: String,
    pub matched_words: usize,
    /// The passage as it reads in the source.
    pub passage: String,
    /// Byte range of the passage inside the source block's text.
    pub char_start: usize,
    pub char_end: usize,
    #[serde(default)]
    pub start_ms: Option<u64>,
    #[serde(default)]
    pub end_ms: Option<u64>,
    /// Reader-facing locator ("p. 14", "14:32") — filled when known.
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub locator_label: String,
}

/// A new quote thought inserted into a stream.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewQuote {
    pub text: String,
    #[serde(default)]
    pub source: Option<SourceRef>,
    #[serde(default)]
    pub synthesis: Option<String>,
    /// Insert after this block (as the next sibling); default is the end of
    /// the stream.
    #[serde(default)]
    pub after: Option<String>,
}

// ----- the guard -------------------------------------------------------------

struct Tok {
    lc: String,
    start: usize,
    end: usize,
}

fn tokenize(text: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    for (i, ch) in text.char_indices() {
        if ch.is_alphanumeric() {
            if start.is_none() {
                start = Some(i);
            }
        } else if let Some(s) = start.take() {
            out.push(Tok {
                lc: text[s..i].to_lowercase(),
                start: s,
                end: i,
            });
        }
    }
    if let Some(s) = start {
        out.push(Tok {
            lc: text[s..].to_lowercase(),
            start: s,
            end: text.len(),
        });
    }
    out
}

struct DocIndex {
    source_idx: usize,
    block_id: String,
    text: String,
    toks: Vec<Tok>,
    grams: HashMap<String, Vec<u32>>,
    start_ms: Option<u64>,
    end_ms: Option<u64>,
}

struct SourceIndex {
    signature: String,
    sources: Vec<crate::sources::Source>,
    docs: Vec<DocIndex>,
}

const GRAM: usize = DEFAULT_MIN_WORDS;

fn gram_key(toks: &[Tok], at: usize, n: usize) -> String {
    let mut key = String::new();
    for (i, t) in toks[at..at + n].iter().enumerate() {
        if i > 0 {
            key.push('\u{1}');
        }
        key.push_str(&t.lc);
    }
    key
}

fn index_doc(source_idx: usize, block_id: String, text: String, start_ms: Option<u64>, end_ms: Option<u64>) -> DocIndex {
    let toks = tokenize(&text);
    let mut grams: HashMap<String, Vec<u32>> = HashMap::new();
    if toks.len() >= GRAM {
        for at in 0..=toks.len() - GRAM {
            grams.entry(gram_key(&toks, at, GRAM)).or_default().push(at as u32);
        }
    }
    DocIndex {
        source_idx,
        block_id,
        text,
        toks,
        grams,
        start_ms,
        end_ms,
    }
}

fn mmss(ms: u64) -> String {
    let total = ms / 1000;
    format!("{}:{:02}", total / 60, total % 60)
}

fn index_signature(root: &std::path::Path, sources: &[crate::sources::Source]) -> String {
    let mut sig = String::new();
    for s in sources {
        sig.push_str(&format!("{}:{}:{};", s.id, s.updated_at, s.words));
        if let Some(t) = load_transcript(root, &s.id) {
            sig.push_str(&format!("t{}:{}:{};", t.segments.len(), t.segments.last().map(|s| s.end_ms).unwrap_or(0), t.segments.iter().map(|s| s.text.len()).sum::<usize>()));
        }
    }
    sig
}

fn cache() -> &'static Mutex<HashMap<PathBuf, SourceIndex>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, SourceIndex>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn build_index(vault: &mut Vault, signature: String) -> Result<SourceIndex> {
    let root = vault.root().to_path_buf();
    let sources = load_sources(&root);
    let mut docs: Vec<DocIndex> = Vec::new();
    for (source_idx, source) in sources.iter().enumerate() {
        if let Ok(view) = vault.read_note(&source.note_id) {
            for block in view.blocks {
                if block.text.trim().is_empty() {
                    continue;
                }
                docs.push(index_doc(source_idx, block.id.clone(), block.text, None, None));
            }
        }
        if let Some(transcript) = load_transcript(&root, &source.id) {
            for (i, seg) in transcript.segments.iter().enumerate() {
                if seg.text.trim().is_empty() {
                    continue;
                }
                docs.push(index_doc(
                    source_idx,
                    format!("transcript:{i}"),
                    seg.text.clone(),
                    Some(seg.start_ms),
                    Some(seg.end_ms),
                ));
            }
        }
    }
    Ok(SourceIndex {
        signature,
        sources,
        docs,
    })
}

impl Vault {
    /// W64 word-for-word guard: the best contiguous run of at least `min_words`
    /// words (default 8) that `text` shares with any source passage or
    /// transcript segment. `None` when nothing overlaps that far.
    pub fn source_match(&mut self, text: &str, min_words: Option<usize>) -> Result<Option<QuoteMatch>> {
        let need = min_words.unwrap_or(DEFAULT_MIN_WORDS).clamp(3, 64);
        let qtoks: Vec<String> = tokenize(text).into_iter().map(|t| t.lc).collect();
        if qtoks.len() < need {
            return Ok(None);
        }
        let root = self.root().to_path_buf();
        let sources = load_sources(&root);
        if sources.is_empty() {
            return Ok(None);
        }
        let signature = index_signature(&root, &sources);
        let cached = {
            let map = cache().lock().unwrap();
            map.get(&root).map(|idx| idx.signature.clone())
        };
        if cached.as_deref() != Some(signature.as_str()) {
            let idx = build_index(self, signature)?;
            let mut map = cache().lock().unwrap();
            // W100 — the word-for-word index is a heavy in-memory structure;
            // keep only the vault in use (and the one before it) so opening
            // several vaults in one session cannot pile them up.
            if map.len() >= 2 && !map.contains_key(&root) {
                if let Some(stale) = map.keys().find(|k| *k != &root).cloned() {
                    map.remove(&stale);
                }
            }
            map.insert(root.clone(), idx);
        }
        let map = cache().lock().unwrap();
        let Some(index) = map.get(&root) else {
            return Ok(None);
        };
        // Best = (words matched, doc cursor, doc token start, query token start)
        let mut best: Option<(usize, usize, usize)> = None;
        for qi in 0..=qtoks.len() - need {
            let key = qtoks[qi..qi + need].join("\u{1}");
            for (di, doc) in index.docs.iter().enumerate() {
                let Some(positions) = doc.grams.get(&key) else {
                    continue;
                };
                for &dp in positions {
                    let mut ql = qi;
                    let mut dl = dp as usize;
                    let mut qr = qi + need;
                    let mut dr = dp as usize + need;
                    while ql > 0 && dl > 0 && qtoks[ql - 1] == doc.toks[dl - 1].lc {
                        ql -= 1;
                        dl -= 1;
                    }
                    while qr < qtoks.len() && dr < doc.toks.len() && qtoks[qr] == doc.toks[dr].lc {
                        qr += 1;
                        dr += 1;
                    }
                    let words = dr - dl;
                    if best.map(|b| words > b.0).unwrap_or(true) {
                        best = Some((words, di, dl));
                    }
                }
            }
        }
        let Some((words, di, dl)) = best else {
            return Ok(None);
        };
        if words < need {
            return Ok(None);
        }
        let doc = &index.docs[di];
        let source = &index.sources[doc.source_idx];
        let char_start = doc.toks[dl].start;
        let char_end = doc.toks[dl + words - 1].end;
        let passage = doc.text[char_start..char_end].to_string();
        let locator_label = match (doc.start_ms, doc.end_ms) {
            (Some(s), _) => mmss(s),
            _ => String::new(),
        };
        Ok(Some(QuoteMatch {
            source_id: source.id.clone(),
            source_title: source.title.clone(),
            source_author: source.author.clone(),
            source_kind: source.kind,
            block_id: doc.block_id.clone(),
            matched_words: words,
            passage,
            char_start,
            char_end,
            start_ms: doc.start_ms,
            end_ms: doc.end_ms,
            page: None,
            locator_label,
        }))
    }

    /// Insert a Quote thought into a stream. The quote's text is the borrowed
    /// passage; the source reference and synthesis are kept beside it, never
    /// inside it.
    pub fn insert_quote(&mut self, note_query: &str, input: NewQuote) -> Result<crate::model::BlockView> {
        let text = input.text.trim().to_string();
        if text.is_empty() {
            return Err(crate::error::AswatthaError::InvalidArgument("a quote needs a passage".into()));
        }
        if !crate::markdown::is_single_block(&text) {
            return Err(crate::error::AswatthaError::InvalidBlockText(text));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        crate::tree::ensure_order_keys(&doc)?;
        let now = now_ms();
        let order = doc.order();
        let blocks = doc.blocks();
        let placed: std::collections::HashSet<String> = order.iter().cloned().collect();
        // Where: right after `after` as its next sibling, or the end of the stream.
        let (pos, parent) = if let Some(after) = input.after.as_deref() {
            let anchor = crate::vault::resolve_block_id(&doc, after)?;
            let parent = crate::tree::effective_parent(&blocks, &placed, &anchor);
            let pos = order.iter().position(|b| b == &anchor).map(|p| p + 1).unwrap_or(order.len());
            (pos, parent)
        } else {
            (order.len(), None)
        };
        let siblings = crate::tree::siblings_of(&order, &blocks, parent.as_deref());
        let (prev_key, next_key) = crate::tree::neighbour_keys(&siblings, &order, &blocks, pos, None);
        let (mut meta, take) = doc.add_block_at(pos, &text, now)?;
        meta.parent = parent.clone();
        meta.order_key = crate::fractional::key_between(prev_key.as_deref(), next_key.as_deref());
        meta.kind = BlockKind::Quote;
        meta.source_refs = input.source.clone().into_iter().collect();
        meta.synthesis = input
            .synthesis
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        meta.branch_of = parent
            .as_deref()
            .map(|p| crate::vault::new_branch_anchor(p, crate::model::BranchTier::Block, None));
        doc.put_block_meta(&meta)?;
        crate::tree::rebuild_flat_order(&doc)?;
        history::append_take_moment(
            &doc,
            &meta.id,
            &take.id,
            &text,
            MomentKind::Auto,
            Some("quote"),
            now,
        )?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("quote"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &meta.id)
    }

    /// Turn an existing block into a Quote with its source attached: the typed
    /// text stays as the quoted passage, the block becomes a Quote, the source
    /// reference and a locator are recorded on it.
    pub fn quote_block(
        &mut self,
        note_query: &str,
        block_query: &str,
        source: Option<SourceRef>,
    ) -> Result<crate::model::BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = crate::vault::resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let mut meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| crate::error::AswatthaError::BlockNotFound(block_query.to_string()))?;
        let now = now_ms();
        meta.kind = BlockKind::Quote;
        meta.source_refs = source.into_iter().collect();
        meta.updated_at = now;
        doc.put_block_meta(&meta)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("quote"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    /// Set (or clear, with `None`/empty) the synthesis on a quote thought.
    pub fn set_synthesis(
        &mut self,
        note_query: &str,
        block_query: &str,
        text: Option<&str>,
    ) -> Result<crate::model::BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = crate::vault::resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let mut meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| crate::error::AswatthaError::BlockNotFound(block_query.to_string()))?;
        let next = text.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        if meta.synthesis == next {
            return self.block_view_for(&doc, &block_id);
        }
        let now = now_ms();
        meta.synthesis = next;
        meta.updated_at = now;
        doc.put_block_meta(&meta)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("synthesis"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }
}
