# The `.asw` format — the stream language seam (W106)

[`.asw`](https://github.com/Ryzhie/asw) is Aswattha's file format for a stream of
thought: one line is one thought, two spaces of indentation is one branch level,
a leading keyword says what the line *is*, and a trailing arrow says how it
relates to something else. The format has its own public crate — [`asw`](https://github.com/Ryzhie/asw)
— and the app consumes it as a dependency of `aswattha-core`.

This is the seam, not a migration: the Loro document stays the source of truth
and Markdown stays the store's projection. `.asw` is a projection in (export)
and a read path out (import).

## Round trip

```
note (NoteView) ──note_to_stream──▶ asw::Stream ──render──▶ .asw text
.asw text ──asw::parse──▶ asw::Stream ──note_from_stream──▶ AsWNote ──▶ note
```

- `aswattha_core::asw_format::note_to_stream(&NoteView) -> asw::Stream`
- `aswattha_core::asw_format::note_from_stream(&Stream) -> AsWNote`
- `aswattha_core::asw_format::parse_asw(text) -> Result<AsWNote, asw::Error>`
- `Vault::export_asw(query) -> String` — one note, canonical `.asw` text
- `Vault::export_asw_dir(dir) -> Vec<PathBuf>` — every note, one `.asw` per file
- `Vault::import_asw(rel_path, text) -> ImportOutcome` — read a `.asw` into a note
- `Vault::import_file(path)` — a `.asw` file is parsed as `.asw` (extension sniff)

## The mapping

### Header

| Note | `.asw` header |
| --- | --- |
| `note.id` | `@id` (the ULID; a fresh id is minted on import if taken) |
| `note.title` | `@title` |
| `note.created` | `@created` (RFC 3339, opaque to the format) |
| `note.tags` | `@tags a, b` |
| `note.note_type` | `@type` (an extra header key) |
| `note.aliases` | `@aliases x, y` (an extra header key) |

### One thought per block

| Aswattha block | `.asw` |
| --- | --- |
| `depth` (branch depth from the parent chain) | `depth × "  "` indentation |
| `BlockKind::Plain` | no keyword (`Kind::Text`) |
| `Question` · `Claim` · `Definition` · `Evidence` · `Quote` · `Contrast` | same keyword |
| `Branch` · `BranchSpan` | `branch:` · `branch-span:` (custom kinds) |
| `Fleeting` · `Aside` · `Heading` | `fleeting:` · `aside:` · `heading:` |
| `Step` (with `step: Option<u8>`) | `step(n):` — the number is the kind argument |
| `block.text` | the line content, marks as styled runs |
| `block.id` (`blk_…`) | `\| <id>` — the line id |
| a block link (`Edge` with `kind.is_block_link()`, `origin: explicit`) | `-> <relation> [[<target block id>]]` |

Reading back, the keywords give the kinds again (`text` and the absent keyword
are `plain`; an unknown custom word is `plain`; `example` is `evidence`;
`answer` and `note` are `plain`), the indentation gives the parent chain, the
line id names the block (`blk_…` is kept, anything else gets a fresh block id),
and a relation whose target names a block of the note becomes an explicit block
link again.

Relation words map onto the block-link edge kinds:

| Edge kind | relation word |
| --- | --- |
| `Supports` | `supports` |
| `Opposes` | `opposes` |
| `Questions` | `questions` |
| `Defines` | `defines` |
| `Answers` | `answers` |
| `LeadsTo` | `leads-to` |
| `Illustrates` | `illustrates` |

On the way in, `contrasts-with` / `contradicts` also read as `Opposes`,
`example-of` as `Illustrates`, `causes` as `LeadsTo`.

### Inline marks

| Aswattha Markdown | `.asw` run |
| --- | --- |
| `**bold**` | `Style::Bold` (written `**bold**`) |
| `*italic*` | `Style::Italic` (written `*italic*`) |
| `~~strike~~` | `Style::Strike` (written `~~strike~~`) |
| `<u>underline</u>` | `Style::Underline` (written `__underline__`) |

Marks that `.asw` has no style for — code spans, links, wiki-links, embeds,
highlight and colour — stay verbatim in the plain text, so `[[Target]]` and the
rest round-trip as characters. asw marks do not nest: a nested mark
(`***bold italic***`) flattens to its outer style.

## Limits of the seam

- **One line is one thought.** A multi-line block's newlines flatten to spaces
  in the `.asw` projection; the Markdown store keeps them.
- **One relation per line.** asw allows one trailing `-> … [[…]]`; only the
  first explicit outgoing block link of a block is projected, and only explicit
  links (inferred ones are suggestions, not the writer's claims).
- **Relation targets are block ids.** A relation pointing at something that is
  not a block of the note is dropped when read back. Note-level wikilinks are
  ordinary block text and survive as text.
- **Comment and blank lines** in an imported `.asw` are ignored.

## Commands

```bash
# one note to stdout or a file
aswattha export-asw "Progressive waves"
aswattha export-asw "Progressive waves" out/waves.asw

# the whole vault: a folder of .asw files mirroring notes/
aswattha export-asw vault asw-export
aswattha export-asw vault --json

# read a .asw back as a note (the import command sniffs the extension)
aswattha import waves.asw
```

In the app: Settings → Vault → "Export .asw" writes the vault's notes as `.asw`
files into a folder you pick.

## Example

The note's Markdown projection (sigils and indentation):

```markdown
! A wave carries *energy* through the medium, not **matter**.

  > Its amplitude sets the ~~rate~~ of energy, the <u>intensity</u>.

    ? Does the definition hold for a standing wave?
```

Its `.asw` projection (the claim supports the question):

```asw
@id 01MBB8Q706RSPTR17V2RF21P7V
@title Progressive waves
@created 2027-01-02T13:16:43Z
@tags physics, waves
claim: A wave carries *energy* through the medium, not **matter**. | blk_01MBB8... -> supports [[blk_01MBB8...]]
  branch: Its amplitude sets the ~~rate~~ of energy, the __intensity__. | blk_01MBB8...
    question: Does the definition hold for a standing wave? | blk_01MBB8...
```

Nothing of the thought is lost in either direction: the claim is still a
claim, the branch still branches, the energy is still emphasised, and the
support relation still points at the question.
