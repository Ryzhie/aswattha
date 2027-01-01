//! The Loro document for one note: the CRDT source of truth that the
//! projector renders to Markdown.
//!
//! Root containers:
//! * `meta` — note metadata (id, title, type, tags, aliases, timestamps,
//!   unknown frontmatter fields, vault-relative path)
//! * `order` — ordered list of placed block ids
//! * `choices` — block id -> chosen take id (the choice lives on the pointer)
//! * `blocks` — block id -> JSON `BlockMeta` (take fan, default take)
//! * `texts` — take id -> mergeable `LoroText` (one mutable text per take)
//! * `moments` — moment id -> JSON `Moment` (append-only full-text snapshots)
//! * `note_moments` — note-moment id -> JSON `NoteMoment` (ids and positions)
//! * `edges` — edge id -> JSON `Edge` (block lineage)
//! * `tokens` — take id -> JSON `Vec<Token>` (derived on write, recomputable)
//! * `marks` — take id -> JSON `Vec<MarkSpan>` (derived on write, recomputable)

use std::borrow::Cow;
use std::collections::BTreeMap;

use loro::{
    Container, ExportMode, LoroDoc, LoroList, LoroMap, LoroText, LoroValue, ValueOrContainer,
    VersionVector,
};

use crate::error::{AswatthaError, Result};
use crate::model::{BlockMeta, Edge, Fork, Lens, Moment, NoteMeta, NoteMoment, TakeMeta};
use crate::ulid::new_prefixed;

const META: &str = "meta";
const ORDER: &str = "order";
const CHOICES: &str = "choices";
const BLOCKS: &str = "blocks";
const TEXTS: &str = "texts";
const MOMENTS: &str = "moments";
const NOTE_MOMENTS: &str = "note_moments";
const EDGES: &str = "edges";
const TOKENS: &str = "tokens";
const MARKS: &str = "marks";
const LENSES: &str = "lenses";
const FORKS: &str = "forks";
const SECTIONS: &str = "sections";
const TRASH: &str = "trash";

/// A note's CRDT document.
#[derive(Clone)]
pub struct NoteDoc {
    doc: LoroDoc,
    id: String,
}

impl std::fmt::Debug for NoteDoc {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NoteDoc").field("id", &self.id).finish()
    }
}

impl NoteDoc {
    /// Create a fresh note document with the given metadata.
    pub fn new(meta: &NoteMeta) -> Result<Self> {
        let doc = LoroDoc::new();
        let note = NoteDoc {
            doc,
            id: meta.id.clone(),
        };
        note.write_meta(meta)?;
        note.commit();
        Ok(note)
    }

    /// Load a note document from a Loro snapshot.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        let doc = LoroDoc::from_snapshot(bytes).map_err(AswatthaError::loro)?;
        let meta = doc.get_map(META);
        let id = read_str(&meta, "id")
            .ok_or_else(|| AswatthaError::Other("note document has no meta.id".into()))?;
        Ok(NoteDoc { doc, id })
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    /// Serialize the full document (history included) as a snapshot.
    pub fn to_bytes(&self) -> Result<Vec<u8>> {
        self.doc.commit();
        self.doc
            .export(ExportMode::Snapshot)
            .map_err(AswatthaError::loro)
    }

    pub fn commit(&self) {
        self.doc.commit();
    }

    /// Import a snapshot or update blob into this document.
    pub fn import(&self, bytes: &[u8]) -> Result<()> {
        self.doc.import(bytes).map_err(AswatthaError::loro)?;
        Ok(())
    }

    pub fn version_vector(&self) -> VersionVector {
        self.doc.oplog_vv()
    }

    /// Export incremental updates since `since` (for sync).
    pub fn export_updates(&self, since: &VersionVector) -> Result<Vec<u8>> {
        self.doc.commit();
        self.doc
            .export(ExportMode::Updates {
                from: Cow::Borrowed(since),
            })
            .map_err(AswatthaError::loro)
    }

    /// Export everything since the beginning (all ops as an update blob).
    pub fn export_all_updates(&self) -> Result<Vec<u8>> {
        let empty = VersionVector::new();
        self.export_updates(&empty)
    }

    // ----- meta ---------------------------------------------------------

    fn map(&self, name: &str) -> LoroMap {
        self.doc.get_map(name)
    }

    fn list(&self, name: &str) -> LoroList {
        self.doc.get_list(name)
    }

    pub fn meta(&self) -> Result<NoteMeta> {
        let m = self.map(META);
        let id = read_str(&m, "id")
            .ok_or_else(|| AswatthaError::Other("note document has no meta.id".into()))?;
        let title = read_str(&m, "title").unwrap_or_default();
        let note_type = read_str(&m, "type");
        let tags = read_json(&m, "tags").unwrap_or_default();
        let aliases = read_json(&m, "aliases").unwrap_or_default();
        let extra = read_json(&m, "extra").unwrap_or_default();
        let created_ms = read_i64(&m, "created_ms").unwrap_or(0);
        let updated_ms = read_i64(&m, "updated_ms").unwrap_or(created_ms);
        let created =
            read_str(&m, "created").unwrap_or_else(|| crate::ulid::format_rfc3339(created_ms));
        let updated =
            read_str(&m, "updated").unwrap_or_else(|| crate::ulid::format_rfc3339(updated_ms));
        let path = read_str(&m, "path").unwrap_or_default();
        Ok(NoteMeta {
            id,
            title,
            note_type,
            tags,
            aliases,
            created,
            updated,
            created_ms,
            updated_ms,
            extra,
            path,
        })
    }

    pub fn write_meta(&self, meta: &NoteMeta) -> Result<()> {
        let m = self.map(META);
        m.insert("id", meta.id.as_str())
            .map_err(AswatthaError::loro)?;
        m.insert("title", meta.title.as_str())
            .map_err(AswatthaError::loro)?;
        match &meta.note_type {
            Some(t) => m.insert("type", t.as_str()).map_err(AswatthaError::loro)?,
            None => m.delete("type").map_err(AswatthaError::loro)?,
        }
        let tags = serde_json::to_string(&meta.tags)?;
        m.insert("tags", tags.as_str())
            .map_err(AswatthaError::loro)?;
        let aliases = serde_json::to_string(&meta.aliases)?;
        m.insert("aliases", aliases.as_str())
            .map_err(AswatthaError::loro)?;
        m.insert("created", meta.created.as_str())
            .map_err(AswatthaError::loro)?;
        m.insert("updated", meta.updated.as_str())
            .map_err(AswatthaError::loro)?;
        m.insert("created_ms", meta.created_ms)
            .map_err(AswatthaError::loro)?;
        m.insert("updated_ms", meta.updated_ms)
            .map_err(AswatthaError::loro)?;
        let extra = serde_json::to_string(&meta.extra)?;
        m.insert("extra", extra.as_str())
            .map_err(AswatthaError::loro)?;
        m.insert("path", meta.path.as_str())
            .map_err(AswatthaError::loro)?;
        self.commit();
        Ok(())
    }

    /// Update only the `updated` timestamps (ms + RFC 3339 string).
    pub fn touch(&self, now_ms: i64) -> Result<()> {
        let m = self.map(META);
        m.insert("updated_ms", now_ms)
            .map_err(AswatthaError::loro)?;
        m.insert("updated", crate::ulid::format_rfc3339(now_ms).as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    // ----- order / choices ---------------------------------------------

    pub fn order(&self) -> Vec<String> {
        let value = self.list(ORDER).get_deep_value();
        match value {
            LoroValue::List(items) => items
                .as_ref()
                .iter()
                .filter_map(|v| match v {
                    LoroValue::String(s) => Some(string_value(s)),
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        }
    }

    pub fn set_order(&self, ids: &[String]) -> Result<()> {
        let list = self.list(ORDER);
        list.clear().map_err(AswatthaError::loro)?;
        for id in ids {
            list.push(id.as_str()).map_err(AswatthaError::loro)?;
        }
        Ok(())
    }

    pub fn insert_order_at(&self, position: usize, block_id: &str) -> Result<usize> {
        let list = self.list(ORDER);
        let pos = position.min(list.len());
        list.insert(pos, block_id).map_err(AswatthaError::loro)?;
        Ok(pos)
    }

    pub fn remove_order_at(&self, position: usize) -> Result<()> {
        let list = self.list(ORDER);
        list.delete(position, 1).map_err(AswatthaError::loro)?;
        Ok(())
    }

    pub fn choices(&self) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        self.map(CHOICES).for_each(|k, v| {
            if let Some(s) = value_as_str(&v) {
                out.insert(k.to_string(), s);
            }
        });
        out
    }

    pub fn set_choice(&self, block_id: &str, take_id: &str) -> Result<()> {
        self.map(CHOICES)
            .insert(block_id, take_id)
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    pub fn clear_choice(&self, block_id: &str) -> Result<()> {
        self.map(CHOICES)
            .delete(block_id)
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    // ----- blocks -------------------------------------------------------

    pub fn blocks(&self) -> BTreeMap<String, BlockMeta> {
        let mut out = BTreeMap::new();
        self.map(BLOCKS).for_each(|k, v| {
            if let Some(s) = value_as_str(&v) {
                if let Ok(meta) = serde_json::from_str::<BlockMeta>(&s) {
                    out.insert(k.to_string(), meta);
                }
            }
        });
        out
    }

    pub fn block(&self, block_id: &str) -> Option<BlockMeta> {
        self.blocks().remove(block_id)
    }

    pub fn put_block_meta(&self, meta: &BlockMeta) -> Result<()> {
        let json = serde_json::to_string(meta)?;
        self.map(BLOCKS)
            .insert(meta.id.as_str(), json.as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    // ----- texts --------------------------------------------------------

    pub fn take_text(&self, take_id: &str) -> Option<String> {
        let map = self.map(TEXTS);
        match map.get(take_id) {
            Some(ValueOrContainer::Container(Container::Text(t))) => Some(t.to_string()),
            Some(ValueOrContainer::Value(LoroValue::String(s))) => Some(string_value(&s)),
            _ => None,
        }
    }

    pub fn set_take_text(&self, take_id: &str, text: &str) -> Result<()> {
        let map = self.map(TEXTS);
        let handle: LoroText = map
            .ensure_mergeable_text(take_id)
            .map_err(AswatthaError::loro)?;
        handle
            .update(text, Default::default())
            .map_err(AswatthaError::loro)?;
        self.write_take_derived(take_id, text)?;
        Ok(())
    }

    /// Recompute and store tokens and inline marks for a take ("tokenise on
    /// write"). They are derived from the text and can always be recomputed.
    fn write_take_derived(&self, take_id: &str, text: &str) -> Result<()> {
        let tokens = crate::tokenize::tokenize(text);
        let tokens_json = serde_json::to_string(&tokens)?;
        self.map(TOKENS)
            .insert(take_id, tokens_json.as_str())
            .map_err(AswatthaError::loro)?;
        let marks = crate::marks::parse_marks(text);
        let marks_json = serde_json::to_string(&marks)?;
        self.map(MARKS)
            .insert(take_id, marks_json.as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    /// Tokens stored for a take, recomputed from the text when absent (e.g.
    /// documents written before tokenisation existed).
    pub fn take_tokens(&self, take_id: &str) -> Vec<crate::tokenize::Token> {
        if let Some(s) = read_str(&self.map(TOKENS), take_id) {
            if let Ok(tokens) = serde_json::from_str(&s) {
                return tokens;
            }
        }
        self.take_text(take_id)
            .map(|t| crate::tokenize::tokenize(&t))
            .unwrap_or_default()
    }

    /// Inline mark spans stored for a take, recomputed when absent.
    pub fn take_marks(&self, take_id: &str) -> Vec<crate::marks::MarkSpan> {
        if let Some(s) = read_str(&self.map(MARKS), take_id) {
            if let Ok(marks) = serde_json::from_str(&s) {
                return marks;
            }
        }
        self.take_text(take_id)
            .map(|t| crate::marks::parse_marks(&t))
            .unwrap_or_default()
    }

    /// Read the text of a take's LoroText container without creating it.
    pub fn take_texts(&self) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        let map = self.map(TEXTS);
        map.for_each(|k, v| {
            let text = match v {
                ValueOrContainer::Container(Container::Text(t)) => Some(t.to_string()),
                ValueOrContainer::Value(LoroValue::String(s)) => Some(string_value(&s)),
                _ => None,
            };
            if let Some(t) = text {
                out.insert(k.to_string(), t);
            }
        });
        out
    }

    // ----- moments ------------------------------------------------------

    pub fn moments(&self) -> Vec<Moment> {
        let mut out = Vec::new();
        self.map(MOMENTS).for_each(|_, v| {
            if let Some(s) = value_as_str(&v) {
                if let Ok(m) = serde_json::from_str::<Moment>(&s) {
                    out.push(m);
                }
            }
        });
        out.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        out
    }

    pub fn append_moment(&self, moment: &Moment) -> Result<()> {
        let json = serde_json::to_string(moment)?;
        self.map(MOMENTS)
            .insert(moment.id.as_str(), json.as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    pub fn delete_moment(&self, moment_id: &str) -> Result<()> {
        self.map(MOMENTS)
            .delete(moment_id)
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    // ----- note moments -------------------------------------------------

    pub fn note_moments(&self) -> Vec<NoteMoment> {
        let mut out = Vec::new();
        self.map(NOTE_MOMENTS).for_each(|_, v| {
            if let Some(s) = value_as_str(&v) {
                if let Ok(m) = serde_json::from_str::<NoteMoment>(&s) {
                    out.push(m);
                }
            }
        });
        out.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        out
    }

    pub fn append_note_moment(&self, moment: &NoteMoment) -> Result<()> {
        let json = serde_json::to_string(moment)?;
        self.map(NOTE_MOMENTS)
            .insert(moment.id.as_str(), json.as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    // ----- edges --------------------------------------------------------

    pub fn edges(&self) -> Vec<Edge> {
        let mut out = Vec::new();
        self.map(EDGES).for_each(|_, v| {
            if let Some(s) = value_as_str(&v) {
                if let Ok(e) = serde_json::from_str::<Edge>(&s) {
                    out.push(e);
                }
            }
        });
        out.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        out
    }

    pub fn add_edge(&self, edge: &Edge) -> Result<()> {
        let json = serde_json::to_string(edge)?;
        self.map(EDGES)
            .insert(edge.id.as_str(), json.as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    pub fn remove_edge(&self, edge_id: &str) -> Result<bool> {
        let existed = self.edges().iter().any(|e| e.id == edge_id);
        if !existed {
            return Ok(false);
        }
        self.map(EDGES)
            .delete(edge_id)
            .map_err(AswatthaError::loro)?;
        Ok(true)
    }

    // ----- lenses / forks -----------------------------------------------

    pub fn lenses(&self) -> Vec<Lens> {
        let mut out = Vec::new();
        self.map(LENSES).for_each(|_, v| {
            if let Some(s) = value_as_str(&v) {
                if let Ok(l) = serde_json::from_str::<Lens>(&s) {
                    out.push(l);
                }
            }
        });
        out.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        out
    }

    pub fn put_lens(&self, lens: &Lens) -> Result<()> {
        let json = serde_json::to_string(lens)?;
        self.map(LENSES)
            .insert(lens.id.as_str(), json.as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    pub fn forks(&self) -> Vec<Fork> {
        let mut out = Vec::new();
        self.map(FORKS).for_each(|_, v| {
            if let Some(s) = value_as_str(&v) {
                if let Ok(f) = serde_json::from_str::<Fork>(&s) {
                    out.push(f);
                }
            }
        });
        out.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        out
    }

    pub fn add_fork(&self, fork: &Fork) -> Result<()> {
        let json = serde_json::to_string(fork)?;
        self.map(FORKS)
            .insert(fork.id.as_str(), json.as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    // ----- sections ----------------------------------------------------

    pub fn sections(&self) -> Vec<crate::model::SectionMeta> {
        let mut out = Vec::new();
        self.map(SECTIONS).for_each(|_, v| {
            if let Some(s) = value_as_str(&v) {
                if let Ok(sec) = serde_json::from_str::<crate::model::SectionMeta>(&s) {
                    out.push(sec);
                }
            }
        });
        out.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
        out
    }

    pub fn put_section(&self, section: &crate::model::SectionMeta) -> Result<()> {
        let json = serde_json::to_string(section)?;
        self.map(SECTIONS)
            .insert(section.id.as_str(), json.as_str())
            .map_err(AswatthaError::loro)?;
        self.commit();
        Ok(())
    }

    pub fn remove_section(&self, section_id: &str) -> Result<()> {
        self.map(SECTIONS)
            .delete(section_id)
            .map_err(AswatthaError::loro)?;
        self.commit();
        Ok(())
    }

    /// Set (or clear) the section on an existing block.
    pub fn set_block_section(&self, block_id: &str, section: Option<&str>) -> Result<()> {
        let Some(meta) = self.block(block_id) else {
            return Err(AswatthaError::BlockNotFound(block_id.to_string()));
        };
        let mut meta = meta;
        meta.section = section.map(|s| s.to_string());
        self.put_block_meta(&meta)
    }

    // ----- compound helpers --------------------------------------------

    /// Create a new block with a single take, not yet placed in the order list.
    pub fn create_block(&self, text: &str, now_ms: i64) -> Result<(BlockMeta, TakeMeta)> {
        let block_id = new_prefixed("blk_");
        let take_id = new_prefixed("tak_");
        let meta = BlockMeta::new(&block_id, &take_id, now_ms);
        let take = meta.takes[0].clone();
        self.put_block_meta(&meta)?;
        self.set_choice(&block_id, &take_id)?;
        self.set_take_text(&take_id, text)?;
        Ok((meta, take))
    }

    /// Create a new block with a single take at `position` and insert it into
    /// the order list.
    pub fn add_block_at(
        &self,
        position: usize,
        text: &str,
        now_ms: i64,
    ) -> Result<(BlockMeta, TakeMeta)> {
        let (meta, take) = self.create_block(text, now_ms)?;
        self.insert_order_at(position, &meta.id)?;
        Ok((meta, take))
    }

    /// Remove a block from the order list and its choice. The block meta,
    /// take texts, and moments stay in the document as history.
    pub fn unplace_block(&self, block_id: &str) -> Result<Option<usize>> {
        let order = self.order();
        let Some(pos) = order.iter().position(|id| id == block_id) else {
            return Ok(None);
        };
        self.remove_order_at(pos)?;
        self.clear_choice(block_id)?;
        Ok(Some(pos))
    }

    // ----- trash (undo records for deleted blocks) -----------------------

    pub fn trash_put(&self, block_id: &str, record: &crate::model::TrashRecord) -> Result<()> {
        let json = serde_json::to_string(record)?;
        self.map(TRASH)
            .insert(block_id, json.as_str())
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    pub fn trash_get(&self, block_id: &str) -> Option<crate::model::TrashRecord> {
        read_json(&self.map(TRASH), block_id)
    }

    pub fn trash_remove(&self, block_id: &str) -> Result<()> {
        self.map(TRASH)
            .delete(block_id)
            .map_err(AswatthaError::loro)?;
        Ok(())
    }

    /// Move a placed block to a new index in the order list.
    pub fn move_block(&self, block_id: &str, new_index: usize) -> Result<bool> {
        let mut order = self.order();
        let Some(pos) = order.iter().position(|id| id == block_id) else {
            return Ok(false);
        };
        let id = order.remove(pos);
        let target = new_index.min(order.len());
        order.insert(target, id);
        self.set_order(&order)?;
        Ok(true)
    }
}

fn value_as_str(v: &ValueOrContainer) -> Option<String> {
    match v {
        ValueOrContainer::Value(LoroValue::String(s)) => Some(string_value(s)),
        _ => None,
    }
}

fn string_value(s: &loro::LoroStringValue) -> String {
    let t: &str = s.as_ref();
    t.to_string()
}

fn read_str(map: &LoroMap, key: &str) -> Option<String> {
    match map.get(key) {
        Some(ValueOrContainer::Value(LoroValue::String(s))) => Some(string_value(&s)),
        _ => None,
    }
}

fn read_i64(map: &LoroMap, key: &str) -> Option<i64> {
    match map.get(key) {
        Some(ValueOrContainer::Value(LoroValue::I64(v))) => Some(v),
        Some(ValueOrContainer::Value(LoroValue::Double(v))) => Some(v as i64),
        _ => None,
    }
}

fn read_json<T: serde::de::DeserializeOwned>(map: &LoroMap, key: &str) -> Option<T> {
    let s = read_str(map, key)?;
    serde_json::from_str(&s).ok()
}
