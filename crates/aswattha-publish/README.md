# aswattha-publish

Rust client and CLI for Aswattha's publishing to `study.ryzhe.me` (garden API,
contract: `handoffs/ORIG-44/publish-api.json`).

Publishing is one-way and explicit: the vault stays the source of truth, the
site is fruit of the tree.

## What it does

- **Push a note** from an Aswattha vault (`POST /api/publish`) with bearer auth,
  an idempotency key (generated once and reused across retries), retry with
  exponential backoff on network errors / 429 / 5xx, and optimistic
  concurrency via `baseRev` (the CLI sends the remote head rev it just read;
  a stale rev surfaces as a conflict with the current rev + hash).
- **Draft previews** (`POST /api/publish/preview`): save a draft revision
  without touching the live index; returns a signed, expiring `previewUrl`.
- **JSON Canvas / moodboard payloads** (`publish-canvas file.json --kind
  canvas|moodboard|collection`).
- **Unpublish / rollback / hard delete / asset upload / note read / graph**.
- **Publish-dialog diff** (`compute_diff`): compares local content hashes
  against the remote index and classifies notes as NEW / CHANGED / UNCHANGED /
  REMOVED. REMOVED entries are never deleted automatically; pass
  `include_removed: true` only when the explicit deletion checkbox is ticked.
  `PublishDiff::add_linked` expands a selection to wikilinked local notes
  transitively.
- **Auto-publish gate**: `should_auto_publish(folder_auto_publish, note)` is
  true only when the folder/collection opted in AND the note has frontmatter
  `publish: true`, is not `draft: true`, and is not `visibility: private`
  (visibility defaults to `private` when omitted).
- **Canonical content hash** (`content_hash`): byte-identical to the server's
  `contentHash` in `study-site/lib/garden.js`, so local diffing and remote
  state agree.

## Token

The bearer token is resolved in this order:

1. `--token` / `PublishClient::new`
2. `--token-file`
3. `ASWATTHA_PUBLISH_TOKEN`
4. `ASWATTHA_PUBLISH_TOKEN_FILE`
5. `~/.config/aswattha/publish-token`
6. `~/.capy/work/aswattha-publish-token.txt` (local copy on this machine)

Never put the token in a URL: the API rejects `?token=` with 400.

## CLI

```sh
# diff against the live index (NEW / CHANGED / UNCHANGED / REMOVED)
cargo run -p aswattha-publish -- status --vault ~/path/to/vault

# dry run: print the request JSON without sending anything
cargo run -p aswattha-publish -- publish "Note title" --vault ~/path/to/vault --dry-run --json

# publish (visibility defaults to frontmatter, else private)
cargo run -p aswattha-publish -- publish "Note title" --vault ~/path/to/vault --visibility public

# draft preview with a signed URL
cargo run -p aswattha-publish -- preview "Note title" --vault ~/path/to/vault

# other operations
cargo run -p aswattha-publish -- unpublish <slug>
cargo run -p aswattha-publish -- rollback <slug> <rev>
cargo run -p aswattha-publish -- delete <slug>
cargo run -p aswattha-publish -- upload-asset ./fig1.png
cargo run -p aswattha-publish -- note <slug> [--rev N] [--preview TOKEN]
cargo run -p aswattha-publish -- graph
```

Global flags: `--base-url` (default `https://study.ryzhe.me` or
`ASWATTHA_PUBLISH_URL`), `--token`, `--token-file`, `--json`.
Vault discovery: `--vault DIR`, `ASWATTHA_VAULT`, or the nearest parent with
`.aswattha/vault.json`.

## Frontmatter understood

`title`, `tags`, `aliases`, `description`, `date` (YYYY-MM-DD, defaults to
`created` date), `slug` (must match `^[a-z0-9]+(?:-[a-z0-9]+)*$`), `kind`
(note | essay | moodboard | canvas | collection), `visibility` (private |
unlisted | public; default private), `publish` (bool), `draft` (bool), `cover`
(`garden/assets/<sha256>.<ext>`), `cssclasses`, `variorumRev`. Other unknown
frontmatter keys are preserved under `meta`.

## Library sketch

```rust
use aswattha_publish::{PublishClient, LocalNote, PublishRequest};

let client = PublishClient::from_env()?;
let note = LocalNote::from_markdown(source, Some(path))?;
let req = note.to_publish_request(Some(remote_rev)); // None = force
let resp = client.publish(&req)?; // Conflict { current_rev, current_hash } on 409
```

## Tests

`cargo test -p aswattha-publish` covers the HTTP client against a local mock
server (bearer header, idempotent retries, 409 mapping, preview path, admin
delete, asset upload, query encoding), the hash vector shared with the site,
the NEW/CHANGED/UNCHANGED/REMOVED diff, `add_linked`, the auto-publish gate,
vault collection, and the CLI (`--dry-run`, `status`, `publish` baseRev).
