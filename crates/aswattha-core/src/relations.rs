//! One canonical note-level relation vocabulary (W67).
//!
//! The verbs, inverse phrasings, glyphs, hues and direction of every note
//! relation live in `data/relations.json` and are read here and by the
//! desktop UI (`apps/desktop/src/zettel/relationModel.ts`), so the same
//! relation means the same thing in the core, the Canopy, the local tree and
//! the note's Connections panel.
//!
//! * `normalise_kind` maps stored synonyms and legacy spellings onto the one
//!   canonical id (`extends` → `expands`, `question` → `questions`, ...).
//! * `info` returns the full metadata for a kind.
//! * `inverse` / `read` give the wording for an incoming edge.
//! * `sentence` renders the plain reading: `this note — supports → that note`.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

const VOCAB_JSON: &str = include_str!("../../../data/relations.json");

/// Whether a relation points from one note to the other, or reads the same
/// way from both ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Forward,
    Mutual,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelationType {
    pub id: String,
    /// Outgoing verb: "this note ___ that note".
    pub verb: String,
    /// Incoming wording: "this note ___ that note" when read from the target.
    pub inverse: String,
    pub glyph: String,
    pub icon: String,
    /// Palette-B token name from `tokens.css` (e.g. `--green`).
    pub hue: String,
    /// Night / day hex mirrors of `hue` for canvas renderers.
    pub night: String,
    pub day: String,
    pub direction: Direction,
    /// Part of the seven everyday verbs offered first.
    pub palette: bool,
    pub group: String,
    pub hint: String,
    #[serde(default)]
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Vocabulary {
    version: u32,
    relations: Vec<RelationType>,
}

struct Loaded {
    vocab: Vocabulary,
    by_id: HashMap<String, usize>,
    by_alias: HashMap<String, usize>,
}

fn loaded() -> &'static Loaded {
    static LOADED: OnceLock<Loaded> = OnceLock::new();
    LOADED.get_or_init(|| {
        let vocab: Vocabulary =
            serde_json::from_str(VOCAB_JSON).expect("data/relations.json is valid");
        let mut by_id = HashMap::new();
        let mut by_alias = HashMap::new();
        for (i, r) in vocab.relations.iter().enumerate() {
            by_id.insert(r.id.clone(), i);
            for a in &r.aliases {
                by_alias.insert(fold(a), i);
            }
        }
        Loaded {
            vocab,
            by_id,
            by_alias,
        }
    })
}

/// Lowercase, trim, and collapse spaces/underscores into hyphens.
fn fold(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_dash = false;
    for ch in raw.trim().to_lowercase().chars() {
        let ch = if ch.is_whitespace() || ch == '_' { '-' } else { ch };
        if ch == '-' {
            if last_dash || out.is_empty() {
                continue;
            }
            last_dash = true;
            out.push(ch);
        } else {
            last_dash = false;
            out.push(ch);
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

/// Every canonical relation, in vocabulary order (the seven everyday verbs
/// first, then the legacy kinds, then the neutral untyped `related`).
pub fn all() -> &'static [RelationType] {
    &loaded().vocab.relations
}

/// The seven everyday verbs offered first in the picker.
pub fn palette() -> impl Iterator<Item = &'static RelationType> {
    all().iter().filter(|r| r.palette)
}

/// The neutral untyped relation (`relates to`) a plain link falls back to.
pub fn neutral() -> &'static RelationType {
    info("related").expect("the vocabulary defines related")
}

/// Normalise any stored or typed kind onto its canonical id. Unknown kinds
/// are folded (lowercase, hyphenated) and kept as written rather than lost.
pub fn normalise_kind(kind: &str) -> String {
    let folded = fold(kind);
    if folded.is_empty() {
        return neutral().id.clone();
    }
    let l = loaded();
    if l.by_id.contains_key(&folded) {
        return folded;
    }
    if let Some(i) = l.by_alias.get(&folded) {
        return l.vocab.relations[*i].id.clone();
    }
    folded
}

/// Metadata for a kind (after normalisation). `link` and the empty kind are
/// the untyped link and read as the neutral `relates to`.
pub fn info(kind: &str) -> Option<&'static RelationType> {
    let id = normalise_kind(kind);
    if id == "link" || id.is_empty() {
        return None;
    }
    let l = loaded();
    l.by_id.get(&id).map(|i| &l.vocab.relations[*i])
}

/// Metadata for display: a plain link is not "nothing", it is the neutral
/// `relates to` that invites a type.
pub fn display(kind: &str) -> &'static RelationType {
    info(kind).unwrap_or_else(neutral)
}

/// True when the kind is one of the vocabulary's canonical relations.
pub fn is_known(kind: &str) -> bool {
    info(kind).is_some()
}

/// True when the kind is an inferred suggestion (a Gardener bond) rather than
/// an explicit relation the person wrote.
pub fn is_suggestion(kind: &str) -> bool {
    matches!(fold(kind).as_str(), "bond" | "similar" | "suggested" | "suggestion")
}

/// The wording for reading a relation: outgoing uses the verb, incoming uses
/// the inverse phrasing (the same phrase for mutual kinds).
pub fn read(kind: &str, incoming: bool) -> String {
    let m = display(kind);
    if incoming {
        m.inverse.clone()
    } else {
        m.verb.clone()
    }
}

/// The plain sentence shown wherever an edge is read:
/// `this note — supports → that note`, or with the inverse phrasing for an
/// incoming edge. Mutual kinds still read with a single-headed arrow because
/// the sentence names the subject first.
pub fn sentence(this_title: &str, kind: &str, that_title: &str, incoming: bool) -> String {
    format!(
        "{} — {} → {}",
        this_title.trim(),
        read(kind, incoming),
        that_title.trim()
    )
}

/// Whether the arrow reads one way (`true`) or both ways (`false`).
pub fn is_directed(kind: &str) -> bool {
    display(kind).direction == Direction::Forward
}

#[cfg(test)]
mod tests {
    use super::*;

    fn luminance(hex: &str) -> f64 {
        let h = hex.trim().trim_start_matches('#');
        let channel = |i: usize| {
            let v = u8::from_str_radix(&h[i..i + 2], 16).expect("hex") as f64 / 255.0;
            if v <= 0.03928 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        };
        0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
    }

    fn contrast(a: &str, b: &str) -> f64 {
        let (x, y) = (luminance(a), luminance(b));
        (x.max(y) + 0.05) / (x.min(y) + 0.05)
    }

    #[test]
    fn vocabulary_has_unique_ids_glyphs_and_one_neutral() {
        let mut ids: Vec<&str> = all().iter().map(|r| r.id.as_str()).collect();
        let before = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), before, "relation ids are unique");
        let mut glyphs: Vec<&str> = all().iter().map(|r| r.glyph.as_str()).collect();
        glyphs.sort();
        glyphs.dedup();
        assert_eq!(glyphs.len(), before, "every relation has its own glyph");
        assert_eq!(all().iter().filter(|r| r.id == "related").count(), 1);
        assert_eq!(neutral().verb, "relates to");
        assert!(!all().iter().any(|r| r.direction == Direction::Forward && r.verb == r.inverse));
    }

    #[test]
    fn the_seven_everyday_verbs_come_first() {
        let ids: Vec<&str> = palette().map(|r| r.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "supports",
                "contradicts",
                "expands",
                "questions",
                "exemplifies",
                "inspired-by",
                "implements"
            ]
        );
        assert!(all().iter().take(7).all(|r| r.palette));
    }

    #[test]
    fn synonyms_and_legacy_spellings_normalise_to_one_id() {
        assert_eq!(normalise_kind("extends"), "expands");
        assert_eq!(normalise_kind("builds on"), "expands");
        assert_eq!(normalise_kind("Builds_Upon"), "expands");
        assert_eq!(normalise_kind("question"), "questions");
        assert_eq!(normalise_kind("example"), "exemplifies");
        assert_eq!(normalise_kind("inspired by"), "inspired-by");
        assert_eq!(normalise_kind("Contradiction"), "contradicts");
        assert_eq!(normalise_kind("prerequisite"), "prerequisite-of");
        assert_eq!(normalise_kind("generalizes"), "generalises");
        assert_eq!(normalise_kind("special case"), "special-case-of");
        // Unknown kinds stay readable (folded) instead of being dropped.
        assert_eq!(normalise_kind("Resonates With"), "resonates-with");
        assert_eq!(normalise_kind(""), "related");
    }

    #[test]
    fn inverse_phrasing_reads_the_other_direction() {
        assert_eq!(read("supports", false), "supports");
        assert_eq!(read("supports", true), "supported by");
        assert_eq!(read("contradicts", true), "contradicted by");
        assert_eq!(read("exemplifies", false), "is an example of");
        // Mutual kinds read the same wording both ways.
        assert_eq!(read("same", false), read("same", true));
        assert_eq!(read("related", false), "relates to");
        assert_eq!(read("link", false), "relates to");
        assert!(is_directed("supports"));
        assert!(!is_directed("same"));
    }

    #[test]
    fn sentences_name_this_note_then_that_note() {
        assert_eq!(
            sentence("Chain rule", "supports", "Differentiation", false),
            "Chain rule — supports → Differentiation"
        );
        assert_eq!(
            sentence("Differentiation", "supports", "Chain rule", true),
            "Differentiation — supported by → Chain rule"
        );
        assert_eq!(
            sentence("A note", "link", "Another", false),
            "A note — relates to → Another"
        );
    }

    #[test]
    fn every_hue_clears_wcag_aa_on_night_and_day_surfaces() {
        let night_bgs = ["#070707", "#0b0b0c", "#141416"];
        let day_bgs = ["#f9f6ef", "#f2eee5", "#fffdf8"];
        for r in all() {
            for bg in night_bgs {
                let ratio = contrast(&r.night, bg);
                assert!(
                    ratio >= 4.5,
                    "{} night {} on {} is {:.2}:1",
                    r.id,
                    r.night,
                    bg,
                    ratio
                );
            }
            for bg in day_bgs {
                let ratio = contrast(&r.day, bg);
                assert!(
                    ratio >= 4.5,
                    "{} day {} on {} is {:.2}:1",
                    r.id,
                    r.day,
                    bg,
                    ratio
                );
            }
            assert!(r.hue.starts_with("--"), "{} hue is a palette token", r.id);
        }
    }

    #[test]
    fn suggestions_are_recognised_apart_from_relations() {
        assert!(is_suggestion("bond"));
        assert!(is_suggestion("similar"));
        assert!(!is_suggestion("supports"));
        assert!(!is_suggestion("contrasts"));
    }
}
