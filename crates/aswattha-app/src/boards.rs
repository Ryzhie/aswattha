//! Board documents: the edgeless canvas store.
//!
//! One board is one Loro document with the same container layout as
//! `aswattha_sync::BoardDoc` (`meta` map: schema/id/title/timestamps; `items`
//! map: record id -> JSON string), stored at
//! `.aswattha/sync/boards/<hex(id)>.loro` and projected to
//! `boards/<id>.json` for people and tools. The app writes both, so the sync
//! layer picks boards up without a migration and a board file written by
//! hand (or imported) is adopted into a Loro doc on first read.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use aswattha_core::projector::write_atomic;
use aswattha_core::ulid;
use loro::{ExportMode, LoroDoc, LoroMap, LoroValue, ValueOrContainer};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::{AppError, AppResult};

const META: &str = "meta";
const ITEMS: &str = "items";
/// Reserved record that carries board-level fields the CRDT meta map does not
/// own yet (currently `mode`: `board` | `moodboard`).
pub const META_ITEM_ID: &str = "__meta__";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BoardSummary {
    pub id: String,
    pub title: String,
    pub mode: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub item_count: usize,
}

/// The readable projection of a board (`boards/<id>.json`) and the payload the
/// app sends back to save. Mirrors `aswattha_sync::BoardDoc::to_json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardFile {
    #[serde(default = "default_schema")]
    pub schema: i64,
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub created_at_ms: i64,
    #[serde(default)]
    pub updated_at_ms: i64,
    #[serde(default)]
    pub items: BTreeMap<String, JsonValue>,
}

fn default_schema() -> i64 {
    1
}

pub fn validate_board_id(id: &str) -> AppResult<()> {
    let ok = !id.is_empty()
        && id.len() <= 96
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains("..")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if ok {
        Ok(())
    } else {
        Err(AppError::InvalidBoardId(id.to_string()))
    }
}

pub fn boards_dir(root: &Path) -> PathBuf {
    root.join("boards")
}

pub fn board_json_path(root: &Path, id: &str) -> PathBuf {
    boards_dir(root).join(format!("{id}.json"))
}

/// Same location as `aswattha_sync::SyncStore::boards_docs_dir`.
pub fn board_docs_dir(root: &Path) -> PathBuf {
    root.join(".aswattha").join("sync").join("boards")
}

/// Same location as `aswattha_sync::SyncStore::board_doc_path`.
pub fn board_doc_path(root: &Path, id: &str) -> PathBuf {
    board_docs_dir(root).join(format!("{}.loro", hex::encode(id.as_bytes())))
}

fn loro_err(e: impl std::fmt::Display) -> AppError {
    AppError::Loro(e.to_string())
}

fn meta_str(map: &LoroMap, key: &str) -> Option<String> {
    match map.get(key) {
        Some(ValueOrContainer::Value(LoroValue::String(s))) => Some(s.as_ref().to_string()),
        _ => None,
    }
}

fn meta_i64(map: &LoroMap, key: &str) -> Option<i64> {
    match map.get(key) {
        Some(ValueOrContainer::Value(LoroValue::I64(v))) => Some(v),
        Some(ValueOrContainer::Value(LoroValue::Double(v))) => Some(v as i64),
        _ => None,
    }
}

fn read_items(doc: &LoroDoc) -> BTreeMap<String, JsonValue> {
    let mut out = BTreeMap::new();
    doc.get_map(ITEMS).for_each(|k, v| {
        if let ValueOrContainer::Value(LoroValue::String(s)) = v {
            if let Ok(parsed) = serde_json::from_str::<JsonValue>(&s) {
                out.insert(k.to_string(), parsed);
            }
        }
    });
    out
}

fn new_doc(id: &str, title: &str, created_at_ms: i64, updated_at_ms: i64) -> AppResult<LoroDoc> {
    let doc = LoroDoc::new();
    let meta = doc.get_map(META);
    meta.insert("schema", 1i64).map_err(loro_err)?;
    meta.insert("id", id).map_err(loro_err)?;
    meta.insert("title", title).map_err(loro_err)?;
    meta.insert("created_at_ms", created_at_ms)
        .map_err(loro_err)?;
    meta.insert("updated_at_ms", updated_at_ms)
        .map_err(loro_err)?;
    doc.commit();
    Ok(doc)
}

fn doc_from_file(file: &BoardFile) -> AppResult<LoroDoc> {
    let doc = new_doc(
        &file.id,
        &file.title,
        file.created_at_ms,
        file.updated_at_ms,
    )?;
    let items = doc.get_map(ITEMS);
    for (key, value) in &file.items {
        let json = serde_json::to_string(value)?;
        items.insert(key.as_str(), json.as_str()).map_err(loro_err)?;
    }
    doc.commit();
    Ok(doc)
}

fn file_from_doc(doc: &LoroDoc) -> BoardFile {
    let meta = doc.get_map(META);
    BoardFile {
        schema: 1,
        id: meta_str(&meta, "id").unwrap_or_default(),
        title: meta_str(&meta, "title").unwrap_or_default(),
        created_at_ms: meta_i64(&meta, "created_at_ms").unwrap_or(0),
        updated_at_ms: meta_i64(&meta, "updated_at_ms").unwrap_or(0),
        items: read_items(doc),
    }
}

fn mode_of(items: &BTreeMap<String, JsonValue>) -> String {
    items
        .get(META_ITEM_ID)
        .and_then(|meta| meta.pointer("/payload/mode"))
        .and_then(JsonValue::as_str)
        .unwrap_or("board")
        .to_string()
}

fn summary_from_file(file: &BoardFile) -> BoardSummary {
    BoardSummary {
        id: file.id.clone(),
        title: file.title.clone(),
        mode: mode_of(&file.items),
        created_at_ms: file.created_at_ms,
        updated_at_ms: file.updated_at_ms,
        item_count: file
            .items
            .keys()
            .filter(|key| key.as_str() != META_ITEM_ID)
            .count(),
    }
}

fn load_doc(root: &Path, id: &str) -> AppResult<Option<LoroDoc>> {
    let path = board_doc_path(root, id);
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&path)?;
    let doc = LoroDoc::from_snapshot(&bytes).map_err(loro_err)?;
    Ok(Some(doc))
}

fn load_file(root: &Path, id: &str) -> AppResult<Option<BoardFile>> {
    if let Some(doc) = load_doc(root, id)? {
        let mut file = file_from_doc(&doc);
        if file.id.is_empty() {
            file.id = id.to_string();
        }
        return Ok(Some(file));
    }
    let path = board_json_path(root, id);
    if path.exists() {
        let raw = fs::read_to_string(&path)?;
        let mut file: BoardFile = serde_json::from_str(&raw)?;
        if file.id.is_empty() {
            file.id = id.to_string();
        }
        return Ok(Some(file));
    }
    Ok(None)
}

fn write_doc(root: &Path, doc: &LoroDoc, id: &str) -> AppResult<BoardFile> {
    fs::create_dir_all(boards_dir(root))?;
    fs::create_dir_all(board_docs_dir(root))?;
    doc.commit();
    let bytes = doc.export(ExportMode::Snapshot).map_err(loro_err)?;
    write_atomic(&board_doc_path(root, id), &bytes)?;
    let mut file = file_from_doc(doc);
    if file.id.is_empty() {
        file.id = id.to_string();
    }
    let json = serde_json::to_string_pretty(&file)?;
    write_atomic(&board_json_path(root, id), json.as_bytes())?;
    Ok(file)
}

/// Every board in the vault, newest first. Reads the Loro doc when present,
/// else the JSON projection; never writes.
pub fn list_boards(root: &Path) -> AppResult<Vec<BoardSummary>> {
    let mut ids: BTreeSet<String> = BTreeSet::new();
    if let Ok(entries) = fs::read_dir(boards_dir(root)) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(id) = name.strip_suffix(".json") {
                if validate_board_id(id).is_ok() {
                    ids.insert(id.to_string());
                }
            }
        }
    }
    if let Ok(entries) = fs::read_dir(board_docs_dir(root)) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(stem) = name.strip_suffix(".loro") {
                if let Ok(bytes) = hex::decode(stem) {
                    if let Ok(id) = String::from_utf8(bytes) {
                        if validate_board_id(&id).is_ok() {
                            ids.insert(id);
                        }
                    }
                }
            }
        }
    }
    let mut out = Vec::new();
    for id in ids {
        if let Ok(Some(file)) = load_file(root, &id) {
            out.push(summary_from_file(&file));
        }
    }
    out.sort_by(|a, b| {
        b.updated_at_ms
            .cmp(&a.updated_at_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(out)
}

/// Read one board. A `boards/<id>.json` without a Loro doc is adopted into a
/// doc on first read so the sync layer sees the same records.
pub fn read_board(root: &Path, id: &str) -> AppResult<BoardFile> {
    validate_board_id(id)?;
    let file = load_file(root, id)?.ok_or_else(|| AppError::BoardNotFound(id.to_string()))?;
    if load_doc(root, id)?.is_none() {
        let doc = doc_from_file(&file)?;
        return write_doc(root, &doc, id);
    }
    Ok(file)
}

pub fn create_board(root: &Path, title: Option<&str>) -> AppResult<BoardFile> {
    let title = title
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or("Untitled board");
    let id = ulid::new_prefixed("brd_");
    let now = ulid::now_ms();
    let doc = new_doc(&id, title, now, now)?;
    let meta_item = serde_json::json!({
        "id": META_ITEM_ID,
        "kind": "meta",
        "x": 0,
        "y": 0,
        "w": 0,
        "h": 0,
        "z": "",
        "payload": { "mode": "board" }
    });
    let json = serde_json::to_string(&meta_item)?;
    doc.get_map(ITEMS)
        .insert(META_ITEM_ID, json.as_str())
        .map_err(loro_err)?;
    doc.commit();
    write_doc(root, &doc, &id)
}

/// Replace a board with `incoming` by diffing record ids against the stored
/// doc, so unchanged records keep their CRDT identity.
pub fn save_board(root: &Path, incoming: BoardFile) -> AppResult<BoardSummary> {
    validate_board_id(&incoming.id)?;
    let id = incoming.id.as_str();
    let now = ulid::now_ms();
    let title = incoming.title.trim();
    let title = if title.is_empty() {
        "Untitled board"
    } else {
        title
    };
    let doc = match load_doc(root, id)? {
        Some(doc) => doc,
        None => new_doc(
            id,
            title,
            if incoming.created_at_ms > 0 {
                incoming.created_at_ms
            } else {
                now
            },
            now,
        )?,
    };
    let items = doc.get_map(ITEMS);
    let old = read_items(&doc);
    for (key, value) in &incoming.items {
        let new_json = serde_json::to_string(value)?;
        let old_json = old
            .get(key)
            .map(serde_json::to_string)
            .transpose()?;
        if old_json.as_deref() != Some(new_json.as_str()) {
            items
                .insert(key.as_str(), new_json.as_str())
                .map_err(loro_err)?;
        }
    }
    for key in old.keys() {
        if !incoming.items.contains_key(key) {
            // Keep the reserved board-level record when a caller saves items
            // without it; it carries `mode` and is not a canvas item.
            if key.as_str() == META_ITEM_ID {
                continue;
            }
            items.delete(key.as_str()).map_err(loro_err)?;
        }
    }
    let meta = doc.get_map(META);
    if meta_str(&meta, "title").as_deref() != Some(title) {
        meta.insert("title", title).map_err(loro_err)?;
    }
    meta.insert("updated_at_ms", now).map_err(loro_err)?;
    doc.commit();
    let file = write_doc(root, &doc, id)?;
    Ok(summary_from_file(&file))
}

pub fn delete_board(root: &Path, id: &str) -> AppResult<bool> {
    validate_board_id(id)?;
    let mut removed = false;
    for path in [board_doc_path(root, id), board_json_path(root, id)] {
        if path.exists() {
            fs::remove_file(&path)?;
            removed = true;
        }
    }
    Ok(removed)
}
