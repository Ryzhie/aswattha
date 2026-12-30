# aswattha_spec — Blood `verify.spec` models for Aswattha

A Blood package checked into the repo as a specification. It depends on the
`verify` Blood package (pinned in `package.lock` to 0.1.0, commit
`5e39bf1df33b6f948a10ad29dc8060682bf0233d`, matching the Blood 0.0.26
toolchain).

Run:

```sh
../scripts/run-spec.sh
# or: cd crates/aswattha-blood/spec && blood check && blood test
```

## `sync_status.blood`

Models `aswattha-sync`'s `StatusBoard` (one vault + one doc) with the
transitions exactly as `crates/aswattha-sync/src/status.rs` implements them.

* `fixed: false` (current implementation): `verify.spec(...).try_explore`
  finds a real violation of `doc_syncing_requires_vault_syncing` at depth 2
  with witness `begin_sync → set_offline` (also `begin_sync → set_error`):
  the vault is `offline`/`error` while the doc stays `syncing`. Confirmed
  against the real `StatusBoard`: `vault=Offline doc=Syncing`.
* `fixed: true` (proposed fix: failed session transitions in-flight docs to
  `Offline`/`Error` with the message and resets `pending_docs`):
  `verify.spec(...).explore` proves all invariants over the reachable space —
  32 states, 192 edges, depth 5.

## `prune.blood`

Models `aswattha-core`'s capture/prune rule (`history::prune_candidates`) over
one take with at most 5 moments and `KEEP = 2` (the implementation passes
`KEEP_AUTO_MOMENTS = 10`; the rule is parametric and the Rust unit tests cover
10).

* Proved over all add/prune sequences: 6,308 states, 13,158 edges, depth 7 —
  manual moments are never pruned, pinned moments are never pruned, fresh
  (≤90d) auto moments are never pruned, prune is idempotent, and no old
  unpinned auto moment survives beyond the newest `KEEP` after a prune.
* A planted bug (`bug: true`: prune ignores the pinned flag) is caught with
  `pinned_pruned`, showing the invariants are not vacuous.
