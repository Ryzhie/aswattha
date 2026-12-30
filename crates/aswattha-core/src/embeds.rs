//! Reference resolution (shared by links and embeds), live block/note
//! transclusion, reverse embed lookups, and link-target suggestions.

use std::collections::HashSet;

use crate::doc::NoteDoc;
use crate::error::{AswatthaError, Result};
use crate::graph;
use crate::history;
use crate::index::{NoteRow, TokenRow};
use crate::markdown::{extract_references, slugify};
use crate::model::*;
use crate::reference::*;
use crate::vault::Vault;

const MAX_EMBED_DEPTH: usize = 8;

fn resolve_block_in_doc(doc: &NoteDoc, query: &str) -> Option<String> {
    let q = query.trim().trim_start_matches('^');
    if q.is_empty() {
        return None;
    }
    let order = doc.order();
    if let Some(id) = order.iter().find(|id| id.as_str() == q) {
        return Some(id.clone());
    }
    let matches: Vec<&String> = order.iter().filter(|id| id.starts_with(q)).collect();
    if matches.len() == 1 {
        Some(matches[0].clone())
    } else {
        None
    }
}

/// Blocks addressed by a heading anchor: the heading block plus everything
/// after it in flat (pre-order) order until the next heading block — which
/// includes its tree descendants and the section body under it.
fn heading_section_ids(doc: &NoteDoc, heading_id: &str) -> Vec<String> {
    let order = doc.order();
    let blocks = doc.blocks();
    let choices = doc.choices();
    let Some(start) = order.iter().position(|id| id == heading_id) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for id in &order[start..] {
        if id != heading_id {
            if let Some(take_id) = history::chosen_take(&blocks, &choices, id) {
                let text = doc.take_text(&take_id).unwrap_or_default();
                if block_heading(&text).is_some() {
                    break;
                }
            }
        }
        out.push(id.clone());
    }
    out
}

impl Vault {
    fn resolver(&self) -> Result<graph::Resolver> {
        let notes = self.index.all_notes()?;
        let blocks = self.index.all_blocks()?;
        let owners: Vec<(String, String)> = blocks
            .into_iter()
            .map(|b| (b.block_id, b.note_id))
            .collect();
        Ok(graph::Resolver::new(&notes).with_block_owners(&owners))
    }

    /// Resolve a link or embed target from `from_note` using the shared
    /// reference resolver. `target` may be full syntax (`[[...]]`,
    /// `![[...]]`) or inner text (`Note#Heading`, `Note#^blk_...`, `Note`).
    pub fn resolve_reference(&mut self, from_note: &str, target: &str) -> Result<ResolvedReference> {
        let host_id = self.resolve_note_id(from_note)?;
        let reference = Reference::parse_syntax(target)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("invalid reference: {target}")))?;
        self.resolve_reference_with(&host_id, &reference)
    }

    /// Resolve a parsed reference in the context of `host_note_id`.
    pub(crate) fn resolve_reference_with(
        &self,
        host_note_id: &str,
        reference: &Reference,
    ) -> Result<ResolvedReference> {
        let resolver = self.resolver()?;
        // Block-only reference (`![[blk_...]]` or `[[#^blk]]`): the host note
        // is checked first, then the block's owning note anywhere in the vault.
        if reference.target.is_empty() {
            if let Some(Anchor::Block(b)) = &reference.anchor {
                let host_doc = self.load_doc(host_note_id)?;
                if let Some(block_id) = resolve_block_in_doc(&host_doc, b) {
                    return self.resolved_ok(
                        host_note_id,
                        &host_doc,
                        reference,
                        block_id.clone(),
                        vec![block_id],
                    );
                }
                let owner = match self.index.block_owner(b.trim())? {
                    Some(o) => Some(o),
                    None => {
                        let prefix = b.trim();
                        let owners: Vec<String> = self
                            .index
                            .all_blocks()?
                            .into_iter()
                            .filter(|blk| blk.block_id.starts_with(prefix))
                            .map(|blk| blk.note_id)
                            .collect::<HashSet<_>>()
                            .into_iter()
                            .collect();
                        if owners.len() == 1 {
                            Some(owners[0].clone())
                        } else {
                            None
                        }
                    }
                };
                let Some(owner_id) = owner else {
                    return Ok(self.unresolved(reference, ReferenceStatus::BlockNotFound));
                };
                let doc = self.load_doc(&owner_id)?;
                let Some(block_id) = resolve_block_in_doc(&doc, b) else {
                    return Ok(self.unresolved(reference, ReferenceStatus::BlockNotFound));
                };
                return self.resolved_ok(
                    &owner_id,
                    &doc,
                    reference,
                    block_id.clone(),
                    vec![block_id],
                );
            }
            // Self anchor (heading) on the host note.
            let doc = self.load_doc(host_note_id)?;
            return self.resolve_anchor_in(host_note_id, &doc, reference);
        }
        // Note-targeted reference.
        let mut target_id = resolver.resolve(&reference.target);
        if target_id.is_none() {
            // The host note may not be indexed yet (e.g. during its first
            // index pass): match its own id/title/aliases/path.
            let host_doc = self.load_doc(host_note_id)?;
            let meta = host_doc.meta()?;
            let q = reference.target.trim().to_lowercase();
            let matches_host = meta.id == reference.target.trim()
                || meta.id.to_lowercase().starts_with(&q)
                || meta.title.trim().to_lowercase() == q
                || meta.aliases.iter().any(|a| a.trim().to_lowercase() == q)
                || slugify(&meta.title) == slugify(&reference.target);
            if matches_host {
                target_id = Some(host_note_id.to_string());
            }
        }
        let Some(target_id) = target_id else {
            return Ok(self.unresolved(reference, ReferenceStatus::NoteNotFound));
        };
        let doc = self.load_doc(&target_id)?;
        self.resolve_anchor_in(&target_id, &doc, reference)
    }

    fn resolve_anchor_in(
        &self,
        note_id: &str,
        doc: &NoteDoc,
        reference: &Reference,
    ) -> Result<ResolvedReference> {
        let order = doc.order();
        let blocks = doc.blocks();
        match &reference.anchor {
            None => {
                // Whole note: every placed block.
                let meta = doc.meta()?;
                Ok(ResolvedReference {
                    reference: reference.clone(),
                    note_id: Some(note_id.to_string()),
                    note_title: Some(meta.title),
                    note_path: Some(meta.path),
                    block_id: None,
                    block_ids: order,
                    status: ReferenceStatus::Resolved,
                })
            }
            Some(Anchor::Block(b)) => match resolve_block_in_doc(doc, b) {
                Some(block_id) => {
                    self.resolved_ok(note_id, doc, reference, block_id.clone(), vec![block_id])
                }
                None => Ok(self.unresolved(reference, ReferenceStatus::BlockNotFound)),
            },
            Some(Anchor::Heading(h)) => {
                for block_id in &order {
                    if let Some(text) = placed_text(doc, block_id, &blocks) {
                        if heading_matches(&text, h) {
                            let ids = heading_section_ids(doc, block_id);
                            return self.resolved_ok(
                                note_id,
                                doc,
                                reference,
                                block_id.clone(),
                                ids,
                            );
                        }
                    }
                }
                Ok(self.unresolved(reference, ReferenceStatus::HeadingNotFound))
            }
        }
    }

    fn resolved_ok(
        &self,
        note_id: &str,
        doc: &NoteDoc,
        reference: &Reference,
        block_id: String,
        block_ids: Vec<String>,
    ) -> Result<ResolvedReference> {
        let meta = doc.meta()?;
        Ok(ResolvedReference {
            reference: reference.clone(),
            note_id: Some(note_id.to_string()),
            note_title: Some(meta.title),
            note_path: Some(meta.path),
            block_id: Some(block_id),
            block_ids,
            status: ReferenceStatus::Resolved,
        })
    }

    fn unresolved(&self, reference: &Reference, status: ReferenceStatus) -> ResolvedReference {
        ResolvedReference {
            reference: reference.clone(),
            note_id: None,
            note_title: None,
            note_path: None,
            block_id: None,
            block_ids: Vec::new(),
            status,
        }
    }

    /// Every embed in a note, expanded live from its source.
    pub fn embeds(&mut self, note_query: &str) -> Result<Vec<EmbedView>> {
        let id = self.resolve_note_id(note_query)?;
        let doc = self.load_doc(&id)?;
        self.embeds_for_doc(&doc)
    }

    pub(crate) fn embeds_for_doc(&self, doc: &NoteDoc) -> Result<Vec<EmbedView>> {
        let order = doc.order();
        let blocks = doc.blocks();
        let choices = doc.choices();
        let mut out = Vec::new();
        for block_id in &order {
            let Some(take_id) = history::chosen_take(&blocks, &choices, block_id) else {
                continue;
            };
            let text = doc.take_text(&take_id).unwrap_or_default();
            for reference in extract_references(&text).into_iter().filter(|r| r.embed) {
                let mut visited: HashSet<String> = HashSet::new();
                let view =
                    self.expand_embed(doc.id(), block_id, &reference, &mut visited, 0)?;
                out.push(view);
            }
        }
        Ok(out)
    }

    fn expand_embed(
        &self,
        host_note_id: &str,
        host_block_id: &str,
        reference: &Reference,
        visited: &mut HashSet<String>,
        depth: usize,
    ) -> Result<EmbedView> {
        let resolved = self.resolve_reference_with(host_note_id, reference)?;
        let mut view = EmbedView {
            host_block_id: host_block_id.to_string(),
            raw: reference.syntax(),
            reference: reference.clone(),
            status: resolved.status,
            source_note_id: resolved.note_id.clone(),
            source_note_title: resolved.note_title.clone(),
            blocks: Vec::new(),
            content: String::new(),
            tokens: Vec::new(),
            children: Vec::new(),
            cycle: false,
        };
        if resolved.status != ReferenceStatus::Resolved {
            return Ok(view);
        }
        let Some(target_note_id) = resolved.note_id.clone() else {
            return Ok(view);
        };
        let key = format!(
            "{}#{}",
            target_note_id,
            reference
                .anchor
                .as_ref()
                .map(|a| a.key())
                .unwrap_or_else(|| "note".to_string())
        );
        if visited.contains(&key) {
            view.cycle = true;
            return Ok(view);
        }
        if depth >= MAX_EMBED_DEPTH {
            return Ok(view);
        }
        visited.insert(key.clone());
        let doc = self.load_doc(&target_note_id)?;
        let blocks = doc.blocks();
        let choices = doc.choices();
        let mut texts = Vec::new();
        for block_id in &resolved.block_ids {
            let Some(take_id) = history::chosen_take(&blocks, &choices, block_id) else {
                continue;
            };
            let text = doc.take_text(&take_id).unwrap_or_default();
            let tokens = doc.take_tokens(&take_id);
            view.tokens.extend(tokens.clone());
            texts.push(text.clone());
            view.blocks.push(EmbedBlock {
                block_id: block_id.clone(),
                text: text.clone(),
                tokens,
            });
            for nested in extract_references(&text).into_iter().filter(|r| r.embed) {
                let child = self.expand_embed(
                    &target_note_id,
                    block_id,
                    &nested,
                    visited,
                    depth + 1,
                )?;
                view.tokens.extend(child.tokens.clone());
                view.children.push(child);
            }
        }
        view.content = texts.join("\n\n");
        visited.remove(&key);
        Ok(view)
    }

    /// Insert an embed block (`![[target]]`) at `index` in the note. The
    /// target must resolve; block anchors canonicalise to `#^blockid`.
    pub fn add_embed(&mut self, note_query: &str, index: usize, target: &str) -> Result<BlockView> {
        let host_id = self.resolve_note_id(note_query)?;
        let mut reference = Reference::parse_syntax(target)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("invalid embed target: {target}")))?;
        reference.embed = true;
        let resolved = self.resolve_reference_with(&host_id, &reference)?;
        if resolved.status != ReferenceStatus::Resolved {
            return Err(AswatthaError::InvalidArgument(format!(
                "cannot embed unresolved target '{target}' ({})",
                resolved.status.as_str()
            )));
        }
        let syntax = reference.syntax();
        self.insert_block(note_query, index, &syntax)
    }

    /// Notes that embed `note_query` (reverse transclusion lookup).
    pub fn embedders(&mut self, note_query: &str) -> Result<Vec<Embedder>> {
        let id = self.resolve_note_id(note_query)?;
        let notes = self.index.all_notes()?;
        let links = self.index.all_links()?;
        let resolver = self.resolver()?;
        let by_id: std::collections::HashMap<&str, &NoteRow> =
            notes.iter().map(|n| (n.id.as_str(), n)).collect();
        let mut out = Vec::new();
        for link in &links {
            if link.kind != "embed" && link.kind != "transclude" {
                continue;
            }
            if link.from_id == id {
                continue;
            }
            if resolver.resolve(&link.target_raw).as_deref() != Some(id.as_str()) {
                continue;
            }
            let Some(from) = by_id.get(link.from_id.as_str()) else {
                continue;
            };
            out.push(Embedder {
                from_id: from.id.clone(),
                from_title: from.title.clone(),
                from_path: from.path.clone(),
                kind: link.kind.clone(),
                target_raw: link.target_raw.clone(),
                anchor: link.anchor.as_deref().and_then(Anchor::parse_key),
                count: link.count,
            });
        }
        out.sort_by(|a, b| {
            a.from_title
                .to_lowercase()
                .cmp(&b.from_title.to_lowercase())
                .then_with(|| a.from_id.cmp(&b.from_id))
        });
        Ok(out)
    }

    /// Notes that transclude a specific block (by id, exact or unique prefix).
    pub fn embedders_of_block(&mut self, block_query: &str) -> Result<Vec<Embedder>> {
        let q = block_query.trim().trim_start_matches('^');
        if q.is_empty() {
            return Err(AswatthaError::InvalidArgument("empty block id".into()));
        }
        let blocks = self.index.all_blocks()?;
        let owner = blocks
            .iter()
            .find(|b| b.block_id == q)
            .map(|b| b.block_id.clone())
            .or_else(|| {
                let matches: Vec<&crate::index::BlockRow> = blocks
                    .iter()
                    .filter(|b| b.block_id.starts_with(q))
                    .collect();
                if matches.len() == 1 {
                    Some(matches[0].block_id.clone())
                } else {
                    None
                }
            })
            .ok_or_else(|| AswatthaError::BlockNotFound(block_query.to_string()))?;
        let notes = self.index.all_notes()?;
        let links = self.index.all_links()?;
        let resolver = self.resolver()?;
        let by_id: std::collections::HashMap<&str, &NoteRow> =
            notes.iter().map(|n| (n.id.as_str(), n)).collect();
        let key = format!("block:{}", owner);
        let mut out = Vec::new();
        for link in &links {
            if link.kind != "embed" && link.kind != "transclude" {
                continue;
            }
            let matches = link.anchor.as_deref() == Some(key.as_str())
                || link.target_raw == owner
                || (link.target_raw == q && resolver.resolve(&link.target_raw).is_none());
            if !matches {
                continue;
            }
            let Some(from) = by_id.get(link.from_id.as_str()) else {
                continue;
            };
            out.push(Embedder {
                from_id: from.id.clone(),
                from_title: from.title.clone(),
                from_path: from.path.clone(),
                kind: link.kind.clone(),
                target_raw: link.target_raw.clone(),
                anchor: link.anchor.as_deref().and_then(Anchor::parse_key),
                count: link.count,
            });
        }
        out.sort_by(|a, b| {
            a.from_title
                .to_lowercase()
                .cmp(&b.from_title.to_lowercase())
                .then_with(|| a.from_id.cmp(&b.from_id))
        });
        Ok(out)
    }

    /// Link/embed autocomplete over all notes, headings, and block ids.
    ///
    /// * `prefix` without `#` — note suggestions by title, alias, path, id.
    /// * `prefix` like `Note#` or `Note#Sec` — heading suggestions for that
    ///   note (and block ids when the anchor starts with `^` or is empty).
    /// * `prefix` like `Note#^blk` — block suggestions for that note.
    ///
    /// A leading `!` is ignored (embed mode shares the same suggestions).
    pub fn suggest_links(&mut self, prefix: &str, limit: usize) -> Result<Vec<LinkSuggestion>> {
        let prefix = prefix.trim().trim_start_matches('!');
        let limit = limit.max(1);
        let notes = self.index.all_notes()?;
        if let Some((note_part, anchor_prefix)) = prefix.split_once('#') {
            let note_part = note_part.trim();
            if note_part.is_empty() {
                return Ok(Vec::new());
            }
            let resolver = self.resolver()?;
            let note_id = match resolver.resolve(note_part) {
                Some(id) => Some(id),
                None => {
                    // Partial note name: take the best matching note so
                    // `Al#` completes headings/blocks of "Alpha Note".
                    let q = note_part.to_lowercase();
                    let qs = slugify(note_part);
                    notes
                        .iter()
                        .find(|n| {
                            n.title.trim().to_lowercase().starts_with(&q)
                                || slugify(&n.title).starts_with(&qs)
                                || n.aliases
                                    .iter()
                                    .any(|a| a.trim().to_lowercase().starts_with(&q))
                        })
                        .map(|n| n.id.clone())
                }
            };
            let Some(note_id) = note_id else {
                return Ok(Vec::new());
            };
            let doc = self.load_doc(&note_id)?;
            let meta = doc.meta()?;
            let order = doc.order();
            let blocks = doc.blocks();
            let choices = doc.choices();
            let anchor_prefix = anchor_prefix.trim();
            let mut out: Vec<LinkSuggestion> = Vec::new();
            let want_blocks_only = anchor_prefix.starts_with('^');
            if !want_blocks_only {
                let ap = anchor_prefix.to_lowercase();
                for block_id in &order {
                    let Some(take_id) = history::chosen_take(&blocks, &choices, block_id) else {
                        continue;
                    };
                    let text = doc.take_text(&take_id).unwrap_or_default();
                    let Some(heading) = block_heading(&text) else {
                        continue;
                    };
                    let hl = heading.to_lowercase();
                    if ap.is_empty() || hl.starts_with(&ap) || hl.contains(&ap) {
                        out.push(LinkSuggestion {
                            target: format!("{}#{}", meta.title, heading),
                            kind: "heading".to_string(),
                            note_id: note_id.clone(),
                            note_title: meta.title.clone(),
                            block_id: Some(block_id.clone()),
                            preview: heading.clone(),
                        });
                        if out.len() >= limit {
                            return Ok(out);
                        }
                    }
                }
            }
            if anchor_prefix.is_empty() || want_blocks_only {
                let rest = anchor_prefix.strip_prefix('^').unwrap_or("").to_lowercase();
                for block_id in &order {
                    if !rest.is_empty() && !block_id.to_lowercase().starts_with(&rest) {
                        continue;
                    }
                    let Some(take_id) = history::chosen_take(&blocks, &choices, block_id) else {
                        continue;
                    };
                    let text = doc.take_text(&take_id).unwrap_or_default();
                    let preview = text.replace('\n', " ");
                    let preview: String = preview.chars().take(80).collect();
                    out.push(LinkSuggestion {
                        target: format!("{}#^{}", meta.title, block_id),
                        kind: "block".to_string(),
                        note_id: note_id.clone(),
                        note_title: meta.title.clone(),
                        block_id: Some(block_id.clone()),
                        preview,
                    });
                    if out.len() >= limit {
                        break;
                    }
                }
            }
            return Ok(out);
        }
        // Note suggestions.
        let q = prefix.to_lowercase();
        let mut scored: Vec<(u8, &NoteRow)> = Vec::new();
        for n in &notes {
            let title = n.title.trim().to_lowercase();
            let slug = slugify(&n.title);
            let path = n.path.to_lowercase();
            let score = if q.is_empty() {
                3
            } else if title.starts_with(&q) || slug.starts_with(&q) {
                0
            } else if n.aliases.iter().any(|a| a.trim().to_lowercase().starts_with(&q)) {
                1
            } else if title.contains(&q) || path.contains(&q) {
                2
            } else if n.id.to_lowercase().starts_with(&q) {
                1
            } else {
                continue;
            };
            scored.push((score, n));
        }
        scored.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| b.1.updated_ms.cmp(&a.1.updated_ms))
                .then_with(|| a.1.title.to_lowercase().cmp(&b.1.title.to_lowercase()))
        });
        Ok(scored
            .into_iter()
            .take(limit)
            .map(|(_, n)| LinkSuggestion {
                target: n.title.clone(),
                kind: "note".to_string(),
                note_id: n.id.clone(),
                note_title: n.title.clone(),
                block_id: None,
                preview: n.path.clone(),
            })
            .collect())
    }

    /// Index rows for a note's tokens (helper for tests / CLI).
    pub fn indexed_tokens(&mut self, note_query: &str) -> Result<Vec<TokenRow>> {
        let id = self.resolve_note_id(note_query)?;
        self.index.tokens_for_note(&id)
    }
}

fn placed_text(
    doc: &NoteDoc,
    block_id: &str,
    blocks: &std::collections::BTreeMap<String, BlockMeta>,
) -> Option<String> {
    let choices = doc.choices();
    let take = history::chosen_take(blocks, &choices, block_id)?;
    doc.take_text(&take)
}
