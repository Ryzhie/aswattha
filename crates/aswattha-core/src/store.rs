//! Vault configuration, on-disk layout helpers, and tombstones.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::model::PruningPolicy;

pub const VAULT_SCHEMA: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSettings {
    #[serde(default = "default_pruning")]
    pub history_pruning: PruningPolicy,
    #[serde(default)]
    pub last_idle_sweep_ms: Option<i64>,
}

fn default_pruning() -> PruningPolicy {
    PruningPolicy::Standard
}

impl Default for VaultSettings {
    fn default() -> Self {
        Self {
            history_pruning: PruningPolicy::Standard,
            last_idle_sweep_ms: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultConfig {
    pub schema: u32,
    pub vault_id: String,
    pub name: String,
    pub created_at: i64,
    #[serde(default)]
    pub settings: VaultSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Tombstone {
    pub id: String,
    pub title: String,
    pub path: String,
    pub deleted_at: i64,
}

pub fn meta_dir(root: &Path) -> PathBuf {
    root.join(".aswattha")
}

pub fn config_path(root: &Path) -> PathBuf {
    meta_dir(root).join("vault.json")
}

pub fn store_dir(root: &Path) -> PathBuf {
    meta_dir(root).join("store")
}

pub fn tombstones_path(root: &Path) -> PathBuf {
    meta_dir(root).join("tombstones.json")
}

pub fn notes_dir(root: &Path) -> PathBuf {
    root.join("notes")
}

/// Store filename for a note id: lowercase hex of the id's UTF-8 bytes, so any
/// id string is safe and recoverable without loading the document.
pub fn doc_filename(note_id: &str) -> String {
    format!("{}.loro", hex::encode(note_id.as_bytes()))
}

pub fn doc_path(root: &Path, note_id: &str) -> PathBuf {
    store_dir(root).join(doc_filename(note_id))
}

pub fn note_id_from_filename(name: &str) -> Option<String> {
    let stem = name.strip_suffix(".loro")?;
    let bytes = hex::decode(stem).ok()?;
    String::from_utf8(bytes).ok()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// Default derived-state directory for a vault:
/// `$ASWATTHA_STATE_DIR/<vault-key>` or
/// `$XDG_STATE_HOME/aswattha/<vault-key>` or
/// `~/.local/state/aswattha/<vault-key>`.
pub fn default_state_dir(vault_root: &Path) -> PathBuf {
    let canonical = std::fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    let hash = sha256_hex(canonical.to_string_lossy().as_bytes());
    let key = &hash[..16];
    let base = if let Some(dir) = std::env::var_os("ASWATTHA_STATE_DIR") {
        PathBuf::from(dir)
    } else if let Some(dir) = std::env::var_os("XDG_STATE_HOME") {
        PathBuf::from(dir).join("aswattha")
    } else if let Some(home) = std::env::var_os("HOME") {
        PathBuf::from(home).join(".local/state/aswattha")
    } else {
        vault_root.join(".aswattha/state")
    };
    base.join(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doc_filenames_roundtrip_arbitrary_ids() {
        for id in [
            "01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "with/slash and spaces",
            "café-id",
            "",
        ] {
            let name = doc_filename(id);
            assert!(name.ends_with(".loro"));
            assert_eq!(note_id_from_filename(&name).as_deref(), Some(id));
        }
        assert_eq!(note_id_from_filename("not-hex.loro"), None);
        assert_eq!(note_id_from_filename("abc.txt"), None);
    }

    #[test]
    fn state_dir_is_stable_and_scoped_by_path() {
        let a = default_state_dir(Path::new("/tmp/vault-a"));
        let b = default_state_dir(Path::new("/tmp/vault-b"));
        assert_eq!(a, default_state_dir(Path::new("/tmp/vault-a")));
        assert_ne!(a, b);
        assert!(a.to_string_lossy().contains("aswattha"));
    }
}
