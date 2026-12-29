//! GitHub bridge: readable Markdown + encrypted CRDT bundles + a plaintext
//! manifest, with fast-forward-only pushes.
//!
//! Rules enforced here:
//! * commits contain `notes/**/*.md`, `boards/*.json` (readable projection),
//!   `.aswattha/sync/bundles/bundle-NNNNNN.age` (encrypted Loro deltas),
//!   `.aswattha/sync/keys/*.age` (wrapped `K_vault` copies) and
//!   `.aswattha/manifest.json` (plaintext index, no secrets);
//! * local machine state (`.aswattha/store/`, `.aswattha/sync/local/`,
//!   `.aswattha/vault.json`, tombstones, sidecars, derived index) is never
//!   committed;
//! * pushes are FF-only (`git push origin HEAD:<branch>`, never `+`/`--force`);
//! * when a push is rejected, the loser fetches, imports the remote bundles
//!   into the Loro docs (CRDT merge), merges the remote branch with
//!   `-s ours` (never a text merge of Markdown), regenerates the projection,
//!   commits, and pushes again.

use std::collections::BTreeSet;
use std::path::Path;
use std::process::Command;

use aswattha_core::projector::write_atomic;
use serde::{Deserialize, Serialize};

use crate::bundle::{
    apply_bundle, build_bundle, build_snapshot_bundle, bundle_record, decrypt_sync_bundle,
    encrypt_sync_bundle, BundleRecord, Manifest,
};
use crate::crypto::KeyRing;
use crate::docstore::SyncStore;
use crate::error::{Result, SyncError};
use crate::identity::DeviceIdentity;
use crate::pairing::{register_local_device, revoke_device};

const ASWATTHA_README: &str = r#"# Aswattha sync repository

This directory is managed by Aswattha's GitHub sync bridge.

- `notes/**/*.md` and `boards/*.json` are the readable projection of the
  vault's CRDT documents. A bare clone is useful without Aswattha installed.
- `.aswattha/sync/bundles/bundle-NNNNNN.age` are encrypted Loro CRDT bundles
  (XChaCha20-Poly1305 under `K_vault`; vault id, key epoch and sequence are
  bound as associated data). The CRDT is the merger: Markdown files are never
  text-merged and history is never force-pushed.
- `.aswattha/sync/keys/device-<endpoint-id>.age` holds `K_vault` wrapped to
  that device's age post-quantum recipient (`age1pq1...`).
- `.aswattha/sync/keys/recovery.age` holds `K_vault` wrapped to the vault
  passphrase (age scrypt recipient). A fresh device can boot from a clone of
  this repo plus the passphrase alone.
- `.aswattha/manifest.json` is the plaintext, human-auditable index: vault id
  and name, device registry (including revoked devices), key epoch, and the
  bundle index with per-document version-vector summaries. It contains no
  secrets and no note content.

Local machine state (`.aswattha/store/`, `.aswattha/sync/local/`,
`.aswattha/vault.json`, `.aswattha/tombstones.json`, sidecars and the derived
search/graph index) is never committed.
"#;

const GITIGNORE_LINES: &[&str] = &[
    ".aswattha/store/",
    ".aswattha/state/",
    ".aswattha/sync/local/",
    ".aswattha/sync/boards/",
    ".aswattha/sync/vault.loro",
    ".aswattha/vault.json",
    ".aswattha/tombstones.json",
    "notes/**/*.json",
];

/// Result of a push attempt.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PushOutcome {
    pub pushed: bool,
    pub up_to_date: bool,
    pub attempts: u32,
    pub bundle_seq: Option<u64>,
    pub imported_bundles: Vec<u64>,
    pub merged_remote: bool,
    pub commit: Option<String>,
}

/// Result of a pull.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PullReport {
    pub fetched: bool,
    pub fast_forwarded: bool,
    pub remote_bundles: usize,
    pub imported_bundles: Vec<u64>,
    pub skipped_bundles: Vec<u64>,
    pub rejected_docs: Vec<(String, String)>,
}

/// Result of a full `sync()` (pull then push).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SyncOutcome {
    pub pull: PullReport,
    pub push: PushOutcome,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct BridgeState {
    #[serde(default)]
    imported_bundles: BTreeSet<u64>,
}

impl BridgeState {
    fn load(local_dir: &Path) -> Result<Self> {
        let path = local_dir.join("bridge_state.json");
        if !path.exists() {
            return Ok(Self::default());
        }
        Ok(serde_json::from_str(&std::fs::read_to_string(path)?)?)
    }

    fn save(&self, local_dir: &Path) -> Result<()> {
        let path = local_dir.join("bridge_state.json");
        write_atomic(&path, serde_json::to_string_pretty(self)?.as_bytes())?;
        Ok(())
    }
}

#[derive(Clone, Debug, Default)]
struct ImportReport {
    imported: Vec<u64>,
    skipped: Vec<u64>,
    rejected_docs: Vec<(String, String)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PushStatus {
    Pushed,
    Rejected,
}

/// Git-backed sync bridge over a vault directory.
pub struct GitBridge {
    store: SyncStore,
    identity: DeviceIdentity,
    remote: String,
    branch: String,
}

impl std::fmt::Debug for GitBridge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GitBridge")
            .field("root", &self.store.root())
            .field("remote", &self.remote)
            .field("branch", &self.branch)
            .finish()
    }
}

impl GitBridge {
    /// Open the bridge over a vault that is a git work tree.
    pub fn open(vault_root: impl AsRef<Path>, remote: &str, branch: &str) -> Result<Self> {
        let store = SyncStore::open(vault_root)?;
        let identity = DeviceIdentity::load_or_create(
            &store.local_dir(),
            &crate::default_device_name(),
            crate::now_ms(),
        )?;
        let bridge = Self {
            store,
            identity,
            remote: remote.to_string(),
            branch: branch.to_string(),
        };
        bridge.ensure_repo()?;
        Ok(bridge)
    }

    pub fn new(
        store: SyncStore,
        identity: DeviceIdentity,
        remote: &str,
        branch: &str,
    ) -> Result<Self> {
        let bridge = Self {
            store,
            identity,
            remote: remote.to_string(),
            branch: branch.to_string(),
        };
        bridge.ensure_repo()?;
        Ok(bridge)
    }

    pub fn store(&self) -> &SyncStore {
        &self.store
    }

    pub fn identity(&self) -> &DeviceIdentity {
        &self.identity
    }

    fn ensure_repo(&self) -> Result<()> {
        let out = self.run_git(&["rev-parse", "--is-inside-work-tree"])?;
        if !out.status.success() {
            return Err(SyncError::Git(format!(
                "{} is not a git repository (run git init or clone first)",
                self.store.root().display()
            )));
        }
        Ok(())
    }

    fn run_git(&self, args: &[&str]) -> Result<std::process::Output> {
        Command::new("git")
            .arg("-C")
            .arg(self.store.root())
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .map_err(|e| SyncError::Git(format!("failed to run git: {e}")))
    }

    fn git_ok(&self, args: &[&str]) -> Result<String> {
        let out = self.run_git(args)?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
        } else {
            Err(SyncError::Git(format!(
                "git {} failed: {}",
                args.join(" "),
                String::from_utf8_lossy(&out.stderr).trim()
            )))
        }
    }

    fn remote_ref(&self) -> String {
        format!("{}/{}", self.remote, self.branch)
    }

    fn has_remote_branch(&self) -> Result<bool> {
        let out = self.run_git(&["rev-parse", "--verify", &self.remote_ref()])?;
        Ok(out.status.success())
    }

    fn is_ancestor(&self, ancestor: &str, descendant: &str) -> Result<bool> {
        let out = self.run_git(&["merge-base", "--is-ancestor", ancestor, descendant])?;
        Ok(out.status.success())
    }

    fn head_exists(&self) -> Result<bool> {
        let out = self.run_git(&["rev-parse", "--verify", "HEAD"])?;
        Ok(out.status.success())
    }

    fn read_remote_file(&self, rel_path: &str) -> Result<Option<Vec<u8>>> {
        let spec = format!("{}:{}", self.remote_ref(), rel_path);
        let out = self.run_git(&["show", &spec])?;
        if out.status.success() {
            Ok(Some(out.stdout))
        } else {
            Ok(None)
        }
    }

    fn read_remote_manifest(&self) -> Result<Option<Manifest>> {
        let Some(bytes) = self.read_remote_file(".aswattha/manifest.json")? else {
            return Ok(None);
        };
        let manifest: Manifest = serde_json::from_slice(&bytes)?;
        Ok(Some(manifest))
    }

    fn fetch_remote(&self) -> Result<bool> {
        let out = self.run_git(&["fetch", &self.remote, &self.branch])?;
        if out.status.success() {
            return Ok(true);
        }
        if !self.has_remote_branch()? {
            return Ok(false);
        }
        Err(SyncError::Git(format!(
            "git fetch failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )))
    }

    fn local_manifest(&self) -> Result<Manifest> {
        if let Some(m) = Manifest::load(&self.store.manifest_path())? {
            return Ok(m);
        }
        let cfg = self.store.config()?;
        Ok(Manifest::new(&cfg.vault_id, &cfg.name, cfg.created_at))
    }

    fn sync_manifest_from_vault(&self, manifest: &mut Manifest) -> Result<()> {
        let vault = self.store.vault_doc()?;
        for rec in vault.devices() {
            manifest.upsert_device(rec);
        }
        manifest.key_epoch = manifest.key_epoch.max(vault.key_epoch());
        if let Some(ring) = KeyRing::load(&self.store.local_dir().join("keyring.json"))? {
            manifest.key_epoch = manifest.key_epoch.max(ring.current_epoch);
        }
        Ok(())
    }

    /// Merge remote manifest metadata into the local manifest; returns seqs
    /// where the local unpublished record collided with a published one.
    fn merge_manifests(&self, local: &mut Manifest, remote: &Manifest) -> Result<Vec<u64>> {
        local.key_epoch = local.key_epoch.max(remote.key_epoch);
        for rec in &remote.devices {
            match local
                .devices
                .iter_mut()
                .find(|d| d.device_id == rec.device_id)
            {
                Some(existing) => {
                    let newly_revoked =
                        rec.revoked_at_ms.is_some() && existing.revoked_at_ms.is_none();
                    let newer_active = existing.revoked_at_ms.is_none()
                        && rec.revoked_at_ms.is_none()
                        && rec.added_at_ms > existing.added_at_ms;
                    if newly_revoked || newer_active {
                        *existing = rec.clone();
                    } else if existing.revoked_at_ms.is_none() && rec.key_epoch > existing.key_epoch
                    {
                        existing.key_epoch = rec.key_epoch;
                    }
                }
                None => local.devices.push(rec.clone()),
            }
        }
        local.devices.sort_by(|a, b| a.device_id.cmp(&b.device_id));

        let mut collisions = Vec::new();
        for rec in &remote.bundles {
            if let Some(existing) = local.bundles.iter_mut().find(|b| b.seq == rec.seq) {
                let differs = existing.device_id != rec.device_id
                    || existing.file != rec.file
                    || existing.epoch != rec.epoch
                    || existing.created_at_ms != rec.created_at_ms;
                if differs {
                    collisions.push(rec.seq);
                    *existing = rec.clone();
                }
            } else {
                local.bundles.push(rec.clone());
            }
        }
        local.bundles.sort_by_key(|b| b.seq);
        // The published copy wins on a sequence collision: restore its bytes
        // into the working tree so the tree matches the merged manifest.
        for seq in &collisions {
            if let Some(rec) = remote.bundles.iter().find(|b| b.seq == *seq) {
                if let Some(bytes) = self.read_remote_file(&rec.file)? {
                    write_atomic(&self.store.root().join(&rec.file), &bytes)?;
                }
            }
        }
        Ok(collisions)
    }

    fn import_remote_bundles(&self, remote: &Manifest) -> Result<ImportReport> {
        let mut state = BridgeState::load(&self.store.local_dir())?;
        let ring = KeyRing::load(&self.store.local_dir().join("keyring.json"))?
            .ok_or_else(|| SyncError::Crypto("local key ring is missing".into()))?;
        let mut report = ImportReport::default();
        let mut records = remote.bundles.clone();
        records.sort_by_key(|b| b.seq);
        for rec in &records {
            if state.imported_bundles.contains(&rec.seq) {
                continue;
            }
            let Ok(key) = ring.key(rec.epoch) else {
                report.skipped.push(rec.seq);
                continue;
            };
            let Some(bytes) = self.read_remote_file(&rec.file)? else {
                report.skipped.push(rec.seq);
                continue;
            };
            let bundle = decrypt_sync_bundle(&key, &remote.vault_id, rec.epoch, rec.seq, &bytes)?;
            let applied = apply_bundle(&self.store, &bundle, false)?;
            for (doc, err) in applied.rejected {
                report.rejected_docs.push((doc.key(), err));
            }
            state.imported_bundles.insert(rec.seq);
            report.imported.push(rec.seq);
        }
        state.save(&self.store.local_dir())?;
        Ok(report)
    }

    fn mark_imported(&self, seq: u64) -> Result<()> {
        let mut state = BridgeState::load(&self.store.local_dir())?;
        state.imported_bundles.insert(seq);
        state.save(&self.store.local_dir())
    }

    fn write_repo_docs(&self) -> Result<()> {
        let root = self.store.root();
        std::fs::create_dir_all(root.join("notes"))?;
        let readme_path = self.store.readme_path();
        write_atomic(&readme_path, ASWATTHA_README.as_bytes())?;
        let gitignore = root.join(".gitignore");
        let existing = std::fs::read_to_string(&gitignore).unwrap_or_default();
        let mut out = existing.clone();
        let mut changed = false;
        for line in GITIGNORE_LINES {
            if !existing.lines().any(|l| l.trim() == *line) {
                if !out.is_empty() && !out.ends_with('\n') {
                    out.push('\n');
                }
                out.push_str(line);
                out.push('\n');
                changed = true;
            }
        }
        if changed {
            write_atomic(&gitignore, out.as_bytes())?;
        }
        Ok(())
    }

    fn build_bundle_and_manifest(
        &self,
        manifest: &mut Manifest,
        seq: u64,
        now_ms: i64,
        force_snapshot: bool,
    ) -> Result<Option<BundleRecord>> {
        let existing_manifest = Manifest::load(&self.store.manifest_path())?;
        register_local_device(&self.store, &self.identity, now_ms)?;
        self.sync_manifest_from_vault(manifest)?;
        let ring = KeyRing::load(&self.store.local_dir().join("keyring.json"))?
            .ok_or_else(|| SyncError::Crypto("local key ring is missing".into()))?;
        let epoch = ring.current_epoch;
        let key = ring.current_key()?;
        manifest.key_epoch = manifest.key_epoch.max(epoch);
        let mut parents: Vec<u64> = manifest.bundles.iter().map(|b| b.seq).collect();
        if parents.len() > 8 {
            parents = parents.split_off(parents.len() - 8);
        }
        let bundle_opt = if force_snapshot {
            Some(build_snapshot_bundle(
                &self.store,
                &self.identity.device_id,
                seq,
                epoch,
                now_ms,
            )?)
        } else {
            build_bundle(
                &self.store,
                &manifest.known_vv(),
                &self.identity.device_id,
                seq,
                epoch,
                now_ms,
            )?
        };
        let mut record = None;
        if let Some(bundle) = bundle_opt {
            let ciphertext = encrypt_sync_bundle(&key, &bundle)?;
            let rel = crate::bundle::bundle_rel_path(seq);
            write_atomic(&self.store.root().join(&rel), &ciphertext)?;
            let rec = bundle_record(&bundle, rel, parents);
            manifest.add_bundle(rec.clone(), now_ms);
            record = Some(rec);
        } else if let Some(existing) = &existing_manifest {
            let mut candidate = manifest.clone();
            candidate.updated_at_ms = existing.updated_at_ms;
            if *existing == candidate {
                manifest.updated_at_ms = existing.updated_at_ms;
            } else {
                manifest.updated_at_ms = now_ms;
            }
        } else {
            manifest.updated_at_ms = now_ms;
        }
        manifest.save(&self.store.manifest_path())?;
        self.write_repo_docs()?;
        self.store.refresh_projections()?;
        Ok(record)
    }

    fn stage_and_commit(&self, message: &str) -> Result<Option<String>> {
        self.write_repo_docs()?;
        let mut args: Vec<&str> = vec![
            "add",
            "-A",
            "--",
            "notes",
            ".aswattha/manifest.json",
            ".aswattha/README.md",
            ".aswattha/sync/bundles",
            ".aswattha/sync/keys",
            ".gitignore",
        ];
        let has_boards = self.store.root().join("boards").exists();
        if has_boards {
            args.push("boards");
        }
        self.git_ok(&args)?;
        let diff = self.run_git(&["diff", "--cached", "--quiet"])?;
        if diff.status.success() {
            return Ok(None);
        }
        self.git_ok(&["commit", "-m", message])?;
        let sha = self.git_ok(&["rev-parse", "HEAD"])?;
        Ok(Some(sha))
    }

    fn push_ff(&self) -> Result<PushStatus> {
        let refspec = format!("HEAD:{}", self.branch);
        let out = self.run_git(&["push", &self.remote, &refspec])?;
        if out.status.success() {
            return Ok(PushStatus::Pushed);
        }
        let stderr = String::from_utf8_lossy(&out.stderr);
        let lower = stderr.to_lowercase();
        if lower.contains("rejected")
            || lower.contains("non-fast-forward")
            || lower.contains("fetch first")
        {
            Ok(PushStatus::Rejected)
        } else {
            Err(SyncError::Git(format!(
                "git push failed: {}",
                stderr.trim()
            )))
        }
    }

    /// Ensure local history contains the remote tip without ever text-merging
    /// Markdown: `git merge -s ours` records the remote commit as a parent and
    /// keeps our tree; the CRDT merge decides file contents afterwards.
    fn merge_remote_ours(&self) -> Result<()> {
        if !self.has_remote_branch()? {
            return Ok(());
        }
        let remote_ref = self.remote_ref();
        if self.is_ancestor(&remote_ref, "HEAD")? {
            return Ok(());
        }
        if !self.head_exists()? {
            return Err(SyncError::Git(
                "remote has commits but this checkout has none; clone the repo or bootstrap from it first"
                    .into(),
            ));
        }
        let merge = self.run_git(&[
            "merge",
            "-s",
            "ours",
            "--no-edit",
            "--allow-unrelated-histories",
            &remote_ref,
        ])?;
        if merge.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&merge.stderr).to_string();
        if stderr.contains("would be overwritten") || stderr.contains("local changes") {
            // Preserve local state in a commit first, then retry the ours merge.
            let now = crate::now_ms();
            let msg = format!(
                "aswattha sync ({}, {})",
                self.identity.short_id(),
                format_utc_ms(now)
            );
            let _ = self.stage_and_commit(&msg)?;
            self.git_ok(&[
                "merge",
                "-s",
                "ours",
                "--no-edit",
                "--allow-unrelated-histories",
                &remote_ref,
            ])?;
            return Ok(());
        }
        Err(SyncError::Git(format!(
            "git merge -s ours failed: {}",
            stderr.trim()
        )))
    }

    /// Push local state to the sync repo (FF-only). On rejection: fetch,
    /// import remote bundles, merge with `-s ours`, re-project, re-commit and
    /// push again.
    pub fn push(&self) -> Result<PushOutcome> {
        self.push_internal(false)
    }

    fn push_internal(&self, force_snapshot: bool) -> Result<PushOutcome> {
        self.ensure_repo()?;
        let max_attempts = 4u32;
        let mut imported_total = Vec::new();
        let mut merged_remote = false;
        let mut authored_seqs: Vec<u64> = Vec::new();
        for attempt in 1..=max_attempts {
            let fetched = self.fetch_remote()?;
            let remote = if fetched {
                self.read_remote_manifest()?
            } else {
                None
            };
            if remote.is_some()
                && self.has_remote_branch()?
                && !self.is_ancestor(&self.remote_ref(), "HEAD")?
            {
                self.merge_remote_ours()?;
                merged_remote = true;
            }
            let mut imported_this_round = Vec::new();
            if let Some(rm) = &remote {
                let report = self.import_remote_bundles(rm)?;
                imported_this_round = report.imported.clone();
                imported_total.extend(report.imported);
            }
            if !imported_this_round.is_empty() {
                self.store.refresh_projections()?;
            }
            let mut local = self.local_manifest()?;
            if let Some(rm) = &remote {
                self.merge_manifests(&mut local, rm)?;
            }
            self.sync_manifest_from_vault(&mut local)?;
            let now = crate::now_ms();
            let seq = local.next_seq();
            let record = self.build_bundle_and_manifest(&mut local, seq, now, force_snapshot)?;
            if let Some(rec) = &record {
                authored_seqs.push(rec.seq);
            }
            let message = format!(
                "aswattha sync ({}, {})",
                self.identity.short_id(),
                format_utc_ms(now)
            );
            let commit = self.stage_and_commit(&message)?;
            let ahead = if self.has_remote_branch()? {
                let out = self.run_git(&[
                    "rev-list",
                    "--count",
                    &format!("{}..HEAD", self.remote_ref()),
                ])?;
                if out.status.success() {
                    String::from_utf8_lossy(&out.stdout)
                        .trim()
                        .parse::<u64>()
                        .unwrap_or(0)
                } else {
                    1
                }
            } else {
                1
            };
            if commit.is_none() && ahead == 0 {
                return Ok(PushOutcome {
                    pushed: false,
                    up_to_date: true,
                    attempts: attempt,
                    bundle_seq: authored_seqs.last().copied(),
                    imported_bundles: imported_total,
                    merged_remote,
                    commit: None,
                });
            }
            match self.push_ff()? {
                PushStatus::Pushed => {
                    for seq in &authored_seqs {
                        self.mark_imported(*seq)?;
                    }
                    return Ok(PushOutcome {
                        pushed: true,
                        up_to_date: false,
                        attempts: attempt,
                        bundle_seq: authored_seqs.last().copied(),
                        imported_bundles: imported_total,
                        merged_remote,
                        commit,
                    });
                }
                PushStatus::Rejected => {
                    continue;
                }
            }
        }
        Err(SyncError::Git(format!(
            "push rejected after {max_attempts} attempts (never force-pushing)"
        )))
    }

    /// Pull remote state: fetch, fast-forward the local branch when possible,
    /// import new bundles into the CRDT, fold Markdown changes in, and
    /// regenerate the projection.
    pub fn pull(&self) -> Result<PullReport> {
        self.ensure_repo()?;
        let fetched = self.fetch_remote()?;
        let remote = if fetched {
            self.read_remote_manifest()?
        } else {
            None
        };
        let mut report = PullReport {
            fetched,
            ..Default::default()
        };
        let ring_epochs: Vec<u32> = KeyRing::load(&self.store.local_dir().join("keyring.json"))?
            .map(|r| r.epochs())
            .unwrap_or_default();
        let unreadable_new = remote
            .as_ref()
            .map(|rm| rm.bundles.iter().any(|b| !ring_epochs.contains(&b.epoch)))
            .unwrap_or(false);
        if fetched && self.has_remote_branch()? && !unreadable_new {
            let status = self.git_ok(&["status", "--porcelain"])?;
            let clean = status.is_empty();
            if clean
                && self.head_exists()?
                && self.is_ancestor("HEAD", &self.remote_ref())?
                && !self.is_ancestor(&self.remote_ref(), "HEAD")?
            {
                self.git_ok(&["merge", "--ff-only", &self.remote_ref()])?;
                report.fast_forwarded = true;
            }
        }
        if let Some(rm) = &remote {
            report.remote_bundles = rm.bundles.len();
            let imported = self.import_remote_bundles(rm)?;
            report.imported_bundles = imported.imported;
            report.skipped_bundles = imported.skipped;
            report.rejected_docs = imported.rejected_docs;
            if unreadable_new {
                // This device cannot read the current key epoch (it was
                // revoked or rotated out): keep its local state untouched.
                return Ok(report);
            }
            let mut local = self.local_manifest()?;
            self.merge_manifests(&mut local, rm)?;
            self.sync_manifest_from_vault(&mut local)?;
            let merged_different = local != *rm;
            if merged_different {
                local.save(&self.store.manifest_path())?;
            }
            self.write_repo_docs()?;
            self.store.refresh_projections()?;
        } else if report.fast_forwarded {
            self.store.refresh_projections()?;
        }
        Ok(report)
    }

    /// Pull then push.
    pub fn sync(&self) -> Result<SyncOutcome> {
        let pull = self.pull()?;
        let push = self.push()?;
        Ok(SyncOutcome { pull, push })
    }

    /// Revoke a device (rotates `K_vault`, rewraps remaining devices and the
    /// recovery copy), then publish a full-snapshot bundle under the new
    /// epoch. The removed device cannot decrypt any later bundle; old bundles
    /// stay readable to it (forward-looking rotation).
    pub fn revoke_device_and_push(
        &self,
        device_id: &str,
        recovery_passphrase: &str,
        now_ms: i64,
        recovery_log_n: Option<u8>,
    ) -> Result<PushOutcome> {
        self.ensure_repo()?;
        let (_ring, _epoch) = revoke_device(
            &self.store,
            device_id,
            now_ms,
            recovery_passphrase,
            recovery_log_n,
        )?;
        self.push_internal(true)
    }
}

/// Initialise a git repository in `vault_root` with `remote_url` as origin.
pub fn init_repo(vault_root: &Path, remote_url: &str, branch: &str) -> Result<()> {
    let run = |args: &[&str]| -> Result<()> {
        let out = Command::new("git")
            .arg("-C")
            .arg(vault_root)
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .map_err(|e| SyncError::Git(format!("failed to run git: {e}")))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(SyncError::Git(format!(
                "git {} failed: {}",
                args.join(" "),
                String::from_utf8_lossy(&out.stderr).trim()
            )))
        }
    };
    run(&["init", "-b", branch])?;
    let has_origin = Command::new("git")
        .arg("-C")
        .arg(vault_root)
        .args(["remote", "get-url", "origin"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if has_origin {
        run(&["remote", "set-url", "origin", remote_url])?;
    } else {
        run(&["remote", "add", "origin", remote_url])?;
    }
    Ok(())
}

/// Clone a sync repo into `target`.
pub fn clone_repo(remote_url: &str, target: &Path) -> Result<()> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let out = Command::new("git")
        .args(["clone", remote_url, &target.to_string_lossy()])
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| SyncError::Git(format!("failed to run git clone: {e}")))?;
    if !out.status.success() {
        return Err(SyncError::Git(format!(
            "git clone failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

/// Create a local bare repo (used by tests and local remotes).
pub fn init_bare_repo(path: &Path, branch: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let out = Command::new("git")
        .args(["init", "--bare", "-b", branch, &path.to_string_lossy()])
        .output()
        .map_err(|e| SyncError::Git(format!("failed to run git init --bare: {e}")))?;
    if !out.status.success() {
        return Err(SyncError::Git(format!(
            "git init --bare failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

pub(crate) fn format_utc_ms(ms: i64) -> String {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms)
        .map(|d| d.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_else(|| format!("{ms}ms"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_formatting_is_stable() {
        assert_eq!(format_utc_ms(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc_ms(1_700_000_000_000), "2023-11-14T22:13:20Z");
    }
}
