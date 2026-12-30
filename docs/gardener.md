# The Gardener engine (W14)

Local, deterministic intelligence over the vault: **Parser**, **Bonds &
clusters**, **Echo**, **time-travel (growth / vault-at-date)**, and
**Vault Archive export/import**. Everything here is derived from the vault's
own documents and persisted in the derived SQLite index (`index.sqlite`,
schema `3`), so it is rebuildable at any time and never syncs as a second
source of truth. No network, no external model.

Modules in `crates/aswattha-core/src/`:

| Module | Owns |
| --- | --- |
| `parser.rs` | sentence + word tokenisation with POS, connectives, reasoning chains, noun phrases, block-kind suggestions; SQLite `block_analysis` + `reasoning_chains` |
| `bonds.rs` | `EmbeddingProvider` trait (`TfIdfProvider` baseline, optional offline `LocalEmbeddingProvider`), bond detection, deterministic Louvain clusters, note similarity, graph-export edges; SQLite `bonds` |
| `echo.rs` | own-writing n-gram + phrase index and ranking (`echo_suggest`, accept/reject); SQLite `echo_ngrams`, `echo_phrases`, `echo_events` |
| `growth.rs` | growth events (`events` table), per-day growth report, `vault_at(date)` reconstruction |
| `bundle.rs` | `aswattha-vault/1` tar bundle export/import, checksum validation, `aswattha-vault/0` upgrade, newer-major refusal |

## What the UI threads should call

All methods are on `aswattha_core::Vault` (available through `aswattha-app`
and the Tauri command layer).

### Parser

```rust
vault.parse_note(note_query) -> NoteParse {
    note_id, title,
    blocks: [BlockAnalysis {
        note_id, block_id, take_id, text,
        sentences: [SentenceAnalysis { index, start, end, text, connectives, role }],
        tokens: [PosToken { text, norm, lemma, pos, start, end, sentence, role }],
        connectives: [Connective { text, norm, role, start, end, sentence, initial }],
        noun_phrases: [String],
        kind_suggestion: Option<BlockKind>,   // question | claim | definition | evidence | contrast
        role: Option<ChainRole>,
        chains: [ChainLink],                  // links touching this block
    }],
    chains: [ChainLink],                      // one per link
}
vault.parse_block(note_query, block_query) -> BlockAnalysis
vault.reasoning_chains(note_query) -> Vec<ChainLink>
vault.pos_summary(note_query) -> BTreeMap<pos, count>
```

`Pos` values: `noun`, `proper_noun`, `verb`, `adjective`, `adverb`,
`pronoun`, `determiner`, `preposition`, `conjunction`, `number`,
`interjection`, `other`. `ChainRole`: `claim`, `reason`, `evidence`,
`contrast`, `concession`, `implication`, `example`, `definition`,
`condition`, `addition`.

`ChainLink.suggested_edge` is `{ from, to, kind }` where `kind` is one of
`grounds`, `derives`, `contrasts`, `exemplifies`, `refines`, `extends`,
`supports` — use it to propose a typed bond or draw the Chain strip skeleton
(claim → reason → evidence → conclusion). `target_sentence` is set for
sentence-level chains inside one block (`suggested_edge` is `None` then).
Connective spans are byte offsets into the block's Markdown text.

Editor use: gutter kind chip from `kind_suggestion`; connective underlines
from `connectives`; Chain toggle renders `chains` (block order + `role`).

### Bonds & clusters

```rust
vault.bonds() -> Vec<Bond>                    // strongest first, auto-recomputed
vault.bonds_for_note(note_query) -> Vec<Bond>
vault.bond(id_or_prefix) -> Bond
vault.explain_bond(id_or_prefix) -> Bond      // evidence.explanation is human-readable
vault.clusters() -> Vec<Cluster>              // communities, largest first
vault.similar_notes(note_query, limit) -> Vec<NoteSimilarity>
vault.recompute_bonds() -> BondReport
vault.recompute_bonds_with(&BondConfig, Option<&LocalEmbeddingProvider>) -> BondReport
```

`Bond { id, from_block_id, to_block_id, from_note_id, to_note_id, kind,
score, confidence, evidence, formed_at, cross_note }`. `BondKind`: `bond`
(same idea), `similar`, `contrasts`. `BondEvidence { shared_tokens: [{token,
idf}], shared_phrases: [String], tfidf_cosine, jaccard, phrase_overlap,
embedding_similarity?, provider, explanation }`.

`Cluster { id, label?, block_ids, note_ids, size, cohesion, keywords,
formed_at }`; `id` is `cl_` + hash of the earliest block id (stable across
rebuilds). `label` is never auto-set — name it by verdict.

`Vault::graph()` now includes the Gardener output:

- `Graph.bonds: Vec<Bond>` — block-level typed edges with evidence;
- `Graph.clusters: Vec<Cluster>` — idea communities;
- `Graph.edges` also gains aggregated note-level edges with `kind` `bond`,
  `similar` or `contrasts` (count = number of block bonds).

Thresholds live in `BondConfig` (`similar_threshold` 0.30, `same_threshold`
0.55, `min_confidence` 0.26, `max_bonds_per_block` 8, `min_shared_tokens` 2).
Embedding baseline is `TfIdfProvider`; an optional offline word-vector file
(word2vec/GloVe text: `word v1 v2 ...`) is picked up from
`$ASWATTHA_EMBEDDINGS`, `<vault>/.aswattha/embeddings.txt`, or
`~/.local/share/aswattha/embeddings.txt` and blended 50/50 with TF-IDF. No
network is ever used.

### Echo

```rust
vault.echo_suggest(context_before_cursor, limit) -> Vec<EchoSuggestion>
vault.echo_suggest_with(context, &EchoOptions { limit, include_sources, exclude }) -> Vec<EchoSuggestion>
vault.echo_accept(text); vault.echo_reject(text)
vault.echo_stats() -> EchoStats { notes, blocks, words, phrases, ngrams, source_blocks }
vault.rebuild_echo() -> usize
```

Pass the text before the cursor as `context` (current block/line is fine).
`EchoSuggestion { text, insert, kind, score, count, replaces_partial }`:
`text` is the full word/phrase (surface form from the corpus); when the cursor
is mid-word, `replaces_partial` is true and `insert` is the remainder to append
(the editor can also replace the partial word with `text`). `kind` is `word`
or `phrase`. Up to 9 suggestions map directly to `Mod+1…9`.

The corpus is every block of your notes except `type: source` notes (toggle
with `include_sources`). Ranking = interpolated backoff over context lengths
0–5 + recency + phrase-completion bonus + acceptance learning
(`echo_accept`/`echo_reject`) + exclusion/diversity. `EchoStats` feeds the
cold-start hint ("Echo is learning your voice — N words so far").

### Time-travel

```rust
vault.growth() -> GrowthReport
vault.growth_range(from: Option<&str>, to: Option<&str>) -> GrowthReport
vault.events(from, to) -> Vec<GrowthEvent>
vault.vault_at("2026-12-30") -> VaultAtView   // YYYY-MM-DD (end of day UTC) or RFC3339
```

`GrowthReport { from?, to?, days: [GrowthDay { date, notes_created,
notes_edited, blocks_created, words_added, bonds_formed, concepts_reached }],
totals: GrowthTotals { notes, blocks, words, bonds, clusters, concepts,
notes_created, bonds_formed } }`.

`VaultAtView { date, at_ms, counts { notes, blocks, words, bonds, clusters,
concepts }, notes: [NoteAtDate { id, title, path, note_type, state,
created_ms, updated_ms, block_count, word_count, deleted_later }], blocks:
[BlockAtDate { block_id, note_id, text, kind, created_at, updated_at,
text_source }], bonds, clusters, warnings }`.

Event kinds persisted in `events`: `note_created`, `note_edited` (moments +
latest update), `block_created`, `bond_formed`, `concept_reached` (from
`extra.state_history` transitions to `permanent`/`evergreen`/`concept`, or an
explicit `type: concept` / `rung: concept` / `state`). A block's text at a
date is its current text when `updated_at <= at_ms`, otherwise the newest
saved moment at/before the date (`text_source: "moment" | "current"`).

### Export / import

```rust
vault.export_bundle(path) -> ExportReport
vault.export_bundle_with(path, &ExportOptions { include_store, include_sidecars }) -> ExportReport
vault.import_bundle(path) -> ImportReport
vault.import_bundle_with(path, &ImportOptions { dry_run }) -> ImportReport
Vault::inspect_bundle(path) -> BundleManifest
aswattha_core::bundle::{write_bundle_archive, read_bundle_archive}
```

Format `aswattha-vault/1`: deterministic ustar tar (readable by `tar`)
containing `manifest.json` (`format`, `format_version {major, minor}`,
`schema`, `app_version`, `created_at`, `vault {id, name, created_at}`,
`counts {notes, blocks, boards, documents, files, words}`, `checksums
{path: sha256}`), `notes/` (Markdown + sidecars), `boards/`, `attachments/`
and `.aswattha/` (`vault.json`, `tombstones.json`, `store/*.loro`, metadata
sidecars such as `register.json`, `elements.json`, `judgements.json`,
`thoughts.jsonl`). Secrets/local state are never exported: `keyring*`,
`*secret*`, `*token*`, `identity*`, `*.key`, `*.pem`, `bridge_state.json`,
`.aswattha/sync/`, `.aswattha/state/`.

Import rules: validate manifest + every checksum; refuse a newer major
(`bundle format aswattha-vault/N is newer than supported aswattha-vault/1 —
update the app`); upgrade older bundles (`aswattha-vault/0` recomputes
checksums/counts and imports markdown-only notes); merge documents by ULID
id with Loro (never by path/title); keep conflicts as
`<name>.imported-<hash8>` with a report warning; merge tombstones; never
resurrect tombstoned notes; rebuild the whole derived index (Parser, bonds,
clusters, Echo, events) after import. Re-importing the same bundle is a
no-op (`notes_unchanged`).

## CLI

All commands support `--json`:

| Command | Purpose |
| --- | --- |
| `aswattha parse <note> [--block <id>]` | POS, connectives, chains, kind suggestion |
| `aswattha bonds [--note N] [--kind bond\|similar\|contrasts] [--min-score F] [--explain <id>] [--recompute]` | list / explain / recompute bonds |
| `aswattha clusters [--min-size N]` | list idea clusters |
| `aswattha suggest [<context>] [--limit 9] [--include-sources] [--exclude WORD] [--accept T] [--reject T] [--stats]` | Echo suggestions (context from stdin when omitted) |
| `aswattha growth [--from DATE] [--to DATE] [--at DATE]` | growth series, or vault state at a date |
| `aswattha at <date>` | vault state at a date (`YYYY-MM-DD` or RFC3339) |
| `aswattha export <path> [--no-store] [--no-sidecars]` | write an `aswattha-vault/1` bundle |
| `aswattha import <path> [--dry-run]` | import a bundle; a non-tar file is still imported as Markdown |

`aswattha import` detects bundles by extension (`.tar`, `.aswattha`,
`.aswattha-vault`) or ustar magic, and otherwise keeps the original Markdown
import behaviour.

## SQLite derived tables (schema 3)

`block_texts` (current block text + kind + timestamps), `block_analysis`
(sentences/POS/connectives/phrases/chains/kind/role JSON), `reasoning_chains`,
`bonds`, `echo_ngrams`, `echo_phrases`, `echo_events`, `events`. All are
wiped and rebuilt by `Vault::rebuild_index`; `INDEX_SCHEMA` is bumped to `3`
so older indexes rebuild automatically on open.

## Tests

- `crates/aswattha-core/src/{parser,bonds,echo,growth,bundle}.rs` unit tests.
- `crates/aswattha-core/tests/mind_tests.rs` — parser persistence/rebuild,
  bonds/clusters/explain/graph export, contrasts, local embeddings, Echo
  (own writing only, phrase + completion, accept/reject, rebuild), growth +
  vault-at-date, export/import round-trip (byte-identical + idempotent),
  v0 upgrade, newer-major refusal, checksum mismatch, missing manifest.
- `crates/aswattha-cli/tests/mind_cli.rs` — end-to-end CLI journey for
  `parse`, `bonds`, `clusters`, `suggest`, `growth`, `at`, `export`, `import`.
