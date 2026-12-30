//! Note lifecycle states, transition rules (L1–L5), and typed relations.
//!
//! The note lifecycle is carried in frontmatter `type`:
//! `fleeting → literature → developing → permanent → evergreen` plus
//! `archived`. Promotion is a deliberate act and is checked against the
//! entry rule for the target state; demotion is always allowed; `archived`
//! is not deletion. Every transition is recorded as a manual note moment
//! and appended to `extra.state_history`.

use std::collections::BTreeMap;

use serde_json::{json, Value as JsonValue};

use crate::model::NoteMeta;

pub const STATES: [&str; 6] = [
    "fleeting",
    "literature",
    "developing",
    "permanent",
    "evergreen",
    "archived",
];

/// Normalise a raw state string. Unknown values are `None`.
pub fn normalize_state(raw: Option<&str>) -> Option<&'static str> {
    match raw?.trim().to_ascii_lowercase().as_str() {
        "fleeting" => Some("fleeting"),
        "literature" => Some("literature"),
        "developing" => Some("developing"),
        "permanent" => Some("permanent"),
        "evergreen" => Some("evergreen"),
        "archived" => Some("archived"),
        _ => None,
    }
}

/// The canonical lifecycle state of a note. `type` carries the state; a
/// missing or unrecognised type reads as `permanent` (the W1/W2 default).
pub fn note_state(meta: &NoteMeta) -> &'static str {
    normalize_state(meta.note_type.as_deref()).unwrap_or("permanent")
}

/// Rank along the promotion ladder; `archived` sits outside it.
pub fn state_rank(state: &str) -> Option<u8> {
    match state {
        "fleeting" => Some(0),
        "literature" => Some(1),
        "developing" => Some(2),
        "permanent" => Some(3),
        "evergreen" => Some(4),
        _ => None,
    }
}

/// Evidence the vault layer supplies for rules that are not note-local:
/// whether a spaced Return has been passed in Practice, and how many
/// contexts the note is reused in (links in + out).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct StateEvidence {
    pub returns_passed: bool,
    pub contexts: usize,
}

fn extra_str<'a>(meta: &'a NoteMeta, key: &str) -> Option<&'a str> {
    meta.extra
        .get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn extra_nonempty(meta: &NoteMeta, key: &str) -> bool {
    match meta.extra.get(key) {
        Some(JsonValue::String(s)) => !s.trim().is_empty(),
        Some(JsonValue::Array(a)) => !a.is_empty(),
        Some(JsonValue::Bool(b)) => *b,
        Some(JsonValue::Object(o)) => !o.is_empty(),
        Some(JsonValue::Number(_)) => true,
        _ => false,
    }
}

fn has_kernel(meta: &NoteMeta) -> bool {
    extra_str(meta, "kernel").is_some() || extra_str(meta, "claim").is_some()
}

fn has_source(meta: &NoteMeta) -> bool {
    extra_str(meta, "source").is_some()
        || extra_nonempty(meta, "sources")
        || extra_str(meta, "source_url").is_some()
        || meta.tags.iter().any(|t| t.eq_ignore_ascii_case("source"))
}

/// True when frontmatter `relations` (or legacy `related`) declares at least
/// one target.
pub fn has_relations(meta: &NoteMeta) -> bool {
    let Some(value) = meta.extra.get("relations") else {
        return extra_nonempty(meta, "related");
    };
    match value {
        JsonValue::Object(map) => map.values().any(|v| match v {
            JsonValue::String(s) => !s.trim().is_empty(),
            JsonValue::Array(a) => a.iter().any(|x| x.as_str().is_some_and(|s| !s.trim().is_empty())),
            _ => false,
        }),
        JsonValue::String(s) => !s.trim().is_empty(),
        JsonValue::Array(a) => !a.is_empty(),
        _ => false,
    }
}

fn has_wikilink(body: &str) -> bool {
    body.contains("[[") && body.contains("]]")
}

fn words(body: &str) -> usize {
    body.split_whitespace().filter(|w| w.chars().any(|c| c.is_alphanumeric())).count()
}

/// Check the transition rules for moving `meta` to `to`.
///
/// * `archived` is always allowed (L4: not deletion).
/// * Demotion (`to` earlier than the current state) is always allowed (L3).
/// * Promotion (or a lateral move, or re-entry from `archived`) must satisfy
///   the target state's entry rule (L2).
pub fn check_transition(
    meta: &NoteMeta,
    body: &str,
    to: &str,
    evidence: &StateEvidence,
) -> Result<(), String> {
    let to = normalize_state(Some(to)).ok_or_else(|| format!("unknown note state: {to}"))?;
    let from = note_state(meta);
    if from == to {
        return Ok(());
    }
    if to == "archived" {
        return Ok(());
    }
    if let (Some(f), Some(t)) = (state_rank(from), state_rank(to)) {
        if t < f {
            return Ok(());
        }
    }
    match to {
        "fleeting" => Ok(()),
        "literature" => {
            if !has_source(meta) {
                return Err(
                    "Literature needs a source and a gloss in your own words — add a source first."
                        .to_string(),
                );
            }
            if words(body) < 4 {
                return Err(
                    "Literature needs a gloss in your own words — a quote alone is not a note."
                        .to_string(),
                );
            }
            Ok(())
        }
        "developing" => {
            if has_kernel(meta) || has_relations(meta) || has_wikilink(body) || evidence.contexts > 0
            {
                Ok(())
            } else {
                Err(
                    "Developing needs a kernel or a bond — write a one-sentence kernel or add a relation first."
                        .to_string(),
                )
            }
        }
        "permanent" => {
            if !has_kernel(meta) {
                return Err(
                    "Permanent needs a claim you would defend — write the one sentence first."
                        .to_string(),
                );
            }
            if !(has_relations(meta) || has_wikilink(body) || evidence.contexts > 0) {
                return Err(
                    "Permanent needs at least one relation to the web — add a typed relation first."
                        .to_string(),
                );
            }
            Ok(())
        }
        "evergreen" => {
            if !evidence.returns_passed {
                return Err(
                    "Evergreen needs one spaced Return pass — run a claim return in Practice first."
                        .to_string(),
                );
            }
            if !(evidence.contexts >= 2 || extra_nonempty(meta, "reuse")) {
                return Err(
                    "Evergreen needs reuse in two contexts — link it from another note first."
                        .to_string(),
                );
            }
            Ok(())
        }
        _ => Err(format!("unknown note state: {to}")),
    }
}

/// Read the `relations` frontmatter map into `(kind, target)` pairs.
pub fn relations_from_extra(extra: &BTreeMap<String, JsonValue>) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let Some(JsonValue::Object(map)) = extra.get("relations") else {
        return out;
    };
    for (kind, value) in map {
        let kind = kind.trim();
        if kind.is_empty() {
            continue;
        }
        match value {
            JsonValue::String(s) => {
                let t = s.trim();
                if !t.is_empty() {
                    out.push((kind.to_string(), t.to_string()));
                }
            }
            JsonValue::Array(items) => {
                for item in items {
                    if let Some(s) = item.as_str() {
                        let t = s.trim();
                        if !t.is_empty() {
                            out.push((kind.to_string(), t.to_string()));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Render `(kind, target)` pairs as the frontmatter `relations` map
/// (`kind → [target, ...]`, deduplicated, order preserved).
pub fn relations_to_json(relations: &[(String, String)]) -> JsonValue {
    let mut map: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (kind, target) in relations {
        let kind = kind.trim();
        let target = target.trim();
        if kind.is_empty() || target.is_empty() {
            continue;
        }
        let list = map.entry(kind.to_string()).or_default();
        if !list.iter().any(|t| t == target) {
            list.push(target.to_string());
        }
    }
    let mut obj = serde_json::Map::new();
    for (kind, targets) in map {
        obj.insert(kind, json!(targets));
    }
    JsonValue::Object(obj)
}
