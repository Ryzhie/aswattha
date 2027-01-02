//! W113 — the vision board: photos of what you wanted, each with a next step.
//!
//! Cards live in `.aswattha/vision.json`; a chosen photo is copied into
//! `.aswattha/vision/<card id>.<ext>` so the vault stays self-contained.
//! Local only — no AI, no network.

use std::path::{Path, PathBuf};

use aswattha_core::library::base64_encode;
use aswattha_core::ulid::{new_prefixed, now_ms};
use serde::{Deserialize, Serialize};

use crate::library::decode_base64;
use crate::{AppError, AppResult, AppState};

pub const VISION_SCHEMA: u32 = 1;
/// A card photo is a small picture, not a source PDF — 12 MB is plenty.
pub const MAX_PHOTO_BYTES: usize = 12 * 1024 * 1024;

fn default_schema() -> u32 {
    VISION_SCHEMA
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VisionCard {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_step: Option<String>,
    /// File name inside `.aswattha/vision/` — the photo copied into the vault.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub photo: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VisionState {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default)]
    pub cards: Vec<VisionCard>,
}

impl Default for VisionState {
    fn default() -> Self {
        VisionState { schema: VISION_SCHEMA, cards: Vec::new() }
    }
}

// ----- storage -------------------------------------------------------------

pub fn store_path(root: &Path) -> PathBuf {
    root.join(".aswattha").join("vision.json")
}

pub fn photo_dir(root: &Path) -> PathBuf {
    root.join(".aswattha").join("vision")
}

pub fn load_state(root: &Path) -> VisionState {
    let mut state: VisionState = std::fs::read_to_string(store_path(root))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if state.schema == 0 {
        state.schema = VISION_SCHEMA;
    }
    state
}

pub fn save_state(root: &Path, state: &VisionState) -> Result<(), String> {
    let path = store_path(root);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

fn clean_step(next_step: Option<&str>) -> Option<String> {
    next_step.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The extension a photo's bytes really are — read from the file, never from
/// the name it arrived with.
fn sniff_photo(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Some("png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    None
}

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/jpeg",
    }
}

/// Decode a picked photo (a `data:image/…;base64,…` URL) into bytes + the
/// extension its own header says it is.
pub fn decode_photo(data_url: &str) -> AppResult<(Vec<u8>, &'static str)> {
    let trimmed = data_url.trim();
    if !trimmed.starts_with("data:") {
        return Err(AppError::Invalid("Choose a photo file — jpeg, png, webp or gif.".into()));
    }
    if !trimmed.contains(";base64,") {
        return Err(AppError::Invalid(
            "That photo could not be read — try choosing the file again.".into(),
        ));
    }
    let bytes = decode_base64(trimmed)
        .map_err(|_| AppError::Invalid("That photo could not be read — try choosing the file again.".into()))?;
    if bytes.is_empty() {
        return Err(AppError::Invalid("That photo was empty.".into()));
    }
    if bytes.len() > MAX_PHOTO_BYTES {
        return Err(AppError::Invalid("That photo is too large — pick one under 12 MB.".into()));
    }
    let ext = sniff_photo(&bytes)
        .ok_or_else(|| AppError::Invalid("That file is not a photo we can read — jpeg, png, webp or gif.".into()))?;
    Ok((bytes, ext))
}

fn remove_photo(root: &Path, name: &str) {
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return;
    }
    let _ = std::fs::remove_file(photo_dir(root).join(name));
}

// ----- the app surface -----------------------------------------------------

impl AppState {
    pub fn vision_state(&self) -> AppResult<VisionState> {
        Ok(load_state(&self.vault_root()?))
    }

    pub fn vision_add(&self, title: &str, next_step: Option<&str>) -> AppResult<VisionState> {
        let title = title.trim();
        if title.is_empty() {
            return Err(AppError::Invalid("A card needs a few words — what do you want?".into()));
        }
        let root = self.vault_root()?;
        let mut state = load_state(&root);
        state.cards.push(VisionCard {
            id: new_prefixed("vis_"),
            title: title.to_string(),
            next_step: clean_step(next_step),
            photo: None,
            created_at: now_ms(),
        });
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn vision_update(&self, id: &str, title: &str, next_step: Option<&str>) -> AppResult<VisionState> {
        let title = title.trim();
        if title.is_empty() {
            return Err(AppError::Invalid("A card needs a few words — what do you want?".into()));
        }
        let root = self.vault_root()?;
        let mut state = load_state(&root);
        let card = state
            .cards
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or_else(|| AppError::Invalid(format!("card not found: {id}")))?;
        card.title = title.to_string();
        card.next_step = clean_step(next_step);
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn vision_remove(&self, id: &str) -> AppResult<VisionState> {
        let root = self.vault_root()?;
        let mut state = load_state(&root);
        let Some(idx) = state.cards.iter().position(|c| c.id == id) else {
            return Err(AppError::Invalid(format!("card not found: {id}")));
        };
        let card = state.cards.remove(idx);
        if let Some(photo) = card.photo.as_deref() {
            remove_photo(&root, photo);
        }
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Copy a picked photo into `.aswattha/vision/` and point the card at it.
    pub fn vision_set_photo(&self, id: &str, data_url: &str) -> AppResult<VisionState> {
        let root = self.vault_root()?;
        let mut state = load_state(&root);
        let idx = state
            .cards
            .iter()
            .position(|c| c.id == id)
            .ok_or_else(|| AppError::Invalid(format!("card not found: {id}")))?;
        let (bytes, ext) = decode_photo(data_url)?;
        let name = format!("{id}.{ext}");
        let dir = photo_dir(&root);
        std::fs::create_dir_all(&dir)
            .map_err(|e| AppError::Invalid(format!("Could not create {}: {e}", dir.display())))?;
        std::fs::write(dir.join(&name), &bytes)
            .map_err(|e| AppError::Invalid(format!("Could not save the photo: {e}")))?;
        if let Some(old) = state.cards[idx].photo.replace(name) {
            if old != state.cards[idx].photo.as_deref().unwrap_or("") {
                remove_photo(&root, &old);
            }
        }
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// The card's photo as a data URL so the surface can show what is in the
    /// vault. `None` when the card has no photo (or the file is gone).
    pub fn vision_photo(&self, id: &str) -> AppResult<Option<String>> {
        let root = self.vault_root()?;
        let state = load_state(&root);
        let Some(card) = state.cards.iter().find(|c| c.id == id) else {
            return Ok(None);
        };
        let Some(name) = card.photo.as_deref() else {
            return Ok(None);
        };
        if name.contains('/') || name.contains('\\') || name.contains("..") {
            return Ok(None);
        }
        let path = photo_dir(&root).join(name);
        let Ok(bytes) = std::fs::read(&path) else {
            return Ok(None);
        };
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("jpg").to_ascii_lowercase();
        Ok(Some(format!("data:{};base64,{}", mime_for(&ext), base64_encode(&bytes))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    #[test]
    fn a_missing_or_corrupt_file_is_an_empty_board() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_state(dir.path()), VisionState::default());
        std::fs::create_dir_all(dir.path().join(".aswattha")).unwrap();
        std::fs::write(store_path(dir.path()), "{ not json").unwrap();
        assert_eq!(load_state(dir.path()), VisionState::default());
    }

    #[test]
    fn a_card_round_trips_its_title_step_and_photo_reference() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = VisionState::default();
        state.cards.push(VisionCard {
            id: "vis_1".into(),
            title: "A quiet study".into(),
            next_step: Some("Clear the desk on Friday".into()),
            photo: Some("vis_1.png".into()),
            created_at: 3,
        });
        save_state(root, &state).unwrap();
        assert!(root.join(".aswattha").join("vision.json").exists());
        let back = load_state(root);
        assert_eq!(back.schema, VISION_SCHEMA);
        assert_eq!(back.cards[0].title, "A quiet study");
        assert_eq!(back.cards[0].next_step.as_deref(), Some("Clear the desk on Friday"));
        assert_eq!(back.cards[0].photo.as_deref(), Some("vis_1.png"));
    }

    #[test]
    fn a_photo_is_told_from_anything_else_by_its_own_bytes() {
        assert_eq!(sniff_photo(&[0x89, b'P', b'N', b'G', 0x0D]), Some("png"));
        assert_eq!(sniff_photo(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(sniff_photo(b"GIF89a....."), Some("gif"));
        assert_eq!(sniff_photo(b"RIFF....WEBPVP8 "), Some("webp"));
        assert_eq!(sniff_photo(b"%PDF-1.7"), None);
        assert_eq!(sniff_photo(b"<svg></svg>"), None);

        let (bytes, ext) = decode_photo(PNG).unwrap();
        assert!(bytes.len() > 8);
        assert_eq!(ext, "png");
        assert!(decode_photo("data:image/png;base64,bm90IGEgcGhvdG8=").is_err());
        assert!(decode_photo("not a data url").is_err());
        assert!(decode_photo("data:image/png;base64,").is_err());
    }
}
