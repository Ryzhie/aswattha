# Aswattha

<p align="center">
  <img src="docs/assets/aswattha-poster.png" alt="Aswattha poster — an etched asvattha tree with its branches above and roots in foliage below, lettered ASWATTHA, ROOTS ABOVE · BRANCHES BELOW, A sacred tool for thinking" width="720">
</p>

**A local-first tree of life for one person's mind — streams of thought as plain Markdown, joined by
links, typed relations and concepts, and read, quoted and analysed on your own machine.**

Named for the ashvattha of the Bhagavad Gita — the tree rooted above, growing downward — and for
what the word says of itself: *that which does not last till the next day*. Aswattha treats thinking
as something that grows and is never hoarded. A sentence is a block you can branch from; a note is a
stream of those blocks; a concept is a cluster of notes that has earned its own branch; the vault is
a graph you can walk, search, read and publish from — and the direction it is growing in is the whole
of a mind.

## Why

Any one note is cheap. The problem is the tenth year: thousands of sentences, folders that meant
something when you made them, links that rot because re-reading is expensive. Aswattha is built for
that person. The vault is the possession — plain files on your disk that outlive the app. The tree
keeps growing — every link, relation and reading adds a branch rather than a pile. And everything is
local: the index, the semantic model, the reading analysis and the sync keys live on your machine,
with no account and no cloud in the loop.

## The tour, page by page

Eight screens, each one a surface you will live in. Night theme, 1440 × 900, the real app.

### 1. Home — the vault's pulse at a glance

![Aswattha Home: Today with a scratchpad, the note you left off at, an idea to tend, and the vault pulse card](docs/assets/screens/home.png)

**Today** is the first thing the app opens. The scratchpad at the top takes a thought with no filing
and no ceremony; **Pick up where you left off** reopens the note you were last in; **One idea to tend**
offers a stream that wants another five minutes. The **Vault pulse** on the right is the honest
ledger: notes, links and regions, notes over the last twelve weeks, words written, versions saved,
days in a row — every figure is live, and **Explore →** takes you to the graph behind it.

### 2. The stream — where a thought is written

![The stream editor on the note spec.ma: title, state, tags, the stream in serif type with live links, and the rail showing links in, links out and connections](docs/assets/screens/stream.png)

Every note is a **stream of thought**. A block is usually a sentence — a paragraph, a heading, a code
block or an embed is a block too — and each block has a kind: a claim, a question, a definition, an
evidence quote, a contrast, a step, a branch, each reading in the form it deserves. Links like [[Rebuilding the planner]] stay live as you type, the header holds the
stream's state (quick note → developing → permanent) and tags, and **Tab** branches a block into the
deeper thought that follows from it. The rail beside the stream is the rest of its story: links in,
links out, typed connections, and the local graph of neighbours. **Stream · History · Develop · Read**
switches the same note between writing, its version history with diffs, deeper work, and a clean read.

### 3. Explore — the Canopy, the graph and the branches

![Explore, the Canopy: a WebGL graph of 33 notes and 67 bonds, its branches, its concepts, and an ask-your-graph bar](docs/assets/screens/explore.png)

**Explore** is the Canopy — the tree the vault grows into. Sources sit at the roots, the trunk is what
was thought through, branches are the subject clusters, and outputs are leaves. The graph is live:
33 notes, 67 bonds. The left column counts what the vault holds: **Concepts** (clusters of tightly
connected notes that stand as their own branch — created in one tap when one forms), **Sources**,
**Outputs**, and the **Branches** by folder. The bar at the top is **Ask your graph** — put a question
in plain words (*"Streams nothing links to"*, *"What joins my regions?"*) or type `/` to search every
note. The strip at the bottom is the vault's timeline: drag it back to see the tree as it stood on any
day.

### 4. Folder index — a branch opened as its own page

![Folder index for 01 SPECS: counts of notes, links in, links out, a tree of notes with index ids and in/out link counts](docs/assets/screens/folder-index.png)

A folder in the sidebar opens as a **branch index** rather than a filter. This one is `01 SPECS`:
nine notes, fourteen links among them, one link leading out. Each row carries the note's structure
(depth, kind), its **index id**, and how many links run in and out; **Tree** and **Table** switch the
same set between the shape of the argument and a sortable list. Folders are welcome here, but they
are an index of a region, not the organisation of the vault — the graph does the connecting.

### 5. The library and the reader — books as real pages

![The PDF page viewer on Thinking, Fast and Slow: real pages with a thumbnail rail, page and zoom controls, a pen stroke, a highlighter wash, a highlighted sentence and a pinned note, with every annotation listed in the rail](docs/assets/screens/reader.png)

**Library** holds books and papers as they come — EPUB and PDF, with covers, metadata, status,
progress, sets and highlights. Opening a book gives the **reader**. An EPUB reflows chapter by
chapter as a real page; a PDF is shown as its own pages — rasterised page by page, one continuous
scroll, a thumbnail rail, a page number and total, and fit-width / 100% / zoom in-out. The page's
text layer stays selectable, so a selection still maps to the quoted source. Select a sentence for a
highlight colour, draw with the pen or the highlighter, pin a note to the page, or drag a
**snapshot** rectangle to crop part of a page, copy it, or send it to a board as an image card that
links back to the page it came from. Every annotation persists per book page in page coordinates, is
listed in the rail beside the page, and can be starred, deleted or **quoted into a stream**. A
quote keeps the borrowed passage and your own synthesis apart — the quote is the quote, with its
source locator, and the thought you take from it is yours.

### 6. How it reads — writing analysis, local and ungraded

![The Voice surface: your words against the flat average chart, what works and what drags, and each stream's verdict and rhythm](docs/assets/screens/how-it-reads.png)

**How it reads** is the second way to read a stream. The **Voice** surface rolls up every stream in
the vault: words counted into frequency bands against a flat average curve (the *"AI-average"*
middle), **Distinctive / Even / Flat**, rhythm, repeats, passive turns, and a **What works and what
drags** list that names the exact phrase to look at. Each stream gets its own verdict and rhythm
sparkline, and the same analysis opens for a single stream from its menu (⋮ → *How it reads*), where
clicking a line scrolls the stream to the block. Nothing leaves the device, nothing is graded, and no
score is invented: every readout points at a line you can go and read.

### 7. The board — an edgeless canvas

![A board on an infinite dot grid: note cards, a text card, typed connectors between them, sky ink strokes, and the docked ink palette with its hues, brush name and nib sizes](docs/assets/screens/board.png)

**Board** is an edgeless canvas that is a vault document like any stream — it stays, it syncs, and it
opens in a tab. Note cards are live links to the streams themselves; text cards, images, links and
clips sit beside them; connectors carry a typed relation (supports, expands, contradicts, question,
example, implements);
ink has real brushes, a highlighter and an eraser, with the hues, brush name and nib docked at the
bottom of the canvas — one click away — and the eraser clears a whole stroke or just the part it
touches. Frames hold a group, the camera pans and zooms to
fit, and the whole thing is stored as plain JSON over the same CRDT store as the notes.

### 8. Settings — what stays on your machine

![Settings, Semantic engine: the installed local model all-MiniLM-L6-v2, 33 of 33 streams embedded, and the optional cloud tier shown as leaving your machine](docs/assets/screens/settings.png)

**Settings → Semantic** is the local engine in plain sentences: a 23 MB model, `all-MiniLM-L6-v2`
(int8), reads your streams **on this machine** so search can find by meaning rather than exact words.
Installed, 33 of 33 streams embedded, 384-dim vectors on this machine. Beside it, one-tap suggested
tags, and a slider for how much meaning counts in the Gardener's bonds. The optional Gemini tier is
labelled for what it is — *leaves your machine* — and is off by default. The **At a glance** page
states the rest in the same plain voice: where the vault is, whether GitHub is connected, whether a
publish token exists, and *AI is off — every surface works without it*. Night is Onyx true black or
Ink charcoal; day is warm paper. **Appearance** keeps the window's own glass: a **Window
transparency** slider (0–30%, off by default, with a live preview) turns the whole window translucent
over a blurred desktop wallpaper while every text rank keeps its contrast floor.

## The modules

Four parts of Aswattha sit behind their own switches in **Settings → Modules**. Switch one on and
it takes its place in the rail and opens its own screen; switch it off and it leaves no trace.
Everything else in the vault works the same either way. Input and Practice start on; Life and
Internet start off. Night theme, 1440 × 900, the real app.

### Settings → Modules

![Settings → Modules: the Input card switched on, its YouTube channels and essay feeds listed, what works today in plain words, and the start of the Practice card below](docs/assets/screens/modules.png)

Each module has one card: its glyph, a one-line purpose, a switch, what works today in plain words,
and what it will hold when the rest lands.

### Input — videos, essays, books, threads

![The Input surface on YouTube: the source tabs YouTube, Essays, Books and Reddit, the channel filter, and a feed of videos with what you want from each](docs/assets/screens/input.png)

The page title is the source switch — **YouTube**, **Essays**, **Books**, **Reddit** — and it
remembers the one you were last in. **YouTube** keeps your reference channels and their recent
videos as a feed you can search, filter by channel and sort by date; a video's page caches its
transcript in the vault, holds the one line for what you want from it, and quotes any passage into
a stream with a timestamped locator. **Essays** follows Substack, Medium and RSS and reads an essay
on paper with a line for what you want from it. **Books** holds your reading list and its
highlights, with older ones brought back on a daily Resurface card. **Reddit** shows your
subreddits' top posts of the week with a saved shelf beside them. Each opens in the same reader:
quote a passage into a stream, or keep the line.

### Practice — questions, one at a time

![A practice run: the question "Why does an integral give the area under a curve?", its answer revealed, and the three grades — Got it, Partly, Missed](docs/assets/screens/practice.png)

Questions are their own kind of object — prompt, optional answer and mark scheme, topic, source,
every attempt with its grade and seconds. A run shows one question at a time: read it, say the
answer, reveal, then mark yourself honestly — Got it, Partly or Missed. A pass walks the intervals
1, 3, 7, 16, 35, 75 days; partly halves it; a miss makes it due again now. Add a question by hand,
or make them from what you are learning — a stream, a folder or a concept's notes — and take the
ones worth keeping. Beside it: returns, blind recall, collisions, which arrow, and the record of
attempts.

### Life — one capture line, and the week around it

![The Life surface: the capture line at the top, the Sunday reset, Today with the dentist and a todo, water and pages counters, the week's calendar, health and gym minutes, money and goals](docs/assets/screens/life.png)

Type a line the way you would say it — *dentist friday 3pm*, *groceries $42*, *drank 2 glasses of
water*, *gym 45min* — and a deterministic local parser files it into Today, the week, todos, money,
water and pages, habits, gym minutes or goals, showing what it parsed with a one-tap fix. Habits
have a quiet seven-day dot row where a single miss is covered, never red. Beside it sit the Sunday
reset (three questions, one Weekly review note written into the stream) and a vision board of what
you want with photos and a next step. A **Tree of life** tab shows each area as one branch with the
week's plain line of truth — no scores, no red.

### Internet — the page on paper

![The Internet reader: an address bar with a Wikipedia address, the article set on a paper page with Keep and Open in browser, and the saved shelf beside it](docs/assets/screens/internet.png)

Switch the **Internet** module on and a globe joins the rail. Type an address and the page is
fetched on your own machine, stripped to readable text and set clean on a paper page, with Open in
browser one click away. Words become a DuckDuckGo search whose results open in the same surface;
back, forward and reload work across pages. Any page can be kept on the shelf with one line for
what you want from it, stored in `.aswattha/input/web.json` inside the vault. No account, no API
key, no telemetry; failures show as one plain line. A full embedded browser is still to come.

### Plugins — plain commands in the palette

![Settings → Modules → Plugins: the example plugin "Reading notes" switched on, with its version, description, and the three commands it adds to Ctrl+K](docs/assets/screens/plugins.png)

A plugin is a folder in `.aswattha/plugins/<id>/plugin.json` listing plain commands — a seeded note,
a line to insert into your stream, or a URL — and each switched-on plugin's commands join the
Ctrl+K palette under its name. **Settings → Modules → Plugins** lists installed plugins, opens the
folder, and writes a working example plugin; there is no scripting engine and nothing runs from a
plugin folder. The schema is in [docs/plugins.md](docs/plugins.md).

## Where it is going

Aswattha is becoming the tree of life for one person's mind — not a note app, an operating system
for a polymath: a system that turns doomscrolling into actual intellectual investment. The four
modules are here in their first form; what each still holds ahead:

| Module | Still to come |
| --- | --- |
| **Input** | Cosmos and Pinterest for image reference; the study-site and old-vault archives connected in; the input system — a lifetime of what you take in. X is not here — its API is paid. |
| **Practice** | Questions graded against real mark schemes, and a question generator sharpened to challenge what is already known. |
| **Life** | Health — mood, sleep, how you feel — and calendar and health sync. |
| **Internet** | A full embedded browser — pages as they really look, in their own tab — with the extensions you choose. |

### The `.asw` format

Today the vault is Markdown + JSON sidecar + Loro documents. The native format being built for the
thinking system is **`.asw`** — a line-oriented, human-readable stream language where what a line
*is* is part of the file:

```text
@id 01KXQ3V8M2
@title Progressive waves
@created 2027-01-01
@tags physics, waves

# one wave, thought out line by line
claim: A **progressive wave** transfers *energy*, not matter. | a1 -> supports [[Kirchhoff in one page]]
  question: Does this definition fit a two-mark question? | a2
    answer: Yes, if it names the medium and the direction. | a3
  evidence: A rope moves up and down; there is no net drift. | a4
  contrast(but): Useful in the end? | a5 -> contrasts-with [[Standing waves]]
definition: A wave is a disturbance that travels through a medium. | a6
  example: Ripples on a pond. | a7 -> example-of [[Progressive waves]]
quote: "Energy is transferred without matter being transferred." | a8 -> quotes-from [[A Level Physics, ch. 4]]
```

One line is one thought. Two spaces of indentation are one level of branch (depth is free). A
leading keyword is the kind. Inline marks stay inline. A short `| id` names the line so anchors,
quotes and links can point at it, and a trailing `-> relation [[target]]` says exactly what it
relates to. The file is the document: deterministic round-trip parse and render, line diffs in git,
readable in a plain editor, and structured so a model can read the head of a stream, jump to the
line it needs, and know what each line is.

The crate lives in its own repository: **[Ryzhie/asw](https://github.com/Ryzhie/asw)** (`asw`). The
full vision, written down by Rishi on 1 January 2027, is in
[docs/north-star.md](docs/north-star.md) — note that its `.aswa` placeholder extension has since
settled on `.asw`.

The app consumes the `asw` crate as a dependency: a note projects to a stream and reads back (the
mapping is in [docs/asw-format.md](docs/asw-format.md)). `aswattha export-asw <note|vault> [out]`,
or Settings → Vault → Export .asw, writes the `.asw` files; `aswattha import file.asw` reads one
back. The Markdown/Loro store is unchanged — this is the seam, not a migration.

## What it does today

Everything in this list is shipped in v0.3.15 and on `main`.

- **Streams of thought** — sentence blocks with kinds (claim, question, definition, evidence, contrast,
  fleeting, aside, step, branch, heading), inline marks, branch with Tab, transclusion
  (`![[note#heading]]`), fold and unfold.
- **Exact relations** — plain wikilinks plus typed relations with a verb; both directions show in the
  rail and as labelled edges in the graph. The editor infers a relation or a flow between blocks from
  the sentence itself (opposes, questions, supports, defines, answers, or simply *led to*); an
  inference is a one-tap chip you can overrule, never a required form.
- **Concepts** — deterministic clustering of closely interconnected notes; a concept stands as its own
  branch in the Canopy and can be created in one tap from a suggestion.
- **Quote guard** — text typed into a stream that repeats a passage held in your sources (an 8-word
  n-gram run or longer) is spotted and offered as a quote instead; quote and synthesis are stored
  separately, and a quote carries its source locator.
- **Practice — questions** — questions as their own kind of object (prompt, optional answer and
  mark scheme, topic, source, difficulty, every attempt with its grade and seconds) stored in the
  vault at `.aswattha/practice/questions.json`. The Practice screen opens on *Today*: what is due,
  a one-line way to add a question, a practice run one at a time (prompt → reveal answer →
  Got it / Partly / Missed → next due) with a streak and progress, and a local deterministic
  generator that turns what you are learning (a stream, a folder or a concept's notes) into 1–5
  questions per note — definitions become define/apply prompts, claims become why/explain prompts,
  questions stay questions — which you accept (linked back to the note) or dismiss. A pass walks
  the intervals 1, 3, 7, 16, 35, 75 days; partly halves it; a miss makes it due again now.
- **Input — YouTube** — keep a list of reference channels; their recent videos land as a feed you
  can search, filter by channel and sort by date. Each video's page caches its auto-caption
  transcript in the vault once, holds the one line for what you want from it, marks watched, and
  quotes any passage straight into a stream as a quote with a timestamped locator chip. Modules
  switch on and off in Settings → Modules.
- **Input — Essays** — follow Substack publications, Medium authors and tags, or any RSS feed (paste a
  link, an @handle, `tag: …` or an address in Settings → Modules → Input). Their essays land in the
  Input surface's Essays tab — search, filter by source, sort by date, with a read mark and one line
  for what you want from it. An essay opens in a reader: the text on a paper page with reading
  progress, select a passage and Quote it into a stream (the locator chip carries the author and the
  title and lands back on the essay), and a Build on this field keeps your own synthesis — which
  rides with the quote. Everything is kept in the vault, local, no API keys.
- **Input — Books** — your reading list and the lines worth keeping from it. Add a book by title
  and author, mark it reading or finished, and keep its pages read. Attach a highlight — a typed
  quote with an optional page and an optional one-line thought — and a daily **Resurface** card
  brings back 1–3 older highlights along a deterministic spaced schedule (1, 3, 7, 16, 35, 75, 160
  days; no AI, no network): *Write from this* seeds a new stream with the quote and your thought,
  *Keep in mind* snoozes it one step out, *Let it go* archives it. A missed day costs nothing. The
  same line shows as a quiet callout on Today. Kept per vault in `.aswattha/books.json`. No ISBN or
  cover lookup yet.
- **Input — Reddit** — add the subreddits you read (r/askphilosophy, r/stoicism — type them in,
  anywhere in the Input surface's Reddit tab) and their top posts of the week land as a feed you
  can search and filter: title, subreddit, score, comments and age, with a read mark and a
  saved shelf beside it. A post opens on a paper page as the same reader the Essays and Internet
  tabs use — its own text on the page, the thread a click away, the link post's piece one click
  out — with one line for what you want from it. Press Save and it sits on the shelf with that
  line, kept in the vault at `.aswattha/input/reddit.json`; delete it there like the essays tab.
  Reddit's public listing JSON is read with a plain descriptive User-Agent: no login, no API
  key, no telemetry, and a refusal (rate limit, blocked, offline) is one plain line. **X is not
  here** — its API is paid; the plan line says so.
- **Life** — one capture line at the top of the Life surface: type it the way you would say it
  ("dentist friday 3pm", "groceries $42", "drank 2 glasses of water", "read 10 pages",
  "gym tomorrow 7am", "gym 45min", "habit: read 20min", "todo: renew passport") and a
  deterministic local parser files it into the right list — calendar event, todo, money entry,
  water count, pages read, goal, workout, or today's habit — showing what it parsed with a one-tap
  fix. Around it: Today (what's due), the coming week, todos to add and tick, habits with a quiet
  seven-day dot row (tap a dot to toggle that day; every seven days shown earns one day off, so a
  single miss never turns red), health & gym (add a workout, this week's minutes as a simple bar
  strip, a weight entry), money with this week's total, water & pages counters, and goals with a
  next step. A **Tree of life** view sits beside it: calendar, todos, money, water, pages, habits,
  workouts and goals as branches, each with this week's plain line of truth — no scores, no red.
  Kept per vault in `.aswattha/life.json`. No calendar sync or health APIs yet. Modules switch on
  and off in Settings → Modules.
- **The Sunday reset** — a guided three-step close inside Life: What went well, What can wait,
  What's next — one short answer each, with a quiet Skip at any step. On finish it writes one
  stream note, **Weekly review — 2 Jan**, with the answers as blocks and the `review` tag, and
  shows a short summary card with a way into the note. A quiet line on the surface points at the
  last one. No timer, no score, no streak — miss a week and nothing breaks.
- **The vision board** — a grid of cards in Life: a title, an optional photo and a one-line next
  step that is editable in place. Add or remove cards; a chosen photo is copied into the vault's
  `.aswattha/vision/` so the vault stays self-contained, and a card without one shows a quiet
  placeholder tile. Cards live in `.aswattha/vision.json`. Local only — no AI, no network.- **Internet** — switch it on in Settings → Modules and it takes its place in the rail. The address
  bar reads a web page on paper: fetched over the machine's own connection in Rust, stripped to
  readable text and set clean on a paper page with an Open in browser button. Words become a
  DuckDuckGo search — result rows you can open straight in the surface — and back, forward and
  reload work across pages and searches. Any page can be kept on the shelf: title, domain, one
  line for what you want from it, open or remove, stored in `.aswattha/input/web.json` inside the
  vault. No account, no API key, no telemetry; failures show as one plain line. A full embedded
  browser is not here yet.
- **Smart paste** — a pasted passage breaks into its component blocks (sentences, lists, headings,
  quotes) with inferred kinds and flow edges; `Ctrl+Z` restores the paste in one step, and
  *Paste as one note* keeps the blob whole if that is what you wanted.
- **Versioned writing** — every block keeps its history; whole-note versions, diffs and restores;
  history records moments (occasions) rather than keystrokes.
- **Reading** — EPUB/PDF library with covers, metadata, status and progress; book reader with
  highlights and quote-into-stream; source reader with real formats (PDF pages, EPUB, image plates,
  audio transcripts) and anchored annotations.
- **Shelf Spin** — photograph a bookshelf: local OCR reads the spines, matches them to the library and a built-in catalogue, files what you keep as books (source: shelf), spins a wheel to one, and gives five minutes with a prompt drawn from that book's own highlights (or its title) that saves as a quote note citing the book.
- **Field sheets** — print a sheet laid out in the same syntax you type, write on it, photograph it:
  Aswattha runs OCR and a preview → verdict → commit flow, so nothing reaches a note unaccepted.
- **Lexicon** — word links collected from your own writing, an offline etymology (867 curated words,
  609 roots, 126 affixes), frequency bands from a 10k word list, in-text highlighting of the rare
  words worth learning, and a 2D word map.
- **How it reads** — writing analysis across the vault and per stream: lexical variety (MTLD),
  sentence rhythm, repeats and fillers, passive turns, stream mix, and your word distribution against
  the flat average.
- **Boards** — the edgeless canvas: note/text/image/link/thought cards, frames, typed connectors, ink
  with brushes, a highlighter and an eraser (whole stroke or partial), a docked palette of palette-B
  hues and nib sizes, ink undo/redo, marquee select on ink, and a guarded clear-all. Stored as a
  vault document; projected to `boards/<id>.json`.
- **Publishing** — one-way push of selected notes to the garden API with a NEW / CHANGED / UNCHANGED /
  REMOVED diff and linked notes opt-in; the vault stays the source of truth. Default visibility
  unlisted.
- **Sync** — a GitHub bridge (readable Markdown + encrypted CRDT) as the durable base, and encrypted
  peer-to-peer sync on top (`iroh` transport, age envelopes, device keys in Settings → Keys).
- **Command line** — the `aswattha` binary over the same core: notes, blocks, history, marks, embeds,
  search, graph, gardener, archive export/import, `--json` on data commands.
- **In-app updates** — the app notices a newer GitHub release and updates the Linux AppImage beside the
  running one, verifying the published SHA-256 before it swaps anything. On Windows it says the update
  is manual and links the release instead.
- **A local semantic engine** — in-process `all-MiniLM-L6-v2` (int8 ONNX, 384-dim), with hybrid
  search blending FTS5 and cosine, plus tag suggestions from clusters. No key; works offline.
- **Gardener** — local, deterministic analysis of the vault: parsing, bonds and clusters, echo
  (your own repeated phrases), growth over time, and a timestamped vault-at-date view.

## How it is built

| Layer | What it is |
| --- | --- |
| `aswattha-core` | The one crate that touches vault files: Loro CRDT note documents, sentence-block tree, projector to Markdown, SQLite FTS5 + graph index, versions and diffs, semantic vectors, concepts, gardener, library, voice and quotes. |
| `aswattha-cli` | The `aswattha` binary over the same core operations. |
| `aswattha-sync` | GitHub bridge and encrypted P2P sync (iroh transport, age envelopes). |
| `aswattha-publish` | One-way publish client for the garden API with diff and content hashing. |
| `aswattha-app` | The app service layer: home, boards, books, library, capture, flow, lexicon, practice, publish, settings, sync, thoughts, voice, updates. |
| `aswattha-api`, `aswattha-mcp` | Reserved crates for a local HTTP API and an MCP server; still stubs (see [Status](#status)). |
| Desktop shell | Tauri 2 (2.11.5) + React 19 + TypeScript + Vite 7 + CodeMirror 6; a purpose-built WebGL2 renderer for the graph and the board. |
| Storage | Each note is a Loro document (the source of truth), projected deterministically to plain Markdown + a JSON sidecar. Derived state — the SQLite index, vectors, bonds — is rebuildable and never synced. |
| Semantic model | `all-MiniLM-L6-v2`, int8 quantised ONNX, run in-process with `ort` + `tokenizers`; 23 MB, downloaded on first consent. |
| Packaging | A portable x86_64 AppImage built on Ubuntu 24.04 (WebKitGTK 4.1 and GTK 3 bundled), x86_64 Windows installers (NSIS `.exe` and WiX `.msi`) built on `windows-latest`, and an Arch Linux source package. |

## Install

### AppImage (x86_64 Linux)

Download the latest AppImage from [Releases](https://github.com/Ryzhie/aswattha/releases):

```sh
mkdir -p ~/Applications
curl -L -o ~/Applications/Aswattha.AppImage \
  https://github.com/Ryzhie/aswattha/releases/download/v0.3.15/aswattha-0.3.15-x86_64.AppImage
chmod +x ~/Applications/Aswattha.AppImage
~/Applications/Aswattha.AppImage
```

The URL above is for the current release, v0.3.15; each release also publishes a `.sha256`. Needs FUSE, or
run with `--appimage-extract-and-run`.

### Windows (x86_64)

Every release from v0.3.9 on ships two Windows installers beside the AppImage, built by the release
workflow on `windows-latest`:

- `aswattha-<version>-x64-setup.exe` — NSIS installer, installs for the current user (no admin prompt)
- `aswattha-<version>-x64.msi` — WiX MSI package

Download either from [Releases](https://github.com/Ryzhie/aswattha/releases) and run it; each ships a
`.sha256` beside it. WebView2 is needed (already present on Windows 11; the installer fetches it if
missing). In-app updates are manual on Windows for now: the app still tells you a newer release exists
and links its release page, and you install the new version by hand — the Linux AppImage is the one
platform that replaces itself in place.

### Arch Linux (from source)

```sh
git clone https://github.com/Ryzhie/aswattha.git
cd aswattha/packaging/arch
makepkg -si
```

Installs `aswattha-desktop`, the desktop entry and the icons. Runtime dependencies (WebKitGTK 4.1, GTK
3, libsoup3 and friends) come in via pacman.

### First run

Aswattha opens on Welcome, where you pick or create a vault — or set `ASWATTHA_VAULT=/path/to/vault`
before launching. Settings live in `~/.config/me.ryzhe.aswattha/settings.json`. The semantic model is
a one-click, 23 MB download under Settings → Semantic; with no model, search stays lexical and every
other surface works unchanged.

## Docs

| Document | What it covers |
| --- | --- |
| [docs/north-star.md](docs/north-star.md) | The north star: the tree of life for a polymath, the modules, the `.asw` format — direction, not shipped. |
| [docs/vision.md](docs/vision.md) | The tree, the principles, what Aswattha is for. |
| [docs/thought-stream.md](docs/thought-stream.md) | The sentence-block tree, kinds, branches, marks, embeds, transclusion. |
| [docs/concepts.md](docs/concepts.md) | How a concept is detected, scored and made a branch. |
| [docs/semantic.md](docs/semantic.md) | The local semantic engine: model, store, hybrid search, tag clusters. |
| [docs/writing-analysis.md](docs/writing-analysis.md) | *How it reads*: every measure and where it lives. |
| [docs/gardener.md](docs/gardener.md) | Parser, bonds, echo, growth and the vault archive. |
| [docs/field-sheets.md](docs/field-sheets.md) | Paper capture: the sheet, OCR, preview → verdict → commit. |
| [docs/lexicon-etymology.md](docs/lexicon-etymology.md) · [docs/lexicon-frequency.md](docs/lexicon-frequency.md) | The offline lexicon datasets and bands. |
| [docs/architecture.md](docs/architecture.md) · [docs/decisions.md](docs/decisions.md) | The core's shape, storage and identity, and the numbered decisions behind it. (Parts were written early and lag the code; the README and the app are current.) |

## Credits

- **Type** — Basteleur (display), Source Serif 4 (reading and writing), Archivo (interface), JetBrains
  Mono (instruments). All under the SIL Open Font License 1.1; licence files ship in
  [`apps/desktop/src/assets/fonts/`](apps/desktop/src/assets/fonts).
- **Semantic model** — `all-MiniLM-L6-v2` (Apache 2.0), int8 ONNX converted by
  [Xenova](https://huggingface.co/Xenova/all-MiniLM-L6-v2), fetched from Hugging Face on consent.
- **Word frequency** — the `google-10000-english` list derived from the Google Web Trillion Word
  Corpus n-grams (CC BY 3.0), via Peter Norvig; redistributed here as a derived word-rank list in
  `data/word_frequency_10k.txt`.
- **Etymology** — an original compilation of standard reference facts (MIT OR Apache-2.0),
  `data/etymology.json`.
- **Code** — MIT. See [LICENSE](LICENSE).

## Status

**v0.3.15** (January 2027) — a working, single-user desktop app (x86_64 Linux AppImage, Arch source
package, and x86_64 Windows installers), built in the open as it grows. Streams, relations,
concepts, the Canopy, boards, library and reader, How it reads, the four modules and plugins,
publishing, sync, the CLI and in-app updates are shipped and exercised. The `aswattha-api` and
`aswattha-mcp` crates exist but are stubs; the app is Linux-first; and some documents under
[docs/](docs) were written per wave and lag the code in places. The `.asw` format and the
still-to-come parts of the modules in [Where it is going](#where-it-is-going) are the direction, not
shipped. Expect rough edges — the README and the app are the current reference.
