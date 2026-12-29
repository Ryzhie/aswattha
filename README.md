# Aswattha

A local-first personal thinking system, written in Rust.

Named for the ashvattha of the Bhagavad Gita — the tree rooted above, growing
downward — Aswattha treats thinking as a tree:

```mermaid
graph TD
    R["Roots — curated inputs"] --> T["Trunk — processing"]
    T --> C["Crown — leaves and fruit"]
```

- **Roots** — what you deliberately take in: sources, reading, captures.
- **Trunk** — the processing: a vault of plain Markdown notes, the knowledge
  graph that connects them, the edgeless canvas where they live, and the
  guided flows that direct work.
- **Leaves and fruit** — what you produce: versioned writing, published
  pages, everything given back out.

## First slice

- Notes as plain Markdown with a JSON sidecar per note
- Knowledge graph — links, backlinks, visual graph
- Edgeless infinite canvas
- Guided flows (ZettelFlow-style)
- Versioned writing (Variorum-style)
- Publishing to the study site
- Encrypted P2P sync layered on top of GitHub sync

Deferred but designed for: lexicon, book/video library, moodboards, essay
refinement, and further AI agent surfaces. The CLI, local HTTP API, and MCP
server crates exist from day one — agents are a first-class audience.

## Status

**v0 scaffold.** The workspace, docs, and CI exist; every crate is
intentionally empty of code. See [docs/architecture.md](docs/architecture.md)
and [docs/vision.md](docs/vision.md).

## Build

Rust stable, edition 2021:

```sh
cargo check --workspace
cargo test --workspace
```

CI runs the same on every push to `main` and every pull request.

## Layout

| Crate | Role |
| --- | --- |
| `aswattha-core` | Vault model: notes, links, graph; the only crate that touches vault files |
| `aswattha-sync` | GitHub sync base + encrypted P2P replication above it |
| `aswattha-publish` | Publish API for the study site |
| `aswattha-api` | Local HTTP API on 127.0.0.1 |
| `aswattha-mcp` | MCP server for AI agents |
| `aswattha-cli` | Command-line interface |
| `aswattha-app` | App shell: editor, edgeless canvas, flows |

## License

MIT — see [LICENSE](LICENSE).
