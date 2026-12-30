# aswattha-blood — Blood 0.0.26 as an optional backend

`aswattha-blood` makes **Blood** a real, optional backend in Aswattha. It
vendors one Blood module (`blood/lib.blood`), ships its prebuilt zero-import
WASM artifact (`artifacts/aswattha_blood.wasm`), and runs it in-process with
`wasmi` (a pure-Rust WebAssembly interpreter). `aswattha-core` delegates two
jobs to it behind the default-on `blood` feature, with the Rust
implementations kept as byte-identical fallbacks.

## What is in Blood and why

Two pure, byte-level algorithms live in `blood/lib.blood` (about 660 lines
including its 8 Blood tests):

| Export | Job | Input → output |
| --- | --- | --- |
| `blood_diff_steps` | Bounded Myers shortest-edit-script with a trace, budget and work limit | token bytes + u32 LE boundaries per side, `max_d`, `work_limit` → 12-byte LE records `{ tag, a, b }` (0 equal, 1 delete, 2 insert); `-1` when the budget/work limit is hit, `-(need)` on a short output buffer |
| `blood_link_scan` | Markdown reference scanner (thought-stream indent strip, fenced code, inline code spans, `[[inner]]`, `![[inner]]`) | LF-normalized UTF-8 text → 12-byte LE records `{ start, end, flags }` where `start..end` is the inner text between `[[` and `]]`; flags bit 0 = embed |
| `blood_abi_version` | ABI check | returns `1` |

**Why this split.** Rust owns Unicode tokenization (`char::is_alphanumeric`
with internal apostrophes, whitespace runs), `Reference::parse` (targets,
`#` heading anchors, `^`/`blk_` block anchors, `|` labels) and the
`DiffResult` rendering/space-absorption rules. Blood 0.0.26 has no Unicode
character-class tables, so putting those in Blood would mean hand-rolling
tables and risking drift. Blood owns the two hot loops over bytes:

* the bounded Myers search (forward D-paths, trace snapshots, exact
  tie-breaking and work accounting ported line-for-line from
  `aswattha-core/src/diff.rs`), so both backends return the same edit script;
* the line/fence/code-span/`[[...]]` byte scanner (with the thought-stream
  `strip_indent` rule, a small UTF-8 decoder and the Unicode White_Space table
  so fence trimming matches Rust exactly), returning raw inner spans for
  `Reference::parse`.

The Blood module also computes a cheap edit-distance lower bound (tokens that
occur on only one side must be deleted/inserted). If that already exceeds the
edit budget, Myers is guaranteed to return `None`, so the budget-fallback case
is instant instead of interpreting 1,000 D-paths. This only changes *when* the
same `None` is returned; parity tests confirm identical results.

## Pinned versions

| Component | Version / hash |
| --- | --- |
| Blood toolchain | **0.0.26** (`#9278c48e`, store vintage `#33f2e756`) — build/test only |
| Clang | 23.1.5 on pzyche; `scripts/blood-cc` wrapper works around the loop-vectorization warning |
| `verify` Blood package (spec) | 0.1.0, commit `5e39bf1df33b6f948a10ad29dc8060682bf0233d` (`spec/package.lock`) |
| Runtime | `wasmi` 2.0.6 (pure-Rust WASM interpreter, features `std`, `validate`, `simd`, `auto-dispatch`) |
| Artifact | `artifacts/aswattha_blood.wasm`, **28,950 bytes**, zero imports, sha256 `69b5c0a61833d33b916bd970dc299f2870acde0d285f7dfede0c769da31b1826` |

### Why `wasmi` and not `wasmtime`

The brief suggested wasmtime or a justified alternative. On pzyche a cold
`--release` build of `wasmtime 52.0.1` with `default-features = false,
features = ["cranelift", "runtime", "std"]` did not finish in 420 s (Cranelift
codegen is the bulk) and pulls a large dependency tree. `wasmi` 2.0.6 builds
cold in ~35 s with ~29 crates, and for an 18–29 KB module with **zero imports**
it provides the same sandbox properties we rely on: linear memory only, no
host calls, no filesystem/network access, deterministic interpreter. The
tradeoff is speed (see Benchmarks): wasmi is an interpreter, so the Blood
backend is slower than native Rust. The runtime boundary is isolated in
`src/blood_wasm.rs`; swapping in wasmtime later would not touch the ABI,
traits, artifact or core.

## Traits and core wiring

`aswattha-blood` exposes:

```rust
pub trait WordDiff {
    fn steps(&self, a: &[&str], b: &[&str], max_d: usize, work_limit: usize)
        -> Result<Option<Vec<Step>>, BloodError>;
}
pub trait LinkScan {
    fn scan(&self, text: &str) -> Result<Vec<RawLink>, BloodError>;
}
```

* `BloodWordDiff` / `BloodLinkScan` call the embedded WASM module through one
  lazily instantiated `wasmi` VM per thread with reusable linear-memory blocks
  and the two-call size protocol. Returned records are validated (steps must
  tile both token lists with matching equal tokens; link spans must be in
  range) before use.
* `RustWordDiff` / `RustLinkScan` are the reference implementations (the same
  bounded Myers and link scanner as `aswattha-core`).
* `word_diff()` / `link_scan()` return Blood when the artifact loads and
  `ASWATTHA_BLOOD` is not set to `0`/`off`/`rust`/`false`, otherwise Rust.
  `active_backend()` reports `"blood"` or `"rust"`.

In `aswattha-core` (`Cargo.toml`):

```toml
[features]
default = ["blood"]
blood = ["dep:aswattha-blood"]
```

* `diff.rs`: `compare_with_budget` and `align_blocks` call
  `myers_with_backend`; the active path uses `aswattha_blood::word_diff()`.
  `Ok(Some(steps))` is used directly, `Ok(None)` means budget fallback, and any
  `Err` falls back to the local Rust `myers` for that call.
* `markdown.rs`: `extract_references` (the W11 scanner that `extract_wikilinks`
  builds on) calls `aswattha_blood::link_scan()` on the CRLF-normalized body,
  slices each inner span and passes it to `Reference::parse(inner, embed)`;
  any error or out-of-range/non-char-boundary span falls back to
  `extract_references_rust`.
* The CLI and app crates depend on `aswattha-core` with default features, so
  they use Blood automatically when the artifact is available.

Fallback matrix:

| Situation | Result |
| --- | --- |
| default features, artifact present, module loads | Blood |
| `ASWATTHA_BLOOD=0` / `off` / `rust` / `false` | Rust (active path) |
| `cargo build --no-default-features` (core) | Rust; `aswattha-blood` not compiled |
| artifact deleted/missing at build time | crate still compiles (`build.rs` leaves `has_blood_wasm` off); `blood_available()` is false; runtime uses Rust |
| WASM trap / bad output / input > u32 | that call falls back to Rust; a trapped VM instance is dropped and re-instantiated next time |

## Rebuilding the artifact

Normal `cargo build` / `cargo test` **never** runs Blood. To regenerate the
checked-in artifact after editing `blood/lib.blood`:

```sh
crates/aswattha-blood/scripts/build-wasm.sh
```

Requirements: Blood **0.0.26** at `~/.blood/bin/blood` (or set `BLOOD=...`),
`clang` and `wasm-ld`. The script checks the pinned Blood version, runs
`blood check` and `blood test`, builds with
`--target wasm32-unknown-unknown --emit cdylib -o artifacts/aswattha_blood.wasm`
and prints the sha256. The build is deterministic: a rebuild reproduces the
same 28,950 bytes and sha256 above.

### Clang 23.1.5 workaround

Blood 0.0.26 warns on every build:

> Clang 23.1.5 has a known loop-vectorization miscompile at -O2/-O3; upgrade
> to Clang 23.1.8+ or set BLOOD_CC to another Clang 16+ driver

`scripts/blood-cc` is a `BLOOD_CC` wrapper that inserts
`-fno-vectorize -fno-slp-vectorize` immediately before `--` (Blood invokes
clang as `clang … -o out.o -- input.ll`; flags after `--` are treated as
inputs). `build-wasm.sh` passes it via `BLOOD_CC`; override with `CLANG=` if
your clang lives elsewhere. Blood still prints the version warning (it checks
the driver version), but the vectorizer opt-outs are in effect.

## Checked specification (`spec/`)

`spec/` is a Blood package (`aswattha_spec`) depending on the pinned `verify`
package. Run it with:

```sh
crates/aswattha-blood/scripts/run-spec.sh   # blood check && blood test
```

### 1. Sync status state machine (`spec/sync_status.blood`)

Models `aswattha-sync`'s `StatusBoard` (one vault + one doc) exactly as
implemented in `crates/aswattha-sync/src/status.rs`: `begin_sync` marks the
vault and listed docs `syncing`; `finish_synced` marks both `synced`;
`set_offline` / `set_error` only update the vault entry; `mark_doc_*` update
one doc.

* **Real counterexample found.** The invariant
  `doc_syncing_requires_vault_syncing` is violated after two steps:
  `begin_sync → set_offline` (and `begin_sync → set_error`) leaves the vault
  `offline`/`error` while the doc stays `syncing` forever (until another
  sync). This mirrors `transport.rs`: `sync_with_options` calls
  `begin_sync(&docs)` then `set_offline` / `set_error` on connect/session
  failure without touching the docs. Confirmed against the real `status.rs`
  source: `vault=Offline doc=Syncing` and `vault=Error doc=Syncing`.
  **Not fixed in this crate** (`aswattha-sync` is outside the W10 paths); the
  proposed fix is to make `set_offline`/`set_error` move any `Syncing` doc to
  `Offline`/`Error` with the message and reset `pending_docs`.
* **Fix proved.** With that fix (`fixed: true`), `verify.spec(...).explore`
  proves every invariant over the whole reachable space: **32 states, 192
  edges, depth 5** (`doc_syncing_requires_vault_syncing`,
  `error_has_message`, `doc_error_has_message`, `synced_is_clean`,
  `synced_doc_has_no_error`).

### 2. Capture/prune rule (`spec/prune.blood`)

Models `aswattha-core`'s `history::prune_candidates`: per take, auto moments
older than 90 days beyond the newest `keep_auto` are pruned; manual moments and
moments pinned by a note-moment are never pruned. The model uses a single take
with at most 5 live moments and `KEEP = 2` (the rule is parametric in
`keep_auto`; `KEEP_AUTO_MOMENTS = 10` is covered by the Rust unit tests), over
all sequences of add-moment actions and prunes.

* **Proved:** manual moments are never pruned, pinned moments are never
  pruned, fresh (≤90d) auto moments are never pruned, prune is idempotent, and
  after a prune no old unpinned auto moment survives beyond the newest `KEEP`.
  Exhaustive proof: **6,308 states, 13,158 edges, depth 7**.
* **Non-vacuous:** a planted bug (`bug: true`, prune ignores the pinned flag)
  is caught with `pinned_pruned`.

## Benchmarks (real path)

Reproduce:

```sh
cargo run --release -p aswattha-core --example blood_bench
ASWATTHA_BLOOD=0 cargo run --release -p aswattha-core --example blood_bench
```

Measured on pzyche (shared device; load average ~8 during the run, so
absolute times vary ~2× between runs; ratios are from back-to-back runs).
"steps" is the exact core path after tokenization/prefix-suffix trim;
"end-to-end" is `aswattha_core::compare` with the active backend (the two
e2e columns come from separate Blood-active and Rust-active processes, so
small cases carry process noise). Ratios are Blood/Rust.

| Case | in bytes | Blood steps µs | Rust steps µs | ratio | Blood e2e µs | Rust e2e µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| para200_identical | 2,082 | 1.42 | 0.00 | 351× (overhead) | 45.80 | 75.07 |
| para200_one_word | 2,082 | 16.49 | 0.10 | 157× | 69.81 | 46.47 |
| para200_scattered | 2,093 | 437.58 | 10.78 | 40.6× | 577.31 | 185.57 |
| para200_rewrite | 2,042 | 7,514.84 | 1,089.71 | 6.9× | 7,467.92 | 2,608.37 |
| doc2000_scattered | 21,213 | 4,307.96 | 320.64 | 13.4× | 5,012.67 | 2,777.99 |

Link scan over a generated 10k-note corpus (1,546,829 bytes, 30,000 links):

| Path | Blood | Rust | ratio |
| --- | ---: | ---: | ---: |
| `LinkScan::scan` (raw inner spans) | 36–39 ms | 6.4–7.4 ms | 5–6× |
| `extract_wikilinks` end-to-end (active) | 42–46 ms | 11–16 ms | 2.9–3.8× |

Interpretation: the wasmi interpreter makes the Blood backend **slower than
Rust** in relative terms (diff steps 7–40×, full-vault scan ~5–6×; end-to-end
diff ~1–3× because tokenization/rendering dominate smaller cases). In
absolute terms latency stays small: view-time diffs are 0.05–7 ms and a full
10k-note link scan is ~42 ms. Rust remains available via
`ASWATTHA_BLOOD=0` or `--no-default-features`.

## Limitations

* Blood is pre-alpha with no back-compat before 1.0; the toolchain is pinned to
  0.0.26 and the artifact must be rebuilt with `scripts/build-wasm.sh` when
  `blood/lib.blood` changes (Cargo does not invoke Blood).
* The runtime is an interpreter (`wasmi`), not a JIT: Blood is slower than
  Rust here (see Benchmarks). This is a deliberate trade for a ~35 s cold
  dependency build instead of a multi-minute Cranelift build.
* The WASM module is 32-bit: inputs over `u32::MAX` bytes/tokens return
  `BloodError::TooLarge` and fall back to Rust.
* The sync-status spec models one doc and the status board only; it does not
  model network timing. The prune spec bounds the model to 5 moments and
  `KEEP = 2` to keep the state space exhaustible; the rule is parametric and
  the Rust tests cover `keep_auto = 10`.
* `LinkScan` covers Aswattha's wikilinks (including embeds, labels, heading
  anchors and block refs); core has no separate `@mention` syntax today.
* The Clang 23.1.5 warning is still printed by Blood even with the wrapper;
  the wrapper disables vectorization to avoid the miscompile.
* The sync-status counterexample is a real bug in `crates/aswattha-sync/src/status.rs`
  and is reported, not fixed in this crate (out of W10 scope).
