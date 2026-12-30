# The thought-stream model (W11)

Rishi's model: *"each sentence is a block, words and things form ideas, there
is tokenisation in the way things are stored … when there are different chunks,
you can then go deeper into one stream of thought … branching deeper into the
main idea."*

This document is the working spec for the sentence-block tree, inline marks,
tokenisation, block embeds / transclusion, and the shared reference resolver
implemented in `aswattha-core` and surfaced by `aswattha-cli`.

## 1. The sentence-block tree

Every note is a tree of blocks. A block is usually one sentence (it can be any
single Markdown block: a paragraph, heading, code fence, list, embed).

- **Stable identity**: each block has a `blk_<ULID>` id minted once and kept
  across edits, moves, renames, and Markdown re-imports. Embed anchors and
  Variorum history hang off this id.
- **Parent / children**: `BlockMeta.parent: Option<block id>`. Roots have
  `parent: null`. Any block can branch into child blocks (the indented stream
  going deeper).
- **Kinds (framework §11)**: every block has a `kind: BlockKind` — `plain`,
  `branch`, `branch_span`, `question`, `claim`, `definition`, `evidence`,
  `contrast`, `fleeting`, `aside`, `step`, `heading` — with a leading sigil
  (`> `, `>> `, `? `, `! `, `= `, `+ `, `/ `, `~ `, `\ `, `1. `…`9. `, `# `)
  or none for plain. `step` carries `step: Option<u8>` (1–9). Heading blocks
  keep their literal `# Heading` text (ATX levels 1–6).
- **Branch anchors (framework §2.2, §11)**: a child block records
  `branch_of: Option<BranchAnchor>`:

  ```text
  BranchAnchor {
    anchor_id,          // "anc_<ULID>" minted once
    block_id,           // parent block the branch attaches to
    span_id?,           // "spn_<ULID>" when the branch targets a span
    start?, end?,       // byte range inside the parent text (grain/shoot)
    tier,               // grain (word) | shoot (phrase) | block
  }
  ```

  `branch_block` produces a block-tier anchor; `branch_span(note, parent,
  start, end, tier, text)` produces a grain- or shoot-tier anchor on a byte
  range inside the parent block. The parent also gets a typed `branch` edge
  (`EdgeKind::Branch`) to the child in the note document.
- **Fractional sibling order**: `BlockMeta.order_key` is a base-62 fractional
  key (`fractional::key_between(prev, next)`); siblings sort by `order_key`.
  Keys stay strictly ordered under repeated insertion in the same gap.
- **Flat order invariant**: the note's existing `order` list stays the
  depth-first pre-order traversal of the tree. Everything built on `order`
  (projector, history, note moments, diff, publish) keeps working unchanged.
  Legacy operations (`insert`, `move`, `split`, `merge`, `delete`) keep the
  tree consistent: `insert` inherits the parent of the block at its position,
  `delete` re-parents children to the deleted block's parent, `split`/`merge`
  keep children attached, and sibling keys are re-seeded from flat order after
  any flat reorder.
- **Variorum compatibility**: takes, moments, note moments, restore, and
  history are unchanged. Parent links, kinds, steps, and branch anchors live in
  `BlockMeta` (block metadata, not take text) so editing, restoring a take
  moment, or restoring a whole-note version never loses tree structure.
  Branch/indent/outdent/split-sentences/kind changes capture automatic note
  moments like other structural acts.
- **Fold is view state, not content**: `Vault::fold(note, block, bool)` writes
  `<state-dir>/view_state.json` (derived state, never synced, never in the
  Loro document or Markdown). Folding changes no doc bytes, projection, or
  moments; `BlockTreeView` reports `folded` flags and `folded` ids.
- **Cycle safety**: a block whose parent chain loops or points at an unplaced
  block is treated as a root; depth computation and tree building are
  cycle-safe.

### Operations

| Operation | Effect |
| --- | --- |
| `tree(note)` | `BlockTreeView { note_id, title, roots: [BlockTreeNode], folded }`; each node has `block: BlockView`, `folded`, `children`. |
| `branch_block(note, parent, text)` | Create a `branch` child under `parent` (appended after its last child) with a block-tier `branch_of` anchor and a `branch` edge; capture a note moment. |
| `branch_span(note, parent, start, end, tier, text)` | Create a `branch_span` child anchored to a grain (word) or shoot (phrase) byte range inside `parent`; capture a note moment. |
| `set_kind(note, block, kind)` | Switch a block's kind/sigil (heading is derived from `# ` text; branch kinds require a parent); capture a note moment. |
| `indent_block(note, block)` | Re-parent the block under its previous sibling (adds/updates its `branch_of` block anchor). |
| `outdent_block(note, block)` | Make the block the next sibling of its parent (error if already a root); branch-only kinds become plain at root so the sigil cannot re-attach. |
| `split_sentences(note, block)` | Split the chosen text into sentences; the first sentence keeps the block id, the rest become following siblings with the same parent and kind. |
| `insert_block(note, index, text)` | Insert a block at flat position `index`, inheriting the parent of the block there. |
| `move_block(note, block, index)` | Legacy flat reorder (sibling keys re-seeded). |
| `delete_block(note, block)` | Unplace the block; its children move up to its parent. |
| `split_block` / `merge_blocks` | Character split / adjacent merge, tree-aware. |
| `fold(note, block, bool)` / `folded_blocks(note)` | View-only fold state. |
| `edit_block(note, block, text)` | Replace chosen text (single-block validated; re-tokenises and re-marks; heading text promotes/demotes heading kind). |

`BlockView` carries `id`, `position`, `take_id`, `text`, `takes`,
`moment_count`, `updated_at`, plus `parent`, `depth`, `order_key`, `kind`,
`step`, and `branch_of`.

## 2. Markdown projection (round-trip)

The Loro document is the source of truth; the Markdown file is a deterministic
projection and re-imports byte-identically.

- **Sigil + 2-space indentation (framework §11)**: a block at depth `d`
  prefixes every line with `2 * d` spaces, then its kind's sigil plus a space
  (`> ` branch, `>> ` branch-span, `? ` question, `! ` claim, `= ` definition,
  `+ ` evidence, `/ ` contrast, `~ ` fleeting, `\ ` aside, `1. `…`9. ` step,
  `# ` heading); plain blocks have no sigil. Roots are separated by blank
  lines; a sigil line also starts a new block without needing a blank line.

  ```markdown
  ? abstraction is the way of removing the unnecessary details from a topic

    > this is something that i am thinking

      ~ oh this is better

  ! another root
  ```

- **Escaping**: a plain block whose text literally starts with a sigil pattern
  or `# ` is escaped with a leading `\` (`\? literal question`), and
  `parse_outline` restores the literal text as a `plain` block. Continuation
  lines of a multi-line block are indented only (blank continuation lines stay
  empty); fenced code blocks keep their content verbatim and are not split on
  blank lines.
- **Implied branches**: `> ` / `>> ` written at indent 0 (no blank line after
  the previous block) branch off the previous block at `prev_depth + 1`;
  canonical rendering rewrites them as 2-space indentation. `>> ` on a block
  maps to the `branch_span` kind (shoot tier when parsed from a marker);
  indented `> ` maps to `branch` (block tier).
- **Parsing**: `markdown::parse_outline(body) -> Vec<OutlineBlock { text,
  depth, kind, step, branch_marker }>`; `parse_blocks` returns the texts for
  compatibility. Parent links are derived from depths with an outline stack;
  depths that skip a level clamp to the previous block as parent. Rendering
  uses the stored parent chain, so canonical output is always well-formed.
- **Idempotence**: `render_outline(parse_outline(body)) == body` for canonical
  input; `render_note(doc)` equals the file on disk after every commit;
  re-importing equal content is a no-op (`ImportStatus::Noop`).
- **External edits**: rescan/import aligns blocks by text exactly as before
  (unchanged blocks keep ids, in-place edits keep ids, new blocks get new ids,
  deleted blocks are unplaced but kept in history), then updates parents,
  kinds, steps, and branch anchors from the new outline and re-seeds sibling
  keys. No-op re-import performs zero ops and zero moments.
- **Wikilinks and embeds** (`[[...]]`, `![[...]]`) are ordinary block text, so
  they round-trip with no extra syntax. Inline marks are ordinary Markdown
  text (see §3), so they round-trip too.

## 3. Inline marks

Marks are stored as byte-offset spans within a block. The block's text is the
canonical inline Markdown syntax; parsing the text yields spans on write
(persisted in the Loro doc under `marks[take_id]` and exposed by `marks()`),
and the same text is what the projector writes to disk.

| Mark | Syntax | Notes |
| --- | --- | --- |
| Bold | `**text**` | |
| Italic | `*text*` | |
| Bold italic | `***text***` | emits both Bold and Italic spans |
| Code | `` `code` `` | literal; longer backtick runs supported |
| Link | `[label](url)` | label may contain nested marks |
| Wiki-link | `[[target]]`, `[[target\|label]]` | `target` includes any `#anchor` |
| Embed | `![[target]]` | see §5 |
| Highlight | `==text==` or `==colour:text==` | default highlight when no colour |
| Colour | `{colour:text}` | Notion-style text colour |

Palette (named, lowercase): `gray, brown, orange, amber, yellow, green, teal,
sky, blue, indigo, violet, purple, pink, red, rose`. Unknown colour names are
left as literal text so prose braces are never swallowed. `\` escapes the next
character. Marks may nest (`**bold ==and highlight==**`).

`MarkSpan { kind, start, end, raw_start, raw_end, color?, target?, text }`:
`start..end` are the byte offsets of the mark's content in the block text
(including nested mark syntax); `raw_start..raw_end` cover the full syntax
including delimiters; `text` is the plain (mark-stripped) content. `target` is
the URL for links and the raw target (with anchor) for wiki-links/embeds.

Operations:

- `mark_block(note, block, start, end, kind, color?)` — wraps a byte range in
  bold, italic, code, highlight (`==...==` / `==colour:...==`), or colour
  (`{colour:...}`). Invalid ranges, unknown colours, and missing colours error.
- `mark_link(note, block, start, end, url)` — wraps a range in `[label](url)`.
- `unmark_block(note, block)` — strips all mark syntax to plain text.
- Pure helpers: `marks::parse_marks`, `marks::strip_marks`, `marks::apply_mark`,
  `marks::apply_link`, `marks::apply_wikilink`.

## 4. Tokenisation

Tokens are stored per block (per take) with **byte offsets into the block's
Markdown text** and the kinds:

- `word` — runs of letters/digits (contractions like `don't` stay one word);
  `norm` is the lowercase form.
- `number` — digits with internal `.`/`,` separators (`3.14`, `1,000`).
- `punctuation` — any other non-whitespace character.
- `code` — an inline code span's content, or a fenced code block as one token.
- `link` — a Markdown link label, wiki-link label/target, or embed target.

Mark delimiters (`**`, `*`, `==`, `{colour:`, `}`) are syntax and produce no
tokens; content inside marks is tokenised at its real byte offsets. For every
token, `text[start..end]` is the token's raw slice (for links the label range).

**Tokenise on write**: `NoteDoc::set_take_text` recomputes and stores
`tokens[take_id]` and `marks[take_id]` in the Loro document. Reads
(`take_tokens`, `take_marks`) fall back to recomputing for older documents.

**Token index**: the derived SQLite index has a `tokens` table
(`note_id, block_id, take_id, ordinal, kind, text, norm, start_byte, end_byte,
embedded`), indexed on `norm` and `note_id`. It is rebuilt from documents on
`rebuild_index()` and on schema change.

- `tokens(note)` / `block_tokens(note, block)` — tokens from the document.
- `index_tokens(note)` — rows from the token table, including tokens pulled in
  through live transclusions (flagged `embedded: true`, attributed to the host
  block).
- `word_usage(word)` — count of `word` tokens by `(note_id, block_id, embedded)`
  for a case-insensitive word (the future lexicon's usage lookup).

## 5. Links, anchors, and block embeds (transclusion)

### Shared reference model

Links and embeds parse into the same `Reference` (`reference.rs`):

```text
Reference { raw, target, anchor: Option<Anchor>, label, embed }
Anchor::Heading(text) | Anchor::Block(block_id)
```

| Syntax | Meaning |
| --- | --- |
| `[[Note]]` | link to a note (by id, title, alias, path, or unique id prefix) |
| `[[Note#Heading]]` | link to a heading block in that note |
| `[[Note#^blk_…]]` (also `#blk_…`) | link to a block by id (full or unique prefix) |
| `[[#Heading]]`, `[[#^blk_…]]` | self-anchor inside the current note |
| `[[blk_…]]` | block reference resolved in the host note first, then vault-wide |
| `![[Note]]` | embed (transclude) the whole note |
| `![[Note#Heading]]` | embed the heading block and its section (following blocks until the next heading) |
| `![[Note#^blk_…]]` | transclude a block |
| `![[blk_…]]` | transclude a block by id, vault-wide |
| `[[target\|label]]` / `![[target\|label]]` | optional display label |

`Vault::resolve_reference(from_note, target)` accepts full syntax or inner
text and returns `ResolvedReference { reference, note_id, note_title,
note_path, block_id, block_ids, status }` with status `resolved`,
`note_not_found`, `block_not_found`, or `heading_not_found`. Heading matching
is case- and whitespace-insensitive with a slug fallback; `block_ids` lists
every addressed block (one for a block anchor, heading + section for a heading
anchor, all placed blocks for a whole note).

### Live transclusion

An embed is never copied: `Vault::embeds(note)` (and `NoteView.embeds` on
`read_note`) expands every `![[...]]` reference found in the note's blocks at
read time from the source documents.

```text
EmbedView {
  host_block_id,        // block in the host note containing the embed syntax
  raw,                  // canonical syntax, e.g. "![[Alpha#^blk_…]]"
  reference, status, source_note_id?, source_note_title?,
  blocks: [EmbedBlock { block_id, text, tokens }],
  content,              // live block texts joined by blank lines
  tokens,               // tokens of the embedded blocks + nested embeds
  children: [EmbedView], // nested embeds expanded recursively
  cycle,                // true when this embed closes a cycle
}
```

- Editing the source block updates every embed on the next read; nothing is
  cached in the host document.
- Nested embeds expand recursively up to depth 8; a back-edge to an embed
  already on the expansion stack sets `cycle: true` and stops (no infinite
  loop, no duplicate expansion).
- Unresolved embeds keep their syntax and report the resolver status with
  empty content.
- `add_embed(note, index, target)` validates the target resolves, canonicalises
  block anchors to `#^blk_…`, and inserts the `![[...]]` block at `index`.
- `embedders(note)` and `embedders_of_block(block)` list the notes (and edge
  kinds) that embed a note or transclude a specific block.

### Graph edges and index

`extract_references` feeds the link index; each row stores the note target,
kind, and anchor key (`heading:<text>` / `block:<id>`):

| Reference | Edge kind |
| --- | --- |
| `[[...]]` (with or without anchor) | `link` |
| `![[Note]]`, `![[Note#Heading]]` | `embed` |
| `![[Note#^blk_…]]`, `![[blk_…]]`, `![[#^blk_…]]` | `transclude` |

The graph aggregates by `(from, to, kind)`, so typed edges distinguish links,
embeds, and block transclusions. `Backlink` and `LinkRef` carry the parsed
`anchor`. Block-only targets resolve to their owning note through the index's
`blocks` table; frontmatter relations keep their declared kind.

### Included in search and tokens

- The FTS body of a note is its own rendered body **plus** the live-expanded
  text of its embeds (recursively, cycle-safe), so searching words from a
  transcluded source finds both the source note and the embedding note.
- The token table for an embedding note includes the source blocks' tokens
  flagged `embedded: true`, so `word_usage` and `index_tokens` see transcluded
  words.
- Whenever a note is indexed (create, edit, import, restore, …), the notes
  that embed it — transitively — are re-indexed, so search and tokens stay live
  when a source changes. Deleting a note re-indexes its former embedders so
  stale content disappears.

### Link-target suggestions (autocomplete)

`Vault::suggest_links(prefix, limit)` returns `LinkSuggestion { target, kind,
note_id, note_title, block_id?, preview }`:

- `prefix` without `#` — notes ranked by title/slug starts-with, alias, path,
  title contains, id prefix (empty prefix lists recent notes).
- `Note#` or `Note#Sec` — headings of that note (`target: "Note#Heading"`), plus
  block ids when the anchor is empty; partial note names (`Al#Sec`) resolve to
  the best-matching note.
- `Note#^blk` — block ids (`target: "Note#^blk_…"`, `preview` = block text).
- A leading `!` is ignored, so embed autocomplete shares the same list.

## 6. Index schema 2

SQLite (derived, rebuildable, never synced) now holds:

- `notes` — unchanged.
- `links(from_id, target_key, target_raw, kind, anchor, count)` — `target_key`
  includes the anchor key so `[[A#H1]]` and `[[A#H2]]` stay distinct rows.
- `blocks(note_id, block_id, parent_id, order_key, position)` — block → owner
  resolution and tree metadata for the graph resolver.
- `tokens(...)` — see §4.
- `notes_fts` — FTS5 over title, own body + expanded embeds, tags.

`INDEX_SCHEMA = "2"`; opening a vault with an older index rebuilds it
automatically (`IndexRebuilt` event). `rebuild_index()` runs two passes (base
rows for every note, then expanded rows) so transcluded content resolves
regardless of note order.

## 7. CLI

New commands (all support `--json`):

| Command | Purpose |
| --- | --- |
| `aswattha tree <note> [--all]` | Show the sentence-block tree (folded children hidden unless `--all`). |
| `aswattha branch <note> <parent> <text>` | Branch a child block (`branch` kind, block-tier anchor). |
| `aswattha branch-span <note> <parent> <start> <end> <grain\|shoot> <text>` | Branch from a word/phrase span inside the parent block. |
| `aswattha kind <note> <block> <kind>` | Set a block's kind/sigil (`plain`, `branch`, `branch-span`, `question`, `claim`, `definition`, `evidence`, `contrast`, `fleeting`, `aside`, `step`, `heading`). |
| `aswattha indent <note> <block>` / `outdent` | Re-parent under previous sibling / outdent. |
| `aswattha split-sentences <note> <block>` | Split a block into sentence blocks. |
| `aswattha fold <note> <block> [--unfold]` | Set view-only fold state. |
| `aswattha mark <note> <block> --find TEXT --kind highlight --color amber` (or `--start/--end` byte offsets; `--kind bold\|italic\|code\|highlight\|color\|link`, `--target` for links) | Apply an inline mark. |
| `aswattha unmark <note> <block>` | Strip inline mark syntax. |
| `aswattha marks <note>` | List mark spans. |
| `aswattha tokens <note> [--block B] [--with-embeds]` | List tokens (document or index rows with embedded flag). |
| `aswattha word <word>` | Word usage from the token index. |
| `aswattha embed <note> <target> [--index N]` | Insert a canonical embed block. |
| `aswattha embeds <note>` | Show live-expanded embeds. |
| `aswattha resolve <note> <target>` | Resolve any link/embed target. |
| `aswattha embedders <note>` / `embedders-of-block <block>` | Reverse transclusion lookup. |
| `aswattha link-suggest <prefix> [--limit N]` | Autocomplete notes, headings, block ids. |

## 8. What the editor thread needs

- **Tree**: call `tree(note)` for nested nodes (`block`, `children`, `folded`)
  or `read_note(note).blocks` for the flat pre-order with `parent`, `depth`,
  `order_key`, `kind`, `step`, `branch_of`. Render each block's sigil from
  `BlockKind::sigil()` (or `step` for steps); show a `›` marker on a parent
  block that has `branch_of` children. Use `branch_block`, `branch_span`,
  `set_kind`, `indent_block`, `outdent_block`, `split_sentences`, `fold`;
  `folded_blocks(note)` for restoring fold UI. The Sigil menu (Tab on an empty
  block) maps to `set_kind`.
- **Marks**: `marks(note)` / `BlockMarks { block_id, take_id, marks: [MarkSpan] }`.
  Render by styling `start..end`; hide syntax with `raw_start..raw_end` if
  needed. Apply via `mark_block` / `mark_link` / `unmark_block`; palette from
  `aswattha_core::marks::PALETTE`.
- **Tokens**: `block_tokens(note, block)` for per-block tokens with byte
  offsets; `word_usage(word)` for the lexicon panel; `index_tokens(note)` to
  include transcluded words.
- **Embeds**: `read_note(note).embeds` or `embeds(note)` gives `EmbedView`s
  keyed by `host_block_id`; render `content` (or `blocks`) inline; recurse into
  `children`; show a missing/cycle badge from `status`/`cycle`. Insert with
  `add_embed(note, index, target)`.
- **Autocomplete**: `suggest_links(prefix, limit)` for the `[[` / `![[`
  popup; insert `suggestion.target` (prefix `![[` for embeds).
- **Links**: `resolve_reference(note, target)` for click-through (note id +
  block id); `resolve_note` remains for note-level navigation.
- **Branch edges**: `read_note(note).edges` includes `type: "branch"` edges
  from parent block id to child block id.
- **Events**: structural tree operations capture automatic note moments, so
  the existing history/version UI reflects them without changes.

## 9. Tests

- Unit: `fractional`, `sentences`, `marks`, `tokenize`, `reference`,
  `markdown` outline/reference parsing, `graph` block owners.
- Integration: `crates/aswattha-core/tests/thought_stream_tests.rs` — tree
  round-trip/branch/indent/outdent/fold, sigil kinds/escapes/branch spans,
  implied branch markers, Variorum on tree blocks, split-sentences,
  insert/delete/move consistency, tokenisation + index + rebuild, inline
  marks, live embeds + graph edges + search + tokens + embedders + deletion,
  heading/nested/cyclic embeds, shared anchor resolver, full Markdown
  round-trip with external edits, link suggestions.
- CLI: `crates/aswattha-cli/tests/thought_cli.rs`.
