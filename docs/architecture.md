# Architecture — v0 skeleton

> **Status: v0.** Coarse by design: this is the skeleton the scaffold commits
> to, to be refined by the research threads. Calls the research has already
> made are cited and adopted; everything else is an open question, numbered
> at the end.

## Shape

One Rust core, many surfaces, plain files on disk.

```mermaid
graph TD
    subgraph Surfaces
        APP["aswattha-app"]
        CLI["aswattha-cli"]
        API["aswattha-api"]
        MCP["aswattha-mcp"]
        PUB["aswattha-publish"]
    end
    CORE["aswattha-core — vault model"]
    SYNC["aswattha-sync"]
    APP --> CORE
    APP --> SYNC
    CLI --> CORE
    API --> CORE
    MCP --> CORE
    PUB --> CORE
    SYNC --> CORE
```

| Crate | Responsibility |
| --- | --- |
| `aswattha-core` | The vault model and the only crate that touches vault files: Markdown notes + JSON sidecars, wiki-links, backlinks, the derived knowledge graph. |
| `aswattha-sync` | Sync engine. GitHub sync is the base transport (history for free); end-to-end encrypted P2P replication layers on top. Only the document scope of app state syncs — presence (cursors, selection) and session (camera, zoom, UI prefs) stay local. |
| `aswattha-publish` | Publish API: renders selected notes and graph data and pushes them to the study site. One-way; the vault stays the source of truth. |
| `aswattha-api` | Local HTTP API on 127.0.0.1, token-authenticated: the programmatic surface for the app, scripts, and integrations. |
| `aswattha-mcp` | MCP server (stdio) exposing vault operations to AI agents; shares its operation set with the local HTTP API. |
| `aswattha-cli` | Command-line surface over the same core operations. |
| `aswattha-app` | The app shell: editor, edgeless infinite canvas, guided flows, graph view. |

All seven crates are empty library stubs today; `aswattha-api`,
`aswattha-cli`, and `aswattha-app` grow their binary entry
points with the first features.

## Storage

- Notes are **plain Markdown** on disk — the source of truth, readable by any
  editor, owned by no app.
- Each note has a **JSON sidecar** (`<note>.md.json`) holding what
  Markdown cannot: stable note id, link cache, canvas positions, version
  metadata. Schema is open (open question 1).
- The knowledge graph is **derived** from the notes, not stored as truth.
- Canvas boards are records in the same store as notes: one record kind —
  position + size + z-order + payload — with boards owning children
  geometrically and identity living in ids, so notes are first-class
  documents rendered live on the board (adopted from the canvas/moodboard
  research, ORIG-42; moodboards later become a mode of this engine, not a
  second system).

## Surfaces

- **CLI** — scriptable, agent-friendly.
- **Local HTTP API** — 127.0.0.1 only, token-authenticated.
- **MCP server** — the same operations, for AI agents.
- **Publish API** — one-way push to the public study site.

## Stack (adopted from the app-stack survey, ORIG-45)

- Tauri 2 shell, React 19 + TypeScript frontend over the shared Rust core.
- CodeMirror 6 for note editing.
- Purpose-built WebGL2 renderer for the graph view (Canvas2D fallback),
  shared with the canvas engine; the ZettelFlow look (glass, additive glow,
  dot grid) is CSS, not shaders.
- `rmcp` for the MCP server.
- Nothing on Blood or Rattle for the first slice.

## Sync

Two layers, in order:

1. **GitHub sync** — git as transport: durable, versioned, already proven in
   the existing vault (obsidian-git). The base layer Aswattha can always
   fall back to.
2. **Encrypted P2P** — end-to-end encrypted replication between the person's
   own devices, layered above the GitHub base so the vault stays usable and
   consistent even when GitHub is not reachable.

Conflict handling is an open question (3); whatever the answer, only
document scope crosses devices.

## Versioned writing

Variorum-style: a work keeps its layers — drafts, annotations, published
variants — as first-class versions rather than overwritten history. Whether
this rides git or the sidecar is open (8).

## Open questions for the research threads

1. JSON sidecar schema (id, links, canvas positions, version metadata).
2. Vault directory layout and naming.
3. Sync conflict strategy: CRDT vs OT vs git-merge on Markdown.
4. P2P transport, encryption primitives, and key management.
5. Canvas record store format on disk (per-board vs per-item sidecars) and
   how boards reference note ids.
6. Publish pipeline: render target, site data format, deploy trigger.
7. Graph index: full rebuild vs incremental maintenance.
8. Versioned-writing model: git-backed layers vs sidecar version log.

Each becomes testable when its owning thread lands.
