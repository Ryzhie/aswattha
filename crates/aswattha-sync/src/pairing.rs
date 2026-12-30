//! Pairing: SAS over the iroh connection, then vault-key handoff via age PQ
//! recipient, plus vault-key initialisation, envelope rewrapping, revocation
//! rotation, and bootstrap-from-repo recovery.
//!
//! Pairing transcript:
//! 1. joiner sends `PairHello { endpoint_id, wrap_recipient, nonce }`;
//! 2. host checks `endpoint_id == connection.remote_id()`, replies with its
//!    own `PairHello`;
//! 3. both derive the same short authentication string from both endpoint
//!    ids and both nonces and show it to the human;
//! 4. joiner sends `Confirm { accepted }`; host only sends `KeyHandoff`
//!    after both humans accepted;
//! 5. host wraps `K_vault` to the joiner's PQ recipient and includes a
//!    key-confirmation tag;
//! 6. joiner unwraps, verifies the tag, stores the key, and acknowledges;
//!    host then registers the device in the vault doc and writes its
//!    envelope file.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use aswattha_core::projector::write_atomic;
use aswattha_core::store::{
    config_path, meta_dir, notes_dir, store_dir, tombstones_path, VaultConfig, VaultSettings,
    VAULT_SCHEMA,
};
use iroh::endpoint::{Connection, RecvStream, SendStream};
use iroh::{Endpoint, EndpointAddr};

use crate::bundle::{
    apply_bundle, decrypt_sync_bundle, device_envelope_rel_path, recovery_rel_path, Manifest,
};
use crate::crypto::{
    key_check, unwrap_recovery, unwrap_with_identity, verify_key_check, wrap_for_recipient,
    wrap_recovery, wrap_recovery_with_work_factor, EnvelopePayload, KeyRing, VaultKey,
};
use crate::docstore::SyncStore;
use crate::error::{Result, SyncError};
use crate::identity::{derive_sas, pairing_nonce, DeviceIdentity, SasCode};
use crate::protocol::{read_frame, write_frame, FrameHeader, PairMessage, ALPN};
use crate::transport::SyncNode;
use crate::vaultdoc::DeviceRecord;

/// Human confirmation callback: receives the SAS code, returns true to
/// accept the pairing.
pub type ConfirmFn = Arc<dyn Fn(&SasCode) -> bool + Send + Sync>;

/// Bound on a rejection drain where we wait for the peer to read our final
/// frame and close the connection: long enough under load, short enough that
/// a dead peer cannot hang the handler.
const PAIRING_CLOSE_TIMEOUT: Duration = Duration::from_secs(5);

/// Bound on the joiner's brief drain after its final frame; once the joiner
/// has already rejected, the peer's reply is advisory.
const PAIRING_REPLY_TIMEOUT: Duration = Duration::from_millis(400);

/// Outcome of a successful pairing (joiner side).
#[derive(Clone, Debug)]
pub struct PairOutcome {
    pub vault_id: String,
    pub vault_name: String,
    pub epoch: u32,
    pub peer_device_id: String,
    pub sas: SasCode,
}

/// Outcome of bootstrapping a fresh device from a cloned repo + passphrase.
#[derive(Clone, Debug)]
pub struct BootstrapOutcome {
    pub vault_id: String,
    pub vault_name: String,
    pub epoch: u32,
    pub imported_bundles: Vec<u64>,
    pub skipped_bundles: Vec<u64>,
}

fn hex_nonce(nonce: &[u8]) -> String {
    hex::encode(nonce)
}

/// Initialise vault keys on the vault's first device: generate `K_vault`,
/// write the device envelope + passphrase recovery copy, register the device
/// in the vault doc, and save the local key ring.
///
/// `recovery_log_n` overrides the scrypt work factor (tests use a small one;
/// production passes `None` for age's ~1 s target).
pub fn init_vault_keys(
    store: &SyncStore,
    identity: &DeviceIdentity,
    passphrase: &str,
    now_ms: i64,
    recovery_log_n: Option<u8>,
) -> Result<KeyRing> {
    let key = VaultKey::generate()?;
    let ring = KeyRing::new(key.clone());
    ring.save(&store.local_dir().join("keyring.json"))?;
    let payload = EnvelopePayload::new(&store.vault_id(), 1, &key);
    let wrapped_device = wrap_for_recipient(&identity.pq_recipient, &payload)?;
    write_atomic(
        &store
            .keys_dir()
            .join(format!("device-{}.age", identity.device_id)),
        &wrapped_device,
    )?;
    let recovery = match recovery_log_n {
        Some(n) => wrap_recovery_with_work_factor(passphrase, &payload, n)?,
        None => wrap_recovery(passphrase, &payload)?,
    };
    write_atomic(&store.keys_dir().join("recovery.age"), &recovery)?;
    let vault = store.vault_doc()?;
    vault.set_key_epoch(1)?;
    vault.put_device(&identity.device_record(now_ms, 1))?;
    store.save_vault_doc(&vault)?;
    Ok(ring)
}

/// Rewrap `K_vault` (current epoch) to every active device in the vault doc
/// and (when a passphrase is supplied) refresh the recovery copy. Envelope
/// files for revoked/unknown devices are removed.
pub fn rewrap_envelopes(
    store: &SyncStore,
    keyring: &KeyRing,
    passphrase: Option<&str>,
    recovery_log_n: Option<u8>,
) -> Result<()> {
    let vault = store.vault_doc()?;
    let epoch = keyring.current_epoch;
    let key = keyring.current_key()?;
    let vault_id = store.vault_id();
    let payload = EnvelopePayload::new(&vault_id, epoch, &key);
    let mut active_ids = std::collections::BTreeSet::new();
    let mut vault_changed = false;
    for rec in vault.devices() {
        if rec.is_revoked() {
            continue;
        }
        active_ids.insert(rec.device_id.clone());
        let path = store
            .keys_dir()
            .join(format!("device-{}.age", rec.device_id));
        // Age encryption is randomised; skip devices whose envelope for this
        // epoch is already on disk so repeated syncs don't churn the repo.
        if rec.key_epoch == epoch && path.exists() {
            continue;
        }
        let wrapped = wrap_for_recipient(&rec.wrap_recipient, &payload)?;
        write_atomic(&path, &wrapped)?;
        let mut updated = rec.clone();
        updated.key_epoch = epoch;
        vault.put_device(&updated)?;
        vault_changed = true;
    }
    if vault_changed {
        store.save_vault_doc(&vault)?;
    }
    if let Ok(entries) = std::fs::read_dir(store.keys_dir()) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(rest) = name.strip_prefix("device-") {
                if let Some(device_id) = rest.strip_suffix(".age") {
                    if !active_ids.contains(device_id) {
                        let _ = std::fs::remove_file(entry.path());
                    }
                }
            }
        }
    }
    match passphrase {
        Some(pass) => {
            let recovery = match recovery_log_n {
                Some(n) => wrap_recovery_with_work_factor(pass, &payload, n)?,
                None => wrap_recovery(pass, &payload)?,
            };
            write_atomic(&store.keys_dir().join("recovery.age"), &recovery)?;
        }
        None => {
            if !store.keys_dir().join("recovery.age").exists() {
                return Err(SyncError::Crypto(
                    "recovery passphrase required to write the recovery copy".into(),
                ));
            }
        }
    }
    Ok(())
}

/// Ensure this device is in the vault registry and has an envelope file for
/// the current key epoch (used before committing to a sync repo).
pub fn register_local_device(
    store: &SyncStore,
    identity: &DeviceIdentity,
    now_ms: i64,
) -> Result<()> {
    let ring = KeyRing::load(&store.local_dir().join("keyring.json"))?.ok_or_else(|| {
        SyncError::Crypto("local key ring is missing; pair or bootstrap first".into())
    })?;
    let vault = store.vault_doc()?;
    let existing = vault.device(&identity.device_id);
    let needs_put = match &existing {
        None => true,
        Some(rec) => rec.is_revoked() || rec.key_epoch < ring.current_epoch,
    };
    if needs_put {
        let mut rec = identity.device_record(now_ms, ring.current_epoch);
        if let Some(old) = existing {
            rec.added_at_ms = old.added_at_ms;
        }
        vault.put_device(&rec)?;
        store.save_vault_doc(&vault)?;
    }
    let envelope_missing = !store
        .keys_dir()
        .join(format!("device-{}.age", identity.device_id))
        .exists();
    if needs_put || envelope_missing {
        rewrap_envelopes(store, &ring, None, None)?;
    }
    Ok(())
}

/// Revoke a device: mark it revoked in the vault doc, rotate `K_vault`
/// (forward-looking: old bundles stay readable to it, new ones don't),
/// rewrap envelopes for remaining devices + recovery, and persist the new
/// key ring. Returns the rotated ring and the new epoch.
pub fn revoke_device(
    store: &SyncStore,
    device_id: &str,
    now_ms: i64,
    recovery_passphrase: &str,
    recovery_log_n: Option<u8>,
) -> Result<(KeyRing, u32)> {
    let mut ring = KeyRing::load(&store.local_dir().join("keyring.json"))?
        .ok_or_else(|| SyncError::Crypto("local key ring is missing".into()))?;
    let vault = store.vault_doc()?;
    if !vault.revoke_device(device_id, now_ms)? {
        return Err(SyncError::NotFound(format!("device {device_id}")));
    }
    let (epoch, _key) = ring.rotate()?;
    vault.set_key_epoch(epoch)?;
    store.save_vault_doc(&vault)?;
    ring.save(&store.local_dir().join("keyring.json"))?;
    rewrap_envelopes(store, &ring, Some(recovery_passphrase), recovery_log_n)?;
    Ok((ring, epoch))
}

/// Joiner side of pairing: connect to the host, show/confirm the SAS, receive
/// the wrapped `K_vault`, verify it, and adopt the host's vault id/name.
pub async fn pair_as_joiner(
    node: &Arc<SyncNode>,
    endpoint: &Endpoint,
    host: EndpointAddr,
    confirm: ConfirmFn,
) -> Result<PairOutcome> {
    let expected_host_id = host.id.to_string();
    let conn = tokio::time::timeout(node.config().connect_timeout, endpoint.connect(host, ALPN))
        .await
        .map_err(|_| SyncError::Transport("pairing connect timed out".into()))?
        .map_err(|e| SyncError::Transport(format!("pairing connect failed: {e}")))?;

    if conn.remote_id().to_string() != expected_host_id {
        return Err(SyncError::Protocol(
            "pairing connection identity does not match host address".into(),
        ));
    }
    let (mut send, mut recv) = conn
        .open_bi()
        .await
        .map_err(|e| SyncError::Transport(format!("pairing open stream: {e}")))?;

    let my_nonce = pairing_nonce()?;
    let my_hello = PairMessage::Hello {
        endpoint_id: node.identity().device_id.clone(),
        wrap_recipient: node.identity().pq_recipient.clone(),
        nonce: my_nonce.to_vec(),
    };
    write_frame(&mut send, &FrameHeader::Pair(my_hello), &[]).await?;

    let host_hello = read_pair_frame(&mut recv).await?;
    let (host_id, host_recipient, host_nonce) = match host_hello {
        PairMessage::Hello {
            endpoint_id,
            wrap_recipient,
            nonce,
        } => (endpoint_id, wrap_recipient, nonce),
        PairMessage::Abort { reason } => {
            return Err(SyncError::PermissionDenied(format!(
                "pairing aborted by host: {reason}"
            )));
        }
        other => {
            return Err(SyncError::Protocol(format!(
                "unexpected pairing reply: {other:?}"
            )));
        }
    };
    if host_id != expected_host_id || conn.remote_id().to_string() != host_id {
        let _ = write_frame(
            &mut send,
            &FrameHeader::Pair(PairMessage::Abort {
                reason: "host identity mismatch".into(),
            }),
            &[],
        )
        .await;
        return Err(SyncError::Protocol(
            "host hello endpoint id does not match TLS identity".into(),
        ));
    }
    let _ = host_recipient;
    let sas = derive_sas(&node.identity().device_id, &my_nonce, &host_id, &host_nonce);
    // The confirmation callback blocks on human input (condvar / UI). Run it
    // on the blocking pool so a tokio worker is never parked while the QUIC
    // driver still needs to flush frames on this connection.
    let confirm_task = Arc::clone(&confirm);
    let sas_task = sas.clone();
    let accepted = tokio::task::spawn_blocking(move || confirm_task(&sas_task))
        .await
        .unwrap_or(false);
    if !accepted {
        send_pair_and_drain(
            &mut send,
            &mut recv,
            PairMessage::Confirm { accepted: false },
        )
        .await;
        return Err(SyncError::PermissionDenied(format!("SAS {sas} rejected")));
    }
    write_frame(
        &mut send,
        &FrameHeader::Pair(PairMessage::Confirm { accepted: true }),
        &[],
    )
    .await?;

    let handoff = read_pair_frame(&mut recv).await?;
    let (vault_id, vault_name, epoch, wrapped_key, check) = match handoff {
        PairMessage::KeyHandoff {
            vault_id,
            vault_name,
            epoch,
            wrapped_key,
            key_check,
        } => (vault_id, vault_name, epoch, wrapped_key, key_check),
        PairMessage::Abort { reason } => {
            return Err(SyncError::PermissionDenied(format!(
                "pairing aborted by host: {reason}"
            )));
        }
        other => {
            return Err(SyncError::Protocol(format!(
                "expected KeyHandoff, got {other:?}"
            )));
        }
    };

    let pq_identity = node.identity().pq_identity()?;
    let payload = unwrap_with_identity(&pq_identity, &wrapped_key).map_err(|e| {
        let _ = e;
        SyncError::Crypto("failed to unwrap vault key handoff".into())
    })?;
    if payload.vault_id != vault_id || payload.epoch != epoch {
        send_pair_and_drain(
            &mut send,
            &mut recv,
            PairMessage::Done {
                ok: false,
                detail: Some("envelope metadata mismatch".into()),
            },
        )
        .await;
        return Err(SyncError::Crypto(
            "handoff envelope metadata does not match pairing message".into(),
        ));
    }
    let key = payload.key()?;
    if !verify_key_check(&key, &vault_id, epoch, &check) {
        send_pair_and_drain(
            &mut send,
            &mut recv,
            PairMessage::Done {
                ok: false,
                detail: Some("key confirmation failed".into()),
            },
        )
        .await;
        return Err(SyncError::Crypto("vault key confirmation failed".into()));
    }

    let mut ring =
        KeyRing::load(&node.store().local_dir().join("keyring.json"))?.unwrap_or_default();
    ring.insert(epoch, key);
    ring.save(&node.store().local_dir().join("keyring.json"))?;
    node.store().adopt_vault(&vault_id, &vault_name)?;

    write_frame(
        &mut send,
        &FrameHeader::Pair(PairMessage::Done {
            ok: true,
            detail: None,
        }),
        &[],
    )
    .await?;
    let _ = send.finish();
    // Wait for the host's final Done so it knows we accepted before we close.
    let _ = tokio::time::timeout(PAIRING_CLOSE_TIMEOUT, read_pair_frame(&mut recv)).await;
    conn.close(0u32.into(), b"paired");
    Ok(PairOutcome {
        vault_id,
        vault_name,
        epoch,
        peer_device_id: host_id,
        sas,
    })
}

/// Send one final pairing frame, half-close, and briefly wait for the peer's
/// reply/close so the frame is not discarded when the connection is dropped.
async fn send_pair_and_drain(send: &mut SendStream, recv: &mut RecvStream, msg: PairMessage) {
    let _ = write_frame(send, &FrameHeader::Pair(msg), &[]).await;
    let _ = send.finish();
    let _ = tokio::time::timeout(PAIRING_REPLY_TIMEOUT, read_frame(recv)).await;
}

/// Send a terminal pairing frame (Abort or Done) and keep the connection open
/// until the peer closes it (or the timeout elapses). Dropping the connection
/// as soon as one peer frame arrives can discard the terminal frame before the
/// peer reads it; waiting for the peer's close guarantees it was delivered.
async fn send_pair_and_wait_close(send: &mut SendStream, recv: &mut RecvStream, msg: PairMessage) {
    let _ = write_frame(send, &FrameHeader::Pair(msg), &[]).await;
    let _ = send.finish();
    let _ = tokio::time::timeout(PAIRING_CLOSE_TIMEOUT, async {
        while let Ok(Some(_)) = read_frame(recv).await {}
    })
    .await;
}

async fn read_pair_frame(recv: &mut RecvStream) -> Result<PairMessage> {
    match read_frame(recv).await? {
        Some((FrameHeader::Pair(msg), _)) => Ok(msg),
        Some((FrameHeader::Error { code, message }, _)) => {
            Err(SyncError::Protocol(format!("{code}: {message}")))
        }
        Some(_) => Err(SyncError::Protocol("expected pairing message".into())),
        None => Err(SyncError::Transport("peer closed during pairing".into())),
    }
}

/// Host side of pairing: handles a `PairHello` received on an accepted
/// connection. Requires the host's key ring to exist and the node's
/// human-confirmation callback (set with `SyncNode::with_pairing_confirm`);
/// with no callback the pairing is rejected.
pub async fn handle_pair_responder(
    node: Arc<SyncNode>,
    conn: Connection,
    mut send: SendStream,
    mut recv: RecvStream,
    first: PairMessage,
) -> Result<()> {
    let (joiner_id, joiner_recipient, joiner_nonce) = match first {
        PairMessage::Hello {
            endpoint_id,
            wrap_recipient,
            nonce,
        } => (endpoint_id, wrap_recipient, nonce),
        other => {
            send_pair_and_wait_close(
                &mut send,
                &mut recv,
                PairMessage::Abort {
                    reason: "expected PairHello".into(),
                },
            )
            .await;
            return Err(SyncError::Protocol(format!(
                "unexpected first pairing message: {other:?}"
            )));
        }
    };
    if joiner_id != conn.remote_id().to_string() {
        send_pair_and_wait_close(
            &mut send,
            &mut recv,
            PairMessage::Abort {
                reason: "endpoint id does not match connection identity".into(),
            },
        )
        .await;
        return Err(SyncError::Protocol(
            "joiner hello endpoint id does not match TLS identity".into(),
        ));
    }
    if joiner_recipient.parse::<age::pq::Recipient>().is_err() {
        send_pair_and_wait_close(
            &mut send,
            &mut recv,
            PairMessage::Abort {
                reason: "invalid post-quantum recipient".into(),
            },
        )
        .await;
        return Err(SyncError::Protocol("invalid joiner wrap recipient".into()));
    }
    let Some(ring) = KeyRing::load(&node.store().local_dir().join("keyring.json"))? else {
        send_pair_and_wait_close(
            &mut send,
            &mut recv,
            PairMessage::Abort {
                reason: "host has no vault key".into(),
            },
        )
        .await;
        return Err(SyncError::Crypto("host has no vault key".into()));
    };
    let host_nonce = pairing_nonce()?;
    write_frame(
        &mut send,
        &FrameHeader::Pair(PairMessage::Hello {
            endpoint_id: node.identity().device_id.clone(),
            wrap_recipient: node.identity().pq_recipient.clone(),
            nonce: host_nonce.to_vec(),
        }),
        &[],
    )
    .await?;

    let sas = derive_sas(
        &joiner_id,
        &joiner_nonce,
        &node.identity().device_id,
        &host_nonce,
    );
    let accepted = match node.pairing_confirm() {
        Some(cb) => {
            let cb = Arc::clone(cb);
            let sas_task = sas.clone();
            tokio::task::spawn_blocking(move || cb(&sas_task))
                .await
                .unwrap_or(false)
        }
        None => false,
    };
    if !accepted {
        send_pair_and_wait_close(
            &mut send,
            &mut recv,
            PairMessage::Abort {
                reason: format!("SAS {sas} rejected on host"),
            },
        )
        .await;
        return Err(SyncError::PermissionDenied(format!("SAS {sas} rejected")));
    }

    let confirm = read_pair_frame(&mut recv).await?;
    match confirm {
        PairMessage::Confirm { accepted: true } => {}
        PairMessage::Confirm { accepted: false } => {
            send_pair_and_wait_close(
                &mut send,
                &mut recv,
                PairMessage::Abort {
                    reason: "SAS rejected by joiner".into(),
                },
            )
            .await;
            return Err(SyncError::PermissionDenied(
                "joiner rejected the SAS code".into(),
            ));
        }
        PairMessage::Abort { reason } => {
            let _ = send.finish();
            return Err(SyncError::PermissionDenied(format!(
                "joiner aborted pairing: {reason}"
            )));
        }
        other => {
            return Err(SyncError::Protocol(format!(
                "expected PairConfirm, got {other:?}"
            )));
        }
    }

    let epoch = ring.current_epoch;
    let key = ring.current_key()?;
    let vault_id = node.store().vault_id();
    let vault_name = node.store().vault_name();
    let payload = EnvelopePayload::new(&vault_id, epoch, &key);
    let wrapped_key = wrap_for_recipient(&joiner_recipient, &payload)?;
    let check = key_check(&key, &vault_id, epoch);
    write_frame(
        &mut send,
        &FrameHeader::Pair(PairMessage::KeyHandoff {
            vault_id: vault_id.clone(),
            vault_name: vault_name.clone(),
            epoch,
            wrapped_key: wrapped_key.clone(),
            key_check: check,
        }),
        &[],
    )
    .await?;

    let done = read_pair_frame(&mut recv).await?;
    match done {
        PairMessage::Done { ok: true, .. } => {}
        PairMessage::Done { ok: false, detail } => {
            return Err(SyncError::PermissionDenied(format!(
                "joiner could not accept the vault key: {}",
                detail.unwrap_or_default()
            )));
        }
        other => {
            return Err(SyncError::Protocol(format!(
                "expected PairDone, got {other:?}"
            )));
        }
    }

    // Register the joiner in the vault doc and publish its wrapped copy.
    let now = crate::now_ms();
    let vault = node.store().vault_doc()?;
    vault.put_device(&DeviceRecord {
        device_id: joiner_id.clone(),
        name: format!("paired-{}", &joiner_id[..joiner_id.len().min(8)]),
        wrap_recipient: joiner_recipient,
        added_at_ms: now,
        revoked_at_ms: None,
        key_epoch: epoch,
    })?;
    node.store().save_vault_doc(&vault)?;
    write_atomic(
        &node
            .store()
            .root()
            .join(device_envelope_rel_path(&joiner_id)),
        &wrapped_key,
    )?;
    send_pair_and_wait_close(
        &mut send,
        &mut recv,
        PairMessage::Done {
            ok: true,
            detail: None,
        },
    )
    .await;
    conn.close(0u32.into(), b"paired");
    Ok(())
}

/// Bootstrap a fresh device from a cloned sync repo and the recovery
/// passphrase alone: read the manifest, unwrap `keys/recovery.age`, import
/// every decryptable bundle in sequence, reconcile Markdown, and project.
pub fn bootstrap_from_repo(
    repo_dir: &Path,
    passphrase: &str,
    display_name: &str,
    now_ms: i64,
) -> Result<BootstrapOutcome> {
    let manifest_path = repo_dir.join(".aswattha/manifest.json");
    let manifest = Manifest::load(&manifest_path)?
        .ok_or_else(|| SyncError::NotFound("manifest.json in repo".into()))?;
    let cfg_path = config_path(repo_dir);
    if !cfg_path.exists() {
        std::fs::create_dir_all(meta_dir(repo_dir))?;
        std::fs::create_dir_all(store_dir(repo_dir))?;
        std::fs::create_dir_all(notes_dir(repo_dir))?;
        let cfg = VaultConfig {
            schema: VAULT_SCHEMA,
            vault_id: manifest.vault_id.clone(),
            name: manifest.vault_name.clone(),
            created_at: manifest.created_at_ms,
            settings: VaultSettings::default(),
        };
        write_atomic(&cfg_path, serde_json::to_string_pretty(&cfg)?.as_bytes())?;
        write_atomic(&tombstones_path(repo_dir), b"{}")?;
    } else {
        let cfg: VaultConfig = serde_json::from_str(&std::fs::read_to_string(&cfg_path)?)?;
        if cfg.vault_id != manifest.vault_id {
            return Err(SyncError::InvalidArgument(format!(
                "directory already holds vault {} but repo manifest is for {}",
                cfg.vault_id, manifest.vault_id
            )));
        }
    }
    let store = SyncStore::open(repo_dir)?;
    let recovery_path = repo_dir.join(recovery_rel_path());
    if !recovery_path.exists() {
        return Err(SyncError::NotFound("recovery envelope".into()));
    }
    let recovery = std::fs::read(&recovery_path)?;
    let payload = unwrap_recovery(passphrase, &recovery).map_err(|_| {
        SyncError::Crypto("could not unwrap recovery copy (wrong passphrase?)".into())
    })?;
    if payload.vault_id != manifest.vault_id {
        return Err(SyncError::Crypto(
            "recovery envelope is for a different vault".into(),
        ));
    }
    if payload.epoch != manifest.key_epoch {
        return Err(SyncError::Crypto(format!(
            "recovery envelope epoch {} does not match manifest epoch {}",
            payload.epoch, manifest.key_epoch
        )));
    }
    let key = payload.key()?;
    let mut ring = KeyRing::load(&store.local_dir().join("keyring.json"))?.unwrap_or_default();
    ring.insert(payload.epoch, key);
    ring.save(&store.local_dir().join("keyring.json"))?;
    let _identity = DeviceIdentity::load_or_create(&store.local_dir(), display_name, now_ms)?;

    let mut imported = Vec::new();
    let mut skipped = Vec::new();
    let mut records = manifest.bundles.clone();
    records.sort_by_key(|b| b.seq);
    for record in &records {
        let Ok(epoch_key) = ring.key(record.epoch) else {
            skipped.push(record.seq);
            continue;
        };
        let file = repo_dir.join(&record.file);
        if !file.exists() {
            skipped.push(record.seq);
            continue;
        }
        let ciphertext = std::fs::read(&file)?;
        let bundle = match decrypt_sync_bundle(
            &epoch_key,
            &manifest.vault_id,
            record.epoch,
            record.seq,
            &ciphertext,
        ) {
            Ok(b) => b,
            Err(_) => {
                skipped.push(record.seq);
                continue;
            }
        };
        apply_bundle(&store, &bundle, false)?;
        imported.push(record.seq);
    }
    store.reconcile_markdown()?;
    store.refresh_projections()?;
    if store.vault_doc_path().exists() {
        // Ensure local vault doc exists even when no bundle carried it.
    } else {
        let vault = store.vault_doc()?;
        vault.set_key_epoch(manifest.key_epoch)?;
        store.save_vault_doc(&vault)?;
    }
    Ok(BootstrapOutcome {
        vault_id: manifest.vault_id,
        vault_name: manifest.vault_name,
        epoch: payload.epoch,
        imported_bundles: imported,
        skipped_bundles: skipped,
    })
}

/// Pretty-print a pairing transcript for logs/tests.
pub fn pairing_transcript(sas: &SasCode, joiner_nonce: &[u8], host_nonce: &[u8]) -> String {
    format!(
        "sas={} joiner_nonce={} host_nonce={}",
        sas,
        hex_nonce(joiner_nonce),
        hex_nonce(host_nonce)
    )
}

#[allow(dead_code)]
fn _keep_imports(_: BTreeMap<String, String>, _: Duration) {}
