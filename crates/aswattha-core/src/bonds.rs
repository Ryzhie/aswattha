//! Bonds & clusters — auto-bonding and community detection (framework §2.7).
//!
//! Blocks are compared with a local similarity pipeline:
//! * a pluggable [`EmbeddingProvider`] (baseline [`TfIdfProvider`], optional
//!   offline [`LocalEmbeddingProvider`] loaded from a word-vector text file);
//! * content-token Jaccard overlap, shared bigram phrases and rare-term boost.
//!
//! A bond is recorded when the same idea recurs across contexts above a
//! threshold with a confidence derived from the evidence. Bond kinds:
//! `bond` (same idea), `similar` (shared terms), `contrasts` (counterpoint).
//! Clusters are communities found by deterministic Louvain modularity
//! optimisation over the non-contrast bond graph; cluster ids hash the
//! earliest block id so they are stable across rebuilds.
//!
//! Bonds live in the derived SQLite index (rebuildable) and are written to
//! the graph export (`Graph.bonds`, `Graph.clusters` plus aggregated
//! note-level `bond`/`similar`/`contrasts` edges).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::{AswatthaError, Result};
use crate::model::{Graph, GraphEdge};
use crate::store::sha256_hex;
use crate::tokenize::{tokenize, TokenKind};
use crate::vault::Vault;

// ----- public types -----------------------------------------------------

/// Typed bond kinds written to the graph export.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BondKind {
    /// The same idea recurs across contexts (framework `same`).
    Bond,
    /// Shared terms / related idea.
    Similar,
    /// Counterpoint: shared topic, opposite stance or negation.
    Contrasts,
}

impl BondKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            BondKind::Bond => "bond",
            BondKind::Similar => "similar",
            BondKind::Contrasts => "contrasts",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "bond" | "same" => Some(BondKind::Bond),
            "similar" => Some(BondKind::Similar),
            "contrasts" | "contrast" => Some(BondKind::Contrasts),
            _ => None,
        }
    }
}

/// A shared content term with its corpus IDF.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SharedTerm {
    pub token: String,
    pub idf: f64,
}

/// Why two blocks are bonded.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BondEvidence {
    pub shared_tokens: Vec<SharedTerm>,
    pub shared_phrases: Vec<String>,
    pub tfidf_cosine: f64,
    pub jaccard: f64,
    pub phrase_overlap: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedding_similarity: Option<f64>,
    pub provider: String,
    pub explanation: String,
}

/// A typed, weighted, evidenced edge between two blocks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Bond {
    pub id: String,
    pub from_block_id: String,
    pub to_block_id: String,
    pub from_note_id: String,
    pub to_note_id: String,
    pub kind: BondKind,
    /// Raw similarity score in 0..1.
    pub score: f64,
    /// Evidence-weighted confidence in 0..1.
    pub confidence: f64,
    pub evidence: BondEvidence,
    /// When the bond could first exist: the later block's creation time.
    pub formed_at: i64,
    pub cross_note: bool,
}

/// A bond-connected community of blocks = an idea.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Cluster {
    /// `cl_` + hash of the earliest block id (stable across rebuilds).
    pub id: String,
    /// User-given name, when one exists (never auto-named).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub block_ids: Vec<String>,
    pub note_ids: Vec<String>,
    pub size: usize,
    /// Average weight of internal bonds (0..1).
    pub cohesion: f64,
    /// Most distinctive shared terms.
    pub keywords: Vec<String>,
    pub formed_at: i64,
}

/// A note-level similarity result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteSimilarity {
    pub note_id: String,
    pub title: String,
    pub score: f64,
    pub shared_tokens: Vec<String>,
}

/// Summary of a bond recomputation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BondReport {
    pub blocks: usize,
    pub pairs_evaluated: usize,
    pub bonds: usize,
    pub same: usize,
    pub similar: usize,
    pub contrasts: usize,
    pub clusters: usize,
    pub provider: String,
}

/// Thresholds for bond detection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BondConfig {
    /// Minimum similarity score for a `similar` bond.
    pub similar_threshold: f64,
    /// Minimum similarity score for a `bond` (same idea).
    pub same_threshold: f64,
    /// Minimum confidence after evidence weighting.
    pub min_confidence: f64,
    /// Maximum bonds kept per block (strongest first).
    pub max_bonds_per_block: usize,
    /// Require at least this many shared content tokens (unless a shared
    /// phrase or a rare term carries the pair).
    pub min_shared_tokens: usize,
    /// W55 — weight of the semantic (MiniLM) cosine in the similarity blend,
    /// 0.0..=1.0. Modest by default; 0 keeps the lexical Gardener only.
    pub semantic_weight: f64,
}

impl Default for BondConfig {
    fn default() -> Self {
        Self {
            similar_threshold: 0.30,
            same_threshold: 0.55,
            min_confidence: 0.26,
            max_bonds_per_block: 8,
            min_shared_tokens: 2,
            semantic_weight: 0.30,
        }
    }
}

// ----- sparse embeddings + providers -----------------------------------

/// A sparse, L2-normalised embedding vector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct SparseVector {
    pub dim: usize,
    /// `(index, weight)` sorted by index.
    pub entries: Vec<(u32, f32)>,
}

impl SparseVector {
    pub fn from_dense(v: &[f32]) -> Self {
        let mut entries: Vec<(u32, f32)> = v
            .iter()
            .enumerate()
            .filter(|(_, x)| x.abs() > 1e-9)
            .map(|(i, x)| (i as u32, *x))
            .collect();
        let norm = entries.iter().map(|(_, x)| (*x as f64) * (*x as f64)).sum::<f64>().sqrt();
        if norm > 0.0 {
            for (_, x) in &mut entries {
                *x = (*x as f64 / norm) as f32;
            }
        }
        SparseVector {
            dim: v.len(),
            entries,
        }
    }

    pub fn from_pairs(mut entries: Vec<(u32, f32)>, dim: usize) -> Self {
        entries.sort_by_key(|(i, _)| *i);
        // merge duplicates
        let mut merged: Vec<(u32, f32)> = Vec::with_capacity(entries.len());
        for (i, w) in entries {
            if let Some(last) = merged.last_mut() {
                if last.0 == i {
                    last.1 += w;
                    continue;
                }
            }
            merged.push((i, w));
        }
        let norm = merged
            .iter()
            .map(|(_, x)| (*x as f64) * (*x as f64))
            .sum::<f64>()
            .sqrt();
        if norm > 0.0 {
            for (_, x) in &mut merged {
                *x = (*x as f64 / norm) as f32;
            }
        }
        SparseVector { dim, entries: merged }
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Cosine similarity of two L2-normalised sparse vectors (0..1).
    pub fn cosine(&self, other: &SparseVector) -> f64 {
        if self.entries.is_empty() || other.entries.is_empty() {
            return 0.0;
        }
        let mut i = 0usize;
        let mut j = 0usize;
        let mut dot = 0.0f64;
        while i < self.entries.len() && j < other.entries.len() {
            let (ia, wa) = self.entries[i];
            let (ib, wb) = other.entries[j];
            if ia == ib {
                dot += (wa as f64) * (wb as f64);
                i += 1;
                j += 1;
            } else if ia < ib {
                i += 1;
            } else {
                j += 1;
            }
        }
        dot.clamp(0.0, 1.0)
    }
}

/// A document prepared for the similarity pipeline.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BondDoc {
    pub block_id: String,
    pub note_id: String,
    pub text: String,
    /// Normalised content tokens (stemmed, stopwords removed), with repeats.
    pub tokens: Vec<String>,
    /// Contiguous content bigram phrases (stemmed, space-joined).
    pub phrases: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub kind: String,
}

/// Pluggable embedding backend. The corpus is passed in so corpus-level
/// baselines (TF-IDF) can compute IDF; vectors are aligned with `docs`.
pub trait EmbeddingProvider: Send + Sync {
    fn name(&self) -> &str;
    fn available(&self) -> bool {
        true
    }
    fn embed_corpus(&self, docs: &[BondDoc]) -> Vec<SparseVector>;
}

/// Local TF-IDF baseline (always available, no model, no network).
#[derive(Debug, Clone, Default)]
pub struct TfIdfProvider {
    pub max_features: Option<usize>,
}

impl TfIdfProvider {
    pub fn new() -> Self {
        Self::default()
    }
}

impl EmbeddingProvider for TfIdfProvider {
    fn name(&self) -> &str {
        "tfidf"
    }

    fn embed_corpus(&self, docs: &[BondDoc]) -> Vec<SparseVector> {
        let n = docs.len().max(1) as f64;
        let mut df: HashMap<&str, usize> = HashMap::new();
        for d in docs {
            let uniq: HashSet<&str> = d.tokens.iter().map(|s| s.as_str()).collect();
            for t in uniq {
                *df.entry(t).or_insert(0) += 1;
            }
        }
        let mut terms: Vec<&str> = df.keys().copied().collect();
        terms.sort_unstable();
        if let Some(max) = self.max_features {
            if terms.len() > max {
                terms.sort_by(|a, b| df[b].cmp(&df[a]).then_with(|| a.cmp(b)));
                terms.truncate(max);
                terms.sort_unstable();
            }
        }
        let index: HashMap<&str, u32> = terms
            .iter()
            .enumerate()
            .map(|(i, t)| (*t, i as u32))
            .collect();
        let idf: Vec<f64> = terms
            .iter()
            .map(|t| ((n + 1.0) / (*df.get(t).unwrap_or(&0) as f64 + 1.0)).ln() + 1.0)
            .collect();
        docs.iter()
            .map(|d| {
                let mut tf: HashMap<u32, f64> = HashMap::new();
                for t in &d.tokens {
                    if let Some(i) = index.get(t.as_str()) {
                        *tf.entry(*i).or_insert(0.0) += 1.0;
                    }
                }
                let len = d.tokens.len().max(1) as f64;
                let entries: Vec<(u32, f32)> = tf
                    .into_iter()
                    .map(|(i, c)| (i, ((c / len) * idf[i as usize]) as f32))
                    .collect();
                SparseVector::from_pairs(entries, terms.len())
            })
            .collect()
    }
}

/// Optional offline embedding backend: word vectors loaded from a local
/// text file in word2vec/GloVe format (`word v1 v2 ...`). No network.
#[derive(Debug, Clone, Default)]
pub struct LocalEmbeddingProvider {
    vectors: HashMap<String, Vec<f32>>,
    dim: usize,
    source: String,
}

impl LocalEmbeddingProvider {
    pub fn from_file(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)?;
        let mut vectors: HashMap<String, Vec<f32>> = HashMap::new();
        let mut dim = 0usize;
        for line in text.lines() {
            let mut parts = line.split_whitespace();
            let Some(word) = parts.next() else { continue };
            let vals: Vec<f32> = parts.filter_map(|p| p.parse::<f32>().ok()).collect();
            if vals.is_empty() {
                continue;
            }
            if dim == 0 {
                dim = vals.len();
            }
            if vals.len() != dim {
                continue;
            }
            vectors.insert(word.to_lowercase(), vals);
        }
        if vectors.is_empty() {
            return Err(AswatthaError::InvalidArgument(format!(
                "no word vectors found in {}",
                path.display()
            )));
        }
        Ok(LocalEmbeddingProvider {
            vectors,
            dim,
            source: path.display().to_string(),
        })
    }

    /// Look for a local embedding file: `ASWATTHA_EMBEDDINGS`, then
    /// `<vault>/.aswattha/embeddings.txt`, then
    /// `~/.local/share/aswattha/embeddings.txt`. Returns `None` when absent.
    pub fn discover(vault_root: Option<&Path>) -> Option<Self> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(p) = std::env::var_os("ASWATTHA_EMBEDDINGS") {
            candidates.push(PathBuf::from(p));
        }
        if let Some(root) = vault_root {
            candidates.push(root.join(".aswattha").join("embeddings.txt"));
        }
        if let Some(home) = std::env::var_os("HOME") {
            candidates.push(
                PathBuf::from(home)
                    .join(".local/share/aswattha/embeddings.txt"),
            );
        }
        for p in candidates {
            if p.is_file() {
                if let Ok(provider) = Self::from_file(&p) {
                    return Some(provider);
                }
            }
        }
        None
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn len(&self) -> usize {
        self.vectors.len()
    }

    pub fn is_empty(&self) -> bool {
        self.vectors.is_empty()
    }
}

impl EmbeddingProvider for LocalEmbeddingProvider {
    fn name(&self) -> &str {
        "local-embeddings"
    }

    fn available(&self) -> bool {
        !self.vectors.is_empty()
    }

    fn embed_corpus(&self, docs: &[BondDoc]) -> Vec<SparseVector> {
        docs.iter()
            .map(|d| {
                let mut sum = vec![0.0f64; self.dim];
                let mut hits = 0usize;
                for t in &d.tokens {
                    if let Some(v) = self.vectors.get(t) {
                        for (i, x) in v.iter().enumerate() {
                            sum[i] += *x as f64;
                        }
                        hits += 1;
                    }
                }
                if hits == 0 || self.dim == 0 {
                    return SparseVector {
                        dim: self.dim,
                        entries: vec![],
                    };
                }
                let dense: Vec<f32> = sum.into_iter().map(|x| x as f32).collect();
                SparseVector::from_dense(&dense)
            })
            .collect()
    }
}

// ----- text normalisation ----------------------------------------------

macro_rules! stop_set {
    ($name:ident, $list:expr) => {
        fn $name() -> &'static HashSet<&'static str> {
            static SET: std::sync::OnceLock<HashSet<&'static str>> = std::sync::OnceLock::new();
            SET.get_or_init(|| $list.iter().copied().collect())
        }
    };
}

stop_set!(
    stopwords,
    &[
        "a", "an", "the", "this", "that", "these", "those", "my", "your", "his", "her", "its",
        "our", "their", "some", "any", "each", "every", "no", "either", "neither", "another",
        "both", "all", "few", "many", "much", "more", "most", "several", "such", "i", "me",
        "mine", "myself", "you", "yours", "yourself", "yourselves", "he", "him", "himself", "she",
        "hers", "herself", "it", "itself", "we", "us", "ours", "ourselves", "they", "them",
        "theirs", "themselves", "who", "whom", "whose", "which", "what", "someone", "somebody",
        "something", "anyone", "anybody", "anything", "everyone", "everybody", "everything",
        "nobody", "nothing", "none", "oneself", "one", "about", "above", "across", "after",
        "against", "along", "alongside", "amid", "amidst", "among", "amongst", "around", "as",
        "at", "before", "behind", "below", "beneath", "beside", "besides", "between", "beyond",
        "by", "despite", "down", "during", "except", "for", "from", "in", "inside", "into", "like",
        "near", "of", "off", "on", "onto", "out", "outside", "over", "past", "per", "regarding",
        "round", "through", "throughout", "till", "to", "toward", "towards", "under", "underneath",
        "unlike", "up", "upon", "via", "with", "within", "without", "versus", "vs", "and", "or",
        "but", "nor", "so", "yet", "because", "since", "although", "though", "while", "whereas",
        "if", "unless", "until", "when", "whenever", "where", "wherever", "whether", "than",
        "once", "lest", "provided", "plus", "am", "is", "are", "was", "were", "be", "been",
        "being", "have", "has", "had", "having", "do", "does", "did", "done", "doing", "will",
        "would", "shall", "should", "can", "could", "may", "might", "must", "ought", "dare", "let",
        "not", "never", "always", "often", "sometimes", "usually", "rarely", "seldom", "already",
        "still", "soon", "now", "then", "here", "there", "why", "how", "very", "quite", "too",
        "also", "just", "only", "even", "ever", "again", "together", "away", "back", "almost",
        "enough", "well", "really", "perhaps", "maybe", "probably", "possibly", "certainly",
        "definitely", "actually", "indeed", "instead", "rather", "somewhat", "somehow", "anyway",
        "however", "therefore", "hence", "thus", "consequently", "accordingly", "moreover",
        "furthermore", "nevertheless", "nonetheless", "meanwhile", "otherwise", "finally",
        "eventually", "immediately", "suddenly", "first", "second", "third", "last", "next",
        "new", "old", "good", "bad", "big", "small", "large", "little", "long", "short", "high",
        "low", "great", "own", "other", "same", "different", "early", "late", "young", "important",
        "public", "private", "real", "best", "better", "worse", "worst", "free", "full", "true",
        "false", "able", "sure", "clear", "simple", "complex", "hard", "easy", "strong", "weak",
        "main", "key", "rare", "common", "proper", "certain", "likely", "possible", "necessary",
        "useful", "careful", "single", "double", "multiple", "whole", "entire", "complete",
        "direct", "general", "specific", "particular", "exact", "precise", "abstract", "concrete",
        "empty", "valid", "correct", "wrong", "right", "left", "top", "bottom", "inner", "outer",
        "central", "modern", "recent", "future", "past", "current", "ongoing", "following",
        "leading", "working", "living", "written", "spoken", "given", "known", "called", "defined",
        "connected", "repeated", "recurring", "shared", "linked", "one", "two", "three", "four",
        "five", "six", "seven", "eight", "nine", "ten", "e", "g", "i", "eg", "ie"
    ]
);

/// Light suffix stemmer so `converts`/`convert` and `cards`/`card` match.
pub fn stem(norm: &str) -> String {
    if norm.chars().count() <= 3 {
        return norm.to_string();
    }
    if let Some(base) = norm.strip_suffix("ies") {
        if base.chars().count() >= 2 {
            return format!("{base}y");
        }
    }
    for suffix in ["sses", "shes", "ches", "xes", "zes", "ses"] {
        if norm.ends_with(suffix) && norm.chars().count() > suffix.len() + 1 {
            return norm[..norm.len() - 2].to_string();
        }
    }
    if norm.ends_with('s')
        && !norm.ends_with("ss")
        && !norm.ends_with("is")
        && !norm.ends_with("us")
        && norm.chars().count() > 3
    {
        return norm[..norm.len() - 1].to_string();
    }
    norm.to_string()
}

/// Content tokens of a block: word tokens, lowercased, stopwords removed,
/// lightly stemmed. Returns `(content tokens with repeats, raw content bigram
/// phrases)`.
pub fn content_terms(text: &str) -> (Vec<String>, Vec<String>) {
    let raw = tokenize(text);
    let mut words: Vec<(String, bool)> = Vec::new();
    for t in &raw {
        match t.kind {
            TokenKind::Word => {
                let norm = t.norm.clone();
                if norm.chars().count() < 2 || stopwords().contains(norm.as_str()) {
                    words.push((String::new(), false));
                } else {
                    words.push((stem(&norm), true));
                }
            }
            TokenKind::Number => words.push((String::new(), false)),
            TokenKind::Punctuation => words.push((String::new(), false)),
            _ => words.push((String::new(), false)),
        }
    }
    let tokens: Vec<String> = words
        .iter()
        .filter(|(t, keep)| *keep && !t.is_empty())
        .map(|(t, _)| t.clone())
        .collect();
    let mut phrases: Vec<String> = Vec::new();
    for w in words.windows(2) {
        if w[0].1 && w[1].1 && !w[0].0.is_empty() && !w[1].0.is_empty() {
            phrases.push(format!("{} {}", w[0].0, w[1].0));
        }
    }
    (tokens, phrases)
}

fn has_contrast_marker(text: &str) -> bool {
    let lower = text.trim().to_lowercase();
    if lower.starts_with("but ")
        || lower.starts_with("however")
        || lower.starts_with("yet ")
        || lower.starts_with("whereas")
        || lower.starts_with("although")
        || lower.starts_with("though")
        || lower.starts_with("despite")
        || lower.starts_with("unlike")
        || lower.starts_with("instead")
        || lower.starts_with("in contrast")
        || lower.starts_with("on the other hand")
        || lower.starts_with("nevertheless")
        || lower.starts_with("nonetheless")
    {
        return true;
    }
    lower.contains(" not ")
        || lower.contains(" never ")
        || lower.contains(" cannot ")
        || lower.contains(" isn't ")
        || lower.contains(" aren't ")
        || lower.contains(" don't ")
        || lower.contains(" doesn't ")
        || lower.contains(" doesn’t ")
        || lower.contains(" isn’t ")
        || lower.contains(" won't ")
        || lower.contains(" isn’t ")
        || lower.contains(" no ")
}

fn has_negation(text: &str) -> bool {
    let lower = format!(" {} ", text.to_lowercase());
    lower.contains(" not ")
        || lower.contains(" never ")
        || lower.contains(" cannot ")
        || lower.contains(" no ")
        || lower.contains(" none ")
        || lower.contains(" nothing ")
        || lower.contains(" isn't ")
        || lower.contains(" aren't ")
        || lower.contains(" don't ")
        || lower.contains(" doesn't ")
        || lower.contains(" won't ")
        || lower.contains(" isn’t ")
        || lower.contains(" doesn’t ")
        || lower.contains(" don’t ")
}

fn bond_id(from_block: &str, to_block: &str) -> String {
    let hash = sha256_hex(format!("{from_block}|{to_block}").as_bytes());
    format!("bnd_{}", &hash[..16])
}

// ----- bond computation -------------------------------------------------

/// Build `BondDoc`s from the indexed block texts.
fn load_bond_docs(conn: &Connection) -> Result<Vec<BondDoc>> {
    let mut stmt = conn.prepare(
        "SELECT b.note_id, b.block_id, b.text, b.kind, b.created_at, b.updated_at
         FROM block_texts b JOIN notes n ON n.id = b.note_id
         ORDER BY b.note_id, b.block_id",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, i64>(5)?,
        ))
    })?;
    let mut docs = Vec::new();
    for r in rows {
        let (note_id, block_id, text, kind, created_at, updated_at) = r?;
        if kind == "heading" {
            continue;
        }
        let (tokens, phrases) = content_terms(&text);
        if tokens.len() < 2 {
            continue;
        }
        docs.push(BondDoc {
            block_id,
            note_id,
            text,
            tokens,
            phrases,
            created_at,
            updated_at,
            kind,
        });
    }
    Ok(docs)
}

fn idf_map(docs: &[BondDoc]) -> HashMap<String, f64> {
    let n = docs.len().max(1) as f64;
    let mut df: HashMap<&str, usize> = HashMap::new();
    for d in docs {
        let uniq: HashSet<&str> = d.tokens.iter().map(|s| s.as_str()).collect();
        for t in uniq {
            *df.entry(t).or_insert(0) += 1;
        }
    }
    df.into_iter()
        .map(|(t, c)| (t.to_string(), ((n + 1.0) / (c as f64 + 1.0)).ln() + 1.0))
        .collect()
}

/// Number of block pairs that share at least one content token.
fn candidate_pairs(docs: &[BondDoc]) -> usize {
    let mut postings: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, d) in docs.iter().enumerate() {
        let set: HashSet<&str> = d.tokens.iter().map(|s| s.as_str()).collect();
        for t in set {
            postings.entry(t).or_default().push(i);
        }
    }
    let mut pairs: HashSet<(usize, usize)> = HashSet::new();
    for post in postings.values() {
        for a in 0..post.len() {
            for b in (a + 1)..post.len() {
                let (i, j) = (post[a], post[b]);
                pairs.insert(if i < j { (i, j) } else { (j, i) });
            }
        }
    }
    pairs.len()
}

/// Compute bonds for a set of docs using a TF-IDF baseline plus an optional
/// local embedding provider.
pub fn detect_bonds(
    docs: &[BondDoc],
    local: Option<&LocalEmbeddingProvider>,
    config: &BondConfig,
) -> Vec<Bond> {
    detect_bonds_with_semantic(docs, local, None, config)
}

/// W55 — the Gardener with the local semantic engine in the blend. `semantic`
/// holds one dense vector per doc (from `SemanticEngine::embed`), aligned with
/// `docs`. The semantic cosine replaces TF-IDF in the blend by
/// `config.semantic_weight` (modest by default); everything else — shared
/// tokens, phrases, thresholds — is unchanged.
pub fn detect_bonds_with_semantic(
    docs: &[BondDoc],
    local: Option<&LocalEmbeddingProvider>,
    semantic: Option<&[Vec<f32>]>,
    config: &BondConfig,
) -> Vec<Bond> {
    if docs.len() < 2 {
        return Vec::new();
    }
    let tfidf = TfIdfProvider::new();
    let tfidf_vecs = tfidf.embed_corpus(docs);
    let local_vecs = local.filter(|l| l.available()).map(|l| l.embed_corpus(docs));
    let semantic = semantic.filter(|v| v.len() == docs.len());
    let weight = config.semantic_weight.clamp(0.0, 1.0);
    let provider_name = if semantic.is_some() {
        "tfidf+semantic"
    } else if local_vecs.is_some() {
        "tfidf+local-embeddings"
    } else {
        "tfidf"
    };
    let idf = idf_map(docs);

    // Token sets + postings for candidate generation and overlap.
    let token_sets: Vec<HashSet<&str>> = docs
        .iter()
        .map(|d| d.tokens.iter().map(|s| s.as_str()).collect())
        .collect();
    let phrase_sets: Vec<HashSet<&str>> = docs
        .iter()
        .map(|d| d.phrases.iter().map(|s| s.as_str()).collect())
        .collect();
    let mut postings: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, set) in token_sets.iter().enumerate() {
        for t in set {
            postings.entry(*t).or_default().push(i);
        }
    }
    let mut phrase_postings: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, set) in phrase_sets.iter().enumerate() {
        for p in set {
            phrase_postings.entry(*p).or_default().push(i);
        }
    }

    // Candidate pairs sharing at least one content token (or phrase).
    let mut pair_shared_tokens: HashMap<(usize, usize), usize> = HashMap::new();
    for post in postings.values() {
        for a in 0..post.len() {
            for b in (a + 1)..post.len() {
                let (i, j) = (post[a], post[b]);
                let key = if i < j { (i, j) } else { (j, i) };
                *pair_shared_tokens.entry(key).or_insert(0) += 1;
            }
        }
    }
    let mut pair_shared_phrases: HashMap<(usize, usize), usize> = HashMap::new();
    for post in phrase_postings.values() {
        for a in 0..post.len() {
            for b in (a + 1)..post.len() {
                let (i, j) = (post[a], post[b]);
                let key = if i < j { (i, j) } else { (j, i) };
                *pair_shared_phrases.entry(key).or_insert(0) += 1;
            }
        }
    }
    let mut candidates: Vec<Bond> = Vec::new();
    let mut keys: Vec<(usize, usize)> = pair_shared_tokens.keys().copied().collect();
    keys.sort_unstable();
    for (i, j) in keys {
        let a = &docs[i];
        let b = &docs[j];
        let shared_tokens = pair_shared_tokens.get(&(i, j)).copied().unwrap_or(0);
        let shared_phrases = pair_shared_phrases.get(&(i, j)).copied().unwrap_or(0);
        let set_a = &token_sets[i];
        let set_b = &token_sets[j];
        let union = set_a.len() + set_b.len() - shared_tokens;
        let jaccard = if union > 0 {
            shared_tokens as f64 / union as f64
        } else {
            0.0
        };
        let ph_union = phrase_sets[i].len() + phrase_sets[j].len() - shared_phrases;
        let phrase_overlap = if ph_union > 0 {
            shared_phrases as f64 / ph_union as f64
        } else {
            0.0
        };
        let tfidf_cosine = tfidf_vecs[i].cosine(&tfidf_vecs[j]);
        let emb_sim = local_vecs
            .as_ref()
            .map(|v| v[i].cosine(&v[j]))
            .filter(|s| *s > 0.0);
        let semantic_sim = semantic
            .and_then(|v| match (v.get(i), v.get(j)) {
                (Some(a), Some(b)) => Some(crate::semantic::cosine(a, b) as f64),
                _ => None,
            })
            .filter(|s| *s > 0.0);
        let cosine = match (semantic_sim, emb_sim) {
            (Some(s), _) => (1.0 - weight) * tfidf_cosine + weight * s,
            (None, Some(e)) => 0.5 * tfidf_cosine + 0.5 * e,
            (None, None) => tfidf_cosine,
        };
        // Shared tokens with IDF; rare-term boost.
        let mut shared_terms: Vec<SharedTerm> = set_a
            .intersection(set_b)
            .map(|t| SharedTerm {
                token: (*t).to_string(),
                idf: *idf.get(*t).unwrap_or(&1.0),
            })
            .collect();
        shared_terms.sort_by(|x, y| {
            y.idf
                .partial_cmp(&x.idf)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| x.token.cmp(&y.token))
        });
        let rare_shared = shared_terms.iter().filter(|t| t.idf >= 1.5).count();
        let rare_boost = 0.04 * rare_shared.min(3) as f64;
        let shared_ratio = (shared_tokens.min(4) as f64) / 4.0;
        let score = (0.45 * cosine
            + 0.35 * jaccard
            + 0.15 * phrase_overlap
            + 0.05 * shared_ratio
            + rare_boost)
            .clamp(0.0, 1.0);

        // Contrast detection: shared topic + opposing stance/negation.
        let a_contrast = has_contrast_marker(&a.text);
        let b_contrast = has_contrast_marker(&b.text);
        let a_neg = has_negation(&a.text);
        let b_neg = has_negation(&b.text);
        let contrasting = (a_contrast != b_contrast || a_neg != b_neg)
            && shared_tokens >= 1
            && (shared_terms.first().map(|t| t.idf >= 1.3).unwrap_or(false)
                || shared_tokens >= 2
                || shared_phrases >= 1);

        let evidence_ok = shared_tokens >= config.min_shared_tokens
            || shared_phrases >= 1
            || shared_terms.first().map(|t| t.idf >= 1.9).unwrap_or(false)
            || (contrasting && shared_tokens >= 1);

        let same_note = a.note_id == b.note_id;
        let kind = if contrasting && score >= 0.20 {
            BondKind::Contrasts
        } else if score >= config.same_threshold
            || (jaccard >= 0.55 && shared_tokens >= 3)
        {
            BondKind::Bond
        } else if score >= config.similar_threshold {
            BondKind::Similar
        } else {
            continue;
        };
        if !evidence_ok {
            continue;
        }
        // Same-note pairs need stronger evidence (same context shares words).
        if same_note && kind != BondKind::Bond && score < config.same_threshold * 0.85 {
            continue;
        }
        let confidence = (score * (0.9 + 0.1 * (shared_tokens.min(4) as f64) / 4.0)
            + if shared_phrases > 0 { 0.02 } else { 0.0 })
            .clamp(0.0, 1.0);
        if confidence < config.min_confidence {
            continue;
        }
        // Order endpoints deterministically: earlier block first.
        let (from_doc, to_doc, from_i, to_i) = if (a.created_at, &a.block_id) <= (b.created_at, &b.block_id) {
            (a, b, i, j)
        } else {
            (b, a, j, i)
        };
        let mut phrases: Vec<String> = phrase_sets[from_i]
            .intersection(&phrase_sets[to_i])
            .map(|s| s.to_string())
            .collect();
        phrases.sort();
        phrases.truncate(6);
        let shared_for_evidence: Vec<SharedTerm> = shared_terms.iter().take(8).cloned().collect();
        let explanation = build_explanation(
            &shared_for_evidence,
            &phrases,
            tfidf_cosine,
            jaccard,
            phrase_overlap,
            semantic_sim.or(emb_sim),
        );
        let id = bond_id(&from_doc.block_id, &to_doc.block_id);
        candidates.push(Bond {
            id,
            from_block_id: from_doc.block_id.clone(),
            to_block_id: to_doc.block_id.clone(),
            from_note_id: from_doc.note_id.clone(),
            to_note_id: to_doc.note_id.clone(),
            kind,
            score: round4(score),
            confidence: round4(confidence),
            evidence: BondEvidence {
                shared_tokens: shared_for_evidence,
                shared_phrases: phrases,
                tfidf_cosine: round4(tfidf_cosine),
                jaccard: round4(jaccard),
                phrase_overlap: round4(phrase_overlap),
                embedding_similarity: semantic_sim.or(emb_sim).map(round4),
                provider: provider_name.to_string(),
                explanation,
            },
            formed_at: from_doc.created_at.max(to_doc.created_at),
            cross_note: !same_note,
        });
    }

    // Keep the strongest bonds per block, deterministic order.
    candidates.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.id.cmp(&b.id))
    });
    let mut per_block: HashMap<String, usize> = HashMap::new();
    let mut kept: Vec<Bond> = Vec::new();
    for b in candidates {
        let ca = per_block.get(&b.from_block_id).copied().unwrap_or(0);
        let cb = per_block.get(&b.to_block_id).copied().unwrap_or(0);
        if ca >= config.max_bonds_per_block || cb >= config.max_bonds_per_block {
            continue;
        }
        *per_block.entry(b.from_block_id.clone()).or_insert(0) += 1;
        *per_block.entry(b.to_block_id.clone()).or_insert(0) += 1;
        kept.push(b);
    }
    kept.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.id.cmp(&b.id))
    });
    kept
}

fn round4(x: f64) -> f64 {
    (x * 10000.0).round() / 10000.0
}

fn build_explanation(
    shared: &[SharedTerm],
    phrases: &[String],
    tfidf_cosine: f64,
    jaccard: f64,
    phrase_overlap: f64,
    emb: Option<f64>,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !shared.is_empty() {
        let names: Vec<String> = shared
            .iter()
            .take(5)
            .map(|t| format!("{} (idf {:.2})", t.token, t.idf))
            .collect();
        parts.push(format!("shared terms: {}", names.join(", ")));
    }
    if !phrases.is_empty() {
        let ps: Vec<String> = phrases.iter().take(3).map(|p| format!("\"{p}\"")).collect();
        parts.push(format!("shared phrases: {}", ps.join(", ")));
    }
    parts.push(format!(
        "tf-idf cosine {:.2}, token overlap {:.2}, phrase overlap {:.2}",
        tfidf_cosine, jaccard, phrase_overlap
    ));
    if let Some(e) = emb {
        parts.push(format!("embedding similarity {:.2}", e));
    }
    parts.join("; ")
}

// ----- persistence ------------------------------------------------------

fn bond_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Bond> {
    let kind_s: String = row.get(5)?;
    let evidence_json: String = row.get(8)?;
    let cross_note: i64 = row.get(10)?;
    Ok(Bond {
        id: row.get(0)?,
        from_block_id: row.get(1)?,
        to_block_id: row.get(2)?,
        from_note_id: row.get(3)?,
        to_note_id: row.get(4)?,
        kind: BondKind::parse(&kind_s).unwrap_or(BondKind::Similar),
        score: row.get(6)?,
        confidence: row.get(7)?,
        evidence: serde_json::from_str(&evidence_json).unwrap_or(BondEvidence {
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
        cross_note: cross_note != 0,
    })
}

fn read_all_bonds(conn: &Connection) -> Result<Vec<Bond>> {
    let mut stmt = conn.prepare(
        "SELECT id, from_block_id, to_block_id, from_note_id, to_note_id, kind, score, confidence,
                evidence_json, formed_at, cross_note
         FROM bonds ORDER BY score DESC, id ASC",
    )?;
    let rows = stmt.query_map([], bond_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn fingerprint(conn: &Connection) -> Result<String> {
    let mut stmt = conn.prepare(
        "SELECT note_id, block_id, text_hash FROM block_texts ORDER BY note_id, block_id",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut buf = String::new();
    for r in rows {
        let (n, b, h) = r?;
        buf.push_str(&n);
        buf.push('|');
        buf.push_str(&b);
        buf.push('|');
        buf.push_str(&h);
        buf.push('\n');
    }
    Ok(sha256_hex(buf.as_bytes()))
}

/// Replace the stored bonds and their `bond_formed` events.
fn store_bonds(conn: &mut Connection, bonds: &[Bond], provider: &str, fp: &str) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM bonds", [])?;
    tx.execute("DELETE FROM events WHERE kind = 'bond_formed'", [])?;
    for b in bonds {
        tx.execute(
            "INSERT INTO bonds (id, from_block_id, to_block_id, from_note_id, to_note_id, kind,
                                score, confidence, evidence_json, formed_at, cross_note)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                b.id,
                b.from_block_id,
                b.to_block_id,
                b.from_note_id,
                b.to_note_id,
                b.kind.as_str(),
                b.score,
                b.confidence,
                serde_json::to_string(&b.evidence)?,
                b.formed_at,
                if b.cross_note { 1i64 } else { 0i64 },
            ],
        )?;
        let day = crate::growth::day_key(b.formed_at);
        tx.execute(
            "INSERT INTO events (kind, target_id, note_id, at_ms, day, meta)
             VALUES ('bond_formed', ?1, NULL, ?2, ?3, ?4)",
            params![
                b.id,
                b.formed_at,
                day,
                serde_json::json!({
                    "from_block_id": b.from_block_id,
                    "to_block_id": b.to_block_id,
                    "from_note_id": b.from_note_id,
                    "to_note_id": b.to_note_id,
                    "kind": b.kind.as_str(),
                    "score": b.score,
                })
                .to_string()
            ],
        )?;
    }
    tx.execute(
        "INSERT INTO meta (key, value) VALUES ('bonds_fingerprint', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![fp],
    )?;
    tx.execute(
        "INSERT INTO meta (key, value) VALUES ('bonds_provider', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![provider],
    )?;
    tx.execute(
        "INSERT INTO meta (key, value) VALUES ('bonds_built', '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [],
    )?;
    tx.commit()?;
    Ok(())
}

// ----- Louvain community detection --------------------------------------

fn louvain_level(
    adj: &[BTreeMap<usize, f64>],
    k: &[f64],
    total_weight: f64,
) -> Vec<usize> {
    let n = adj.len();
    let mut comm: Vec<usize> = (0..n).collect();
    if n == 0 || total_weight <= 0.0 {
        return comm;
    }
    let m2 = 2.0 * total_weight;
    let mut tot: Vec<f64> = k.to_vec();
    for _pass in 0..30 {
        let mut moved = false;
        for i in 0..n {
            let ki = k[i];
            if ki <= 0.0 {
                continue;
            }
            let ci = comm[i];
            // weights to neighbouring communities
            let mut w_to: BTreeMap<usize, f64> = BTreeMap::new();
            for (j, w) in &adj[i] {
                if *j == i {
                    continue;
                }
                *w_to.entry(comm[*j]).or_insert(0.0) += *w;
            }
            // remove i from its community
            tot[ci] -= ki;
            let mut best_c = ci;
            let mut best_gain = *w_to.get(&ci).unwrap_or(&0.0) - tot[ci] * ki / m2;
            for (c, w) in &w_to {
                let gain = *w - tot[*c] * ki / m2;
                if gain > best_gain + 1e-12
                    || ((gain - best_gain).abs() <= 1e-12 && *c < best_c)
                {
                    best_gain = gain;
                    best_c = *c;
                }
            }
            if best_c != ci {
                moved = true;
                comm[i] = best_c;
                tot[best_c] += ki;
            } else {
                tot[ci] += ki;
            }
        }
        if !moved {
            break;
        }
    }
    // Renumber communities in order of first appearance for determinism.
    let mut map: HashMap<usize, usize> = HashMap::new();
    let mut next = 0usize;
    for c in &mut comm {
        let e = *map.entry(*c).or_insert_with(|| {
            let v = next;
            next += 1;
            v
        });
        *c = e;
    }
    comm
}

/// Deterministic Louvain modularity optimisation. `edges` are undirected
/// weighted edges `(a, b, weight)` with `a != b`. Returns community index per
/// node (nodes with no edges each get their own community).
pub fn louvain(n: usize, edges: &[(usize, usize, f64)]) -> Vec<usize> {
    if n == 0 {
        return vec![];
    }
    let mut adj: Vec<BTreeMap<usize, f64>> = vec![BTreeMap::new(); n];
    let mut k: Vec<f64> = vec![0.0; n];
    let mut total = 0.0f64;
    for &(a, b, w) in edges {
        if a == b || a >= n || b >= n || w <= 0.0 {
            continue;
        }
        *adj[a].entry(b).or_insert(0.0) += w;
        *adj[b].entry(a).or_insert(0.0) += w;
        k[a] += w;
        k[b] += w;
        total += w;
    }
    if total <= 0.0 {
        return (0..n).collect();
    }
    let mut comm = louvain_level(&adj, &k, total);
    // Aggregate levels.
    for _ in 0..10 {
        let mut max_c = 0usize;
        for c in &comm {
            max_c = max_c.max(*c + 1);
        }
        if max_c >= n {
            break;
        }
        let mut super_adj: Vec<BTreeMap<usize, f64>> = vec![BTreeMap::new(); max_c];
        let mut super_k: Vec<f64> = vec![0.0; max_c];
        for i in 0..n {
            super_k[comm[i]] += k[i];
            for (j, w) in &adj[i] {
                let (ci, cj) = (comm[i], comm[*j]);
                if ci != cj {
                    *super_adj[ci].entry(cj).or_insert(0.0) += *w;
                }
            }
        }
        // each edge counted twice across both directions; halve for total
        let super_total: f64 = super_k.iter().sum::<f64>() / 2.0;
        let super_comm = louvain_level(&super_adj, &super_k, super_total);
        let mut new_comm = vec![0usize; n];
        for i in 0..n {
            new_comm[i] = super_comm[comm[i]];
        }
        if new_comm == comm {
            break;
        }
        let changed = new_comm.iter().enumerate().any(|(i, c)| *c != comm[i]);
        comm = new_comm;
        if !changed {
            break;
        }
        // If the number of communities stopped shrinking, stop.
        let mut distinct: HashSet<usize> = HashSet::new();
        for c in &comm {
            distinct.insert(*c);
        }
        if distinct.len() == max_c {
            break;
        }
    }
    // Renumber deterministically by first node.
    let mut map: HashMap<usize, usize> = HashMap::new();
    let mut next = 0usize;
    let mut out = vec![0usize; n];
    for (i, c) in comm.iter().enumerate() {
        let e = *map.entry(*c).or_insert_with(|| {
            let v = next;
            next += 1;
            v
        });
        out[i] = e;
    }
    out
}

/// Detect clusters (communities) over a bond list. Contrasts edges are kept
/// out of cluster membership.
pub fn detect_clusters(
    bonds: &[Bond],
    created_at: &HashMap<String, i64>,
    text_by_block: &HashMap<String, String>,
) -> Vec<Cluster> {
    // Nodes = blocks participating in non-contrast bonds.
    let mut node_set: BTreeSet<String> = BTreeSet::new();
    for b in bonds {
        if b.kind == BondKind::Contrasts {
            continue;
        }
        node_set.insert(b.from_block_id.clone());
        node_set.insert(b.to_block_id.clone());
    }
    if node_set.is_empty() {
        return Vec::new();
    }
    let nodes: Vec<String> = node_set.into_iter().collect();
    let index: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.as_str(), i))
        .collect();
    let mut edges: Vec<(usize, usize, f64)> = Vec::new();
    for b in bonds {
        if b.kind == BondKind::Contrasts {
            continue;
        }
        let (Some(&i), Some(&j)) = (
            index.get(b.from_block_id.as_str()),
            index.get(b.to_block_id.as_str()),
        ) else {
            continue;
        };
        edges.push((i, j, b.score.max(0.01)));
    }
    let comm = louvain(nodes.len(), &edges);
    // Group blocks by community.
    let mut groups: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    for (i, c) in comm.iter().enumerate() {
        groups.entry(*c).or_default().push(nodes[i].clone());
    }
    // IDF over all block texts for keywords.
    let all_texts: Vec<&str> = text_by_block.values().map(|s| s.as_str()).collect();
    let n_docs = all_texts.len().max(1) as f64;
    let mut df: HashMap<String, usize> = HashMap::new();
    let mut terms_by_block: HashMap<&str, Vec<String>> = HashMap::new();
    for (bid, text) in text_by_block {
        let (tokens, _) = content_terms(text);
        let uniq: HashSet<String> = tokens.into_iter().collect();
        for t in &uniq {
            *df.entry(t.clone()).or_insert(0) += 1;
        }
        terms_by_block.insert(bid.as_str(), uniq.into_iter().collect());
    }
    let idf = |t: &str| -> f64 {
        ((n_docs + 1.0) / (*df.get(t).unwrap_or(&0) as f64 + 1.0)).ln() + 1.0
    };
    let mut clusters: Vec<Cluster> = Vec::new();
    for (_c, mut block_ids) in groups {
        block_ids.sort_by(|a, b| {
            let ca = created_at.get(a).copied().unwrap_or(0);
            let cb = created_at.get(b).copied().unwrap_or(0);
            ca.cmp(&cb).then_with(|| a.cmp(b))
        });
        let earliest = block_ids.first().cloned().unwrap_or_default();
        let hash = sha256_hex(earliest.as_bytes());
        let id = format!("cl_{}", &hash[..10]);
        let block_set: HashSet<&str> = block_ids.iter().map(|s| s.as_str()).collect();
        let mut note_ids: Vec<String> = bonds
            .iter()
            .filter(|b| b.kind != BondKind::Contrasts)
            .flat_map(|b| {
                let mut v = Vec::new();
                if block_set.contains(b.from_block_id.as_str()) {
                    v.push(b.from_note_id.clone());
                }
                if block_set.contains(b.to_block_id.as_str()) {
                    v.push(b.to_note_id.clone());
                }
                v
            })
            .collect();
        note_ids.sort();
        note_ids.dedup();
        let internal: Vec<f64> = bonds
            .iter()
            .filter(|b| {
                b.kind != BondKind::Contrasts
                    && block_set.contains(b.from_block_id.as_str())
                    && block_set.contains(b.to_block_id.as_str())
            })
            .map(|b| b.score)
            .collect();
        let cohesion = if internal.is_empty() {
            0.0
        } else {
            round4(internal.iter().sum::<f64>() / internal.len() as f64)
        };
        let formed_at = block_ids
            .iter()
            .filter_map(|b| created_at.get(b).copied())
            .min()
            .unwrap_or(0);
        // Keywords: tokens appearing in >= 2 member blocks, scored by
        // frequency * idf; fall back to top tokens when the cluster is small.
        let mut freq: BTreeMap<String, usize> = BTreeMap::new();
        for b in &block_ids {
            if let Some(terms) = terms_by_block.get(b.as_str()) {
                for t in terms {
                    *freq.entry(t.clone()).or_insert(0) += 1;
                }
            }
        }
        let min_df = if block_ids.len() >= 2 { 2 } else { 1 };
        let mut kw: Vec<(String, f64)> = freq
            .into_iter()
            .filter(|(_, c)| *c >= min_df)
            .map(|(t, c)| {
                let score = c as f64 * idf(&t);
                (t, score)
            })
            .collect();
        kw.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });
        let keywords: Vec<String> = kw.into_iter().take(5).map(|(t, _)| t).collect();
        clusters.push(Cluster {
            id,
            label: None,
            size: block_ids.len(),
            block_ids,
            note_ids,
            cohesion,
            keywords,
            formed_at,
        });
    }
    clusters.sort_by(|a, b| {
        b.size
            .cmp(&a.size)
            .then_with(|| a.formed_at.cmp(&b.formed_at))
            .then_with(|| a.id.cmp(&b.id))
    });
    clusters
}

// ----- Vault API --------------------------------------------------------

impl Vault {
    fn block_created_map(&self) -> Result<HashMap<String, i64>> {
        let mut stmt = self
            .index
            .conn
            .prepare("SELECT block_id, created_at FROM block_texts")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?;
        let mut out = HashMap::new();
        for r in rows {
            let (k, v) = r?;
            out.insert(k, v);
        }
        Ok(out)
    }

    fn block_text_map(&self) -> Result<HashMap<String, String>> {
        let mut stmt = self
            .index
            .conn
            .prepare("SELECT block_id, text FROM block_texts")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out = HashMap::new();
        for r in rows {
            let (k, v) = r?;
            out.insert(k, v);
        }
        Ok(out)
    }

    /// Recompute bonds with the default config and the local embedding
    /// provider if one is discoverable offline.
    pub fn recompute_bonds(&mut self) -> Result<BondReport> {
        let local = LocalEmbeddingProvider::discover(Some(self.root()));
        self.recompute_bonds_with(&BondConfig::default(), local.as_ref())
    }

    /// Recompute bonds with explicit config and optional local embeddings.
    pub fn recompute_bonds_with(
        &mut self,
        config: &BondConfig,
        local: Option<&LocalEmbeddingProvider>,
    ) -> Result<BondReport> {
        let docs = load_bond_docs(&self.index.conn)?;
        let pairs_evaluated = candidate_pairs(&docs);
        let bonds = detect_bonds(&docs, local, config);
        let provider = if local.map(|l| l.available()).unwrap_or(false) {
            "tfidf+local-embeddings"
        } else {
            "tfidf"
        };
        self.finish_bonds(&docs, bonds, provider, pairs_evaluated)
    }

    /// W55 — bonds with the local semantic engine in the blend: each block's
    /// MiniLM vector joins the TF-IDF cosine at `config.semantic_weight`.
    /// Falls back to the lexical Gardener when the model is not installed.
    pub fn recompute_bonds_semantic(&mut self, config: &BondConfig) -> Result<BondReport> {
        let docs = load_bond_docs(&self.index.conn)?;
        let pairs_evaluated = candidate_pairs(&docs);
        let local = LocalEmbeddingProvider::discover(Some(self.root()));
        let semantic = self.semantic_block_vectors(&docs);
        let bonds = detect_bonds_with_semantic(&docs, local.as_ref(), semantic.as_deref(), config);
        let provider = if semantic.is_some() {
            "tfidf+semantic"
        } else if local.as_ref().map(|l| l.available()).unwrap_or(false) {
            "tfidf+local-embeddings"
        } else {
            "tfidf"
        };
        let report = self.finish_bonds(&docs, bonds, provider, pairs_evaluated)?;
        self.index
            .set_meta("bonds_weight", &format!("{:.3}", config.semantic_weight.clamp(0.0, 1.0)))?;
        Ok(report)
    }

    fn finish_bonds(
        &mut self,
        docs: &[BondDoc],
        bonds: Vec<Bond>,
        provider: &str,
        pairs_evaluated: usize,
    ) -> Result<BondReport> {
        let fp = fingerprint(&self.index.conn)?;
        store_bonds(&mut self.index.conn, &bonds, provider, &fp)?;
        let created = self.block_created_map()?;
        let texts = self.block_text_map()?;
        let clusters = detect_clusters(&bonds, &created, &texts);
        self.index
            .set_meta("bonds_clusters", &serde_json::to_string(&clusters)?)?;
        let same = bonds.iter().filter(|b| b.kind == BondKind::Bond).count();
        let similar = bonds.iter().filter(|b| b.kind == BondKind::Similar).count();
        let contrasts = bonds.iter().filter(|b| b.kind == BondKind::Contrasts).count();
        Ok(BondReport {
            blocks: docs.len(),
            pairs_evaluated,
            bonds: bonds.len(),
            same,
            similar,
            contrasts,
            clusters: clusters.len(),
            provider: provider.to_string(),
        })
    }

    /// One MiniLM vector per block doc, aligned with `docs`; `None` when the
    /// model is not installed (the lexical path then runs unchanged).
    fn semantic_block_vectors(&mut self, docs: &[BondDoc]) -> Option<Vec<Vec<f32>>> {
        if docs.is_empty() {
            return None;
        }
        let engine = self.semantic_engine()?;
        let mut out: Vec<Vec<f32>> = Vec::with_capacity(docs.len());
        for chunk in docs.chunks(16) {
            let texts: Vec<String> = chunk.iter().map(|d| d.text.clone()).collect();
            match engine.embed(&texts) {
                Ok(v) => out.extend(v),
                Err(_) => return None,
            }
        }
        Some(out)
    }

    /// Weight of the semantic cosine in the bond blend (0.0–1.0, default 0.30).
    pub fn bond_semantic_weight(&self) -> f64 {
        self.index
            .get_meta("bonds_semantic_weight")
            .ok()
            .flatten()
            .and_then(|s| s.parse::<f64>().ok())
            .map(|w| w.clamp(0.0, 1.0))
            .unwrap_or_else(|| BondConfig::default().semantic_weight)
    }

    /// Set the blend weight (the Settings slider calls this). The next
    /// `ensure_bonds` recomputes because the stored weight differs.
    pub fn set_bond_semantic_weight(&mut self, weight: f64) -> Result<()> {
        let w = weight.clamp(0.0, 1.0);
        self.index
            .set_meta("bonds_semantic_weight", &format!("{w:.3}"))?;
        Ok(())
    }

    /// Ensure the stored bonds match the current block texts and weight.
    pub(crate) fn ensure_bonds(&mut self) -> Result<()> {
        let fp = fingerprint(&self.index.conn)?;
        let stored_fp = self.index.get_meta("bonds_fingerprint")?;
        let built = self.index.get_meta("bonds_built")?;
        let weight = self.bond_semantic_weight();
        let weight_txt = format!("{weight:.3}");
        let stored_weight = self.index.get_meta("bonds_weight")?;
        if built.as_deref() == Some("1")
            && stored_fp.as_deref() == Some(fp.as_str())
            && stored_weight.as_deref() == Some(weight_txt.as_str())
        {
            return Ok(());
        }
        let config = BondConfig {
            semantic_weight: weight,
            ..BondConfig::default()
        };
        if weight > 0.0 {
            self.recompute_bonds_semantic(&config)?;
        } else {
            self.recompute_bonds_with(&config, None)?;
        }
        self.index.set_meta("bonds_weight", &weight_txt)?;
        Ok(())
    }

    /// List bonds (strongest first), optionally filtered.
    pub fn bonds(&mut self) -> Result<Vec<Bond>> {
        self.ensure_bonds()?;
        read_all_bonds(&self.index.conn)
    }

    /// Bonds touching a note (either endpoint).
    pub fn bonds_for_note(&mut self, note_query: &str) -> Result<Vec<Bond>> {
        let id = self.resolve_note_id(note_query)?;
        Ok(self
            .bonds()?
            .into_iter()
            .filter(|b| b.from_note_id == id || b.to_note_id == id)
            .collect())
    }

    /// Look up one bond by id or unique id prefix.
    pub fn bond(&mut self, id_or_prefix: &str) -> Result<Bond> {
        let q = id_or_prefix.trim();
        let bonds = self.bonds()?;
        if let Some(b) = bonds.iter().find(|b| b.id == q) {
            return Ok(b.clone());
        }
        let matches: Vec<&Bond> = bonds.iter().filter(|b| b.id.starts_with(q)).collect();
        match matches.len() {
            1 => Ok(matches[0].clone()),
            0 => Err(AswatthaError::InvalidArgument(format!(
                "bond not found: {id_or_prefix}"
            ))),
            _ => Err(AswatthaError::InvalidArgument(format!(
                "ambiguous bond id prefix: {id_or_prefix}"
            ))),
        }
    }

    /// Explain a bond: the bond record plus its human-readable evidence.
    pub fn explain_bond(&mut self, id_or_prefix: &str) -> Result<Bond> {
        self.bond(id_or_prefix)
    }

    /// Clusters (communities over the bond graph), largest first.
    pub fn clusters(&mut self) -> Result<Vec<Cluster>> {
        let bonds = self.bonds()?;
        let created = self.block_created_map()?;
        let texts = self.block_text_map()?;
        Ok(detect_clusters(&bonds, &created, &texts))
    }

    /// Note-level similarity from the content tokens of all blocks.
    pub fn similar_notes(&mut self, note_query: &str, limit: usize) -> Result<Vec<NoteSimilarity>> {
        let id = self.resolve_note_id(note_query)?;
        let notes = self.index.all_notes()?;
        let mut stmt = self
            .index
            .conn
            .prepare("SELECT note_id, text FROM block_texts ORDER BY note_id, block_id")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut per_note: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for r in rows {
            let (nid, text) = r?;
            let (tokens, _) = content_terms(&text);
            per_note.entry(nid).or_default().extend(tokens);
        }
        let docs: Vec<BondDoc> = per_note
            .iter()
            .map(|(nid, tokens)| {
                let phrases = tokens.windows(2).map(|w| format!("{} {}", w[0], w[1])).collect();
                BondDoc {
                    block_id: nid.clone(),
                    note_id: nid.clone(),
                    text: String::new(),
                    tokens: tokens.clone(),
                    phrases,
                    created_at: 0,
                    updated_at: 0,
                    kind: String::new(),
                }
            })
            .collect();
        let vecs = TfIdfProvider::new().embed_corpus(&docs);
        let Some(my_idx) = docs.iter().position(|d| d.note_id == id) else {
            return Ok(Vec::new());
        };
        let my_set: HashSet<&str> = docs[my_idx].tokens.iter().map(|s| s.as_str()).collect();
        let title_by_id: HashMap<&str, &str> = notes
            .iter()
            .map(|n| (n.id.as_str(), n.title.as_str()))
            .collect();
        let mut out: Vec<NoteSimilarity> = Vec::new();
        for (i, d) in docs.iter().enumerate() {
            if i == my_idx {
                continue;
            }
            let score = vecs[my_idx].cosine(&vecs[i]);
            if score <= 0.0 {
                continue;
            }
            let other_set: HashSet<&str> = d.tokens.iter().map(|s| s.as_str()).collect();
            let mut shared: Vec<String> = my_set
                .intersection(&other_set)
                .map(|s| s.to_string())
                .collect();
            shared.sort();
            shared.truncate(6);
            out.push(NoteSimilarity {
                note_id: d.note_id.clone(),
                title: title_by_id.get(d.note_id.as_str()).copied().unwrap_or("").to_string(),
                score: round4(score),
                shared_tokens: shared,
            });
        }
        out.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.note_id.cmp(&b.note_id))
        });
        out.truncate(limit);
        Ok(out)
    }

    /// Attach bonds, clusters and aggregated note-level typed edges to a
    /// graph export (used by `Vault::graph`).
    pub(crate) fn attach_mind_to_graph(&mut self, mut graph: Graph) -> Result<Graph> {
        self.ensure_bonds()?;
        let bonds = read_all_bonds(&self.index.conn)?;
        // Clusters only depend on bonds + block texts, so reuse the ones
        // computed when the bonds were last built instead of re-running
        // Louvain + keyword IDF on every graph export.
        let clusters: Vec<Cluster> = match self.index.get_meta("bonds_clusters")? {
            Some(raw) => serde_json::from_str(&raw).unwrap_or_default(),
            None => {
                let created = self.block_created_map()?;
                let texts = self.block_text_map()?;
                detect_clusters(&bonds, &created, &texts)
            }
        };
        let mut counts: BTreeMap<(String, String, String), usize> = BTreeMap::new();
        for b in &bonds {
            if b.from_note_id == b.to_note_id {
                continue;
            }
            *counts
                .entry((
                    b.from_note_id.clone(),
                    b.to_note_id.clone(),
                    b.kind.as_str().to_string(),
                ))
                .or_insert(0) += 1;
        }
        for ((from, to, kind), count) in counts {
            graph.edges.push(GraphEdge {
                from,
                to,
                kind,
                count,
                origin: Some("inferred".into()),
            });
        }
        graph.edges.sort_by(|a, b| {
            a.from
                .cmp(&b.from)
                .then_with(|| a.to.cmp(&b.to))
                .then_with(|| a.kind.cmp(&b.kind))
        });
        graph.bonds = bonds;
        graph.clusters = clusters;
        Ok(graph)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(id: &str, note: &str, text: &str, created: i64) -> BondDoc {
        let (tokens, phrases) = content_terms(text);
        BondDoc {
            block_id: id.into(),
            note_id: note.into(),
            text: text.into(),
            tokens,
            phrases,
            created_at: created,
            updated_at: created,
            kind: "plain".into(),
        }
    }

    #[test]
    fn stem_normalises_plurals_and_verb_endings() {
        assert_eq!(stem("converts"), "convert");
        assert_eq!(stem("notes"), "note");
        assert_eq!(stem("studies"), "study");
        assert_eq!(stem("processes"), "process");
        assert_eq!(stem("photosynthesis"), "photosynthesis");
        assert_eq!(stem("energy"), "energy");
    }

    #[test]
    fn content_terms_drop_stopwords_and_build_phrases() {
        let (tokens, phrases) = content_terms("The cells convert light energy into chemical energy.");
        assert!(tokens.contains(&"cell".to_string()));
        assert!(tokens.contains(&"energy".to_string()));
        assert!(!tokens.contains(&"the".to_string()));
        assert!(phrases.iter().any(|p| p == "light energy"));
        assert!(phrases.iter().any(|p| p == "chemical energy"));
    }

    #[test]
    fn detects_same_idea_bond_and_explains_it() {
        let docs = vec![
            doc(
                "b1",
                "n1",
                "Photosynthesis converts light energy into chemical energy.",
                100,
            ),
            doc(
                "b2",
                "n2",
                "Plants use photosynthesis to convert light into sugar.",
                200,
            ),
            doc("b3", "n3", "Quantum mechanics describes tiny particles.", 300),
        ];
        let bonds = detect_bonds(&docs, None, &BondConfig::default());
        assert_eq!(bonds.len(), 1, "bonds: {bonds:?}");
        let b = &bonds[0];
        assert_eq!(b.from_block_id, "b1");
        assert_eq!(b.to_block_id, "b2");
        assert!(matches!(b.kind, BondKind::Bond | BondKind::Similar));
        assert!(b.cross_note);
        assert!(b.evidence.shared_tokens.iter().any(|t| t.token == "photosynthesis"));
        assert!(b.evidence.shared_phrases.iter().any(|p| p.contains("light")));
        assert!(b.evidence.explanation.contains("shared terms"));
        assert_eq!(b.formed_at, 200);
    }

    #[test]
    fn detects_contrasts_with_negation_or_connective() {
        let docs = vec![
            doc("b1", "n1", "The plan works because the evidence is strong.", 1),
            doc(
                "b2",
                "n2",
                "However, the plan does not work because the evidence is weak.",
                2,
            ),
        ];
        let bonds = detect_bonds(&docs, None, &BondConfig::default());
        assert!(bonds.iter().any(|b| b.kind == BondKind::Contrasts), "bonds: {bonds:?}");
    }

    #[test]
    fn local_embedding_provider_loads_word_vectors() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("vectors.txt");
        std::fs::write(
            &p,
            "cell 1.0 0.0 0.0\nenergy 0.0 1.0 0.0\nfuel 0.0 0.9 0.1\nquantum 0.0 0.0 1.0\n",
        )
        .unwrap();
        let prov = LocalEmbeddingProvider::from_file(&p).unwrap();
        assert!(prov.available());
        assert_eq!(prov.len(), 4);
        let docs = vec![
            doc("b1", "n1", "cells convert fuel", 1),
            doc("b2", "n2", "cells use energy", 2),
            doc("b3", "n3", "quantum particles", 3),
        ];
        let vecs = prov.embed_corpus(&docs);
        assert!(vecs[0].cosine(&vecs[1]) > vecs[0].cosine(&vecs[2]));
    }

    #[test]
    fn louvain_finds_two_communities() {
        // Two triangles connected by one weak edge.
        let edges = vec![
            (0, 1, 1.0),
            (1, 2, 1.0),
            (0, 2, 1.0),
            (3, 4, 1.0),
            (4, 5, 1.0),
            (3, 5, 1.0),
            (2, 3, 0.1),
        ];
        let comm = louvain(6, &edges);
        assert_eq!(comm[0], comm[1]);
        assert_eq!(comm[1], comm[2]);
        assert_eq!(comm[3], comm[4]);
        assert_eq!(comm[4], comm[5]);
        assert_ne!(comm[0], comm[3]);
    }

    #[test]
    fn clusters_are_stable_and_ignore_contrasts() {
        let docs = vec![
            doc("b1", "n1", "Cells convert fuel into usable energy.", 100),
            doc("b2", "n2", "Cells turn fuel into usable energy.", 200),
            doc("b3", "n3", "Cells do not convert fuel into energy.", 300),
            doc("b4", "n4", "Matrices transform vectors in space.", 400),
        ];
        let bonds = detect_bonds(&docs, None, &BondConfig::default());
        let created: HashMap<String, i64> = docs.iter().map(|d| (d.block_id.clone(), d.created_at)).collect();
        let texts: HashMap<String, String> = docs.iter().map(|d| (d.block_id.clone(), d.text.clone())).collect();
        let clusters = detect_clusters(&bonds, &created, &texts);
        assert!(!clusters.is_empty());
        let first: Vec<String> = clusters.iter().map(|c| c.id.clone()).collect();
        let again = detect_clusters(&bonds, &created, &texts);
        assert_eq!(first, again.iter().map(|c| c.id.clone()).collect::<Vec<_>>());
        let main = clusters.iter().max_by_key(|c| c.size).unwrap();
        assert!(main.block_ids.contains(&"b1".to_string()));
        assert!(main.block_ids.contains(&"b2".to_string()));
        assert!(!main.block_ids.contains(&"b4".to_string()));
        assert!(main.id.starts_with("cl_"));
        assert!(!main.keywords.is_empty());
    }
}
