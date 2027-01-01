# Aswattha — the north star

Rishi, 1 Jan 2027. Written down so it survives compaction and guide the work.

## The idea

Aswattha is not a note app. It is the tree of life for one person's mind:

- every thought (note) lives in a stream; relations are exact; concepts are branches;
- the same object also holds the inputs (videos, essays, books, images), the practice (exam questions, drills), the life (calendar, todos, goals, health, gym, water), the browser (a highly personalised Chromium brought inside the app), and the highlights (Readwise-like) — each a module that can be switched on or off in Settings;
- plugins (community, in the spirit of Obsidian) extend it later;
- "Aswattha" is the name of the ephemeral: *that which does not last till the next day* — a deliberate anti-hoarding, a symbol of constant personal and intellectual evolution.

Goal: an operating system for the polymath — not literally an OS, a system that turns doomscrolling into actual intellectual investment.

## 1. The language and the file format

Today the vault is Markdown + JSON sidecar + Loro documents. The offer is a native format
that says what the thinking system actually means, without caricaturing .md or .json.

Proposal — a line-oriented, human-readable text format (extension TBD, e.g. .aswa), with
memory safety from Rust and real-time interpretation (no compile step):

  # aswatha stream — "Progressive waves"
  @id 01MB...  @created 2026-12-29  @tags physics
  - claim: A progressive wave transfers energy, not matter.   |  a1  -> supports [[Kirchhoff in one page]]
    - question: Does the definition fit a two-mark question?    |  a2
      - answer: ...                                              |  a3
    - contrast(but): useful in the end?                          |  a4

One line = one thought. Indentation = the branch (depth is free and unbounded). A leading sigil
or keyword = the kind (claim, question, definition, evidence, quote, contrast, ...). Marks for
bold/italic/strike/underline stay inline. A trailing -> relation names its target and its exact type.
A short id per line (a1, a2 or the ULID tail) is what anchors, quotes and links point at.

Properties to design in:
- deterministic, round-trip parse and render (the file is the document, the in-memory doc is the same meaning);
- incremental parsing: the interpreter only re-parses the edited line and its neighbours, so typing is real-time;
- no escaping hell: inline marks delimited by the existing conventions, not JSON;
- the file is readable in a plain editor and in a terminal, git diffs are line diffs;
- a small schema in Rust (serde-free hand parser or a grammar) gives exhaustive, memory-safe types
  (the "typing feel" Rishi asked for: branch, kind, mark, relation, source).
- for an LLM: the structure itself says what each line IS (kind, branch, relation, source) — so a
  model can read the head of a stream, jump to exactly the line it needs, and know what the person
  knows, is learning, wrote, and is reading — a RAG-accessible system by construction, not by chunking.

## 2. The modules (each can be turned off in Settings)

Input
- YouTube: a curated map of high-quality channels → videos → transcripts → what it is about / what
  Rishi wants from it; search across the curated corpus.
- Essays (Medium, Substack): an in-app feed → open in a Source tab → read, refer, build on the author's ideas.
- Books + Readwise-style highlight surfacing (resurfacing old highlights).
- Reddit / X connectors; Cosmos / Pinterest for image reference and inspiration.
- A lifetime "input system" (in the shape of the Bradbury challenge, unnamed).
- Archives: the existing study-site and vault archives connected in.

Practice
- Exam questions as their own object type (not notes): practice, graded against mark schemes,
  spaced repetition; a question generator that makes questions from what is being learned to
  challenge what is known.

Life
- calendar, todos, goals, health stats, gym/workout, water — a "Tree of life" view.

Internet
- a built-in, personalised Chromium-based browser (BrowserOS / Chromium) with preconfigured
  extensions — the internet inside the app.

Platform
- module toggles; community plugins; CLI/API/MCP already designed for agents first.

## 3. Order of work (to propose, not to start without a go)

1. The format spec — design doc + grammar + parser + round-trip tests (Rust core), one stream
   proves it, the editor reads/writes it. No data loss: existing vaults import.
2. The module shell in Settings (on/off) + one input module (YouTube or essays) end to end.
3. The Source tab + Feed.
4. Questions object + practice engine.
5. Life module.
6. Browser.
7. Plugins.

## 4. What this means for what is already built

- Current vault (Markdown + sidecar + Loro) is the pilot of the idea; the new format replaces the
  projection, not the vault: the same notes, deeper meaning.
- The inference (kinds, flow), relations, concepts, quotes, reading analysis all stay and become
  first-class fields of the language.
