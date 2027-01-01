//! Block-to-block flow links (W34 §4, §10.1).
//!
//! Pure inference and reconciliation over a note's blocks:
//! * `infer_kind` — the cue table from §4.5 (kind, confidence, reason).
//! * `suggest_target` — the nearest preceding compatible block by lexical
//!   overlap, structural proximity and polarity.
//! * `infer_links` / `reconcile_links` — proposed inferred edges that never
//!   overwrite explicit ones; stale inferred edges are removed.
//! * inline shorthand (`opposes [[Block text]]`) and note-level relation
//!   suggestion (§7.2 / §10.4).

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::doc::NoteDoc;
use crate::error::{AswatthaError, Result};
use crate::history;
use crate::model::*;
use crate::projector;
use crate::ulid::{new_prefixed, now_ms};

/// A proposed target block for a block link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Suggestion {
    pub to: String,
    pub confidence: f32,
    pub reason: String,
}

const STOPWORDS: &[&str] = &[
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being", "am", "of", "to", "in",
    "on", "for", "and", "or", "but", "not", "it", "its", "this", "that", "these", "those", "with",
    "as", "by", "at", "from", "into", "than", "then", "so", "if", "when", "while", "what", "why",
    "how", "who", "which", "do", "does", "did", "has", "have", "had", "can", "could", "should",
    "would", "will", "may", "might", "must", "i", "you", "we", "they", "he", "she", "his", "her",
    "their", "our", "your", "my", "me", "him", "them", "us", "there", "here", "just", "also",
    "very", "more", "most", "such", "no", "yes", "about", "over", "under", "between", "through",
    "during", "before", "after", "above", "below", "up", "down", "out", "off", "again", "further",
    "once", "only", "own", "same", "too", "any", "all", "each", "few", "other", "some", "one",
];

fn salient_tokens(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in text.split(|c: char| !c.is_alphanumeric()) {
        let w = raw.to_lowercase();
        if w.chars().count() < 3 {
            continue;
        }
        let w = if w.len() > 3
            && w.ends_with('s')
            && !w.ends_with("ss")
            && !w.ends_with("us")
            && !w.ends_with("is")
        {
            w[..w.len() - 1].to_string()
        } else {
            w
        };
        if STOPWORDS.contains(&w.as_str()) {
            continue;
        }
        if seen.insert(w.clone()) {
            out.push(w);
        }
    }
    out
}

fn shared_tokens(a: &[String], b: &[String]) -> Vec<String> {
    a.iter()
        .filter(|t| b.iter().any(|o| o == *t))
        .cloned()
        .collect()
}

fn starts_with_word(s: &str, w: &str) -> bool {
    if !s.starts_with(w) {
        return false;
    }
    match s[w.len()..].chars().next() {
        None => true,
        Some(c) => !c.is_alphanumeric(),
    }
}

fn contains_any(s: &str, cues: &[&str]) -> Option<&'static str> {
    for cue in cues {
        if s.contains(cue) {
            return Some(match *cue {
                "for example" => "for example",
                "for instance" => "for instance",
                "e.g." => "e.g.",
                "such as" => "such as",
                "example of" => "example of",
                "builds on" => "builds on",
                "extends" => "extends",
                "continues" => "continues",
                "develops" => "develops",
                "goes beyond" => "goes beyond",
                "follows from" => "follows from",
                "therefore" => "therefore",
                "thus" => "thus",
                "hence" => "hence",
                "grounds" => "grounds",
                "refines" => "refines",
                "narrows" => "narrows",
                "sharpens" => "sharpens",
                "special case" => "special case",
                "generalises" => "generalises",
                "generalizes" => "generalizes",
                "causes" => "causes",
                "leads to" => "leads to",
                "results in" => "results in",
                "prerequisite" => "prerequisite",
                "depends on" => "depends on",
                "used by" => "used by",
                "quotes" => "quotes",
                "cites" => "cites",
                "supports" => "supports",
                "evidence" => "evidence",
                "proves" => "proves",
                "confirms" => "confirms",
                "contrasts" => "contrasts",
                "unlike" => "unlike",
                "whereas" => "whereas",
                "contradicts" => "contradicts",
                "opposite" => "opposite",
                "cannot both be true" => "cannot both be true",
                _ => "cue",
            });
        }
    }
    None
}

fn source_like_tail(tail: &str) -> bool {
    let t = tail.trim();
    if t.is_empty() {
        return false;
    }
    let lower = t.to_lowercase();
    for prefix in [
        "p.", "pp.", "pg.", "page ", "ch.", "chap.", "chapter ", "fig.", "figure ", "vol.", "§",
        "¶", "line ",
    ] {
        if lower.starts_with(prefix) {
            return true;
        }
    }
    if lower.contains(", p.") || lower.contains(", pp.") || lower.contains(", ch.") {
        return true;
    }
    // `— Name` style attribution: starts with an uppercase letter and is short.
    if let Some(first) = t.chars().next() {
        if first.is_uppercase() && t.split_whitespace().count() <= 6 {
            return true;
        }
    }
    false
}

fn starts_with_numbered_step(t: &str) -> bool {
    let mut chars = t.chars().peekable();
    let mut digits = 0;
    while let Some(c) = chars.peek() {
        if c.is_ascii_digit() {
            digits += 1;
            chars.next();
        } else {
            break;
        }
    }
    if digits == 0 {
        return false;
    }
    match chars.next() {
        Some('.') | Some(')') => chars.peek().is_none_or(|c| c.is_whitespace()),
        _ => false,
    }
}

fn starts_with_ordinal(lower: &str) -> bool {
    for cue in [
        "first", "second", "third", "then", "next", "finally", "lastly", "step",
    ] {
        if starts_with_word(lower, cue) {
            return true;
        }
    }
    false
}

fn has_finite_verb(lower: &str) -> bool {
    const VERBS: &[&str] = &[
        "is", "are", "was", "were", "am", "be", "been", "being", "has", "have", "had", "do",
        "does", "did", "can", "could", "will", "would", "should", "may", "might", "must",
        "shall", "means", "gives", "needs", "becomes", "says", "shows", "proves", "requires",
        "depends", "creates", "produces", "leads", "follows", "holds", "keeps", "turns",
        "grows", "dies", "lives", "works", "fails", "wins", "loses", "opens", "closes",
        "moves", "stands", "sits", "runs", "walks", "thinks", "knows", "sees", "finds",
        "takes", "brings", "builds", "breaks", "changes", "connects", "links", "forms",
        "serves", "uses", "calls", "asks", "answers", "argues", "claims", "supports",
        "opposes", "questions", "defines", "makes", "seems", "looks", "feels", "wants",
        "tries", "starts", "ends", "stays", "remains", "appears", "matters", "counts",
        "earns", "pins", "resolves", "raises", "develops", "expands",
    ];
    for token in lower.split(|c: char| !c.is_alphanumeric()) {
        if token.is_empty() {
            continue;
        }
        if VERBS.contains(&token) {
            return true;
        }
        if token.len() > 3 && token.ends_with('s') && !token.ends_with("ss") && !token.ends_with("us") && !token.ends_with("is") {
            return true;
        }
        if token.len() > 4 && token.ends_with("ed") {
            return true;
        }
    }
    false
}

/// A single `~` marks a half-formed thought; `~~text~~` is a strikethrough mark.
fn has_lone_tilde(t: &str) -> bool {
    let chars: Vec<char> = t.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        if *c != '~' {
            continue;
        }
        let prev = if i > 0 { Some(chars[i - 1]) } else { None };
        let next = chars.get(i + 1).copied();
        if prev != Some('~') && next != Some('~') {
            return true;
        }
    }
    false
}

fn has_contrast_cue(lower: &str) -> bool {
    for cue in ["but", "yet", "however", "vs", "not", "instead", "unlike"] {
        if starts_with_word(lower, cue) {
            return true;
        }
    }
    lower.contains(", not ") || lower.contains(" — it's ") || lower.contains(" — it’s ") || lower.contains(" instead of ")
}

/// Infer a block's form from its sentence (§4.5 cue table).
///
/// Returns `(kind, confidence, reason)`. Pure: no vault or note context.
pub fn infer_kind(text: &str) -> (BlockKind, f32, &'static str) {
    infer_kind_in_context(text, false)
}

/// `infer_kind` with the one context cue the table needs: whether the line
/// directly follows a heading gap (a short line with no terminal punctuation
/// there reads as a heading).
pub fn infer_kind_in_context(
    text: &str,
    follows_heading_gap: bool,
) -> (BlockKind, f32, &'static str) {
    let raw = text;
    let t = text.trim();
    if t.is_empty() {
        return (BlockKind::Plain, 0.0, "empty");
    }
    let lower = t.to_lowercase();
    let word_count = t.split_whitespace().count();
    let terminal = t.ends_with(['.', '!', '?', ':', ';', '…']);

    // 1. heading
    if t.starts_with("# ") {
        return (BlockKind::Heading, 0.95, "starts with “#”");
    }
    if follows_heading_gap && word_count < 8 && !terminal {
        return (BlockKind::Heading, 0.62, "short line under a heading");
    }
    // 2. question — unless it opens with a contrastive connective, which sets
    // the tone first ("but, is it even useful in the end?").
    if t.ends_with('?') {
        if crate::flow::leading_tone_cue(t).is_some() {
            return (BlockKind::Contrast, 0.84, "a question that opens with a contrastive cue");
        }
        return (BlockKind::Question, 0.92, "ends with “?”");
    }
    // 3. definition
    if t.contains(" : ")
        || t.contains(" = ")
        || lower.contains(" means ")
        || lower.contains(" is defined as ")
        || lower.contains(" refers to ")
        || (crate::flow::sentence_role(t).0 == crate::flow::Role::Definition
            && !lower.contains(", not ")
            && !["maybe", "perhaps", "possibly", "might"]
                .iter()
                .any(|c| starts_with_word(&lower, c)))
    {
        return (BlockKind::Definition, 0.85, "“: / = / means / is defined as”");
    }
    // 4. evidence
    if t.starts_with('“') || t.starts_with('"') || t.starts_with('«') {
        return (BlockKind::Evidence, 0.86, "opens with a quote mark");
    }
    if let Some((_, tail)) = t.rsplit_once(" — ") {
        if source_like_tail(tail) {
            return (BlockKind::Evidence, 0.82, "ends with a source tail");
        }
    }
    // 5. contrast
    for cue in [
        "but",
        "yet",
        "however",
        "vs",
        "not",
        "instead",
        "unlike",
        "on the one hand",
        "on one hand",
        "on the other hand",
        "in contrast",
        "by contrast",
        "conversely",
        "nevertheless",
        "nonetheless",
        "whereas",
        "although",
        "though",
        "even though",
        "despite",
        "that said",
    ] {
        if starts_with_word(&lower, cue) {
            return (BlockKind::Contrast, 0.8, "starts with a contrast cue");
        }
    }
    if crate::flow::sentence_role(t).0 == crate::flow::Role::Contrast {
        return (BlockKind::Contrast, 0.78, "the sentence contrasts with what came before");
    }
    if lower.contains(", not ") || lower.contains(" — it's ") || lower.contains(" — it’s ") {
        return (BlockKind::Contrast, 0.76, "contains “, not ” or “ — it’s”");
    }
    // 6. fleeting
    for cue in ["maybe", "perhaps", "possibly", "might"] {
        if starts_with_word(&lower, cue) {
            return (BlockKind::Fleeting, 0.8, "starts with “maybe / perhaps / possibly / might”");
        }
    }
    if has_lone_tilde(t) {
        return (BlockKind::Fleeting, 0.72, "contains “~”");
    }
    // 7. aside
    if t.starts_with('(') && t.ends_with(')') {
        return (BlockKind::Aside, 0.86, "parenthetical");
    }
    // 8. step
    if starts_with_numbered_step(t) || starts_with_ordinal(&lower) {
        return (BlockKind::Step, 0.84, "numbered or ordinal step");
    }
    // 9. branch
    if raw.starts_with('\t') || t.starts_with('>') || t.starts_with('↳') {
        return (BlockKind::Branch, 0.8, "indented or branched");
    }
    // 10. claim vs plain
    if word_count >= 5 && has_finite_verb(&lower) {
        return (BlockKind::Claim, 0.65, "a bare declarative sentence");
    }
    (BlockKind::Plain, 0.5, "a short fragment")
}

/// Build ordered block views straight from a note document (no vault).
pub fn doc_block_views(doc: &NoteDoc) -> Vec<BlockView> {
    let order = doc.order();
    let blocks = doc.blocks();
    let choices = doc.choices();
    let placed: HashSet<String> = order.iter().cloned().collect();
    let mut out = Vec::with_capacity(order.len());
    for (position, block_id) in order.iter().enumerate() {
        let Some(meta) = blocks.get(block_id) else {
            continue;
        };
        let take_id = history::chosen_take(&blocks, &choices, block_id)
            .unwrap_or_else(|| meta.default_take.clone());
        let text = doc.take_text(&take_id).unwrap_or_default();
        out.push(BlockView {
            id: block_id.clone(),
            position,
            take_id,
            text,
            takes: Vec::new(),
            moment_count: 0,
            updated_at: meta.updated_at,
            parent: crate::tree::effective_parent(&blocks, &placed, block_id),
            depth: projector::block_depth(&blocks, block_id),
            order_key: meta.order_key.clone(),
            kind: meta.kind,
            step: meta.step,
            branch_of: meta.branch_of.clone(),
            links: Vec::new(),
            source_refs: meta.source_refs.clone(),
            section: meta.section.clone(),
            synthesis: meta.synthesis.clone(),
        });
    }
    out
}

fn candidate_kind(block: &BlockView) -> BlockKind {
    if block.kind != BlockKind::Plain {
        return block.kind;
    }
    infer_kind(&block.text).0
}

fn kind_weight(link_kind: EdgeKind, candidate: BlockKind) -> f32 {
    match candidate {
        BlockKind::Claim => 1.0,
        BlockKind::Definition => 0.85,
        BlockKind::Evidence => 0.8,
        BlockKind::Quote => 0.8,
        BlockKind::Contrast => {
            if matches!(link_kind, EdgeKind::Opposes) {
                0.85
            } else {
                0.55
            }
        }
        BlockKind::Plain => 0.7,
        BlockKind::Question => {
            if matches!(link_kind, EdgeKind::Questions) {
                0.3
            } else {
                0.45
            }
        }
        BlockKind::Fleeting => 0.35,
        BlockKind::Aside => 0.3,
        BlockKind::Step => 0.35,
        BlockKind::Branch | BlockKind::BranchSpan => 0.15,
        BlockKind::Heading => 0.0,
    }
}

fn defined_term(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    for sep in [" : ", " = ", " means ", " is defined as "] {
        if let Some(idx) = lower.find(sep) {
            let left = text[..idx].trim();
            let mut term = left
                .split_whitespace()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join(" ");
            let lower_term = term.to_lowercase();
            for article in ["a ", "an ", "the "] {
                if let Some(rest) = lower_term.strip_prefix(article) {
                    term = term[article.len()..].to_string();
                    let _ = rest;
                    break;
                }
            }
            let term = term
                .trim_matches(|c: char| !c.is_alphanumeric() && c != ' ' && c != '-')
                .trim()
                .to_string();
            if !term.is_empty() {
                return Some(term);
            }
        }
    }
    None
}

fn contains_phrase(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let before_ok = haystack[..abs]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let after_ok = haystack[abs + needle.len()..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
        start = abs + needle.len().max(1);
        if start >= haystack.len() {
            break;
        }
    }
    false
}

/// Suggest the target block for a link from `from` of `kind` (§4.5).
///
/// Considers only blocks preceding `from` in stream order. The nearest
/// compatible block with lexical overlap wins; ties fall back to proximity
/// and structural parentage.
pub fn suggest_target(blocks: &[BlockView], from: &str, kind: EdgeKind) -> Option<Suggestion> {
    if !kind.is_block_link() {
        return None;
    }
    let from_idx = blocks.iter().position(|b| b.id == from)?;
    if from_idx == 0 {
        return None;
    }
    let from_block = &blocks[from_idx];
    let preceding = &blocks[..from_idx];
    let from_tokens = salient_tokens(&from_block.text);
    let from_lower = from_block.text.to_lowercase();
    let from_contrast = has_contrast_cue(&from_lower);

    if kind == EdgeKind::Answers {
        if let Some(parent_id) = from_block.parent.as_deref() {
            if let Some(p) = preceding.iter().find(|b| b.id == parent_id) {
                let is_question = p.kind == BlockKind::Question || p.text.trim_end().ends_with('?');
                if is_question {
                    return Some(Suggestion {
                        to: p.id.clone(),
                        confidence: 0.95,
                        reason: "sits directly under the question and answers it".into(),
                    });
                }
            }
        }
        let mut best: Option<(&BlockView, f32)> = None;
        for (i, b) in preceding.iter().enumerate() {
            let is_question = b.kind == BlockKind::Question || b.text.trim_end().ends_with('?');
            if !is_question {
                continue;
            }
            let score = 1.0 / (from_idx - i) as f32;
            if best.is_none_or(|(_, s)| score > s) {
                best = Some((b, score));
            }
        }
        return best.map(|(b, s)| Suggestion {
            to: b.id.clone(),
            confidence: (0.45 + 0.2 * s).min(0.65),
            reason: "answers the nearest question above".into(),
        });
    }

    if kind == EdgeKind::Defines {
        if let Some(term) = defined_term(&from_block.text) {
            let term_lower = term.to_lowercase();
            for cand in preceding {
                if cand.kind == BlockKind::Heading {
                    continue;
                }
                if contains_phrase(&cand.text.to_lowercase(), &term_lower) {
                    return Some(Suggestion {
                        to: cand.id.clone(),
                        confidence: 0.84,
                        reason: format!("first uses the term “{term}”"),
                    });
                }
            }
        }
    }

    type Best<'a> = (usize, &'a BlockView, f32, f32, Vec<String>, bool);
    let mut best: Option<Best> = None;
    for (i, cand) in preceding.iter().enumerate() {
        let ckind = candidate_kind(cand);
        let weight = kind_weight(kind, ckind);
        if weight <= 0.0 {
            continue;
        }
        let cand_tokens = salient_tokens(&cand.text);
        let shared = shared_tokens(&from_tokens, &cand_tokens);
        let overlap = shared.len() as f32;
        let union = (from_tokens.len() + cand_tokens.len()).saturating_sub(shared.len()).max(1) as f32;
        let jaccard = overlap / union;
        let distance = (from_idx - i) as f32;
        let proximity = 1.0 / (1.0 + 0.35 * (distance - 1.0));
        let is_parent = from_block.parent.as_deref() == Some(cand.id.as_str());
        let parent_bonus = if is_parent { 0.9 } else { 0.0 };
        let polarity_bonus = if kind == EdgeKind::Opposes && from_contrast {
            0.25
        } else {
            0.0
        };
        let score = overlap * 1.3
            + jaccard * 2.2
            + proximity * 1.1
            + weight * 0.5
            + parent_bonus
            + polarity_bonus;
        let better = match &best {
            None => true,
            Some((bi, _, bs, _, _, _)) => {
                score > *bs + 1e-6 || ((score - *bs).abs() <= 1e-6 && i > *bi)
            }
        };
        if better {
            best = Some((i, cand, score, jaccard, shared, is_parent));
        }
    }
    let (cand_idx, cand, _score, jaccard, shared, is_parent) = best?;
    let distance = (from_idx - cand_idx) as f32;
    let proximity = 1.0 / (1.0 + 0.35 * (distance - 1.0).max(0.0));
    let overlap = shared.len() as f32;
    let confidence = if overlap == 0.0 && !is_parent {
        (0.5 + 0.06 * proximity).min(0.62)
    } else {
        (0.52
            + 0.09 * overlap.min(4.0)
            + 0.14 * jaccard
            + 0.07 * proximity
            + if is_parent { 0.08 } else { 0.0 }
            + if kind == EdgeKind::Opposes && from_contrast { 0.04 } else { 0.0 })
            .min(0.94)
    };
    let confidence = (confidence * 100.0).round() / 100.0;
    let term = shared.first();
    let reason = match kind {
        EdgeKind::Opposes => match term {
            Some(t) => format!("echoes “{t}” and opposes the claim above"),
            None if is_parent => "opposes the block above".into(),
            None => "opposes the nearest claim above".into(),
        },
        EdgeKind::Questions => match term {
            Some(t) => format!("asks about the claim sharing “{t}”"),
            None if is_parent => "asks about the block above".into(),
            None => "asks about the nearest claim above".into(),
        },
        EdgeKind::Supports => match term {
            Some(t) => format!("shares “{t}” with the claim above"),
            None if is_parent => "supports the block above".into(),
            None => "supports the nearest claim above".into(),
        },
        EdgeKind::Defines => match term {
            Some(t) => format!("shares “{t}” with the claim above"),
            None if is_parent => "defines a term used in the block above".into(),
            None => "defines a term used by the claim above".into(),
        },
        _ => "related block above".into(),
    };
    Some(Suggestion {
        to: cand.id.clone(),
        confidence,
        reason,
    })
}

fn flow_edge_kind(kind: crate::flow::FlowKind) -> Option<EdgeKind> {
    use crate::flow::FlowKind::*;
    match kind {
        Causes | Sequences => Some(EdgeKind::LeadsTo),
        Contrasts | Concedes => Some(EdgeKind::Opposes),
        Conditions | Supports => Some(EdgeKind::Supports),
        Defines => Some(EdgeKind::Defines),
        Illustrates => Some(EdgeKind::Illustrates),
        Answers => Some(EdgeKind::Answers),
        Questions => Some(EdgeKind::Questions),
        Qualifies => None,
    }
}

fn effective_kind_of(block: &BlockView, follows_heading_gap: bool) -> BlockKind {
    if block.kind != BlockKind::Plain {
        block.kind
    } else {
        infer_kind_in_context(&block.text, follows_heading_gap).0
    }
}

/// Proposed inferred edges for every relational block without an explicit
/// link of that kind. Never returns an edge that would overwrite an explicit
/// one; one inferred edge per `(from, kind)`.
pub fn infer_links(note: &NoteDoc) -> Vec<Edge> {
    let views = doc_block_views(note);
    let existing = note.edges();
    let explicit: HashSet<(String, EdgeKind)> = existing
        .iter()
        .filter(|e| e.kind.is_block_link() && e.origin == LinkOrigin::Explicit)
        .map(|e| (e.from.clone(), e.kind))
        .collect();
    let now = now_ms();
    let mut out = Vec::new();
    let mut covered: HashSet<(String, EdgeKind)> = HashSet::new();

    // Flow-engine edges (W59): one inference engine reads the logical flow
    // between the blocks — causal links, contrasts, definitions, examples,
    // answers — and those win over the per-kind heuristics below.
    let units: Vec<&str> = views.iter().map(|v| v.text.as_str()).collect();
    for fe in crate::flow::unit_flows(&units) {
        let Some(kind) = flow_edge_kind(fe.kind) else {
            continue;
        };
        let (Some(from), Some(to)) = (views.get(fe.from), views.get(fe.to)) else {
            continue;
        };
        if from.id == to.id || from.kind == BlockKind::Heading || to.kind == BlockKind::Heading {
            continue;
        }
        if explicit.contains(&(from.id.clone(), kind)) {
            continue;
        }
        if !covered.insert((from.id.clone(), kind)) {
            continue;
        }
        out.push(Edge {
            id: new_prefixed("edg_"),
            from: from.id.clone(),
            to: to.id.clone(),
            kind,
            created_at: now,
            origin: LinkOrigin::Inferred,
            confidence: Some(fe.confidence),
            reason: Some(fe.reason()),
        });
    }

    for (idx, block) in views.iter().enumerate() {
        let follows_heading_gap = idx > 0 && views[idx - 1].kind == BlockKind::Heading;
        let eff = effective_kind_of(block, follows_heading_gap);
        let link_kind = match eff {
            BlockKind::Contrast => Some(EdgeKind::Opposes),
            BlockKind::Question => Some(EdgeKind::Questions),
            BlockKind::Evidence => Some(EdgeKind::Supports),
            BlockKind::Definition => Some(EdgeKind::Defines),
            BlockKind::Claim => {
                if block.depth == 1 {
                    if let Some(pid) = block.parent.as_deref() {
                        let parent_is_question = views
                            .iter()
                            .find(|b| b.id == pid)
                            .is_some_and(|p| p.kind == BlockKind::Question || p.text.trim_end().ends_with('?'));
                        if parent_is_question {
                            Some(EdgeKind::Answers)
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                }
            }
            _ => None,
        };
        let Some(kind) = link_kind else {
            continue;
        };
        if explicit.contains(&(block.id.clone(), kind)) {
            continue;
        }
        if covered.contains(&(block.id.clone(), kind)) {
            continue;
        }
        if let Some(sug) = suggest_target(&views, &block.id, kind) {
            if sug.to == block.id {
                continue;
            }
            out.push(Edge {
                id: new_prefixed("edg_"),
                from: block.id.clone(),
                to: sug.to,
                kind,
                created_at: now,
                origin: LinkOrigin::Inferred,
                confidence: Some(sug.confidence),
                reason: Some(sug.reason),
            });
        }
    }
    out
}

/// Re-run inference and reconcile the note's edges: explicit links are kept
/// (deduped to one per `(from, kind)`), stale inferred links are removed and
/// fresh inferred links are added with stable ids where unchanged.
pub fn reconcile_links(note: &mut NoteDoc) -> Result<Vec<Edge>> {
    let existing = note.edges();
    let existing_by_id: HashMap<String, Edge> = existing
        .iter()
        .cloned()
        .map(|e| (e.id.clone(), e))
        .collect();
    let existing_inferred: HashMap<(String, String, EdgeKind), Edge> = existing
        .iter()
        .filter(|e| e.kind.is_block_link() && e.origin == LinkOrigin::Inferred)
        .map(|e| ((e.from.clone(), e.to.clone(), e.kind), e.clone()))
        .collect();

    let mut final_edges: Vec<Edge> = existing
        .iter()
        .filter(|e| !e.kind.is_block_link())
        .cloned()
        .collect();
    let mut explicit: Vec<&Edge> = existing
        .iter()
        .filter(|e| e.kind.is_block_link() && e.origin == LinkOrigin::Explicit)
        .collect();
    explicit.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    let mut seen_explicit: HashSet<(String, EdgeKind)> = HashSet::new();
    for e in explicit {
        if seen_explicit.insert((e.from.clone(), e.kind)) {
            final_edges.push(e.clone());
        }
    }

    let mut inferred = infer_links(note);
    inferred.sort_by(|a, b| a.from.cmp(&b.from).then_with(|| a.kind.as_str().cmp(b.kind.as_str())));
    for mut e in inferred {
        if let Some(old) = existing_inferred.get(&(e.from.clone(), e.to.clone(), e.kind)) {
            e.id = old.id.clone();
            e.created_at = old.created_at;
        }
        final_edges.push(e);
    }

    let final_ids: HashSet<&String> = final_edges.iter().map(|e| &e.id).collect();
    for old in &existing {
        if !final_ids.contains(&old.id) {
            note.remove_edge(&old.id)?;
        }
    }
    for edge in &final_edges {
        match existing_by_id.get(&edge.id) {
            Some(old) if old == edge => {}
            _ => note.add_edge(edge)?,
        }
    }
    note.commit();
    let mut links: Vec<Edge> = final_edges
        .into_iter()
        .filter(|e| e.kind.is_block_link())
        .collect();
    links.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    Ok(links)
}

/// Flip an inferred link to explicit (confirming the suggestion).
pub fn confirm_link(note: &NoteDoc, edge_id: &str) -> Result<Edge> {
    let edges = note.edges();
    let Some(edge) = edges.iter().find(|e| e.id == edge_id).cloned() else {
        return Err(AswatthaError::InvalidArgument(format!("link not found: {edge_id}")));
    };
    if !edge.kind.is_block_link() {
        return Err(AswatthaError::InvalidArgument(
            "only block links can be confirmed".into(),
        ));
    }
    for other in &edges {
        if other.id != edge.id && other.kind == edge.kind && other.from == edge.from {
            note.remove_edge(&other.id)?;
        }
    }
    let updated = Edge {
        origin: LinkOrigin::Explicit,
        confidence: None,
        ..edge
    };
    note.add_edge(&updated)?;
    note.commit();
    Ok(updated)
}

/// Set a block link, replacing any existing link of the same `(from, kind)`.
/// An inferred set never overwrites an explicit edge.
pub fn set_link(
    note: &NoteDoc,
    from: &str,
    to: &str,
    kind: EdgeKind,
    origin: LinkOrigin,
    confidence: Option<f32>,
    reason: Option<String>,
) -> Result<Edge> {
    if !kind.is_block_link() {
        return Err(AswatthaError::InvalidArgument(format!(
            "not a block link kind: {}",
            kind.as_str()
        )));
    }
    if from == to {
        return Err(AswatthaError::InvalidArgument(
            "a block cannot link to itself".into(),
        ));
    }
    let edges = note.edges();
    let has_explicit = edges
        .iter()
        .any(|e| e.kind == kind && e.from == from && e.origin == LinkOrigin::Explicit);
    if origin == LinkOrigin::Inferred && has_explicit {
        return Err(AswatthaError::InvalidArgument(
            "an explicit link already exists for this block and kind".into(),
        ));
    }
    for other in &edges {
        if other.kind == kind
            && other.from == from
            && (origin == LinkOrigin::Explicit || other.origin == LinkOrigin::Inferred)
        {
            note.remove_edge(&other.id)?;
        }
    }
    let edge = Edge {
        id: new_prefixed("edg_"),
        from: from.to_string(),
        to: to.to_string(),
        kind,
        created_at: now_ms(),
        origin,
        confidence: if origin == LinkOrigin::Inferred {
            confidence
        } else {
            None
        },
        reason,
    };
    note.add_edge(&edge)?;
    note.commit();
    Ok(edge)
}

/// Remove every block link of `(from, kind)`.
pub fn clear_link(note: &NoteDoc, from: &str, kind: EdgeKind) -> Result<bool> {
    if !kind.is_block_link() {
        return Ok(false);
    }
    let mut removed = false;
    for e in note.edges() {
        if e.from == from && e.kind == kind {
            note.remove_edge(&e.id)?;
            removed = true;
        }
    }
    if removed {
        note.commit();
    }
    Ok(removed)
}

/// All block-link views for a note, with stale flags computed against the
/// placed block ids.
pub fn block_link_views(edges: &[Edge], placed: &HashSet<String>) -> Vec<BlockLinkView> {
    let mut out: Vec<BlockLinkView> = edges
        .iter()
        .filter(|e| e.kind.is_block_link())
        .map(|e| BlockLinkView::from_edge(e, placed))
        .collect();
    out.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    out
}

/// Links incident to one block (outgoing and incoming).
pub fn links_for_block(links: &[BlockLinkView], block_id: &str) -> Vec<BlockLinkView> {
    links
        .iter()
        .filter(|l| l.from == block_id || l.to == block_id)
        .cloned()
        .collect()
}

/// Parse inline shorthand (`opposes [[Block text]]`) out of block text.
///
/// Returns the cleaned text (the shorthand verb and brackets removed, the
/// sentence kept) and the `(kind, target text)` pairs. When no verb precedes
/// the brackets the text is returned unchanged.
pub fn parse_inline_block_links(text: &str) -> (String, Vec<(EdgeKind, String)>) {
    let mut links: Vec<(EdgeKind, String)> = Vec::new();
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end_rel) = after.find("]]") else {
            break;
        };
        let inner = after[..end_rel].trim().to_string();
        let before = &rest[..start];
        let trimmed_before = before.trim_end();
        let word_start = trimmed_before
            .char_indices()
            .rev()
            .find(|(_, c)| !c.is_alphanumeric())
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        let token = &trimmed_before[word_start..];
        let kind = EdgeKind::parse(token).filter(|k| k.is_block_link());
        if let Some(kind) = kind {
            out.push_str(&trimmed_before[..word_start]);
            links.push((kind, inner));
        } else {
            out.push_str(before);
            out.push_str("[[");
            out.push_str(&after[..end_rel]);
            out.push_str("]]");
        }
        rest = &after[end_rel + 2..];
    }
    out.push_str(rest);
    if links.is_empty() {
        return (text.to_string(), links);
    }
    let cleaned = out
        .trim_end()
        .trim_end_matches(|c: char| c.is_whitespace() || matches!(c, '—' | '–' | '-' | ':' | ',' | ';'))
        .trim_end()
        .to_string();
    let cleaned = if cleaned.is_empty() {
        text.trim_end().to_string()
    } else {
        let mut collapsed = String::with_capacity(cleaned.len());
        let mut prev_space = false;
        for ch in cleaned.chars() {
            if ch == ' ' {
                if !prev_space {
                    collapsed.push(ch);
                }
                prev_space = true;
            } else {
                collapsed.push(ch);
                prev_space = false;
            }
        }
        let mut collapsed = collapsed.trim_end().to_string();
        // Keep trailing sentence punctuation attached (`sentence .` -> `sentence.`).
        while collapsed.len() >= 2 {
            let last = collapsed.chars().next_back().unwrap();
            if matches!(last, '.' | '!' | '?' | ',' | ';' | ':') {
                let without_last = &collapsed[..collapsed.len() - last.len_utf8()];
                if without_last.ends_with(' ') {
                    let trimmed = without_last.trim_end().to_string();
                    collapsed = format!("{trimmed}{last}");
                    continue;
                }
            }
            break;
        }
        collapsed
    };
    (cleaned, links)
}

fn has_negation_cue(lower: &str) -> Option<&'static str> {
    for cue in ["not ", "isn't", "aren't", "cannot", "can't", "never ", "no longer", "is false", "is wrong", "myth"] {
        if lower.contains(cue) {
            return Some(match cue {
                "not " => "not",
                "isn't" => "isn't",
                "aren't" => "aren't",
                "cannot" => "cannot",
                "can't" => "can't",
                "never " => "never",
                "no longer" => "no longer",
                "is false" => "is false",
                "is wrong" => "is wrong",
                _ => "myth",
            });
        }
    }
    None
}

/// Suggest a note-level relation type for the Relations popover (§7.2, §10.4).
///
/// Pure heuristic over the two notes' text (title + body). Returns
/// `(type_id, reason)` where `type_id` is one of the 17 `RELATION_TYPES`.
/// W67 — canonical id for the suggestion: synonyms (`extends`) collapse onto
/// the one relation id (`expands`) the UI and the core both read.
pub fn suggest_relation_type(from_note: &str, to_note: &str) -> (String, String) {
    let (kind, reason) = suggest_relation_type_raw(from_note, to_note);
    (crate::relations::normalise_kind(&kind), reason)
}

fn suggest_relation_type_raw(from_note: &str, to_note: &str) -> (String, String) {
    let from_lower = from_note.to_lowercase();
    let to_lower = to_note.to_lowercase();
    let from_tokens = salient_tokens(from_note);
    let to_tokens = salient_tokens(to_note);
    let shared = shared_tokens(&from_tokens, &to_tokens);
    let term = shared.first().cloned();
    let shared_phrase = term
        .as_ref()
        .map(|t| format!("both notes discuss “{t}”"))
        .unwrap_or_else(|| "the two notes share a subject".into());

    if contains_any(&from_lower, &["contradicts", "opposite", "cannot both be true"]).is_some()
        || contains_any(&to_lower, &["contradicts", "opposite"]).is_some()
    {
        return (
            "contradicts".into(),
            format!("one note argues the opposite — {shared_phrase}"),
        );
    }
    if let Some(cue) = has_negation_cue(&from_lower) {
        if !shared.is_empty() {
            return (
                "contradicts".into(),
                format!("your note says “{cue}” and {shared_phrase}"),
            );
        }
    }
    if contains_any(&from_lower, &["for example", "for instance", "e.g.", "such as", "example of", "an instance"]).is_some() {
        return (
            "exemplifies".into(),
            format!("your note gives an example — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["builds on", "extends", "continues", "develops", "goes beyond"]).is_some() {
        return (
            "extends".into(),
            format!("your note builds on or extends the idea — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["follows from", "therefore", "thus", "hence", "derives from"]).is_some() {
        return (
            "derives".into(),
            format!("your note draws a conclusion — {shared_phrase}"),
        );
    }
    if to_lower.trim_end().ends_with('?')
        && contains_any(&from_lower, &["because", "the answer", "it is because"]).is_some()
    {
        return (
            "answers".into(),
            format!("your note answers the question — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["grounds", "because", "the reason is"]).is_some() {
        return (
            "grounds".into(),
            format!("your note gives the reason — {shared_phrase}"),
        );
    }
    if from_lower.trim_end().ends_with('?')
        || ["why ", "how ", "what ", "does ", "is ", "are "]
            .iter()
            .any(|w| starts_with_word(from_lower.trim(), w))
    {
        if to_lower.trim_end().ends_with('?') {
            return (
                "answers".into(),
                format!("your note answers the question — {shared_phrase}"),
            );
        }
        return (
            "questions".into(),
            format!("your note raises a question — {shared_phrase}"),
        );
    }
    if to_lower.trim_end().ends_with('?') && contains_any(&from_lower, &["because", "the answer", "it is because"]).is_some() {
        return (
            "answers".into(),
            format!("your note answers the question — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["refines", "narrows", "sharpens"]).is_some() {
        return (
            "refines".into(),
            format!("your note sharpens the idea — {shared_phrase}"),
        );
    }
    if from_lower.contains("special case") {
        return (
            "special-case-of".into(),
            format!("your note is a special case — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["generalises", "generalizes", "in general"]).is_some() {
        return (
            "generalises".into(),
            format!("your note states the general form — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["causes", "leads to", "results in", "produces"]).is_some() {
        return (
            "causes".into(),
            format!("your note describes a cause — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["prerequisite", "needs first", "before you can"]).is_some() {
        return (
            "prerequisite-of".into(),
            format!("your note names a prerequisite — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["depends on", "used by", "uses "]).is_some() {
        return (
            "used-by".into(),
            format!("your note depends on the idea — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["quotes", "cites", "from the book"]).is_some() {
        return (
            "cites".into(),
            format!("your note cites a source — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["supports", "evidence", "proves", "confirms", "shows that"]).is_some() {
        return (
            "supports".into(),
            format!("your note gives evidence — {shared_phrase}"),
        );
    }
    if contains_any(&from_lower, &["contrasts", "unlike", "whereas"]).is_some() {
        return (
            "contrasts".into(),
            format!("your note sets a counterpoint — {shared_phrase}"),
        );
    }
    if let Some(term) = term {
        if from_lower.contains(&format!("[[{}", term)) || to_lower.contains(&format!("[[{}", term)) {
            return ("cites".into(), format!("one note links the other — {shared_phrase}"));
        }
        let overlap = shared.len() as f32 / from_tokens.len().max(1) as f32;
        if shared.len() >= 2 && overlap >= 0.35 {
            return (
                "same".into(),
                format!("both notes make the same point — {shared_phrase}"),
            );
        }
        return (
            "extends".into(),
            format!("the notes share a thread — {shared_phrase}"),
        );
    }
    (
        "extends".into(),
        "no strong cue — the default associative link".into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cue_table_covers_every_form() {
        assert_eq!(infer_kind("# What a block has to show").0, BlockKind::Heading);
        assert_eq!(infer_kind_in_context("Rooted above", true).0, BlockKind::Heading);
        assert_eq!(infer_kind("What does a block have to show?").0, BlockKind::Question);
        assert_eq!(infer_kind("A note : a place where a thought earns its links").0, BlockKind::Definition);
        assert_eq!(infer_kind("A block means a unit of thought").0, BlockKind::Definition);
        assert_eq!(infer_kind("A block is defined as a unit of thought").0, BlockKind::Definition);
        assert_eq!(infer_kind("\u{201c}A note that never earns a link is a draft\u{201d} — p. 14").0, BlockKind::Evidence);
        assert_eq!(infer_kind("\u{201c}Quoted line\u{201d} — Marcus Aurelius").0, BlockKind::Evidence);
        assert_eq!(infer_kind("But a note isn't finished when its blocks are clear.").0, BlockKind::Contrast);
        assert_eq!(infer_kind("However you slice it, the form matters.").0, BlockKind::Contrast);
        assert_eq!(infer_kind("The sigil is a shortcut, not the form.").0, BlockKind::Contrast);
        assert_eq!(infer_kind("Maybe the garden is the graph.").0, BlockKind::Fleeting);
        assert_eq!(infer_kind("A half idea ~").0, BlockKind::Fleeting);
        assert_eq!(infer_kind("(a parenthetical aside)").0, BlockKind::Aside);
        assert_eq!(infer_kind("1. Root the claim in a source").0, BlockKind::Step);
        assert_eq!(infer_kind("First, find the question").0, BlockKind::Step);
        assert_eq!(infer_kind("\tA branch off the last block").0, BlockKind::Branch);
        assert_eq!(infer_kind("A note is finished when its blocks are clear.").0, BlockKind::Claim);
        assert_eq!(infer_kind("The garden and the tree").0, BlockKind::Plain);
    }

    #[test]
    fn cue_confidence_and_reasons_are_stable() {
        let (kind, conf, why) = infer_kind("Why does this matter?");
        assert_eq!(kind, BlockKind::Question);
        assert!(conf >= 0.9, "conf {conf}");
        assert!(why.contains("?"));
        let (kind, conf, why) = infer_kind("But a note isn't finished.");
        assert_eq!(kind, BlockKind::Contrast);
        assert!(conf >= 0.75, "conf {conf}");
        assert!(why.contains("contrast"));
        let (kind, conf, _) = infer_kind("");
        assert_eq!(kind, BlockKind::Plain);
        assert_eq!(conf, 0.0);
    }

    #[test]
    fn inline_shorthand_parses_verbs_and_keeps_the_sentence() {
        let (text, links) = parse_inline_block_links(
            "The sigil is a shortcut, not the form — opposes [[A note is finished when its blocks are clear.]]",
        );
        assert_eq!(text, "The sigil is a shortcut, not the form");
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].0, EdgeKind::Opposes);
        assert_eq!(links[0].1, "A note is finished when its blocks are clear.");

        let (text, links) = parse_inline_block_links("It supports [[The claim]] and questions [[The other claim]].");
        assert_eq!(text, "It and.");
        assert_eq!(links.len(), 2);
        assert_eq!(links[0].0, EdgeKind::Supports);
        assert_eq!(links[1].0, EdgeKind::Questions);

        let (text, links) = parse_inline_block_links("A plain [[wikilink]] is not a block link");
        assert_eq!(text, "A plain [[wikilink]] is not a block link");
        assert!(links.is_empty());

        let (text, links) = parse_inline_block_links("Only shorthand answers [[Question one]]");
        assert_eq!(text, "Only shorthand");
        assert_eq!(links[0].0, EdgeKind::Answers);
    }

    #[test]
    fn relation_suggestion_heuristics() {
        let (t, why) = suggest_relation_type(
            "The sigil is a shortcut, not the form of a thought.",
            "Sigils are enough: the words can stay uniform.",
        );
        assert_eq!(t, "contradicts");
        assert!(why.contains("not"), "why: {why}");

        let (t, _) = suggest_relation_type(
            "For example, the Canopy is a tree of sources and branches.",
            "The graph is the backbone of the app.",
        );
        assert_eq!(t, "exemplifies");

        let (t, _) = suggest_relation_type(
            "This builds on the block model and extends it to sources.",
            "Blocks and takes are the unit of thought.",
        );
        assert_eq!(t, "expands");

        let (t, _) = suggest_relation_type("Why do notes die in folders?", "Folders hide the graph.");
        assert_eq!(t, "questions");

        let (t, _) = suggest_relation_type("The answer is because links are missing.", "Why do notes die in folders?");
        assert_eq!(t, "answers");

        let (t, why) = suggest_relation_type("A completely unrelated thought about weather.", "Notes need links.");
        assert_eq!(t, "expands");
        assert!(why.contains("default"), "why: {why}");
    }
}
