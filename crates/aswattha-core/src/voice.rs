//! W65 — how your writing reads.
//!
//! Pure, deterministic analysis of a stream of thoughts: lexical variety
//! (type-token ratio + MTLD), sentence rhythm, repeated words and phrases,
//! over-used fillers, passive/imperative turns, punctuation, reading time, a
//! frequency profile compared with the flat "average" curve (AI-average
//! comparison), specificity, the mix of thought kinds and how much of the
//! stream is quoted vs in your own voice.
//!
//! Nothing here is a grade. Every readout names a concrete spot in the
//! stream (block id + excerpt) so the writer can look at the line itself.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::frequency::rank_of;
use crate::parser::{analyze_text, Pos};
use crate::tree::BlockTreeNode;
use crate::{Result, Vault};

// ----- public vocabulary ------------------------------------------------

/// The five frequency buckets the profile is drawn over.
pub const BUCKET_LABELS: [(&str, &str); 5] = [
    ("Everyday", "top 300"),
    ("Common", "301–1,000"),
    ("Middle", "1,001–3,000"),
    ("Uncommon", "3,001–10,000"),
    ("Rare", "outside the top 10,000"),
];

/// The flat "average" curve: most of its weight sits in the common middle.
pub const AVERAGE_CURVE: [f32; 5] = [0.16, 0.18, 0.30, 0.22, 0.14];

/// Tail share (Uncommon + Rare) at which a profile stops being flat.
pub const EVEN_TAIL: f32 = 0.08;
/// Tail share at which a profile is unmistakably its own.
pub const DISTINCTIVE_TAIL: f32 = 0.16;

/// MTLD's standard TTR threshold.
const MTLD_THRESHOLD: f32 = 0.72;

/// Words that thin a sentence when they pile up.
const FILLERS: &[&str] = &[
    "very",
    "really",
    "just",
    "actually",
    "basically",
    "literally",
    "simply",
    "quite",
    "pretty",
    "truly",
    "totally",
    "completely",
    "absolutely",
    "definitely",
    "obviously",
    "essentially",
    "thing",
    "things",
    "stuff",
    "maybe",
    "perhaps",
];

const BE_VERBS: &[&str] = &["is", "are", "was", "were", "be", "been", "being", "am"];

const IRREGULAR_PARTICIPLES: &[&str] = &[
    "done", "made", "given", "taken", "known", "seen", "shown", "found", "held", "kept", "built",
    "written", "said", "told", "put", "set", "let", "left", "led", "brought", "bought", "thought",
    "caught", "taught", "sent", "spent", "lost", "meant", "heard", "felt", "cut", "hit", "run",
    "begun", "broken", "chosen", "driven", "eaten", "fallen", "forgotten", "frozen", "gotten",
    "hidden", "laid", "paid", "risen", "spoken", "stolen", "struck", "sworn", "thrown",
    "understood", "worn", "won",
];

const IMPERATIVE_VERBS: &[&str] = &[
    "try", "look", "take", "keep", "write", "read", "think", "use", "see", "check", "note",
    "consider", "build", "add", "make", "start", "ask", "tell", "find", "show", "set", "let",
    "remember", "stop", "go", "give", "put", "do", "avoid", "compare", "imagine", "suppose",
    "pick", "choose", "open", "close", "turn", "follow", "say", "call", "run", "move", "test",
    "draw", "name", "list", "count", "measure", "notice", "watch", "listen", "cut", "leave",
    "bring", "hold", "begin", "answer", "ignore", "forget", "decide", "focus", "explain",
    "describe", "state", "define", "aim", "stick", "start",
];

const STOPWORDS: &[&str] = &[
    "a", "about", "above", "after", "again", "against", "all", "also", "am", "an", "and", "any",
    "are", "as", "at", "be", "because", "been", "before", "being", "below", "between", "both",
    "but", "by", "can", "could", "did", "do", "does", "doing", "down", "during", "each", "few",
    "for", "from", "further", "had", "has", "have", "having", "he", "her", "here", "hers",
    "herself", "him", "himself", "his", "how", "i", "if", "in", "into", "is", "it", "its",
    "itself", "just", "me", "more", "most", "my", "myself", "no", "nor", "not", "now", "of",
    "off", "on", "once", "only", "or", "other", "our", "ours", "ourselves", "out", "over", "own",
    "same", "she", "should", "so", "some", "such", "than", "that", "the", "their", "theirs",
    "them", "themselves", "then", "there", "these", "they", "this", "those", "through", "to",
    "too", "under", "until", "up", "very", "was", "we", "were", "what", "when", "where", "which",
    "while", "who", "whom", "why", "will", "with", "would", "you", "your", "yours", "yourself",
    "yourselves",
];

fn is_stopword(w: &str) -> bool {
    STOPWORDS.binary_search(&w).is_ok()
}

// ----- types ------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct VoiceBlock {
    pub id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Flat,
    Even,
    Distinctive,
}

impl Verdict {
    pub fn as_str(&self) -> &'static str {
        match self {
            Verdict::Flat => "flat",
            Verdict::Even => "even",
            Verdict::Distinctive => "distinctive",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Verdict::Flat => "Flat",
            Verdict::Even => "Even",
            Verdict::Distinctive => "Distinctive",
        }
    }

    pub fn note(&self) -> &'static str {
        match self {
            Verdict::Flat => "Mostly common words: the shape is the flat, average curve.",
            Verdict::Even => "Everyday words carry it, with enough specific words to pull it off the middle.",
            Verdict::Distinctive => "Specific, rare words pull the profile out of the common middle.",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct LexicalDiversity {
    pub unique: u32,
    pub ttr: f32,
    pub mtld: f32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SentenceRhythm {
    pub mean: f32,
    pub stdev: f32,
    pub shortest: u32,
    pub longest: u32,
    /// Longest run of consecutive sentences within 3 words of each other.
    pub same_run: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Repeat {
    /// "phrase" | "word" | "filler"
    pub kind: String,
    pub text: String,
    pub count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    #[serde(default)]
    pub excerpt: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GrammarMix {
    pub passive_sentences: u32,
    pub passive_share: f32,
    pub imperative_sentences: u32,
    pub imperative_share: f32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PunctuationMix {
    pub dashes: u32,
    pub semicolons: u32,
    pub questions: u32,
    pub exclamations: u32,
    pub colons: u32,
    pub ellipses: u32,
    pub parentheses: u32,
    /// How many of the seven marks above appear at least once.
    pub kinds: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BandBucket {
    pub label: String,
    pub range: String,
    pub count: u32,
    pub share: f32,
    pub baseline: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FrequencyProfile {
    pub buckets: Vec<BandBucket>,
    pub rare_share: f32,
    pub tail_share: f32,
    pub entropy_bits: f32,
    pub baseline_entropy_bits: f32,
    pub verdict: Verdict,
    pub note: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Specificity {
    pub nouns: u32,
    pub proper_nouns: u32,
    pub content_words: u32,
    pub share: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KindCount {
    pub kind: String,
    pub count: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ThoughtMix {
    pub kinds: Vec<KindCount>,
    pub quoted_words: u32,
    pub quoted_share: f32,
    pub voice_share: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Readout {
    pub title: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    #[serde(default)]
    pub excerpt: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceReport {
    pub note_id: String,
    pub words: u32,
    pub sentences: u32,
    pub reading_seconds: u32,
    pub lexical: LexicalDiversity,
    pub sentence_lengths: Vec<u32>,
    pub rhythm: SentenceRhythm,
    pub repeats: Vec<Repeat>,
    pub grammar: GrammarMix,
    pub punctuation: PunctuationMix,
    pub profile: FrequencyProfile,
    pub specificity: Specificity,
    pub thoughts: ThoughtMix,
    pub works: Vec<Readout>,
    pub drags: Vec<Readout>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceStreamSummary {
    pub note_id: String,
    pub title: String,
    pub words: u32,
    pub sentences: u32,
    pub mtld: f32,
    pub rare_share: f32,
    pub mean_sentence: f32,
    pub stdev: f32,
    pub verdict: Verdict,
    pub updated_ms: i64,
    #[serde(default)]
    pub sentence_lengths: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VaultVoice {
    pub streams: u32,
    pub words: u32,
    pub sentences: u32,
    pub reading_seconds: u32,
    pub mean_sentence: f32,
    pub mean_stdev: f32,
    pub mean_mtld: f32,
    pub rare_share: f32,
    pub profile: FrequencyProfile,
    pub punctuation: PunctuationMix,
    pub grammar: GrammarMix,
    pub repeats: Vec<Repeat>,
    pub thoughts: ThoughtMix,
    pub works: Vec<Readout>,
    pub drags: Vec<Readout>,
    pub list: Vec<VoiceStreamSummary>,
}

// ----- internals --------------------------------------------------------

/// One repeated word/phrase/phrase-filler as the vault page aggregates it.
struct RepeatAcc {
    count: u32,
    note_id: String,
    block_id: Option<String>,
    excerpt: String,
}

struct TokRec {
    norm: String,
    block: usize,
    sentence: usize,
    pos: Pos,
    bucket: usize,
}

struct SentenceRec {
    block: usize,
    sentence: usize,
    words: u32,
    text: String,
    passive: bool,
    imperative: bool,
}

fn word_bucket(word: &str) -> usize {
    bucket_of_rank(word_rank(word))
}

fn bucket_of_rank(rank: Option<u32>) -> usize {
    match rank {
        Some(r) if r <= 300 => 0,
        Some(r) if r <= 1000 => 1,
        Some(r) if r <= 3000 => 2,
        Some(r) if r <= 10_000 => 3,
        _ => 4,
    }
}

/// The rank of a word, falling back to its stem for inflected forms that are
/// not in the list themselves.
pub fn word_rank(word: &str) -> Option<u32> {
    if let Some(r) = rank_of(word) {
        return Some(r);
    }
    let w = word.trim().to_lowercase();
    let mut stems: Vec<String> = Vec::new();
    for suffix in ["s", "es", "ed", "d", "ing", "ly", "er", "est", "ness", "ment"] {
        if let Some(stem) = w.strip_suffix(suffix) {
            if stem.len() >= 3 {
                stems.push(stem.to_string());
                stems.push(format!("{stem}e"));
            }
        }
    }
    if let Some(stem) = w.strip_suffix("ies") {
        if stem.len() >= 2 {
            stems.push(format!("{stem}y"));
        }
    }
    if let Some(stem) = w.strip_suffix("ied") {
        if stem.len() >= 2 {
            stems.push(format!("{stem}y"));
        }
    }
    if let Some(stem) = w.strip_suffix("ing") {
        if let Some(single) = stem.strip_suffix("nn") {
            stems.push(format!("{single}n"));
        }
    }
    let mut best: Option<u32> = None;
    for s in &stems {
        if let Some(r) = rank_of(s) {
            best = Some(match best {
                Some(cur) => cur.min(r),
                None => r,
            });
        }
    }
    best
}

/// MTLD (McCarthy 2005) at the given TTR threshold, direction-agnostic.
pub fn mtld(words: &[String], threshold: f32) -> f32 {
    if words.is_empty() {
        return 0.0;
    }
    let mut factors = 0.0f32;
    let mut types: HashMap<&str, u32> = HashMap::new();
    let mut tokens = 0u32;
    for w in words {
        *types.entry(w.as_str()).or_insert(0) += 1;
        tokens += 1;
        if (types.len() as f32) / (tokens as f32) <= threshold {
            factors += 1.0;
            types.clear();
            tokens = 0;
        }
    }
    if tokens > 0 {
        let ttr = (types.len() as f32) / (tokens as f32);
        factors += (1.0 - ttr) / (1.0 - threshold).max(1e-6);
    }
    if factors <= 0.0 {
        return words.len() as f32;
    }
    words.len() as f32 / factors
}

/// Forward and reverse MTLD averaged.
pub fn mtld_bidirectional(words: &[String]) -> f32 {
    if words.is_empty() {
        return 0.0;
    }
    let forward = mtld(words, MTLD_THRESHOLD);
    let mut reversed = words.to_vec();
    reversed.reverse();
    let backward = mtld(&reversed, MTLD_THRESHOLD);
    (forward + backward) / 2.0
}

fn entropy(shares: &[f32]) -> f32 {
    let mut h = 0.0f32;
    for p in shares {
        if *p > 1e-9 {
            h -= p * p.log2();
        }
    }
    h
}

fn quoted_words(text: &str) -> u32 {
    let mut count = 0u32;
    let mut in_quote = false;
    let mut word_len = 0u32;
    let flush = |word_len: &mut u32, count: &mut u32| {
        if *word_len > 0 {
            *count += 1;
            *word_len = 0;
        }
    };
    for c in text.chars() {
        match c {
            '"' => {
                if in_quote {
                    flush(&mut word_len, &mut count);
                    in_quote = false;
                } else {
                    in_quote = true;
                }
            }
            '“' => {
                in_quote = true;
                word_len = 0;
            }
            '”' => {
                if in_quote {
                    flush(&mut word_len, &mut count);
                }
                in_quote = false;
            }
            c if c.is_alphanumeric() || c == '\'' || c == '’' => {
                if in_quote {
                    word_len += 1;
                }
            }
            _ => {
                if in_quote {
                    flush(&mut word_len, &mut count);
                }
            }
        }
    }
    if in_quote {
        flush(&mut word_len, &mut count);
    }
    count
}

fn excerpt(text: &str) -> String {
    let clean: String = text
        .chars()
        .map(|c| match c {
            '*' | '=' | '_' | '~' | '`' | '#' => ' ',
            other => other,
        })
        .collect();
    let flat = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= 96 {
        return flat;
    }
    let cut: String = flat.chars().take(93).collect();
    format!("{}…", cut.trim_end())
}

fn looks_passive(sentence_words: &[String]) -> bool {
    for (i, w) in sentence_words.iter().enumerate() {
        if BE_VERBS.contains(&w.as_str()) {
            let window = sentence_words.len().min(i + 4);
            for next in &sentence_words[i + 1..window] {
                if next.len() > 3
                    && (next.ends_with("ed")
                        || IRREGULAR_PARTICIPLES.contains(&next.as_str()))
                {
                    return true;
                }
                if BE_VERBS.contains(&next.as_str()) {
                    break;
                }
            }
        }
    }
    false
}

fn looks_imperative(sentence_words: &[String]) -> bool {
    if sentence_words.len() < 2 {
        return false;
    }
    let first = sentence_words[0].as_str();
    IMPERATIVE_VERBS.contains(&first)
}

fn punctuation_of(text: &str) -> PunctuationMix {
    let mut p = PunctuationMix::default();
    let mut dashes = 0u32;
    let mut prev = '\0';
    for (i, c) in text.char_indices() {
        match c {
            '—' | '–' => dashes += 1,
            '-' if prev == ' ' && text[i + 1..].starts_with(' ') => dashes += 1,
            ';' => p.semicolons += 1,
            '?' => p.questions += 1,
            '!' => p.exclamations += 1,
            ':' => {
                // skip times, URLs and colour marks like {amber:...}
                let before = &text[..i];
                let after = &text[i + 1..];
                let in_url = before.ends_with(':') || after.starts_with('/');
                let in_colour = before.rsplit('{').next().map(|s| !s.contains('}')).unwrap_or(false)
                    && after.contains('}');
                if !in_url && !in_colour {
                    p.colons += 1;
                }
            }
            '…' => p.ellipses += 1,
            '.' if text[i..].starts_with("...") => p.ellipses += 1,
            '(' | ')' => p.parentheses += 1,
            _ => {}
        }
        prev = c;
    }
    p.dashes = dashes;
    p.kinds = [
        p.dashes,
        p.semicolons,
        p.questions,
        p.exclamations,
        p.colons,
        p.ellipses,
        p.parentheses,
    ]
    .iter()
    .filter(|n| **n > 0)
    .count() as u32;
    p
}

fn profile_from_counts(counts: [u32; 5]) -> FrequencyProfile {
    let total: u32 = counts.iter().sum();
    let denom = total.max(1) as f32;
    let shares: [f32; 5] = [
        counts[0] as f32 / denom,
        counts[1] as f32 / denom,
        counts[2] as f32 / denom,
        counts[3] as f32 / denom,
        counts[4] as f32 / denom,
    ];
    let mut buckets = Vec::with_capacity(5);
    for i in 0..5 {
        buckets.push(BandBucket {
            label: BUCKET_LABELS[i].0.to_string(),
            range: BUCKET_LABELS[i].1.to_string(),
            count: counts[i],
            share: shares[i],
            baseline: AVERAGE_CURVE[i],
        });
    }
    let tail_share = shares[3] + shares[4];
    let verdict = if total == 0 {
        Verdict::Flat
    } else if tail_share >= DISTINCTIVE_TAIL {
        Verdict::Distinctive
    } else if tail_share >= EVEN_TAIL {
        Verdict::Even
    } else {
        Verdict::Flat
    };
    FrequencyProfile {
        buckets,
        rare_share: shares[4],
        tail_share,
        entropy_bits: entropy(&shares),
        baseline_entropy_bits: entropy(&AVERAGE_CURVE),
        verdict,
        note: verdict.note().to_string(),
    }
}

// ----- the analysis -----------------------------------------------------

/// Analyse a stream given as ordered blocks (id + kind + text).
pub fn analyze_voice_blocks(note_id: &str, blocks: &[VoiceBlock]) -> VoiceReport {
    let mut tokens: Vec<TokRec> = Vec::new();
    let mut sentences: Vec<SentenceRec> = Vec::new();
    let mut kind_counts: HashMap<String, u32> = HashMap::new();
    let mut punctuation = PunctuationMix::default();
    let mut quoted = 0u32;
    let mut words_for_mtld: Vec<String> = Vec::new();

    for (bi, b) in blocks.iter().enumerate() {
        if b.text.trim().is_empty() {
            continue;
        }
        let kind_key = if b.kind.trim().is_empty() {
            "plain".to_string()
        } else {
            b.kind.trim().to_ascii_lowercase()
        };
        *kind_counts.entry(kind_key).or_insert(0) += 1;

        let p = punctuation_of(&b.text);
        punctuation.dashes += p.dashes;
        punctuation.semicolons += p.semicolons;
        punctuation.questions += p.questions;
        punctuation.exclamations += p.exclamations;
        punctuation.colons += p.colons;
        punctuation.ellipses += p.ellipses;
        punctuation.parentheses += p.parentheses;
        quoted += quoted_words(&b.text);

        let analysis = analyze_text(&b.text);
        for s in &analysis.sentences {
            let mut words: Vec<String> = Vec::new();
            let mut words_any = 0u32;
            for t in analysis.tokens.iter().filter(|t| t.sentence == s.index) {
                words_any += 1;
                if t.pos != Pos::Number {
                    words.push(t.norm.clone());
                }
            }
            sentences.push(SentenceRec {
                block: bi,
                sentence: s.index,
                words: words_any,
                text: s.text.clone(),
                passive: looks_passive(&words),
                imperative: looks_imperative(&words),
            });
        }
        for t in &analysis.tokens {
            let bucket = if t.pos == Pos::Number {
                // numbers are counted as words but not banded
                5
            } else {
                word_bucket(&t.norm)
            };
            words_for_mtld.push(t.norm.clone());
            tokens.push(TokRec {
                norm: t.norm.clone(),
                block: bi,
                sentence: t.sentence,
                pos: t.pos,
                bucket,
            });
        }
    }
    punctuation.kinds = [
        punctuation.dashes,
        punctuation.semicolons,
        punctuation.questions,
        punctuation.exclamations,
        punctuation.colons,
        punctuation.ellipses,
        punctuation.parentheses,
    ]
    .iter()
    .filter(|n| **n > 0)
    .count() as u32;

    let words_total = words_for_mtld.len() as u32;
    let mtld_value = mtld_bidirectional(&words_for_mtld);
    let unique = {
        let mut set: HashMap<&str, ()> = HashMap::new();
        for w in &words_for_mtld {
            set.insert(w.as_str(), ());
        }
        set.len() as u32
    };
    let lexical = LexicalDiversity {
        unique,
        ttr: if words_total > 0 {
            unique as f32 / words_total as f32
        } else {
            0.0
        },
        mtld: mtld_value,
    };

    // ----- sentence rhythm -----
    let lengths: Vec<u32> = sentences.iter().map(|s| s.words).collect();
    let n = lengths.len();
    let rhythm = if n == 0 {
        SentenceRhythm::default()
    } else {
        let mean = lengths.iter().sum::<u32>() as f32 / n as f32;
        let var = lengths
            .iter()
            .map(|l| {
                let d = *l as f32 - mean;
                d * d
            })
            .sum::<f32>()
            / n as f32;
        let mut run = 1u32;
        let mut best = 1u32;
        for i in 1..n {
            if lengths[i].abs_diff(lengths[i - 1]) <= 3 {
                run += 1;
                best = best.max(run);
            } else {
                run = 1;
            }
        }
        SentenceRhythm {
            mean,
            stdev: var.sqrt(),
            shortest: *lengths.iter().min().unwrap_or(&0),
            longest: *lengths.iter().max().unwrap_or(&0),
            same_run: best,
        }
    };

    // ----- frequency profile -----
    let mut counts = [0u32; 5];
    for t in &tokens {
        if t.bucket < 5 {
            counts[t.bucket] += 1;
        }
    }
    let profile = profile_from_counts(counts);

    // ----- specificity -----
    let mut nouns = 0u32;
    let mut proper = 0u32;
    let mut content = 0u32;
    for t in &tokens {
        match t.pos {
            Pos::Noun => {
                nouns += 1;
                content += 1;
            }
            Pos::ProperNoun => {
                proper += 1;
                content += 1;
            }
            Pos::Verb | Pos::Adjective | Pos::Adverb => content += 1,
            _ => {}
        }
    }
    let specificity = Specificity {
        nouns,
        proper_nouns: proper,
        content_words: content,
        share: if content > 0 {
            (nouns + proper) as f32 / content as f32
        } else {
            0.0
        },
    };

    // ----- grammar mix -----
    let passive_sentences = sentences.iter().filter(|s| s.passive).count() as u32;
    let imperative_sentences = sentences.iter().filter(|s| s.imperative).count() as u32;
    let scount = n.max(1) as f32;
    let grammar = GrammarMix {
        passive_sentences,
        passive_share: passive_sentences as f32 / scount,
        imperative_sentences,
        imperative_share: imperative_sentences as f32 / scount,
    };

    // ----- repeats -----
    let block_excerpt = |bi: usize| -> String {
        if let Some(b) = blocks.get(bi) {
            excerpt(&b.text)
        } else {
            String::new()
        }
    };
    let block_id = |bi: usize| -> Option<String> {
        blocks.get(bi).map(|b| b.id.clone())
    };

    let mut repeats: Vec<Repeat> = Vec::new();
    // content-word repeats and fillers
    let mut word_counts: HashMap<&str, (u32, usize)> = HashMap::new();
    for t in &tokens {
        if t.pos == Pos::Number {
            continue;
        }
        let w = t.norm.as_str();
        if w.chars().count() < 3 {
            continue;
        }
        word_counts
            .entry(w)
            .and_modify(|(c, _)| *c += 1)
            .or_insert((1, t.block));
    }
    let mut words_sorted: Vec<(&str, u32, usize)> = word_counts
        .iter()
        .filter(|(w, (c, _))| {
            let is_filler = FILLERS.contains(w);
            let is_content = !is_stopword(w) && !is_filler && *c >= 3;
            (is_filler && *c >= 2) || is_content
        })
        .map(|(w, (c, bi))| (*w, *c, *bi))
        .collect();
    words_sorted.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    // phrase repeats (content bigrams and trigrams inside a sentence)
    let mut phrase_counts: HashMap<String, (u32, usize)> = HashMap::new();
    for s in &sentences {
        let sw: Vec<&TokRec> = tokens
            .iter()
            .filter(|t| t.block == s.block && t.sentence == s.sentence && t.pos != Pos::Number)
            .collect();
        // tokens were appended in order, so the filter keeps order
        let norms: Vec<&str> = sw.iter().map(|t| t.norm.as_str()).collect();
        for size in [2usize, 3usize] {
            if norms.len() < size {
                continue;
            }
            for i in 0..=norms.len() - size {
                let window = &norms[i..i + size];
                if window.iter().any(|w| w.chars().count() < 2)
                    || window.iter().all(|w| is_stopword(w))
                {
                    continue;
                }
                let key = window.join(" ");
                phrase_counts
                    .entry(key)
                    .and_modify(|(c, _)| *c += 1)
                    .or_insert((1, s.block));
            }
        }
    }
    let mut phrases: Vec<(String, u32, usize)> = phrase_counts
        .into_iter()
        .filter(|(_, (c, _))| *c >= 3)
        .map(|(k, (c, bi))| (k, c, bi))
        .collect();
    phrases.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then(b.0.split(' ').count().cmp(&a.0.split(' ').count()))
            .then(a.0.cmp(&b.0))
    });
    for (phrase, count, bi) in phrases.into_iter().take(3) {
        repeats.push(Repeat {
            kind: "phrase".into(),
            text: phrase,
            count,
            block_id: block_id(bi),
            excerpt: block_excerpt(bi),
        });
    }
    for (w, c, bi) in words_sorted.into_iter().take(6) {
        let kind = if FILLERS.contains(&w) { "filler" } else { "word" };
        repeats.push(Repeat {
            kind: kind.into(),
            text: w.to_string(),
            count: c,
            block_id: block_id(bi),
            excerpt: block_excerpt(bi),
        });
    }
    repeats.truncate(8);

    // ----- thoughts mix -----
    let mut kinds: Vec<KindCount> = kind_counts
        .into_iter()
        .map(|(kind, count)| KindCount { kind, count })
        .collect();
    kinds.sort_by(|a, b| b.count.cmp(&a.count).then(a.kind.cmp(&b.kind)));
    let quoted_share = if words_total > 0 {
        quoted as f32 / words_total as f32
    } else {
        0.0
    };
    let thoughts = ThoughtMix {
        kinds,
        quoted_words: quoted,
        quoted_share,
        voice_share: (1.0 - quoted_share).max(0.0),
    };

    // ----- reading time (about 220 words a minute) -----
    let reading_seconds = ((words_total as f32 / 220.0) * 60.0).round() as u32;

    // ----- readouts: 3 things that work, 3 things that drag -----
    let mut works: Vec<Readout> = Vec::new();
    let mut drags: Vec<Readout> = Vec::new();

    let find_block = |pred: &dyn Fn(&VoiceBlock) -> bool| -> Option<usize> {
        blocks.iter().position(|b| !b.text.trim().is_empty() && pred(b))
    };
    let first_kind_block = |kind: &str| -> Option<usize> {
        blocks
            .iter()
            .position(|b| b.kind.eq_ignore_ascii_case(kind) && !b.text.trim().is_empty())
    };
    let count_kind = |kind: &str| -> u32 {
        blocks
            .iter()
            .filter(|b| b.kind.eq_ignore_ascii_case(kind) && !b.text.trim().is_empty())
            .count() as u32
    };

    // works
    let evidence_n = count_kind("evidence");
    if let Some(bi) = first_kind_block("evidence") {
        works.push(Readout {
            title: "Evidence carries the thinking".into(),
            detail: format!(
                "{} evidence block{} back what you claim.",
                evidence_n,
                if evidence_n == 1 { "" } else { "s" }
            ),
            note_id: Some(note_id.to_string()),
            block_id: block_id(bi),
            excerpt: block_excerpt(bi),
        });
    }
    let question_n = count_kind("question");
    if let Some(bi) = first_kind_block("question") {
        works.push(Readout {
            title: "Questions stay open".into(),
            detail: format!(
                "{} question{} open the thread instead of closing it early.",
                question_n,
                if question_n == 1 { "" } else { "s" }
            ),
            note_id: Some(note_id.to_string()),
            block_id: block_id(bi),
            excerpt: block_excerpt(bi),
        });
    }
    if sentences.len() >= 4 && rhythm.stdev >= 4.5 {
        let bi = sentences
            .iter()
            .enumerate()
            .max_by_key(|(_, s)| s.words)
            .map(|(_, s)| s.block);
        works.push(Readout {
            title: "The rhythm varies".into(),
            detail: format!(
                "Sentences run from {} to {} words — the reader is not slogging through one beat.",
                rhythm.shortest, rhythm.longest
            ),
            note_id: Some(note_id.to_string()),
            block_id: bi.and_then(block_id),
            excerpt: bi.map(block_excerpt).unwrap_or_default(),
        });
    }
    if profile.verdict != Verdict::Flat {
        if let Some(t) = tokens
            .iter()
            .find(|t| t.bucket >= 3 && !is_stopword(&t.norm) && t.norm.chars().count() >= 4)
        {
            works.push(Readout {
                title: "Specific words earn their place".into(),
                detail: format!(
                    "Words like “{}” pull the profile off the common middle.",
                    t.norm
                ),
                note_id: Some(note_id.to_string()),
                block_id: block_id(t.block),
                excerpt: block_excerpt(t.block),
            });
        }
    }
    if punctuation.kinds >= 3 {
        let bi = find_block(&|b| {
            let p = punctuation_of(&b.text);
            p.dashes + p.semicolons + p.colons > 0
        })
        .or_else(|| find_block(&|_| true));
        works.push(Readout {
            title: "Punctuation does some of the work".into(),
            detail: format!(
                "{} kinds of mark — dashes and semicolons change the pace, not only full stops.",
                punctuation.kinds
            ),
            note_id: Some(note_id.to_string()),
            block_id: bi.and_then(block_id),
            excerpt: bi.map(block_excerpt).unwrap_or_default(),
        });
    }
    if quoted == 0 && words_total >= 40 {
        let bi = find_block(&|_| true);
        works.push(Readout {
            title: "It is your own voice".into(),
            detail: "Nothing is quoted here — these are your words, not someone else's.".into(),
            note_id: Some(note_id.to_string()),
            block_id: bi.and_then(block_id),
            excerpt: bi.map(block_excerpt).unwrap_or_default(),
        });
    }
    works.truncate(3);

    // drags
    if rhythm.longest >= 24 {
        if let Some((i, s)) = sentences
            .iter()
            .enumerate()
            .max_by_key(|(_, s)| s.words)
        {
            let _ = i;
            drags.push(Readout {
                title: format!("A {}‑word sentence", s.words),
                detail: "The longest sentence here. Splitting it would let the point land sooner."
                    .into(),
                note_id: Some(note_id.to_string()),
                block_id: block_id(s.block),
                excerpt: excerpt(&s.text),
            });
        }
    }
    for r in &repeats {
        if drags.len() >= 3 {
            break;
        }
        if r.kind == "phrase" {
            drags.push(Readout {
                title: format!("“{}” repeats {} times", r.text, r.count),
                detail: "A phrase repeating this often starts to read as a tic.".into(),
                note_id: Some(note_id.to_string()),
                block_id: r.block_id.clone(),
                excerpt: r.excerpt.clone(),
            });
        }
    }
    if drags.len() < 3 {
        if let Some(r) = repeats.iter().find(|r| r.kind == "filler" && r.count >= 2) {
            drags.push(Readout {
                title: format!("“{}” shows up {} times", r.text, r.count),
                detail: "Filler like this thins the sentence — try cutting it each time.".into(),
                note_id: Some(note_id.to_string()),
                block_id: r.block_id.clone(),
                excerpt: r.excerpt.clone(),
            });
        }
    }
    if drags.len() < 3 {
        if let Some(r) = repeats.iter().find(|r| r.kind == "word" && r.count >= 4) {
            drags.push(Readout {
                title: format!("“{}” appears {} times", r.text, r.count),
                detail: "A word this frequent starts to sound like the only one you have.".into(),
                note_id: Some(note_id.to_string()),
                block_id: r.block_id.clone(),
                excerpt: r.excerpt.clone(),
            });
        }
    }
    if drags.len() < 3 && rhythm.same_run >= 4 {
        let bi = sentences
            .get(
                sentences
                    .windows(4)
                    .position(|w| w.iter().all(|s| s.words.abs_diff(w[0].words) <= 3))
                    .unwrap_or(0),
            )
            .map(|s| s.block);
        drags.push(Readout {
            title: format!("{} sentences in a row the same length", rhythm.same_run),
            detail: format!(
                "About {} words each — the rhythm flattens over that stretch.",
                rhythm.mean.round() as u32
            ),
            note_id: Some(note_id.to_string()),
            block_id: bi.and_then(block_id),
            excerpt: bi.map(block_excerpt).unwrap_or_default(),
        });
    }
    if drags.len() < 3 && n >= 4 && grammar.passive_share >= 0.25 {
        if let Some(s) = sentences.iter().find(|s| s.passive) {
            drags.push(Readout {
                title: "Passive turns slow it down".into(),
                detail: format!(
                    "{}% of sentences turn on “was/were …” — naming the actor reads faster.",
                    (grammar.passive_share * 100.0).round() as u32
                ),
                note_id: Some(note_id.to_string()),
                block_id: block_id(s.block),
                excerpt: excerpt(&s.text),
            });
        }
    }
    if drags.len() < 3 && profile.verdict == Verdict::Flat && words_total >= 40 {
        let bi = find_block(&|_| true);
        drags.push(Readout {
            title: "Words stay in the common middle".into(),
            detail: "Few rare or specific words: the shape is the flat, average curve.".into(),
            note_id: Some(note_id.to_string()),
            block_id: bi.and_then(block_id),
            excerpt: bi.map(block_excerpt).unwrap_or_default(),
        });
    }
    drags.truncate(3);

    VoiceReport {
        note_id: note_id.to_string(),
        words: words_total,
        sentences: n as u32,
        reading_seconds,
        lexical,
        sentence_lengths: lengths,
        rhythm,
        repeats,
        grammar,
        punctuation,
        profile,
        specificity,
        thoughts,
        works,
        drags,
    }
}

/// Analyse plain text split into paragraphs (used by tests and simple callers).
pub fn analyze_voice_text(note_id: &str, text: &str) -> VoiceReport {
    let blocks: Vec<VoiceBlock> = text
        .split("\n\n")
        .enumerate()
        .filter(|(_, p)| !p.trim().is_empty())
        .map(|(i, p)| VoiceBlock {
            id: format!("b{i:06}"),
            kind: "plain".into(),
            text: p.trim().to_string(),
        })
        .collect();
    analyze_voice_blocks(note_id, &blocks)
}

fn flatten_tree(nodes: &[BlockTreeNode], out: &mut Vec<VoiceBlock>) {
    for n in nodes {
        out.push(VoiceBlock {
            id: n.block.id.clone(),
            kind: n.block.kind.as_str().to_string(),
            text: n.block.text.clone(),
        });
        flatten_tree(&n.children, out);
    }
}

fn fingerprint(blocks: &[VoiceBlock]) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for b in blocks {
        b.id.hash(&mut h);
        b.kind.hash(&mut h);
        b.text.hash(&mut h);
    }
    format!("{:016x}", h.finish())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl Vault {
    /// Analyse one stream. Cached per note in the index keyed by content
    /// fingerprint, so an unchanged stream is never recomputed.
    pub fn voice_note(&mut self, note_query: &str) -> Result<VoiceReport> {
        let tree = self.tree(note_query)?;
        let mut blocks = Vec::new();
        flatten_tree(&tree.roots, &mut blocks);
        let fp = fingerprint(&blocks);
        if let Ok(Some((cached_fp, json))) = self.index.get_voice_cache(&tree.note_id) {
            if cached_fp == fp {
                if let Ok(report) = serde_json::from_str::<VoiceReport>(&json) {
                    return Ok(report);
                }
            }
        }
        let report = analyze_voice_blocks(&tree.note_id, &blocks);
        if let Ok(json) = serde_json::to_string(&report) {
            let _ = self.index.put_voice_cache(&tree.note_id, &fp, &json, now_ms());
        }
        Ok(report)
    }

    /// The vault-level Voice page: every stream analysed (incrementally) and
    /// rolled up into one profile plus a list to pick from.
    pub fn voice_vault(&mut self) -> Result<VaultVoice> {
        let notes = self.list_notes()?;
        let mut list: Vec<VoiceStreamSummary> = Vec::new();
        let mut counts = [0u32; 5];
        let mut words_total: u32 = 0;
        let mut sentences_total: u32 = 0;
        let mut passive_total: u32 = 0;
        let mut imperative_total: u32 = 0;
        let mut punctuation = PunctuationMix::default();
        let mut kind_counts: HashMap<String, u32> = HashMap::new();
        let mut quoted_total: u32 = 0;
        // (kind, text) -> the vault-wide repeat and where it first appeared
        let mut repeat_counts: HashMap<(String, String), RepeatAcc> = HashMap::new();
        let mut mtld_num = 0.0f32;
        let mut stdev_num = 0.0f32;
        let mut mean_sentence_num = 0.0f32;
        let mut sentences_for_means = 0.0f32;

        for n in &notes {
            let report = match self.voice_note(&n.id) {
                Ok(r) => r,
                Err(_) => continue,
            };
            if report.words == 0 {
                continue;
            }
            for (i, b) in report.profile.buckets.iter().enumerate() {
                counts[i] += b.count;
            }
            words_total += report.words;
            sentences_total += report.sentences;
            passive_total += report.grammar.passive_sentences;
            imperative_total += report.grammar.imperative_sentences;
            punctuation.dashes += report.punctuation.dashes;
            punctuation.semicolons += report.punctuation.semicolons;
            punctuation.questions += report.punctuation.questions;
            punctuation.exclamations += report.punctuation.exclamations;
            punctuation.colons += report.punctuation.colons;
            punctuation.ellipses += report.punctuation.ellipses;
            punctuation.parentheses += report.punctuation.parentheses;
            quoted_total += report.thoughts.quoted_words;
            for k in &report.thoughts.kinds {
                *kind_counts.entry(k.kind.clone()).or_insert(0) += k.count;
            }
            for r in &report.repeats {
                let key = (r.kind.clone(), r.text.clone());
                repeat_counts
                    .entry(key)
                    .and_modify(|acc| acc.count += r.count)
                    .or_insert_with(|| RepeatAcc {
                        count: r.count,
                        note_id: n.id.clone(),
                        block_id: r.block_id.clone(),
                        excerpt: r.excerpt.clone(),
                    });
            }
            let weight = report.sentences as f32;
            if weight > 0.0 {
                mtld_num += report.lexical.mtld * weight;
                stdev_num += report.rhythm.stdev * weight;
                mean_sentence_num += report.rhythm.mean * weight;
                sentences_for_means += weight;
            }
            list.push(VoiceStreamSummary {
                note_id: n.id.clone(),
                title: n.title.clone(),
                words: report.words,
                sentences: report.sentences,
                mtld: report.lexical.mtld,
                rare_share: report.profile.rare_share,
                mean_sentence: report.rhythm.mean,
                stdev: report.rhythm.stdev,
                verdict: report.profile.verdict,
                updated_ms: n.updated_ms,
                sentence_lengths: report.sentence_lengths.clone(),
            });
        }

        punctuation.kinds = [
            punctuation.dashes,
            punctuation.semicolons,
            punctuation.questions,
            punctuation.exclamations,
            punctuation.colons,
            punctuation.ellipses,
            punctuation.parentheses,
        ]
        .iter()
        .filter(|v| **v > 0)
        .count() as u32;

        let profile = profile_from_counts(counts);
        let streams = list.len() as u32;
        let divisor = sentences_for_means.max(1.0);
        let mut repeats: Vec<Repeat> = repeat_counts
            .iter()
            .map(|((kind, text), acc)| Repeat {
                kind: kind.clone(),
                text: text.clone(),
                count: acc.count,
                block_id: acc.block_id.clone(),
                excerpt: acc.excerpt.clone(),
            })
            .collect();
        repeats.sort_by(|a, b| b.count.cmp(&a.count).then(a.text.cmp(&b.text)));
        let owner_of = |kind: &str, text: &str| -> Option<&RepeatAcc> {
            repeat_counts.get(&(kind.to_string(), text.to_string()))
        };
        let mut thoughts_kinds: Vec<KindCount> = kind_counts
            .into_iter()
            .map(|(kind, count)| KindCount { kind, count })
            .collect();
        thoughts_kinds.sort_by(|a, b| b.count.cmp(&a.count).then(a.kind.cmp(&b.kind)));
        let quoted_share = if words_total > 0 {
            quoted_total as f32 / words_total as f32
        } else {
            0.0
        };
        let thoughts = ThoughtMix {
            kinds: thoughts_kinds,
            quoted_words: quoted_total,
            quoted_share,
            voice_share: (1.0 - quoted_share).max(0.0),
        };

        let grammar = GrammarMix {
            passive_sentences: passive_total,
            passive_share: passive_total as f32 / sentences_total.max(1) as f32,
            imperative_sentences: imperative_total,
            imperative_share: imperative_total as f32 / sentences_total.max(1) as f32,
        };

        // vault-level readouts
        let mut works: Vec<Readout> = Vec::new();
        let mut drags: Vec<Readout> = Vec::new();
        if profile.verdict != Verdict::Flat {
            works.push(Readout {
                title: "Specific words earn their place".into(),
                detail: format!(
                    "{:.0}% of your words sit outside the common middle — the profile leans distinctive.",
                    profile.tail_share * 100.0
                ),
                note_id: None,
                block_id: None,
                excerpt: String::new(),
            });
        }
        let mean_stdev = stdev_num / divisor;
        if mean_stdev >= 4.5 {
            works.push(Readout {
                title: "The rhythm varies".into(),
                detail: format!(
                    "Sentences average {:.0} words but swing around it — the pace changes as you think.",
                    mean_sentence_num / divisor
                ),
                note_id: None,
                block_id: None,
                excerpt: String::new(),
            });
        }
        let claims = thoughts
            .kinds
            .iter()
            .find(|k| k.kind == "claim")
            .map(|k| k.count)
            .unwrap_or(0);
        let questions = thoughts
            .kinds
            .iter()
            .find(|k| k.kind == "question")
            .map(|k| k.count)
            .unwrap_or(0);
        let evidence = thoughts
            .kinds
            .iter()
            .find(|k| k.kind == "evidence")
            .map(|k| k.count)
            .unwrap_or(0);
        if claims > 0 || questions > 0 || evidence > 0 {
            works.push(Readout {
                title: "Claims, questions and evidence all appear".into(),
                detail: format!("{claims} claims · {questions} questions · {evidence} evidence blocks across your streams."),
                note_id: None,
                block_id: None,
                excerpt: String::new(),
            });
        }
        works.truncate(3);

        if let Some(r) = repeats.iter().find(|r| r.kind == "filler" && r.count >= 3) {
            let owner = owner_of("filler", &r.text);
            drags.push(Readout {
                title: format!("“{}” is everywhere — {} times", r.text, r.count),
                detail: "The filler that shows up most across your streams. Cut it and the sentence gets sharper.".into(),
                note_id: owner.map(|o| o.note_id.clone()),
                block_id: owner.and_then(|o| o.block_id.clone()),
                excerpt: owner.map(|o| o.excerpt.clone()).unwrap_or_default(),
            });
        }
        if let Some(r) = repeats.iter().find(|r| r.kind == "phrase" && r.count >= 3) {
            let owner = owner_of("phrase", &r.text);
            drags.push(Readout {
                title: format!("“{}” keeps coming back — {} times", r.text, r.count),
                detail: "A phrase that recurs across streams. Vary how you say it.".into(),
                note_id: owner.map(|o| o.note_id.clone()),
                block_id: owner.and_then(|o| o.block_id.clone()),
                excerpt: owner.map(|o| o.excerpt.clone()).unwrap_or_default(),
            });
        }
        if grammar.passive_share >= 0.2 && sentences_total >= 10 {
            drags.push(Readout {
                title: "Passive turns slow it down".into(),
                detail: format!(
                    "{}% of your sentences turn on “was/were …”. Naming the actor reads faster.",
                    (grammar.passive_share * 100.0).round() as u32
                ),
                note_id: None,
                block_id: None,
                excerpt: String::new(),
            });
        }
        if profile.verdict == Verdict::Flat && words_total >= 80 {
            drags.push(Readout {
                title: "Words stay in the common middle".into(),
                detail: "Few rare or specific words across the vault: the shape is the flat, average curve.".into(),
                note_id: None,
                block_id: None,
                excerpt: String::new(),
            });
        }
        drags.truncate(3);

        list.sort_by(|a, b| b.words.cmp(&a.words).then(a.title.cmp(&b.title)));

        Ok(VaultVoice {
            streams,
            words: words_total,
            sentences: sentences_total,
            reading_seconds: ((words_total as f32 / 220.0) * 60.0).round() as u32,
            mean_sentence: mean_sentence_num / divisor,
            mean_stdev,
            mean_mtld: mtld_num / divisor,
            rare_share: profile.rare_share,
            profile,
            punctuation,
            grammar,
            repeats,
            thoughts,
            works,
            drags,
            list,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mtld_is_higher_for_varied_words() {
        let varied: Vec<String> = "river lantern copper glacier violin orchard marble thistle quartz ferry"
            .split(' ')
            .map(String::from)
            .collect();
        let flat: Vec<String> = "very good very good very good very good very good"
            .split(' ')
            .map(String::from)
            .collect();
        assert!(mtld_bidirectional(&varied) > mtld_bidirectional(&flat));
    }

    #[test]
    fn quoted_words_ignore_markdown_marks() {
        assert_eq!(quoted_words("He said “three simple words” and left"), 3);
        assert_eq!(quoted_words("\"a quote\" plus more"), 2);
        assert_eq!(quoted_words("no quotes here at all"), 0);
    }

    #[test]
    fn entropy_of_uniform_is_log2_of_buckets() {
        let e = entropy(&[0.2, 0.2, 0.2, 0.2, 0.2]);
        assert!((e - 5f32.log2()).abs() < 1e-4);
    }
}
