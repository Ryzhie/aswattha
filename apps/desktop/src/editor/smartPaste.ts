// W89 — smart paste: a pasted passage breaks into its component notes.
//
// The plan is read from the text itself with the same inference the notes
// already use — sentence splitting (sentences.ts), the discourse engine
// (flowInfer.ts, the mirror of core `flow.rs`) and the kind cue table
// (sigils.ts::inferKind, the mirror of `links::infer_kind`). There is no
// second classifier: when the engine cannot read structure in the passage
// (one long sentence, a fragment), the paste stays a single note.

import { splitSentences } from "./sentences";
import { blockKind, inferKind, type BlockKind } from "./sigils";
import type { ThoughtBackend, ThoughtBlockView } from "./types";

export type PasteShape = "single" | "sentences" | "list" | "quote" | "headings";

export interface PasteUnit {
  text: string;
  kind: BlockKind;
  /** An ATX heading: the notes under it hang off it as a branch. */
  heading?: boolean;
}

export interface PastePlan {
  shape: PasteShape;
  units: PasteUnit[];
  /** True when the plan shapes the paste (more than one note, or the quote form). */
  splits: boolean;
}

const HEADING_RE = /^\s{0,3}#{1,6}\s+\S/;
const BULLET_RE = /^\s{0,3}[-*•–—]\s+(.*\S)\s*$/;
const NUMBER_RE = /^\s{0,3}(\d{1,2})[.)]\s+(.*\S)\s*$/;
const QUOTE_LINE_RE = /^\s{0,3}>\s?/;

function singleUnit(text: string): PastePlan {
  return { shape: "single", units: [{ text, kind: inferKind(text) }], splits: false };
}

function wordCount(s: string): number {
  return s.split(/\s+/).filter(Boolean).length;
}

/** The borrowed passage when the paste is wrapped as a quote (`> ` lines or quote marks). */
export function quoteBody(raw: string): string | null {
  const lines = raw.split("\n");
  const filled = lines.filter((l) => l.trim());
  if (filled.length && filled.every((l) => QUOTE_LINE_RE.test(l))) {
    return filled
      .map((l) => l.replace(QUOTE_LINE_RE, "").trim())
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }
  const t = raw.trim();
  const pairs: [string, string][] = [
    ["“", "”"],
    ["«", "»"],
    ['"', '"'],
    ["‘", "’"],
  ];
  for (const [open, close] of pairs) {
    if (t.length <= open.length + close.length + 1) continue;
    if (!t.startsWith(open) || !t.endsWith(close)) continue;
    const inner = t.slice(open.length, t.length - close.length);
    const opens = bag(inner, open);
    const closes = bag(inner, close);
    // A quote inside a quote is not one borrowing pair.
    if (open === close ? opens > 0 : opens > 0 || closes > 0) continue;
    const body = inner.replace(/\s*\n+\s*/g, " ").replace(/\s+/g, " ").trim();
    if (body) return body;
  }
  return null;
}

function bag(haystack: string, needle: string): number {
  let n = 0;
  let at = 0;
  for (;;) {
    const pos = haystack.indexOf(needle, at);
    if (pos < 0) return n;
    n++;
    at = pos + needle.length;
  }
}

function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n+/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
}

/** Sentence units, or a single unit when the discourse engine cannot read the passage. */
function sentenceUnits(text: string): PasteUnit[] {
  const out: PasteUnit[] = [];
  for (const para of paragraphs(text)) {
    for (const s of splitSentences(para)) {
      const t = s.trim();
      if (t) out.push({ text: t, kind: inferKind(t) });
    }
  }
  if (out.length < 2) return out.slice(0, 1);
  // A fragment among them means the passage is not clean prose — leave it
  // whole rather than invent notes around a broken sentence.
  if (out.some((u) => wordCount(u.text) < 3)) return [out[0]];
  return out;
}

/** One note per list item; numbered items keep their step marker. */
function listUnits(text: string): PasteUnit[] | null {
  const lines = text.split("\n");
  const items: { text: string; kind: BlockKind }[] = [];
  let current: { text: string; kind: BlockKind } | null = null;
  for (const line of lines) {
    const bullet = BULLET_RE.exec(line);
    const numbered = NUMBER_RE.exec(line);
    if (bullet) {
      current = { text: bullet[1].trim(), kind: "plain" };
      current.kind = inferKind(current.text);
      items.push(current);
    } else if (numbered) {
      // A step keeps its body; the number lives in the block's step, not its text.
      current = { text: numbered[2].trim(), kind: "step" };
      current.kind = "step";
      items.push(current);
    } else if (!line.trim()) {
      current = null;
    } else if (current) {
      current.text = `${current.text} ${line.trim()}`;
      current.kind = inferKind(current.text);
    } else {
      return null;
    }
  }
  if (items.length < 2) return null;
  return items;
}

/** A heading line starts a section; the notes under it become its branch. */
function headingUnits(text: string): PasteUnit[] {
  const units: PasteUnit[] = [];
  let buf: string[] = [];
  const flush = () => {
    const chunk = buf.join("\n").trim();
    buf = [];
    if (!chunk) return;
    const list = listUnits(chunk);
    if (list) {
      units.push(...list);
      return;
    }
    units.push(...sentenceUnits(chunk));
  };
  for (const line of text.split("\n")) {
    if (HEADING_RE.test(line)) {
      flush();
      units.push({ text: line.trim(), kind: "heading", heading: true });
    } else {
      buf.push(line);
    }
  }
  flush();
  return units;
}

export function planPaste(raw: string): PastePlan {
  const text = raw.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").trim();
  if (!text) return singleUnit("");

  const quote = quoteBody(text);
  if (quote) return { shape: "quote", units: [{ text: quote, kind: "quote" }], splits: true };

  if (text.split("\n").some((l) => HEADING_RE.test(l))) {
    const units = headingUnits(text);
    if (units.length > 1) return { shape: "headings", units, splits: true };
  }

  const list = listUnits(text);
  if (list) return { shape: "list", units: list, splits: true };

  const sentences = sentenceUnits(text);
  if (sentences.length > 1) return { shape: "sentences", units: sentences, splits: true };

  return singleUnit(text);
}

// ---------------------------------------------------------------------------
// Applying a plan
// ---------------------------------------------------------------------------

export interface PastePlacement {
  /** `edit`: paste at the caret inside this block; otherwise a new draft row. */
  mode: "edit" | "child" | "sibling" | "root";
  /** The block being edited (edit) or the block the draft row hangs off. */
  blockId: string | null;
  /** Text before the caret (edit mode). */
  head?: string;
  /** Text after the caret (edit mode). */
  tail?: string;
  /** The edited block is a branch: pasted notes nest under it as children. */
  nested?: boolean;
  beforeText?: string;
  beforeKind?: BlockKind;
  /** The whole paste as the edited block would hold it in one note. */
  blob?: string;
}

export interface PasteReceipt {
  noteId: string;
  /** The block that kept the head of the paste (null when the paste made only new notes). */
  blockId: string | null;
  /** True when `blockId` itself was created by the paste (a draft row, not an edited note). */
  fresh: boolean;
  /** Notes the paste created, in order (including `blockId` when fresh). */
  created: string[];
  beforeText: string | null;
  beforeKind: BlockKind | null;
  blob: string | null;
}

async function shapeKind(
  api: ThoughtBackend,
  noteId: string,
  block: ThoughtBlockView,
  unit: PasteUnit,
): Promise<ThoughtBlockView> {
  if (unit.heading || unit.kind === "heading") return block;
  if (blockKind(block) === unit.kind) return block;
  return api.setKind(noteId, block.id, unit.kind);
}

async function siblingAfter(
  api: ThoughtBackend,
  noteId: string,
  anchorId: string,
  text: string,
): Promise<ThoughtBlockView> {
  const created = await api.branchBlock(noteId, anchorId, text);
  return api.outdentBlock(noteId, created.id);
}

export async function applyPastePlan(
  api: ThoughtBackend,
  noteId: string,
  plan: PastePlan,
  place: PastePlacement,
): Promise<PasteReceipt> {
  const created: string[] = [];
  const receipt: PasteReceipt = {
    noteId,
    blockId: place.mode === "edit" ? place.blockId : null,
    fresh: place.mode !== "edit",
    created,
    beforeText: place.mode === "edit" ? place.beforeText ?? null : null,
    beforeKind: place.mode === "edit" ? place.beforeKind ?? null : null,
    blob: place.blob ?? null,
  };

  let units: PasteUnit[] = [...plan.units];
  if (place.mode === "edit" && place.blockId) {
    const head = (place.head ?? "").trim();
    const tail = (place.tail ?? "").trim();
    // The head is the note's own text: it keeps the kind the note already had.
    if (head) units.unshift({ text: head, kind: place.beforeKind ?? inferKind(head) });
    if (tail) units.push({ text: tail, kind: inferKind(tail) });

    let prevId = place.blockId;
    let headingId: string | null = null;
    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      if (i === 0) {
        const edited = await api.editBlock(noteId, place.blockId, unit.text);
        const shaped = await shapeKind(api, noteId, edited, unit);
        prevId = shaped.id;
        headingId = unit.heading ? shaped.id : null;
        continue;
      }
      let block: ThoughtBlockView;
      if (headingId) {
        block = await api.branchBlock(noteId, headingId, unit.text);
      } else if (place.nested) {
        block = await api.branchBlock(noteId, place.blockId, unit.text);
      } else {
        block = await siblingAfter(api, noteId, prevId, unit.text);
      }
      block = await shapeKind(api, noteId, block, unit);
      created.push(block.id);
      prevId = block.id;
      if (unit.heading) headingId = block.id;
    }
    return receipt;
  }

  // A new draft row: the units become new notes at the row's place.
  const anchorId = place.blockId;
  let prevId: string | null = null;
  let headingId: string | null = null;
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    let block: ThoughtBlockView;
    if (headingId) {
      block = await api.branchBlock(noteId, headingId, unit.text);
    } else if (place.mode === "child" && anchorId) {
      block = await api.branchBlock(noteId, anchorId, unit.text);
    } else if (place.mode === "sibling" && anchorId) {
      block = await siblingAfter(api, noteId, prevId ?? anchorId, unit.text);
    } else if (prevId) {
      block = await siblingAfter(api, noteId, prevId, unit.text);
    } else {
      block = await api.insertBlock(noteId, 0, unit.text);
    }
    block = await shapeKind(api, noteId, block, unit);
    created.push(block.id);
    prevId = block.id;
    if (unit.heading) headingId = block.id;
    if (i === 0) receipt.blockId = block.id;
  }
  return receipt;
}

/** Put the note back the way it was before the paste (undo), or fold the paste into one note. */
export async function revertPaste(
  api: ThoughtBackend,
  receipt: PasteReceipt,
  mode: "undo" | "blob",
): Promise<void> {
  // "Paste as one note" keeps the first note and folds the rest into it; undo removes every note.
  const keepFirst = mode === "blob" && receipt.fresh && receipt.blockId != null;
  const drop = keepFirst ? receipt.created.filter((id) => id !== receipt.blockId) : receipt.created;
  for (const id of [...drop].reverse()) {
    try {
      await api.deleteBlock(receipt.noteId, id);
    } catch {
      /* already gone */
    }
  }
  if (receipt.blockId != null) {
    const text = mode === "blob" ? receipt.blob ?? receipt.beforeText : receipt.beforeText;
    if (text != null && text.trim()) {
      try {
        await api.editBlock(receipt.noteId, receipt.blockId, text);
      } catch {
        /* the block was removed underneath us */
      }
      const kind = receipt.beforeKind ?? "plain";
      if (kind !== "heading") {
        try {
          await api.setKind(receipt.noteId, receipt.blockId, kind);
        } catch {
          /* kind stays as the text reads */
        }
      }
    }
  }
}
