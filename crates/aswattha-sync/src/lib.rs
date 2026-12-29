//! Encrypted P2P sync and GitHub bridge for the Aswattha vault.
//!
//! Layers:
//! * **Documents** — one Loro CRDT doc per note (reusing `aswattha-core`'s
//!   `NoteDoc` store/export seam), one vault doc (device registry, sticky
//!   tombstones, key epoch, settings) and one doc per board; per-doc delta
//!   exchange driven only by version vectors (timestamps never decide merge
//!   order).
//! * **Transport** — iroh 1.x over QUIC/TLS with ALPN `aswattha/sync/1`:
//!   `Hello(VV) -> Update/Snapshot batches -> Ack`, 256 KB frame limit with
//!   fragmentation, a ~30 s catch-up round, optional live streaming, and a
//!   `synced / syncing / offline / error` status board exposed to the app.
//! * **Pairing & keys** — SAS over the iroh connection then `K_vault`
//!   handoff wrapped to the joiner's age post-quantum recipient
//!   (`age1pq1…`); two-level envelope (per-device wraps + one passphrase
//!   recovery copy); device revocation rotates `K_vault` forward-looking.
//! * **GitHub bridge** — readable Markdown projection + AEAD-encrypted CRDT
//!   bundles + plaintext manifest, FF-only pushes, conflicts resolved by
//!   CRDT merge and re-commit (never text-merging Markdown, never
//!   force-pushing).
//! * **Derived state** — tombstones are sticky and replicated in the vault
//!   doc; the search/graph index is derived locally and never synced.

pub mod boarddoc;
pub mod bridge;
pub mod bundle;
pub mod crypto;
mod docstore;
mod docutil;
pub mod error;
pub mod identity;
pub mod ids;
pub mod pairing;
pub mod protocol;
pub mod status;
pub mod transport;
pub mod vaultdoc;
pub mod vv;

pub use boarddoc::BoardDoc;
pub use bridge::{
    clone_repo, init_bare_repo, init_repo, GitBridge, PullReport, PushOutcome, SyncOutcome,
};
pub use bundle::{
    apply_bundle, build_bundle, build_snapshot_bundle, decrypt_sync_bundle, encrypt_sync_bundle,
    BundleApplyReport, BundleRecord, Manifest, SyncBundle,
};
pub use crypto::{
    bundle_aad, decrypt_bundle, encrypt_bundle, key_check, unwrap_recovery, unwrap_with_identity,
    verify_key_check, wrap_for_recipient, wrap_recovery, EnvelopePayload, KeyProvider, KeyRing,
    VaultKey,
};
pub use docstore::SyncStore;
pub use error::{Result, SyncError};
pub use identity::{derive_sas, DeviceIdentity, SasCode};
pub use ids::DocId;
pub use pairing::{
    bootstrap_from_repo, init_vault_keys, pair_as_joiner, register_local_device, revoke_device,
    rewrap_envelopes, BootstrapOutcome, ConfirmFn, PairOutcome,
};
pub use protocol::{
    Ack, AckStatus, BatchKind, BatchStart, FrameHeader, Hello, PairMessage, ALPN, MAX_FRAME_BYTES,
    PROTOCOL_VERSION,
};
pub use status::{StatusBoard, SyncState, SyncStatus};
pub use transport::{NetworkMode, SyncConfig, SyncNode, SyncReport, DEFAULT_CATCHUP_INTERVAL};
pub use vaultdoc::{DeviceRecord, VaultDoc};
pub use vv::VvSummary;

/// Current wall-clock time in milliseconds since the Unix epoch. Used only
/// for display metadata, bundle timestamps and status; never for merge order.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn default_device_name() -> String {
    std::env::var("HOSTNAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "aswattha-device".to_string())
}
