//! The Loro -> Markdown projector.
//!
//! The Markdown file is a rendering of the note's Loro document:
//! * `render_note(doc)` is deterministic; after every commit the file on disk
//!   is byte-identical to `render_note(doc)`.
//! * Writing is atomic (temp file + rename) and skipped when the bytes are
//!   unchanged.
//! * A JSON sidecar (`<note>.md.json`) sits next to the note with the note id,
//!   link cache, and history summary — what Markdown cannot carry.

use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

use crate::doc::NoteDoc;
use crate::error::{AswatthaError, Result};
use crate::frontmatter::{render_file, Frontmatter};
use crate::markdown::{extract_frontmatter_relations, extract_wikilinks, render_outline_blocks, OutlineBlock};
use crate::model::{BlockMeta, NoteMeta, NoteMoment};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// The ordered placed blocks as `(block_id, take_id, text)`.
pub fn placed_blocks(doc: &NoteDoc) -> Vec<(String, String, String)> {
    let order = doc.order();
    let choices = doc.choices();
    let blocks = doc.blocks();
    let mut out = Vec::with_capacity(order.len());
    for block_id in order {
        let Some(meta) = blocks.get(&block_id) else {
            continue;
        };
        let take_id = choices
            .get(&block_id)
            .filter(|t| meta.take(t).is_some())
            .cloned()
            .unwrap_or_else(|| meta.default_take.clone());
        let text = doc.take_text(&take_id).unwrap_or_default();
        out.push((block_id, take_id, text));
    }
    out
}

/// Depth of a block in the sentence-block tree (0 for roots; cycle-safe).
pub(crate) fn block_depth(blocks: &std::collections::BTreeMap<String, BlockMeta>, id: &str) -> usize {
    let mut depth = 0;
    let mut seen = std::collections::HashSet::new();
    let mut cur = id;
    while let Some(meta) = blocks.get(cur) {
        if !seen.insert(cur.to_string()) {
            break;
        }
        match &meta.parent {
            Some(p) if p != cur && blocks.contains_key(p) => {
                depth += 1;
                cur = p.as_str();
            }
            _ => break,
        }
    }
    depth
}

/// Render the canonical Markdown body: placed blocks in flat (pre-order)
/// order, with framework §11 sigils and 2-space indentation per depth.
///
/// W63 — thoughts grouped into a section render under a `## name` heading so
/// the Markdown stays readable; the section ids themselves live in the note
/// document (and their names/summaries in frontmatter `sections`).
pub fn render_body(doc: &NoteDoc) -> String {
    let blocks = doc.blocks();
    let sections: std::collections::BTreeMap<String, crate::model::SectionMeta> = doc
        .sections()
        .into_iter()
        .map(|s| (s.id.clone(), s))
        .collect();
    let mut groups: Vec<(Option<String>, Vec<OutlineBlock>)> = Vec::new();
    let mut current: Option<String> = None;
    for (id, _, t) in placed_blocks(doc) {
        let meta = blocks.get(&id);
        let depth = block_depth(&blocks, &id);
        if depth == 0 {
            let sec = meta
                .and_then(|m| m.section.clone())
                .filter(|s| sections.contains_key(s));
            if sec != current || groups.is_empty() {
                current = sec;
                groups.push((current.clone(), Vec::new()));
            }
        }
        if groups.is_empty() {
            groups.push((None, Vec::new()));
        }
        groups.last_mut().expect("group").1.push(OutlineBlock {
            depth,
            kind: meta.map(|m| m.kind).unwrap_or_default(),
            step: meta.and_then(|m| m.step),
            text: t,
            branch_marker: None,
        });
    }
    let mut out = String::new();
    for (section, items) in groups {
        if items.is_empty() {
            continue;
        }
        if let Some(sec) = section.as_ref().and_then(|s| sections.get(s)) {
            out.push_str(&format!("## {}\n\n", sec.name));
        }
        out.push_str(&render_outline_blocks(&items));
    }
    out
}

/// Convert note metadata to canonical frontmatter.
pub fn frontmatter_for(meta: &NoteMeta) -> Frontmatter {
    Frontmatter {
        id: meta.id.clone(),
        title: meta.title.clone(),
        note_type: meta.note_type.clone(),
        tags: meta.tags.clone(),
        aliases: meta.aliases.clone(),
        created: meta.created.clone(),
        updated: meta.updated.clone(),
        extra: meta.extra.clone(),
    }
}

/// Explicit block links as frontmatter JSON: `[{from, to, type}]`.
/// Inferred links are never written — they are recomputed on open.
pub fn explicit_block_links_json(doc: &NoteDoc) -> Option<serde_json::Value> {
    let edges: Vec<crate::model::Edge> = doc
        .edges()
        .into_iter()
        .filter(|e| e.kind.is_block_link() && e.origin == crate::model::LinkOrigin::Explicit)
        .collect();
    if edges.is_empty() {
        return None;
    }
    let items: Vec<serde_json::Value> = edges
        .into_iter()
        .map(|e| {
            serde_json::json!({
                "from": e.from,
                "to": e.to,
                "type": e.kind.as_str(),
            })
        })
        .collect();
    Some(serde_json::Value::Array(items))
}

/// Render the complete canonical note file (frontmatter + body).
pub fn render_note(doc: &NoteDoc) -> Result<String> {
    let meta = doc.meta()?;
    let mut fm = frontmatter_for(&meta);
    match explicit_block_links_json(doc) {
        Some(links) => {
            fm.extra.insert("block_links".into(), links);
        }
        None => {
            fm.extra.remove("block_links");
        }
    }
    match sections_json(doc) {
        Some(sections) => {
            fm.extra.insert("sections".into(), sections);
        }
        None => {
            fm.extra.remove("sections");
        }
    }
    let body = render_body(doc);
    Ok(render_file(&fm, &body))
}

/// Sections as frontmatter JSON: `[{id, name, summary}]` (summary optional).
pub fn sections_json(doc: &NoteDoc) -> Option<serde_json::Value> {
    let sections = doc.sections();
    if sections.is_empty() {
        return None;
    }
    let items: Vec<serde_json::Value> = sections
        .iter()
        .map(|s| {
            let mut obj = serde_json::json!({ "id": s.id, "name": s.name });
            if let Some(summary) = &s.summary {
                if !summary.trim().is_empty() {
                    obj["summary"] = serde_json::Value::String(summary.clone());
                }
            }
            obj
        })
        .collect();
    Some(serde_json::Value::Array(items))
}

/// Sidecar JSON (`<note>.md.json`) content.
#[derive(Debug, Clone, Serialize)]
pub struct Sidecar {
    pub schema: u32,
    pub id: String,
    pub title: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note_type: Option<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub created: String,
    pub updated: String,
    pub block_count: usize,
    pub links: Vec<SidecarLink>,
    pub history: SidecarHistory,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SidecarLink {
    pub target: String,
    pub kind: String,
    pub count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SidecarHistory {
    pub moments: usize,
    pub note_moments: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_moment_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_note_moment_at: Option<i64>,
}

pub fn sidecar_for(doc: &NoteDoc) -> Result<Sidecar> {
    let meta = doc.meta()?;
    let body = render_body(doc);
    let mut links: Vec<SidecarLink> = Vec::new();
    let mut push_link = |target: String, kind: String, anchor: Option<String>| {
        if let Some(existing) = links
            .iter_mut()
            .find(|l| l.target == target && l.kind == kind && l.anchor == anchor)
        {
            existing.count += 1;
        } else {
            links.push(SidecarLink {
                target,
                kind,
                count: 1,
                anchor,
            });
        }
    };
    for link in extract_wikilinks(&body) {
        push_link(
            link.target,
            link.kind.as_str().to_string(),
            link.anchor.map(|a| a.key()),
        );
    }
    for rel in extract_frontmatter_relations(&meta.extra) {
        push_link(rel.target, rel.kind, None);
    }
    let moments = doc.moments();
    let note_moments: Vec<NoteMoment> = doc.note_moments();
    let block_count = doc.order().len();
    Ok(Sidecar {
        schema: 1,
        id: meta.id,
        title: meta.title,
        path: meta.path,
        note_type: meta.note_type,
        tags: meta.tags,
        aliases: meta.aliases,
        created: meta.created,
        updated: meta.updated,
        block_count,
        links,
        history: SidecarHistory {
            moments: moments.len(),
            note_moments: note_moments.len(),
            latest_moment_at: moments.last().map(|m| m.created_at),
            latest_note_moment_at: note_moments.last().map(|m| m.created_at),
        },
    })
}

/// Write bytes to `path` atomically (temp file in the same directory +
/// rename). Returns `true` if the file was written, `false` if the existing
/// content was already byte-identical.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<bool> {
    if let Ok(existing) = std::fs::read(path) {
        if existing == bytes {
            return Ok(false);
        }
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let n = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(".{file_name}.tmp-{}-{n}", std::process::id());
    let tmp_path = path.with_file_name(tmp_name);
    let write_result = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        std::fs::rename(&tmp_path, path)?;
        Ok(())
    })();
    if let Err(e) = write_result {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(AswatthaError::Io(e));
    }
    Ok(true)
}

/// Write the Markdown projection and sidecar for a document. Returns whether
/// the Markdown file changed on disk.
pub fn project_doc(vault_root: &Path, doc: &NoteDoc) -> Result<bool> {
    let meta = doc.meta()?;
    if meta.path.is_empty() {
        return Err(AswatthaError::Other(format!(
            "note {} has no vault path",
            meta.id
        )));
    }
    let md = render_note(doc)?;
    let md_path = vault_root.join(&meta.path);
    let changed = write_atomic(&md_path, md.as_bytes())?;
    let sidecar = serde_json::to_string_pretty(&sidecar_for(doc)?)?;
    let sidecar_path = vault_root.join(format!("{}.json", meta.path));
    write_atomic(&sidecar_path, sidecar.as_bytes())?;
    Ok(changed)
}

/// Remove the projected file and sidecar for a note path.
pub fn remove_projection(vault_root: &Path, rel_path: &str) -> Result<()> {
    let md_path = vault_root.join(rel_path);
    if md_path.exists() {
        std::fs::remove_file(&md_path)?;
    }
    let sidecar_path = vault_root.join(format!("{rel_path}.json"));
    if sidecar_path.exists() {
        std::fs::remove_file(&sidecar_path)?;
    }
    Ok(())
}
