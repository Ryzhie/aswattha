# The local semantic engine (W55)

A small embedding model runs on this machine so search, filtering and tag
clusters can work by meaning rather than exact words. Nothing leaves the
device; no key, no account.

## Model

- **all-MiniLM-L6-v2, int8 quantised ONNX** — 23 MB weights + 0.7 MB WordPiece
  tokenizer, 384-dim, max 192 tokens per text, mean pooling, L2-normalised.
- Runs in-process through onnxruntime (`ort` + `tokenizers` crates).
- Stored at `~/.local/share/aswattha/models/all-MiniLM-L6-v2-int8/`
  (`model.onnx`, `tokenizer.json`). `ASWATTHA_SEMANTIC_DIR` overrides the path.
- **First-run download with consent** (Settings → Semantic → *Install · 23 MB*,
  or `aswattha-core::install_model`). With no model on disk every surface
  degrades to the existing FTS5 lexical search and the TF-IDF Gardener — no
  feature is lost, only the synonym recall.

Why this model: on a 333-note corpus with 29 paraphrase queries that share
almost no words with their targets, MiniLM-L6 int8 reached r@1 0.62 / r@5
1.00 / MRR 0.76, against TF-IDF 0.28 / 0.59 / 0.41, model2vec potion-base-8M
0.31 / 0.83 / 0.53 and bge-small int8 0.41 / 0.72 / 0.57.

## Store

`note_vectors` in the derived `index.sqlite`:

| column | meaning |
|---|---|
| `note_id` | note ULID |
| `model` | `all-MiniLM-L6-v2-int8` |
| `dim` | 384 |
| `vec` | f32 little-endian blob |
| `content_hash` | hash of the note's title+body that produced the vector |
| `updated_at` | ms |

Vectors are **derived state**: they live in the index (never in the vault),
are dropped by `Index::reset`, and are rebuilt whenever a note's hash changes.

## Incremental vectorisation

`Vault::semantic_vectorise(limit)` embeds up to `limit` notes whose stored
vector is missing or stale (hash differs), in batches of 16, and returns
`{ embedded, remaining, notes, ms }`. Editing one note costs one embedding.
The desktop app runs it in the background: after a vault opens, a light tick
every 6 s embeds up to 24 stale notes per pass until `remaining == 0`.

## Search

- `Vault::semantic_search(query, limit)` — pure cosine over `note_vectors`.
- `Vault::search_hybrid(query, limit)` — FTS5 bm25 score (normalised) blended
  0.45 with the semantic score 0.55; hits from both lists merge, matches in
  both float up. With no model installed it is exactly the old `search`.
- The app's `search` command (the palette and the graph's Ask bar) calls
  `search_hybrid`, so both surfaces became semantic-aware without a second
  entry point.

## Tag clusters

`Vault::semantic_tag_suggestions()` runs deterministic k-means over the note
vectors (seeded at the point nearest the global mean, then farthest-point,
16 Lloyd iterations), labels each cluster with the tag its members already
share most often (or its most distinctive title term), and returns
`{ tag, note_ids, terms, score }`. In Settings → Semantic a suggestion is a
one-tap button that applies the tag to every note in the cluster.

## Optional cloud tier — Gemini

Off by default and never needed. Settings → Semantic → *Optional: Gemini*
stores the person's own API key in `app-settings.json` (0600, like other
keys). The tag-suggestion command uses it as a second opinion behind the
scenes — no "Ask Gemini" button sits in a note header: the note's title and
first 4,000 characters are sent to `gemini-2.5-flash`; the reply is cached in
`ai_cache` keyed by the note's content hash so the same note is never sent
twice; `ai_usage` counts calls per day for the free tier; a 429 or any error
returns a plain message and the local engine keeps working. Delete the key and
everything local is unchanged.
