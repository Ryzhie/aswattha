//! The on-disk sync store: note docs (via `aswattha-core`'s Loro store
//! seam), the vault doc, and board docs, plus tombstones and projections.
//!
//! The store is stateless between calls: every read loads from disk, so
//! edits made by `aswattha-core` (`Vault`) between sync rounds are always
//! visible. The search/graph index lives in a derived state directory and is
//! never synced or committed.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::{Path, PathBuf};

use aswattha_core::projector::{project_doc, remove_projection, write_atomic};
use aswattha_core::store::{
    config_path, doc_path, note_id_from_filename, store_dir, tombstones_path, Tombstone,
    VaultConfig,
};
use aswattha_core::{NoteDoc, Vault, VaultOptions};
use loro::{ExportMode, LoroDoc, VersionVector};

use crate::boarddoc::BoardDoc;
use crate::error::{Result, SyncError};
use crate::ids::DocId;
use crate::protocol::AckStatus;
use crate::vaultdoc::VaultDoc;
use crate::vv::VvSummary;

/// Path helpers and document operations for one vault.
#[derive(Clone, Debug)]
pub struct SyncStore {
    root: PathBuf,
}

impl SyncStore {
    /// Open the sync store over an existing Aswattha vault directory.
    pub fn open(vault_root: impl AsRef<Path>) -> Result<Self> {
        let root = vault_root.as_ref().to_path_buf();
        let cfg_path = config_path(&root);
        if !cfg_path.exists() {
            return Err(SyncError::NotInitialized(root));
        }
        let _cfg: VaultConfig = serde_json::from_str(&std::fs::read_to_string(&cfg_path)?)?;
        let store = Self { root };
        store.ensure_dirs()?;
        Ok(store)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn config(&self) -> Result<VaultConfig> {
        let cfg: VaultConfig =
            serde_json::from_str(&std::fs::read_to_string(config_path(&self.root))?)?;
        Ok(cfg)
    }

    pub fn vault_id(&self) -> String {
        self.config().map(|c| c.vault_id).unwrap_or_default()
    }

    pub fn vault_name(&self) -> String {
        self.config().map(|c| c.name).unwrap_or_default()
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        std::fs::create_dir_all(self.sync_dir())?;
        std::fs::create_dir_all(self.local_dir())?;
        std::fs::create_dir_all(self.keys_dir())?;
        std::fs::create_dir_all(self.bundles_dir())?;
        std::fs::create_dir_all(self.boards_docs_dir())?;
        Ok(())
    }

    pub fn sync_dir(&self) -> PathBuf {
        self.root.join(".aswattha/sync")
    }

    /// Machine-local state (device identity, key ring, bundle bookkeeping).
    pub fn local_dir(&self) -> PathBuf {
        self.sync_dir().join("local")
    }

    /// Age-wrapped vault-key envelopes (device + recovery); committed by the
    /// GitHub bridge.
    pub fn keys_dir(&self) -> PathBuf {
        self.sync_dir().join("keys")
    }

    /// Encrypted sync bundles; committed by the GitHub bridge.
    pub fn bundles_dir(&self) -> PathBuf {
        self.sync_dir().join("bundles")
    }

    /// Raw Loro docs for the vault doc and board docs.
    pub fn boards_docs_dir(&self) -> PathBuf {
        self.sync_dir().join("boards")
    }

    pub fn vault_doc_path(&self) -> PathBuf {
        self.sync_dir().join("vault.loro")
    }

    pub fn manifest_path(&self) -> PathBuf {
        self.root.join(".aswattha/manifest.json")
    }

    pub fn readme_path(&self) -> PathBuf {
        self.root.join(".aswattha/README.md")
    }

    /// Derived state directory used when this crate opens the core vault.
    pub fn core_state_dir(&self) -> PathBuf {
        self.root.join(".aswattha/state")
    }

    pub fn board_doc_path(&self, board_id: &str) -> PathBuf {
        self.boards_docs_dir()
            .join(format!("{}.loro", hex::encode(board_id.as_bytes())))
    }

    pub fn board_projection_path(&self, board_id: &str) -> PathBuf {
        self.root.join("boards").join(format!("{board_id}.json"))
    }

    /// Adopt a vault id/name from a manifest (fresh device bootstrapping from
    /// a cloned repo or from a pairing handoff).
    pub fn adopt_vault(&self, vault_id: &str, name: &str) -> Result<()> {
        let cfg_path = config_path(&self.root);
        let mut cfg: VaultConfig = serde_json::from_str(&std::fs::read_to_string(&cfg_path)?)?;
        cfg.vault_id = vault_id.to_string();
        cfg.name = name.to_string();
        write_atomic(&cfg_path, serde_json::to_string_pretty(&cfg)?.as_bytes())?;
        Ok(())
    }

    /// Open the core vault over this directory with derived state kept inside
    /// the vault's gitignored `.aswattha/state/` (never synced).
    pub fn open_core_vault(&self, auto_reconcile: bool) -> Result<Vault> {
        let vault = Vault::open_with_options(
            &self.root,
            VaultOptions {
                state_dir: Some(self.core_state_dir()),
                auto_reconcile,
            },
        )?;
        Ok(vault)
    }

    // ----- tombstones ---------------------------------------------------

    pub fn core_tombstones(&self) -> Result<BTreeMap<String, Tombstone>> {
        let p = tombstones_path(&self.root);
        if !p.exists() {
            return Ok(BTreeMap::new());
        }
        Ok(serde_json::from_str(&std::fs::read_to_string(p)?)?)
    }

    fn save_core_tombstones(&self, map: &BTreeMap<String, Tombstone>) -> Result<()> {
        write_atomic(
            &tombstones_path(&self.root),
            serde_json::to_string_pretty(map)?.as_bytes(),
        )?;
        Ok(())
    }

    pub fn tombstoned_ids(&self) -> Result<BTreeSet<String>> {
        let mut out: BTreeSet<String> = self.core_tombstones()?.into_keys().collect();
        for id in self.vault_doc()?.tombstones().into_keys() {
            out.insert(id);
        }
        Ok(out)
    }

    /// Copy app-level tombstones recorded by `aswattha-core`
    /// (`tombstones.json`) into the replicated vault doc.
    pub fn ingest_local_tombstones(&self) -> Result<usize> {
        let core = self.core_tombstones()?;
        if core.is_empty() {
            return Ok(0);
        }
        let vault = self.vault_doc()?;
        let existing = vault.tombstones();
        let mut added = 0;
        for (id, t) in &core {
            if !existing.contains_key(id) {
                vault.add_tombstone(t)?;
                added += 1;
            }
        }
        if added > 0 {
            self.save_vault_doc(&vault)?;
        }
        Ok(added)
    }

    /// Apply tombstones from the (possibly merged) vault doc locally: update
    /// `tombstones.json`, delete the note document and its projection. Sticky:
    /// the note id stays tombstoned forever, so late writes lose.
    pub fn apply_remote_tombstones(&self) -> Result<usize> {
        let vault = self.vault_doc()?;
        let remote = vault.tombstones();
        if remote.is_empty() {
            return Ok(0);
        }
        let mut core = self.core_tombstones()?;
        let mut applied = 0;
        let mut changed = false;
        for (id, t) in &remote {
            if !core.contains_key(id) {
                core.insert(id.clone(), t.clone());
                applied += 1;
                changed = true;
            }
            let dp = doc_path(&self.root, id);
            if dp.exists() {
                let _ = std::fs::remove_file(dp);
            }
            let _ = remove_projection(&self.root, &t.path);
        }
        if changed {
            self.save_core_tombstones(&core)?;
        }
        Ok(applied)
    }

    /// Record a sticky deletion in both the vault doc and core's
    /// `tombstones.json`, then remove the note doc and projection.
    pub fn record_tombstone(
        &self,
        note_id: &str,
        title: &str,
        path: &str,
        now_ms: i64,
    ) -> Result<()> {
        let tombstone = Tombstone {
            id: note_id.to_string(),
            title: title.to_string(),
            path: path.to_string(),
            deleted_at: now_ms,
        };
        let vault = self.vault_doc()?;
        vault.add_tombstone(&tombstone)?;
        self.save_vault_doc(&vault)?;
        let mut core = self.core_tombstones()?;
        core.entry(note_id.to_string())
            .or_insert_with(|| tombstone.clone());
        self.save_core_tombstones(&core)?;
        let dp = doc_path(&self.root, note_id);
        if dp.exists() {
            std::fs::remove_file(dp)?;
        }
        remove_projection(&self.root, path)?;
        Ok(())
    }

    /// Delete a note through the sync layer (tombstone + remove files).
    pub fn delete_note(&self, note_id: &str, now_ms: i64) -> Result<()> {
        let meta = self.load_note_doc(note_id).ok().and_then(|d| d.meta().ok());
        let (title, path) = match meta {
            Some(m) => (m.title, m.path),
            None => {
                let core = self.core_tombstones()?;
                match core.get(note_id) {
                    Some(t) => (t.title.clone(), t.path.clone()),
                    None => (String::new(), String::new()),
                }
            }
        };
        self.record_tombstone(note_id, &title, &path, now_ms)
    }

    // ----- vault doc ----------------------------------------------------

    pub fn vault_doc(&self) -> Result<VaultDoc> {
        let path = self.vault_doc_path();
        if path.exists() {
            let bytes = std::fs::read(&path)?;
            let doc = VaultDoc::from_bytes(&bytes)?;
            if doc.vault_id().is_none() {
                return Err(SyncError::Other("vault doc has no vault_id".into()));
            }
            return Ok(doc);
        }
        let cfg: VaultConfig =
            serde_json::from_str(&std::fs::read_to_string(config_path(&self.root))?)?;
        let doc = VaultDoc::new(&cfg.vault_id, &cfg.name, cfg.created_at)?;
        write_atomic(&self.vault_doc_path(), &doc.to_bytes()?)?;
        Ok(doc)
    }

    pub fn save_vault_doc(&self, doc: &VaultDoc) -> Result<()> {
        write_atomic(&self.vault_doc_path(), &doc.to_bytes()?)?;
        Ok(())
    }

    // ----- boards -------------------------------------------------------

    fn board_ids(&self) -> Result<Vec<String>> {
        let dir = self.boards_docs_dir();
        let mut out = Vec::new();
        if !dir.exists() {
            return Ok(out);
        }
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(stem) = name.strip_suffix(".loro") {
                if let Ok(bytes) = hex::decode(stem) {
                    if let Ok(id) = String::from_utf8(bytes) {
                        out.push(id);
                    }
                }
            }
        }
        out.sort();
        Ok(out)
    }

    pub fn board_doc(&self, board_id: &str) -> Result<BoardDoc> {
        let path = self.board_doc_path(board_id);
        if !path.exists() {
            return Err(SyncError::NotFound(format!("board {board_id}")));
        }
        BoardDoc::from_bytes(&std::fs::read(path)?)
    }

    pub fn create_board(&self, board_id: &str, title: &str, now_ms: i64) -> Result<BoardDoc> {
        validate_board_id(board_id)?;
        let doc = BoardDoc::new(board_id, title, now_ms)?;
        self.save_board_doc(&doc)?;
        Ok(doc)
    }

    pub fn save_board_doc(&self, doc: &BoardDoc) -> Result<()> {
        validate_board_id(doc.id())?;
        write_atomic(&self.board_doc_path(doc.id()), &doc.to_bytes()?)?;
        self.project_board(doc)?;
        Ok(())
    }

    fn project_board(&self, doc: &BoardDoc) -> Result<()> {
        let json = serde_json::to_string_pretty(&doc.to_json()?)?;
        write_atomic(&self.board_projection_path(doc.id()), json.as_bytes())?;
        Ok(())
    }

    // ----- notes --------------------------------------------------------

    /// Live (non-tombstoned) note ids in the core Loro store.
    pub fn note_ids(&self) -> Result<Vec<String>> {
        let dir = store_dir(&self.root);
        let mut ids = Vec::new();
        if !dir.exists() {
            return Ok(ids);
        }
        let tombstones = self.tombstoned_ids()?;
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(id) = note_id_from_filename(&name) {
                if !tombstones.contains(&id) {
                    ids.push(id);
                }
            }
        }
        ids.sort();
        Ok(ids)
    }

    pub fn load_note_doc(&self, note_id: &str) -> Result<NoteDoc> {
        let path = doc_path(&self.root, note_id);
        if !path.exists() {
            return Err(SyncError::NotFound(format!("note {note_id}")));
        }
        let doc = NoteDoc::from_bytes(&std::fs::read(path)?)?;
        Ok(doc)
    }

    pub fn save_note_doc(&self, doc: &NoteDoc) -> Result<()> {
        write_atomic(&doc_path(&self.root, doc.id()), &doc.to_bytes()?)?;
        Ok(())
    }

    /// All document ids: vault doc, live notes, boards.
    pub fn doc_ids(&self) -> Result<Vec<DocId>> {
        let mut out = vec![DocId::Vault];
        for id in self.note_ids()? {
            out.push(DocId::Note(id));
        }
        for id in self.board_ids()? {
            out.push(DocId::Board(id));
        }
        Ok(out)
    }

    // ----- unified CRDT seam --------------------------------------------

    pub fn version_vector(&self, id: &DocId) -> Result<VersionVector> {
        match id {
            DocId::Vault => Ok(self.vault_doc()?.version_vector()),
            DocId::Note(note_id) => {
                if self.tombstoned_ids()?.contains(note_id) {
                    return Ok(VersionVector::new());
                }
                let path = doc_path(&self.root, note_id);
                if !path.exists() {
                    return Ok(VersionVector::new());
                }
                Ok(self.load_note_doc(note_id)?.version_vector())
            }
            DocId::Board(board_id) => Ok(self.board_doc(board_id)?.version_vector()),
        }
    }

    pub fn vv_summary(&self, id: &DocId) -> Result<VvSummary> {
        Ok(VvSummary::from_vv(&self.version_vector(id)?))
    }

    pub fn export_updates(&self, id: &DocId, since: &VersionVector) -> Result<Vec<u8>> {
        match id {
            DocId::Vault => self.vault_doc()?.export_updates(since),
            DocId::Note(note_id) => Ok(self.load_note_doc(note_id)?.export_updates(since)?),
            DocId::Board(board_id) => self.board_doc(board_id)?.export_updates(since),
        }
    }

    pub fn export_snapshot(&self, id: &DocId) -> Result<Vec<u8>> {
        match id {
            DocId::Vault => self.vault_doc()?.to_bytes(),
            DocId::Note(note_id) => Ok(self.load_note_doc(note_id)?.to_bytes()?),
            DocId::Board(board_id) => self.board_doc(board_id)?.to_bytes(),
        }
    }

    /// Import a snapshot or update blob for a doc and persist the merged Loro
    /// state without touching Markdown/board projections. Rejects updates for
    /// tombstoned notes (`PermissionDenied`).
    pub fn import_raw(&self, id: &DocId, bytes: &[u8]) -> Result<AckStatus> {
        if bytes.is_empty() {
            return Ok(AckStatus::Ok);
        }
        match id {
            DocId::Vault => {
                let vault = self.vault_doc()?;
                vault.import(bytes)?;
                self.save_vault_doc(&vault)?;
                self.apply_remote_tombstones()?;
                Ok(AckStatus::Ok)
            }
            DocId::Note(note_id) => {
                if self.tombstoned_ids()?.contains(note_id) {
                    return Ok(AckStatus::PermissionDenied);
                }
                let existing = doc_path(&self.root, note_id).exists();
                let doc = if existing {
                    let doc = self.load_note_doc(note_id)?;
                    doc.import(bytes)?;
                    doc
                } else {
                    let snap = raw_import_to_snapshot(bytes)?;
                    NoteDoc::from_bytes(&snap)?
                };
                if doc.id() != note_id {
                    return Err(SyncError::Protocol(format!(
                        "note update for {note_id} carried doc id {}",
                        doc.id()
                    )));
                }
                let mut meta = doc.meta()?;
                let resolved = self.resolve_note_path(note_id, &meta.path, !existing)?;
                if resolved != meta.path {
                    meta.path = resolved;
                    doc.write_meta(&meta)?;
                }
                write_atomic(&doc_path(&self.root, note_id), &doc.to_bytes()?)?;
                Ok(AckStatus::Ok)
            }
            DocId::Board(board_id) => {
                let path = self.board_doc_path(board_id);
                let doc = if path.exists() {
                    let doc = self.board_doc(board_id)?;
                    doc.import(bytes)?;
                    doc
                } else {
                    let snap = raw_import_to_snapshot(bytes)?;
                    BoardDoc::from_bytes(&snap)?
                };
                if doc.id() != board_id {
                    return Err(SyncError::Protocol(format!(
                        "board update for {board_id} carried doc id {}",
                        doc.id()
                    )));
                }
                write_atomic(&path, &doc.to_bytes()?)?;
                Ok(AckStatus::Ok)
            }
        }
    }

    /// Import a blob and refresh that doc's readable projection (notes
    /// Markdown + sidecar, board JSON). Rejects tombstoned notes.
    pub fn import_bytes(&self, id: &DocId, bytes: &[u8]) -> Result<AckStatus> {
        let status = self.import_raw(id, bytes)?;
        if status == AckStatus::Ok {
            match id {
                DocId::Vault => {}
                DocId::Note(note_id) => {
                    let doc = self.load_note_doc(note_id)?;
                    project_doc(&self.root, &doc)?;
                }
                DocId::Board(board_id) => {
                    let doc = self.board_doc(board_id)?;
                    self.project_board(&doc)?;
                }
            }
        }
        Ok(status)
    }

    /// Apply an incoming blob, converting errors into `invalid_update`.
    pub fn apply_incoming(&self, id: &DocId, bytes: &[u8]) -> (AckStatus, Option<String>) {
        match self.import_bytes(id, bytes) {
            Ok(status) => (status, None),
            Err(e) => (AckStatus::InvalidUpdate, Some(e.to_string())),
        }
    }

    /// Rewrite every projection (notes Markdown + sidecars, board JSON) from
    /// the CRDT docs. Tombstoned notes are removed first.
    pub fn refresh_projections(&self) -> Result<()> {
        self.apply_remote_tombstones()?;
        for note_id in self.note_ids()? {
            let doc = self.load_note_doc(&note_id)?;
            project_doc(&self.root, &doc)?;
        }
        for board_id in self.board_ids()? {
            let doc = self.board_doc(&board_id)?;
            self.project_board(&doc)?;
        }
        Ok(())
    }

    /// Reconcile Markdown files in the working tree with the Loro docs
    /// (core's projector rules: unchanged blocks keep ids, equal input is a
    /// no-op). Used after importing remote bundles so human edits committed
    /// directly to Markdown are folded into the CRDT.
    pub fn reconcile_markdown(&self) -> Result<()> {
        let _vault = self.open_core_vault(true)?;
        self.refresh_projections()?;
        Ok(())
    }

    fn resolve_note_path(&self, note_id: &str, desired: &str, is_new: bool) -> Result<String> {
        if desired.is_empty() || desired.contains("..") || desired.starts_with('/') {
            return Err(SyncError::Protocol(format!(
                "note {note_id} has invalid path {desired:?}"
            )));
        }
        let mut used = HashSet::new();
        for other in self.note_ids()? {
            if other == note_id {
                continue;
            }
            if let Ok(doc) = self.load_note_doc(&other) {
                if let Ok(meta) = doc.meta() {
                    used.insert(meta.path);
                }
            }
        }
        let file_belongs_to_note = |rel: &str| -> bool {
            let Ok(content) = std::fs::read_to_string(self.root.join(rel)) else {
                return false;
            };
            match aswattha_core::frontmatter::parse_note_file(&content) {
                Ok((Some(parsed), _)) => parsed.id.as_deref() == Some(note_id),
                _ => false,
            }
        };
        let path_taken = |rel: &str, used: &HashSet<String>| -> bool {
            used.contains(rel)
                || (is_new && self.root.join(rel).exists() && !file_belongs_to_note(rel))
        };
        if !path_taken(desired, &used) {
            return Ok(desired.to_string());
        }
        let (dir, file) = match desired.rsplit_once('/') {
            Some((d, f)) => (d, f),
            None => ("", desired),
        };
        let stem = file.strip_suffix(".md").unwrap_or(file);
        for n in 2..10_000 {
            let candidate = if dir.is_empty() {
                format!("{stem}-{n}.md")
            } else {
                format!("{dir}/{stem}-{n}.md")
            };
            if !path_taken(&candidate, &used) {
                return Ok(candidate);
            }
        }
        Err(SyncError::Other(format!(
            "could not find a free path for note {note_id}"
        )))
    }
}

fn validate_board_id(board_id: &str) -> Result<()> {
    if board_id.is_empty()
        || board_id.contains('/')
        || board_id.contains('\\')
        || board_id.contains("..")
    {
        return Err(SyncError::InvalidArgument(format!(
            "invalid board id: {board_id}"
        )));
    }
    Ok(())
}

/// Materialize an update or snapshot blob into a standalone Loro snapshot.
fn raw_import_to_snapshot(bytes: &[u8]) -> Result<Vec<u8>> {
    let doc = LoroDoc::new();
    doc.import(bytes).map_err(SyncError::loro)?;
    doc.commit();
    doc.export(ExportMode::Snapshot).map_err(SyncError::loro)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_paths_and_board_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let _vault = Vault::init(&root, Some("Test")).unwrap();
        let store = SyncStore::open(&root).unwrap();
        assert_eq!(store.doc_ids().unwrap(), vec![DocId::Vault]);
        let board = store.create_board("ideas", "Ideas", 100).unwrap();
        board
            .upsert_item("card-1", &serde_json::json!({"x": 1, "y": 2}), 101)
            .unwrap();
        store.save_board_doc(&board).unwrap();
        assert_eq!(
            store.doc_ids().unwrap(),
            vec![DocId::Vault, DocId::Board("ideas".into())]
        );
        let json: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(store.board_projection_path("ideas")).unwrap(),
        )
        .unwrap();
        assert_eq!(json["items"]["card-1"]["x"], 1);
        assert!(store.create_board("../evil", "x", 1).is_err());
    }
}
