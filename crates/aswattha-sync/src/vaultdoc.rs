//! The vault document: device registry, sticky tombstones, key epoch, settings.
//!
//! One `LoroDoc` per vault, replicated like any other doc. Concurrent edits
//! (adding devices on two machines, deleting two notes) merge by Loro's CRDT
//! order — never by wall clock.

use std::borrow::Cow;
use std::collections::BTreeMap;

use aswattha_core::store::Tombstone;
use loro::{ExportMode, LoroDoc, LoroMap, VersionVector};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::docutil::{json_map, read_i64, read_json, read_str, string_map};
use crate::error::{Result, SyncError};
use crate::vv::VvSummary;

const META: &str = "meta";
const DEVICES: &str = "devices";
const TOMBSTONES: &str = "tombstones";
const SETTINGS: &str = "settings";

pub const VAULT_DOC_SCHEMA: u32 = 1;

fn default_epoch() -> u32 {
    1
}

/// One device in the vault registry.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceRecord {
    /// iroh endpoint id (Ed25519 public key, base32 string).
    pub device_id: String,
    pub name: String,
    /// age post-quantum recipient (`age1pq1…`) used to wrap `K_vault`.
    pub wrap_recipient: String,
    #[serde(default)]
    pub added_at_ms: i64,
    #[serde(default)]
    pub revoked_at_ms: Option<i64>,
    #[serde(default = "default_epoch")]
    pub key_epoch: u32,
}

impl DeviceRecord {
    pub fn is_revoked(&self) -> bool {
        self.revoked_at_ms.is_some()
    }
}

/// A vault-level CRDT document.
#[derive(Clone)]
pub struct VaultDoc {
    doc: LoroDoc,
}

impl std::fmt::Debug for VaultDoc {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VaultDoc")
            .field("vault_id", &self.vault_id())
            .field("key_epoch", &self.key_epoch())
            .finish()
    }
}

impl VaultDoc {
    pub fn new(vault_id: &str, name: &str, created_at_ms: i64) -> Result<Self> {
        let doc = LoroDoc::new();
        let v = VaultDoc { doc };
        let meta = v.map(META);
        meta.insert("schema", VAULT_DOC_SCHEMA as i64)
            .map_err(SyncError::loro)?;
        meta.insert("vault_id", vault_id).map_err(SyncError::loro)?;
        meta.insert("name", name).map_err(SyncError::loro)?;
        meta.insert("created_at_ms", created_at_ms)
            .map_err(SyncError::loro)?;
        meta.insert("key_epoch", 1i64).map_err(SyncError::loro)?;
        v.commit();
        Ok(v)
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        let doc = LoroDoc::from_snapshot(bytes).map_err(SyncError::loro)?;
        Ok(VaultDoc { doc })
    }

    /// Build from a raw LoroDoc (e.g. after importing an update blob).
    pub fn from_doc(doc: LoroDoc) -> Self {
        VaultDoc { doc }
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

    pub fn vault_id(&self) -> Option<String> {
        read_str(&self.map(META), "vault_id")
    }

    pub fn name(&self) -> Option<String> {
        read_str(&self.map(META), "name")
    }

    pub fn created_at_ms(&self) -> i64 {
        read_i64(&self.map(META), "created_at_ms").unwrap_or(0)
    }

    pub fn key_epoch(&self) -> u32 {
        read_i64(&self.map(META), "key_epoch").unwrap_or(1).max(1) as u32
    }

    pub fn set_key_epoch(&self, epoch: u32) -> Result<()> {
        self.map(META)
            .insert("key_epoch", epoch as i64)
            .map_err(SyncError::loro)?;
        self.commit();
        Ok(())
    }

    // ----- devices ------------------------------------------------------

    pub fn devices(&self) -> Vec<DeviceRecord> {
        let mut out: Vec<DeviceRecord> = json_map::<DeviceRecord>(&self.map(DEVICES))
            .into_values()
            .collect();
        out.sort_by(|a, b| a.device_id.cmp(&b.device_id));
        out
    }

    pub fn device(&self, device_id: &str) -> Option<DeviceRecord> {
        read_json::<DeviceRecord>(&self.map(DEVICES), device_id)
    }

    pub fn put_device(&self, rec: &DeviceRecord) -> Result<()> {
        let json = serde_json::to_string(rec)?;
        self.map(DEVICES)
            .insert(rec.device_id.as_str(), json.as_str())
            .map_err(SyncError::loro)?;
        self.commit();
        Ok(())
    }

    /// Mark a device revoked and bump its recorded epoch. Returns false when
    /// the device was unknown.
    pub fn revoke_device(&self, device_id: &str, now_ms: i64) -> Result<bool> {
        let Some(mut rec) = self.device(device_id) else {
            return Ok(false);
        };
        if rec.revoked_at_ms.is_none() {
            rec.revoked_at_ms = Some(now_ms);
            self.put_device(&rec)?;
        }
        Ok(true)
    }

    // ----- tombstones ---------------------------------------------------

    pub fn tombstones(&self) -> BTreeMap<String, Tombstone> {
        json_map::<Tombstone>(&self.map(TOMBSTONES))
    }

    pub fn add_tombstone(&self, t: &Tombstone) -> Result<()> {
        if self.is_tombstoned(&t.id) {
            return Ok(());
        }
        let json = serde_json::to_string(t)?;
        self.map(TOMBSTONES)
            .insert(t.id.as_str(), json.as_str())
            .map_err(SyncError::loro)?;
        self.commit();
        Ok(())
    }

    pub fn is_tombstoned(&self, note_id: &str) -> bool {
        read_str(&self.map(TOMBSTONES), note_id).is_some()
    }

    // ----- settings -----------------------------------------------------

    pub fn settings(&self) -> BTreeMap<String, JsonValue> {
        string_map(&self.map(SETTINGS))
            .into_iter()
            .filter_map(|(k, v)| serde_json::from_str(&v).ok().map(|j| (k, j)))
            .collect()
    }

    pub fn set_setting(&self, key: &str, value: &JsonValue) -> Result<()> {
        let json = serde_json::to_string(value)?;
        self.map(SETTINGS)
            .insert(key, json.as_str())
            .map_err(SyncError::loro)?;
        self.commit();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_doc_registry_and_tombstones_roundtrip() {
        let doc = VaultDoc::new("v1", "My Vault", 1000).unwrap();
        let rec = DeviceRecord {
            device_id: "dev-a".into(),
            name: "laptop".into(),
            wrap_recipient: "age1pq1test".into(),
            added_at_ms: 1000,
            revoked_at_ms: None,
            key_epoch: 1,
        };
        doc.put_device(&rec).unwrap();
        doc.add_tombstone(&Tombstone {
            id: "note-1".into(),
            title: "Gone".into(),
            path: "notes/gone.md".into(),
            deleted_at: 2000,
        })
        .unwrap();
        let bytes = doc.to_bytes().unwrap();
        let loaded = VaultDoc::from_bytes(&bytes).unwrap();
        assert_eq!(loaded.vault_id().as_deref(), Some("v1"));
        assert_eq!(loaded.name().as_deref(), Some("My Vault"));
        assert_eq!(loaded.key_epoch(), 1);
        assert_eq!(loaded.device("dev-a"), Some(rec));
        assert!(loaded.is_tombstoned("note-1"));
        assert!(!loaded.is_tombstoned("note-2"));
    }

    #[test]
    fn concurrent_vault_docs_merge_devices_and_tombstones() {
        let base = VaultDoc::new("v1", "V", 1).unwrap();
        let a = VaultDoc::from_bytes(&base.to_bytes().unwrap()).unwrap();
        let b = VaultDoc::from_bytes(&base.to_bytes().unwrap()).unwrap();
        a.put_device(&DeviceRecord {
            device_id: "a".into(),
            name: "A".into(),
            wrap_recipient: "r".into(),
            added_at_ms: 10,
            revoked_at_ms: None,
            key_epoch: 1,
        })
        .unwrap();
        b.put_device(&DeviceRecord {
            device_id: "b".into(),
            name: "B".into(),
            wrap_recipient: "r".into(),
            added_at_ms: 20,
            revoked_at_ms: None,
            key_epoch: 1,
        })
        .unwrap();
        a.add_tombstone(&Tombstone {
            id: "n1".into(),
            title: "N1".into(),
            path: "notes/n1.md".into(),
            deleted_at: 1,
        })
        .unwrap();
        b.add_tombstone(&Tombstone {
            id: "n2".into(),
            title: "N2".into(),
            path: "notes/n2.md".into(),
            deleted_at: 1,
        })
        .unwrap();
        let a_vv = a.version_vector();
        let b_vv = b.version_vector();
        a.import(&b.export_updates(&a_vv).unwrap()).unwrap();
        b.import(&a.export_updates(&b_vv).unwrap()).unwrap();
        for doc in [&a, &b] {
            assert_eq!(doc.devices().len(), 2);
            assert!(doc.is_tombstoned("n1"));
            assert!(doc.is_tombstoned("n2"));
        }
    }
}
