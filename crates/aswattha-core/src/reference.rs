//! Shared link / embed target model.
//!
//! Both links (`[[note]]`, `[[note#heading]]`, `[[note#^blockid]]`) and
//! embeds (`![[note]]`, `![[note#heading]]`, `![[note#^blockid]]`,
//! `![[blockid]]`) parse into the same [`Reference`] and resolve through the
//! same resolver, so anchors work identically for links and transclusions.

use serde::{Deserialize, Serialize};

use crate::markdown::slugify;
use crate::tokenize::Token;

/// Where inside a note a reference points.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum Anchor {
    Heading(String),
    Block(String),
}

impl Anchor {
    /// The `#...` suffix used in wiki-link syntax.
    pub fn suffix(&self) -> String {
        match self {
            Anchor::Heading(h) => format!("#{h}"),
            Anchor::Block(b) => format!("#^{b}"),
        }
    }

    /// Stable key stored in the link index.
    pub fn key(&self) -> String {
        match self {
            Anchor::Heading(h) => format!("heading:{}", h.trim()),
            Anchor::Block(b) => format!("block:{}", b.trim()),
        }
    }

    pub fn parse_key(key: &str) -> Option<Anchor> {
        key.strip_prefix("heading:")
            .map(|h| Anchor::Heading(h.to_string()))
            .or_else(|| key.strip_prefix("block:").map(|b| Anchor::Block(b.to_string())))
    }

    pub fn heading(&self) -> Option<&str> {
        match self {
            Anchor::Heading(h) => Some(h),
            Anchor::Block(_) => None,
        }
    }

    pub fn block(&self) -> Option<&str> {
        match self {
            Anchor::Block(b) => Some(b),
            Anchor::Heading(_) => None,
        }
    }
}

/// A parsed wiki-link or embed target.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reference {
    /// Inner text exactly as written (without `[[ ]]` or `!`).
    pub raw: String,
    /// Note target; empty for self-anchors (`[[#Heading]]`, `[[#^blk]]`) and
    /// block-only targets (`![[blk_...]]`).
    pub target: String,
    pub anchor: Option<Anchor>,
    pub label: Option<String>,
    pub embed: bool,
}

impl Reference {
    /// Parse the inner text of a wiki-link/embed (between `[[` and `]]`).
    pub fn parse(inner: &str, embed: bool) -> Option<Reference> {
        let raw = inner.trim().to_string();
        if raw.is_empty() {
            return None;
        }
        let (target_part, label) = match raw.split_once('|') {
            Some((t, l)) => {
                let l = l.trim();
                (t.trim(), if l.is_empty() { None } else { Some(l.to_string()) })
            }
            None => (raw.as_str(), None),
        };
        let (note_part, anchor_part) = match target_part.split_once('#') {
            Some((n, a)) => (n.trim(), Some(a.trim())),
            None => (target_part.trim(), None),
        };
        let mut target = note_part.to_string();
        let mut anchor = match anchor_part {
            Some(a) if !a.is_empty() => {
                if let Some(rest) = a.strip_prefix('^') {
                    let rest = rest.trim();
                    if rest.is_empty() {
                        None
                    } else {
                        Some(Anchor::Block(rest.to_string()))
                    }
                } else if a.starts_with("blk_") {
                    Some(Anchor::Block(a.to_string()))
                } else {
                    let heading = a.trim_end_matches('#').trim();
                    if heading.is_empty() {
                        None
                    } else {
                        Some(Anchor::Heading(heading.to_string()))
                    }
                }
            }
            _ => None,
        };
        // `![[blk_...]]` / `[[blk_...]]`: a bare block id addresses the block
        // wherever it lives (block ids are vault-unique ULIDs).
        if anchor.is_none() && target.starts_with("blk_") {
            anchor = Some(Anchor::Block(target.clone()));
            target = String::new();
        }
        if target.is_empty() && anchor.is_none() {
            return None;
        }
        Some(Reference {
            raw,
            target,
            anchor,
            label,
            embed,
        })
    }

    /// Parse either full syntax (`![[...]]` / `[[...]]`) or inner text.
    pub fn parse_syntax(input: &str) -> Option<Reference> {
        let s = input.trim();
        if let Some(inner) = s.strip_prefix("![[").and_then(|x| x.strip_suffix("]]")) {
            return Reference::parse(inner, true);
        }
        if let Some(inner) = s.strip_prefix("[[").and_then(|x| x.strip_suffix("]]")) {
            return Reference::parse(inner, false);
        }
        Reference::parse(s, false)
    }

    /// Canonical wiki-link/embed syntax for this reference.
    pub fn syntax(&self) -> String {
        let mut inner = self.target.clone();
        if let Some(a) = &self.anchor {
            inner.push_str(&a.suffix());
        }
        if let Some(l) = &self.label {
            inner.push('|');
            inner.push_str(l);
        }
        format!("{}[[{}]]", if self.embed { "!" } else { "" }, inner)
    }

    /// Kind string recorded in the link index / graph.
    pub fn link_kind(&self) -> &'static str {
        if self.embed {
            match &self.anchor {
                Some(Anchor::Block(_)) => "transclude",
                _ => "embed",
            }
        } else {
            "link"
        }
    }

    /// Key used for the link index primary key (target + anchor).
    pub fn index_key(&self, self_note_id: &str) -> String {
        let target = if self.target.is_empty() {
            self_note_id
        } else {
            &self.target
        };
        let mut key = target.to_lowercase();
        if let Some(a) = &self.anchor {
            key.push('#');
            key.push_str(&a.key().to_lowercase());
        }
        key
    }

    /// Target stored in the link row: the note part, or the self note id for
    /// self-anchors, or the block id for block-only targets.
    pub fn index_target(&self, self_note_id: &str) -> String {
        if self.target.is_empty() {
            match &self.anchor {
                Some(Anchor::Block(b)) => b.clone(),
                _ => self_note_id.to_string(),
            }
        } else {
            self.target.clone()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReferenceStatus {
    Resolved,
    NoteNotFound,
    BlockNotFound,
    HeadingNotFound,
}

impl ReferenceStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            ReferenceStatus::Resolved => "resolved",
            ReferenceStatus::NoteNotFound => "note_not_found",
            ReferenceStatus::BlockNotFound => "block_not_found",
            ReferenceStatus::HeadingNotFound => "heading_not_found",
        }
    }
}

/// A reference resolved against the vault.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedReference {
    pub reference: Reference,
    pub note_id: Option<String>,
    pub note_title: Option<String>,
    pub note_path: Option<String>,
    /// Primary block addressed (block anchor, or the heading block).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    /// Every block addressed: one for a block anchor, the heading block plus
    /// its subtree for a heading anchor, all placed blocks for a whole note.
    #[serde(default)]
    pub block_ids: Vec<String>,
    pub status: ReferenceStatus,
}

/// A live transclusion expanded from an embed reference in a host block.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EmbedBlock {
    pub block_id: String,
    pub text: String,
    pub tokens: Vec<Token>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EmbedView {
    /// Block in the host note that contains the embed syntax.
    pub host_block_id: String,
    /// The embed syntax as written, e.g. `![[Alpha#^blk_...]]`.
    pub raw: String,
    pub reference: Reference,
    pub status: ReferenceStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_note_title: Option<String>,
    #[serde(default)]
    pub blocks: Vec<EmbedBlock>,
    #[serde(default)]
    pub content: String,
    /// Tokens of the embedded blocks plus nested embeds.
    #[serde(default)]
    pub tokens: Vec<Token>,
    #[serde(default)]
    pub children: Vec<EmbedView>,
    /// True when this embed closes a transclusion cycle.
    #[serde(default)]
    pub cycle: bool,
}

/// Who embeds a note (reverse transclusion lookup).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Embedder {
    pub from_id: String,
    pub from_title: String,
    pub from_path: String,
    pub kind: String,
    pub target_raw: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Anchor>,
    pub count: usize,
}

/// One autocomplete suggestion for a link/embed target.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LinkSuggestion {
    /// Text to insert inside `[[ ]]` (without brackets).
    pub target: String,
    /// `note`, `heading`, or `block`.
    pub kind: String,
    pub note_id: String,
    pub note_title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    #[serde(default)]
    pub preview: String,
}

/// If a block starts with an ATX heading, return its heading text.
pub fn block_heading(text: &str) -> Option<String> {
    let line = text.lines().next()?.trim_start();
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &line[hashes..];
    if !(rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t')) {
        return None;
    }
    let title = rest.trim().trim_end_matches('#').trim();
    if title.is_empty() {
        None
    } else {
        Some(title.to_string())
    }
}

pub fn normalize_heading(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Whether a block's heading text matches the query (case/space-insensitive,
/// with a slug fallback).
pub fn heading_matches(block_text: &str, query: &str) -> bool {
    let Some(h) = block_heading(block_text) else {
        return false;
    };
    let q = normalize_heading(query);
    normalize_heading(&h) == q || slugify(&h) == slugify(query)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_notes_headings_blocks_labels_and_embeds() {
        let r = Reference::parse("Alpha", false).unwrap();
        assert_eq!(r.target, "Alpha");
        assert!(r.anchor.is_none());
        assert_eq!(r.link_kind(), "link");

        let r = Reference::parse("Alpha#Section One", false).unwrap();
        assert_eq!(r.target, "Alpha");
        assert_eq!(r.anchor, Some(Anchor::Heading("Section One".into())));
        assert_eq!(r.syntax(), "[[Alpha#Section One]]");

        let r = Reference::parse("Alpha#^blk_01ABC", false).unwrap();
        assert_eq!(r.anchor, Some(Anchor::Block("blk_01ABC".into())));
        assert_eq!(r.link_kind(), "link");

        let r = Reference::parse("Alpha#blk_01ABC", true).unwrap();
        assert_eq!(r.anchor, Some(Anchor::Block("blk_01ABC".into())));
        assert_eq!(r.link_kind(), "transclude");
        assert_eq!(r.syntax(), "![[Alpha#^blk_01ABC]]");

        let r = Reference::parse("Alpha|the one", false).unwrap();
        assert_eq!(r.label.as_deref(), Some("the one"));

        let r = Reference::parse("Alpha#Part|see part", true).unwrap();
        assert_eq!(r.link_kind(), "embed");
        assert_eq!(r.syntax(), "![[Alpha#Part|see part]]");

        // Self anchors.
        let r = Reference::parse("#Heading", false).unwrap();
        assert_eq!(r.target, "");
        assert_eq!(r.anchor, Some(Anchor::Heading("Heading".into())));
        let r = Reference::parse("#^blk_9", true).unwrap();
        assert_eq!(r.target, "");
        assert_eq!(r.anchor, Some(Anchor::Block("blk_9".into())));
        assert_eq!(r.link_kind(), "transclude");

        // Bare block id.
        let r = Reference::parse("blk_01XYZ", true).unwrap();
        assert_eq!(r.target, "");
        assert_eq!(r.anchor, Some(Anchor::Block("blk_01XYZ".into())));
        assert_eq!(r.syntax(), "![[#^blk_01XYZ]]");

        assert!(Reference::parse("", false).is_none());
        assert!(Reference::parse("   ", false).is_none());
        assert!(Reference::parse("#", false).is_none());
    }

    #[test]
    fn parse_syntax_and_index_helpers() {
        let r = Reference::parse_syntax("![[Alpha#^blk_1|hi]]").unwrap();
        assert!(r.embed);
        assert_eq!(r.target, "Alpha");
        assert_eq!(r.index_target("SELF"), "Alpha");
        assert_eq!(r.index_key("SELF"), "alpha#block:blk_1");

        let r = Reference::parse_syntax("[[#Heading]]").unwrap();
        assert_eq!(r.index_target("SELF"), "SELF");
        assert_eq!(r.index_key("SELF"), "self#heading:heading");

        let r = Reference::parse_syntax("![[blk_9]]").unwrap();
        assert_eq!(r.index_target("SELF"), "blk_9");
        assert_eq!(r.link_kind(), "transclude");
    }

    #[test]
    fn heading_helpers() {
        assert_eq!(block_heading("# Title\nbody"), Some("Title".into()));
        assert_eq!(block_heading("## Sub ##"), Some("Sub".into()));
        assert_eq!(block_heading("plain text"), None);
        assert_eq!(block_heading("#hashtag"), None);
        assert!(heading_matches("# Section One", "section  one"));
        assert!(heading_matches("# Section One", "section-one"));
        assert!(!heading_matches("not a heading", "Section One"));
    }

    #[test]
    fn anchor_keys_roundtrip() {
        for a in [
            Anchor::Heading("A B".into()),
            Anchor::Block("blk_1".into()),
        ] {
            assert_eq!(Anchor::parse_key(&a.key()), Some(a.clone()));
        }
        assert_eq!(Anchor::parse_key("nope"), None);
    }
}
