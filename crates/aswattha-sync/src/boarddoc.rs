//! Board documents: one Loro doc per edgeless canvas board.
//!
//! The canvas record contract (ORIG-42) maps onto this doc as `meta` (id,
//! title, timestamps) plus `items`: record id -> JSON record. Record z-order
//! and geometry live inside each record (fractional index), so sync treats
//! boards exactly like notes: one doc, per-doc deltas, CRDT merge.

use std::borrow::Cow;
use std::collections::BTreeMap;

use loro::{ExportMode, LoroDoc, LoroMap, VersionVector};
use serde_json::Value as JsonValue;

use crate::docutil::{read_i64, read_json, read_str, string_map};
use crate::error::{Result, SyncError};
use crate::vv::VvSummary;

const META: &str = "meta";
const ITEMS: &str = "items";

/// A board's CRDT document.
#[derive(Clone)]
pub struct BoardDoc {
    doc: LoroDoc,
    id: String,
}

impl std::fmt::Debug for BoardDoc {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BoardDoc").field("id", &self.id).finish()
    }
}

impl BoardDoc {
    pub fn new(id: &str, title: &str, now_ms: i64) -> Result<Self> {
        let doc = LoroDoc::new();
        let board = BoardDoc {
            doc,
            id: id.to_string(),
        };
        let meta = board.map(META);
        meta.insert("schema", 1i64).map_err(SyncError::loro)?;
        meta.insert("id", id).map_err(SyncError::loro)?;
        meta.insert("title", title).map_err(SyncError::loro)?;
        meta.insert("created_at_ms", now_ms)
            .map_err(SyncError::loro)?;
        meta.insert("updated_at_ms", now_ms)
            .map_err(SyncError::loro)?;
        board.commit();
        Ok(board)
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        let doc = LoroDoc::from_snapshot(bytes).map_err(SyncError::loro)?;
        let meta = doc.get_map(META);
        let id = read_str(&meta, "id")
            .ok_or_else(|| SyncError::Other("board document has no meta.id".into()))?;
        Ok(BoardDoc { doc, id })
    }

    pub fn from_doc(doc: LoroDoc) -> Result<Self> {
        let meta = doc.get_map(META);
        let id = read_str(&meta, "id")
            .ok_or_else(|| SyncError::Other("board document has no meta.id".into()))?;
        Ok(BoardDoc { doc, id })
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn to_bytes(&self) -> Result<Vec<u8>> {
        self.commit();
        self.doc
            .export(ExportMode::Snapshot)
            .map_err(SyncError::loro)
    }

    pub fn commit(&self) {
        self.doc.commit();
    }

    pub fn import(&self, bytes: &[u8]) -> Result<()> {
        self.doc.import(bytes).map_err(SyncError::loro)?;
        self.commit();
        Ok(())
    }

    pub fn version_vector(&self) -> VersionVector {
        self.doc.oplog_vv()
    }

    pub fn vv_summary(&self) -> VvSummary {
        VvSummary::from_vv(&self.version_vector())
    }

    pub fn export_updates(&self, since: &VersionVector) -> Result<Vec<u8>> {
        self.commit();
        self.doc
            .export(ExportMode::Updates {
                from: Cow::Borrowed(since),
            })
            .map_err(SyncError::loro)
    }

    pub fn export_snapshot(&self) -> Result<Vec<u8>> {
        self.to_bytes()
    }

    fn map(&self, name: &str) -> LoroMap {
        self.doc.get_map(name)
    }

    pub fn title(&self) -> String {
        read_str(&self.map(META), "title").unwrap_or_default()
    }

    pub fn created_at_ms(&self) -> i64 {
        read_i64(&self.map(META), "created_at_ms").unwrap_or(0)
    }

    pub fn updated_at_ms(&self) -> i64 {
        read_i64(&self.map(META), "updated_at_ms").unwrap_or(0)
    }

    fn touch(&self, now_ms: i64) -> Result<()> {
        self.map(META)
            .insert("updated_at_ms", now_ms)
            .map_err(SyncError::loro)?;
        Ok(())
    }

    pub fn set_title(&self, title: &str, now_ms: i64) -> Result<()> {
        self.map(META)
            .insert("title", title)
            .map_err(SyncError::loro)?;
        self.touch(now_ms)?;
        self.commit();
        Ok(())
    }

    pub fn upsert_item(&self, item_id: &str, item: &JsonValue, now_ms: i64) -> Result<()> {
        let json = serde_json::to_string(item)?;
        self.map(ITEMS)
            .insert(item_id, json.as_str())
            .map_err(SyncError::loro)?;
        self.touch(now_ms)?;
        self.commit();
        Ok(())
    }

    pub fn remove_item(&self, item_id: &str, now_ms: i64) -> Result<()> {
        self.map(ITEMS).delete(item_id).map_err(SyncError::loro)?;
        self.touch(now_ms)?;
        self.commit();
        Ok(())
    }

    pub fn item(&self, item_id: &str) -> Option<JsonValue> {
        read_json::<JsonValue>(&self.map(ITEMS), item_id)
    }

    pub fn items(&self) -> BTreeMap<String, JsonValue> {
        string_map(&self.map(ITEMS))
            .into_iter()
            .filter_map(|(k, v)| serde_json::from_str(&v).ok().map(|j| (k, j)))
            .collect()
    }

    /// Portable readable projection written to `boards/<id>.json`.
    pub fn to_json(&self) -> Result<JsonValue> {
        let items: serde_json::Map<String, JsonValue> = self.items().into_iter().collect();
        Ok(serde_json::json!({
            "schema": 1,
            "id": self.id,
            "title": self.title(),
            "created_at_ms": self.created_at_ms(),
            "updated_at_ms": self.updated_at_ms(),
            "items": items,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn board_doc_items_and_projection() {
        let b = BoardDoc::new("board-1", "Ideas", 100).unwrap();
        b.upsert_item(
            "card-1",
            &serde_json::json!({"x": 10, "y": 20, "text": "hi"}),
            200,
        )
        .unwrap();
        b.upsert_item("card-2", &serde_json::json!({"x": 30, "y": 40}), 201)
            .unwrap();
        let loaded = BoardDoc::from_bytes(&b.to_bytes().unwrap()).unwrap();
        assert_eq!(loaded.id(), "board-1");
        assert_eq!(loaded.title(), "Ideas");
        assert_eq!(loaded.items().len(), 2);
        let json = loaded.to_json().unwrap();
        assert_eq!(json["items"]["card-1"]["text"], "hi");
        loaded.remove_item("card-2", 300).unwrap();
        assert_eq!(loaded.items().len(), 1);
    }

    #[test]
    fn concurrent_board_edits_converge() {
        let base = BoardDoc::new("b", "Board", 1).unwrap();
        let a = BoardDoc::from_bytes(&base.to_bytes().unwrap()).unwrap();
        let b = BoardDoc::from_bytes(&base.to_bytes().unwrap()).unwrap();
        a.upsert_item("one", &serde_json::json!({"x": 1}), 10)
            .unwrap();
        b.upsert_item("two", &serde_json::json!({"x": 2}), 20)
            .unwrap();
        let av = a.version_vector();
        let bv = b.version_vector();
        a.import(&b.export_updates(&av).unwrap()).unwrap();
        b.import(&a.export_updates(&bv).unwrap()).unwrap();
        assert_eq!(a.items(), b.items());
        assert_eq!(a.items().len(), 2);
    }
}
