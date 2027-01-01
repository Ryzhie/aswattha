// Board document model — ORIG-42 §2, ORIG-61 §1.4, plans/aswattha-ui.md §C5.
//
// Three scopes (tldraw's split):
//   document — BoardDoc: items + edges + frames + title, persisted to the
//              vault (`boards/<id>.json` + the BoardDoc Loro doc) and synced;
//   session  — camera {x, y, zoom}, per device, localStorage only;
//   presence — reserved for later (cursors / selection / edit locks).
//
// One flat record store: every item — note card, text, image, link card,
// frame, connector (`edge`), freehand `stroke`, and the reserved moodboard
// kinds (`stack`, `swatch`) — is a BoardItem with id, x/y/w/h and a
// fractional-index z. `meta` is a reserved record carrying board-level fields
// inside `items` (currently `mode`) so the CRDT doc needs no schema change.
// Connectors are records too (`kind: "edge"`), matching aswattha-sync's
// BoardDoc `items` map.

import { isInkBrush, isInkColor, isInkSize } from "./ink";
import type { InkBrush, InkColor, InkSize } from "./ink";

export type BoardMode = "board" | "moodboard";

export type ItemKind =
  | "note"
  | "text"
  | "image"
  | "link"
  | "board"
  | "thought"
  | "frame"
  | "edge"
  | "stroke"
  | "stack" // reserved (moodboard columns)
  | "swatch" // reserved (moodboard colour chips)
  | "meta"; // reserved (board-level fields inside items)

export type Side = "top" | "right" | "bottom" | "left";
export const SIDES: Side[] = ["top", "right", "bottom", "left"];

export type Relation = "supports" | "contradicts" | "expands" | "question" | "example" | "implements" | "link";

/** Typed connector labels; the label cycles through these (§C5). */
export const RELATIONS: Relation[] = ["supports", "contradicts", "expands", "question", "example", "implements"];

/** CSS custom property holding each relation's role hue (read at paint time). */
export const RELATION_VAR: Record<Relation, string> = {
  supports: "--green",
  contradicts: "--rose",
  expands: "--sky",
  question: "--violet",
  example: "--amber",
  implements: "--teal",
  link: "--dim",
};

/** The verb the edge chip shows — matches the note-relation palette wording. */
export const RELATION_VERB: Record<Relation, string> = {
  supports: "supports",
  contradicts: "contradicts",
  expands: "expands",
  question: "questions",
  example: "example of",
  implements: "implements",
  link: "related",
};

/** Picker order: the way a person scans for a meaning (W34 §4.4). */
export const RELATION_PICK_ORDER: Relation[] = [
  "supports",
  "contradicts",
  "question",
  "expands",
  "example",
  "implements",
  "link",
];

/** One-line plain-language hint per relation (picker rows). */
export const RELATION_HINT: Record<Relation, string> = {
  supports: "backs it up",
  contradicts: "pushes against it",
  question: "asks about it",
  expands: "develops it",
  example: "a case of it",
  implements: "puts it to work",
  link: "just connected",
};

/** Icon names from the shared set, one per relation. */
export const RELATION_ICON: Record<Relation, "relSupports" | "relContradicts" | "relQuestions" | "expand" | "relExample" | "relImplements" | "link"> = {
  supports: "relSupports",
  contradicts: "relContradicts",
  question: "relQuestions",
  expands: "expand",
  example: "relExample",
  implements: "relImplements",
  link: "link",
};

export function isRelation(value: unknown): value is Relation {
  return typeof value === "string" && (RELATIONS as string[]).includes(value);
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface ItemStyle {
  accent?: string;
}

export interface ItemBase {
  id: string;
  kind: ItemKind;
  x: number;
  y: number;
  w: number;
  h: number;
  z: string;
  style?: ItemStyle;
}

export interface NoteItem extends ItemBase {
  kind: "note";
  payload: { noteId: string };
}
export interface TextItem extends ItemBase {
  kind: "text";
  payload: { text: string };
}
export interface ImageSourceRef {
  bookId: number;
  page: number;
  bookTitle: string;
}
export interface ImageItem extends ItemBase {
  kind: "image";
  /** W96 — a snapshot taken from a book page links back to the page it came from. */
  payload: { src: string; caption: string; source?: ImageSourceRef };
}
export interface LinkItem extends ItemBase {
  kind: "link";
  payload: { url: string; title: string };
}
export interface BoardCardItem extends ItemBase {
  kind: "board";
  payload: { boardId: string };
}
/** W63 — a thought card references one block (stream + block id) and opens
 *  that stream at the thought. */
export interface ThoughtItem extends ItemBase {
  kind: "thought";
  payload: { noteId: string; blockId: string; text: string; streamTitle: string };
}
export interface FrameItem extends ItemBase {
  kind: "frame";
  payload: { label: string };
}
export interface StrokeItem extends ItemBase {
  kind: "stroke";
  payload: {
    points: [number, number][];
    width?: number;
    brush?: InkBrush;
    color?: InkColor;
    size?: InkSize;
  };
}
export interface EdgePayload {
  from: string;
  to: string;
  fromSide?: Side;
  toSide?: Side;
  label: string;
  relation: Relation;
  arrow?: boolean;
}
export interface EdgeItem extends ItemBase {
  kind: "edge";
  payload: EdgePayload;
}
export interface StackItem extends ItemBase {
  kind: "stack";
  payload: { label: string; gap?: number };
}
export interface SwatchItem extends ItemBase {
  kind: "swatch";
  payload: { color: string; label?: string };
}
export interface MetaItem extends ItemBase {
  kind: "meta";
  payload: { mode: BoardMode };
}

export type BoardItem =
  | NoteItem
  | TextItem
  | ImageItem
  | LinkItem
  | BoardCardItem
  | ThoughtItem
  | FrameItem
  | StrokeItem
  | EdgeItem
  | StackItem
  | SwatchItem
  | MetaItem;

export type ItemMap = Record<string, BoardItem>;

export interface BoardDoc {
  schema: 1;
  id: string;
  title: string;
  mode: BoardMode;
  created_at_ms: number;
  updated_at_ms: number;
  items: ItemMap;
}

/** Wire / on-disk projection (`boards/<id>.json`, BoardDoc::to_json). */
export interface BoardFile {
  schema: number;
  id: string;
  title: string;
  created_at_ms?: number;
  updated_at_ms?: number;
  items: Record<string, unknown>;
}

export interface BoardSummary {
  id: string;
  title: string;
  mode: string;
  created_at_ms: number;
  updated_at_ms: number;
  item_count: number;
}

export const META_ITEM_ID = "__meta__";

export const CARD_KINDS: ItemKind[] = ["note", "text", "image", "link", "board", "thought", "swatch"];
export const CONTAINER_KINDS: ItemKind[] = ["frame", "stack"];

export function isContainer(item: BoardItem): item is FrameItem | StackItem {
  return item.kind === "frame" || item.kind === "stack";
}

/** Cards are the connectable, selectable content items (not frames/edges/strokes). */
export function isCard(item: BoardItem): boolean {
  return CARD_KINDS.includes(item.kind);
}

// ── Fractional index (z-order) ────────────────────────────────────────────
// Base-62 digits in ASCII order; keys never end in "0", so plain string
// comparison is the z-order (Figma / AFFiNE technique).

const Z_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function zMid(a: string, b: string | null): string {
  if (b !== null && !(a < b)) {
    throw new Error(`fractional index out of order: ${JSON.stringify(a)} >= ${JSON.stringify(b)}`);
  }
  let i = 0;
  while (b !== null && i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i > 0) return a.slice(0, i) + zMid(a.slice(i), b === null ? null : b.slice(i));
  const da = a.length ? Z_DIGITS.indexOf(a[0]) : 0;
  const db = b !== null && b.length ? Z_DIGITS.indexOf(b[0]) : Z_DIGITS.length;
  if (da < 0 || db < 0) throw new Error("invalid fractional index digit");
  if (db - da > 1) return Z_DIGITS[Math.floor((da + db) / 2)];
  if (b !== null && b.length > 1) return b[0];
  return Z_DIGITS[da] + zMid(a.slice(1), null);
}

/** A fractional index strictly between `a` and `b` (either may be null). */
export function keyBetween(a: string | null | undefined, b: string | null | undefined): string {
  const lo = a ?? null;
  const hi = b ?? null;
  if (lo === null && hi === null) return "V";
  if (lo === null) return zMid("", hi);
  if (hi === null) return zMid(lo, null);
  return zMid(lo, hi);
}

export function compareZ(a: BoardItem, b: BoardItem): number {
  if (a.z < b.z) return -1;
  if (a.z > b.z) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortedItems(items: ItemMap): BoardItem[] {
  return Object.values(items).sort(compareZ);
}

export function maxZ(items: ItemMap): string | null {
  let max: string | null = null;
  for (const item of Object.values(items)) {
    if (item.kind === "meta") continue;
    if (max === null || item.z > max) max = item.z;
  }
  return max;
}

export function nextZ(items: ItemMap): string {
  return keyBetween(maxZ(items), null);
}

// ── Ids and factories ─────────────────────────────────────────────────────

const ID_PREFIX: Record<string, string> = {
  note: "crd",
  text: "txt",
  image: "img",
  link: "lnk",
  board: "bdc",
  thought: "thc",
  frame: "frm",
  edge: "edg",
  stroke: "str",
  stack: "stk",
  swatch: "swc",
};

let idCounter = 0;

export function makeId(prefix: string): string {
  idCounter = (idCounter + 1) % 1296;
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 5);
  const seq = idCounter.toString(36).padStart(2, "0");
  return `${prefix}_${time}${seq}${rand}`;
}

export function itemIdPrefix(kind: ItemKind): string {
  return ID_PREFIX[kind] ?? "itm";
}

export const DEFAULT_SIZE: Record<string, { w: number; h: number }> = {
  note: { w: 284, h: 160 },
  text: { w: 232, h: 104 },
  image: { w: 240, h: 190 },
  link: { w: 260, h: 96 },
  board: { w: 260, h: 96 },
  thought: { w: 280, h: 128 },
  frame: { w: 420, h: 280 },
  stroke: { w: 1, h: 1 },
  stack: { w: 240, h: 300 },
  swatch: { w: 96, h: 96 },
};

export function createBoardDoc(id: string, title: string, mode: BoardMode = "board"): BoardDoc {
  const now = Date.now();
  return { schema: 1, id, title, mode, created_at_ms: now, updated_at_ms: now, items: {} };
}

// ── Note cards (per-note Edgeless) ───────────────────────────────────────

export function findNoteCard(items: ItemMap, noteId: string): NoteItem | null {
  for (const item of sortedItems(items)) {
    if (item.kind === "note" && item.payload.noteId === noteId) return item;
  }
  return null;
}

/** Where a newly placed note card goes: just right of the existing content. */
export function nextNoteCardPlacement(items: ItemMap): Point {
  const bounds = contentBounds(items);
  if (!bounds) return { x: 96, y: 96 };
  return { x: Math.round(bounds.x + bounds.w + 48), y: Math.round(bounds.y) };
}

/** Find the note card for `noteId` or add one; the doc is returned unchanged
 *  when the card already exists. */
export function ensureNoteCard(doc: BoardDoc, noteId: string): { doc: BoardDoc; itemId: string; created: boolean } {
  const existing = findNoteCard(doc.items, noteId);
  if (existing) return { doc, itemId: existing.id, created: false };
  const id = makeId("crd");
  const pos = nextNoteCardPlacement(doc.items);
  const card: NoteItem = {
    id,
    kind: "note",
    x: pos.x,
    y: pos.y,
    w: DEFAULT_SIZE.note.w,
    h: DEFAULT_SIZE.note.h,
    z: nextZ(doc.items),
    payload: { noteId },
  };
  return {
    doc: { ...doc, items: { ...doc.items, [id]: card }, updated_at_ms: Date.now() },
    itemId: id,
    created: true,
  };
}

// ── Persistence (document scope) ──────────────────────────────────────────

export function serializeBoard(doc: BoardDoc): BoardFile {
  const items: Record<string, unknown> = { ...doc.items };
  items[META_ITEM_ID] = {
    id: META_ITEM_ID,
    kind: "meta",
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    z: "",
    payload: { mode: doc.mode },
  };
  return {
    schema: 1,
    id: doc.id,
    title: doc.title,
    created_at_ms: doc.created_at_ms,
    updated_at_ms: doc.updated_at_ms,
    items,
  };
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function normalizeItem(raw: unknown, id: string): BoardItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kind = r.kind;
  if (typeof kind !== "string") return null;
  const payload = (r.payload && typeof r.payload === "object" ? r.payload : {}) as Record<string, unknown>;
  const base = {
    id: typeof r.id === "string" && r.id ? r.id : id,
    x: num(r.x),
    y: num(r.y),
    w: Math.max(1, num(r.w, 1)),
    h: Math.max(1, num(r.h, 1)),
    z: typeof r.z === "string" ? r.z : "",
    ...(r.style && typeof r.style === "object" ? { style: r.style as ItemStyle } : {}),
  };
  switch (kind) {
    case "note":
      if (typeof payload.noteId !== "string" || !payload.noteId) return null;
      return { ...base, kind: "note", payload: { noteId: payload.noteId } };
    case "text":
      return { ...base, kind: "text", payload: { text: typeof payload.text === "string" ? payload.text : "" } };
    case "image": {
      const src = (payload.source && typeof payload.source === "object" ? payload.source : null) as Record<string, unknown> | null;
      const source =
        src && typeof src.bookId === "number" && typeof src.page === "number"
          ? { bookId: src.bookId, page: src.page, bookTitle: typeof src.bookTitle === "string" ? src.bookTitle : "" }
          : undefined;
      return {
        ...base,
        kind: "image",
        payload: {
          src: typeof payload.src === "string" ? payload.src : "",
          caption: typeof payload.caption === "string" ? payload.caption : "",
          ...(source ? { source } : {}),
        },
      };
    }
    case "link":
      return {
        ...base,
        kind: "link",
        payload: {
          url: typeof payload.url === "string" ? payload.url : "",
          title: typeof payload.title === "string" ? payload.title : "",
        },
      };
    case "board":
      if (typeof payload.boardId !== "string" || !payload.boardId) return null;
      return { ...base, kind: "board", payload: { boardId: payload.boardId } };
    case "thought":
      if (typeof payload.noteId !== "string" || !payload.noteId || typeof payload.blockId !== "string" || !payload.blockId) {
        return null;
      }
      return {
        ...base,
        kind: "thought",
        payload: {
          noteId: payload.noteId,
          blockId: payload.blockId,
          text: typeof payload.text === "string" ? payload.text : "",
          streamTitle: typeof payload.streamTitle === "string" ? payload.streamTitle : "",
        },
      };
    case "frame":
      return {
        ...base,
        kind: "frame",
        payload: { label: typeof payload.label === "string" && payload.label ? payload.label : "Frame" },
      };
    case "stack":
      return {
        ...base,
        kind: "stack",
        payload: {
          label: typeof payload.label === "string" ? payload.label : "Stack",
          ...(typeof payload.gap === "number" ? { gap: payload.gap } : {}),
        },
      };
    case "swatch":
      return {
        ...base,
        kind: "swatch",
        payload: {
          color: typeof payload.color === "string" ? payload.color : "#8087ca",
          ...(typeof payload.label === "string" ? { label: payload.label } : {}),
        },
      };
    case "edge": {
      if (typeof payload.from !== "string" || typeof payload.to !== "string") return null;
      const relation: Relation = isRelation(payload.relation) ? payload.relation : "link";
      const fromSide = SIDES.includes(payload.fromSide as Side) ? (payload.fromSide as Side) : undefined;
      const toSide = SIDES.includes(payload.toSide as Side) ? (payload.toSide as Side) : undefined;
      return {
        ...base,
        kind: "edge",
        payload: {
          from: payload.from,
          to: payload.to,
          ...(fromSide ? { fromSide } : {}),
          ...(toSide ? { toSide } : {}),
          label: typeof payload.label === "string" ? payload.label : relation === "link" ? "" : relation,
          relation,
          ...(payload.arrow === false ? { arrow: false } : {}),
        },
      };
    }
    case "stroke": {
      const pts = Array.isArray(payload.points)
        ? (payload.points as unknown[])
            .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2 && typeof p[0] === "number" && typeof p[1] === "number")
            .map((p) => [p[0], p[1]] as [number, number])
        : [];
      if (pts.length === 0) return null;
      return {
        ...base,
        kind: "stroke",
        payload: {
          points: pts,
          ...(typeof payload.width === "number" ? { width: payload.width } : {}),
          ...(isInkBrush(payload.brush) ? { brush: payload.brush } : {}),
          ...(isInkColor(payload.color) ? { color: payload.color } : {}),
          ...(isInkSize(payload.size) ? { size: payload.size } : {}),
        },
      };
    }
    default:
      return null;
  }
}

/** Accept the persisted BoardFile (with `__meta__` inside items) or a raw doc. */
export function deserializeBoard(raw: unknown): BoardDoc {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawItems = (r.items && typeof r.items === "object" ? r.items : {}) as Record<string, unknown>;
  let mode: BoardMode = r.mode === "moodboard" ? "moodboard" : "board";
  const meta = rawItems[META_ITEM_ID] as Record<string, unknown> | undefined;
  if (meta && typeof meta === "object") {
    const payload = meta.payload as Record<string, unknown> | undefined;
    if (payload?.mode === "moodboard") mode = "moodboard";
    else if (payload?.mode === "board") mode = "board";
  }
  const items: ItemMap = {};
  for (const [key, value] of Object.entries(rawItems)) {
    if (key === META_ITEM_ID) continue;
    const item = normalizeItem(value, key);
    if (item) items[item.id] = item;
  }
  // Fill missing z values and repair duplicates deterministically.
  const list = Object.values(items);
  const needsZ = list.some((it) => !it.z);
  if (needsZ) {
    const sorted = list.slice().sort((a, b) => (a.z === b.z ? (a.id < b.id ? -1 : 1) : a.z < b.z ? -1 : 1));
    let prev: string | null = null;
    for (const it of sorted) {
      if (!it.z || (prev !== null && it.z <= prev)) {
        it.z = keyBetween(prev, null);
      }
      prev = it.z;
    }
  }
  return {
    schema: 1,
    id: typeof r.id === "string" ? r.id : "",
    title: typeof r.title === "string" && r.title ? r.title : "Untitled board",
    mode,
    created_at_ms: num(r.created_at_ms),
    updated_at_ms: num(r.updated_at_ms),
    items,
  };
}

// ── Session scope (never synced) ──────────────────────────────────────────

export function sessionCameraKey(boardId: string): string {
  return `aswattha.board.${boardId}.session.v1`;
}

export function loadSessionCamera(boardId: string): Camera | null {
  try {
    const raw = localStorage.getItem(sessionCameraKey(boardId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Camera>;
    if (typeof parsed.x !== "number" || typeof parsed.y !== "number" || typeof parsed.zoom !== "number") return null;
    return { x: parsed.x, y: parsed.y, zoom: clampZoom(parsed.zoom) };
  } catch {
    return null;
  }
}

export function saveSessionCamera(boardId: string, camera: Camera): void {
  try {
    localStorage.setItem(sessionCameraKey(boardId), JSON.stringify({ x: camera.x, y: camera.y, zoom: camera.zoom }));
  } catch {
    /* storage unavailable */
  }
}

// ── Geometry ──────────────────────────────────────────────────────────────

export function clamp(v: number, a: number, b: number): number {
  return Math.min(b, Math.max(a, v));
}

export function clampZoom(z: number): number {
  return clamp(z, 0.25, 2.5);
}

export function itemRect(item: BoardItem): Rect {
  return { x: item.x, y: item.y, w: item.w, h: item.h };
}

export function centerOf(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

export function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function unionRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function normRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

export function sideAnchor(r: Rect, side: Side): Point {
  switch (side) {
    case "top":
      return { x: r.x + r.w / 2, y: r.y };
    case "right":
      return { x: r.x + r.w, y: r.y + r.h / 2 };
    case "bottom":
      return { x: r.x + r.w / 2, y: r.y + r.h };
    case "left":
      return { x: r.x, y: r.y + r.h / 2 };
  }
}

export function nearestSide(r: Rect, p: Point): Side {
  let best: Side = "right";
  let bestD = Infinity;
  for (const side of SIDES) {
    const a = sideAnchor(r, side);
    const d = Math.hypot(a.x - p.x, a.y - p.y);
    if (d < bestD) {
      bestD = d;
      best = side;
    }
  }
  return best;
}

/** Geometric containment (AFFiNE frame semantics): an item is contained in a
 * container when its centre lies inside the container's rectangle. */
export function frameChildren(items: ItemMap, container: BoardItem): BoardItem[] {
  if (!isContainer(container)) return [];
  const fr = itemRect(container);
  const out: BoardItem[] = [];
  for (const it of Object.values(items)) {
    if (it.id === container.id) continue;
    if (isContainer(it) || it.kind === "edge" || it.kind === "meta") continue;
    const c = centerOf(itemRect(it));
    if (pointInRect(c.x, c.y, fr)) out.push(it);
  }
  return out;
}

export function containerChildIds(items: ItemMap, container: BoardItem): string[] {
  return frameChildren(items, container).map((it) => it.id);
}

/** Ids to translate when `selected` is moved: the selection plus the children
 * of any selected frames/stacks (frames move their children). */
export function movingSet(items: ItemMap, selected: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const id of selected) {
    const it = items[id];
    if (!it) continue;
    out.add(id);
    if (isContainer(it)) {
      for (const child of frameChildren(items, it)) out.add(child.id);
    }
  }
  return out;
}

export function translateItems(items: ItemMap, ids: Set<string>, dx: number, dy: number): ItemMap {
  if (dx === 0 && dy === 0) return items;
  const next: ItemMap = { ...items };
  for (const id of ids) {
    const it = items[id];
    if (!it) continue;
    if (it.kind === "edge" || it.kind === "meta") continue;
    next[id] = { ...it, x: Math.round(it.x + dx), y: Math.round(it.y + dy) };
  }
  return next;
}

// ── Connector geometry ────────────────────────────────────────────────────

export interface EdgeGeom {
  p1: Point;
  p2: Point;
  c1: Point;
  c2: Point;
  mid: Point;
  fromSide: Side;
  toSide: Side;
}

export function chooseSides(a: Rect, b: Rect): { fromSide: Side; toSide: Side } {
  if (b.x > a.x + a.w + 8) return { fromSide: "right", toSide: "left" };
  if (a.x > b.x + b.w + 8) return { fromSide: "left", toSide: "right" };
  if (b.y > a.y + a.h) return { fromSide: "bottom", toSide: "top" };
  return { fromSide: "top", toSide: "bottom" };
}

function offsetFromSide(p: Point, side: Side, d: number): Point {
  switch (side) {
    case "top":
      return { x: p.x, y: p.y - d };
    case "right":
      return { x: p.x + d, y: p.y };
    case "bottom":
      return { x: p.x, y: p.y + d };
    case "left":
      return { x: p.x - d, y: p.y };
  }
}

export function edgeGeometry(a: BoardItem, b: BoardItem, fromSide?: Side, toSide?: Side): EdgeGeom {
  const ra = itemRect(a);
  const rb = itemRect(b);
  const auto = chooseSides(ra, rb);
  const fs = fromSide ?? auto.fromSide;
  const ts = toSide ?? auto.toSide;
  const p1 = sideAnchor(ra, fs);
  const p2 = sideAnchor(rb, ts);
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const d = Math.max(36, dist * 0.42);
  const c1 = offsetFromSide(p1, fs, d);
  const c2 = offsetFromSide(p2, ts, d);
  const mid = {
    x: (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8,
    y: (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8,
  };
  return { p1, p2, c1, c2, mid, fromSide: fs, toSide: ts };
}

export function cubicPoint(g: EdgeGeom, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * g.p1.x + b * g.c1.x + c * g.c2.x + d * g.p2.x,
    y: a * g.p1.y + b * g.c1.y + c * g.c2.y + d * g.p2.y,
  };
}

export function edgeBounds(g: EdgeGeom): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i <= 24; i++) {
    const p = cubicPoint(g, i / 24);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

export function edgeGeomOf(items: ItemMap, edge: EdgeItem): EdgeGeom | null {
  const a = items[edge.payload.from];
  const b = items[edge.payload.to];
  if (!a || !b) return null;
  return edgeGeometry(a, b, edge.payload.fromSide, edge.payload.toSide);
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function distanceToEdge(g: EdgeGeom, p: Point): number {
  let best = Infinity;
  let prev = g.p1;
  for (let i = 1; i <= 28; i++) {
    const cur = cubicPoint(g, i / 28);
    best = Math.min(best, distanceToSegment(p, prev, cur));
    prev = cur;
  }
  return best;
}

export function edgeLabelWidth(label: string): number {
  return Math.max(30, label.length * 6.1 + 16);
}

// ── Viewport, fit, culling ────────────────────────────────────────────────

export function screenToWorld(sx: number, sy: number, cam: Camera): Point {
  return { x: (sx - cam.x) / cam.zoom, y: (sy - cam.y) / cam.zoom };
}

export function worldToScreen(wx: number, wy: number, cam: Camera): Point {
  return { x: wx * cam.zoom + cam.x, y: wy * cam.zoom + cam.y };
}

export function viewportRect(cam: Camera, width: number, height: number): Rect {
  const tl = screenToWorld(0, 0, cam);
  const br = screenToWorld(width, height, cam);
  return { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y };
}

/** Content bounds in world space (cards, frames, strokes and connector curves). */
export function contentBounds(items: ItemMap): Rect | null {
  const rects: Rect[] = [];
  for (const it of Object.values(items)) {
    if (it.kind === "edge" || it.kind === "meta") continue;
    rects.push(itemRect(it));
  }
  for (const it of Object.values(items)) {
    if (it.kind !== "edge") continue;
    const g = edgeGeomOf(items, it);
    if (g) rects.push(edgeBounds(g));
  }
  return unionRects(rects);
}

export function fitCamera(items: ItemMap, width: number, height: number): Camera {
  const bounds = contentBounds(items);
  if (!bounds || width <= 0 || height <= 0) return { x: 64, y: 26, zoom: 0.9 };
  const pad = 72;
  const top = 72;
  const bw = Math.max(1, bounds.w);
  const bh = Math.max(1, bounds.h);
  const zoom = clamp(Math.min((width - pad * 2) / bw, (height - top - pad) / bh), 0.25, 1.5);
  const x = (width - bw * zoom) / 2 - bounds.x * zoom;
  const y = top + (height - top - pad * 0.6 - bh * zoom) / 2 - bounds.y * zoom;
  return { x, y, zoom };
}

/** Culling is a rendering concept: items outside the viewport are skipped,
 * but selected and editing items are never culled (ORIG-42 §2.3). */
export function isItemVisible(item: BoardItem, viewport: Rect, opts: { selected?: boolean; editing?: boolean; margin?: number } = {}): boolean {
  if (opts.selected || opts.editing) return true;
  if (item.kind === "edge" || item.kind === "meta") return true;
  const m = opts.margin ?? 160;
  const r = { x: item.x - m, y: item.y - m, w: item.w + m * 2, h: item.h + m * 2 };
  return rectsIntersect(r, viewport);
}

// ── Snapping ──────────────────────────────────────────────────────────────

export interface SnapGuide {
  axis: "x" | "y";
  pos: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

/** Snap a moving union box to neighbour edges/centres within `threshold`
 * world units; returns the adjusted delta and the 1px guide lines. */
export function snapMove(items: ItemMap, movingIds: Set<string>, dx: number, dy: number, threshold: number): SnapResult {
  const movingRects: Rect[] = [];
  const staticRects: Rect[] = [];
  for (const it of Object.values(items)) {
    if (it.kind === "edge" || it.kind === "meta") continue;
    if (movingIds.has(it.id)) movingRects.push(itemRect(it));
    else staticRects.push(itemRect(it));
  }
  const moving = unionRects(movingRects);
  if (!moving || !staticRects.length) return { dx, dy, guides: [] };
  const moved: Rect = { ...moving, x: moving.x + dx, y: moving.y + dy };
  const xs = [moved.x, moved.x + moved.w / 2, moved.x + moved.w];
  const ys = [moved.y, moved.y + moved.h / 2, moved.y + moved.h];
  let bestX: { delta: number; pos: number } | null = null;
  let bestY: { delta: number; pos: number } | null = null;
  for (const r of staticRects) {
    const targetsX = [r.x, r.x + r.w / 2, r.x + r.w];
    const targetsY = [r.y, r.y + r.h / 2, r.y + r.h];
    for (const s of xs) {
      for (const t of targetsX) {
        const d = t - s;
        if (Math.abs(d) <= threshold && (!bestX || Math.abs(d) < Math.abs(bestX.delta))) bestX = { delta: d, pos: t };
      }
    }
    for (const s of ys) {
      for (const t of targetsY) {
        const d = t - s;
        if (Math.abs(d) <= threshold && (!bestY || Math.abs(d) < Math.abs(bestY.delta))) bestY = { delta: d, pos: t };
      }
    }
  }
  const guides: SnapGuide[] = [];
  let outDx = dx;
  let outDy = dy;
  if (bestX) {
    outDx = dx + bestX.delta;
    guides.push({ axis: "x", pos: bestX.pos });
  }
  if (bestY) {
    outDy = dy + bestY.delta;
    guides.push({ axis: "y", pos: bestY.pos });
  }
  return { dx: outDx, dy: outDy, guides };
}

// ── Edit operations (pure; return a new items map) ────────────────────────

export function deleteItems(items: ItemMap, ids: Set<string>): ItemMap {
  const next: ItemMap = { ...items };
  for (const id of ids) {
    const it = next[id];
    if (!it) continue;
    delete next[id];
    if (it.kind !== "edge" && it.kind !== "meta") {
      for (const other of Object.values(items)) {
        if (other.kind === "edge" && (other.payload.from === id || other.payload.to === id)) delete next[other.id];
      }
    }
  }
  return next;
}

export interface BoardClipboard {
  items: BoardItem[];
  edges: EdgeItem[];
}

export function copySelection(items: ItemMap, ids: Iterable<string>): BoardClipboard {
  const set = new Set(ids);
  const picked: BoardItem[] = [];
  for (const it of sortedItems(items)) {
    if (!set.has(it.id)) continue;
    if (it.kind === "edge" || it.kind === "meta") continue;
    picked.push(it);
  }
  const pickedIds = new Set(picked.map((it) => it.id));
  const edges: EdgeItem[] = [];
  for (const it of sortedItems(items)) {
    if (it.kind === "edge" && pickedIds.has(it.payload.from) && pickedIds.has(it.payload.to)) edges.push(it);
  }
  return { items: picked, edges };
}

function cloneItem(it: BoardItem, offset: number, z: string, makeId: (kind: ItemKind) => string): BoardItem {
  const copy = JSON.parse(JSON.stringify(it)) as BoardItem;
  copy.id = makeId(it.kind);
  copy.z = z;
  if (copy.kind !== "edge" && copy.kind !== "meta") {
    copy.x = Math.round(copy.x + offset);
    copy.y = Math.round(copy.y + offset);
  }
  return copy;
}

function appendClones(items: ItemMap, clip: BoardClipboard, offset: number): { items: ItemMap; ids: Set<string> } {
  const next: ItemMap = { ...items };
  const idMap = new Map<string, string>();
  let z = maxZ(next);
  const ids = new Set<string>();
  for (const it of clip.items) {
    const id = itemIdPrefix(it.kind);
    const fresh = makeId(id);
    z = keyBetween(z, null);
    const copy = cloneItem(it, offset, z, () => fresh);
    idMap.set(it.id, copy.id);
    next[copy.id] = copy;
    ids.add(copy.id);
  }
  for (const edge of clip.edges) {
    const from = idMap.get(edge.payload.from);
    const to = idMap.get(edge.payload.to);
    if (!from || !to) continue;
    const fresh = makeId("edg");
    z = keyBetween(z, null);
    const copy = cloneItem(edge, 0, z, () => fresh) as EdgeItem;
    copy.payload = { ...edge.payload, from, to };
    next[copy.id] = copy;
    ids.add(copy.id);
  }
  return { items: next, ids };
}

export function duplicateItems(items: ItemMap, ids: Iterable<string>, offset = 24): { items: ItemMap; ids: Set<string> } {
  return appendClones(items, copySelection(items, ids), offset);
}

export function pasteClipboard(items: ItemMap, clip: BoardClipboard, offset: number): { items: ItemMap; ids: Set<string> } {
  return appendClones(items, clip, offset);
}

export function addItem(items: ItemMap, item: BoardItem): ItemMap {
  return { ...items, [item.id]: item };
}

export function updateItem(items: ItemMap, id: string, patch: Partial<BoardItem>): ItemMap {
  const cur = items[id];
  if (!cur) return items;
  return { ...items, [id]: { ...cur, ...patch } as BoardItem };
}

// ── Stats ─────────────────────────────────────────────────────────────────

export interface BoardStats {
  cards: number;
  frames: number;
  connectors: number;
  strokes: number;
  notes: number;
}

export function boardStats(items: ItemMap): BoardStats {
  let cards = 0;
  let frames = 0;
  let connectors = 0;
  let strokes = 0;
  let notes = 0;
  for (const it of Object.values(items)) {
    if (it.kind === "meta") continue;
    if (isContainer(it)) frames++;
    else if (it.kind === "edge") connectors++;
    else if (it.kind === "stroke") strokes++;
    else {
      cards++;
      if (it.kind === "note") notes++;
    }
  }
  return { cards, frames, connectors, strokes, notes };
}

// ── Text helpers ──────────────────────────────────────────────────────────

/** Plain-text excerpt from Markdown for note-card bodies. */
export function markdownExcerpt(markdown: string, maxChars = 260): string {
  const text = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a, b) => b || a)
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a, b) => b || a)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/(\*\*|__|~~|\*|_)(.+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > maxChars * 0.6 ? cut.slice(0, sp) : cut).trim()}…`;
}

export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    const m = url.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0];
    return m || url;
  }
}

export function fileNameOf(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1) || clean;
}
