//! Offline etymology for the Lexicon.
//!
//! The dataset (`data/etymology.json`) is an original compilation of standard
//! reference facts: Latin, Greek, Old English, Old Norse, French, Arabic,
//! Sanskrit, German and English roots, affixes and curated academic word
//! histories. Lookup is offline: a curated entry first (with lemma and
//! -ise/-ize spelling variants), then an honest "likely" decomposition into
//! prefix + root + suffix where the root is known. Anything we cannot ground
//! returns `None` rather than a guess dressed as fact.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::morphology;

const DATASET_JSON: &str = include_str!("../../../data/etymology.json");

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EtymologyPart {
    pub form: String,
    pub gloss: String,
    pub language: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Etymology {
    pub origin_languages: Vec<String>,
    pub parts: Vec<EtymologyPart>,
    #[serde(default)]
    pub literal: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub root_key: Option<String>,
    #[serde(default)]
    pub root_form: Option<String>,
    #[serde(default)]
    pub root_meaning: Option<String>,
    #[serde(default)]
    pub cognates: Vec<String>,
    /// `curated` | `likely` | `uncertain`
    pub confidence: String,
    pub hint: String,
    pub source: String,
}

#[derive(Debug, Clone, Deserialize)]
struct RawAffix {
    form: String,
    #[serde(default)]
    variants: Vec<String>,
    kind: String,
    language: String,
    meaning: String,
}

#[derive(Debug, Clone, Deserialize)]
struct RawRoot {
    key: String,
    #[serde(default)]
    variants: Vec<String>,
    form: String,
    language: String,
    meaning: String,
    #[serde(default)]
    examples: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct RawWord {
    origin: Vec<String>,
    literal: String,
    parts: Vec<EtymologyPart>,
    path: String,
    root: String,
    #[serde(default)]
    cognates: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct RawDataset {
    affixes: Vec<RawAffix>,
    roots: Vec<RawRoot>,
    words: BTreeMap<String, RawWord>,
}

struct Dataset {
    affixes: Vec<RawAffix>,
    roots: Vec<RawRoot>,
    words: BTreeMap<String, RawWord>,
    root_by_key: HashMap<String, usize>,
}

fn dataset() -> &'static Dataset {
    static DATASET: OnceLock<Dataset> = OnceLock::new();
    DATASET.get_or_init(|| {
        let raw: RawDataset = serde_json::from_str(DATASET_JSON).expect("bundled etymology dataset is valid");
        let root_by_key = raw.roots.iter().enumerate().map(|(i, r)| (r.key.clone(), i)).collect();
        Dataset {
            affixes: raw.affixes,
            roots: raw.roots,
            words: raw.words,
            root_by_key,
        }
    })
}

fn clean_word(word: &str) -> Option<String> {
    let mut w = word.trim().to_lowercase();
    for suffix in ["'s", "’s", "'", "’"] {
        if let Some(stripped) = w.strip_suffix(suffix) {
            w = stripped.to_string();
            break;
        }
    }
    if w.chars().count() < 2 || !w.chars().all(|c| c.is_alphabetic()) {
        return None;
    }
    if morphology::is_stopword(&w) {
        return None;
    }
    Some(w)
}

fn spelling_variants(w: &str) -> Vec<String> {
    const PAIRS: &[(&str, &str)] = &[
        ("isation", "ization"),
        ("isations", "izations"),
        ("ise", "ize"),
        ("ised", "ized"),
        ("ises", "izes"),
        ("ising", "izing"),
        ("iser", "izer"),
        ("isers", "izers"),
        ("yse", "yze"),
        ("ysed", "yzed"),
        ("yses", "yzes"),
        ("ysing", "yzing"),
    ];
    let mut out = Vec::new();
    for (a, b) in PAIRS {
        if let Some(stem) = w.strip_suffix(a) {
            out.push(format!("{stem}{b}"));
        }
        if let Some(stem) = w.strip_suffix(b) {
            out.push(format!("{stem}{a}"));
        }
    }
    out
}

fn root_part(root: &RawRoot) -> EtymologyPart {
    EtymologyPart {
        form: root.form.clone(),
        gloss: root.meaning.clone(),
        language: root.language.clone(),
        kind: "root".to_string(),
    }
}

fn curated(ds: &Dataset, w: &str) -> Option<Etymology> {
    let raw = ds.words.get(w)?;
    let root = ds.root_by_key.get(&raw.root).map(|i| &ds.roots[*i]);
    let hint = format!("{} · {}", raw.origin.join(" → "), raw.literal);
    Some(Etymology {
        origin_languages: raw.origin.clone(),
        parts: raw.parts.clone(),
        literal: Some(raw.literal.clone()),
        path: Some(raw.path.clone()),
        root_key: Some(raw.root.clone()),
        root_form: root.map(|r| r.form.clone()),
        root_meaning: root.map(|r| r.meaning.clone()),
        cognates: raw.cognates.clone(),
        confidence: "curated".to_string(),
        hint,
        source: "Aswattha etymology (curated)".to_string(),
    })
}

struct AffixMatch<'a> {
    affix: &'a RawAffix,
    surface: String,
}

fn match_prefix<'a>(ds: &'a Dataset, w: &str) -> Option<AffixMatch<'a>> {
    let mut best: Option<AffixMatch> = None;
    for affix in &ds.affixes {
        if affix.kind != "prefix" {
            continue;
        }
        let mut cands: Vec<String> = vec![affix.form.trim_end_matches('-').to_lowercase()];
        cands.extend(affix.variants.iter().map(|v| v.trim_end_matches('-').to_lowercase()));
        for cand in cands {
            if cand.chars().count() < 2 || !w.starts_with(&cand) {
                continue;
            }
            if w.chars().count() <= cand.chars().count() + 2 {
                continue;
            }
            let better = best
                .as_ref()
                .is_none_or(|b| cand.chars().count() > b.surface.chars().count());
            if better {
                best = Some(AffixMatch {
                    affix,
                    surface: format!("{}-", cand),
                });
            }
        }
    }
    best
}

fn match_suffix<'a>(ds: &'a Dataset, w: &str) -> Option<AffixMatch<'a>> {
    let mut best: Option<AffixMatch> = None;
    for affix in &ds.affixes {
        if affix.kind != "suffix" {
            continue;
        }
        let mut cands: Vec<String> = vec![affix.form.trim_start_matches('-').to_lowercase()];
        cands.extend(affix.variants.iter().map(|v| v.trim_start_matches('-').to_lowercase()));
        for cand in cands {
            if cand.chars().count() < 2 || !w.ends_with(&cand) {
                continue;
            }
            if w.chars().count() <= cand.chars().count() + 2 {
                continue;
            }
            let better = best
                .as_ref()
                .is_none_or(|b| cand.chars().count() > b.surface.chars().count());
            if better {
                best = Some(AffixMatch {
                    affix,
                    surface: format!("-{}", cand),
                });
            }
        }
    }
    best
}

fn match_root<'a>(ds: &'a Dataset, stem: &str) -> Option<&'a RawRoot> {
    let mut best: Option<(&RawRoot, usize)> = None;
    for root in &ds.roots {
        let mut cands: Vec<String> = vec![root.key.to_lowercase(), root.form.to_lowercase()];
        cands.extend(root.variants.iter().map(|v| v.to_lowercase()));
        for cand in cands {
            if cand.chars().count() < 3 || !stem.starts_with(&cand) {
                continue;
            }
            let rest = stem.chars().count() - cand.chars().count();
            if rest > 4 {
                continue;
            }
            let better = best.is_none_or(|(_, len)| cand.chars().count() > len);
            if better {
                best = Some((root, cand.chars().count()));
            }
        }
    }
    best.map(|(root, _)| root)
}

fn decompose(ds: &Dataset, w: &str) -> Option<Etymology> {
    let prefix = match_prefix(ds, w);
    let suffix = match_suffix(ds, w);
    let after_prefix = match &prefix {
        Some(p) => &w[p.surface.chars().count() - 1..],
        None => w,
    };
    let stem = match &suffix {
        Some(s) => {
            let cut = after_prefix.chars().count().checked_sub(s.surface.chars().count() - 1)?;
            if cut == 0 {
                return None;
            }
            let byte = after_prefix.char_indices().nth(cut).map(|(i, _)| i)?;
            &after_prefix[..byte]
        }
        None => after_prefix,
    };
    if stem.chars().count() < 2 {
        return None;
    }
    let root = match_root(ds, stem).or_else(|| if prefix.is_none() && suffix.is_none() { None } else { match_root(ds, w) })?;

    let mut parts: Vec<EtymologyPart> = Vec::new();
    let mut path_bits: Vec<String> = Vec::new();
    if let Some(p) = &prefix {
        parts.push(EtymologyPart {
            form: p.surface.clone(),
            gloss: p.affix.meaning.clone(),
            language: p.affix.language.clone(),
            kind: "prefix".to_string(),
        });
        path_bits.push(format!("{} '{}'", p.surface, p.affix.meaning));
    }
    parts.push(root_part(root));
    path_bits.push(format!("{} '{}'", root.form, root.meaning));
    if let Some(s) = &suffix {
        parts.push(EtymologyPart {
            form: s.surface.clone(),
            gloss: s.affix.meaning.clone(),
            language: s.affix.language.clone(),
            kind: "suffix".to_string(),
        });
        path_bits.push(format!("{} '{}'", s.surface, s.affix.meaning));
    }

    let mut languages: Vec<String> = Vec::new();
    for part in &parts {
        if !languages.contains(&part.language) {
            languages.push(part.language.clone());
        }
    }
    let has_affix = prefix.is_some() || suffix.is_some();
    let exact_root = stem == root.key || stem == root.form || root.variants.iter().any(|v| v == stem);
    let confidence = if has_affix || exact_root { "likely" } else { "uncertain" };
    let path = path_bits.join(" + ");
    let hint = if has_affix {
        format!("likely from {path}")
    } else {
        format!("root {} '{}'", root.form, root.meaning)
    };
    let mut cognates: Vec<String> = root.examples.iter().filter(|e| e.as_str() != w).cloned().collect();
    cognates.truncate(6);
    Some(Etymology {
        origin_languages: languages,
        parts,
        literal: None,
        path: Some(path),
        root_key: Some(root.key.clone()),
        root_form: Some(root.form.clone()),
        root_meaning: Some(root.meaning.clone()),
        cognates,
        confidence: confidence.to_string(),
        hint,
        source: "Aswattha etymology (root decomposition)".to_string(),
    })
}

/// Offline etymology for a word: curated history first, then an honest
/// prefix + root + suffix decomposition. `None` when nothing is grounded.
pub fn etymology_of(word: &str) -> Option<Etymology> {
    let w = clean_word(word)?;
    let ds = dataset();
    if let Some(e) = curated(ds, &w) {
        return Some(e);
    }
    let lemma = morphology::lemma_of(&w, None);
    if lemma != w {
        if let Some(e) = curated(ds, &lemma) {
            return Some(e);
        }
    }
    for alt in spelling_variants(&w) {
        if let Some(e) = curated(ds, &alt) {
            return Some(e);
        }
    }
    if lemma != w {
        for alt in spelling_variants(&lemma) {
            if let Some(e) = curated(ds, &alt) {
                return Some(e);
            }
        }
    }
    decompose(ds, &w).or_else(|| if lemma != w { decompose(ds, &lemma) } else { None })
}

/// Shared root keys for two words, used to relate words across families.
pub fn shared_root(a: &str, b: &str) -> Option<String> {
    let ea = etymology_of(a)?;
    let eb = etymology_of(b)?;
    match (ea.root_key, eb.root_key) {
        (Some(x), Some(y)) if x == y => Some(x),
        _ => None,
    }
}

/// Distinct root keys present in the bundled dataset (diagnostics/tests).
pub fn dataset_root_keys() -> HashSet<String> {
    dataset().roots.iter().map(|r| r.key.clone()).collect()
}
