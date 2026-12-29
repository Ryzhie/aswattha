# Decisions

Numbered decisions for the Aswattha core (W1). Each records the call, the
reason, and how it is verified. Captain rulings from the architecture synthesis
(2026-12-29) are marked **[captain]**; W1 implementation choices are marked
**[W1]**.

## Storage and identity

### D1 — Loro document per note is the source of truth; Markdown is a projection [captain]
The app edits one `LoroDoc` per note (`.aswattha/store/<hex(id)>.loro`). The
Markdown file is rendered from the document and re-imported on boot/rescan.
*Why*: CRDT merge for sync, per-doc snapshots, and a clean projector boundary;
external editors stay first-class because file changes are diffed back in.
*Verified*: `create_note_projects_canonical_markdown_and_sidecar`,
`projector_is_idempotent_and_equal_import_is_a_noop`,
`two_note_documents_converge_via_loro_updates`.

### D2 — Vault layout and note paths [captain + W1]
Notes live under `notes/` with kebab-case slugs (`notes/<slug>.md`, `-2`/`-3`
suffixes on collision); nested subfolders under `notes/` are scanned and
preserved. Machine state lives under `.aswattha/` (`vault.json`, `store/`,
`tombstones.json`); hidden components and `..` are rejected. Document store
filenames are lowercase hex of the UTF-8 note id plus `.loro`, so any id string
is safe and recoverable from the filename.
*Why*: keeps the vault readable for Obsidian/vim and avoids path-escaping
issues. *Verified*: `init_creates_layout_and_reopen_works`,
`doc_filenames_roundtrip_arbitrary_ids`.

### D3 — Frontmatter canonicalisation, unknown keys preserved, legacy ids kept [W1]
Canonical key order is `id, title, type, tags, aliases, created, updated` then
unknown keys sorted. Unknown YAML is preserved as JSON through the Loro meta
map and re-emitted. Existing non-empty `id` values are kept (even if not a
ULID); missing ids are minted as ULIDs. `created` string is preserved when
present; `updated` is refreshed on mutations/imports. `path` lives in document
metadata, not in frontmatter.
*Why*: migration from the existing vault must be lossless and stable.
*Verified*: `import_preserves_existing_vault_frontmatter`,
`canonical_render_roundtrips` (unit), 40-note real-vault import smoke test.

### D4 — ULIDs and prefixed internal ids [W1]
Note ids are 26-character Crockford-base32 ULIDs (48-bit ms + 80 random bits,
monotonic within a process). Internal entities use a short prefix plus a ULID:
`blk_`, `tak_`, `mom_`, `nmo_`, `edg_`. Moments and note-moments order by
`(created_at, id)`.
*Why*: sortable, collision-safe, self-describing ids; no per-take sequence
numbers (offline-device collisions are real). *Verified*: `ulid.rs` tests,
`commit_restore_roundtrip_keeps_all_moments`.

### D5 — Loro document schema [W1]
Fixed root containers `meta`, `order`, `choices`, `blocks`, `texts`, `moments`,
`note_moments`, `edges`. Take texts are mergeable child `LoroText` containers
(`ensure_mergeable_text(take_id)`) updated with `LoroText::update` (diff-based
minimal edits). Block/take/moment/note-moment/edge records are JSON strings in
LWW maps; note ordering and choices are CRDT list/map entries.
*Why*: texts are where concurrent editing matters and get real CRDT merge;
JSON metadata keeps the model inspectable and the code small for single-user
W1. Trade-off recorded: concurrent edits to the same block's metadata are
last-writer-wins at the blob level. *Verified*: doc/projector/history tests;
`two_note_documents_converge_via_loro_updates`.

### D6 — Peer identity [W1]
Each opened document keeps Loro's random per-session peer id rather than a
persisted fixed vault peer id (Loro explicitly warns against reusing a fixed
PeerID across concurrent writers). Per-device identity and transport keys are
W6 scope. *Verified*: convergence test exchanges updates without fixed ids.

## Markdown and projection

### D7 — Deterministic block segmentation [W1]
Blocks split on blank lines; blank lines inside fenced code blocks do not
split; ATX headings are always their own block; rendering joins with `"\n\n"`
plus a single trailing newline. Stored block text must be a single non-empty
block (`is_single_block`); `edit_block` rejects empty or multi-paragraph text.
*Why*: makes `render -> parse -> render` byte-idempotent and keeps the
projector honest. *Verified*: `markdown.rs` unit tests,
`edit_block_validates_and_updates_projection`.

### D8 — Import aligns blocks and preserves identity [captain + W1]
`align_blocks` runs Myers over block texts; equal blocks are `Keep`, adjacent
deletes+inserts pair as `Replace` (edited in place keeps the block id), leftovers
are `Delete` (unplaced but retained in the document) / `Insert` (new block).
Changed/created takes receive an `auto` moment (`imported`); structural changes
capture a note moment. Re-importing `render(doc)` is a no-op with zero ops.
*Verified*: `external_edit_preserves_block_identity_and_adds_moments`,
`set_body_aligns_blocks_like_import`, `projector_is_idempotent_and_equal_import_is_a_noop`.

### D9 — Atomic writes and JSON sidecar [captain + W1]
Markdown and sidecars are written to a temp file in the same directory,
fsynced, and renamed; unchanged bytes skip the write. `<note>.md.json` carries
schema, id, title, path, type, tags, aliases, timestamps, block count, link
cache (target/kind/count), and history summary (moment/note-moment counts,
latest timestamps). The sidecar is derived and refreshed on projection.
*Verified*: `create_note_projects_canonical_markdown_and_sidecar`.

### D10 — External deletion restores; app deletion tombstones [captain + W1]
A missing file for a live document is re-projected on rescan and reported as
`restored_from_deletion`. `delete_note` removes file, sidecar, document and
index row and records a tombstone; a resurrected file with that id is removed
again and reported as `tombstone_enforced`.
*Verified*: `external_file_deletion_is_restored_and_reported`,
`delete_note_tombstones_and_resists_resurrection`.

### D11 — External moves update path metadata [W1]
A renamed/moved note keeps its id; rescan updates `meta.path`, the index path,
removes the stale sidecar, writes the new sidecar, and reports `moved`. A note
whose path is taken by another note is moved aside to a fresh unique path.
*Verified*: `external_rename_keeps_note_id_and_updates_path`.

## Versioned writing (Variorum)

### D12 — Entities and invariants [captain]
note → placement (`order` list) → block → take → moment; choice lives on the
placement (`choices` map); block lineage edges are `derived_from` /
`version_of`; note-moments store `(block_id, take_id, position, moment_id)` —
ids and positions only, never user words.
*Verified*: `note_moments_snapshot_structure_and_choices`,
`lineage_edges_roundtrip`.

### D13 — Capture occasions, no keystroke bloat [captain + W1]
Capture on manual `commit`/`version`, quiet `capture_quiet` (dirty chosen takes
only), idle `sweep_idle` (with low-water-mark from the last sweep), structural
acts, and import. `edit_block` mutates only the working text; no moment is
written per keystroke.
*Verified*: `quiet_capture_saves_only_dirty_chosen_takes`,
`idle_sweep_captures_once_after_window`,
`structural_operations_project_and_capture_note_moments`.

### D14 — Restore saves-now-first, append-only [captain]
Restoring a moment appends an `auto` "before restore" moment of the current
text when it differs, then sets the take text to the snapshot. Nothing is
deleted; a new commit after restore appends.
*Verified*: `commit_restore_roundtrip_keeps_all_moments`.

### D15 — Pruning rule and purge pinning [captain + W1]
Standard: per take, `auto` moments older than 90 days beyond the newest 10 are
prunable; manual moments never; moments referenced by any note-moment entry are
pinned and never pruned; `history_pruning = never` prunes nothing. Pinning is
the W1 ruling for the ORIG-41 "knot 4" product question (old note versions keep
their paragraphs rather than announcing lost words).
*Verified*: `prune_rule_and_never_policy`,
`prune_pins_moments_referenced_by_note_moments` (unit),
`low_level_history_helpers_match_vault_rules` (15 auto + 3 manual → 5).

### D16 — Note-moment capture pins exact take text [W1]
When capturing a whole-note moment, any chosen take that is dirty gets an
`auto` "snapshot" moment first, and the note-moment entry pins that moment id.
Rendering a note at a note-moment reads the pinned moments, so later edits or
pruning cannot change what a version says.
*Verified*: `note_moments_snapshot_structure_and_choices`,
`prune_rule_and_never_policy` (versions still render after pruning).

## Diff

### D17 — Word-token bounded Myers with space absorption [captain + W1]
Tokens are word runs (alphanumeric with internal `'`/`’`), whitespace runs, and
single other characters; concatenation reproduces the input. Myers runs after
common prefix/suffix trimming with a 1,000-token-edit budget and a work cap;
past either, the differing middle is one coarse change. Plain horizontal
whitespace between two changes is absorbed so `"slowly becomes" → "starts to
become"` is one change; separators containing a newline never absorb. One
answer yields `changes`, `old_runs`, `new_runs`, `unified_runs`, and
`change_count`; nothing is stored.
*Verified*: `diff.rs` unit tests including the ORIG-41 acceptance test
(`slowly becomes` → one change; two paragraphs → two changes; run
reconstruction; 1,500-word replacement → one change within bounded time).

### D18 — Unified rendering semantics [W1]
`unified_runs` is a single sequence of `equal` / `delete` / `insert` runs:
changes appear as delete(old) then insert(new). Filtering out inserts
reconstructs the old text; filtering out deletes reconstructs the new text.
The CLI prints `[-old-]{+new+}` markers in `--format unified`.
*Verified*: `runs_reconstruct_inputs_byte_for_byte`.

## Index, graph, and CLI

### D19 — Derived index lives in state dir, never synced, rebuildable [captain + W1]
SQLite (bundled, WAL) with FTS5 (`unicode61 remove_diacritics 2`) and a links
table at `$ASWATTHA_STATE_DIR` / `$XDG_STATE_HOME/aswattha` /
`~/.local/state/aswattha` / `<vault-id>/index.sqlite` (the vault's ULID, never
inside the vault). Auto-rebuild when the
vault id/schema mismatches, when indexed count differs from live documents, or
on `rebuild_index`. Queries are sanitized into quoted prefix terms joined by
`AND`, ranked by `bm25`, with body snippets.
*Verified*: `search_fts5_queries_prefixes_and_sanitizes`,
`index_rebuilds_from_documents_identically`.

### D20 — Link resolution order and graph export [W1]
Wiki-links (excluding fenced blocks and inline code) resolve by id → title →
alias → path/stem (case-insensitive except id); embeds are tracked as
`kind = embed`. Frontmatter relations add typed edges:
`relations: { <kind>: <target> | [<target>, ...] }` and
`related: <target> | [<target>, ...]` (kind `related`), targets optionally
wrapped in `[[...]]`; both body links and relations are cached in the sidecar
and indexed. Graph export `{ nodes, edges, unresolved }` includes typed edges
with counts and per-node link/backlink counts; unresolved targets are reported
separately; self-links are dropped from graph edges. Note-level links are
derived from note text and frontmatter at index time; block-lineage edges stay
in the note document.
*Verified*: `graph_resolves_links_and_backlinks`,
`graph_export_three_note_fixture_with_typed_edges`, `graph.rs` unit tests,
`extracts_frontmatter_relations` (unit).

### D21 — CLI surface and vault discovery [W1]
`aswattha [--vault] [--json] <command>` resolves the vault from `--vault`,
`$ASWATTHA_VAULT`, or the nearest parent containing `.aswattha`. The brief's
command groups are first-class: `note new|list|show|edit|body|rename|move|delete`,
`version save|list|show|diff|restore`, `index rebuild`, plus `init`, `search`,
`graph`, `backlinks`, `links`, `import`, structural block commands, `commit`,
`restore`, `history`, `diff`, `capture`, `sweep`, `backstop`, `prune`,
`rescan`, `status`, `policy`, `edge`. Short aliases `new`, `list`, `show`,
`edit`, `body`, `delete` remain at top level. `--json` is pretty JSON;
ambiguous id prefixes are rejected rather than guessed.
*Verified*: `crates/aswattha-cli/tests/cli.rs` (5 end-to-end tests).

### D22 — No Manim; no Blood or Rattle in slice 1 [captain]
Manim was withdrawn by the owner on 2026-12-29; nothing in Aswattha depends on
it. Blood (pre-alpha, unaudited crypto) and Rattle (unmaintained research
preview) stay out of the first slice; a pure Blood module behind a Rust trait
remains a possible later experiment.

### D23 — Rename and move are metadata changes that keep identity and links [captain + W1]
`rename_note` changes the title, keeps the old title as an alias so wiki-links
still resolve, and leaves the file path unchanged. `move_note` changes the
vault-relative path (old Markdown + sidecar removed, new ones projected) while
keeping id, title, aliases, and links; moving onto an occupied path is rejected.
External file moves/renames are reconciled the same way (id from frontmatter,
`meta.path` updated, `moved` event). A 3-note graph fixture verifies typed
edges from wikilinks and frontmatter relations together.
*Verified*: `rename_and_move_keep_id_and_links`,
`external_rename_keeps_note_id_and_updates_path`,
`graph_export_three_note_fixture_with_typed_edges`.

### D24 — Whole-note version diff/restore and daily backstop [captain + W1]
`compare_versions(note, from, to)` word-diffs the rendered bodies of two
note-moments (or one against `now`). `restore_version(note, version)` first
captures an automatic "before restore" note-moment (snapshotting dirty takes),
then restores order, choices, and pinned texts (appending per-take "before
restore" insurance moments where text differs), and finally records the
restored state as its own manual version (`restored from <label>`); blocks
added after the version are unplaced but kept, and history remains append-only.
`daily_backstop(now_ms)` captures an automatic whole-note moment for notes
whose newest note-moment is at least 24 hours old.
*Verified*: `version_diff_and_restore_whole_note`,
`daily_backstop_captures_once_per_day`,
`note_rename_move_version_and_backstop_commands` (CLI).

## Open questions resolved from the v0 scaffold

1. **Sidecar schema** → D9 (derived; id, links, history summary).
2. **Vault layout/naming** → D2.
3. **Sync conflict strategy** → Loro CRDT per note with Variorum snapshots for
   history (D1/D5); transport and merge protocol land in W6.
5. **Canvas record store** → deferred to W4; the core note document is the
   unit that canvas cards will reference by id.
7. **Graph index** → derived SQLite index, rebuilt when stale (D19).
8. **Versioned-writing model** → Variorum entities in the note document
   (D12–D16), not git-backed layers.

Still open for later threads: 4 (P2P transport, encryption, key management →
W6) and 6 (publish pipeline target/format/deploy → W7).
