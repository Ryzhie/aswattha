// W86 — board ink. One place for the brushes, nib sizes and colours a stroke
// is made with, the per-board / per-session choice, and the selection rule:
// ink never selects itself while it is being drawn.

import type { BoardItem, ItemMap, Point, StrokeItem } from "./model";

export type InkBrush = "pen" | "pencil" | "marker" | "highlighter" | "eraser";
export type InkSize = "s" | "m" | "l";
export type InkColor = "ink" | "accent" | "green" | "rose" | "sky" | "violet" | "amber" | "teal";

export interface InkPrefs {
  brush: InkBrush;
  color: InkColor;
  size: InkSize;
}

export const DEFAULT_INK: InkPrefs = { brush: "pen", color: "ink", size: "m" };

export type InkGlyph = "pen" | "pencil" | "marker" | "highlighter" | "eraser";

export const INK_BRUSHES: { id: InkBrush; label: string; hint: string; glyph: InkGlyph }[] = [
  { id: "pen", label: "Pen", hint: "clean line", glyph: "pen" },
  { id: "pencil", label: "Pencil", hint: "graphite grain", glyph: "pencil" },
  { id: "marker", label: "Marker", hint: "wider, softer", glyph: "marker" },
  { id: "highlighter", label: "Highlighter", hint: "translucent, under text", glyph: "highlighter" },
  { id: "eraser", label: "Eraser", hint: "removes a stroke", glyph: "eraser" },
];

export const INK_SIZES: { id: InkSize; label: string; scale: number; dot: number }[] = [
  { id: "s", label: "S", scale: 0.7, dot: 4 },
  { id: "m", label: "M", scale: 1, dot: 6 },
  { id: "l", label: "L", scale: 1.45, dot: 9 },
];

/** The palette-B hues a stroke can take: a neutral ink, the accent, and the
 *  six role hues. Each is a CSS custom property read at paint time. */
export const INK_COLORS: { id: InkColor; label: string; cssVar: string }[] = [
  { id: "ink", label: "Ink", cssVar: "--ink-2" },
  { id: "accent", label: "Accent", cssVar: "--accent-mark" },
  { id: "green", label: "Green", cssVar: "--green-mark" },
  { id: "rose", label: "Rose", cssVar: "--rose-mark" },
  { id: "sky", label: "Sky", cssVar: "--sky-mark" },
  { id: "violet", label: "Violet", cssVar: "--violet-mark" },
  { id: "amber", label: "Amber", cssVar: "--amber-mark" },
  { id: "teal", label: "Teal", cssVar: "--teal-mark" },
];

export function isInkBrush(value: unknown): value is InkBrush {
  return typeof value === "string" && INK_BRUSHES.some((b) => b.id === value);
}

export function isInkSize(value: unknown): value is InkSize {
  return typeof value === "string" && INK_SIZES.some((s) => s.id === value);
}

export function isInkColor(value: unknown): value is InkColor {
  return typeof value === "string" && INK_COLORS.some((c) => c.id === value);
}

export function inkCssVar(color: InkColor | undefined): string {
  return INK_COLORS.find((c) => c.id === color)?.cssVar ?? INK_COLORS[0].cssVar;
}

// ── Brush rendering presets ──────────────────────────────────────────────

export interface BrushPreset {
  /** world-space nib width at 100% zoom */
  width: number;
  alpha: number;
  /** highlighter sits under the text; every other brush sits over the cards */
  layer: "under" | "over";
  /** pencil draws as a few jittered graphite strands */
  texture: boolean;
  /** marker gets a soft halo pass around its core */
  soft: boolean;
}

const BASE_WIDTH: Record<Exclude<InkBrush, "eraser">, number> = {
  pen: 2.2,
  pencil: 1.7,
  marker: 4.4,
  highlighter: 13,
};

const BASE_ALPHA: Record<Exclude<InkBrush, "eraser">, number> = {
  pen: 0.95,
  pencil: 0.9,
  marker: 0.78,
  highlighter: 0.34,
};

export function sizeScale(size: InkSize | undefined): number {
  return INK_SIZES.find((s) => s.id === size)?.scale ?? 1;
}

export function brushPreset(brush: InkBrush, size: InkSize | undefined = "m", scaleOverride?: number): BrushPreset {
  const scale = scaleOverride ?? sizeScale(size);
  if (brush === "eraser") {
    return { width: 0, alpha: 0, layer: "over", texture: false, soft: false };
  }
  const width = Math.round(BASE_WIDTH[brush] * scale * 100) / 100;
  return {
    width,
    alpha: BASE_ALPHA[brush],
    layer: brush === "highlighter" ? "under" : "over",
    texture: brush === "pencil",
    soft: brush === "marker",
  };
}

export function strokeBrush(stroke: StrokeItem): InkBrush {
  return stroke.payload.brush ?? "pen";
}

export function strokeWidth(stroke: StrokeItem): number {
  if (typeof stroke.payload.width === "number" && stroke.payload.width > 0) return stroke.payload.width;
  return brushPreset(strokeBrush(stroke), stroke.payload.size ?? "m").width;
}

// ── Preference persistence (per board, and the session's last choice) ────

const GLOBAL_KEY = "aswattha.board.ink";
const boardKey = (boardId: string) => `aswattha.board.ink.${boardId}`;

type StorageLike = Pick<Storage, "getItem" | "setItem"> | null | undefined;

function defaultStorage(): StorageLike {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readJson(storage: StorageLike, key: string): Record<string, unknown> | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function sanitizeInkPrefs(raw: Record<string, unknown> | null, base: InkPrefs = DEFAULT_INK): InkPrefs {
  if (!raw) return { ...base };
  return {
    brush: isInkBrush(raw.brush) ? raw.brush : base.brush,
    color: isInkColor(raw.color) ? raw.color : base.color,
    size: isInkSize(raw.size) ? raw.size : base.size,
  };
}

/** This board's ink if it has one, else the session's last choice, else the default. */
export function loadInkPrefs(boardId: string, storage: StorageLike = defaultStorage()): InkPrefs {
  const session = sanitizeInkPrefs(readJson(storage, GLOBAL_KEY), DEFAULT_INK);
  return sanitizeInkPrefs(readJson(storage, boardKey(boardId)), session);
}

/** Persist the choice for this board and remember it as the session's last. */
export function saveInkPrefs(boardId: string, prefs: InkPrefs, storage: StorageLike = defaultStorage()): void {
  try {
    const value = JSON.stringify(sanitizeInkPrefs(prefs as unknown as Record<string, unknown>));
    storage?.setItem(boardKey(boardId), value);
    storage?.setItem(GLOBAL_KEY, value);
  } catch {
    /* a full or blocked storage never breaks drawing */
  }
}

// ── Stroke creation & growth ─────────────────────────────────────────────

/** A fresh stroke record at a world point, carrying the current brush. */
export function beginStroke(id: string, world: Point, prefs: InkPrefs, z: string): StrokeItem {
  const brush: InkBrush = prefs.brush === "eraser" || !isInkBrush(prefs.brush) ? "pen" : prefs.brush;
  return {
    id,
    kind: "stroke",
    x: Math.round(world.x),
    y: Math.round(world.y),
    w: 1,
    h: 1,
    z,
    payload: {
      points: [[0, 0]],
      width: brushPreset(brush, prefs.size).width,
      brush,
      color: isInkColor(prefs.color) ? prefs.color : "ink",
      size: isInkSize(prefs.size) ? prefs.size : "m",
    },
  };
}

/** Add a world point: the returned `points` stay relative to the stroke's
 *  original base (the drag accumulator), while the stroke's own payload is
 *  re-normalised to its bounding box. */
export function appendStrokePoint(
  stroke: StrokeItem,
  baseX: number,
  baseY: number,
  pts: [number, number][],
  world: Point,
): { stroke: StrokeItem; points: [number, number][] } {
  const grown: [number, number][] = [...pts, [world.x - baseX, world.y - baseY]];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of grown) {
    minX = Math.min(minX, p[0]);
    minY = Math.min(minY, p[1]);
    maxX = Math.max(maxX, p[0]);
    maxY = Math.max(maxY, p[1]);
  }
  const points = grown.map((p) => [p[0] - minX, p[1] - minY] as [number, number]);
  return {
    points: grown,
    stroke: {
      ...stroke,
      x: Math.round(baseX + minX),
      y: Math.round(baseY + minY),
      w: Math.max(1, Math.round(maxX - minX)),
      h: Math.max(1, Math.round(maxY - minY)),
      payload: { ...stroke.payload, points },
    },
  };
}

/** A tap that never travelled is dropped; a real stroke is kept. */
export function strokeHasLength(points: [number, number][], stroke: StrokeItem): boolean {
  return points.length >= 2 && !(stroke.w < 2 && stroke.h < 2);
}

/**
 * The selection a finished stroke is allowed to leave behind: none.
 * Ink selects only when the person, on purpose, clicks it or marquees it
 * with the select tool — never on lift, and never while it is being drawn.
 */
export function selectionAfterStroke(): Set<string> {
  return new Set();
}

// ── Eraser (W99): whole-stroke or partial, with its own thickness ────────

export type EraseMode = "stroke" | "partial";

export interface EraserPrefs {
  mode: EraseMode;
  size: InkSize;
}

export const DEFAULT_ERASER: EraserPrefs = { mode: "stroke", size: "m" };

export const ERASE_MODES: { id: EraseMode; label: string; hint: string }[] = [
  { id: "stroke", label: "Whole stroke", hint: "removes the stroke the ring touches" },
  { id: "partial", label: "Partial", hint: "erases only where the ring passes" },
];

export function isEraseMode(value: unknown): value is EraseMode {
  return value === "stroke" || value === "partial";
}

const ERASER_KEY = "aswattha.board.eraser";
const eraserBoardKey = (boardId: string) => `aswattha.board.eraser.${boardId}`;

export function sanitizeEraserPrefs(raw: Record<string, unknown> | null, base: EraserPrefs = DEFAULT_ERASER): EraserPrefs {
  if (!raw) return { ...base };
  return {
    mode: isEraseMode(raw.mode) ? raw.mode : base.mode,
    size: isInkSize(raw.size) ? raw.size : base.size,
  };
}

/** This board's eraser if it has one, else the session's last choice, else the default. */
export function loadEraserPrefs(boardId: string, storage: StorageLike = defaultStorage()): EraserPrefs {
  const session = sanitizeEraserPrefs(readJson(storage, ERASER_KEY), DEFAULT_ERASER);
  return sanitizeEraserPrefs(readJson(storage, eraserBoardKey(boardId)), session);
}

/** Persist the eraser's mode and thickness for this board and the session. */
export function saveEraserPrefs(boardId: string, prefs: EraserPrefs, storage: StorageLike = defaultStorage()): void {
  try {
    const value = JSON.stringify(sanitizeEraserPrefs(prefs as unknown as Record<string, unknown>));
    storage?.setItem(eraserBoardKey(boardId), value);
    storage?.setItem(ERASER_KEY, value);
  } catch {
    /* a full or blocked storage never breaks erasing */
  }
}

// ── Hit testing (select on click, and the eraser) ────────────────────────

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function distanceToStroke(stroke: StrokeItem, world: Point): number {
  const pts = stroke.payload.points;
  if (!pts.length) return Infinity;
  const at = (p: [number, number]): Point => ({ x: stroke.x + p[0], y: stroke.y + p[1] });
  if (pts.length === 1) return distToSegment(world, at(pts[0]), at(pts[0]));
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    best = Math.min(best, distToSegment(world, at(pts[i - 1]), at(pts[i])));
  }
  return best;
}

function strokesTopFirst(items: ItemMap): StrokeItem[] {
  const out: StrokeItem[] = [];
  for (const it of Object.values(items)) {
    if (it.kind === "stroke") out.push(it);
  }
  return out.sort((a, b) => (a.z < b.z ? 1 : a.z > b.z ? -1 : a.id < b.id ? 1 : -1));
}

function strokeTolerance(stroke: StrokeItem, zoom: number, extra = 0): number {
  return strokeWidth(stroke) / 2 + (6 + extra) / Math.max(0.1, zoom);
}

/** The topmost stroke under a world point, within its inked width. */
export function hitStrokeAt(items: ItemMap, world: Point, zoom: number): string | null {
  for (const stroke of strokesTopFirst(items)) {
    if (distanceToStroke(stroke, world) <= strokeTolerance(stroke, zoom)) return stroke.id;
  }
  return null;
}

/** The eraser's world-space radius — the ring the cursor shows. */
export function eraserRadius(size: InkSize | undefined = "m"): number {
  return Math.round(10 * sizeScale(size) * 10) / 10;
}

/** Every stroke the eraser covers at a world point — whole strokes only. */
export function eraserHits(items: ItemMap, world: Point, radius = eraserRadius("m")): string[] {
  const hits: string[] = [];
  for (const stroke of strokesTopFirst(items)) {
    if (distanceToStroke(stroke, world) <= radius + strokeWidth(stroke) / 2) hits.push(stroke.id);
  }
  return hits;
}

export function withoutItems(items: ItemMap, ids: Iterable<string>): ItemMap {
  const next: ItemMap = { ...items };
  for (const id of ids) delete next[id];
  return next;
}

/** A stroke's world-space points, densified so the ring can cut between the
 *  samples the hand recorded. */
function polylineOf(stroke: StrokeItem, step: number): Point[] {
  const pts: Point[] = stroke.payload.points.map(([x, y]) => ({ x: stroke.x + x, y: stroke.y + y }));
  if (pts.length < 2) return pts;
  const out: Point[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

function strokeFromWorldPoints(id: string, pts: Point[], base: StrokeItem): StrokeItem {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return {
    ...base,
    id,
    x: Math.round(minX),
    y: Math.round(minY),
    w: Math.max(1, Math.round(maxX - minX)),
    h: Math.max(1, Math.round(maxY - minY)),
    payload: { ...base.payload, points: pts.map((p) => [p.x - minX, p.y - minY] as [number, number]) },
  };
}

/** Cut a stroke where the partial eraser's ring passes: the runs that survive
 *  are the pieces. A stroke the ring never touches comes back untouched. */
export function partialEraseStroke(stroke: StrokeItem, world: Point, radius: number): { touched: boolean; pieces: Point[][] } {
  const reach = radius + strokeWidth(stroke) / 2;
  const step = Math.max(0.75, radius / 2);
  const poly = polylineOf(stroke, step);
  const covered = (p: Point) => Math.hypot(p.x - world.x, p.y - world.y) <= reach;
  if (!poly.some(covered)) return { touched: false, pieces: [] };
  const pieces: Point[][] = [];
  let run: Point[] = [];
  for (const p of poly) {
    if (covered(p)) {
      if (run.length >= 2) pieces.push(run);
      run = [];
    } else {
      run.push(p);
    }
  }
  if (run.length >= 2) pieces.push(run);
  return { touched: true, pieces };
}

/** One eraser step: whole strokes disappear, or only the part under the ring. */
export function eraseAt(
  items: ItemMap,
  world: Point,
  radius: number,
  mode: EraseMode,
  makeId: (n: number) => string,
): { items: ItemMap; changed: boolean } {
  if (mode !== "partial") {
    const hits = eraserHits(items, world, radius);
    if (!hits.length) return { items, changed: false };
    return { items: withoutItems(items, hits), changed: true };
  }
  let next = items;
  let changed = false;
  let extra = 0;
  for (const stroke of strokesTopFirst(items)) {
    const { touched, pieces } = partialEraseStroke(stroke, world, radius);
    if (!touched) continue;
    changed = true;
    if (next === items) next = { ...items };
    delete next[stroke.id];
    pieces.forEach((piece, i) => {
      const id = i === 0 ? stroke.id : makeId(++extra);
      next[id] = strokeFromWorldPoints(id, piece, stroke);
    });
  }
  return { items: next, changed };
}

export function strokeItemsOf(items: ItemMap): BoardItem[] {
  return Object.values(items).filter((it): it is StrokeItem => it.kind === "stroke");
}
