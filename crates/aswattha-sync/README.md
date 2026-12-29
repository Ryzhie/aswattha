# aswattha-sync

Encrypted P2P sync and GitHub bridge for the Aswattha vault.

## Documents

- **One Loro doc per note** — reuses `aswattha-core`'s `NoteDoc` store/export
  seam (`.aswattha/store/<hex(id)>.loro`), so the Markdown projector stays
  byte-identical after remote updates.
- **One vault doc** (`VaultDoc`, `.aswattha/sync/vault.loro`) — device
  registry, sticky tombstones, key epoch, settings.
- **One doc per board** (`BoardDoc`, `.aswattha/sync/boards/<hex(id)>.loro`) —
  `meta` + `items` map (record id → JSON record); portable projection at
  `boards/<id>.json`.
- Per-doc delta exchange is driven only by version vectors
  (`VvSummary`, peer id → end counter). Wall-clock timestamps never decide
  merge order.

## Transport — iroh 1.x, ALPN `aswattha/sync/1`

- `SyncNode::bind_endpoint(NetworkMode::Online | Local)` builds an iroh
  `Endpoint` whose Ed25519 secret key is the device identity and TLS identity.
  `Online` uses the n0 preset (relays + discovery); `Local` disables relays
  and discovery (direct addresses / localhost).
- Message model: `Hello { vault_id, device_id, protocol_version, docs: VV,
  key_epoch, live }` → `Update` / `Snapshot` batches (per batch: `BatchStart`
  with sender VV, then fragments) → `Ack { batch_id, status }`; `Done` closes
  catch-up. Frames are `u32 len | u32 header_len | JSON header | data` with a
  256 KB body limit; larger batches fragment into 192 KB chunks and are acked
  once per batch.
- One bidirectional session exchanges both directions. A periodic catch-up
  round (`DEFAULT_CATCHUP_INTERVAL` = 30 s, `run_catchup_loop`) re-runs the
  same exchange to heal missed updates. Live mode (`live_sync`) keeps the
  stream open after catch-up and streams local commits.
- `StatusBoard` exposes the `synced / syncing / offline / error` state machine
  per vault and per doc (`last_synced_ms`, `last_error`, `pending_docs`,
  `peer`), with `snapshot_json()` for the loopback API / SSE layer.

## Pairing and keys

- **Identity**: `DeviceIdentity` in `.aswattha/sync/local/identity.json` holds
  the iroh Ed25519 key (endpoint id) and an age post-quantum identity
  (`AGE-SECRET-KEY-PQ-…`) with its `age1pq1…` recipient.
- **Two-level envelope**: `K_vault` (32 random bytes) is wrapped to each
  device's PQ recipient (`keys/device-<endpoint-id>.age`) plus one passphrase
  recovery copy (`keys/recovery.age`, age scrypt recipient). `init_vault_keys`
  creates both at vault creation; `rewrap_envelopes` refreshes them.
- **Pairing** (`pair_as_joiner` / `handle_pair_responder`): both sides exchange
  `PairHello { endpoint_id, wrap_recipient, nonce }` over the iroh connection
  (endpoint id must equal the TLS `remote_id()`), derive the same `XXXX-XXXX`
  SAS from both endpoint ids and nonces, and show it to the human on each
  device. Only after both confirm does the host wrap `K_vault` to the joiner's
  PQ recipient with an HMAC key-confirmation tag. No callback = rejected.
- **Revocation** (`revoke_device` / `GitBridge::revoke_device_and_push`): marks
  the device revoked in the vault doc, rotates `K_vault` to epoch + 1, rewraps
  envelopes for remaining devices and the recovery copy, removes the revoked
  device's envelope, and publishes a full-snapshot bundle under the new epoch.
  Old bundles stay readable to the removed device (forward-looking rotation);
  new bundles are not. The recovery passphrase alone boots a fresh device to
  the current epoch (the rotation snapshot bundle is self-contained).
- **Bundles**: XChaCha20-Poly1305 under `K_vault`; AAD binds
  `aswattha-bundle-v1|vault_id|epoch|seq`. The bundle decrypt step sits behind
  the `KeyProvider` trait so multi-user key distribution can replace the
  slice-1 envelope without changing the bundle format.

## GitHub bridge (`GitBridge`)

- Commits: readable `notes/**/*.md` + `boards/*.json`, encrypted
  `.aswattha/sync/bundles/bundle-NNNNNN.age`, wrapped-key envelopes under
  `.aswattha/sync/keys/`, plaintext `.aswattha/manifest.json` (vault id/name,
  device registry with revoked entries, key epoch, bundle index with per-doc
  VV summaries; no secrets/note text), `.aswattha/README.md` and `.gitignore`.
- Never committed: `.aswattha/store/`, `.aswattha/state/`,
  `.aswattha/sync/local/`, `.aswattha/sync/boards/`,
  `.aswattha/sync/vault.loro`, `vault.json`, `tombstones.json`, sidecars, and
  the derived search/graph index (all listed in `.gitignore`).
- Uses system `git` (robust auth/credential handling): `init_repo`,
  `clone_repo`, `init_bare_repo`. Pushes are FF-only (`git push origin
  HEAD:<branch>`, no `+` / `--force`). On a non-fast-forward, the bridge
  fetches, imports remote bundles into the Loro docs (CRDT merge), merges the
  remote branch with `git merge -s ours` (never a text merge of Markdown),
  regenerates the projection and a new bundle, commits, and pushes again.
- `bootstrap_from_repo(clone_dir, passphrase, …)` creates the vault config
  from the manifest, unwraps `recovery.age`, imports every decryptable bundle
  in sequence, reconciles Markdown and projects. This is the fresh-device
  recovery path with no peer online.
- `pull()` fast-forwards the local branch when clean, imports new bundles,
  and projects; if the remote has bundles under an epoch this device has no
  key for (revoked device), it leaves local state untouched and reports them
  in `skipped_bundles`.

## Tombstones and derived state

- App deletions are sticky tombstones replicated in the vault doc and mirrored
  to core's `.aswattha/tombstones.json`. Receiving a note update for a
  tombstoned id returns `AckStatus::PermissionDenied` and is dropped; a
  tombstone deletes the note doc and its Markdown projection locally. Late
  writes lose.
- The SQLite FTS5 / graph index lives in `.aswattha/state/index.sqlite`
  (derived, gitignored, never in bundles or docs) and rebuilds from the synced
  documents.

## Offline vs online

- Offline on one machine: all document, envelope, bundle, bridge, tombstone
  and index tests run over localhost iroh endpoints and a local bare git repo.
- Online across two machines: same protocol over `NetworkMode::Online` (n0
  relay + discovery); direct LAN uses `NetworkMode::Local` with LAN addresses.
  Needs two real machines to prove: NAT traversal/relay fallback, mDNS/local
  discovery without internet, real GitHub remote auth/private-repo checks,
  and long-running catch-up over flaky links.

## Tests

`cargo test -p aswattha-sync` covers: unit tests (framing, fragmentation,
VVs, docs, AEAD, envelopes, SAS, status), transport over localhost iroh
(two-node convergence, per-doc deltas, boards/vault doc, >256 KB
fragmentation, ±1 year clock skew, status state machine, live streaming +
catch-up heal, catch-up loop, sticky tombstones, derived index), pairing (SAS
handoff + sync, reject paths, spoofed identity, tampered handoff), and the
bridge (push/pull/conflict on a bare repo, tombstone propagation, recovery
from clone + passphrase, key rotation revocation, fresh-device recovery).
