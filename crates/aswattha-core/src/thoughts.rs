//! W63 — thoughts first-class.
//!
//! Three operations on top of the note document:
//! * **sections** — named, ordered parts of a stream that thoughts group into;
//! * **the thought library** — every thought (block) across every stream with
//!   its stream, kind, section, tags, date and its links;
//! * **transcending** — a thought promoted into a stream of its own, several
//!   thoughts synthesised into one, or a thought folded into another stream,
//!   with the link back to the origin thought kept as a wiki-link.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::doc::NoteDoc;
use crate::error::{AswatthaError, Result};
use crate::history;
use crate::markdown::extract_references;
use crate::model::*;
use crate::projector::block_depth;
use crate::reference::Anchor;
use crate::tree::{effective_parent, BlockTreeView};
use crate::ulid::{new_prefixed, now_ms};
use crate::vault::{resolve_block_id, Vault};

// ----- wire types ---------------------------------------------------------

/// One link a thought carries: a block thread inside its stream, or a
/// wiki-link out to another stream / thought.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThoughtLinkView {
    /// `link` for a block thread (with `label` holding the relation verb),
    /// `mention` for a wiki-link in the text.
    pub kind: String,
    /// `out` or `in`.
    pub direction: String,
    /// Display label: the relation verb or the raw wiki-link.
    pub label: String,
    /// Target stream title (or block text preview for in-stream threads).
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_block_id: Option<String>,
}

/// One thought in the library: a block seen across the whole vault.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThoughtEntry {
    pub id: String,
    pub note_id: String,
    pub stream_title: String,
    pub stream_path: String,
    pub text: String,
    pub kind: BlockKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub words: usize,
    #[serde(default)]
    pub links: Vec<ThoughtLinkView>,
    #[serde(default)]
    pub backlinks: Vec<ThoughtLinkView>,
}

/// A stream/block that references a thought (its "appears in" list).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThoughtRef {
    pub block_id: String,
    pub from_note_id: String,
    pub from_note_title: String,
    pub from_block_id: String,
    pub from_text: String,
    pub raw: String,
}

// ----- helpers ------------------------------------------------------------

fn wikilinks_in(text: &str) -> Vec<crate::reference::Reference> {
    extract_references(text)
}

fn truncate(text: &str, max: usize) -> String {
    let clean: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= max {
        return clean;
    }
    let cut: String = clean.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

/// A short title from a thought's own words (first few words, title-cased
/// only in its first letter).
fn title_from(text: &str) -> String {
    let stripped: String = text
        .replace("**", "")
        .replace("__", "")
        .replace('`', "")
        .replace("[[", "")
        .replace("]]", "");
    let clean: String = stripped
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let clean = clean.trim_matches(|c: char| !c.is_alphanumeric());
    let mut out = String::new();
    for w in clean.split_whitespace().take(6) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(w);
    }
    let out = out.trim_end_matches(|c: char| c == ',' || c == ';' || c == ':' || c == '.');
    if out.is_empty() {
        "Untitled stream".to_string()
    } else {
        let mut chars = out.chars();
        match chars.next() {
            Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
            None => out.to_string(),
        }
    }
}

/// The ids of `root` (inclusive) plus every descendant, in order.
fn subtree_ids(order: &[String], blocks: &BTreeMap<String, BlockMeta>, root: &str) -> Vec<String> {
    let placed: HashSet<String> = order.iter().cloned().collect();
    let mut out = Vec::new();
    for id in order {
        let mut cur = id.clone();
        let mut depth = 0;
        loop {
            if cur == root {
                out.push(id.clone());
                break;
            }
            if depth > 64 {
                break;
            }
            match effective_parent(blocks, &placed, &cur) {
                Some(p) => cur = p,
                None => break,
            }
            depth += 1;
        }
    }
    out
}

/// Re-seed sibling order keys so the tree view follows the given order:
/// roots are keyed by their position in the stream (children keep their keys,
/// they are ordered relative to their own parent).
fn reseed_root_order_keys(doc: &NoteDoc, order: &[String]) -> Result<()> {
    let blocks = doc.blocks();
    let placed: HashSet<String> = order.iter().cloned().collect();
    let now = now_ms();
    let mut n = 0usize;
    for id in order {
        let Some(meta) = blocks.get(id) else {
            continue;
        };
        if effective_parent(&blocks, &placed, id).is_some() {
            continue;
        }
        let mut meta = meta.clone();
        if meta.order_key == format!("{:06}", n + 1) {
            n += 1;
            continue;
        }
        meta.order_key = format!("{:06}", n + 1);
        meta.updated_at = now;
        doc.put_block_meta(&meta)?;
        n += 1;
    }
    Ok(())
}

/// The root ancestor of a block (itself when it is a root).
fn root_ancestor(order: &[String], blocks: &BTreeMap<String, BlockMeta>, id: &str) -> String {
    let placed: HashSet<String> = order.iter().cloned().collect();
    let mut cur = id.to_string();
    let mut depth = 0;
    while let Some(parent) = effective_parent(blocks, &placed, &cur) {
        cur = parent;
        depth += 1;
        if depth > 64 {
            break;
        }
    }
    cur
}

impl Vault {
    // ----- sections ------------------------------------------------------

    /// Create a section from a selection of thoughts: they become top-level
    /// thoughts of the stream, moved together where the first of them sat.
    pub fn section_create(
        &mut self,
        note_query: &str,
        name: Option<&str>,
        summary: Option<&str>,
        block_ids: &[String],
    ) -> Result<BlockTreeView> {
        let note_id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&note_id)?;
        let blocks = doc.blocks();
        let order = doc.order();
        let now = now_ms();
        let mut ids: Vec<String> = Vec::new();
        for q in block_ids {
            let id = resolve_block_id(&doc, q)?;
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        let auto_name = ids
            .first()
            .and_then(|id| {
                let meta = blocks.get(id)?;
                let text = doc.take_text(&meta.default_take).unwrap_or_default();
                Some(title_from(&text))
            })
            .unwrap_or_else(|| "Section".to_string());
        let name = name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or(auto_name);
        let section = SectionMeta {
            id: new_prefixed("sec_"),
            name,
            summary: summary
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            created_at: now,
            updated_at: now,
        };
        doc.put_section(&section)?;

        // Every selected thought becomes a top-level thought of the section.
        let mut moving: Vec<String> = Vec::new();
        for id in &ids {
            if let Some(mut meta) = blocks.get(id).cloned() {
                meta.parent = None;
                meta.section = Some(section.id.clone());
                meta.updated_at = now;
                doc.put_block_meta(&meta)?;
            }
            for sub in subtree_ids(&order, &blocks, id) {
                if !moving.contains(&sub) {
                    moving.push(sub);
                }
            }
        }
        // Keep the selection's order, but drop the moved run where the first
        // selected thought sat.
        let fresh_order = doc.order();
        let moved: HashSet<String> = moving.iter().cloned().collect();
        let run: Vec<String> = fresh_order
            .iter()
            .filter(|id| moved.contains(*id))
            .cloned()
            .collect();
        let anchor_index = fresh_order
            .iter()
            .position(|id| moved.contains(id))
            .unwrap_or(fresh_order.len());
        let rest: Vec<String> = fresh_order
            .iter()
            .filter(|id| !moved.contains(*id))
            .cloned()
            .collect();
        let removed_before = fresh_order[..anchor_index]
            .iter()
            .filter(|id| moved.contains(*id))
            .count();
        let insert_at = anchor_index.saturating_sub(removed_before).min(rest.len());
        let mut next_order = rest;
        for (i, id) in run.iter().enumerate() {
            next_order.insert(insert_at + i, id.clone());
        }
        doc.set_order(&next_order)?;
        reseed_root_order_keys(&doc, &next_order)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.tree(&note_id)
    }

    /// Rename a section and/or set its summary.
    pub fn section_rename(
        &mut self,
        note_query: &str,
        section_id: &str,
        name: Option<&str>,
        summary: Option<&str>,
    ) -> Result<BlockTreeView> {
        let note_id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&note_id)?;
        let now = now_ms();
        let mut section = doc
            .sections()
            .into_iter()
            .find(|s| s.id == section_id)
            .ok_or_else(|| AswatthaError::Other(format!("section not found: {section_id}")))?;
        if let Some(n) = name {
            let n = n.trim();
            if !n.is_empty() {
                section.name = n.to_string();
            }
        }
        if let Some(s) = summary {
            let s = s.trim();
            section.summary = if s.is_empty() {
                None
            } else {
                Some(s.to_string())
            };
        }
        section.updated_at = now;
        doc.put_section(&section)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.tree(&note_id)
    }

    /// Remove a section; its thoughts stay, simply ungrouped.
    pub fn section_delete(&mut self, note_query: &str, section_id: &str) -> Result<BlockTreeView> {
        let note_id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&note_id)?;
        let now = now_ms();
        for meta in doc.blocks().values() {
            if meta.section.as_deref() == Some(section_id) {
                let mut meta = meta.clone();
                meta.section = None;
                doc.put_block_meta(&meta)?;
            }
        }
        doc.remove_section(section_id)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.tree(&note_id)
    }

    /// Move a thought into a section (or out of every section with `None`).
    /// The thought becomes a top-level thought of the target section and
    /// lands at the end of that section's part of the stream.
    pub fn section_assign(
        &mut self,
        note_query: &str,
        block_query: &str,
        section_id: Option<&str>,
    ) -> Result<BlockTreeView> {
        let note_id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&note_id)?;
        let blocks = doc.blocks();
        let order = doc.order();
        let now = now_ms();
        let block_id = resolve_block_id(&doc, block_query)?;
        let section_id = section_id.map(|s| s.trim()).filter(|s| !s.is_empty());
        if let Some(sec) = section_id {
            if !doc.sections().iter().any(|s| s.id == sec) {
                return Err(AswatthaError::Other(format!("section not found: {sec}")));
            }
        }
        let mut meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_id.clone()))?;
        meta.section = section_id.map(|s| s.to_string());
        meta.parent = None;
        meta.updated_at = now;
        doc.put_block_meta(&meta)?;

        let moving: Vec<String> = subtree_ids(&order, &blocks, &block_id);
        let moved: HashSet<String> = moving.iter().cloned().collect();
        let run: Vec<String> = order
            .iter()
            .filter(|id| moved.contains(*id))
            .cloned()
            .collect();
        let rest: Vec<String> = order
            .iter()
            .filter(|id| !moved.contains(*id))
            .cloned()
            .collect();

        let insert_at = match section_id {
            None => rest.len(),
            Some(sec) => {
                // The last placed block whose root thought lives in `sec`.
                let mut last = None;
                for (i, id) in rest.iter().enumerate() {
                    let root = root_ancestor(&rest, &blocks, id);
                    let root_sec = blocks.get(&root).and_then(|m| m.section.as_deref());
                    if root_sec == Some(sec) {
                        last = Some(i);
                    }
                }
                match last {
                    Some(i) => i + 1,
                    None => {
                        // No thought in that section yet: use the section's
                        // place in the section order, after any section that
                        // came before it.
                        let sections = doc.sections();
                        let pos = sections.iter().position(|s| s.id == sec).unwrap_or(0);
                        let mut at = rest.len();
                        for (i, id) in rest.iter().enumerate() {
                            let root = root_ancestor(&rest, &blocks, id);
                            if let Some(rs) = blocks.get(&root).and_then(|m| m.section.as_deref()) {
                                if sections.iter().position(|s| s.id == rs).unwrap_or(usize::MAX)
                                    > pos
                                {
                                    at = i;
                                    break;
                                }
                            }
                        }
                        at
                    }
                }
            }
        };
        let mut next_order = rest;
        for (i, id) in run.iter().enumerate() {
            next_order.insert((insert_at + i).min(next_order.len()), id.clone());
        }
        doc.set_order(&next_order)?;
        reseed_root_order_keys(&doc, &next_order)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.tree(&note_id)
    }

    // ----- the thought library -------------------------------------------

    /// Every thought in the vault: text, stream, kind, section, tags, date,
    /// and its links.
    pub fn thought_library(&mut self) -> Result<Vec<ThoughtEntry>> {
        let summaries = self.list_notes()?;
        let by_title: HashMap<String, (String, String)> = summaries
            .iter()
            .map(|n| (n.title.to_lowercase(), (n.id.clone(), n.title.clone())))
            .collect();
        let mut entries: Vec<ThoughtEntry> = Vec::new();
        for summary in &summaries {
            let doc = match self.load_doc(&summary.id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let blocks = doc.blocks();
            let order = doc.order();
            let choices = doc.choices();
            let sections: BTreeMap<String, SectionMeta> = doc
                .sections()
                .into_iter()
                .map(|s| (s.id.clone(), s))
                .collect();
            let mut texts: HashMap<String, String> = HashMap::new();
            for id in &order {
                if let Some(meta) = blocks.get(id) {
                    let chosen = history::chosen_take(&blocks, &choices, id)
                        .unwrap_or_else(|| meta.default_take.clone());
                    let text = doc.take_text(&chosen).unwrap_or_default();
                    texts.insert(id.clone(), text);
                }
            }
            let mut edges: Vec<BlockLinkView> = Vec::new();
            let placed: HashSet<String> = order.iter().cloned().collect();
            edges.extend(crate::links::block_link_views(&doc.edges(), &placed));
            for id in &order {
                let Some(meta) = blocks.get(id) else {
                    continue;
                };
                let text = texts.get(id).cloned().unwrap_or_default();
                let mut links: Vec<ThoughtLinkView> = Vec::new();
                let mut backlinks: Vec<ThoughtLinkView> = Vec::new();
                for e in &edges {
                    if e.from == *id {
                        let target_text = texts.get(&e.to).cloned().unwrap_or_default();
                        links.push(ThoughtLinkView {
                            kind: "link".into(),
                            direction: "out".into(),
                            label: e.kind.as_str().to_string(),
                            target: truncate(&target_text, 90),
                            target_note_id: Some(summary.id.clone()),
                            target_block_id: Some(e.to.clone()),
                        });
                    } else if e.to == *id {
                        let source_text = texts.get(&e.from).cloned().unwrap_or_default();
                        backlinks.push(ThoughtLinkView {
                            kind: "link".into(),
                            direction: "in".into(),
                            label: e.kind.as_str().to_string(),
                            target: truncate(&source_text, 90),
                            target_note_id: Some(summary.id.clone()),
                            target_block_id: Some(e.from.clone()),
                        });
                    }
                }
                for r in wikilinks_in(&text) {
                    let note_hit = if r.target.is_empty() {
                        Some((summary.id.clone(), summary.title.clone()))
                    } else {
                        by_title.get(&r.target.to_lowercase()).cloned()
                    };
                    links.push(ThoughtLinkView {
                        kind: "mention".into(),
                        direction: "out".into(),
                        label: r.raw.clone(),
                        target: note_hit
                            .as_ref()
                            .map(|(_, t)| t.clone())
                            .unwrap_or_else(|| r.target.clone()),
                        target_note_id: note_hit.as_ref().map(|(i, _)| i.clone()),
                        target_block_id: r.anchor.as_ref().and_then(|a| a.block()).map(|b| b.to_string()),
                    });
                }
                entries.push(ThoughtEntry {
                    id: id.clone(),
                    note_id: summary.id.clone(),
                    stream_title: summary.title.clone(),
                    stream_path: summary.path.clone(),
                    text,
                    kind: meta.kind,
                    section_id: meta.section.clone(),
                    section: meta
                        .section
                        .as_ref()
                        .and_then(|s| sections.get(s))
                        .map(|s| s.name.clone()),
                    tags: summary.tags.clone(),
                    created_ms: meta.created_at,
                    updated_ms: meta.updated_at,
                    words: texts
                        .get(id)
                        .map(|t| t.split_whitespace().count())
                        .unwrap_or(0),
                    links,
                    backlinks,
                });
            }
        }
        entries.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms).then_with(|| a.id.cmp(&b.id)));
        Ok(entries)
    }

    /// Streams and thoughts that reference a thought (wiki-links anchored to
    /// its block id, from anywhere in the vault).
    pub fn thought_refs(&mut self, note_query: &str) -> Result<Vec<ThoughtRef>> {
        let note_id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&note_id)?;
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let mut ids: HashSet<String> = order.iter().cloned().collect();
        let targets: HashMap<String, String> = order
            .iter()
            .filter_map(|id| {
                let meta = blocks.get(id)?;
                let chosen = history::chosen_take(&blocks, &choices, id)
                    .unwrap_or_else(|| meta.default_take.clone());
                Some((id.clone(), doc.take_text(&chosen).unwrap_or_default()))
            })
            .collect();
        ids.extend(targets.keys().cloned());
        let summaries = self.list_notes()?;
        let mut out: Vec<ThoughtRef> = Vec::new();
        for summary in &summaries {
            let d = match self.load_doc(&summary.id) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let b = d.blocks();
            let c = d.choices();
            for bid in d.order() {
                let Some(meta) = b.get(&bid) else {
                    continue;
                };
                let chosen = history::chosen_take(&b, &c, &bid).unwrap_or_else(|| meta.default_take.clone());
                let text = d.take_text(&chosen).unwrap_or_default();
                for r in wikilinks_in(&text) {
                    let Some(anchor) = r.anchor.as_ref().and_then(|a| a.block()) else {
                        continue;
                    };
                    let anchor = anchor.trim_start_matches('^');
                    let matches = ids.contains(anchor)
                        || ids.iter().any(|id| id.ends_with(anchor) && anchor.len() >= 4);
                    if !matches {
                        continue;
                    }
                    // Resolve the short anchor to the real block id.
                    let block_id = if targets.contains_key(anchor) {
                        anchor.to_string()
                    } else {
                        order
                            .iter()
                            .find(|id| id.ends_with(anchor))
                            .cloned()
                            .unwrap_or_else(|| anchor.to_string())
                    };
                    if summary.id == note_id && bid == block_id {
                        continue;
                    }
                    out.push(ThoughtRef {
                        block_id,
                        from_note_id: summary.id.clone(),
                        from_note_title: summary.title.clone(),
                        from_block_id: bid.clone(),
                        from_text: text.clone(),
                        raw: r.raw.clone(),
                    });
                }
            }
        }
        Ok(out)
    }

    // ----- transcending a thought ----------------------------------------

    /// A thought deserves its own stream: create a stream named after it that
    /// carries the thought and a branch back to where it grew from.
    pub fn promote_thought(
        &mut self,
        note_query: &str,
        block_query: &str,
        title: Option<&str>,
    ) -> Result<NoteSummary> {
        let note_id = self.resolve_note_id(note_query)?;
        let source = self.load_doc(&note_id)?;
        let meta_summary = source.meta()?;
        let blocks = source.blocks();
        let choices = source.choices();
        let block_id = resolve_block_id(&source, block_query)?;
        let meta = blocks
            .get(&block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_id.clone()))?;
        let chosen = history::chosen_take(&blocks, &choices, &block_id)
            .unwrap_or_else(|| meta.default_take.clone());
        let text = source.take_text(&chosen).unwrap_or_default();
        let title = title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| title_from(&text));
        let body = format!(
            "{text}\n\nGrew from [[{}#^{block_id}]]\n",
            meta_summary.title
        );
        let new = NewNote {
            title,
            body,
            note_type: Some("developing".into()),
            tags: meta_summary.tags.clone(),
            aliases: Vec::new(),
            extra: BTreeMap::new(),
            path: None,
        };
        self.create_note(new)
    }

    /// Pull several thoughts into one new stream drafted from them: each
    /// thought keeps its form and carries the link to where it came from.
    pub fn synthesize_thoughts(
        &mut self,
        note_query: &str,
        block_ids: &[String],
        title: Option<&str>,
    ) -> Result<NoteSummary> {
        let note_id = self.resolve_note_id(note_query)?;
        let source = self.load_doc(&note_id)?;
        let meta_summary = source.meta()?;
        let blocks = source.blocks();
        let choices = source.choices();
        let mut parts: Vec<String> = Vec::new();
        let mut first_text = String::new();
        for q in block_ids {
            let block_id = resolve_block_id(&source, q)?;
            let Some(meta) = blocks.get(&block_id) else {
                continue;
            };
            let chosen = history::chosen_take(&blocks, &choices, &block_id)
                .unwrap_or_else(|| meta.default_take.clone());
            let text = source.take_text(&chosen).unwrap_or_default();
            if first_text.is_empty() {
                first_text = text.clone();
            }
            parts.push(format!("{text}\n\nGrew from [[{}#^{block_id}]]", meta_summary.title));
        }
        if parts.is_empty() {
            return Err(AswatthaError::Other("no thoughts to synthesise".into()));
        }
        let title = title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| format!("Synthesis · {}", title_from(&first_text)));
        let body = format!("{}\n", parts.join("\n\n"));
        let new = NewNote {
            title,
            body,
            note_type: Some("developing".into()),
            tags: meta_summary.tags.clone(),
            aliases: Vec::new(),
            extra: BTreeMap::new(),
            path: None,
        };
        self.create_note(new)
    }

    /// Fold thoughts into another existing stream: they are appended at its
    /// end, each with the link back to the thought it came from.
    pub fn promote_into(
        &mut self,
        note_query: &str,
        block_ids: &[String],
        into_query: &str,
    ) -> Result<NoteSummary> {
        let note_id = self.resolve_note_id(note_query)?;
        let source = self.load_doc(&note_id)?;
        let meta_summary = source.meta()?;
        let blocks = source.blocks();
        let choices = source.choices();
        let target_id = self.resolve_note_id(into_query)?;
        if target_id == note_id {
            return Err(AswatthaError::Other(
                "a thought cannot be promoted into its own stream".into(),
            ));
        }
        let target = self.load_doc(&target_id)?;
        let now = now_ms();
        let mut added = 0usize;
        for q in block_ids {
            let block_id = resolve_block_id(&source, q)?;
            let Some(meta) = blocks.get(&block_id) else {
                continue;
            };
            let chosen = history::chosen_take(&blocks, &choices, &block_id)
                .unwrap_or_else(|| meta.default_take.clone());
            let text = source.take_text(&chosen).unwrap_or_default();
            let origin = format!("Grew from [[{}#^{block_id}]]", meta_summary.title);
            for line in [text, origin] {
                let (m, _take) = target.create_block(&line, now)?;
                let len = target.order().len();
                target.insert_order_at(len, &m.id)?;
                added += 1;
            }
        }
        if added == 0 {
            return Err(AswatthaError::Other("no thoughts to promote".into()));
        }
        target.touch(now)?;
        target.commit();
        self.save_doc(&target)?;
        self.project_doc_checked(&target)?;
        self.index_doc(&target)?;
        let meta = target.meta()?;
        let count = target.order().len();
        Ok(NoteSummary::from_meta(&meta, count))
    }
}

/// Depth helper re-exported for the app layer's summarising.
pub fn thought_depth(doc: &NoteDoc, block_id: &str) -> usize {
    block_depth(&doc.blocks(), block_id)
}

#[allow(dead_code)]
fn unused_anchor_guard(a: Option<&Anchor>) -> bool {
    a.is_some()
}
