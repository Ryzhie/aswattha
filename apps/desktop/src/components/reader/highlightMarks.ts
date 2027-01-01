// Character-offset anchors for text highlights in a reading surface (W56).
// A highlight is stored as `c<chapter>:<start>:<end>` (reflow) or
// `p<page>:<start>:<end>` (pages) over the plain text of the rendered chapter;
// these helpers resolve a DOM selection to those offsets and paint the stored
// ranges back as <mark> elements.

export interface MarkRange {
  id: string;
  start: number;
  end: number;
  /** Any CSS colour/hue for the underline + wash. */
  hue: string;
  active?: boolean;
}

export interface OffsetRange {
  start: number;
  end: number;
  text: string;
}

interface TextSpan {
  node: Text;
  start: number;
  end: number;
}

function textSpans(root: HTMLElement): TextSpan[] {
  const out: TextSpan[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let n = walker.nextNode();
  while (n) {
    const node = n as Text;
    const len = node.nodeValue?.length ?? 0;
    if (len > 0) {
      out.push({ node, start: pos, end: pos + len });
      pos += len;
    }
    n = walker.nextNode();
  }
  return out;
}

/** Offsets of a DOM Range inside `root`, measured in text content characters. */
export function offsetsOfRange(root: HTMLElement, range: Range): OffsetRange | null {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const pre = document.createRange();
  pre.selectNodeContents(root);
  const startRange = pre.cloneRange();
  try {
    startRange.setEnd(range.startContainer, range.startOffset);
  } catch {
    return null;
  }
  const start = startRange.toString().length;
  const endRange = pre.cloneRange();
  try {
    endRange.setEnd(range.endContainer, range.endOffset);
  } catch {
    return null;
  }
  const end = endRange.toString().length;
  const text = range.toString();
  if (end <= start || !text.trim()) return null;
  return { start, end, text };
}

/** Put the root's text back to plain text (unwrap every highlight mark). */
export function clearMarks(root: HTMLElement): void {
  root.querySelectorAll("mark.br-hl").forEach((m) => {
    const parent = m.parentNode;
    if (!parent) return;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
  });
  root.normalize();
}

/** Wrap every stored range as a <mark class="br-hl" data-hid>. */
export function paintMarks(root: HTMLElement, ranges: MarkRange[]): void {
  clearMarks(root);
  const valid = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  if (valid.length === 0) return;
  const spans = textSpans(root);
  for (const span of spans) {
    const hits = valid.filter((r) => r.start < span.end && r.end > span.start);
    if (hits.length === 0) continue;
    const node = span.node;
    const full = node.nodeValue ?? "";
    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const r of hits) {
      const from = Math.max(0, r.start - span.start);
      const to = Math.min(full.length, r.end - span.start);
      if (to <= cursor) continue;
      const start = Math.max(cursor, from);
      if (start > cursor) frag.appendChild(document.createTextNode(full.slice(cursor, start)));
      const mark = document.createElement("mark");
      mark.className = `br-hl ${r.active ? "on" : ""}`;
      mark.dataset.hid = r.id;
      mark.style.setProperty("--c", r.hue);
      mark.textContent = full.slice(start, to);
      frag.appendChild(mark);
      cursor = to;
    }
    if (cursor < full.length) frag.appendChild(document.createTextNode(full.slice(cursor)));
    node.parentNode?.replaceChild(frag, node);
  }
}

export interface ParsedLocation {
  kind: "chapter" | "page";
  index: number;
  start: number;
  end: number;
}

export function parseHighlightLocation(location: string | null | undefined): ParsedLocation | null {
  if (!location) return null;
  const m = /^([cp])(\d+):(\d+):(\d+)/.exec(location);
  if (!m) return null;
  const kind = m[1] === "p" ? "page" : "chapter";
  const index = Number(m[2]) - (kind === "page" ? 1 : 0);
  const start = Number(m[3]);
  const end = Number(m[4]);
  if (!Number.isFinite(index) || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { kind, index, start, end };
}

export function formatHighlightLocation(kind: "chapter" | "page", chapterIndex: number, page: number | null, start: number, end: number): string {
  return kind === "page" ? `p${page ?? chapterIndex + 1}:${start}:${end}` : `c${chapterIndex}:${start}:${end}`;
}

/**
 * Find a quote inside a chapter's plain text, ignoring whitespace differences
 * (line breaks vs spaces). Returns offsets in the original text.
 */
export function findQuoteOffsets(text: string, quote: string): { start: number; end: number } | null {
  const q = quote.replace(/\s+/g, " ").trim();
  if (!q || !text) return null;
  const norm: string[] = [];
  const map: number[] = [];
  let prevSpace = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (prevSpace) continue;
      norm.push(" ");
      map.push(i);
      prevSpace = true;
    } else {
      norm.push(ch);
      map.push(i);
      prevSpace = false;
    }
  }
  const hay = norm.join("");
  const idx = hay.indexOf(q);
  if (idx >= 0) {
    const start = map[idx];
    const last = map[idx + q.length - 1];
    if (start !== undefined && last !== undefined) return { start, end: last + 1 };
  }
  // W96 — a PDF's text items break lines without a space ("thinking" +
  // "about"), so a second pass matches with all whitespace removed.
  const compact = (src: string) => {
    let chars = "";
    const pos: number[] = [];
    for (let i = 0; i < src.length; i++) {
      if (/\s/.test(src[i])) continue;
      chars += src[i];
      pos.push(i);
    }
    return { chars, pos };
  };
  const tight = q.replace(/\s+/g, "");
  if (!tight) return null;
  const { chars, pos } = compact(text);
  const at = chars.indexOf(tight);
  if (at < 0) return null;
  const start = pos[at];
  const last = pos[at + tight.length - 1];
  if (start === undefined || last === undefined) return null;
  return { start, end: last + 1 };
}
