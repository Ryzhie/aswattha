// W96 — annotation anchors on a PDF page. A page annotation is a book
// highlight with a style of its own and a locator that carries the geometry,
// in page-normalised coordinates (0–1 of the page's width and height) so it
// lands in the same place at every zoom:
//
//   text      p<page>:<start>:<end>            offsets into the page text layer
//   ink       p<page>:ink:<brush>:<color>:<size>:<x>,<y> <x>,<y> …
//   note      p<page>:note:<x>,<y>             a sticky pin on the page
//   snapshot  p<page>:snap:<x>,<y>,<w>,<h>     the crop that went to a board
//
// Pages are 1-based in the locator (matching W56 highlights), 0-based in the
// parsed result.

import { isInkBrush, isInkColor, isInkSize, type InkBrush, type InkColor, type InkSize } from "../../canvas/ink";

export interface PdfRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PdfAnnotation =
  | { kind: "text"; page: number; start: number; end: number }
  | { kind: "ink"; page: number; brush: InkBrush; color: InkColor; size: InkSize; points: [number, number][] }
  | { kind: "note"; page: number; x: number; y: number }
  | { kind: "snapshot"; page: number; x: number; y: number; w: number; h: number };

const round = (n: number) => Math.round(n * 10000) / 10000;

function parseNum(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function parsePdfLocation(location: string | null | undefined): PdfAnnotation | null {
  if (!location) return null;
  const m = /^p(\d+):(.*)$/.exec(location);
  if (!m) return null;
  const page = Number(m[1]) - 1;
  const rest = m[2];
  if (!Number.isFinite(page) || page < 0) return null;

  if (rest.startsWith("ink:")) {
    const parts = rest.split(":");
    if (parts.length < 5) return null;
    const [, brush, color, size, coords] = parts;
    if (!isInkBrush(brush) || !isInkColor(color) || !isInkSize(size)) return null;
    const points: [number, number][] = [];
    for (const pair of coords.trim().split(/\s+/)) {
      const [px, py] = pair.split(",").map((v) => parseNum(v));
      if (px === undefined || py === undefined || px === null || py === null) return null;
      points.push([px, py]);
    }
    if (points.length === 0) return null;
    return { kind: "ink", page, brush, color, size, points };
  }

  if (rest.startsWith("note:")) {
    const [x, y] = rest.slice(5).split(",").map((v) => parseNum(v));
    if (x == null || y == null) return null;
    return { kind: "note", page, x, y };
  }

  if (rest.startsWith("snap:")) {
    const [x, y, w, h] = rest.slice(5).split(",").map((v) => parseNum(v));
    if (x == null || y == null || w == null || h == null) return null;
    return { kind: "snapshot", page, x, y, w, h };
  }

  const nums = rest.split(":");
  if (nums.length === 2) {
    const start = parseNum(nums[0]);
    const end = parseNum(nums[1]);
    if (start == null || end == null || end <= start) return null;
    return { kind: "text", page, start, end };
  }
  return null;
}

export function inkLocation(page: number, brush: InkBrush, color: InkColor, size: InkSize, points: [number, number][]): string {
  const coords = points.map(([x, y]) => `${round(x)},${round(y)}`).join(" ");
  return `p${page}:ink:${brush}:${color}:${size}:${coords}`;
}

export function noteLocation(page: number, x: number, y: number): string {
  return `p${page}:note:${round(x)},${round(y)}`;
}

export function snapshotLocation(page: number, rect: PdfRect): string {
  return `p${page}:snap:${round(rect.x)},${round(rect.y)},${round(rect.w)},${round(rect.h)}`;
}

/** Which page (0-based) any stored highlight or annotation sits on. */
export function pageOfLocation(location: string | null | undefined): number | null {
  if (!location) return null;
  const p = /^p(\d+):/.exec(location);
  if (p) return Math.max(0, Number(p[1]) - 1);
  const c = /^c(\d+):/.exec(location);
  return c ? Math.max(0, Number(c[1])) : null;
}

/** Clamp a normalised rect to the page. */
export function clampRect(rect: PdfRect): PdfRect {
  const x = round(Math.min(Math.max(0, rect.x), 1));
  const y = round(Math.min(Math.max(0, rect.y), 1));
  const w = round(Math.min(Math.max(0, rect.w), 1 - x));
  const h = round(Math.min(Math.max(0, rect.h), 1 - y));
  return { x, y, w, h };
}

/** Normalise a drag between two page-space points into a positive rect. */
export function rectFromPoints(ax: number, ay: number, bx: number, by: number): PdfRect {
  return clampRect({ x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) });
}
