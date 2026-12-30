# Architecture

> **Status: W1 foundation built.** `aswattha-core` and `aswattha-cli` are
> implemented and tested; the other five crates remain library stubs for W2+.
> This document is the working spec the code follows. Numbered decisions with
> rationale and test evidence live in [decisions.md](decisions.md).

## Shape

One Rust core, many surfaces, plain files on disk.

```mermaid
graph TD
    subgraph Surfaces
        APP["aswattha-app (W2)"]
        CLI["aswattha-cli (W1, built)"]
        API["aswattha-api (W2)"]
        MCP["aswattha-mcp (W2)"]
        PUB["aswattha-publish (W7)"]
    end
    CORE["aswattha-core (W1, built)"]
    SYNC["aswattha-sync (W6)"]
    APP --> CORE
    APP --> SYNC
    CLI --> CORE
    API --> CORE
    MCP --> CORE
    PUB --> CORE
    SYNC --> CORE
```

| Crate | Status | Responsibility |
| --- | --- | --- |
| `aswattha-core` | **built (W1)** | Vault, note documents (Loro), blocks/takes/moments, projector, FTS5 index, graph export, diff. The only crate that touches vault files. |
| `aswattha-cli` | **built (W1)** | `aswattha` binary over the same core operations. |
| `aswattha-sync` | stub (W6) | GitHub bridge + iroh P2P + age envelopes, using the core's export/import seam. |
| `aswattha-publish` | stub (W7) | One-way publish API for the study site (ORIG-44 contract). |
| `aswattha-api` | stub (W2) | Local HTTP API on 127.0.0.1, token-authenticated. |
| `aswattha-mcp` | stub (W2) | MCP server (stdio) sharing the API operation set. |
| `aswattha-app` | stub (W2) | Tauri 2 + React 19 + CodeMirror 6 shell. |

## Storage and identity

The vault is a directory:

```text
<vault>/
  notes/
    <slug>.md            Markdown projection (YAML frontmatter + body)
    <slug>.md.json       JSON sidecar (id, links, history summary)
  .aswattha/
    vault.json           vault id, name, schema, settings (history_pruning, last_idle_sweep_ms)
    store/
      <hex(id)>.loro     one Loro document per note — the source of truth
    tombstones.json      sticky app-level deletions
```

Derived state (never synced, rebuildable):

```text
$ASWATTHA_STATE_DIR/<vault-id>/index.sqlite      # or
$XDG_STATE_HOME/aswattha/<vault-id>/index.sqlite # or
~/.local/state/aswattha/<vault-id>/index.sqlite
```

`<vault-id>` is the ULID in `.aswattha/vault.json`, so derived state survives
moving the vault directory and never lives inside the vault.

### The projection rule

- **One Loro document per note** is the source of truth the app edits.
- **Markdown is a deterministic projection**: `render(doc)` is byte-identical
  to the file on disk after every commit; writes are atomic (temp file in the
  same directory + rename) and skipped when bytes are unchanged.
- **File → document** on boot (`Vault::open`) and on `rescan`: parse Markdown
  into blocks, align against the document's placed blocks (unchanged blocks
  keep their ids; blocks edited in place keep their ids; deleted blocks are
  unplaced but kept in the document as history), mint a ULID into frontmatter
  when missing, and update the document + index. Re-importing content equal to
  `render(doc)` is a no-op (zero ops, zero moments, identical store bytes).
- **External deletion never deletes**: if a note's file disappears, `rescan`
  re-projects it from the document and reports `restored_from_deletion`.
- **App deletion is a sticky tombstone**: `delete_note` removes the file, the
  sidecar, the document and its index row, and records the id in
  `tombstones.json`. A resurrected file carrying that id is removed again and
  reported as `tombstone_enforced`.

### Note file format

```markdown
---
id: 01J...            # stable ULID (non-ULID legacy ids are preserved)
title: My Note
type: concept         # optional
tags: [maths, analysis]
aliases: [MN]         # optional
created: 2026-12-29T15:00:00Z
updated: 2026-12-29T15:04:12Z
<unknown keys sorted and preserved>
---
# Heading

Body paragraph. [[Wiki Link]]
```

Canonical key order is `id`, `title`, `type`, `tags`, `aliases`, `created`,
`updated`, then unknown keys sorted. Unknown frontmatter keys are preserved
through Loro and re-emitted. `path` is stored in document metadata, not in the
frontmatter. Renaming a title (`rename_note`) keeps the old title as an alias
so wiki-links stay intact and leaves the file path unchanged; `move_note`
changes the path (file + sidecar move) while keeping id, title, and links.

### Loro document schema

One `LoroDoc` per note with fixed root containers:

| Container | Type | Contents |
| --- | --- | --- |
| `meta` | `LoroMap` | id, title, type, tags (JSON), aliases (JSON), created/updated strings, `created_ms`/`updated_ms` (i64), extra frontmatter (JSON), vault-relative `path` |
| `order` | `LoroList` | placed block ids, in note order (placements) |
| `choices` | `LoroMap` | block id → chosen take id (the choice lives on the pointer) |
| `blocks` | `LoroMap` | block id → JSON `BlockMeta` (take fan, default take, timestamps) |
| `texts` | `LoroMap` | take id → mergeable `LoroText` (one mutable text per take) |
| `moments` | `LoroMap` | moment id → JSON `Moment` (append-only full-text snapshots) |
| `note_moments` | `LoroMap` | note-moment id → JSON `NoteMoment` (entries: block id, take id, position, pinned moment id — ids and positions only, no words) |
| `edges` | `LoroMap` | edge id → JSON `Edge` (`derived_from` / `version_of` block lineage) |

Take texts use Loro's mergeable child containers
(`ensure_mergeable_text(take_id)`), so concurrent first creation on two
devices resolves to the same container. Metadata blobs are LWW JSON strings;
this is sufficient for single-user W1 and documented in decisions D5.

`NoteDoc` exposes the sync seam: `to_bytes()` / `from_bytes()` for snapshots,
`version_vector()`, `export_updates(&vv)` / `export_all_updates()`, and
`import(bytes)`. Two documents that start from one snapshot, edit different
blocks offline, and exchange updates converge to identical projected Markdown
(tested). Peer ids are Loro's random per-session ids; per-device identity is a
W6 concern.

### Blocks and Markdown segmentation

- Blocks are separated by blank lines (whitespace-only lines).
- Blank lines inside fenced code blocks (`` ``` `` / `~~~`) do not split a
  block.
- ATX headings (`#` … `######` followed by space/EOL) are always their own
  block.
- Rendering joins block texts with `"\n\n"` and adds a single trailing `"\n"`
  (empty body renders as `""`).
- Stored block text must be a single non-empty block: `is_single_block(text)`
  requires `parse_blocks(text) == [text]`. `edit_block` rejects multi-paragraph
  or empty text; `set_body`/import align whole bodies instead.
- `split_block` splits at a character index (trimming whitespace at the cut);
  `merge_blocks` joins adjacent blocks with `"\n"`, falling back to `" "` when
  the second block starts with a heading; `delete_block` unplaces the block
  but keeps its metadata, texts, and moments in the document.

## Versioned writing (Variorum model)

Entities: **note** → ordered **placements** → **block** → **take** (the fan) →
**moment** (append-only full-text snapshot) → **choice** (on the placement) →
**edge**; plus **note_moment** / **note_moment_entry**.

- A **moment** is `{ id, block_id, take_id, text, kind: manual|auto, label, created_at }`,
  ordered by `(created_at, id)` — never a per-take sequence number.
- A **note moment** records placements + choices + order, pinning each entry to
  a take moment id (`{ block_id, take_id, position, moment_id }`). Entries
  contain ids and positions only, no user words.
- **Capture occasions**:
  - *Manual*: `commit` on a block (named moment, never pruned) or `version`
    (whole-note moment).
  - *Quiet ("leaving")*: `capture_quiet` appends one `auto` moment per placed
    block whose chosen take is dirty (current text ≠ latest moment text); clean
    takes gain nothing.
  - *Idle backstop*: `sweep_idle(idle_ms, now_ms)` captures quiet moments for
    notes untouched for the window, with a low-water-mark from the previous
    sweep (`last_idle_sweep_ms`) so unchanged notes are skipped. A second sweep
    inside the window adds none.
  - *Structural acts* (`insert_block`, `delete_block`, `move_block`,
    `split_block`, `merge_blocks`) capture an automatic whole-note moment and
    snapshot any dirty chosen takes first.
  - *Import* captures `auto` moments for changed/created takes (`imported`) and
    a note moment when structure changed.
  - *Daily backstop*: `daily_backstop(now_ms)` captures an automatic
    whole-note moment for every note whose newest note-moment is at least 24
    hours old.
  - Not on every keystroke: `edit_block` only mutates the working text.
- **Restore saves-now-first**: restoring a moment appends an `auto` moment
  ("before restore") of the current text when it differs, then sets the take
  text to the snapshot. History is append-only; restoring never truncates.
- **Pruning**: Standard policy prunes `auto` moments older than 90 days beyond
  the newest 10 per take; manual moments are never pruned; moments pinned by
  any note-moment entry are never pruned; `history_pruning = never` prunes
  nothing. `Vault::prune` returns the pruned list.
- **Whole-note versions**: `capture_note_moment` (manual save), `note_at`
  (render as of a version), `compare_versions` (word diff between two versions
  or a version and `now`), and `restore_version` (saves the current state as
  an automatic "before restore" note-moment plus per-take insurance moments,
  restores placements/choices/pinned texts, and records the restored state as
  its own manual version `restored from <label>`; history stays append-only).
- **Diff is view-time only**: word-token Myers with a 1,000-token-edit budget,
  coarse single-change fallback past the budget, plain-space absorption, and
  paragraph breaks never absorbed. Three renderings (`old`, `new`, `unified`)
  are derived from one answer; nothing is stored.

## Search and graph (derived)

SQLite (bundled, WAL) at the state-dir index path:

- `notes` table (id, path, title, body, tags JSON, aliases JSON, type,
  created, updated, updated_ms, content_hash)
- `notes_fts` FTS5 virtual table (`id UNINDEXED, title, body, tags`,
  `unicode61 remove_diacritics 2`); queries are sanitized into prefix terms
  joined by `AND`, ranked by `bm25`, with body snippets.
- `links` table: `(from_id, target_key, target_raw, kind, anchor, count)` where
  `kind` is `link`, `embed`, or `transclude`, and `anchor` is the anchor key
  (`heading:<text>` / `block:<id>`) when the reference carries one.
- `blocks` table: `(note_id, block_id, parent_id, order_key, position)` for
  block-owner resolution in the graph and tree metadata queries.
- `tokens` table: `(note_id, block_id, take_id, ordinal, kind, text, norm,
  start_byte, end_byte, embedded)` — see `docs/thought-stream.md` §4.

The FTS body of a note is its own rendered body plus the live-expanded text of
its embeds, and the token table includes transcluded tokens flagged
`embedded`; notes that embed a changed (or deleted) note are re-indexed
transitively so search and tokens stay live.

The index is never synced and is rebuilt automatically when its `vault_id` /
schema does not match, when the indexed note count differs from the live
document count, or on demand (`rebuild_index`).

Wiki-links are `[[target]]`, `[[target|label]]`, `[[target#heading]]`, and
`![[embed]]`, skipping fenced code blocks and inline code spans. Targets
resolve by note id, then title (case-insensitive), then alias, then path (with
or without `notes/` and `.md`, or file stem); unresolved targets are reported
separately. Frontmatter relations add typed edges:
`relations: { <kind>: <target> | [<target>, ...] }` and
`related: <target> | [<target>, ...]` (kind `related`); targets may be wrapped
in `[[...]]`. Graph export: `{ nodes, edges, unresolved }` with typed edges
(`link`, `embed`, or the frontmatter relation kind), edge counts, and per-node
link/backlink counts; `backlinks` and `links` are available per note.
Graph/backlink links are note-level; block-lineage edges stay in the note
document.

## Thought-stream model (W11)

The full spec is [thought-stream.md](thought-stream.md); the summary:

- **Sentence-block tree (framework §2, §11)**: every note is a tree of blocks
  (`BlockMeta.parent`, `kind: BlockKind`, `step`, `branch_of: BranchAnchor`
  with grain/shoot/block tiers and `anc_`/`spn_` ids, fractional `order_key`
  among siblings; flat `order` is the pre-order traversal). Blocks are usually
  sentences; `branch_block`, `branch_span`, `set_kind`, `indent_block`,
  `outdent_block`, `split_sentences`, and `fold` (view-only state in the state
  dir) operate on the tree; branch edges are typed `branch` edges; Variorum
  takes/moments keep working unchanged.
- **Markdown round-trip**: sigil + 2-space indentation per depth (`> ` branch,
  `>> ` branch-span, `? ` question, `! ` claim, `= ` definition, `+ `
  evidence, `/ ` contrast, `~ ` fleeting, `\ ` aside, `1. `–`9. ` step,
  `# ` heading; plain none), with `\` escaping plain text that starts with a
  sigil or `# `. Implied `>`/`>>` markers at indent 0 branch off the previous
  block and canonicalise to indentation. Render/parse is byte-idempotent;
  external edits re-derive parents/kinds from the outline and keep block ids
  via the existing alignment.
- **Inline marks**: `**bold**`, `*italic*`, `` `code` ``, `[label](url)`,
  `[[wiki]]`, `==highlight==` / `==colour:highlight==`, `{colour:text}` over a
  named Notion-style palette; parsed into byte-offset `MarkSpan`s on write.
- **Tokenisation**: words, numbers, punctuation, code spans, and links with
  byte offsets, stored per take on write and mirrored into the SQLite `tokens`
  table for word usage / the future lexicon; rebuildable.
- **Links, anchors, embeds**: `[[note]]`, `[[note#heading]]`,
  `[[note#^blockid]]`, `[[#heading]]`, `![[note]]`, `![[note#heading]]`,
  `![[note#^blockid]]`, `![[blockid]]` all parse into one `Reference` and
  resolve through `resolve_reference` (statuses `resolved`,
  `note_not_found`, `block_not_found`, `heading_not_found`). Embeds are live
  transclusions expanded at read time (`EmbedView`, nested with cycle
  detection), tracked as `embed` / `transclude` graph edges, included in search
  and tokens, and round-trip in Markdown. `add_embed`, `embeds`, `embedders`,
  `embedders_of_block`, and `suggest_links` (autocomplete over all notes,
  headings, and block ids) are the operations.

## Gardener engine (W14)

Local, deterministic intelligence over the vault, persisted in the derived
SQLite index (schema 3) and rebuildable with it — full API/CLI reference in
`docs/gardener.md`:

- **Parser**: sentence/word tokenisation with POS (common/proper noun, verb,
  adjective, adverb, pronoun, determiner, preposition, conjunction, number),
  connectives and reasoning-chain roles (`reason`/`implication`/`contrast`/…)
  with suggested typed edges, noun phrases and block-kind suggestions
  (`block_analysis`, `reasoning_chains`).
- **Bonds & clusters**: `EmbeddingProvider` trait with a TF-IDF baseline and
  an optional offline local word-vector provider; `bond` / `similar` /
  `contrasts` edges with evidence (shared terms/phrases, cosine, Jaccard) and
  deterministic Louvain clusters (`bonds` table; also in `Graph.bonds`,
  `Graph.clusters` and aggregated note-level `Graph.edges`).
- **Echo**: own-writing n-grams (orders 0–5) + phrases with interpolated
  backoff, recency, acceptance learning and partial-word completion;
  source notes excluded by default (`echo_ngrams`, `echo_phrases`,
  `echo_events`).
- **Time-travel**: derived growth `events` (`note_created`, `note_edited`,
  `block_created`, `bond_formed`, `concept_reached`), per-day `growth()`, and
  `vault_at(date)` for notes/blocks/bonds/clusters as of a date.
- **Vault Archive**: `aswattha-vault/1` ustar tar bundle with manifest,
  counts and SHA-256 checksums; export/import validates checksums, upgrades
  v0 bundles, refuses newer majors, merges by ULID, preserves metadata,
  never exports secrets, is idempotent and rebuilds the index on import.

## CLI

`aswattha [--vault <path>] [--json] <command>`; the vault is discovered from
`--vault`, `$ASWATTHA_VAULT`, or the nearest parent containing `.aswattha`.

| Group | Commands |
| --- | --- |
| Vault | `init [path] [--name]`, `status`, `policy <standard\|never>`, `rebuild-index`, `index rebuild`, `delete <note>`, `rescan` |
| Notes | `note new <title> [--body\|--body-file] [--tags] [--alias] [--type]`, `note list`, `note show <note> [--raw]`, `note edit <note> <block> (--text\|--file\|--stdin)`, `note body <note> (--text\|--file\|--stdin)`, `note rename <note> <title>`, `note move <note> <path>`, `note delete <note>`, `import <files...>` |
| Blocks | `insert <note> <text> --index N`, `delete-block`, `move-block`, `split-block --at N`, `merge-blocks <first> <second>`, `edge` |
| History | `commit <note> [--block] [--label] [--kind manual\|auto]`, `restore <note> <block> <moment>`, `history <note> [--block]`, `diff <note> <block> --from <m\|now> [--to <m\|now>] [--format old\|new\|unified\|json]`, `version save\|list\|show\|diff\|restore`, `capture`, `sweep`, `backstop`, `prune` |
| Query | `search <query> [--limit]`, `graph`, `backlinks <note>`, `links <note>` |
| Thought stream | `tree <note> [--all]`, `branch <note> <parent> <text>`, `branch-span <note> <parent> <start> <end> <grain\|shoot> <text>`, `kind <note> <block> <kind>`, `indent`/`outdent <note> <block>`, `split-sentences`, `fold [--unfold]`, `mark`/`unmark`/`marks`, `tokens [--block] [--with-embeds]`, `word <word>`, `embed`/`embeds`, `resolve <note> <target>`, `embedders`, `embedders-of-block`, `link-suggest <prefix>` |
| Gardener | `parse <note> [--block]`, `bonds [--note] [--kind] [--min-score] [--explain <id>] [--recompute]`, `clusters [--min-size]`, `suggest [<context>] [--limit] [--accept\|--reject\|--stats]`, `growth [--from] [--to] [--at <date>]`, `at <date>`, `export <path>`, `import <path> [--dry-run]` |

Short aliases `new`, `list`, `show`, `edit`, `body`, and `delete` remain
available at the top level for convenience.

Notes resolve by id, path, title, alias, slug, or unique id prefix; blocks and
moments resolve by exact id or unique prefix; whole-note versions resolve by
exact id, unique id prefix, or exact unique label. `--json` emits pretty JSON
for the data commands; `graph` always prints JSON.

## Stack (adopted from ORIG-45)

- Tauri 2 shell, React 19 + TypeScript frontend over the shared Rust core.
- CodeMirror 6 for note editing.
- Purpose-built WebGL2 renderer for the graph view (Canvas2D fallback),
  shared with the canvas engine; the ZettelFlow look (glass, additive glow,
  dot grid) is CSS, not shaders.
- `rmcp` for the MCP server.
- Nothing on Blood or Rattle for the first slice.
- No Manim anywhere in Aswattha (withdrawn by the owner, 2026-12-29).

## Sync and publishing (designed, W6/W7)

- **Sync**: Loro CRDT per note over iroh 1.x (`aswattha/sync/1`), GitHub bridge
  as durable base, two-level `K_vault` envelope via age PQ recipients, FF-only
  pushes, CRDT merge before re-commit. Core exposes the doc-level export/import
  seam now; the vault doc, transport, and keys land in W6.
- **Publishing**: runtime API + client render (ORIG-44 contract), single bearer
  token for slice 1, garden behind the existing study-site cookie gate. Core
  renders Markdown + graph data for `aswattha-publish` to push in W7.

## Deferred (designed for, not built)

Lexicon, book/video library, moodboards (mode of the canvas engine), essay
refinement + citations, multi-user presence (MLS), AI agent surfaces beyond the
CLI/API/MCP contract, and the app shell itself (W2+).

## Verification

- `cargo test --workspace`: 71 core unit tests + 27 core integration tests +
  12 thought-stream integration tests + 5 CLI end-to-end tests + 4
  thought-stream CLI tests + 9 app tests + 23 publish tests + 36 sync tests
  (187 total), all green; `cargo clippy --workspace --all-targets -- -D
  warnings` clean (also run in CI).
- Acceptance tests from ORIG-41 §12 are covered by
  `crates/aswattha-core/tests/core_tests.rs`: commit/restore round-trip, quiet
  capture cadence, pruning rule (15 auto + 3 manual → 5 prunable), diff
  behaviour (space absorption, paragraph breaks, reconstruction, budget), and
  no-keystroke-bloat (only moments at occasions).
- Projector idempotence and no-op re-import are asserted byte-for-byte.
- Import compatibility was smoke-tested against 40 real notes copied from the
  existing original_intelligence vault (all imported, second rescan no-op).
- W14 Gardener: +20 parser/bonds/echo/growth/bundle unit tests, +8 core
  integration tests (`mind_tests.rs`), +1 CLI end-to-end test (`mind_cli.rs`).
