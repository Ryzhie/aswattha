//! The sentence-block tree: parent/children structure, fractional sibling
//! order, branching operations, sentence splitting, fold state (view only),
//! inline mark operations, and token access.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::doc::NoteDoc;
use crate::error::{AswatthaError, Result};
use crate::fractional::key_between;
use crate::history;
use crate::index::TokenRow;
use crate::marks::{self, MarkKind, MarkSpan};
use crate::model::*;
use crate::projector;
use crate::sentences::split_sentences as split_text_sentences;
use crate::tokenize::Token;
use crate::ulid::now_ms;
use crate::vault::{resolve_block_id, Vault};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockTreeNode {
    pub block: BlockView,
    pub folded: bool,
    #[serde(default)]
    pub children: Vec<BlockTreeNode>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockTreeView {
    pub note_id: String,
    pub title: String,
    #[serde(default)]
    pub roots: Vec<BlockTreeNode>,
    /// Folded block ids (view state, not content).
    #[serde(default)]
    pub folded: Vec<String>,
    /// Named sections of the stream, in the order they first appear.
    #[serde(default)]
    pub sections: Vec<SectionView>,
    /// The logical skeleton the flow engine reads from the stream (W59).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skeleton: Option<BlockTreeFlow>,
}

/// A stream section as the viewer sees it: name, optional summary, and how
/// many top-level thoughts it groups.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectionView {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default)]
    pub count: usize,
}

/// The quiet structure summary a note carries: what shape the writing has.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockTreeFlow {
    pub structure: String,
    pub confidence: f32,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockTokens {
    pub block_id: String,
    pub take_id: String,
    pub tokens: Vec<Token>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockMarks {
    pub block_id: String,
    pub take_id: String,
    pub marks: Vec<MarkSpan>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WordUsage {
    pub note_id: String,
    pub block_id: String,
    pub embedded: bool,
    pub count: usize,
}

// ----- tree helpers -----------------------------------------------------

/// Resolve a block's effective parent (None when root, unplaced, or cyclic).
pub(crate) fn effective_parent(
    blocks: &BTreeMap<String, BlockMeta>,
    placed: &HashSet<String>,
    id: &str,
) -> Option<String> {
    let meta = blocks.get(id)?;
    let p = meta.parent.as_ref()?;
    if p == id || !placed.contains(p) || !blocks.contains_key(p) {
        return None;
    }
    // Verify no cycle up the chain.
    let mut seen: HashSet<&str> = HashSet::new();
    let mut cur = id;
    while let Some(m) = blocks.get(cur) {
        if !seen.insert(cur) {
            return None;
        }
        match &m.parent {
            Some(pp) if pp != cur && placed.contains(pp) && blocks.contains_key(pp) => {
                cur = pp.as_str();
            }
            _ => return Some(p.clone()),
        }
    }
    None
}

/// Siblings of `parent` (or roots when `parent` is `None`) in flat order.
pub(crate) fn siblings_of(
    order: &[String],
    blocks: &BTreeMap<String, BlockMeta>,
    parent: Option<&str>,
) -> Vec<String> {
    let placed: HashSet<String> = order.iter().cloned().collect();
    order
        .iter()
        .filter(|id| {
            effective_parent(blocks, &placed, id).as_deref() == parent
        })
        .cloned()
        .collect()
}

/// Keys of the siblings immediately before and after flat position `pos`.
pub(crate) fn neighbour_keys(
    siblings: &[String],
    order: &[String],
    blocks: &BTreeMap<String, BlockMeta>,
    pos: usize,
    exclude: Option<&str>,
) -> (Option<String>, Option<String>) {
    let pos_of = |id: &str| order.iter().position(|o| o == id);
    let mut prev: Option<String> = None;
    let mut next: Option<String> = None;
    for sib in siblings {
        if exclude == Some(sib.as_str()) {
            continue;
        }
        let Some(idx) = pos_of(sib) else {
            continue;
        };
        let key = blocks
            .get(sib)
            .map(|m| m.order_key.clone())
            .filter(|k| !k.is_empty());
        if idx < pos {
            if key.is_some() {
                prev = key;
            }
        } else if next.is_none() {
            next = key;
            break;
        }
    }
    (prev, next)
}

/// Derive parent ids from outline depths in flat order.
pub(crate) fn parents_from_depths(order: &[String], depths: &[usize]) -> Vec<Option<String>> {
    let mut out = Vec::with_capacity(order.len());
    let mut stack: Vec<(usize, String)> = Vec::new();
    for (id, &depth) in order.iter().zip(depths.iter()) {
        while let Some((d, _)) = stack.last() {
            if *d >= depth {
                stack.pop();
            } else {
                break;
            }
        }
        let parent = if depth > 0 {
            stack.last().map(|(_, p)| p.clone())
        } else {
            None
        };
        out.push(parent);
        stack.push((depth, id.clone()));
    }
    out
}

/// Assign fresh fractional keys to every sibling group in flat order.
pub(crate) fn reseed_order_keys(doc: &NoteDoc) -> Result<()> {
    let order = doc.order();
    let mut blocks = doc.blocks();
    let placed: HashSet<String> = order.iter().cloned().collect();
    let mut groups: BTreeMap<Option<String>, Vec<String>> = BTreeMap::new();
    for id in &order {
        let parent = effective_parent(&blocks, &placed, id);
        groups.entry(parent).or_default().push(id.clone());
    }
    for (_, ids) in groups {
        let mut prev: Option<String> = None;
        for id in ids {
            let key = key_between(prev.as_deref(), None);
            if let Some(meta) = blocks.get_mut(&id) {
                if meta.order_key != key {
                    meta.order_key = key.clone();
                    doc.put_block_meta(meta)?;
                }
            }
            prev = Some(key);
        }
    }
    Ok(())
}

/// Seed missing order keys (legacy documents) before a tree operation.
pub(crate) fn ensure_order_keys(doc: &NoteDoc) -> Result<()> {
    let order = doc.order();
    let blocks = doc.blocks();
    if order
        .iter()
        .any(|id| blocks.get(id).is_some_and(|m| m.order_key.is_empty()))
    {
        reseed_order_keys(doc)?;
    }
    Ok(())
}

/// Rewrite the flat `order` list as a pre-order traversal of the tree,
/// ordering siblings by `order_key` (ties broken by previous flat position).
pub(crate) fn rebuild_flat_order(doc: &NoteDoc) -> Result<()> {
    let order = doc.order();
    let blocks = doc.blocks();
    let placed: HashSet<String> = order.iter().cloned().collect();
    let pos_of: HashMap<String, usize> = order
        .iter()
        .enumerate()
        .map(|(i, id)| (id.clone(), i))
        .collect();
    let mut children: HashMap<Option<String>, Vec<String>> = HashMap::new();
    for id in &order {
        let parent = effective_parent(&blocks, &placed, id);
        children.entry(parent).or_default().push(id.clone());
    }
    for list in children.values_mut() {
        list.sort_by(|a, b| {
            let ka = blocks.get(a).map(|m| m.order_key.as_str()).unwrap_or("");
            let kb = blocks.get(b).map(|m| m.order_key.as_str()).unwrap_or("");
            ka.cmp(kb)
                .then_with(|| pos_of.get(a).cmp(&pos_of.get(b)))
        });
    }
    let mut out = Vec::with_capacity(order.len());
    let mut visited: HashSet<String> = HashSet::new();
    fn walk(
        parent: Option<&str>,
        children: &HashMap<Option<String>, Vec<String>>,
        visited: &mut HashSet<String>,
        out: &mut Vec<String>,
    ) {
        let key = parent.map(|s| s.to_string());
        if let Some(list) = children.get(&key) {
            for id in list {
                if visited.insert(id.clone()) {
                    out.push(id.clone());
                    walk(Some(id.as_str()), children, visited, out);
                }
            }
        }
    }
    walk(None, &children, &mut visited, &mut out);
    for id in &order {
        if visited.insert(id.clone()) {
            out.push(id.clone());
        }
    }
    if out != order {
        doc.set_order(&out)?;
    }
    Ok(())
}

/// Order key of the last child of `parent`, if any.
fn last_child_key(doc: &NoteDoc, parent: &str) -> Result<Option<String>> {
    let order = doc.order();
    let blocks = doc.blocks();
    let kids = siblings_of(&order, &blocks, Some(parent));
    let mut last: Option<(String, usize)> = None;
    for id in kids {
        let key = blocks
            .get(&id)
            .map(|m| m.order_key.clone())
            .unwrap_or_default();
        let idx = order.iter().position(|o| o == &id).unwrap_or(usize::MAX);
        if last
            .as_ref()
            .is_none_or(|(k, i)| key > *k || (key == *k && idx > *i))
        {
            last = Some((key, idx));
        }
    }
    Ok(last.map(|(k, _)| k).filter(|k| !k.is_empty()))
}

fn valid_parent_of(doc: &NoteDoc, block_id: &str) -> Option<String> {
    let order = doc.order();
    let blocks = doc.blocks();
    let placed: HashSet<String> = order.into_iter().collect();
    effective_parent(&blocks, &placed, block_id)
}

// ----- fold (view) state ------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ViewState {
    #[serde(default)]
    folded: BTreeMap<String, Vec<String>>,
}

fn view_state_path(vault: &Vault) -> PathBuf {
    vault.state_dir().join("view_state.json")
}

fn load_view_state(vault: &Vault) -> ViewState {
    let p = view_state_path(vault);
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_view_state(vault: &Vault, state: &ViewState) -> Result<()> {
    let p = view_state_path(vault);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent)?;
    }
    crate::projector::write_atomic(&p, serde_json::to_string_pretty(state)?.as_bytes())?;
    Ok(())
}

// ----- Vault methods ----------------------------------------------------

impl Vault {
    /// Read the note as a sentence-block tree.
    pub fn tree(&mut self, note_query: &str) -> Result<BlockTreeView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc_with_links(&id)?;
        let meta = doc.meta()?;
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let moments = doc.moments();
        let placed: HashSet<String> = order.iter().cloned().collect();
        let all_links = crate::links::block_link_views(&doc.edges(), &placed);
        let folded_set: HashSet<String> = load_view_state(self)
            .folded
            .get(&id)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .collect();
        let mut views: HashMap<String, BlockView> = HashMap::new();
        for (position, block_id) in order.iter().enumerate() {
            if let Some(meta) = blocks.get(block_id) {
                let chosen = history::chosen_take(&blocks, &choices, block_id)
                    .unwrap_or_else(|| meta.default_take.clone());
                let text = doc.take_text(&chosen).unwrap_or_default();
                let takes: Vec<TakeView> = meta
                    .takes
                    .iter()
                    .map(|t| TakeView {
                        id: t.id.clone(),
                        label: t.label.clone(),
                        status: t.status.clone(),
                        chosen: t.id == chosen,
                        text: doc.take_text(&t.id).unwrap_or_default(),
                        moment_count: moments.iter().filter(|m| m.take_id == t.id).count(),
                        updated_at: t.updated_at,
                    })
                    .collect();
                let moment_count = takes.iter().map(|t| t.moment_count).sum();
                views.insert(
                    block_id.clone(),
                    BlockView {
                        id: block_id.clone(),
                        position,
                        take_id: chosen,
                        text,
                        takes,
                        moment_count,
                        updated_at: meta.updated_at,
                        parent: effective_parent(&blocks, &placed, block_id),
                        depth: projector::block_depth(&blocks, block_id),
                        order_key: meta.order_key.clone(),
                        kind: meta.kind,
                        step: meta.step,
                        branch_of: meta.branch_of.clone(),
                        links: crate::links::links_for_block(&all_links, block_id),
                        source_refs: meta.source_refs.clone(),
                        section: meta.section.clone(),
                        synthesis: meta.synthesis.clone(),
                    },
                );
            }
        }
        let mut children: HashMap<Option<String>, Vec<String>> = HashMap::new();
        for id in &order {
            let parent = effective_parent(&blocks, &placed, id);
            children.entry(parent).or_default().push(id.clone());
        }
        let pos_of: HashMap<String, usize> = order
            .iter()
            .enumerate()
            .map(|(i, id)| (id.clone(), i))
            .collect();
        for list in children.values_mut() {
            list.sort_by(|a, b| {
                let ka = blocks.get(a).map(|m| m.order_key.as_str()).unwrap_or("");
                let kb = blocks.get(b).map(|m| m.order_key.as_str()).unwrap_or("");
                ka.cmp(kb)
                    .then_with(|| pos_of.get(a).cmp(&pos_of.get(b)))
            });
        }
        fn build(
            id: &str,
            views: &HashMap<String, BlockView>,
            children: &HashMap<Option<String>, Vec<String>>,
            folded: &HashSet<String>,
            seen: &mut HashSet<String>,
        ) -> Option<BlockTreeNode> {
            if !seen.insert(id.to_string()) {
                return None;
            }
            let block = views.get(id)?.clone();
            let kids = children
                .get(&Some(id.to_string()))
                .map(|list| {
                    list.iter()
                        .filter_map(|c| build(c, views, children, folded, seen))
                        .collect()
                })
                .unwrap_or_default();
            Some(BlockTreeNode {
                folded: folded.contains(id),
                block,
                children: kids,
            })
        }
        let mut seen: HashSet<String> = HashSet::new();
        let roots = children
            .get(&None)
            .map(|list| {
                list.iter()
                    .filter_map(|id| build(id, &views, &children, &folded_set, &mut seen))
                    .collect()
            })
            .unwrap_or_default();
        let mut folded: Vec<String> = folded_set.into_iter().collect();
        folded.sort();
        let meta_sections = doc.sections();
        let mut sections: Vec<SectionView> = Vec::new();
        let root_section: HashMap<String, String> = order
            .iter()
            .filter_map(|bid| {
                let m = blocks.get(bid)?;
                let sec = m.section.clone()?;
                if effective_parent(&blocks, &placed, bid).is_none() {
                    Some((bid.clone(), sec))
                } else {
                    None
                }
            })
            .collect();
        for sec in &meta_sections {
            let count = root_section.values().filter(|s| *s == &sec.id).count();
            sections.push(SectionView {
                id: sec.id.clone(),
                name: sec.name.clone(),
                summary: sec.summary.clone(),
                count,
            });
        }
        // Keep only sections that actually hold at least one root thought,
        // in the order their first thought appears.
        let order_pos: HashMap<&str, usize> = order
            .iter()
            .enumerate()
            .map(|(i, id)| (id.as_str(), i))
            .collect();
        sections.retain(|s| s.count > 0);
        sections.sort_by_key(|s| {
            root_section
                .iter()
                .filter(|(_, sec)| *sec == &s.id)
                .filter_map(|(bid, _)| order_pos.get(bid.as_str()).copied())
                .min()
                .unwrap_or(usize::MAX)
        });
        let ordered_texts: Vec<String> = order
            .iter()
            .filter_map(|id| views.get(id).map(|v| v.text.clone()))
            .collect();
        let unit_refs: Vec<&str> = ordered_texts.iter().map(|t| t.as_str()).collect();
        let skeleton = if unit_refs.is_empty() {
            None
        } else {
            let d = crate::flow::analyse_units(&unit_refs);
            Some(BlockTreeFlow {
                structure: d.skeleton.structure.as_str().to_string(),
                confidence: d.skeleton.confidence,
                summary: d.skeleton.summary,
            })
        };
        Ok(BlockTreeView {
            note_id: id,
            title: meta.title,
            roots,
            folded,
            sections,
            skeleton,
        })
    }

    /// Branch a new child block under `parent_query`.
    pub fn branch_block(
        &mut self,
        note_query: &str,
        parent_query: &str,
        text: &str,
    ) -> Result<BlockView> {
        if !crate::markdown::is_single_block(text) {
            return Err(AswatthaError::InvalidBlockText(text.to_string()));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        ensure_order_keys(&doc)?;
        let parent_id = resolve_block_id(&doc, parent_query)?;
        let now = now_ms();
        let (mut meta, take) = doc.create_block(text, now)?;
        let order_len = doc.order().len();
        doc.insert_order_at(order_len, &meta.id)?;
        let key = key_between(last_child_key(&doc, &parent_id)?.as_deref(), None);
        meta.parent = Some(parent_id.clone());
        meta.order_key = key;
        meta.kind = crate::vault::normalize_block_kind(BlockKind::Branch, text);
        meta.branch_of = Some(crate::vault::new_branch_anchor(
            &parent_id,
            BranchTier::Block,
            None,
        ));
        doc.put_block_meta(&meta)?;
        add_branch_edge(&doc, &parent_id, &meta.id, now)?;
        rebuild_flat_order(&doc)?;
        history::append_take_moment(
            &doc,
            &meta.id,
            &take.id,
            text,
            MomentKind::Auto,
            Some("branch"),
            now,
        )?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("branch note"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &meta.id)
    }

    /// Indent a block under its previous sibling.
    pub fn indent_block(&mut self, note_query: &str, block_query: &str) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        ensure_order_keys(&doc)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let parent = valid_parent_of(&doc, &block_id);
        let order = doc.order();
        let blocks = doc.blocks();
        let siblings = siblings_of(&order, &blocks, parent.as_deref());
        let pos = siblings
            .iter()
            .position(|s| s == &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        if pos == 0 {
            return Err(AswatthaError::InvalidArgument(
                "no previous sibling to indent under".into(),
            ));
        }
        let new_parent = siblings[pos - 1].clone();
        let key = key_between(last_child_key(&doc, &new_parent)?.as_deref(), None);
        let mut meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let now = now_ms();
        meta.parent = Some(new_parent.clone());
        meta.order_key = key;
        meta.updated_at = now;
        meta.branch_of = Some(crate::vault::new_branch_anchor(
            &new_parent,
            BranchTier::Block,
            None,
        ));
        doc.put_block_meta(&meta)?;
        rebuild_flat_order(&doc)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("indent note"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    /// Outdent a block so it becomes the next sibling of its parent.
    pub fn outdent_block(&mut self, note_query: &str, block_query: &str) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        ensure_order_keys(&doc)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let parent = valid_parent_of(&doc, &block_id).ok_or_else(|| {
            AswatthaError::InvalidArgument("block is already a root".into())
        })?;
        let grandparent = valid_parent_of(&doc, &parent);
        let order = doc.order();
        let blocks = doc.blocks();
        let parent_siblings = siblings_of(&order, &blocks, grandparent.as_deref());
        let ppos = parent_siblings
            .iter()
            .position(|s| s == &parent)
            .ok_or_else(|| AswatthaError::BlockNotFound(parent.clone()))?;
        let parent_key = blocks
            .get(&parent)
            .map(|m| m.order_key.clone())
            .filter(|k| !k.is_empty());
        let next_key = parent_siblings
            .get(ppos + 1)
            .and_then(|s| blocks.get(s))
            .map(|m| m.order_key.clone())
            .filter(|k| !k.is_empty());
        let key = key_between(parent_key.as_deref(), next_key.as_deref());
        let mut meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let now = now_ms();
        meta.parent = grandparent.clone();
        meta.order_key = key;
        meta.updated_at = now;
        meta.branch_of = grandparent.as_deref().map(|p| {
            crate::vault::new_branch_anchor(p, BranchTier::Block, None)
        });
        if meta.parent.is_none()
            && matches!(meta.kind, BlockKind::Branch | BlockKind::BranchSpan)
        {
            meta.kind = BlockKind::Plain;
        }
        doc.put_block_meta(&meta)?;
        rebuild_flat_order(&doc)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("outdent note"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    /// Split a block into sentence blocks: the first sentence keeps the
    /// block's id; the remaining sentences become following siblings (same
    /// parent) in order. Marks, links, and code spans stay intact.
    pub fn split_sentences(&mut self, note_query: &str, block_query: &str) -> Result<Vec<BlockView>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        ensure_order_keys(&doc)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let take_id = history::chosen_take(&blocks, &choices, &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let text = doc.take_text(&take_id).unwrap_or_default();
        let sentences = split_text_sentences(&text);
        if sentences.len() <= 1 {
            return Ok(vec![self.block_view_for(&doc, &block_id)?]);
        }
        let now = now_ms();
        let order = doc.order();
        let pos = order
            .iter()
            .position(|b| b == &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let parent = valid_parent_of(&doc, &block_id);
        let siblings = siblings_of(&order, &blocks, parent.as_deref());
        let spos = siblings.iter().position(|s| s == &block_id).unwrap_or(0);
        let next_key = siblings
            .get(spos + 1)
            .and_then(|s| blocks.get(s))
            .map(|m| m.order_key.clone())
            .filter(|k| !k.is_empty());
        let mut prev_key = meta.order_key.clone();
        // First sentence keeps the original block.
        doc.set_take_text(&take_id, &sentences[0])?;
        let mut first_meta = meta.clone();
        first_meta.updated_at = now;
        if let Some(t) = first_meta.take_mut(&take_id) {
            t.updated_at = now;
        }
        doc.put_block_meta(&first_meta)?;
        history::append_take_moment(
            &doc,
            &block_id,
            &take_id,
            &sentences[0],
            MomentKind::Auto,
            Some("split sentences"),
            now,
        )?;
        let mut ids = vec![block_id.clone()];
        for (i, sentence) in sentences.iter().enumerate().skip(1) {
            let (mut new_meta, new_take) = doc.create_block(sentence, now)?;
            let key = key_between(Some(&prev_key), next_key.as_deref());
            new_meta.parent = parent.clone().filter(|p| p != &new_meta.id);
            new_meta.order_key = key.clone();
            new_meta.kind = if meta.kind == BlockKind::Heading {
                BlockKind::Plain
            } else {
                crate::vault::normalize_block_kind(meta.kind, sentence)
            };
            new_meta.branch_of = new_meta
                .parent
                .as_deref()
                .map(|p| crate::vault::new_branch_anchor(p, BranchTier::Block, None));
            doc.put_block_meta(&new_meta)?;
            doc.insert_order_at(pos + i, &new_meta.id)?;
            history::append_take_moment(
                &doc,
                &new_meta.id,
                &new_take.id,
                sentence,
                MomentKind::Auto,
                Some("split sentences"),
                now,
            )?;
            prev_key = key;
            ids.push(new_meta.id.clone());
        }
        rebuild_flat_order(&doc)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("split sentences"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        let mut views = Vec::with_capacity(ids.len());
        for bid in ids {
            views.push(self.block_view_for(&doc, &bid)?);
        }
        Ok(views)
    }

    /// Set or clear a block's fold state (view state only; never content).
    pub fn fold(&mut self, note_query: &str, block_query: &str, folded: bool) -> Result<()> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let mut state = load_view_state(self);
        let entry = state.folded.entry(id.clone()).or_default();
        if folded {
            if !entry.iter().any(|b| b == &block_id) {
                entry.push(block_id);
            }
        } else {
            entry.retain(|b| b != &block_id);
        }
        if entry.is_empty() {
            state.folded.remove(&id);
        }
        save_view_state(self, &state)
    }

    /// Folded block ids for a note.
    pub fn folded_blocks(&mut self, note_query: &str) -> Result<Vec<String>> {
        let id = self.resolve_note_id(note_query)?;
        let mut out = load_view_state(self)
            .folded
            .get(&id)
            .cloned()
            .unwrap_or_default();
        out.sort();
        out.dedup();
        Ok(out)
    }

    /// Branch from a span (grain = word, shoot = phrase) inside the parent
    /// block: creates a `>> ` branch-span child anchored to byte range
    /// `start..end` of the parent's chosen text.
    pub fn branch_span(
        &mut self,
        note_query: &str,
        parent_query: &str,
        start: usize,
        end: usize,
        tier: BranchTier,
        text: &str,
    ) -> Result<BlockView> {
        if tier == BranchTier::Block {
            return Err(AswatthaError::InvalidArgument(
                "branch_span requires tier grain or shoot; use branch_block for block branches"
                    .into(),
            ));
        }
        if !crate::markdown::is_single_block(text) {
            return Err(AswatthaError::InvalidBlockText(text.to_string()));
        }
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        ensure_order_keys(&doc)?;
        let parent_id = resolve_block_id(&doc, parent_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let take_id = history::chosen_take(&blocks, &choices, &parent_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(parent_query.to_string()))?;
        let parent_text = doc.take_text(&take_id).unwrap_or_default();
        if start >= end || end > parent_text.len() {
            return Err(AswatthaError::InvalidArgument(format!(
                "invalid span range {start}..{end} for parent block of length {}",
                parent_text.len()
            )));
        }
        if !parent_text.is_char_boundary(start) || !parent_text.is_char_boundary(end) {
            return Err(AswatthaError::InvalidArgument(
                "span range must lie on character boundaries".into(),
            ));
        }
        let now = now_ms();
        let (mut meta, take) = doc.create_block(text, now)?;
        let order_len = doc.order().len();
        doc.insert_order_at(order_len, &meta.id)?;
        let key = key_between(last_child_key(&doc, &parent_id)?.as_deref(), None);
        meta.parent = Some(parent_id.clone());
        meta.order_key = key;
        meta.kind = crate::vault::normalize_block_kind(BlockKind::BranchSpan, text);
        meta.branch_of = Some(crate::vault::new_branch_anchor(
            &parent_id,
            tier,
            Some((start, end)),
        ));
        doc.put_block_meta(&meta)?;
        add_branch_edge(&doc, &parent_id, &meta.id, now)?;
        rebuild_flat_order(&doc)?;
        history::append_take_moment(
            &doc,
            &meta.id,
            &take.id,
            text,
            MomentKind::Auto,
            Some("branch span"),
            now,
        )?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("branch span"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &meta.id)
    }

    /// Set a block's kind (framework sigil role). `Heading` is derived from
    /// ATX heading text and cannot be set directly; `Branch`/`BranchSpan`
    /// require a parent block.
    pub fn set_kind(
        &mut self,
        note_query: &str,
        block_query: &str,
        kind: BlockKind,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let take_id = history::chosen_take(&blocks, &choices, &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let text = doc.take_text(&take_id).unwrap_or_default();
        let mut meta = blocks
            .get(&block_id)
            .cloned()
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        if kind == BlockKind::Heading {
            return Err(AswatthaError::InvalidArgument(
                "heading kind is derived from ATX heading text; edit the text instead".into(),
            ));
        }
        if matches!(kind, BlockKind::Branch | BlockKind::BranchSpan) && meta.parent.is_none() {
            return Err(AswatthaError::InvalidArgument(
                "branch kinds require a parent note; indent or branch the note first".into(),
            ));
        }
        let kind = crate::vault::normalize_block_kind(kind, &text);
        let now = now_ms();
        meta.kind = kind;
        meta.step = if kind == BlockKind::Step {
            Some(meta.step.unwrap_or(1))
        } else {
            None
        };
        meta.updated_at = now;
        doc.put_block_meta(&meta)?;
        history::capture_note_moment(&doc, MomentKind::Auto, Some("set kind"), now)?;
        doc.touch(now)?;
        doc.commit();
        self.save_doc(&doc)?;
        self.project_doc_checked(&doc)?;
        self.index_doc(&doc)?;
        self.block_view_for(&doc, &block_id)
    }

    // ----- inline marks -------------------------------------------------

    /// Apply an inline mark over byte range `start..end` of a block's chosen
    /// text. `kind` is bold, italic, code, highlight, or color.
    pub fn mark_block(
        &mut self,
        note_query: &str,
        block_query: &str,
        start: usize,
        end: usize,
        kind: MarkKind,
        color: Option<&str>,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let take_id = history::chosen_take(&blocks, &choices, &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let text = doc.take_text(&take_id).unwrap_or_default();
        let new_text = marks::apply_mark(&text, start, end, kind, color)?;
        self.edit_block(note_query, &block_id, &new_text)
    }

    /// Wrap byte range `start..end` of a block in `[label](target)`.
    pub fn mark_link(
        &mut self,
        note_query: &str,
        block_query: &str,
        start: usize,
        end: usize,
        target: &str,
    ) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let take_id = history::chosen_take(&blocks, &choices, &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let text = doc.take_text(&take_id).unwrap_or_default();
        let new_text = marks::apply_link(&text, start, end, target)?;
        self.edit_block(note_query, &block_id, &new_text)
    }

    /// Remove all inline mark syntax from a block, keeping plain text.
    pub fn unmark_block(&mut self, note_query: &str, block_query: &str) -> Result<BlockView> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let take_id = history::chosen_take(&blocks, &choices, &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let text = doc.take_text(&take_id).unwrap_or_default();
        let plain = marks::strip_marks(&text);
        if plain.trim().is_empty() {
            return Err(AswatthaError::InvalidBlockText(
                "unmarking would leave an empty note".into(),
            ));
        }
        self.edit_block(note_query, &block_id, &plain)
    }

    // ----- tokens -------------------------------------------------------

    /// Tokens for each placed block's chosen take (stored on write; recomputed
    /// if absent).
    pub fn tokens(&mut self, note_query: &str) -> Result<Vec<BlockTokens>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let mut out = Vec::new();
        for block_id in order {
            let Some(take_id) = history::chosen_take(&blocks, &choices, &block_id) else {
                continue;
            };
            out.push(BlockTokens {
                block_id: block_id.clone(),
                take_id: take_id.clone(),
                tokens: doc.take_tokens(&take_id),
            });
        }
        Ok(out)
    }

    /// Tokens for one block's chosen take.
    pub fn block_tokens(&mut self, note_query: &str, block_query: &str) -> Result<BlockTokens> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let block_id = resolve_block_id(&doc, block_query)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let take_id = history::chosen_take(&blocks, &choices, &block_id)
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        Ok(BlockTokens {
            block_id,
            take_id: take_id.clone(),
            tokens: doc.take_tokens(&take_id),
        })
    }

    /// Inline mark spans for each placed block's chosen take.
    pub fn marks(&mut self, note_query: &str) -> Result<Vec<BlockMarks>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let mut out = Vec::new();
        for block_id in order {
            let Some(take_id) = history::chosen_take(&blocks, &choices, &block_id) else {
                continue;
            };
            out.push(BlockMarks {
                block_id: block_id.clone(),
                take_id: take_id.clone(),
                marks: doc.take_marks(&take_id),
            });
        }
        Ok(out)
    }

    /// Token rows from the derived index for a note (own tokens plus tokens
    /// pulled in through live transclusions, flagged `embedded`).
    pub fn index_tokens(&mut self, note_query: &str) -> Result<Vec<TokenRow>> {
        let id = self.resolve_note_id(note_query)?;
        self.index.tokens_for_note(&id)
    }

    /// Word usage from the token index (case-insensitive, word tokens only).
    pub fn word_usage(&mut self, word: &str) -> Result<Vec<WordUsage>> {
        let norm = word.trim().to_lowercase();
        if norm.is_empty() {
            return Ok(Vec::new());
        }
        Ok(self
            .index
            .word_usage(&norm)?
            .into_iter()
            .map(|r| WordUsage {
                note_id: r.note_id,
                block_id: r.block_id,
                embedded: r.embedded,
                count: r.count,
            })
            .collect())
    }
}

fn add_branch_edge(doc: &NoteDoc, parent: &str, child: &str, now: i64) -> Result<()> {
    let exists = doc
        .edges()
        .iter()
        .any(|e| e.kind == EdgeKind::Branch && e.from == parent && e.to == child);
    if exists {
        return Ok(());
    }
    let edge = Edge::lineage(
        crate::ulid::new_prefixed("edg_"),
        parent,
        child,
        EdgeKind::Branch,
        now,
    );
    doc.add_edge(&edge)
}
