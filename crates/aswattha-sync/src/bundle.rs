//! Encrypted sync bundles and the plaintext manifest.
//!
//! A bundle is one device's delta since the version vectors already published
//! in the manifest: per-doc Loro updates (or full snapshots when the doc is
//! new to the manifest / after a key rotation), encrypted with `K_vault`.
//! The manifest is plaintext, human-auditable, and contains no secrets: vault
//! id/name, device registry (endpoint ids + wrap recipients + revoked list),
//! key epoch, and the bundle index with per-doc version-vector summaries.

use std::collections::BTreeMap;
use std::path::Path;

use aswattha_core::projector::write_atomic;
use serde::{Deserialize, Serialize};

use crate::crypto::{b64_decode, b64_encode, bundle_aad, decrypt_bundle, encrypt_bundle, VaultKey};
use crate::docstore::SyncStore;
use crate::error::{Result, SyncError};
use crate::ids::DocId;
use crate::protocol::{AckStatus, BatchKind};
use crate::vaultdoc::DeviceRecord;
use crate::vv::VvSummary;

pub const BUNDLE_SCHEMA: u32 = 1;
pub const MANIFEST_SCHEMA: u32 = 1;

/// One document's slice of a bundle.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DocBundle {
    pub doc_id: DocId,
    pub kind: BatchKind,
    /// Sender's version vector for this doc after the blob.
    pub vv: VvSummary,
    pub bytes_b64: String,
}

impl DocBundle {
    pub fn new(doc_id: DocId, kind: BatchKind, vv: VvSummary, bytes: &[u8]) -> Self {
        Self {
            doc_id,
            kind,
            vv,
            bytes_b64: b64_encode(bytes),
        }
    }

    pub fn bytes(&self) -> Result<Vec<u8>> {
        b64_decode(&self.bytes_b64)
    }
}

/// Plaintext of one encrypted bundle file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SyncBundle {
    pub schema: u32,
    pub vault_id: String,
    pub device_id: String,
    pub seq: u64,
    pub epoch: u32,
    pub created_at_ms: i64,
    pub docs: Vec<DocBundle>,
}

/// Manifest summary of one doc inside a bundle.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BundleDocSummary {
    pub kind: BatchKind,
    pub vv: VvSummary,
}

/// One bundle in the manifest's bundle index.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BundleRecord {
    pub seq: u64,
    pub file: String,
    pub device_id: String,
    pub epoch: u32,
    pub created_at_ms: i64,
    #[serde(default)]
    pub parents: Vec<u64>,
    #[serde(default)]
    pub docs: BTreeMap<String, BundleDocSummary>,
}

/// Plaintext, human-auditable sync manifest (`.aswattha/manifest.json`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Manifest {
    pub schema: u32,
    pub vault_id: String,
    pub vault_name: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub key_epoch: u32,
    #[serde(default)]
    pub devices: Vec<DeviceRecord>,
    #[serde(default)]
    pub bundles: Vec<BundleRecord>,
}

impl Manifest {
    pub fn new(vault_id: &str, vault_name: &str, created_at_ms: i64) -> Self {
        Self {
            schema: MANIFEST_SCHEMA,
            vault_id: vault_id.to_string(),
            vault_name: vault_name.to_string(),
            created_at_ms,
            updated_at_ms: created_at_ms,
            key_epoch: 1,
            devices: Vec::new(),
            bundles: Vec::new(),
        }
    }

    pub fn load(path: &Path) -> Result<Option<Self>> {
        if !path.exists() {
            return Ok(None);
        }
        let text = std::fs::read_to_string(path)?;
        let manifest: Manifest = serde_json::from_str(&text)?;
        if manifest.schema > MANIFEST_SCHEMA {
            return Err(SyncError::Protocol(format!(
                "manifest schema {} is newer than supported {}",
                manifest.schema, MANIFEST_SCHEMA
            )));
        }
        Ok(Some(manifest))
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        write_atomic(path, serde_json::to_string_pretty(self)?.as_bytes())?;
        Ok(())
    }

    pub fn next_seq(&self) -> u64 {
        self.bundles.iter().map(|b| b.seq).max().unwrap_or(0) + 1
    }

    pub fn has_bundle(&self, seq: u64) -> bool {
        self.bundles.iter().any(|b| b.seq == seq)
    }

    /// Union of per-doc version vectors published in every bundle.
    pub fn known_vv(&self) -> BTreeMap<String, VvSummary> {
        let mut out: BTreeMap<String, VvSummary> = BTreeMap::new();
        for bundle in &self.bundles {
            for (doc, summary) in &bundle.docs {
                out.entry(doc.clone()).or_default().merge(&summary.vv);
            }
        }
        out
    }

    pub fn add_bundle(&mut self, record: BundleRecord, updated_at_ms: i64) {
        if !self.has_bundle(record.seq) {
            self.bundles.push(record);
            self.bundles.sort_by_key(|b| b.seq);
        }
        self.updated_at_ms = updated_at_ms;
    }

    pub fn upsert_device(&mut self, rec: DeviceRecord) {
        if let Some(existing) = self
            .devices
            .iter_mut()
            .find(|d| d.device_id == rec.device_id)
        {
            *existing = rec;
        } else {
            self.devices.push(rec);
            self.devices.sort_by(|a, b| a.device_id.cmp(&b.device_id));
        }
    }

    pub fn active_devices(&self) -> Vec<&DeviceRecord> {
        self.devices.iter().filter(|d| !d.is_revoked()).collect()
    }

    pub fn revoked_devices(&self) -> Vec<&DeviceRecord> {
        self.devices.iter().filter(|d| d.is_revoked()).collect()
    }
}

/// Relative path (from repo/vault root) of a bundle file.
pub fn bundle_rel_path(seq: u64) -> String {
    format!(".aswattha/sync/bundles/bundle-{seq:06}.age")
}

/// Relative path of a device's wrapped-key envelope.
pub fn device_envelope_rel_path(device_id: &str) -> String {
    format!(".aswattha/sync/keys/device-{device_id}.age")
}

/// Relative path of the passphrase recovery envelope.
pub fn recovery_rel_path() -> &'static str {
    ".aswattha/sync/keys/recovery.age"
}

/// Encrypt a bundle with `K_vault`; AAD binds `(vault_id, epoch, seq)`.
pub fn encrypt_sync_bundle(key: &VaultKey, bundle: &SyncBundle) -> Result<Vec<u8>> {
    let plaintext = serde_json::to_vec(bundle)?;
    let aad = bundle_aad(&bundle.vault_id, bundle.epoch, bundle.seq);
    encrypt_bundle(key, &aad, &plaintext)
}

/// Decrypt a bundle and verify its embedded metadata matches the manifest
/// entry that pointed at it.
pub fn decrypt_sync_bundle(
    key: &VaultKey,
    expected_vault_id: &str,
    expected_epoch: u32,
    expected_seq: u64,
    ciphertext: &[u8],
) -> Result<SyncBundle> {
    let aad = bundle_aad(expected_vault_id, expected_epoch, expected_seq);
    let plaintext = decrypt_bundle(key, &aad, ciphertext)?;
    let bundle: SyncBundle = serde_json::from_slice(&plaintext)?;
    if bundle.vault_id != expected_vault_id
        || bundle.epoch != expected_epoch
        || bundle.seq != expected_seq
    {
        return Err(SyncError::Crypto(
            "bundle metadata does not match manifest entry".into(),
        ));
    }
    if bundle.schema > BUNDLE_SCHEMA {
        return Err(SyncError::Protocol(format!(
            "bundle schema {} is newer than supported {}",
            bundle.schema, BUNDLE_SCHEMA
        )));
    }
    Ok(bundle)
}

/// Build the next bundle from local state given the version vectors already
/// published in the manifest. Returns `None` when every doc is covered.
pub fn build_bundle(
    store: &SyncStore,
    known_vv: &BTreeMap<String, VvSummary>,
    device_id: &str,
    seq: u64,
    epoch: u32,
    now_ms: i64,
) -> Result<Option<SyncBundle>> {
    store.ingest_local_tombstones()?;
    let mut docs = Vec::new();
    for id in store.doc_ids()? {
        let key = id.key();
        let local_vv = store.vv_summary(&id)?;
        let known = known_vv.get(&key).cloned().unwrap_or_default();
        if !known.is_empty() && known.covers(&local_vv) {
            continue;
        }
        let (kind, bytes) = if known.is_empty() {
            (BatchKind::Snapshot, store.export_snapshot(&id)?)
        } else {
            let bytes = store.export_updates(&id, &known.to_vv())?;
            if bytes.is_empty() {
                continue;
            }
            (BatchKind::Update, bytes)
        };
        if bytes.is_empty() {
            continue;
        }
        docs.push(DocBundle::new(id, kind, local_vv, &bytes));
    }
    if docs.is_empty() {
        return Ok(None);
    }
    Ok(Some(SyncBundle {
        schema: BUNDLE_SCHEMA,
        vault_id: store.vault_id(),
        device_id: device_id.to_string(),
        seq,
        epoch,
        created_at_ms: now_ms,
        docs,
    }))
}

/// Build a full-snapshot bundle of every doc under the current key epoch.
/// Used after a key rotation so a fresh device bootstrapping from the
/// recovery passphrase alone can reconstruct current state without any old
/// epoch keys.
pub fn build_snapshot_bundle(
    store: &SyncStore,
    device_id: &str,
    seq: u64,
    epoch: u32,
    now_ms: i64,
) -> Result<SyncBundle> {
    store.ingest_local_tombstones()?;
    let mut docs = Vec::new();
    for id in store.doc_ids()? {
        let local_vv = store.vv_summary(&id)?;
        let bytes = store.export_snapshot(&id)?;
        if bytes.is_empty() {
            continue;
        }
        docs.push(DocBundle::new(id, BatchKind::Snapshot, local_vv, &bytes));
    }
    Ok(SyncBundle {
        schema: BUNDLE_SCHEMA,
        vault_id: store.vault_id(),
        device_id: device_id.to_string(),
        seq,
        epoch,
        created_at_ms: now_ms,
        docs,
    })
}

/// Result of applying one bundle to the local store.
#[derive(Clone, Debug, Default)]
pub struct BundleApplyReport {
    pub applied: Vec<DocId>,
    pub permission_denied: Vec<DocId>,
    pub rejected: Vec<(DocId, String)>,
}

/// Apply all doc blobs in a bundle (vault doc first so tombstones land
/// before note updates). When `project` is false the caller is responsible
/// for reconciling and projecting afterwards.
pub fn apply_bundle(
    store: &SyncStore,
    bundle: &SyncBundle,
    project: bool,
) -> Result<BundleApplyReport> {
    let mut report = BundleApplyReport::default();
    let mut ordered: Vec<&DocBundle> = bundle.docs.iter().collect();
    ordered.sort_by_key(|d| match d.doc_id {
        DocId::Vault => 0,
        DocId::Board(_) => 1,
        DocId::Note(_) => 2,
    });
    for doc in ordered {
        let bytes = doc.bytes()?;
        match store.import_raw(&doc.doc_id, &bytes) {
            Ok(AckStatus::Ok) => report.applied.push(doc.doc_id.clone()),
            Ok(AckStatus::PermissionDenied) => report.permission_denied.push(doc.doc_id.clone()),
            Ok(AckStatus::InvalidUpdate) => report
                .rejected
                .push((doc.doc_id.clone(), "invalid update".into())),
            Err(e) => report.rejected.push((doc.doc_id.clone(), e.to_string())),
        }
    }
    if project {
        store.refresh_projections()?;
    }
    Ok(report)
}

/// Summary map for a manifest record from a bundle.
pub fn bundle_record(bundle: &SyncBundle, file: String, parents: Vec<u64>) -> BundleRecord {
    let docs = bundle
        .docs
        .iter()
        .map(|d| {
            (
                d.doc_id.key(),
                BundleDocSummary {
                    kind: d.kind,
                    vv: d.vv.clone(),
                },
            )
        })
        .collect();
    BundleRecord {
        seq: bundle.seq,
        file,
        device_id: bundle.device_id.clone(),
        epoch: bundle.epoch,
        created_at_ms: bundle.created_at_ms,
        parents,
        docs,
    }
}
