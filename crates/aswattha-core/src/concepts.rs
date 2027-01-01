//! W68 — concepts: clusters of closely interconnected notes that stand as
//! their own branch of the tree.
//!
//! A concept is detected from a weighted note graph — explicit note-level
//! relations weigh most, plain links next, inferred bonds less, and semantic
//! similarity above a floor adds its own weight — then scored on two axes:
//! **integration** (internal density and mean pairwise similarity) and
//! **distinctness** (how much of the cluster's connectivity stays inside).
//! Only well-integrated, distinct clusters qualify. Detection is
//! deterministic: no RNG, no HashMap-order dependence, stable tie-breaks.
//!
//! Concepts are first-class vault objects persisted to
//! `.aswattha/concepts.json`. Recompute runs only on request or on a spaced
//! background tick, and keeps the person's name and colour when the cluster
//! is recognisably the same.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::error::{AswatthaError, Result};
use crate::model::{ConceptBranch, Graph, GraphEdge};
use crate::projector::write_atomic;
use crate::semantic::{cosine, SEMANTIC_MODEL_ID};
use crate::store::meta_dir;
use crate::ulid::{new_prefixed, now_ms};
use crate::vault::Vault;

/// Palette hues a concept branch can wear (matches the app's dusted accents).
pub const CONCEPT_PALETTE: [&str; 8] = [
    "indigo", "sky", "jade", "amber", "rose", "violet", "clay", "teal",
];

pub const MIN_MEMBERS: usize = 3;
/// Cosine similarity below which two notes are not considered related at all.
pub const SEMANTIC_FLOOR: f32 = 0.60;
/// Edge weights per evidence class.
pub const WEIGHT_RELATION: f64 = 1.0;
pub const WEIGHT_LINK: f64 = 0.55;
pub const WEIGHT_INFERRED: f64 = 0.20;
pub const WEIGHT_SEMANTIC_MAX: f64 = 0.45;
/// Ties below this weight are ignored by community detection.
pub const MIN_TIE_WEIGHT: f64 = 0.25;
/// Qualification bar — only well-integrated, distinct clusters qualify.
pub const MIN_INTEGRATION: f64 = 0.50;
pub const MIN_DISTINCTNESS: f64 = 0.60;
/// Strong clusters become branches on their own; borderline ones are shown as
/// suggestions to accept or dismiss.
pub const AUTO_INTEGRATION: f64 = 0.62;
pub const AUTO_DISTINCTNESS: f64 = 0.68;
pub const MAX_CONCEPTS: usize = 24;
/// Spaced background tick: at most one automatic recompute per 12 hours.
pub const TICK_INTERVAL_MS: i64 = 12 * 3_600_000;
const STORE_VERSION: u32 = 1;

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

// ----- persisted types -----------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConceptScore {
    /// 0..1 — combined integration (density + coherence).
    pub integration: f64,
    /// 0..1 — average tie weight per pair inside the cluster.
    pub density: f64,
    /// 0..1 — mean pairwise semantic similarity (0 when no vectors exist).
    pub coherence: f64,
    /// 0..1 — share of the cluster's connectivity that stays inside.
    pub distinctness: f64,
    pub internal_relations: usize,
    pub internal_echoes: usize,
    /// Sum of tie weights crossing the cluster boundary.
    pub cut_to_outside: f64,
    pub assessed_ms: i64,
}

impl Default for ConceptScore {
    fn default() -> Self {
        ConceptScore {
            integration: 0.0,
            density: 0.0,
            coherence: 0.0,
            distinctness: 0.0,
            internal_relations: 0,
            internal_echoes: 0,
            cut_to_outside: 0.0,
            assessed_ms: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Concept {
    pub id: String,
    pub name: String,
    pub summary: String,
    /// Sorted note ids.
    pub members: Vec<String>,
    pub color: String,
    pub created_ms: i64,
    pub updated_ms: i64,
    #[serde(default)]
    pub name_edited: bool,
    #[serde(default)]
    pub color_edited: bool,
    /// "detected" | "promoted" | "merged"
    #[serde(default = "default_origin")]
    pub origin: String,
    /// Membership was edited by hand; recompute leaves it alone when unmatched.
    #[serde(default)]
    pub manual: bool,
    #[serde(default)]
    pub score: ConceptScore,
}

fn default_origin() -> String {
    "detected".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct ConceptStore {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub last_recompute_ms: i64,
    #[serde(default)]
    pub concepts: Vec<Concept>,
    /// Member sets the person dismissed; never suggested again.
    #[serde(default)]
    pub dismissed: Vec<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConceptSuggestion {
    pub members: Vec<String>,
    pub name: String,
    pub summary: String,
    pub color: String,
    pub score: ConceptScore,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConceptMember {
    pub id: String,
    pub title: String,
    pub path: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConceptHolding {
    pub from_id: String,
    pub from_title: String,
    pub to_id: String,
    pub to_title: String,
    /// Relation kind (open string) or "link" / "echo" / "inferred".
    pub kind: String,
    /// "relation" | "link" | "echo" | "inferred"
    pub basis: String,
    pub weight: f64,
    pub similarity: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConceptDetail {
    pub concept: Concept,
    pub members: Vec<ConceptMember>,
    pub holding: Vec<ConceptHolding>,
    pub integration_label: String,
    pub integration_words: String,
    pub distinctness_label: String,
    pub distinctness_words: String,
    /// Notes outside the branch that tie into it.
    pub outside_ties: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConceptRecomputeReport {
    pub created: usize,
    pub updated: usize,
    pub dissolved: usize,
    pub kept: usize,
    pub suggestions: usize,
    pub concepts: Vec<Concept>,
    pub ms: u64,
}

// ----- pure detection graph -------------------------------------------------

#[derive(Debug, Clone)]
pub struct ConceptNote {
    pub id: String,
    pub title: String,
    pub path: String,
    pub tags: Vec<String>,
    /// Content terms of the note (title + body), used for name suggestions.
    pub terms: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct PairTie {
    /// Explicit typed relation kind (open string), if any.
    pub relation: Option<String>,
    pub link: bool,
    pub inferred: bool,
    pub semantic: f32,
    pub weight: f64,
}

#[derive(Debug, Clone)]
pub struct ConceptGraph {
    /// Sorted by note id.
    pub notes: Vec<ConceptNote>,
    pub by_id: BTreeMap<String, usize>,
    /// (min, max) note index → tie.
    pub ties: BTreeMap<(usize, usize), PairTie>,
    /// Semantic vectors aligned with `notes`.
    pub vectors: Vec<Option<Vec<f32>>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ConceptCandidate {
    /// Note indices into `ConceptGraph::notes`, sorted.
    pub members: Vec<usize>,
    pub score: ConceptScore,
}

fn classify_kind(kind: &str) -> (&'static str, Option<String>) {
    let k = kind.trim().to_ascii_lowercase();
    match k.as_str() {
        "" | "link" | "wikilink" | "reference" => ("link", None),
        "bond" | "similar" | "contrasts" | "bonds" => ("inferred", None),
        other => ("relation", Some(other.to_string())),
    }
}

/// Build the weighted note graph from the graph export and note vectors.
/// `edges` are the vault's note-level edges (wikilinks, typed relations and
/// inferred bonds). Vectors are keyed by note id; missing notes simply have
/// no semantic signal. Everything is ordered by sorted note id.
pub fn build_concept_graph(
    mut notes: Vec<ConceptNote>,
    edges: &[GraphEdge],
    vectors: &BTreeMap<String, Vec<f32>>,
) -> ConceptGraph {
    notes.sort_by(|a, b| a.id.cmp(&b.id));
    notes.dedup_by(|a, b| a.id == b.id);
    let by_id: BTreeMap<String, usize> = notes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.clone(), i))
        .collect();
    let n = notes.len();
    let mut ties: BTreeMap<(usize, usize), PairTie> = BTreeMap::new();
    for e in edges {
        let (Some(&a), Some(&b)) = (by_id.get(&e.from), by_id.get(&e.to)) else {
            continue;
        };
        if a == b {
            continue;
        }
        let key = (a.min(b), a.max(b));
        let (class, rel) = classify_kind(&e.kind);
        let tie = ties.entry(key).or_default();
        match class {
            "relation" => {
                if tie.relation.is_none() {
                    tie.relation = rel;
                }
            }
            "link" => tie.link = true,
            _ => tie.inferred = true,
        }
    }
    let vecs: Vec<Option<Vec<f32>>> = notes
        .iter()
        .map(|note| vectors.get(&note.id).cloned())
        .collect();
    // Semantic pairs above the floor (both notes embedded).
    let with_vec: Vec<usize> = (0..n).filter(|&i| vecs[i].is_some()).collect();
    for wi in 0..with_vec.len() {
        for wj in (wi + 1)..with_vec.len() {
            let a = with_vec[wi];
            let b = with_vec[wj];
            let (Some(va), Some(vb)) = (&vecs[a], &vecs[b]) else {
                continue;
            };
            let cos = cosine(va, vb);
            if !cos.is_finite() || cos < SEMANTIC_FLOOR {
                continue;
            }
            let key = (a.min(b), a.max(b));
            let tie = ties.entry(key).or_default();
            tie.semantic = tie.semantic.max(cos);
        }
    }
    // Final weights.
    for tie in ties.values_mut() {
        let base = if tie.relation.is_some() {
            WEIGHT_RELATION
        } else if tie.link {
            WEIGHT_LINK
        } else if tie.inferred {
            WEIGHT_INFERRED
        } else {
            0.0
        };
        let sem = if tie.semantic >= SEMANTIC_FLOOR {
            WEIGHT_SEMANTIC_MAX
                * (((tie.semantic - SEMANTIC_FLOOR) / (1.0 - SEMANTIC_FLOOR)) as f64).clamp(0.0, 1.0)
        } else {
            0.0
        };
        tie.weight = (base + sem).min(1.0);
    }
    ties.retain(|_, t| t.weight >= 0.05);
    ConceptGraph {
        notes,
        by_id,
        ties,
        vectors: vecs,
    }
}

impl ConceptGraph {
    /// Symmetric adjacency of the qualifying graph (ties >= MIN_TIE_WEIGHT).
    pub fn adjacency(&self) -> Vec<Vec<(usize, f64)>> {
        let mut adj = vec![Vec::new(); self.notes.len()];
        for (&(a, b), t) in &self.ties {
            if t.weight < MIN_TIE_WEIGHT {
                continue;
            }
            adj[a].push((b, t.weight));
            adj[b].push((a, t.weight));
        }
        for list in adj.iter_mut() {
            list.sort_by_key(|x| x.0);
        }
        adj
    }
}

/// Greedy agglomerative modularity (Clauset–Newman–Moore), fully
/// deterministic: ties in gain are broken by the lowest (community, community)
/// pair, communities keep their smallest node as representative.
pub fn greedy_modularity(n: usize, edges: &[(usize, usize, f64)]) -> Vec<usize> {
    if n == 0 {
        return Vec::new();
    }
    let mut tot = vec![0.0f64; n];
    let mut cadj: Vec<BTreeMap<usize, f64>> = vec![BTreeMap::new(); n];
    let mut members: Vec<BTreeSet<usize>> = (0..n).map(|i| BTreeSet::from([i])).collect();
    let mut m2 = 0.0f64;
    for &(a, b, w) in edges {
        if a == b || b >= n || a >= n || w <= 0.0 || !w.is_finite() {
            continue;
        }
        *cadj[a].entry(b).or_insert(0.0) += w;
        *cadj[b].entry(a).or_insert(0.0) += w;
        tot[a] += w;
        tot[b] += w;
        m2 += 2.0 * w;
    }
    if m2 <= 0.0 {
        return (0..n).collect();
    }
    loop {
        let mut best: Option<(f64, usize, usize)> = None;
        for (a, nbrs) in cadj.iter().enumerate() {
            for (&b, &w) in nbrs {
                if b <= a || members[b].is_empty() || members[a].is_empty() {
                    continue;
                }
                let gain = w - (tot[a] * tot[b]) / m2;
                if gain > 1e-12 {
                    match best {
                        Some((bg, _, _)) if bg >= gain - 1e-12 => {}
                        _ => best = Some((gain, a, b)),
                    }
                }
            }
        }
        let Some((_, a, b)) = best else { break };
        // Merge b into a (a < b by construction).
        let nb: Vec<(usize, f64)> = cadj[b].iter().map(|(&x, &w)| (x, w)).collect();
        for (x, w) in nb {
            cadj[x].remove(&b);
            if x != a {
                *cadj[a].entry(x).or_insert(0.0) += w;
                *cadj[x].entry(a).or_insert(0.0) += w;
            }
        }
        cadj[b].clear();
        cadj[a].remove(&b);
        tot[a] += tot[b];
        tot[b] = 0.0;
        let moved: Vec<usize> = members[b].iter().copied().collect();
        for node in moved {
            members[a].insert(node);
        }
        members[b].clear();
    }
    let mut labels = vec![0usize; n];
    for (rep, set) in members.iter().enumerate() {
        for &node in set {
            labels[node] = rep;
        }
    }
    labels
}

fn prune_cluster(adj: &[Vec<(usize, f64)>], members: &[usize]) -> Vec<usize> {
    let mut set: BTreeSet<usize> = members.iter().copied().collect();
    loop {
        let mut drop: Option<usize> = None;
        for &i in &set {
            let mut inner = 0.0;
            let mut outer = 0.0;
            let mut inner_n = 0usize;
            for &(j, w) in &adj[i] {
                if set.contains(&j) {
                    inner += w;
                    inner_n += 1;
                } else {
                    outer += w;
                }
            }
            let share = if inner + outer > 0.0 { inner / (inner + outer) } else { 0.0 };
            // A member needs at least two ties into the cluster: a single
            // tether is a twig on the branch, not part of the cluster.
            if inner_n < 2 || share < 0.25 {
                drop = Some(i);
                break;
            }
        }
        match drop {
            Some(i) => {
                set.remove(&i);
            }
            None => break,
        }
    }
    set.into_iter().collect()
}

fn score_cluster(
    g: &ConceptGraph,
    adj: &[Vec<(usize, f64)>],
    members: &[usize],
    now: i64,
) -> ConceptScore {
    let n = members.len();
    let set: BTreeSet<usize> = members.iter().copied().collect();
    let mut w_in = 0.0f64;
    let mut relations = 0usize;
    let mut echoes = 0usize;
    let mut cos_sum = 0.0f64;
    let mut cos_n = 0usize;
    for (ix, &a) in members.iter().enumerate() {
        for &b in &members[ix + 1..] {
            let key = (a.min(b), a.max(b));
            if let Some(t) = g.ties.get(&key) {
                w_in += t.weight;
                if t.relation.is_some() || t.link {
                    relations += 1;
                } else if t.semantic >= SEMANTIC_FLOOR {
                    echoes += 1;
                }
            }
            if let (Some(va), Some(vb)) = (&g.vectors[a], &g.vectors[b]) {
                let c = cosine(va, vb) as f64;
                if c.is_finite() {
                    cos_sum += c.max(0.0);
                    cos_n += 1;
                }
            }
        }
    }
    let pairs = if n >= 2 { (n * (n - 1) / 2) as f64 } else { 1.0 };
    let density = (w_in / pairs).clamp(0.0, 1.0);
    let coherence = if cos_n > 0 { (cos_sum / cos_n as f64).clamp(0.0, 1.0) } else { 0.0 };
    let density_score = ((density - 0.30) / 0.55).clamp(0.0, 1.0);
    let coherence_score = ((coherence - 0.35) / 0.45).clamp(0.0, 1.0);
    let has_semantics = cos_n * 2 >= n;
    let integration = if has_semantics {
        0.55 * density_score + 0.45 * coherence_score
    } else {
        density_score
    };
    let mut w_out = 0.0f64;
    for &i in &set {
        for &(j, w) in &adj[i] {
            if !set.contains(&j) {
                w_out += w;
            }
        }
    }
    let distinctness = if w_in + w_out > 0.0 {
        (w_in / (w_in + w_out)).clamp(0.0, 1.0)
    } else {
        0.0
    };
    ConceptScore {
        integration: round4(integration),
        density: round4(density),
        coherence: round4(coherence),
        distinctness: round4(distinctness),
        internal_relations: relations,
        internal_echoes: echoes,
        cut_to_outside: round4(w_out),
        assessed_ms: now,
    }
}

/// Every qualifying cluster in the graph, ordered strongest first.
pub fn detect_concepts(g: &ConceptGraph) -> Vec<ConceptCandidate> {
    let n = g.notes.len();
    if n < MIN_MEMBERS {
        return Vec::new();
    }
    let adj = g.adjacency();
    let edges: Vec<(usize, usize, f64)> = g
        .ties
        .iter()
        .filter(|(_, t)| t.weight >= MIN_TIE_WEIGHT)
        .map(|(&(a, b), t)| (a, b, t.weight))
        .collect();
    if edges.is_empty() {
        return Vec::new();
    }
    let labels = greedy_modularity(n, &edges);
    let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (i, &c) in labels.iter().enumerate() {
        groups.entry(c).or_default().push(i);
    }
    let now = now_ms();
    let mut out: Vec<ConceptCandidate> = Vec::new();
    for (_, group) in groups {
        if group.len() < MIN_MEMBERS {
            continue;
        }
        let pruned = prune_cluster(&adj, &group);
        if pruned.len() < MIN_MEMBERS {
            continue;
        }
        let score = score_cluster(g, &adj, &pruned, now);
        if score.integration < MIN_INTEGRATION || score.distinctness < MIN_DISTINCTNESS {
            continue;
        }
        out.push(ConceptCandidate {
            members: pruned,
            score,
        });
    }
    out.sort_by(|a, b| {
        b.score
            .integration
            .partial_cmp(&a.score.integration)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                b.score
                    .distinctness
                    .partial_cmp(&a.score.distinctness)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a.members.cmp(&b.members))
    });
    out
}

/// A cluster strong enough to become a branch on its own.
pub fn auto_adopts(c: &ConceptCandidate) -> bool {
    c.members.len() >= MIN_MEMBERS
        && c.score.integration >= AUTO_INTEGRATION
        && c.score.distinctness >= AUTO_DISTINCTNESS
}

// ----- naming / palette -----------------------------------------------------

fn title_case(raw: &str) -> String {
    raw.split(|c: char| c == '-' || c == '_' || c.is_whitespace())
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut chars = w.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn suggest_name(g: &ConceptGraph, members: &[usize], taken: &BTreeSet<String>) -> String {
    // 1. A tag shared by every member.
    let mut tag_counts: BTreeMap<String, usize> = BTreeMap::new();
    for &i in members {
        let mut seen: BTreeSet<String> = BTreeSet::new();
        for t in &g.notes[i].tags {
            let norm = t.trim().trim_start_matches('#').to_lowercase();
            if !norm.is_empty() {
                seen.insert(norm);
            }
        }
        for t in seen {
            *tag_counts.entry(t).or_insert(0) += 1;
        }
    }
    let full = members.len();
    let mut shared_tags: Vec<String> = tag_counts
        .into_iter()
        .filter(|(_, c)| *c == full)
        .map(|(t, _)| t)
        .collect();
    shared_tags.sort_by(|a, b| a.len().cmp(&b.len()).then_with(|| a.cmp(b)));
    for tag in shared_tags {
        let name = title_case(&tag);
        if !name.is_empty() && !taken.contains(&name.to_lowercase()) {
            return name;
        }
    }
    // 2. A content term shared by every member (or by most).
    let mut term_counts: BTreeMap<String, usize> = BTreeMap::new();
    for &i in members {
        let mut seen: BTreeSet<String> = BTreeSet::new();
        for t in &g.notes[i].terms {
            let norm = t.trim().to_lowercase();
            if norm.chars().count() >= 3 {
                seen.insert(norm);
            }
        }
        for t in seen {
            *term_counts.entry(t).or_insert(0) += 1;
        }
    }
    let mut ranked: Vec<(String, usize)> = term_counts.into_iter().collect();
    ranked.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.0.chars().count().cmp(&a.0.chars().count()))
            .then_with(|| a.0.cmp(&b.0))
    });
    for (term, count) in ranked {
        if count * 2 < full {
            break;
        }
        let name = title_case(&term);
        if !name.is_empty() && !taken.contains(&name.to_lowercase()) {
            return name;
        }
    }
    // 3. The two best-connected titles.
    let mut order: Vec<usize> = members.to_vec();
    order.sort_by(|a, b| {
        g.notes[*a]
            .title
            .to_lowercase()
            .cmp(&g.notes[*b].title.to_lowercase())
            .then_with(|| g.notes[*a].id.cmp(&g.notes[*b].id))
    });
    let a = g.notes[order[0]].title.trim();
    let b = g.notes[order.get(1).copied().unwrap_or(order[0])].title.trim();
    let base = if a.eq_ignore_ascii_case(b) || b.is_empty() {
        format!("{a} cluster")
    } else {
        format!("{a} & {b}")
    };
    let mut name = base.clone();
    let mut k = 2;
    while taken.contains(&name.to_lowercase()) {
        name = format!("{base} {k}");
        k += 1;
    }
    name
}

fn suggest_summary(score: &ConceptScore, n: usize) -> String {
    let rel = score.internal_relations;
    let echo = score.internal_echoes;
    if rel + echo > 0 {
        format!(
            "{n} notes held together by {rel} {} and {echo} close {}.",
            if rel == 1 { "relation" } else { "relations" },
            if echo == 1 { "echo" } else { "echoes" },
        )
    } else {
        format!("{n} notes that sit close together.")
    }
}

fn pick_colour(store: &ConceptStore, avoid: Option<&str>) -> String {
    let used: BTreeSet<&str> = store.concepts.iter().map(|c| c.color.as_str()).collect();
    for hue in CONCEPT_PALETTE {
        if !used.contains(hue) {
            return hue.to_string();
        }
    }
    if let Some(a) = avoid {
        return a.to_string();
    }
    let seed = store.concepts.len() % CONCEPT_PALETTE.len();
    CONCEPT_PALETTE[seed].to_string()
}

fn concept_words(score: &ConceptScore) -> (&'static str, &'static str) {
    let label = if score.integration >= 0.8 {
        "Very tightly integrated"
    } else if score.integration >= 0.62 {
        "Closely integrated"
    } else if score.integration >= 0.5 {
        "Well integrated"
    } else {
        "Loosely linked"
    };
    (label, "")
}

pub fn integration_plain(score: &ConceptScore) -> (String, String) {
    let label = concept_words(score).0.to_string();
    let pct = (score.density * 100.0).round() as i64;
    let words = if score.coherence > 0.0 {
        format!(
            "{} — on average each pair of notes shares {pct}% of the full tie weight, and their meanings sit at {:.0}% similarity.",
            label,
            score.coherence * 100.0
        )
    } else if score.integration >= 0.8 {
        format!(
            "{label} — nearly every pair of notes inside is joined directly; each pair carries {pct}% of the full tie weight."
        )
    } else {
        format!(
            "{label} — most notes are joined directly to the others; each pair carries {pct}% of the full tie weight."
        )
    };
    (label, words)
}

pub fn distinctness_plain(score: &ConceptScore) -> (String, String) {
    let pct = (score.distinctness * 100.0).round() as i64;
    let (label, words) = if score.distinctness >= 0.85 {
        (
            "Stands on its own",
            format!("{pct}% of this branch's ties stay inside it — it is a world of its own."),
        )
    } else if score.distinctness >= 0.68 {
        (
            "Distinct",
            format!("{pct}% of this branch's ties stay inside it; a few threads reach the rest of the tree."),
        )
    } else {
        (
            "Leans on the rest",
            format!("{pct}% of this branch's ties stay inside it; it shares a lot with the notes around it."),
        )
    };
    (label.to_string(), words)
}

// ----- vault integration ----------------------------------------------------

fn concepts_path(vault: &Vault) -> PathBuf {
    meta_dir(vault.root()).join("concepts.json")
}

impl Vault {
    pub(crate) fn load_concept_store(&self) -> Result<ConceptStore> {
        let path = concepts_path(self);
        let raw = match std::fs::read_to_string(&path) {
            Ok(r) => r,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(ConceptStore {
                    version: STORE_VERSION,
                    ..Default::default()
                });
            }
            Err(e) => return Err(e.into()),
        };
        let mut store: ConceptStore = serde_json::from_str(&raw).unwrap_or_default();
        if store.version == 0 {
            store.version = STORE_VERSION;
        }
        Ok(store)
    }

    pub(crate) fn save_concept_store(&self, store: &ConceptStore) -> Result<()> {
        let mut sorted = store.clone();
        sorted.concepts.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        });
        for c in sorted.concepts.iter_mut() {
            c.members.sort();
            c.members.dedup();
        }
        let json = serde_json::to_string_pretty(&sorted)?;
        write_atomic(&concepts_path(self), json.as_bytes())?;
        Ok(())
    }

    fn build_concept_graph(&mut self) -> Result<ConceptGraph> {
        let rows = self.index.all_notes()?;
        let mut notes: Vec<ConceptNote> = Vec::with_capacity(rows.len());
        for row in &rows {
            let mut terms: Vec<String> = Vec::new();
            if let Some((title, body)) = self.index.note_title_body(&row.id)? {
                let (tokens, _) = crate::bonds::content_terms(&format!("{title} {body}"));
                terms = tokens;
            }
            notes.push(ConceptNote {
                id: row.id.clone(),
                title: row.title.clone(),
                path: row.path.clone(),
                tags: row.tags.clone(),
                terms,
            });
        }
        let edges = self.graph()?.edges;
        let vecs: BTreeMap<String, Vec<f32>> = self
            .index
            .note_vectors(SEMANTIC_MODEL_ID)?
            .into_iter()
            .collect();
        Ok(build_concept_graph(notes, &edges, &vecs))
    }

    fn concept_index(g: &ConceptGraph, ids: &[String]) -> Vec<usize> {
        let mut out: Vec<usize> = ids
            .iter()
            .filter_map(|id| g.by_id.get(id).copied())
            .collect();
        out.sort();
        out.dedup();
        out
    }

    fn jaccard(a: &BTreeSet<String>, b: &BTreeSet<String>) -> f64 {
        if a.is_empty() && b.is_empty() {
            return 0.0;
        }
        let inter = a.intersection(b).count() as f64;
        let union = a.union(b).count() as f64;
        if union == 0.0 {
            0.0
        } else {
            inter / union
        }
    }

    fn overlap(a: &BTreeSet<String>, b: &BTreeSet<String>) -> f64 {
        let big = a.len().max(b.len());
        if big == 0 {
            return 0.0;
        }
        a.intersection(b).count() as f64 / big as f64
    }

    fn find_concept<'a>(store: &'a ConceptStore, query: &str) -> Option<&'a Concept> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return None;
        }
        store
            .concepts
            .iter()
            .find(|c| c.id.eq_ignore_ascii_case(&q) || c.id.to_lowercase().starts_with(&q))
            .or_else(|| store.concepts.iter().find(|c| c.name.to_lowercase() == q))
            .or_else(|| {
                store
                    .concepts
                    .iter()
                    .find(|c| c.name.to_lowercase().contains(&q))
            })
    }

    fn find_concept_index(store: &ConceptStore, query: &str) -> Option<usize> {
        Self::find_concept(store, query).and_then(|c| store.concepts.iter().position(|x| x.id == c.id))
    }

    fn rescore_concept(g: &ConceptGraph, members: &[String]) -> ConceptScore {
        let idx = Self::concept_index(g, members);
        let adj = g.adjacency();
        if idx.len() < 2 {
            return ConceptScore {
                assessed_ms: now_ms(),
                ..Default::default()
            };
        }
        let clean: Vec<usize> = idx.into_iter().filter(|&i| !g.notes[i].id.is_empty()).collect();
        score_cluster(g, &adj, &clean, now_ms())
    }

    /// Every concept, ordered by name.
    pub fn concepts(&mut self) -> Result<Vec<Concept>> {
        let store = self.load_concept_store()?;
        let mut out = store.concepts;
        out.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    /// Clusters the detector found that are not branches yet and were not
    /// dismissed — for accepting or dismissing.
    pub fn concept_suggestions(&mut self) -> Result<Vec<ConceptSuggestion>> {
        let g = self.build_concept_graph()?;
        let store = self.load_concept_store()?;
        let candidates = detect_concepts(&g);
        let existing: Vec<BTreeSet<String>> = store
            .concepts
            .iter()
            .map(|c| c.members.iter().cloned().collect())
            .collect();
        let dismissed: Vec<BTreeSet<String>> = store
            .dismissed
            .iter()
            .map(|m| m.iter().cloned().collect())
            .collect();
        let taken: BTreeSet<String> = store
            .concepts
            .iter()
            .map(|c| c.name.to_lowercase())
            .collect();
        let mut out: Vec<ConceptSuggestion> = Vec::new();
        for cand in candidates {
            let members: Vec<String> = cand.members.iter().map(|&i| g.notes[i].id.clone()).collect();
            let set: BTreeSet<String> = members.iter().cloned().collect();
            if existing.iter().any(|e| Self::overlap(e, &set) >= 0.5) {
                continue;
            }
            if dismissed.iter().any(|d| Self::jaccard(d, &set) >= 0.6) {
                continue;
            }
            let name = suggest_name(&g, &cand.members, &taken);
            let mut used = taken.clone();
            used.insert(name.to_lowercase());
            out.push(ConceptSuggestion {
                summary: suggest_summary(&cand.score, members.len()),
                name,
                color: pick_colour(&store, None),
                members,
                score: cand.score,
            });
            if out.len() >= 12 {
                break;
            }
        }
        Ok(out)
    }

    /// Re-detect concepts and reconcile them with what is stored. Names and
    /// colours survive when the cluster is recognisably the same.
    pub fn concepts_recompute(&mut self) -> Result<ConceptRecomputeReport> {
        let started = Instant::now();
        let g = self.build_concept_graph()?;
        let candidates = detect_concepts(&g);
        let mut store = self.load_concept_store()?;
        let now = now_ms();
        let mut matched: Vec<Option<usize>> = vec![None; store.concepts.len()];
        let mut created = 0usize;
        let mut updated = 0usize;

        for cand in &candidates {
            let members: Vec<String> = cand.members.iter().map(|&i| g.notes[i].id.clone()).collect();
            let set: BTreeSet<String> = members.iter().cloned().collect();
            // Match to the existing concept sharing the most members.
            let mut best: Option<(usize, f64)> = None;
            for (ci, c) in store.concepts.iter().enumerate() {
                if matched[ci].is_some() {
                    continue;
                }
                let cset: BTreeSet<String> = c.members.iter().cloned().collect();
                let ov = Self::overlap(&cset, &set);
                if ov >= 0.5 {
                    match best {
                        Some((_, bo)) if bo >= ov => {}
                        _ => best = Some((ci, ov)),
                    }
                }
            }
            if let Some((ci, _)) = best {
                let before: BTreeSet<String> = store.concepts[ci].members.iter().cloned().collect();
                let renamed = if !store.concepts[ci].name_edited && Self::jaccard(&before, &set) < 0.8 {
                    let own_id = store.concepts[ci].id.clone();
                    let taken: BTreeSet<String> = store
                        .concepts
                        .iter()
                        .filter(|x| x.id != own_id)
                        .map(|x| x.name.to_lowercase())
                        .collect();
                    Some(suggest_name(&g, &cand.members, &taken))
                } else {
                    None
                };
                let c = &mut store.concepts[ci];
                c.members = members;
                c.score = cand.score.clone();
                c.updated_ms = now;
                if let Some(name) = renamed {
                    c.name = name;
                }
                c.summary = suggest_summary(&c.score, c.members.len());
                matched[ci] = Some(ci);
                updated += 1;
            } else if auto_adopts(cand) && store.concepts.len() < MAX_CONCEPTS {
                let taken: BTreeSet<String> = store
                    .concepts
                    .iter()
                    .map(|c| c.name.to_lowercase())
                    .collect();
                let name = suggest_name(&g, &cand.members, &taken);
                let color = pick_colour(&store, None);
                let summary = suggest_summary(&cand.score, members.len());
                store.concepts.push(Concept {
                    id: new_prefixed("cn_"),
                    name,
                    summary,
                    members,
                    color,
                    created_ms: now,
                    updated_ms: now,
                    name_edited: false,
                    color_edited: false,
                    origin: "detected".into(),
                    manual: false,
                    score: cand.score.clone(),
                });
                matched.push(Some(store.concepts.len() - 1));
                created += 1;
            }
        }

        // Existing concepts the detector no longer sees: auto ones dissolve,
        // hand-made ones stay.
        let mut dissolved = 0usize;
        let mut kept = 0usize;
        let mut next: Vec<Concept> = Vec::with_capacity(store.concepts.len());
        for (ci, c) in store.concepts.drain(..).enumerate() {
            let auto = c.origin == "detected" && !c.name_edited && !c.color_edited && !c.manual;
            if matched[ci].is_some() {
                next.push(c);
            } else if auto {
                dissolved += 1;
            } else {
                kept += 1;
                next.push(c);
            }
        }
        store.concepts = next;
        for c in store.concepts.iter_mut() {
            c.members.sort();
            c.members.dedup();
        }
        store.version = STORE_VERSION;
        store.last_recompute_ms = now;
        let suggestions = self.concept_suggestions()?.len();
        let concepts = store.concepts.clone();
        self.save_concept_store(&store)?;
        let mut sorted = concepts;
        sorted.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(ConceptRecomputeReport {
            created,
            updated,
            dissolved,
            kept,
            suggestions,
            concepts: sorted,
            ms: started.elapsed().as_millis() as u64,
        })
    }

    /// Spaced background recompute: runs at most once per TICK_INTERVAL_MS
    /// (or when no recompute happened before and the vault has notes).
    pub fn concepts_tick(&mut self) -> Result<Option<ConceptRecomputeReport>> {
        let store = self.load_concept_store()?;
        let now = now_ms();
        if store.last_recompute_ms > 0 && now - store.last_recompute_ms < TICK_INTERVAL_MS {
            return Ok(None);
        }
        if self.index.note_count()? < MIN_MEMBERS {
            return Ok(None);
        }
        self.concepts_recompute().map(Some)
    }

    /// The concept a note belongs to, if any.
    pub fn concept_for_note(&mut self, note_query: &str) -> Result<Option<Concept>> {
        let id = self.resolve_note_id(note_query)?;
        let store = self.load_concept_store()?;
        Ok(store
            .concepts
            .into_iter()
            .find(|c| c.members.iter().any(|m| m == &id)))
    }

    /// Full view of one concept: members, the ties holding it together and
    /// the integration / distinctness stated in plain words.
    pub fn concept_detail(&mut self, concept_query: &str) -> Result<ConceptDetail> {
        let store = self.load_concept_store()?;
        let mut concept = Self::find_concept(&store, concept_query)
            .cloned()
            .ok_or_else(|| AswatthaError::ConceptNotFound(format!("concept not found: {concept_query}")))?;
        let g = self.build_concept_graph()?;
        let idx = Self::concept_index(&g, &concept.members);
        let adj = g.adjacency();
        if idx.len() >= 2 {
            concept.score = score_cluster(&g, &adj, &idx, now_ms());
            concept.summary = suggest_summary(&concept.score, idx.len());
        }
        let members: Vec<ConceptMember> = idx
            .iter()
            .map(|&i| ConceptMember {
                id: g.notes[i].id.clone(),
                title: g.notes[i].title.clone(),
                path: g.notes[i].path.clone(),
                tags: g.notes[i].tags.clone(),
            })
            .collect();
        let set: BTreeSet<usize> = idx.iter().copied().collect();
        let mut holding: Vec<ConceptHolding> = Vec::new();
        for (ix, &a) in idx.iter().enumerate() {
            for &b in &idx[ix + 1..] {
                let key = (a.min(b), a.max(b));
                let Some(t) = g.ties.get(&key) else { continue };
                if t.weight < MIN_TIE_WEIGHT {
                    continue;
                }
                let (basis, kind) = if let Some(rel) = &t.relation {
                    ("relation", rel.clone())
                } else if t.link {
                    ("link", "link".to_string())
                } else if t.semantic >= SEMANTIC_FLOOR {
                    ("echo", "echo".to_string())
                } else {
                    continue;
                };
                holding.push(ConceptHolding {
                    from_id: g.notes[key.0].id.clone(),
                    from_title: g.notes[key.0].title.clone(),
                    to_id: g.notes[key.1].id.clone(),
                    to_title: g.notes[key.1].title.clone(),
                    kind,
                    basis: basis.to_string(),
                    weight: round4(t.weight),
                    similarity: if t.semantic > 0.0 {
                        Some(round4(t.semantic as f64))
                    } else {
                        None
                    },
                });
            }
        }
        holding.sort_by(|a, b| {
            b.weight
                .partial_cmp(&a.weight)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.from_id.cmp(&b.from_id))
                .then_with(|| a.to_id.cmp(&b.to_id))
                .then_with(|| a.kind.cmp(&b.kind))
        });
        holding.truncate(60);
        let mut outside: BTreeSet<usize> = BTreeSet::new();
        for &i in &set {
            for &(j, w) in &adj[i] {
                if !set.contains(&j) && w >= MIN_TIE_WEIGHT {
                    outside.insert(j);
                }
            }
        }
        let (integration_label, integration_words) = integration_plain(&concept.score);
        let (distinctness_label, distinctness_words) = distinctness_plain(&concept.score);
        Ok(ConceptDetail {
            concept,
            members,
            holding,
            integration_label,
            integration_words,
            distinctness_label,
            distinctness_words,
            outside_ties: outside.len(),
        })
    }

    /// Promote a set of notes by hand into a concept.
    pub fn concept_promote(
        &mut self,
        name: Option<&str>,
        note_queries: &[String],
    ) -> Result<Concept> {
        let mut ids: Vec<String> = Vec::new();
        for q in note_queries {
            let id = self.resolve_note_id(q)?;
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        ids.sort();
        if ids.len() < 2 {
            return Err(AswatthaError::InvalidArgument(
                "a concept needs at least two notes".into(),
            ));
        }
        let g = self.build_concept_graph()?;
        let mut store = self.load_concept_store()?;
        let now = now_ms();
        let set: BTreeSet<String> = ids.iter().cloned().collect();
        store
            .dismissed
            .retain(|d| Self::jaccard(&d.iter().cloned().collect(), &set) < 0.6);
        let taken: BTreeSet<String> = store
            .concepts
            .iter()
            .map(|c| c.name.to_lowercase())
            .collect();
        let idx = Self::concept_index(&g, &ids);
        let auto_name = if idx.len() >= 2 {
            suggest_name(&g, &idx, &taken)
        } else {
            format!("{} & {}", ids[0], ids[1])
        };
        let given = name.map(str::trim).filter(|s| !s.is_empty());
        let concept_name = match given {
            Some(n) => n.to_string(),
            None => auto_name,
        };
        let score = Self::rescore_concept(&g, &ids);
        let concept = Concept {
            id: new_prefixed("cn_"),
            name: concept_name,
            summary: suggest_summary(&score, ids.len()),
            members: ids,
            color: pick_colour(&store, None),
            created_ms: now,
            updated_ms: now,
            name_edited: given.is_some(),
            color_edited: false,
            origin: "promoted".into(),
            manual: true,
            score,
        };
        store.concepts.push(concept.clone());
        self.save_concept_store(&store)?;
        Ok(concept)
    }

    pub fn concept_add_note(&mut self, concept_query: &str, note_query: &str) -> Result<Concept> {
        let note_id = self.resolve_note_id(note_query)?;
        let mut store = self.load_concept_store()?;
        let ci = Self::find_concept_index(&store, concept_query)
            .ok_or_else(|| AswatthaError::ConceptNotFound(format!("concept not found: {concept_query}")))?;
        if !store.concepts[ci].members.contains(&note_id) {
            store.concepts[ci].members.push(note_id);
            store.concepts[ci].members.sort();
            store.concepts[ci].manual = true;
            store.concepts[ci].updated_ms = now_ms();
        }
        let members = store.concepts[ci].members.clone();
        let g = self.build_concept_graph()?;
        let score = Self::rescore_concept(&g, &members);
        store.concepts[ci].score = score;
        store.concepts[ci].summary = suggest_summary(&store.concepts[ci].score, members.len());
        let out = store.concepts[ci].clone();
        self.save_concept_store(&store)?;
        Ok(out)
    }

    /// Remove a note from a concept. The note itself is untouched.
    pub fn concept_remove_note(&mut self, concept_query: &str, note_query: &str) -> Result<Concept> {
        let note_id = self.resolve_note_id(note_query)?;
        let mut store = self.load_concept_store()?;
        let ci = Self::find_concept_index(&store, concept_query)
            .ok_or_else(|| AswatthaError::ConceptNotFound(format!("concept not found: {concept_query}")))?;
        store.concepts[ci].members.retain(|m| m != &note_id);
        store.concepts[ci].manual = true;
        store.concepts[ci].updated_ms = now_ms();
        let members = store.concepts[ci].members.clone();
        let g = self.build_concept_graph()?;
        store.concepts[ci].score = Self::rescore_concept(&g, &members);
        store.concepts[ci].summary = suggest_summary(&store.concepts[ci].score, members.len());
        let out = store.concepts[ci].clone();
        if out.members.is_empty() {
            store.concepts.remove(ci);
        }
        self.save_concept_store(&store)?;
        Ok(out)
    }

    pub fn concept_rename(&mut self, concept_query: &str, name: &str) -> Result<Concept> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AswatthaError::InvalidArgument("a concept needs a name".into()));
        }
        let mut store = self.load_concept_store()?;
        let ci = Self::find_concept_index(&store, concept_query)
            .ok_or_else(|| AswatthaError::ConceptNotFound(format!("concept not found: {concept_query}")))?;
        store.concepts[ci].name = name.to_string();
        store.concepts[ci].name_edited = true;
        store.concepts[ci].updated_ms = now_ms();
        let out = store.concepts[ci].clone();
        self.save_concept_store(&store)?;
        Ok(out)
    }

    pub fn concept_set_color(&mut self, concept_query: &str, color: &str) -> Result<Concept> {
        let color = color.trim().to_lowercase();
        if !CONCEPT_PALETTE.contains(&color.as_str()) {
            return Err(AswatthaError::InvalidArgument(format!(
                "unknown palette colour: {color}"
            )));
        }
        let mut store = self.load_concept_store()?;
        let ci = Self::find_concept_index(&store, concept_query)
            .ok_or_else(|| AswatthaError::ConceptNotFound(format!("concept not found: {concept_query}")))?;
        store.concepts[ci].color = color;
        store.concepts[ci].color_edited = true;
        store.concepts[ci].updated_ms = now_ms();
        let out = store.concepts[ci].clone();
        self.save_concept_store(&store)?;
        Ok(out)
    }

    /// Merge another concept into this one (members unioned, target kept).
    pub fn concept_merge(&mut self, concept_query: &str, other_query: &str) -> Result<Concept> {
        let mut store = self.load_concept_store()?;
        let mut a = Self::find_concept_index(&store, concept_query)
            .ok_or_else(|| AswatthaError::ConceptNotFound(format!("concept not found: {concept_query}")))?;
        let b = Self::find_concept_index(&store, other_query)
            .ok_or_else(|| AswatthaError::ConceptNotFound(format!("concept not found: {other_query}")))?;
        if a == b {
            return Err(AswatthaError::InvalidArgument(
                "a concept cannot merge with itself".into(),
            ));
        }
        let other = store.concepts.remove(b);
        if b < a {
            a -= 1;
        }
        let target = &mut store.concepts[a];
        target.members.extend(other.members);
        target.members.sort();
        target.members.dedup();
        target.manual = true;
        target.origin = "merged".into();
        target.updated_ms = now_ms();
        let members = target.members.clone();
        let g = self.build_concept_graph()?;
        if idx_ok(&g, &members) {
            let score = Self::rescore_concept(&g, &members);
            store.concepts[a].score = score;
        }
        store.concepts[a].summary = suggest_summary(&store.concepts[a].score, members.len());
        let out = store.concepts[a].clone();
        self.save_concept_store(&store)?;
        Ok(out)
    }

    /// Dissolve a concept. Its notes are untouched; the cluster is dismissed so
    /// the detector does not immediately rebuild it.
    pub fn concept_dissolve(&mut self, concept_query: &str) -> Result<()> {
        let mut store = self.load_concept_store()?;
        let ci = Self::find_concept_index(&store, concept_query)
            .ok_or_else(|| AswatthaError::ConceptNotFound(format!("concept not found: {concept_query}")))?;
        let removed = store.concepts.remove(ci);
        if removed.members.len() >= MIN_MEMBERS {
            store.dismissed.push(removed.members.clone());
        }
        self.save_concept_store(&store)?;
        Ok(())
    }

    /// Dismiss a detector suggestion for this set of notes.
    pub fn concept_dismiss(&mut self, members: &[String]) -> Result<()> {
        let mut set: Vec<String> = members.to_vec();
        set.sort();
        set.dedup();
        if set.is_empty() {
            return Ok(());
        }
        let mut store = self.load_concept_store()?;
        let incoming: BTreeSet<String> = set.iter().cloned().collect();
        if store
            .dismissed
            .iter()
            .any(|d| Self::jaccard(&d.iter().cloned().collect(), &incoming) >= 0.6)
        {
            return Ok(());
        }
        store.dismissed.push(set);
        self.save_concept_store(&store)?;
        Ok(())
    }

    /// Accept a suggestion: promote its members into a concept.
    pub fn concept_accept(&mut self, members: &[String], name: Option<&str>) -> Result<Concept> {
        self.concept_promote(name, members)
    }
}

fn idx_ok(g: &ConceptGraph, members: &[String]) -> bool {
    members.iter().filter(|m| g.by_id.contains_key(*m)).count() >= 2
}

/// Attach the persisted concept branches to a graph export (no recompute).
pub(crate) fn attach_concepts(graph: &mut Graph, store: &ConceptStore) {
    let mut branches: Vec<ConceptBranch> = store
        .concepts
        .iter()
        .filter(|c| c.members.len() >= 2)
        .map(|c| ConceptBranch {
            id: c.id.clone(),
            name: c.name.clone(),
            color: c.color.clone(),
            summary: c.summary.clone(),
            members: c.members.clone(),
            integration: c.score.integration,
            distinctness: c.score.distinctness,
        })
        .collect();
    branches.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    graph.concepts = branches;
}
