//! The Lexicon (framework §9): the word tier of the vault.
//!
//! Words are lemmas with their inflection forms and derivational family;
//! usage comes from the derived token index (own writing vs. source notes),
//! mastery is derived from use and recall, and a small SM-2-style schedule
//! drives the spaced review queue. Everything lives in `.aswattha/lexicon.json`
//! (synced, exported) and is safe to rebuild: usage counts are recomputed from
//! tokens while glosses, lookups and review history are preserved.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Datelike, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::error::{AswatthaError, Result};
use crate::etymology::{self, Etymology};
use crate::frequency::{self, FrequencyBand};
use crate::index::{NoteInfoRow, TokenRow};
use crate::morphology::{self, WordPos};
use crate::projector::write_atomic;
use crate::store::{meta_dir, sha256_hex};
use crate::ulid::{new_prefixed, now_ms};
use crate::vault::Vault;

pub const LEXICON_SCHEMA: u32 = 1;
const DAY_MS: i64 = 86_400_000;
const MAX_AUTO_ENCOUNTERS_PER_SOURCE: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mastery {
    Seen,
    LookedUp,
    Recognised,
    Used,
    Owned,
}

impl Default for Mastery {
    fn default() -> Self {
        Mastery::Seen
    }
}

impl Mastery {
    pub fn as_str(&self) -> &'static str {
        match self {
            Mastery::Seen => "seen",
            Mastery::LookedUp => "looked_up",
            Mastery::Recognised => "recognised",
            Mastery::Used => "used",
            Mastery::Owned => "owned",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "seen" => Some(Mastery::Seen),
            "looked_up" | "lookedup" | "lookup" => Some(Mastery::LookedUp),
            "recognised" | "recognized" | "recognised_" => Some(Mastery::Recognised),
            "used" => Some(Mastery::Used),
            "owned" => Some(Mastery::Owned),
            _ => None,
        }
    }

    pub fn index(&self) -> u8 {
        match self {
            Mastery::Seen => 0,
            Mastery::LookedUp => 1,
            Mastery::Recognised => 2,
            Mastery::Used => 3,
            Mastery::Owned => 4,
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Mastery::Seen => "Seen",
            Mastery::LookedUp => "Looked up",
            Mastery::Recognised => "Recognised",
            Mastery::Used => "Used",
            Mastery::Owned => "Owned",
        }
    }
}

/// Derive mastery from usage and recall (framework §9.2):
/// `seen → looked-up → recognised → used → owned`.
pub fn derive_mastery(use_count: usize, use_blocks: usize, looked_up: bool, recalled: bool) -> Mastery {
    if use_count > 0 {
        if use_blocks >= 2 || recalled {
            Mastery::Owned
        } else {
            Mastery::Used
        }
    } else if recalled {
        Mastery::Recognised
    } else if looked_up {
        Mastery::LookedUp
    } else {
        Mastery::Seen
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WordForm {
    pub form: String,
    pub pos: WordPos,
    #[serde(default)]
    pub count: usize,
    /// False for generated inflections that are plausible but not in the vault.
    #[serde(default)]
    pub observed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReviewState {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub due_at: i64,
    #[serde(default)]
    pub interval_days: f32,
    #[serde(default = "default_ease")]
    pub ease: f32,
    #[serde(default)]
    pub reps: u32,
    #[serde(default)]
    pub lapses: u32,
    #[serde(default)]
    pub last_reviewed_at: Option<i64>,
    #[serde(default)]
    pub last_grade: Option<String>,
}

fn default_ease() -> f32 {
    2.5
}

impl Default for ReviewState {
    fn default() -> Self {
        Self {
            enabled: false,
            due_at: 0,
            interval_days: 0.0,
            ease: 2.5,
            reps: 0,
            lapses: 0,
            last_reviewed_at: None,
            last_grade: None,
        }
    }
}

impl ReviewState {
    pub fn new_card(due_at: i64) -> Self {
        Self {
            enabled: true,
            due_at,
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LexiconWord {
    pub id: String,
    pub lemma: String,
    #[serde(default)]
    pub forms: Vec<WordForm>,
    pub family_id: String,
    #[serde(default)]
    pub family_root: String,
    #[serde(default)]
    pub gloss: Option<String>,
    #[serde(default)]
    pub first_seen_at: i64,
    pub mastery: Mastery,
    /// W57 — how common the word is in English (offline frequency list).
    #[serde(default)]
    pub band: FrequencyBand,
    #[serde(default)]
    pub source_count: usize,
    #[serde(default)]
    pub use_count: usize,
    #[serde(default)]
    pub use_notes: usize,
    #[serde(default)]
    pub use_blocks: usize,
    #[serde(default)]
    pub last_used_at: Option<i64>,
    #[serde(default)]
    pub looked_up: bool,
    #[serde(default)]
    pub recalled: bool,
    #[serde(default)]
    pub added_manually: bool,
    /// Dismissed from auto-discovery: kept in the vault, hidden from the lexicon views.
    #[serde(default)]
    pub ignored: bool,
    #[serde(default)]
    pub review: ReviewState,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WordFamily {
    pub id: String,
    pub root: String,
    #[serde(default)]
    pub members: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Encounter {
    pub id: String,
    pub word_id: String,
    /// `source` | `block` | `drill` | `lookup`
    pub ref_kind: String,
    pub ref_id: String,
    pub snippet: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Lexicon {
    pub schema: u32,
    pub updated_at: i64,
    #[serde(default)]
    pub words: Vec<LexiconWord>,
    #[serde(default)]
    pub families: Vec<WordFamily>,
    #[serde(default)]
    pub encounters: Vec<Encounter>,
}

impl Default for Lexicon {
    fn default() -> Self {
        Self {
            schema: LEXICON_SCHEMA,
            updated_at: 0,
            words: Vec::new(),
            families: Vec::new(),
            encounters: Vec::new(),
        }
    }
}

/// Per-word set of (note_id, block_id) pairs plus the note ids it appears in.
type WordBlockSets = HashMap<String, (HashSet<(String, String)>, HashSet<String>)>;

// ----- views ---------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WordSummary {
    pub id: String,
    pub lemma: String,
    pub family_id: String,
    pub family_root: String,
    pub gloss: Option<String>,
    pub mastery: Mastery,
    pub mastery_index: u8,
    pub band: FrequencyBand,
    pub use_count: usize,
    pub source_count: usize,
    pub use_notes: usize,
    pub use_blocks: usize,
    pub forms: Vec<WordForm>,
    pub due: bool,
    pub due_at: i64,
    pub review_enabled: bool,
    pub looked_up: bool,
    pub recalled: bool,
    pub added_manually: bool,
    pub ignored: bool,
    pub auto_discovered: bool,
    pub origin_hint: Option<String>,
    pub etymology_confidence: Option<String>,
    pub first_seen_at: i64,
    pub last_used_at: Option<i64>,
}

impl WordSummary {
    fn from_word(w: &LexiconWord, now: i64) -> Self {
        let etymology = etymology::etymology_of(&w.lemma);
        let form_names: Vec<String> = w.forms.iter().map(|f| f.form.clone()).collect();
        let band = frequency::band_for(&w.lemma, &form_names);
        Self {
            id: w.id.clone(),
            lemma: w.lemma.clone(),
            family_id: w.family_id.clone(),
            family_root: w.family_root.clone(),
            gloss: w.gloss.clone(),
            mastery: w.mastery,
            mastery_index: w.mastery.index(),
            band,
            use_count: w.use_count,
            source_count: w.source_count,
            use_notes: w.use_notes,
            use_blocks: w.use_blocks,
            forms: w.forms.clone(),
            due: w.review.enabled && w.mastery != Mastery::Owned && w.review.due_at <= now,
            due_at: w.review.due_at,
            review_enabled: w.review.enabled,
            looked_up: w.looked_up,
            recalled: w.recalled,
            added_manually: w.added_manually,
            ignored: w.ignored,
            auto_discovered: !w.added_manually && !w.looked_up,
            origin_hint: etymology.as_ref().map(|e| e.hint.clone()),
            etymology_confidence: etymology.as_ref().map(|e| e.confidence.clone()),
            first_seen_at: w.first_seen_at,
            last_used_at: w.last_used_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FamilyView {
    pub id: String,
    pub root: String,
    pub members: Vec<String>,
    pub member_ids: Vec<String>,
    pub size: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LexiconStats {
    pub total_words: usize,
    pub total_families: usize,
    pub due_count: usize,
    pub source_words: usize,
    pub own_words: usize,
    pub by_mastery: BTreeMap<String, usize>,
    #[serde(default)]
    pub auto_words: usize,
    #[serde(default)]
    pub new_this_week: usize,
    #[serde(default)]
    pub ignored_count: usize,
    #[serde(default)]
    pub with_etymology: usize,
    #[serde(default)]
    pub etymology_coverage: f32,
    #[serde(default)]
    pub by_band: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GrowthPoint {
    pub week: String,
    pub start_ms: i64,
    pub new_words: usize,
    pub total_words: usize,
    pub source_words: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LexiconOverview {
    pub words: Vec<WordSummary>,
    pub families: Vec<FamilyView>,
    pub stats: LexiconStats,
    pub due: Vec<WordSummary>,
    #[serde(default)]
    pub ignored: Vec<WordSummary>,
    pub growth: Vec<GrowthPoint>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WordOccurrence {
    pub note_id: String,
    pub note_title: String,
    pub note_path: String,
    /// `own` | `literature` | `source`
    pub note_kind: String,
    pub block_id: String,
    pub count: usize,
    pub snippet: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RelatedWord {
    pub word: WordSummary,
    pub shared_blocks: usize,
    pub shared_notes: usize,
    pub score: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WordLinks {
    #[serde(default)]
    pub root_key: Option<String>,
    #[serde(default)]
    pub root_form: Option<String>,
    #[serde(default)]
    pub root_meaning: Option<String>,
    /// Words in the lexicon that share this word's etymology root.
    #[serde(default)]
    pub root_siblings: Vec<WordSummary>,
    /// Words that appear in the same blocks, counted raw.
    #[serde(default)]
    pub cooccurring: Vec<RelatedWord>,
    /// Words that appear in the same blocks, normalised by how common each is.
    #[serde(default)]
    pub nearest: Vec<RelatedWord>,
    /// Occurrences in the writer's own notes, for "use this word" examples.
    #[serde(default)]
    pub notes: Vec<WordOccurrence>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WordCard {
    pub word: WordSummary,
    pub family: FamilyView,
    pub family_members: Vec<WordSummary>,
    pub occurrences: Vec<WordOccurrence>,
    pub encounters: Vec<Encounter>,
    pub review: ReviewState,
    #[serde(default)]
    pub etymology: Option<Etymology>,
    #[serde(default)]
    pub links: Option<WordLinks>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LexiconGraphNode {
    pub id: String,
    pub label: String,
    /// `word` | `family` | `root`
    pub kind: String,
    #[serde(default)]
    pub mastery: Option<Mastery>,
    #[serde(default)]
    pub family_id: Option<String>,
    #[serde(default)]
    pub size: usize,
    #[serde(default)]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LexiconGraphEdge {
    pub source: String,
    pub target: String,
    /// `family` | `root` | `cooccur`
    pub kind: String,
    pub weight: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LexiconGraph {
    pub nodes: Vec<LexiconGraphNode>,
    pub edges: Vec<LexiconGraphEdge>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LexiconIndexEntry {
    pub id: String,
    pub lemma: String,
    pub forms: Vec<String>,
    #[serde(default)]
    pub gloss: Option<String>,
    pub family_root: String,
    #[serde(default)]
    pub origin_hint: Option<String>,
    #[serde(default)]
    pub band: FrequencyBand,
    #[serde(default)]
    pub mastery: Mastery,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LexiconLookupInput {
    pub word: String,
    #[serde(default)]
    pub source_id: Option<String>,
    #[serde(default)]
    pub block_id: Option<String>,
    #[serde(default)]
    pub snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LexiconReviewInput {
    pub word_id: String,
    pub grade: String,
    #[serde(default)]
    pub now_ms: Option<i64>,
}

// ----- paths / helpers -----------------------------------------------------

pub fn lexicon_path(root: &Path) -> PathBuf {
    meta_dir(root).join("lexicon.json")
}

pub fn word_id(lemma: &str) -> String {
    format!("wrd_{}", &sha256_hex(lemma.as_bytes())[..12])
}

pub fn family_id(root: &str) -> String {
    format!("fam_{}", &sha256_hex(root.as_bytes())[..10])
}

/// Normalise a token norm into a clean lexicon surface: strip possessives
/// (`chord's` -> `chord`), keep alphabetic words of three or more letters,
/// and drop stopwords. `None` means the token is not a lexicon word.
pub fn clean_surface(raw: &str) -> Option<String> {
    let mut w = raw.trim().to_lowercase();
    for suffix in ["'s", "’s", "'", "’"] {
        if let Some(stripped) = w.strip_suffix(suffix) {
            w = stripped.to_string();
            break;
        }
    }
    if w.chars().count() < 3 || !w.chars().all(|c| c.is_alphabetic()) {
        return None;
    }
    if morphology::is_stopword(&w) {
        return None;
    }
    Some(w)
}

pub(crate) fn is_source_note(note_type: Option<&str>, path: &str) -> bool {
    note_type == Some("source")
        || path.starts_with("notes/sources/")
        || path.starts_with("sources/")
}

pub(crate) fn is_literature_note(note_type: Option<&str>) -> bool {
    note_type == Some("literature")
}

pub(crate) fn note_kind(note_type: Option<&str>, path: &str) -> &'static str {
    if is_source_note(note_type, path) {
        "source"
    } else if is_literature_note(note_type) {
        "literature"
    } else {
        "own"
    }
}

fn save_lexicon(root: &Path, lexicon: &Lexicon) -> Result<()> {
    let path = lexicon_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(lexicon)?;
    write_atomic(&path, json.as_bytes())?;
    Ok(())
}

fn load_lexicon(root: &Path) -> Result<Lexicon> {
    let path = lexicon_path(root);
    if !path.exists() {
        return Ok(Lexicon::default());
    }
    let raw = std::fs::read_to_string(&path)?;
    let mut lex: Lexicon = serde_json::from_str(&raw).unwrap_or_default();
    lex.schema = LEXICON_SCHEMA;
    Ok(lex)
}

fn snippet_around(text: &str, needle: &str) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= 180 {
        return clean;
    }
    let lower = clean.to_lowercase();
    let idx = lower.find(&needle.to_lowercase()).unwrap_or(0);
    let byte_start = idx.saturating_sub(70);
    let mut start = byte_start;
    while start > 0 && !clean.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (idx + needle.len() + 110).min(clean.len());
    while end < clean.len() && !clean.is_char_boundary(end) {
        end += 1;
    }
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(clean[start..end].trim());
    if end < clean.len() {
        out.push('…');
    }
    out
}

fn week_key(ms: i64) -> (i32, u32, i64) {
    let dt = DateTime::<Utc>::from_timestamp_millis(ms).unwrap_or_else(|| DateTime::<Utc>::from_timestamp_millis(0).unwrap());
    let date = dt.date_naive();
    let iso = date.iso_week();
    let monday = date - Duration::days(date.weekday().num_days_from_monday() as i64);
    let start = monday.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp_millis();
    (iso.year(), iso.week(), start)
}

fn week_label(year: i32, week: u32) -> String {
    format!("{year:04}-W{week:02}")
}

fn source_note_map(root: &Path) -> HashMap<String, String> {
    let dir = meta_dir(root).join("sources");
    let mut out = HashMap::new();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(".json") || name.ends_with(".dna.json") || name.ends_with(".annotations.json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(entry.path()) else {
            continue;
        };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if let (Some(id), Some(note_id)) = (v.get("id").and_then(|x| x.as_str()), v.get("note_id").and_then(|x| x.as_str())) {
            out.insert(note_id.to_string(), id.to_string());
        }
    }
    out
}

fn source_phrase_words(root: &Path, note_id: &str) -> HashSet<String> {
    let Some(source_id) = source_note_map(root).get(note_id).cloned() else {
        return HashSet::new();
    };
    let dna_path = meta_dir(root).join("sources").join(format!("{source_id}.dna.json"));
    let Ok(raw) = std::fs::read_to_string(dna_path) else {
        return HashSet::new();
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return HashSet::new();
    };
    let mut out = HashSet::new();
    if let Some(phrases) = v.get("key_phrases").and_then(|p| p.as_array()) {
        for p in phrases {
            if let Some(words) = p.get("words").and_then(|w| w.as_array()) {
                for w in words {
                    if let Some(s) = w.as_str() {
                        out.insert(s.to_lowercase());
                    }
                }
            }
        }
    }
    out
}

/// Candidate surface words for a source note: distinctive non-stopword words,
/// ranked by frequency, length, and whether they belong to a key phrase.
fn source_candidates(norms: &HashMap<String, usize>, phrase_words: &HashSet<String>) -> Vec<String> {
    let mut scored: Vec<(f32, String)> = Vec::new();
    for (norm, &count) in norms {
        if morphology::is_stopword(norm) || norm.chars().count() < 4 {
            continue;
        }
        if norm.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let len = norm.chars().count() as f32;
        let mut score = count as f32 * 3.0 + len * 0.6;
        if phrase_words.contains(norm) {
            score += 12.0;
        }
        if count == 1 && len < 6.0 {
            score -= 2.0;
        }
        scored.push((score, norm.clone()));
    }
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().map(|(_, w)| w).collect()
}

fn compute_forms(
    lemma: &str,
    surfaces: &[String],
    vocab: &HashSet<String>,
    counts: &HashMap<String, usize>,
) -> Vec<WordForm> {
    let mut forms: Vec<WordForm> = Vec::new();
    let lemma_pos = {
        let p = morphology::pos_of(lemma);
        if p == WordPos::Other {
            surfaces
                .iter()
                .map(|s| morphology::pos_of(s))
                .find(|p| *p != WordPos::Other)
                .unwrap_or(WordPos::Other)
        } else {
            p
        }
    };
    for surface in surfaces {
        let p = {
            let sp = morphology::pos_of(surface);
            if sp == WordPos::Other {
                lemma_pos
            } else {
                sp
            }
        };
        if !forms.iter().any(|f| f.form == *surface) {
            forms.push(WordForm {
                form: surface.clone(),
                pos: p,
                count: *counts.get(surface).unwrap_or(&0),
                observed: true,
            });
        }
    }
    for (form, pos) in morphology::inflections(lemma, lemma_pos) {
        if forms.iter().any(|f| f.form == form) {
            continue;
        }
        if vocab.contains(&form) || counts.contains_key(&form) {
            forms.push(WordForm {
                form: form.clone(),
                pos,
                count: *counts.get(&form).unwrap_or(&0),
                observed: vocab.contains(&form),
            });
        }
    }
    forms.sort_by(|a, b| {
        if a.form == lemma {
            std::cmp::Ordering::Less
        } else if b.form == lemma {
            std::cmp::Ordering::Greater
        } else {
            a.pos
                .order()
                .cmp(&b.pos.order())
                .then_with(|| b.count.cmp(&a.count))
                .then_with(|| a.form.cmp(&b.form))
        }
    });
    forms
}

impl Vault {
    /// Load the lexicon document (empty if it has never been built).
    pub fn lexicon(&self) -> Result<Lexicon> {
        load_lexicon(self.root())
    }

    /// Rebuild the lexicon from the token index, preserving glosses, lookups
    /// and review history. Returns the saved lexicon.
    pub fn lexicon_build(&mut self) -> Result<Lexicon> {
        let now = now_ms();
        let existing = load_lexicon(self.root())?;
        let existing_by_id: HashMap<String, LexiconWord> =
            existing.words.iter().cloned().map(|w| (w.id.clone(), w)).collect();
        let mut encounters: Vec<Encounter> = existing.encounters.clone();

        let infos = self.index.all_note_info()?;
        let info_by_id: HashMap<String, NoteInfoRow> =
            infos.iter().cloned().map(|i| (i.id.clone(), i)).collect();
        let word_tokens = self.index.word_tokens()?;

        // Per-note, per-norm counts (embedded tokens excluded) and block texts.
        let mut note_norms: HashMap<String, HashMap<String, usize>> = HashMap::new();
        let mut note_block_norms: HashMap<String, HashMap<(String, String), usize>> = HashMap::new();
        let mut note_block_order: HashMap<String, Vec<String>> = HashMap::new();
        for t in &word_tokens {
            if t.embedded {
                continue;
            }
            let Some(norm) = clean_surface(&t.norm) else {
                continue;
            };
            *note_norms
                .entry(t.note_id.clone())
                .or_default()
                .entry(norm.clone())
                .or_default() += 1;
            *note_block_norms
                .entry(t.note_id.clone())
                .or_default()
                .entry((t.block_id.clone(), norm))
                .or_default() += 1;
            let order = note_block_order.entry(t.note_id.clone()).or_default();
            if !order.iter().any(|b| b == &t.block_id) {
                order.push(t.block_id.clone());
            }
        }

        // Block texts for snippets (loaded lazily per note).
        let mut block_texts: HashMap<(String, String), String> = HashMap::new();
        for id in info_by_id.keys() {
            if let Ok(doc) = self.load_doc(id) {
                let order = doc.order();
                let blocks = doc.blocks();
                let choices = doc.choices();
                for block_id in order {
                    let Some(meta) = blocks.get(&block_id) else { continue };
                    let take_id = choices
                        .get(&block_id)
                        .cloned()
                        .or_else(|| Some(meta.default_take.clone()));
                    if let Some(tid) = take_id {
                        if let Some(text) = doc.take_text(&tid) {
                            block_texts.insert((id.clone(), block_id.clone()), text);
                        }
                    }
                }
            }
        }

        // Own-writing norms and source-note candidate norms.
        let mut own_norm_counts: HashMap<String, usize> = HashMap::new();
        let mut own_norm_notes: HashMap<String, HashSet<String>> = HashMap::new();
        let mut source_norm_counts: HashMap<String, usize> = HashMap::new();
        let mut source_candidates_by_note: HashMap<String, Vec<String>> = HashMap::new();
        let mut vocab: HashSet<String> = HashSet::new();

        for info in &infos {
            let Some(norms) = note_norms.get(&info.id) else { continue };
            for n in norms.keys() {
                vocab.insert(n.clone());
            }
            let kind = note_kind(info.note_type.as_deref(), &info.path);
            match kind {
                "source" => {
                    let phrase_words = source_phrase_words(self.root(), &info.id);
                    let cands = source_candidates(norms, &phrase_words);
                    source_candidates_by_note.insert(info.id.clone(), cands);
                    for (n, &c) in norms {
                        *source_norm_counts.entry(n.clone()).or_default() += c;
                    }
                }
                "literature" => {
                    // Literature notes feed the lexicon as source encounters, never as own usage.
                    for (n, &c) in norms {
                        *source_norm_counts.entry(n.clone()).or_default() += c;
                    }
                }
                "own" => {
                    for (n, &c) in norms {
                        *own_norm_counts.entry(n.clone()).or_default() += c;
                        own_norm_notes.entry(n.clone()).or_default().insert(info.id.clone());
                    }
                }
                _ => {}
            }
        }

        // Every content word in the vault is auto-discovered; manual/looked-up words stay too.
        let mut candidate_surfaces: HashSet<String> = HashSet::new();
        candidate_surfaces.extend(own_norm_counts.keys().cloned());
        candidate_surfaces.extend(source_norm_counts.keys().cloned());
        for (id, w) in &existing_by_id {
            let _ = id;
            if w.added_manually || w.looked_up {
                candidate_surfaces.insert(w.lemma.clone());
                for f in &w.forms {
                    candidate_surfaces.insert(f.form.clone());
                }
            }
        }

        // Group surfaces by lemma.
        let mut lemma_surfaces: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for surface in &candidate_surfaces {
            if morphology::is_stopword(surface) || surface.chars().count() < 3 || !surface.chars().all(|c| c.is_alphabetic()) {
                continue;
            }
            let lemma = morphology::lemma_of(surface, Some(&vocab));
            lemma_surfaces.entry(lemma).or_default().push(surface.clone());
        }

        // Total surface counts across own + source notes (for forms display).
        let mut surface_counts: HashMap<String, usize> = HashMap::new();
        for (n, c) in &own_norm_counts {
            *surface_counts.entry(n.clone()).or_default() += c;
        }
        for (n, c) in &source_norm_counts {
            *surface_counts.entry(n.clone()).or_default() += c;
        }

        let mut words: Vec<LexiconWord> = Vec::new();
        let mut built_ids: HashSet<String> = HashSet::new();
        for (lemma, mut surfaces) in lemma_surfaces {
            surfaces.sort();
            surfaces.dedup();
            let id = word_id(&lemma);
            let forms = compute_forms(&lemma, &surfaces, &vocab, &surface_counts);
            let form_names: Vec<String> = forms.iter().map(|f| f.form.clone()).collect();

            let mut use_count = 0usize;
            let mut source_count = 0usize;
            let mut use_note_ids: HashSet<String> = HashSet::new();
            let mut use_block_keys: HashSet<(String, String)> = HashSet::new();
            let mut first_seen = i64::MAX;
            let mut last_used: Option<i64> = None;

            for form in &form_names {
                if let Some(&c) = own_norm_counts.get(form) {
                    use_count += c;
                }
                if let Some(&c) = source_norm_counts.get(form) {
                    source_count += c;
                }
                if let Some(notes) = own_norm_notes.get(form) {
                    for nid in notes {
                        use_note_ids.insert(nid.clone());
                        if let Some(info) = info_by_id.get(nid) {
                            first_seen = first_seen.min(info.created_ms);
                            last_used = Some(last_used.map_or(info.updated_ms, |m| m.max(info.updated_ms)));
                        }
                    }
                }
                if let Some(blocks) = note_block_norms.get("") {
                    let _ = blocks;
                }
            }
            // Count distinct blocks using any form.
            for info in &infos {
                if note_kind(info.note_type.as_deref(), &info.path) != "own" {
                    continue;
                }
                if let Some(blocks) = note_block_norms.get(&info.id) {
                    for (block_id, norm) in blocks.keys() {
                        if form_names.iter().any(|f| f == norm) {
                            use_block_keys.insert((info.id.clone(), block_id.clone()));
                        }
                    }
                }
            }
            for info in &infos {
                let kind = note_kind(info.note_type.as_deref(), &info.path);
                if kind == "source" || kind == "literature" {
                    if let Some(blocks) = note_block_norms.get(&info.id) {
                        if blocks.keys().any(|(_, norm)| form_names.iter().any(|f| f == norm)) {
                            first_seen = first_seen.min(info.created_ms);
                        }
                    }
                }
            }
            if first_seen == i64::MAX {
                first_seen = now;
            }

            let prev = existing_by_id.get(&id);
            let looked_up = prev.is_some_and(|w| w.looked_up);
            let recalled = prev.is_some_and(|w| w.recalled);
            let added_manually = prev.is_some_and(|w| w.added_manually);
            let ignored = prev.is_some_and(|w| w.ignored);
            let gloss = prev.and_then(|w| w.gloss.clone());
            let use_blocks = use_block_keys.len();
            let mastery = derive_mastery(use_count, use_blocks, looked_up, recalled);

            let mut review = prev.map(|w| w.review.clone()).unwrap_or_default();
            if review.last_reviewed_at.is_none() && review.reps == 0 {
                let needs_review = (source_count > 0 || added_manually) && mastery != Mastery::Owned;
                review.enabled = needs_review;
                if needs_review && review.due_at == 0 {
                    review.due_at = first_seen.min(now);
                }
                if !needs_review {
                    review.enabled = false;
                }
            } else if mastery == Mastery::Owned {
                review.enabled = false;
            }
            if review.ease <= 0.0 {
                review.ease = 2.5;
            }

            let family_root = morphology::family_root(&lemma, Some(&vocab));
            let family_id = family_id(&family_root);

            let band = frequency::band_for(&lemma, &form_names);
            built_ids.insert(id.clone());
            words.push(LexiconWord {
                id,
                lemma,
                forms,
                family_id,
                family_root,
                gloss,
                first_seen_at: prev.map_or(first_seen, |w| w.first_seen_at.min(first_seen)),
                mastery,
                band,
                source_count,
                use_count,
                use_notes: use_note_ids.len(),
                use_blocks,
                last_used_at: last_used,
                looked_up,
                recalled,
                added_manually,
                ignored,
                review,
            });
        }

        // Preserve existing words that no longer appear in the vault (manual
        // words, looked-up words, or history).
        for (id, w) in &existing_by_id {
            if !built_ids.contains(id) {
                words.push(w.clone());
            }
        }

        // Families from the final word set.
        let mut by_root: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for w in &words {
            by_root.entry(w.family_root.clone()).or_default().push(w.id.clone());
        }
        let mut families: Vec<WordFamily> = Vec::new();
        let word_by_id: HashMap<String, &LexiconWord> = words.iter().map(|w| (w.id.clone(), w)).collect();
        for (root, mut ids) in by_root {
            ids.sort_by(|a, b| {
                let wa = word_by_id.get(a).map(|w| (morphology::pos_of(&w.lemma).order(), w.lemma.clone()));
                let wb = word_by_id.get(b).map(|w| (morphology::pos_of(&w.lemma).order(), w.lemma.clone()));
                wa.cmp(&wb)
            });
            ids.dedup();
            families.push(WordFamily {
                id: family_id(&root),
                root,
                members: ids,
            });
        }
        families.sort_by(|a, b| b.members.len().cmp(&a.members.len()).then_with(|| a.root.cmp(&b.root)));

        // Auto source encounters for the seeded source vocabulary.
        let source_ids = source_note_map(self.root());
        let mut existing_enc: HashSet<(String, String, String)> = encounters
            .iter()
            .map(|e| (e.word_id.clone(), e.ref_kind.clone(), e.ref_id.clone()))
            .collect();
        let lemma_to_id: HashMap<String, String> =
            words.iter().map(|w| (w.lemma.clone(), w.id.clone())).collect();
        for info in &infos {
            if note_kind(info.note_type.as_deref(), &info.path) != "source" {
                continue;
            }
            let Some(cands) = source_candidates_by_note.get(&info.id) else {
                continue;
            };
            let ref_id = source_ids.get(&info.id).cloned().unwrap_or_else(|| info.id.clone());
            let mut added_here = 0usize;
            for surface in cands {
                if added_here >= MAX_AUTO_ENCOUNTERS_PER_SOURCE {
                    break;
                }
                let lemma = morphology::lemma_of(surface, Some(&vocab));
                let Some(wid) = lemma_to_id.get(&lemma).cloned() else {
                    continue;
                };
                let key = (wid.clone(), "source".to_string(), ref_id.clone());
                if existing_enc.contains(&key) {
                    continue;
                }
                // First block containing the surface form.
                let block = note_block_norms.get(&info.id).and_then(|blocks| {
                    note_block_order.get(&info.id).and_then(|order| {
                        order
                            .iter()
                            .find(|b| blocks.contains_key(&((*b).clone(), surface.clone())))
                            .cloned()
                    })
                });
                let snippet = block
                    .as_ref()
                    .and_then(|b| block_texts.get(&(info.id.clone(), b.clone())))
                    .map(|t| snippet_around(t, surface))
                    .unwrap_or_else(|| surface.clone());
                encounters.push(Encounter {
                    id: new_prefixed("enc_"),
                    word_id: wid,
                    ref_kind: "source".to_string(),
                    ref_id: ref_id.clone(),
                    snippet,
                    at: info.updated_ms,
                });
                existing_enc.insert(key);
                added_here += 1;
            }
        }

        let lexicon = Lexicon {
            schema: LEXICON_SCHEMA,
            updated_at: now,
            words,
            families,
            encounters,
        };
        save_lexicon(self.root(), &lexicon)?;
        Ok(lexicon)
    }

    pub fn lexicon_overview(&mut self) -> Result<LexiconOverview> {
        let lex = self.lexicon_build()?;
        let now = now_ms();
        let word_by_id: HashMap<String, &LexiconWord> = lex.words.iter().map(|w| (w.id.clone(), w)).collect();
        let mut words: Vec<WordSummary> = lex
            .words
            .iter()
            .filter(|w| !w.ignored)
            .map(|w| WordSummary::from_word(w, now))
            .collect();
        // W57 — discovery de-prioritises Core words: the rarer a word is, the
        // more worth learning it is, so higher bands come first.
        words.sort_by(|a, b| {
            b.band
                .index()
                .cmp(&a.band.index())
                .then_with(|| (b.source_count + b.use_count).cmp(&(a.source_count + a.use_count)))
                .then_with(|| a.lemma.cmp(&b.lemma))
        });
        let mut due: Vec<WordSummary> = words.iter().filter(|w| w.due).cloned().collect();
        due.sort_by(|a, b| a.due_at.cmp(&b.due_at).then_with(|| b.source_count.cmp(&a.source_count)).then_with(|| a.lemma.cmp(&b.lemma)));

        let visible: HashSet<&str> = lex.words.iter().filter(|w| !w.ignored).map(|w| w.id.as_str()).collect();
        let mut families: Vec<FamilyView> = lex
            .families
            .iter()
            .filter_map(|f| {
                let mut members = Vec::new();
                let mut member_ids = Vec::new();
                for id in &f.members {
                    if !visible.contains(id.as_str()) {
                        continue;
                    }
                    if let Some(w) = word_by_id.get(id) {
                        members.push(w.lemma.clone());
                        member_ids.push(id.clone());
                    }
                }
                if member_ids.is_empty() {
                    return None;
                }
                Some(FamilyView {
                    id: f.id.clone(),
                    root: f.root.clone(),
                    size: members.len(),
                    members,
                    member_ids,
                })
            })
            .collect();
        families.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.root.cmp(&b.root)));

        let mut by_mastery: BTreeMap<String, usize> = BTreeMap::new();
        for m in [Mastery::Seen, Mastery::LookedUp, Mastery::Recognised, Mastery::Used, Mastery::Owned] {
            by_mastery.insert(m.as_str().to_string(), 0);
        }
        for w in &lex.words {
            if w.ignored {
                continue;
            }
            *by_mastery.entry(w.mastery.as_str().to_string()).or_default() += 1;
        }
        let week_start = week_key(now).2;
        let with_etymology = words.iter().filter(|w| w.origin_hint.is_some()).count();
        let etymology_coverage = if words.is_empty() { 0.0 } else { with_etymology as f32 / words.len() as f32 };
        let mut by_band: BTreeMap<String, usize> = BTreeMap::new();
        for band in [FrequencyBand::Core, FrequencyBand::Common, FrequencyBand::Uncommon, FrequencyBand::Rare] {
            by_band.insert(band.as_str().to_string(), 0);
        }
        for w in &words {
            *by_band.entry(w.band.as_str().to_string()).or_default() += 1;
        }
        let stats = LexiconStats {
            total_words: words.len(),
            total_families: families.len(),
            due_count: due.len(),
            source_words: words.iter().filter(|w| w.source_count > 0).count(),
            own_words: words.iter().filter(|w| w.use_count > 0).count(),
            by_mastery,
            auto_words: words.iter().filter(|w| w.auto_discovered).count(),
            new_this_week: words.iter().filter(|w| w.first_seen_at >= week_start).count(),
            ignored_count: lex.words.iter().filter(|w| w.ignored).count(),
            with_etymology,
            etymology_coverage,
            by_band,
        };
        let mut ignored: Vec<WordSummary> = lex
            .words
            .iter()
            .filter(|w| w.ignored)
            .map(|w| WordSummary::from_word(w, now))
            .collect();
        ignored.sort_by(|a, b| a.lemma.cmp(&b.lemma));
        let growth = self.vocabulary_growth()?;
        Ok(LexiconOverview {
            words,
            families,
            stats,
            due,
            ignored,
            growth,
            updated_at: lex.updated_at,
        })
    }

    pub fn lexicon_set_ignored(&mut self, word_id: &str, ignored: bool) -> Result<WordCard> {
        let mut lex = load_lexicon(self.root())?;
        let Some(w) = lex.words.iter_mut().find(|w| w.id == word_id || w.lemma == word_id.to_lowercase()) else {
            return Err(AswatthaError::InvalidArgument(format!("word not found: {word_id}")));
        };
        w.ignored = ignored;
        let id = w.id.clone();
        lex.updated_at = now_ms();
        save_lexicon(self.root(), &lex)?;
        let word = lex.words.iter().find(|w| w.id == id).cloned().unwrap();
        self.word_card_from(&lex, &word)
    }

    pub fn lexicon_index(&mut self) -> Result<Vec<LexiconIndexEntry>> {
        let mut lex = load_lexicon(self.root())?;
        if lex.words.is_empty() {
            lex = self.lexicon_build()?;
        }
        // W57 — each entry carries its frequency band and mastery; the UI
        // keeps mastered words and common words out of the underline.
        Ok(lex
            .words
            .iter()
            .filter(|w| !w.ignored)
            .map(|w| {
                let etymology = etymology::etymology_of(&w.lemma);
                let forms: Vec<String> = w.forms.iter().map(|f| f.form.clone()).collect();
                let band = frequency::band_for(&w.lemma, &forms);
                LexiconIndexEntry {
                    id: w.id.clone(),
                    lemma: w.lemma.clone(),
                    forms,
                    gloss: w.gloss.clone(),
                    family_root: w.family_root.clone(),
                    origin_hint: etymology.map(|e| e.hint),
                    band,
                    mastery: w.mastery,
                }
            })
            .collect())
    }

    pub fn lexicon_graph(&mut self) -> Result<LexiconGraph> {
        let lex = self.lexicon_build()?;
        let now = now_ms();
        let mut visible: Vec<&LexiconWord> = lex.words.iter().filter(|w| !w.ignored).collect();
        visible.sort_by(|a, b| {
            (b.use_count + b.source_count)
                .cmp(&(a.use_count + a.source_count))
                .then_with(|| a.lemma.cmp(&b.lemma))
        });
        visible.truncate(140);
        let summaries: HashMap<String, WordSummary> =
            visible.iter().map(|w| (w.id.clone(), WordSummary::from_word(w, now))).collect();
        let selected: HashSet<&str> = visible.iter().map(|w| w.id.as_str()).collect();

        let mut nodes: Vec<LexiconGraphNode> = Vec::new();
        let mut edges: Vec<LexiconGraphEdge> = Vec::new();
        let mut family_counts: BTreeMap<String, (String, usize)> = BTreeMap::new();
        let mut root_counts: BTreeMap<String, (String, Option<String>, usize)> = BTreeMap::new();
        let mut word_roots: HashMap<&str, String> = HashMap::new();
        for w in &visible {
            let summary = &summaries[&w.id];
            nodes.push(LexiconGraphNode {
                id: format!("w:{}", w.id),
                label: w.lemma.clone(),
                kind: "word".to_string(),
                mastery: Some(w.mastery),
                family_id: Some(w.family_id.clone()),
                size: 1,
                hint: summary.origin_hint.clone(),
            });
            let fam = family_counts
                .entry(w.family_id.clone())
                .or_insert_with(|| (w.family_root.clone(), 0));
            fam.1 += 1;
            if let Some(e) = etymology::etymology_of(&w.lemma) {
                if let Some(rk) = e.root_key {
                    let entry = root_counts.entry(rk.clone()).or_insert_with(|| {
                        (
                            e.root_form.clone().unwrap_or_else(|| rk.clone()),
                            e.root_meaning.clone(),
                            0,
                        )
                    });
                    entry.2 += 1;
                    word_roots.insert(w.id.as_str(), rk);
                }
            }
        }
        for (fid, (root, count)) in &family_counts {
            if *count < 2 {
                continue;
            }
            nodes.push(LexiconGraphNode {
                id: format!("f:{fid}"),
                label: root.clone(),
                kind: "family".to_string(),
                mastery: None,
                family_id: Some(fid.clone()),
                size: *count,
                hint: Some(format!("{count} words in this family")),
            });
            for w in &visible {
                if &w.family_id == fid {
                    edges.push(LexiconGraphEdge {
                        source: format!("w:{}", w.id),
                        target: format!("f:{fid}"),
                        kind: "family".to_string(),
                        weight: 1.0,
                    });
                }
            }
        }
        for (rk, (form, meaning, count)) in &root_counts {
            if *count < 2 {
                continue;
            }
            nodes.push(LexiconGraphNode {
                id: format!("r:{rk}"),
                label: form.clone(),
                kind: "root".to_string(),
                mastery: None,
                family_id: None,
                size: *count,
                hint: meaning.clone(),
            });
            for w in &visible {
                if word_roots.get(w.id.as_str()).map(String::as_str) == Some(rk.as_str()) {
                    edges.push(LexiconGraphEdge {
                        source: format!("w:{}", w.id),
                        target: format!("r:{rk}"),
                        kind: "root".to_string(),
                        weight: 1.0,
                    });
                }
            }
        }
        let sets = self.word_block_sets(&lex)?;
        let mut seen_pairs: HashSet<(String, String)> = HashSet::new();
        for w in &visible {
            let (_, nearest) = self.related_words(&w.id, &sets, &summaries);
            for rel in nearest.iter().take(3) {
                if !selected.contains(rel.word.id.as_str()) || rel.word.id == w.id {
                    continue;
                }
                let (a, b) = if w.id < rel.word.id {
                    (w.id.clone(), rel.word.id.clone())
                } else {
                    (rel.word.id.clone(), w.id.clone())
                };
                if !seen_pairs.insert((a.clone(), b.clone())) {
                    continue;
                }
                edges.push(LexiconGraphEdge {
                    source: format!("w:{a}"),
                    target: format!("w:{b}"),
                    kind: "cooccur".to_string(),
                    weight: rel.score,
                });
            }
        }
        Ok(LexiconGraph { nodes, edges })
    }

    fn word_block_sets(&self, lex: &Lexicon) -> Result<WordBlockSets> {
        let mut surface_to_id: HashMap<String, String> = HashMap::new();
        for w in lex.words.iter().filter(|w| !w.ignored) {
            surface_to_id.insert(w.lemma.clone(), w.id.clone());
            for f in &w.forms {
                surface_to_id.entry(f.form.clone()).or_insert_with(|| w.id.clone());
            }
        }
        let tokens = self.index.word_tokens()?;
        let mut out: WordBlockSets = HashMap::new();
        for t in &tokens {
            if t.embedded {
                continue;
            }
            let Some(norm) = clean_surface(&t.norm) else { continue };
            let Some(wid) = surface_to_id.get(&norm) else { continue };
            let entry = out.entry(wid.clone()).or_default();
            entry.0.insert((t.note_id.clone(), t.block_id.clone()));
            entry.1.insert(t.note_id.clone());
        }
        Ok(out)
    }

    fn related_words(
        &self,
        target_id: &str,
        sets: &WordBlockSets,
        summaries: &HashMap<String, WordSummary>,
    ) -> (Vec<RelatedWord>, Vec<RelatedWord>) {
        let Some((t_blocks, t_notes)) = sets.get(target_id) else {
            return (Vec::new(), Vec::new());
        };
        let df_a = t_blocks.len().max(1) as f32;
        let mut all: Vec<RelatedWord> = Vec::new();
        for (wid, (blocks, notes)) in sets {
            if wid == target_id {
                continue;
            }
            let shared_blocks = blocks.intersection(t_blocks).count();
            if shared_blocks == 0 {
                continue;
            }
            let Some(summary) = summaries.get(wid) else { continue };
            let shared_notes = notes.intersection(t_notes).count();
            let df_b = blocks.len().max(1) as f32;
            let score = shared_blocks as f32 / (df_a * df_b).sqrt();
            all.push(RelatedWord {
                word: summary.clone(),
                shared_blocks,
                shared_notes,
                score,
            });
        }
        let mut cooccurring = all.clone();
        cooccurring.sort_by(|a, b| {
            b.shared_blocks
                .cmp(&a.shared_blocks)
                .then_with(|| b.shared_notes.cmp(&a.shared_notes))
                .then_with(|| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal))
                .then_with(|| a.word.lemma.cmp(&b.word.lemma))
        });
        cooccurring.truncate(8);
        let mut nearest = all;
        nearest.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.shared_blocks.cmp(&a.shared_blocks))
                .then_with(|| a.word.lemma.cmp(&b.word.lemma))
        });
        nearest.truncate(8);
        (cooccurring, nearest)
    }

    fn word_links(
        &self,
        lex: &Lexicon,
        word: &LexiconWord,
        etymology: Option<&Etymology>,
        occurrences: &[WordOccurrence],
    ) -> Result<WordLinks> {
        let now = now_ms();
        let visible: Vec<&LexiconWord> = lex.words.iter().filter(|w| !w.ignored).collect();
        let summaries: HashMap<String, WordSummary> =
            visible.iter().map(|w| (w.id.clone(), WordSummary::from_word(w, now))).collect();
        let root_key = etymology.and_then(|e| e.root_key.clone());
        let mut root_siblings: Vec<WordSummary> = Vec::new();
        if let Some(rk) = &root_key {
            for w in &visible {
                if w.id == word.id {
                    continue;
                }
                if etymology::etymology_of(&w.lemma).and_then(|e| e.root_key).as_deref() == Some(rk.as_str()) {
                    if let Some(s) = summaries.get(&w.id) {
                        root_siblings.push(s.clone());
                    }
                }
            }
        }
        root_siblings.sort_by(|a, b| {
            (b.source_count + b.use_count)
                .cmp(&(a.source_count + a.use_count))
                .then_with(|| a.lemma.cmp(&b.lemma))
        });
        root_siblings.truncate(12);
        let sets = self.word_block_sets(lex)?;
        let (cooccurring, nearest) = self.related_words(&word.id, &sets, &summaries);
        let notes: Vec<WordOccurrence> = occurrences
            .iter()
            .filter(|o| o.note_kind == "own")
            .take(12)
            .cloned()
            .collect();
        Ok(WordLinks {
            root_key,
            root_form: etymology.and_then(|e| e.root_form.clone()),
            root_meaning: etymology.and_then(|e| e.root_meaning.clone()),
            root_siblings,
            cooccurring,
            nearest,
            notes,
        })
    }

    pub fn vocabulary_growth(&mut self) -> Result<Vec<GrowthPoint>> {
        let infos = self.index.all_note_info()?;
        let tokens = self.index.word_tokens()?;
        let mut by_note: HashMap<String, HashSet<String>> = HashMap::new();
        for t in &tokens {
            if t.embedded {
                continue;
            }
            if morphology::is_stopword(&t.norm) || t.norm.chars().count() < 3 {
                continue;
            }
            by_note.entry(t.note_id.clone()).or_default().insert(t.norm.clone());
        }
        let mut own_first: HashMap<String, i64> = HashMap::new();
        let mut source_first: HashMap<String, i64> = HashMap::new();
        for info in &infos {
            let Some(words) = by_note.get(&info.id) else { continue };
            let kind = note_kind(info.note_type.as_deref(), &info.path);
            match kind {
                "own" => {
                    for w in words {
                        let entry = own_first.entry(w.clone()).or_insert(info.created_ms);
                        if info.created_ms < *entry {
                            *entry = info.created_ms;
                        }
                    }
                }
                "source" => {
                    for w in words {
                        if w.chars().count() < 4 {
                            continue;
                        }
                        let entry = source_first.entry(w.clone()).or_insert(info.created_ms);
                        if info.created_ms < *entry {
                            *entry = info.created_ms;
                        }
                    }
                }
                _ => {}
            }
        }
        if own_first.is_empty() && source_first.is_empty() {
            return Ok(Vec::new());
        }
        let mut buckets: BTreeMap<(i32, u32), (i64, usize, usize)> = BTreeMap::new();
        for ms in own_first.values() {
            let (y, w, start) = week_key(*ms);
            let e = buckets.entry((y, w)).or_insert((start, 0, 0));
            e.0 = start;
            e.1 += 1;
        }
        for ms in source_first.values() {
            let (y, w, start) = week_key(*ms);
            let e = buckets.entry((y, w)).or_insert((start, 0, 0));
            e.0 = start;
            e.2 += 1;
        }
        let mut points: Vec<GrowthPoint> = Vec::new();
        let mut total = 0usize;
        let mut source_total = 0usize;
        for ((y, w), (start, new_words, source_new)) in buckets {
            total += new_words;
            source_total += source_new;
            points.push(GrowthPoint {
                week: week_label(y, w),
                start_ms: start,
                new_words,
                total_words: total,
                source_words: source_total,
            });
        }
        if points.len() > 26 {
            let drop = points.len() - 26;
            points.drain(0..drop);
        }
        Ok(points)
    }

    pub fn lexicon_word_card(&mut self, query: &str) -> Result<WordCard> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return Err(AswatthaError::InvalidArgument("empty word query".into()));
        }
        let mut lex = load_lexicon(self.root())?;
        let find = |lex: &Lexicon| -> Option<LexiconWord> {
            lex.words
                .iter()
                .find(|w| w.id == query || w.lemma.to_lowercase() == q || w.forms.iter().any(|f| f.form.to_lowercase() == q))
                .cloned()
        };
        let word = match find(&lex) {
            Some(w) => w,
            None => {
                lex = self.lexicon_build()?;
                find(&lex).ok_or_else(|| AswatthaError::InvalidArgument(format!("word not found: {query}")))?
            }
        };
        self.word_card_from(&lex, &word)
    }

    fn word_card_from(&mut self, lex: &Lexicon, word: &LexiconWord) -> Result<WordCard> {
        let now = now_ms();
        let word_by_id: HashMap<&str, &LexiconWord> = lex.words.iter().map(|w| (w.id.as_str(), w)).collect();
        let family = lex
            .families
            .iter()
            .find(|f| f.id == word.family_id)
            .map(|f| {
                let mut members = Vec::new();
                let mut member_ids = Vec::new();
                for id in &f.members {
                    if let Some(w) = word_by_id.get(id.as_str()) {
                        members.push(w.lemma.clone());
                        member_ids.push(id.clone());
                    }
                }
                FamilyView {
                    id: f.id.clone(),
                    root: f.root.clone(),
                    size: members.len(),
                    members,
                    member_ids,
                }
            })
            .unwrap_or_else(|| FamilyView {
                id: word.family_id.clone(),
                root: word.family_root.clone(),
                members: vec![word.lemma.clone()],
                member_ids: vec![word.id.clone()],
                size: 1,
            });
        let family_members: Vec<WordSummary> = family
            .member_ids
            .iter()
            .filter_map(|id| word_by_id.get(id.as_str()).map(|w| WordSummary::from_word(w, now)))
            .collect();

        // Where used: query the token index for every form of the word.
        let norms: Vec<String> = word.forms.iter().map(|f| f.form.clone()).collect();
        let rows: Vec<TokenRow> = self.index.word_tokens_for_norms(&norms)?;
        let infos = self.index.all_note_info()?;
        let info_by_id: HashMap<String, NoteInfoRow> =
            infos.into_iter().map(|i| (i.id.clone(), i)).collect();
        let mut grouped: BTreeMap<(String, String), usize> = BTreeMap::new();
        for row in rows {
            *grouped.entry((row.note_id, row.block_id)).or_default() += 1;
        }
        let mut block_cache: HashMap<String, HashMap<String, String>> = HashMap::new();
        let mut occurrences: Vec<WordOccurrence> = Vec::new();
        for ((note_id, block_id), count) in grouped {
            let Some(info) = info_by_id.get(&note_id) else { continue };
            let texts = block_cache.entry(note_id.clone()).or_insert_with(|| {
                let mut map = HashMap::new();
                if let Ok(doc) = self.load_doc(&note_id) {
                    let blocks = doc.blocks();
                    let choices = doc.choices();
                    for (bid, meta) in &blocks {
                        let tid = choices.get(bid).cloned().unwrap_or_else(|| meta.default_take.clone());
                        if let Some(t) = doc.take_text(&tid) {
                            map.insert(bid.clone(), t);
                        }
                    }
                }
                map
            });
            let text = texts.get(&block_id).cloned().unwrap_or_default();
            let needle = word
                .forms
                .iter()
                .map(|f| f.form.as_str())
                .find(|f| text.to_lowercase().contains(&f.to_lowercase()))
                .unwrap_or(word.lemma.as_str());
            occurrences.push(WordOccurrence {
                note_id: info.id.clone(),
                note_title: info.title.clone(),
                note_path: info.path.clone(),
                note_kind: note_kind(info.note_type.as_deref(), &info.path).to_string(),
                block_id,
                count,
                snippet: snippet_around(&text, needle),
                at: info.updated_ms,
            });
        }
        let rank = |k: &str| match k {
            "own" => 0,
            "literature" => 1,
            _ => 2,
        };
        occurrences.sort_by(|a, b| {
            rank(&a.note_kind)
                .cmp(&rank(&b.note_kind))
                .then_with(|| b.at.cmp(&a.at))
                .then_with(|| a.note_title.cmp(&b.note_title))
                .then_with(|| a.block_id.cmp(&b.block_id))
        });
        occurrences.truncate(80);

        let mut encounters: Vec<Encounter> = lex
            .encounters
            .iter()
            .filter(|e| e.word_id == word.id)
            .cloned()
            .collect();
        encounters.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
        encounters.truncate(24);

        let etymology = etymology::etymology_of(&word.lemma);
        let links = self.word_links(lex, word, etymology.as_ref(), &occurrences)?;
        Ok(WordCard {
            word: WordSummary::from_word(word, now),
            family,
            family_members,
            occurrences,
            encounters,
            review: word.review.clone(),
            etymology,
            links: Some(links),
        })
    }

    pub fn lexicon_lookup(&mut self, input: LexiconLookupInput) -> Result<WordCard> {
        let raw = input.word.trim().to_lowercase();
        if raw.is_empty() {
            return Err(AswatthaError::InvalidArgument("a word is required".into()));
        }
        let now = now_ms();
        let mut lex = self.lexicon_build()?;
        let lemma = morphology::lemma_of(&raw, None);
        let wid = word_id(&lemma);
        let idx = lex.words.iter().position(|w| w.id == wid || w.lemma == lemma || w.forms.iter().any(|f| f.form == raw));
        let wid = if let Some(i) = idx {
            let w = &mut lex.words[i];
            w.looked_up = true;
            w.mastery = derive_mastery(w.use_count, w.use_blocks, w.looked_up, w.recalled);
            if w.review.last_reviewed_at.is_none() && w.mastery != Mastery::Owned {
                w.review.enabled = true;
                if w.review.due_at == 0 {
                    w.review.due_at = now;
                }
            }
            w.id.clone()
        } else {
            let root = morphology::family_root(&lemma, None);
            let fid = family_id(&root);
            let pos = morphology::pos_of(&lemma);
            let word = LexiconWord {
                id: wid.clone(),
                lemma: lemma.clone(),
                forms: vec![WordForm {
                    form: raw.clone(),
                    pos,
                    count: 0,
                    observed: true,
                }],
                family_id: fid.clone(),
                family_root: root.clone(),
                gloss: None,
                first_seen_at: now,
                mastery: Mastery::LookedUp,
                band: frequency::band_for(&lemma, std::slice::from_ref(&raw)),
                source_count: 0,
                use_count: 0,
                use_notes: 0,
                use_blocks: 0,
                last_used_at: None,
                looked_up: true,
                recalled: false,
                added_manually: false,
                ignored: false,
                review: ReviewState::new_card(now),
            };
            lex.words.push(word);
            if let Some(f) = lex.families.iter_mut().find(|f| f.id == fid) {
                if !f.members.contains(&wid) {
                    f.members.push(wid.clone());
                }
            } else {
                lex.families.push(WordFamily {
                    id: fid,
                    root,
                    members: vec![wid.clone()],
                });
            }
            wid
        };
        let ref_kind = if input.source_id.is_some() {
            "source"
        } else if input.block_id.is_some() {
            "block"
        } else {
            "lookup"
        };
        let ref_id = input
            .source_id
            .or(input.block_id)
            .unwrap_or_else(|| "manual".to_string());
        let snippet = input.snippet.unwrap_or_else(|| raw.clone());
        lex.encounters.push(Encounter {
            id: new_prefixed("enc_"),
            word_id: wid.clone(),
            ref_kind: ref_kind.to_string(),
            ref_id,
            snippet,
            at: now,
        });
        lex.updated_at = now;
        save_lexicon(self.root(), &lex)?;
        let word = lex.words.iter().find(|w| w.id == wid).cloned().unwrap();
        self.word_card_from(&lex, &word)
    }

    pub fn lexicon_add(&mut self, word: &str, gloss: Option<&str>) -> Result<WordCard> {
        let raw = word.trim().to_lowercase();
        if raw.is_empty() {
            return Err(AswatthaError::InvalidArgument("a word is required".into()));
        }
        let now = now_ms();
        let mut lex = self.lexicon_build()?;
        let lemma = morphology::lemma_of(&raw, None);
        let wid = word_id(&lemma);
        if let Some(w) = lex.words.iter_mut().find(|w| w.id == wid || w.lemma == lemma) {
            w.added_manually = true;
            if let Some(g) = gloss {
                w.gloss = Some(g.trim().to_string()).filter(|g| !g.is_empty());
            }
            if w.review.last_reviewed_at.is_none() && w.mastery != Mastery::Owned {
                w.review.enabled = true;
                if w.review.due_at == 0 {
                    w.review.due_at = now;
                }
            }
        } else {
            let root = morphology::family_root(&lemma, None);
            let fid = family_id(&root);
            let pos = morphology::pos_of(&lemma);
            lex.words.push(LexiconWord {
                id: wid.clone(),
                lemma: lemma.clone(),
                forms: vec![WordForm {
                    form: raw.clone(),
                    pos,
                    count: 0,
                    observed: true,
                }],
                family_id: fid.clone(),
                family_root: root.clone(),
                gloss: gloss.map(|g| g.trim().to_string()).filter(|g| !g.is_empty()),
                first_seen_at: now,
                mastery: Mastery::Seen,
                band: frequency::band_for(&lemma, std::slice::from_ref(&raw)),
                source_count: 0,
                use_count: 0,
                use_notes: 0,
                use_blocks: 0,
                last_used_at: None,
                looked_up: false,
                recalled: false,
                added_manually: true,
                ignored: false,
                review: ReviewState::new_card(now),
            });
            if let Some(f) = lex.families.iter_mut().find(|f| f.id == fid) {
                if !f.members.contains(&wid) {
                    f.members.push(wid.clone());
                }
            } else {
                lex.families.push(WordFamily {
                    id: fid,
                    root,
                    members: vec![wid.clone()],
                });
            }
        }
        lex.updated_at = now;
        save_lexicon(self.root(), &lex)?;
        let word = lex.words.iter().find(|w| w.id == wid || w.lemma == lemma).cloned().unwrap();
        self.word_card_from(&lex, &word)
    }

    pub fn lexicon_set_gloss(&mut self, word_id: &str, gloss: Option<&str>) -> Result<WordCard> {
        let mut lex = load_lexicon(self.root())?;
        let Some(w) = lex.words.iter_mut().find(|w| w.id == word_id) else {
            return Err(AswatthaError::InvalidArgument(format!("word not found: {word_id}")));
        };
        w.gloss = gloss.map(|g| g.trim().to_string()).filter(|g| !g.is_empty());
        lex.updated_at = now_ms();
        save_lexicon(self.root(), &lex)?;
        let word = lex.words.iter().find(|w| w.id == word_id).cloned().unwrap();
        self.word_card_from(&lex, &word)
    }

    pub fn lexicon_review(&mut self, input: LexiconReviewInput) -> Result<WordCard> {
        let now = input.now_ms.unwrap_or_else(now_ms);
        let grade = input.grade.trim().to_lowercase();
        let grade = match grade.as_str() {
            "again" | "forgot" | "fail" => "again",
            "hard" => "hard",
            "good" | "remembered" | "ok" => "good",
            "easy" => "easy",
            other => {
                return Err(AswatthaError::InvalidArgument(format!(
                    "unknown review grade: {other} (use again, hard, good or easy)"
                )))
            }
        };
        let mut lex = load_lexicon(self.root())?;
        let Some(w) = lex
            .words
            .iter_mut()
            .find(|w| w.id == input.word_id || w.lemma == input.word_id.to_lowercase())
        else {
            return Err(AswatthaError::InvalidArgument(format!("word not found: {}", input.word_id)));
        };
        {
            let r = &mut w.review;
            r.enabled = true;
            r.last_reviewed_at = Some(now);
            r.last_grade = Some(grade.to_string());
            match grade {
                "again" => {
                    r.lapses += 1;
                    r.reps = 0;
                    r.interval_days = 10.0 / 1440.0;
                    r.ease = (r.ease - 0.2).max(1.3);
                    w.recalled = false;
                }
                "hard" => {
                    r.reps += 1;
                    r.interval_days = if r.reps <= 1 { 1.0 } else { (r.interval_days * 1.2).max(1.0) };
                    r.ease = (r.ease - 0.15).max(1.3);
                    w.recalled = true;
                }
                "good" => {
                    r.reps += 1;
                    r.interval_days = match r.reps {
                        1 => 1.0,
                        2 => 3.0,
                        _ => (r.interval_days * r.ease).max(1.0),
                    };
                    w.recalled = true;
                }
                "easy" => {
                    r.reps += 1;
                    r.interval_days = match r.reps {
                        1 => 3.0,
                        _ => (r.interval_days * r.ease * 1.3).max(1.0),
                    };
                    r.ease = (r.ease + 0.15).min(3.5);
                    w.recalled = true;
                }
                _ => {}
            }
            r.due_at = now + (r.interval_days * DAY_MS as f32).round() as i64;
            w.mastery = derive_mastery(w.use_count, w.use_blocks, w.looked_up, w.recalled);
            if w.mastery == Mastery::Owned {
                w.review.enabled = false;
            }
        }
        lex.updated_at = now;
        save_lexicon(self.root(), &lex)?;
        let word = lex.words.iter().find(|w| w.id == input.word_id || w.lemma == input.word_id.to_lowercase()).cloned().unwrap();
        self.word_card_from(&lex, &word)
    }
}
