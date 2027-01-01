// Inline marks — a faithful TypeScript mirror of `aswattha-core/src/marks.rs`.
//
// Canonical syntax lives in the block's Markdown text:
//   **bold**  *italic*  ***bold italic***  ~~strikethrough~~  <u>underline</u>
//   `code`  [label](url)  [[target]]  [[target|label]]  ![[target]]
//   ==highlight==  ==colour:highlight==  {colour:text}
//
// `parseMarks` returns byte-offset spans identical to the Rust `MarkSpan`
// (start/end = content, raw_start/raw_end = full syntax including delimiters).
// `applyMark` / `applyLink` / `applyWikilink` mirror the core's wrapping rules.
// The `*Local` helpers work in UTF-16 indices for the editor's textarea.

import { byteToUtf16, cpUtf8Len, utf16ToByte, utf8Len } from "./bytes";
import type { MarkKind, MarkSpan } from "./types";

export const PALETTE = [
  "gray",
  "brown",
  "orange",
  "amber",
  "yellow",
  "green",
  "teal",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "pink",
  "red",
  "rose",
] as const;

export const PALETTE_HEX: Record<string, string> = {
  gray: "#a6a299",
  brown: "#c28b7a",
  orange: "#c28b7a",
  amber: "#c6a967",
  yellow: "#c3a76a",
  green: "#82b28f",
  teal: "#78b5af",
  sky: "#77a6bb",
  blue: "#7c99c0",
  indigo: "#8087ca",
  violet: "#a18fc5",
  purple: "#a18ec8",
  pink: "#c7859a",
  red: "#c18585",
  rose: "#c4869a",
};

/** The five highlight colours shown in the toolbar (rev-3 design tokens). */
export const HIGHLIGHT_COLORS = ["amber", "green", "sky", "violet", "rose"] as const;

/** The five text colours shown in the toolbar (accent slot = indigo, then sky/green/amber/rose). */
export const TEXT_COLOR_NAMES = ["indigo", "sky", "green", "amber", "rose"] as const;

export function isPaletteColor(name: string): boolean {
  return (PALETTE as readonly string[]).includes(name.trim().toLowerCase());
}

export function normalizeColor(name: string): string | null {
  const lower = name.trim().toLowerCase();
  return isPaletteColor(lower) ? lower : null;
}

class Scanner {
  chars: string[];
  offsets: number[];
  len: number;
  constructor(public text: string) {
    this.chars = Array.from(text);
    this.offsets = [];
    let b = 0;
    for (const ch of this.chars) {
      this.offsets.push(b);
      b += cpUtf8Len(ch.codePointAt(0)!);
    }
    this.offsets.push(b);
    this.len = b;
  }
  bo(charIdx: number): number {
    return this.offsets[charIdx] ?? this.len;
  }
  slice(from: number, to: number): string {
    if (from >= to || from >= this.chars.length) return "";
    return this.chars.slice(from, Math.min(to, this.chars.length)).join("");
  }
}

function runLen(sc: Scanner, i: number, to: number, ch: string): number {
  let n = 0;
  while (i + n < to && sc.chars[i + n] === ch) n++;
  return n;
}

function findCodeClose(sc: Scanner, from: number, to: number, n: number): number | null {
  let j = from;
  while (j < to) {
    if (sc.chars[j] === "`") {
      const m = runLen(sc, j, to, "`");
      if (m === n) return j;
      j += m;
    } else {
      j++;
    }
  }
  return null;
}

function findDoubleClose(sc: Scanner, from: number, to: number): number | null {
  let j = from;
  while (j + 1 < to) {
    if (sc.chars[j] === "\n") return null;
    if (sc.chars[j] === "]" && sc.chars[j + 1] === "]") return j;
    j++;
  }
  return null;
}

function splitWikilink(inner: string): [string, string] {
  const pipe = inner.indexOf("|");
  let target: string;
  let label: string;
  if (pipe === -1) {
    target = inner.trim();
    label = target;
  } else {
    target = inner.slice(0, pipe).trim();
    label = inner.slice(pipe + 1).trim();
  }
  if (!label) label = target;
  return [target, label];
}

function findSequence(sc: Scanner, from: number, to: number, pat: string): number | null {
  const p = Array.from(pat);
  let j = from;
  while (j + p.length <= to) {
    if (sc.chars[j] === "\\") {
      j += 2;
      continue;
    }
    let ok = true;
    for (let k = 0; k < p.length; k++) {
      if (sc.chars[j + k] !== p[k]) {
        ok = false;
        break;
      }
    }
    if (ok) return j;
    j++;
  }
  return null;
}

function findItalicClose(sc: Scanner, from: number, to: number): number | null {
  let j = from;
  while (j < to) {
    const c = sc.chars[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") {
      const n = runLen(sc, j, to, "`");
      const close = findCodeClose(sc, j + n, to, n);
      if (close !== null) {
        j = close + n;
        continue;
      }
      j += n;
      continue;
    }
    if (c === "*") {
      if (j + 1 < to && sc.chars[j + 1] === "*") {
        j += 2;
        continue;
      }
      return j;
    }
    j++;
  }
  return null;
}

function findDoubleTildeClose(sc: Scanner, from: number, to: number): number | null {
  let j = from;
  while (j < to) {
    const c = sc.chars[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") {
      const n = runLen(sc, j, to, "`");
      const close = findCodeClose(sc, j + n, to, n);
      if (close !== null) {
        j = close + n;
        continue;
      }
      j += n;
      continue;
    }
    if (c === "~") {
      const n = runLen(sc, j, to, "~");
      if (n === 2) return j;
      j += n;
      continue;
    }
    j++;
  }
  return null;
}

function splitColorPrefix(inner: string): { color: string | null; offset: number } {
  const colon = inner.indexOf(":");
  if (colon !== -1) {
    const name = inner.slice(0, colon);
    const n = name.trim().toLowerCase();
    if (isPaletteColor(n)) {
      return { color: n, offset: name.length + 1 };
    }
  }
  return { color: null, offset: 0 };
}

function scanColor(sc: Scanner, start: number, to: number): { color: string; contentStart: number; close: number } | null {
  let j = start + 1;
  let name = "";
  while (j < to && sc.chars[j] !== ":" && sc.chars[j] !== "}" && sc.chars[j] !== "\n" && name.length < 16) {
    name += sc.chars[j];
    j++;
  }
  if (j >= to || sc.chars[j] !== ":") return null;
  const lower = name.trim().toLowerCase();
  if (!isPaletteColor(lower)) return null;
  const contentStart = j + 1;
  let k = contentStart;
  while (k < to) {
    if (sc.chars[k] === "\\") {
      k += 2;
      continue;
    }
    if (sc.chars[k] === "}") return { color: lower, contentStart, close: k };
    k++;
  }
  return null;
}

function scanLink(sc: Scanner, start: number, to: number): { labelClose: number; parenClose: number; url: string } | null {
  let i = start + 1;
  let depth = 0;
  while (i < to) {
    const c = sc.chars[i];
    if (c === "\\") {
      i += 2;
    } else if (c === "[") {
      depth++;
      i++;
    } else if (c === "]") {
      if (depth === 0) {
        if (i + 1 >= to || sc.chars[i + 1] !== "(") return null;
        const labelClose = i;
        let j = i + 2;
        let parens = 0;
        while (j < to) {
          const d = sc.chars[j];
          if (d === "\\") {
            j += 2;
          } else if (d === "(") {
            parens++;
            j++;
          } else if (d === ")") {
            if (parens === 0) {
              return { labelClose, parenClose: j, url: sc.slice(i + 2, j) };
            }
            parens--;
            j++;
          } else if (d === "\n") {
            return null;
          } else {
            j++;
          }
        }
        return null;
      }
      depth--;
      i++;
    } else if (c === "\n") {
      return null;
    } else {
      i++;
    }
  }
  return null;
}

function parseSegment(sc: Scanner, from: number, to: number, out: MarkSpan[]): string {
  let plain = "";
  const end = Math.min(to, sc.chars.length);
  let i = from;
  const push = (span: Omit<MarkSpan, "text">, text: string) => {
    out.push({ ...span, text });
  };
  while (i < end) {
    const c = sc.chars[i];
    if (c === "\\" && i + 1 < end) {
      plain += sc.chars[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const n = runLen(sc, i, end, "`");
      const close = findCodeClose(sc, i + n, end, n);
      if (close !== null) {
        const content = sc.slice(i + n, close);
        push(
          {
            kind: "code",
            start: sc.bo(i + n),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + n),
            color: null,
            target: null,
          },
          content,
        );
        plain += content;
        i = close + n;
        continue;
      }
      plain += sc.slice(i, i + n);
      i += n;
      continue;
    }
    if (c === "!" && i + 2 < end && sc.chars[i + 1] === "[" && sc.chars[i + 2] === "[") {
      const close = findDoubleClose(sc, i + 3, end);
      if (close !== null) {
        const inner = sc.slice(i + 3, close);
        const [target, label] = splitWikilink(inner);
        push(
          {
            kind: "embed",
            start: sc.bo(i + 3),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + 2),
            color: null,
            target,
          },
          label,
        );
        plain += label;
        i = close + 2;
        continue;
      }
    }
    if (c === "[" && i + 1 < end && sc.chars[i + 1] === "[") {
      const close = findDoubleClose(sc, i + 2, end);
      if (close !== null) {
        const inner = sc.slice(i + 2, close);
        const [target, label] = splitWikilink(inner);
        push(
          {
            kind: "wikilink",
            start: sc.bo(i + 2),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + 2),
            color: null,
            target,
          },
          label,
        );
        plain += label;
        i = close + 2;
        continue;
      }
    }
    if (c === "[") {
      const link = scanLink(sc, i, end);
      if (link) {
        const nested: MarkSpan[] = [];
        const labelPlain = parseSegment(sc, i + 1, link.labelClose, nested);
        push(
          {
            kind: "link",
            start: sc.bo(i + 1),
            end: sc.bo(link.labelClose),
            raw_start: sc.bo(i),
            raw_end: sc.bo(link.parenClose + 1),
            color: null,
            target: link.url,
          },
          labelPlain,
        );
        out.push(...nested);
        plain += labelPlain;
        i = link.parenClose + 1;
        continue;
      }
    }
    if (c === "*" && i + 2 < end && sc.chars[i + 1] === "*" && sc.chars[i + 2] === "*") {
      const close = findSequence(sc, i + 3, end, "***");
      if (close !== null && close > i + 3) {
        const nested: MarkSpan[] = [];
        const innerPlain = parseSegment(sc, i + 3, close, nested);
        push(
          {
            kind: "bold",
            start: sc.bo(i + 3),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + 3),
            color: null,
            target: null,
          },
          innerPlain,
        );
        push(
          {
            kind: "italic",
            start: sc.bo(i + 3),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + 3),
            color: null,
            target: null,
          },
          innerPlain,
        );
        out.push(...nested);
        plain += innerPlain;
        i = close + 3;
        continue;
      }
    }
    if (c === "*" && i + 1 < end && sc.chars[i + 1] === "*") {
      const close = findSequence(sc, i + 2, end, "**");
      if (close !== null && close > i + 2) {
        const nested: MarkSpan[] = [];
        const innerPlain = parseSegment(sc, i + 2, close, nested);
        push(
          {
            kind: "bold",
            start: sc.bo(i + 2),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + 2),
            color: null,
            target: null,
          },
          innerPlain,
        );
        out.push(...nested);
        plain += innerPlain;
        i = close + 2;
        continue;
      }
      plain += "*";
      i++;
      continue;
    }
    if (c === "*") {
      const close = findItalicClose(sc, i + 1, end);
      if (close !== null && close > i + 1) {
        const nested: MarkSpan[] = [];
        const innerPlain = parseSegment(sc, i + 1, close, nested);
        push(
          {
            kind: "italic",
            start: sc.bo(i + 1),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + 1),
            color: null,
            target: null,
          },
          innerPlain,
        );
        out.push(...nested);
        plain += innerPlain;
        i = close + 1;
        continue;
      }
      plain += "*";
      i++;
      continue;
    }
    if (c === "~") {
      const run = runLen(sc, i, end, "~");
      if (run === 2) {
        const close = findDoubleTildeClose(sc, i + 2, end);
        if (close !== null && close > i + 2) {
          const nested: MarkSpan[] = [];
          const innerPlain = parseSegment(sc, i + 2, close, nested);
          push(
            {
              kind: "strikethrough",
              start: sc.bo(i + 2),
              end: sc.bo(close),
              raw_start: sc.bo(i),
              raw_end: sc.bo(close + 2),
              color: null,
              target: null,
            },
            innerPlain,
          );
          out.push(...nested);
          plain += innerPlain;
          i = close + 2;
          continue;
        }
      }
      plain += sc.slice(i, i + run);
      i += run;
      continue;
    }
    if (c === "<" && i + 2 < end && sc.chars[i + 1] === "u" && sc.chars[i + 2] === ">") {
      const close = findSequence(sc, i + 3, end, "</u>");
      if (close !== null && close > i + 3) {
        const nested: MarkSpan[] = [];
        const innerPlain = parseSegment(sc, i + 3, close, nested);
        push(
          {
            kind: "underline",
            start: sc.bo(i + 3),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + 4),
            color: null,
            target: null,
          },
          innerPlain,
        );
        out.push(...nested);
        plain += innerPlain;
        i = close + 4;
        continue;
      }
    }
    if (c === "=" && i + 1 < end && sc.chars[i + 1] === "=") {
      const close = findSequence(sc, i + 2, end, "==");
      if (close !== null && close > i + 2) {
        const inner = sc.slice(i + 2, close);
        const { color, offset } = splitColorPrefix(inner);
        const contentStart = i + 2 + offset;
        const nested: MarkSpan[] = [];
        const innerPlain = parseSegment(sc, contentStart, close, nested);
        push(
          {
            kind: "highlight",
            start: sc.bo(contentStart),
            end: sc.bo(close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(close + 2),
            color,
            target: null,
          },
          innerPlain,
        );
        out.push(...nested);
        plain += innerPlain;
        i = close + 2;
        continue;
      }
      plain += "=";
      i++;
      continue;
    }
    if (c === "{") {
      const scanned = scanColor(sc, i, end);
      if (scanned) {
        const nested: MarkSpan[] = [];
        const innerPlain = parseSegment(sc, scanned.contentStart, scanned.close, nested);
        push(
          {
            kind: "color",
            start: sc.bo(scanned.contentStart),
            end: sc.bo(scanned.close),
            raw_start: sc.bo(i),
            raw_end: sc.bo(scanned.close + 1),
            color: scanned.color,
            target: null,
          },
          innerPlain,
        );
        out.push(...nested);
        plain += innerPlain;
        i = scanned.close + 1;
        continue;
      }
    }
    plain += c;
    i++;
  }
  return plain;
}

export function parseMarks(text: string): MarkSpan[] {
  const sc = new Scanner(text);
  const out: MarkSpan[] = [];
  parseSegment(sc, 0, sc.chars.length, out);
  return out;
}

export function stripMarks(text: string): string {
  const sc = new Scanner(text);
  const out: MarkSpan[] = [];
  return parseSegment(sc, 0, sc.chars.length, out);
}

export function isMarkKind(value: string): value is MarkKind {
  return [
    "bold",
    "italic",
    "strikethrough",
    "underline",
    "code",
    "link",
    "wikilink",
    "embed",
    "highlight",
    "color",
  ].includes(value);
}

function validateRange(text: string, start: number, end: number): void {
  const len = utf8Len(text);
  if (start >= end || end > len) {
    throw new Error(`invalid mark range ${start}..${end} for text of length ${len}`);
  }
  // Byte offsets must lie on code point boundaries.
  let b = 0;
  let okStart = start === 0;
  let okEnd = end === 0;
  for (const ch of text) {
    if (b === start) okStart = true;
    if (b === end) okEnd = true;
    b += cpUtf8Len(ch.codePointAt(0)!);
  }
  if (b === start) okStart = true;
  if (b === end) okEnd = true;
  if (!okStart || !okEnd) {
    throw new Error("mark range must lie on character boundaries");
  }
}

function sliceBytes(text: string, start: number, end: number): string {
  return text.slice(byteToUtf16(text, start), byteToUtf16(text, end));
}

export interface WrapSyntax {
  open: string;
  close: string;
  /** Extra characters inserted between the opening delimiter and the selection. */
  pad: string;
}

export function wrapSyntaxFor(sel: string, kind: MarkKind, color?: string | null): WrapSyntax {
  switch (kind) {
    case "bold":
      return { open: "**", close: "**", pad: "" };
    case "italic":
      return { open: "*", close: "*", pad: "" };
    case "strikethrough":
      return { open: "~~", close: "~~", pad: "" };
    case "underline":
      return { open: "<u>", close: "</u>", pad: "" };
    case "code": {
      let maxRun = 0;
      let cur = 0;
      for (const ch of sel) {
        if (ch === "`") {
          cur++;
          if (cur > maxRun) maxRun = cur;
        } else {
          cur = 0;
        }
      }
      const ticks = "`".repeat(maxRun + 1);
      if (sel.startsWith("`") || sel.endsWith("`")) {
        return { open: ticks, close: ticks, pad: " " };
      }
      return { open: ticks, close: ticks, pad: "" };
    }
    case "highlight": {
      if (color) {
        const c = normalizeColor(color);
        if (!c) throw new Error(`unknown colour '${color}'`);
        return { open: `==${c}:`, close: "==", pad: "" };
      }
      return { open: "==", close: "==", pad: "" };
    }
    case "color": {
      if (!color) throw new Error("color mark requires a palette colour");
      const c = normalizeColor(color);
      if (!c) throw new Error(`unknown colour '${color}'`);
      return { open: `{${c}:`, close: "}", pad: "" };
    }
    default:
      throw new Error(`cannot wrap with mark kind ${kind}`);
  }
}

/** Wrap byte range `start..end` of `text` in a mark's syntax (mirrors core). */
export function applyMark(text: string, start: number, end: number, kind: MarkKind, color?: string | null): string {
  validateRange(text, start, end);
  const sel = sliceBytes(text, start, end);
  if (kind === "link") throw new Error("use applyLink for a markdown link");
  if (kind === "wikilink" || kind === "embed") throw new Error("use applyWikilink for wiki-links");
  const { open, close, pad } = wrapSyntaxFor(sel, kind, color);
  const wrapped = `${open}${pad}${sel}${pad}${close}`;
  const a = byteToUtf16(text, start);
  const b = byteToUtf16(text, end);
  return text.slice(0, a) + wrapped + text.slice(b);
}

export function applyLink(text: string, start: number, end: number, url: string): string {
  validateRange(text, start, end);
  const sel = sliceBytes(text, start, end);
  if (!url.trim()) throw new Error("link target cannot be empty");
  const a = byteToUtf16(text, start);
  const b = byteToUtf16(text, end);
  return `${text.slice(0, a)}[${sel}](${url.trim()})${text.slice(b)}`;
}

export function applyWikilink(text: string, start: number, end: number, target: string): string {
  validateRange(text, start, end);
  const sel = sliceBytes(text, start, end);
  const t = target.trim();
  if (!t) throw new Error("wiki-link target cannot be empty");
  const wrapped = sel.trim() === t ? `[[${t}]]` : `[[${t}|${sel}]]`;
  const a = byteToUtf16(text, start);
  const b = byteToUtf16(text, end);
  return text.slice(0, a) + wrapped + text.slice(b);
}

export interface LocalEdit {
  text: string;
  selStart: number;
  selEnd: number;
}

function coveringMark(text: string, selStartByte: number, selEndByte: number, kind: MarkKind): MarkSpan | null {
  let best: MarkSpan | null = null;
  for (const m of parseMarks(text)) {
    if (m.kind !== kind) continue;
    if (m.start <= selStartByte && m.end >= selEndByte) {
      if (!best || m.raw_end - m.raw_start < best.raw_end - best.raw_start) best = m;
    }
  }
  return best;
}

export interface MarkChange {
  from: number;
  to: number;
  insert: string;
}

export interface MarkPlan {
  changes: MarkChange[];
  selStart: number;
  selEnd: number;
}

export interface MarkActive {
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  underline: boolean;
  code: boolean;
  link: boolean;
  highlight: string | null;
  color: string | null;
  linkUrl: string | null;
}

export function applyChanges(text: string, changes: MarkChange[]): string {
  const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  let out = text;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const c = sorted[i];
    out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  }
  return out;
}

export function mapPosition(pos: number, changes: MarkChange[]): number {
  let delta = 0;
  for (const c of [...changes].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (c.to <= pos && !(c.from === c.to && c.from === pos)) {
      delta += c.insert.length - (c.to - c.from);
    } else if (c.from < pos && c.to > pos) {
      return c.from + delta + c.insert.length;
    } else if (c.from === pos && c.to > pos) {
      return c.from + delta;
    }
  }
  return pos + delta;
}

function removalPlan(text: string, selStart: number, selEnd: number, existing: MarkSpan, kind: MarkKind): MarkPlan {
  const rs = byteToUtf16(text, existing.raw_start);
  const cs = byteToUtf16(text, existing.start);
  const ce = byteToUtf16(text, existing.end);
  const re = byteToUtf16(text, existing.raw_end);
  const openRaw = text.slice(rs, cs);
  const closeRaw = text.slice(ce, re);
  let openLen = openRaw.length;
  let closeLen = closeRaw.length;
  if ((kind === "bold" || kind === "italic") && openRaw === "***" && closeRaw === "***") {
    // ***both***: removing bold leaves *italic*, removing italic leaves **bold**.
    openLen = kind === "bold" ? 2 : 1;
    closeLen = kind === "bold" ? 2 : 1;
  }
  const changes: MarkChange[] = [];
  if (openLen > 0) changes.push({ from: rs, to: rs + openLen, insert: "" });
  if (closeLen > 0) changes.push({ from: re - closeLen, to: re, insert: "" });
  return { changes, selStart: mapPosition(selStart, changes), selEnd: mapPosition(selEnd, changes) };
}

/**
 * Plan a toggle of `kind` over a UTF-16 selection: remove the covering mark,
 * recolour it, or wrap the selection in fresh syntax. Pure — callers apply the
 * returned changes to either a textarea string or a CodeMirror transaction.
 */
export function planToggleMark(
  text: string,
  selStart: number,
  selEnd: number,
  kind: MarkKind,
  color?: string | null,
): MarkPlan | null {
  if (selStart > selEnd || selEnd > text.length) return null;
  if (kind === "link" || kind === "wikilink" || kind === "embed") return null;
  const removeOnly = color === "none";
  let normColor: string | null = null;
  if (kind === "highlight" || kind === "color") {
    if (!removeOnly) {
      if (color == null) {
        if (kind === "color") return null;
        normColor = null;
      } else {
        normColor = normalizeColor(color);
        if (!normColor) return null;
      }
    }
  }
  const marks = parseMarks(text);
  const startByte = utf16ToByte(text, selStart);
  const endByte = utf16ToByte(text, selEnd);
  let existing: MarkSpan | null = null;
  for (const m of marks) {
    if (m.kind !== kind) continue;
    if (m.start <= startByte && m.end >= endByte) {
      if (!existing || m.raw_end - m.raw_start < existing.raw_end - existing.raw_start) existing = m;
    }
  }
  if (!existing && selEnd > selStart) {
    for (const m of marks) {
      if (m.kind !== kind) continue;
      if (m.raw_start >= startByte && m.raw_end <= endByte) {
        if (!existing || m.raw_end - m.raw_start < existing.raw_end - existing.raw_start) existing = m;
      }
    }
  }
  if (existing) {
    if (removeOnly) return removalPlan(text, selStart, selEnd, existing, kind);
    let remove = false;
    if (kind === "highlight") {
      remove = (existing.color ?? "amber") === (normColor ?? "amber");
    } else if (kind === "color") {
      remove = existing.color === normColor;
    } else {
      remove = true;
    }
    if (remove) return removalPlan(text, selStart, selEnd, existing, kind);
    const rs = byteToUtf16(text, existing.raw_start);
    const cs = byteToUtf16(text, existing.start);
    const ce = byteToUtf16(text, existing.end);
    const re = byteToUtf16(text, existing.raw_end);
    const content = text.slice(cs, ce);
    const { open, close } = wrapSyntaxFor(content, kind, normColor);
    const changes: MarkChange[] = [
      { from: rs, to: cs, insert: open },
      { from: ce, to: re, insert: close },
    ];
    return { changes, selStart: mapPosition(selStart, changes), selEnd: mapPosition(selEnd, changes) };
  }
  if (removeOnly) return null;
  if (selStart === selEnd) {
    if (kind === "highlight" || kind === "color") return null;
    const { open, close } = wrapSyntaxFor("", kind, null);
    const before = text.slice(Math.max(0, selStart - open.length), selStart);
    const after = text.slice(selStart, Math.min(text.length, selStart + close.length));
    const italicOnBold =
      kind === "italic" &&
      text.slice(Math.max(0, selStart - 2), selStart) === "**" &&
      text.slice(selStart, Math.min(text.length, selStart + 2)) === "**";
    if (before === open && after === close && !italicOnBold) {
      const changes: MarkChange[] = [
        { from: selStart - open.length, to: selStart, insert: "" },
        { from: selStart, to: selStart + close.length, insert: "" },
      ];
      return { changes, selStart: selStart - open.length, selEnd: selStart - open.length };
    }
    const changes: MarkChange[] = [{ from: selStart, to: selStart, insert: open + close }];
    const caret = selStart + open.length;
    return { changes, selStart: caret, selEnd: caret };
  }
  const selected = text.slice(selStart, selEnd);
  const { open, close, pad } = wrapSyntaxFor(selected, kind, normColor);
  const changes: MarkChange[] = [
    { from: selStart, to: selStart, insert: open + pad },
    { from: selEnd, to: selEnd, insert: pad + close },
  ];
  const innerStart = selStart + open.length + pad.length;
  return { changes, selStart: innerStart, selEnd: innerStart + selected.length };
}

/** Plan wrapping or re-targeting a Markdown link over a UTF-16 selection. */
export function planApplyLink(text: string, selStart: number, selEnd: number, url: string): MarkPlan | null {
  const u = url.trim();
  if (selStart >= selEnd || !u) return null;
  const startByte = utf16ToByte(text, selStart);
  const endByte = utf16ToByte(text, selEnd);
  const existing = coveringMark(text, startByte, endByte, "link");
  const selLen = selEnd - selStart;
  if (existing) {
    const rs = byteToUtf16(text, existing.raw_start);
    const re = byteToUtf16(text, existing.raw_end);
    const cs = byteToUtf16(text, existing.start);
    const ce = byteToUtf16(text, existing.end);
    const content = text.slice(cs, ce);
    const changes: MarkChange[] = [{ from: rs, to: re, insert: `[${content}](${u})` }];
    const newSelStart = rs + 1 + (selStart - cs);
    return { changes, selStart: newSelStart, selEnd: newSelStart + selLen };
  }
  const selected = text.slice(selStart, selEnd);
  const changes: MarkChange[] = [{ from: selStart, to: selEnd, insert: `[${selected}](${u})` }];
  return { changes, selStart: selStart + 1, selEnd: selStart + 1 + selLen };
}

/** Plan wrapping a selection as `[[target]]` / `[[target|label]]`. */
export function planApplyWikilink(text: string, selStart: number, selEnd: number, target: string): MarkPlan | null {
  const t = target.trim();
  if (selStart >= selEnd || !t) return null;
  const selected = text.slice(selStart, selEnd);
  const labeled = selected.trim() !== t;
  const wrapped = labeled ? `[[${t}|${selected}]]` : `[[${t}]]`;
  const labelStart = selStart + 2 + (labeled ? t.length + 1 : 0);
  return {
    changes: [{ from: selStart, to: selEnd, insert: wrapped }],
    selStart: labelStart,
    selEnd: labelStart + selected.length,
  };
}

/** Remove every mark that covers the selection (link included), one undoable step. */
export function planClearMarks(text: string, selStart: number, selEnd: number): MarkPlan | null {
  if (selStart >= selEnd) return null;
  let cur = text;
  let s = selStart;
  let e = selEnd;
  let changed = false;
  for (let pass = 0; pass < 10; pass++) {
    const active = activeMarksAt(cur, s, e);
    const kinds: MarkKind[] = ["code", "highlight", "color", "link", "bold", "italic", "strikethrough", "underline"];
    const kind = kinds.find((k) => {
      if (k === "bold") return active.bold;
      if (k === "italic") return active.italic;
      if (k === "strikethrough") return active.strikethrough;
      if (k === "underline") return active.underline;
      if (k === "code") return active.code;
      if (k === "highlight") return active.highlight !== null;
      if (k === "color") return active.color !== null;
      return active.link;
    });
    if (!kind) break;
    if (kind === "link") {
      const plan = removeLinkPlan(cur, s, e);
      if (!plan) break;
      cur = applyChanges(cur, plan.changes);
      s = plan.selStart;
      e = plan.selEnd;
      changed = true;
      continue;
    }
    const plan = planToggleMark(cur, s, e, kind, "none");
    if (!plan) break;
    cur = applyChanges(cur, plan.changes);
    s = plan.selStart;
    e = plan.selEnd;
    changed = true;
  }
  if (!changed) return null;
  return {
    changes: [{ from: 0, to: text.length, insert: cur }],
    selStart: s,
    selEnd: e,
  };
}

function removeLinkPlan(text: string, selStart: number, selEnd: number): MarkPlan | null {
  const existing = coveringMark(text, utf16ToByte(text, selStart), utf16ToByte(text, selEnd), "link");
  if (!existing) return null;
  const rs = byteToUtf16(text, existing.raw_start);
  const re = byteToUtf16(text, existing.raw_end);
  const cs = byteToUtf16(text, existing.start);
  const ce = byteToUtf16(text, existing.end);
  const content = text.slice(cs, ce);
  const changes: MarkChange[] = [{ from: rs, to: re, insert: content }];
  return { changes, selStart: mapPosition(selStart, changes), selEnd: mapPosition(selEnd, changes) };
}

/** Active marks covering a selection, for the toolbar's pressed state. */
export function activeMarksAt(text: string, selStart: number, selEnd: number): MarkActive {
  const a = Math.max(0, Math.min(selStart, text.length));
  const b = Math.max(a, Math.min(selEnd, text.length));
  const startByte = utf16ToByte(text, a);
  const endByte = utf16ToByte(text, b);
  const active: MarkActive = {
    bold: false,
    italic: false,
    strikethrough: false,
    underline: false,
    code: false,
    link: false,
    highlight: null,
    color: null,
    linkUrl: null,
  };
  let bestHl: MarkSpan | null = null;
  let bestFg: MarkSpan | null = null;
  for (const m of parseMarks(text)) {
    const contentCovers = m.start <= startByte && m.end >= endByte && (b > a || (startByte >= m.start && startByte <= m.end));
    const rawCovers = b > a && m.raw_start >= startByte && m.raw_end <= endByte;
    if (!contentCovers && !rawCovers) continue;
    switch (m.kind) {
      case "bold":
        active.bold = true;
        break;
      case "italic":
        active.italic = true;
        break;
      case "strikethrough":
        active.strikethrough = true;
        break;
      case "underline":
        active.underline = true;
        break;
      case "code":
        active.code = true;
        break;
      case "link":
        active.link = true;
        active.linkUrl = m.target ?? null;
        break;
      case "highlight":
        if (!bestHl || m.raw_end - m.raw_start < bestHl.raw_end - bestHl.raw_start) bestHl = m;
        break;
      case "color":
        if (!bestFg || m.raw_end - m.raw_start < bestFg.raw_end - bestFg.raw_start) bestFg = m;
        break;
    }
  }
  if (bestHl) active.highlight = bestHl.color ?? "amber";
  if (bestFg) active.color = bestFg.color ?? null;
  return active;
}

/**
 * Toggle a mark over a UTF-16 selection. If a mark of the same kind already
 * covers the selection it is removed (or recoloured for highlight/colour);
 * otherwise the selection is wrapped. Returns the new text and selection.
 */
export function toggleMarkAt(
  text: string,
  selStart: number,
  selEnd: number,
  kind: MarkKind,
  color?: string | null,
): LocalEdit | null {
  const plan = planToggleMark(text, selStart, selEnd, kind, color);
  if (!plan) return null;
  return { text: applyChanges(text, plan.changes), selStart: plan.selStart, selEnd: plan.selEnd };
}

/** Wrap or re-target a Markdown link over a UTF-16 selection. */
export function applyLinkAt(text: string, selStart: number, selEnd: number, url: string): LocalEdit | null {
  const plan = planApplyLink(text, selStart, selEnd, url);
  if (!plan) return null;
  return { text: applyChanges(text, plan.changes), selStart: plan.selStart, selEnd: plan.selEnd };
}

/** URL of an existing link mark covering the selection, if any. */
export function linkUrlAt(text: string, selStart: number, selEnd: number): string | null {
  const startByte = utf16ToByte(text, selStart);
  const endByte = utf16ToByte(text, selEnd);
  const existing = coveringMark(text, startByte, endByte, "link");
  return existing?.target ?? null;
}
