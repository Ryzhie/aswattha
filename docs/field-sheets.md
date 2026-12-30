# Field Sheets — paper capture for the thought stream

A Field Sheet is a printable page whose layout maps one-to-one onto the
thought-stream syntax (framework §12). You write on paper with the same sigils
you would type in the editor, photograph the page, and Aswattha turns it into
blocks. Nothing reaches a note until you accept the preview: every capture is a
**preview → verdict → commit** flow.

- Template renderer + parser: `crates/aswattha-core/src/fields.rs`
- Tauri commands: `apps/desktop/src-tauri/src/main.rs` (`sheet_template`,
  `capture_ocr`, `capture_update_blocks`, `capture_commit`, `capture_discard`,
  `capture_list`, `capture_get`)
- Desktop UI: `apps/desktop/src/library/CaptureModal.tsx` (opened from
  Library → **Capture sheet**, or the command palette action *Capture a field
  sheet*)
- Browser-side twin for the demo vault: `apps/desktop/src/library/sheetTemplate.ts`

## 1. The sheet

Templates are generated as standalone SVG in millimetres — print at 100 % on
A6, A5 or A4. Reference renders: [`docs/field-sheet-a5.svg`](field-sheet-a5.svg)
and [`docs/field-sheet-a4.svg`](field-sheet-a4.svg). Regenerate any size with:

```sh
cargo run -p aswattha-core --example field_sheet -- a5 > docs/field-sheet-a5.svg
```

| Paper | Size (mm) | Use |
| --- | --- | --- |
| A6 | 105 × 148 | one idea per card — pocket capture |
| A5 | 148 × 210 | the default: a full page of blocks |
| A4 | 210 × 297 | a long lecture or chapter |

Geometry (shared by the printable SVG and the OCR parser):

| Constant | Value | Role |
| --- | --- | --- |
| margin | 8 mm | outer frame |
| gutter | 12 mm | left column for one sigil per block and branch ticks 1–3 |
| indent | 6 mm | branch depth guides inside the main area |
| line | 8 mm | ruled line spacing |
| lines per block | 3 | every third rule is darker: one block per three lines |

Layout, top to bottom:

1. **Header** (19 mm): `ID / ADDRESS` box, `DATE` box, centred title
   `ASWATTHA · FIELD SHEET`.
2. **Sigil legend** under the header:
   `> branch   ? question   ! claim   = definition   + evidence   / contrast   ~ fleeting   \ aside   1–9 step`.
3. **Gutter + main area**: a vertical rule separates the 12 mm gutter from the
   ruled main area; dashed tick columns sit at 3, 6 and 9 mm inside the gutter
   for branch levels 1–3; dotted indent guides at 6, 12 and 18 mm into the main
   area mark branch depth. Ruled lines run to the right frame; every third line
   is darker (a block boundary).
4. **Footer** (14 mm): `SOURCE · book / page / URL` on the left, `THREAD →` on
   the right, each with a writing rule.

### Sigils

| Sigil | Block kind | Meaning |
| --- | --- | --- |
| `>` | `branch` | child chain off the previous block (depth = previous + 1 when unindented) |
| `>>` | `branch_span` | branch off a specific grain / shoot anchor |
| `?` | `question` | open question |
| `!` | `claim` | assertion to defend |
| `=` | `definition` | definition or equivalence |
| `+` | `evidence` | supporting evidence or example |
| `/` | `contrast` | counterpoint or contradiction |
| `~` | `fleeting` | tentative, half-formed |
| `\` | `aside` | tangent, parked thread |
| `1.` … `9.` | `step` | ordered step in a chain |

## 2. The OCR pipeline

Everything runs locally; no image leaves the machine. The desktop command
`capture_ocr` takes either a base64 image (data URL or raw) or pasted text.

### Image path

1. **Preprocess** with ImageMagick (`magick`, falling back to `convert`):
   `-auto-orient -colorspace Gray -deskew 40% -contrast-stretch 1%x1%` into a
   temporary PNG. Auto-orient respects phone EXIF rotation; deskew straightens
   pages photographed at an angle; the contrast stretch rescues faint pencil.
2. **Recognise** with Tesseract 5: `tesseract <img> stdout --psm 6 -l eng tsv`.
   `--psm 6` assumes one uniform block of text, which suits a ruled page; TSV
   gives per-word left/top/width/height/confidence.
3. **Parse TSV** (`parse_ocr_tsv(tsv, width, height)`):
   - Words are grouped by Tesseract's `(block, paragraph, line)` key and sorted
     top-to-bottom, left-to-right. Lines above 13.5 % or below 84.5 % of the
     image height are header/footer lines, not blocks.
   - **Sigil**: if the first word of a line starts left of 17 % of the image
     width (the gutter) and is a known sigil — including common Tesseract
     misreads `»`, `›`, `≥` for `>`, `|` for `!`, `≈` for `~` — it becomes the
     line's sigil and is removed from the text. A lone sigil word with no
     content is ignored.
   - **Depth**: after all lines are read, the leftmost main-column x is the
     base; depth = `round((x − base) / (3.5 % of image width))`, clamped 0–6.
     A `>` / `>>` line at depth 0 branches off the previous block (depth + 1).
   - **Blocks**: lines are sorted by y; the median vertical gap between lines is
     the line height. A line starts a new block when it has a sigil, is the
     first line, or the gap to the previous line exceeds 1.75 × the median
     line height. Otherwise it continues the current block (joined with a
     space, confidence weighted by character count).
   - **Low confidence**: a block whose weighted confidence is below **62** is
     flagged `low_confidence` and `facsimile = true`. It stays editable in the
     preview — the sheet image is kept in `.aswattha/attachments/` so you can
     compare against the paper.
   - **Header/footer**: `SOURCE: …` (or the footer region containing "source")
     becomes `source_ref`; `ID: …` becomes `sheet_code`; `DATE: …` becomes
     `date_text`.
   - Overall confidence is the character-weighted mean of block confidences;
     warnings list "no blocks recognised" and "N block(s) low confidence — kept
     as editable facsimile".

### Text path

Pasted transcriptions and `.txt` / `.md` sheets use `parse_sheet_text`, which
follows the same conventions without OCR noise:

- a blank line flushes the current block;
- a line starting with a sigil (`> `, `>> `, `? `, `! `, `= `, `+ `, `/ `,
  `~ `, `\ `, `1. `…`9. `) starts a new block with that kind and sigil;
- two spaces of leading indentation set depth (6 spaces = depth 3) and continue
  the current block when the line has no sigil; an indented sigil line is a
  nested block;
- a plain line continues the previous block only when there was no blank line
  and the previous line did not end a sentence (`.` `!` `?` `:` `;`);
- `SOURCE:`, `ID:` and `DATE:` lines are lifted into `source_ref`, `sheet_code`
  and `date_text`.

### From blocks to blocks

`blocks_to_outline` resolves implied branch depth (`>` at depth 0 becomes
previous depth + 1), and `render_sheet_outline` writes thought-stream Markdown:
two spaces of indentation per depth, then the sigil and a space on the first
line. That Markdown is what a commit writes.

Example transcription:

```
ID: FS-0412
DATE: 30 Dec 2026

? Why does the planner only feel trustworthy after a rewrite?

> The list is a claim about what matters next.
  ~ Rewriting is the test, not the output.

! A weekly review is a measurement, not a tidy-up.
  + It shows which claims survived the week.
  / Tidying without a measurement just moves the pile.

SOURCE: The Beginning of Infinity p.42
```

parses to 6 blocks: question (depth 0), branch (depth 1), fleeting (depth 1),
claim (depth 0), evidence (depth 1), contrast (depth 1), with
`source_ref = "The Beginning of Infinity p.42"`, `sheet_code = "FS-0412"`,
`date_text = "30 Dec 2026"`.

## 3. Capture flow — preview, verdict, commit

Capture state lives in `.aswattha/captures.json`; uploaded images are copied to
`.aswattha/attachments/<capture-id>.<ext>`. A capture record holds the image
path, the parsed sheet, confidence, status (`preview` | `committed` |
`discarded`), the chosen target and the number of blocks added.

1. **Capture** — `capture_ocr` stores a capture with status `preview`. Nothing
   is written to any note. The modal shows the confidence badge (green ≥ 88,
   amber ≥ 62, rose below), the block count, how many blocks need a human look,
   any warnings, and the editable `SOURCE` reference.
2. **Preview** — every block appears with its sigil chip, a kind selector, a
   depth stepper, and its text in a textarea. Low-confidence blocks carry an
   amber *facsimile* badge and a left border; editing the text promotes the
   block (confidence to 100, facsimile cleared). Blocks can be removed or added.
   `capture_update_blocks` persists edits back to the capture.
3. **Verdict** — choose where the outline goes:
   - **New note** — creates a fleeting note titled from the `SOURCE` reference
     (or your title), tagged `field-sheet`;
   - **Append to note** — appends the outline to an existing note; existing
     block ids are preserved (only new blocks are added);
   - **Think** — keeps the rendered sigil Markdown as a thought in the stream.
4. **Commit** — `capture_commit` writes the blocks and marks the capture
   `committed` with the target id and `blocks_added`. **Discard** marks it
   `discarded` and writes nothing.

Recent captures are listed at the bottom of Library with status, block count,
confidence and time; a capture still in `preview` can be reopened with
**Review** and committed later.

## 4. Desktop UI

Library → **Capture sheet** opens the modal (also the palette action *Capture a
field sheet*):

- **1 · Print the sheet** — paper segmented control (A6 / A5 / A4), live SVG
  preview of the template (`sheet_template`), **Template SVG** download, and the
  sigil key.
- **2 · Capture the page** — *Paste text*, *Upload sheet* (drag/drop or choose a
  file: PNG/JPG/WebP go through OCR; `.txt` / `.md` / `.html` are read as text)
  or *Sample sheet*. In the browser demo (no Tauri) image uploads return a
  sample preview marked with one low-confidence facsimile block and a warning
  explaining that OCR runs in the desktop app.
- **3 · Decide where it goes** — target segmented control (New note / Append to
  note / Think), note search when appending, commit and discard buttons, and a
  footnote confirming the preview-only guarantee.

## 5. Tests

```sh
cargo test -p aswattha-core --test w15_tests      # sheet round-trip, append keeps block ids
cargo test -p aswattha-app  --test w15_app_tests  # real OCR on a synthetic A5 sheet → commit
cd apps/desktop && pnpm typecheck && pnpm build   # desktop types + bundle
```

`w15_app_tests` generates a synthetic A5 sheet image (sigils in the gutter at
x ≈ 0.077 W, root text at 0.165 W, depth-2 text at 0.25 W), runs the real
ImageMagick + Tesseract pipeline, and asserts the parsed blocks include a
question, a branch, a nested fleeting line and a claim, with the footer source
reference picked up — then commits them to a note.
