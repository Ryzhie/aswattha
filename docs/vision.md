# Vision

Aswattha is a local-first personal thinking system for Rishi Patel, written in
Rust: an Obsidian-class vault app and then some — notes, a knowledge graph, an
edgeless canvas, guided flows, versioned writing, sync, and publishing to the
web as a first-class act rather than an afterthought.

## The tree

The name is the ashvattha of the Bhagavad Gita — the tree rooted above,
growing downward. Aswattha turns that into a working metaphor for thinking:

```mermaid
graph TD
    R["Roots — curated inputs"] --> T["Trunk — processing: notes, graph, canvas, flows"]
    T --> C["Crown — leaves and fruit: published work"]
```

- **Roots** are what you deliberately take in.
- **Trunk** is where input becomes understanding: plain Markdown notes, the
  graph that connects them, the canvas where they are arranged, the flows
  that guide work.
- **Leaves and fruit** are what you give back out: versioned writing,
  published pages, produced work.

## Principles

- **Local-first.** The vault is plain files on disk. Each note's Loro CRDT
  document is the source of truth and the Markdown file + JSON sidecar are its
  deterministic projection, so external editors stay first-class. No cloud
  service is required for any core act.
- **One core, many surfaces.** A single Rust core serves the app, a CLI, a
  local HTTP API, and an MCP server for AI agents.
- **Publishing is part of thinking.** Selected notes and writing publish to
  the study site in one motion, straight from the vault.
- **Sync without surrender.** GitHub sync is the base layer; encrypted
  peer-to-peer sync layers on top of it. The vault never depends on a cloud
  to be usable.
- **One design language.** Dark-first, additive glow, glass, one easing:
  `cubic-bezier(.22, 1, .36, 1)`.

## First slice

1. Notes — Markdown + JSON sidecar
2. Knowledge graph — links, backlinks, visual graph
3. Edgeless canvas — notes as first-class documents on the board
4. Guided flows — ZettelFlow-style capture, drill, review
5. Versioned writing — Variorum-style layered versions
6. Publishing — straight to the study site
7. Sync — GitHub base layer + encrypted P2P above it

## Deferred, but designed for

Lexicon, book/video library, moodboards (a mode of the canvas engine, not a
second system), essay refinement, and AI agent surfaces beyond the CLI, local
HTTP API, and MCP server that ship with the first slice.
