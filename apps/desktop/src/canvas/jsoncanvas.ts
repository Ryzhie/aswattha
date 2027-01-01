// JSON Canvas 1.0 (https://jsoncanvas.org/spec/1.0/) — interchange only.
//
// Native boards stay the record store in `model.ts`; JSON Canvas cannot
// express fractional z, live note references or freehand strokes, so those
// degrade on export (array order = z, notes export as text nodes, strokes are
// skipped) and import maps text/file/link/group nodes and edges back onto
// board items. ORIG-42 §2.5, plans/aswattha-ui.md §C5.

import {
  SIDES,
  fileNameOf,
  hostnameOf,
  isRelation,
  keyBetween,
  sortedItems,
  type BoardDoc,
  type BoardItem,
  type EdgeItem,
  type FrameItem,
  type ImageItem,
  type ItemKind,
  type ItemMap,
  type LinkItem,
  type NoteItem,
  type Relation,
  type Side,
  type TextItem,
} from "./model";

export type JsonCanvasNodeType = "text" | "file" | "link" | "group";

export interface JsonCanvasNode {
  id: string;
  type: JsonCanvasNodeType;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
}

export interface JsonCanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: Side;
  fromEnd?: "none" | "arrow";
  toNode: string;
  toSide?: Side;
  toEnd?: "none" | "arrow";
  color?: string;
  label?: string;
}

export interface JsonCanvasFile {
  nodes: JsonCanvasNode[];
  edges: JsonCanvasEdge[];
}

/** Obsidian preset colours ("1".."6") used to carry the relation hue. */
const RELATION_PRESET: Record<Relation, string | undefined> = {
  supports: "4",
  contradicts: "1",
  expands: "5",
  question: "6",
  example: "3",
  implements: "2",
  link: undefined,
};

const PRESET_COLOR: Record<string, string> = {
  "1": "#c4869a",
  "2": "#c28b7a",
  "3": "#c6a967",
  "4": "#82b28f",
  "5": "#77a6bb",
  "6": "#a18fc5",
};

function presetToColor(color: string | undefined): string | undefined {
  if (!color) return undefined;
  return PRESET_COLOR[color] ?? color;
}

function colorToPreset(color: string | undefined): string | undefined {
  if (!color) return undefined;
  for (const [preset, hex] of Object.entries(PRESET_COLOR)) {
    if (hex.toLowerCase() === color.toLowerCase()) return preset;
  }
  return color;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

export interface ExportContext {
  /** Full text of a note for text-node export; title-only when missing. */
  noteText?: (noteId: string) => { title: string; body: string } | undefined;
}

export function toJsonCanvas(doc: BoardDoc, ctx: ExportContext = {}): JsonCanvasFile {
  const items = sortedItems(doc.items).filter((it) => it.kind !== "meta");
  // Frames are background regions: export them first so array order (z)
  // matches how they layer in the board.
  const ordered = [...items.filter((it) => it.kind === "frame"), ...items.filter((it) => it.kind !== "frame")];
  const nodes: JsonCanvasNode[] = [];
  const edges: JsonCanvasEdge[] = [];

  for (const it of ordered) {
    switch (it.kind) {
      case "note": {
        const note = ctx.noteText?.(it.payload.noteId);
        const text = note ? (note.body.trim() ? `${note.title}\n\n${note.body.trim()}` : note.title) : "";
        nodes.push({
          id: it.id,
          type: "text",
          text,
          x: Math.round(it.x),
          y: Math.round(it.y),
          width: Math.round(it.w),
          height: Math.round(it.h),
          ...(it.style?.accent ? { color: colorToPreset(it.style.accent) } : {}),
        });
        break;
      }
      case "text": {
        nodes.push({
          id: it.id,
          type: "text",
          text: it.payload.text,
          x: Math.round(it.x),
          y: Math.round(it.y),
          width: Math.round(it.w),
          height: Math.round(it.h),
          ...(it.style?.accent ? { color: colorToPreset(it.style.accent) } : {}),
        });
        break;
      }
      case "image": {
        const src = it.payload.src;
        const isVaultPath = !!src && !/^(data:|https?:|blob:)/i.test(src);
        if (isVaultPath) {
          nodes.push({
            id: it.id,
            type: "file",
            file: src,
            x: Math.round(it.x),
            y: Math.round(it.y),
            width: Math.round(it.w),
            height: Math.round(it.h),
          });
        } else {
          nodes.push({
            id: it.id,
            type: "text",
            text: src ? `![${it.payload.caption || fileNameOf(src)}](${src})` : it.payload.caption || "",
            x: Math.round(it.x),
            y: Math.round(it.y),
            width: Math.round(it.w),
            height: Math.round(it.h),
          });
        }
        break;
      }
      case "link": {
        nodes.push({
          id: it.id,
          type: "link",
          url: it.payload.url,
          x: Math.round(it.x),
          y: Math.round(it.y),
          width: Math.round(it.w),
          height: Math.round(it.h),
        });
        break;
      }
      case "frame": {
        nodes.push({
          id: it.id,
          type: "group",
          label: it.payload.label,
          x: Math.round(it.x),
          y: Math.round(it.y),
          width: Math.round(it.w),
          height: Math.round(it.h),
          ...(it.style?.accent ? { color: colorToPreset(it.style.accent) } : {}),
        });
        break;
      }
      case "stack": {
        nodes.push({
          id: it.id,
          type: "group",
          label: it.payload.label,
          x: Math.round(it.x),
          y: Math.round(it.y),
          width: Math.round(it.w),
          height: Math.round(it.h),
        });
        break;
      }
      case "swatch": {
        nodes.push({
          id: it.id,
          type: "text",
          text: `${it.payload.label ? `${it.payload.label} · ` : ""}${it.payload.color}`,
          x: Math.round(it.x),
          y: Math.round(it.y),
          width: Math.round(it.w),
          height: Math.round(it.h),
          color: colorToPreset(it.payload.color),
        });
        break;
      }
      case "stroke":
        // Freehand strokes are not representable in JSON Canvas 1.0.
        break;
      case "edge": {
        const { from, to, fromSide, toSide, label, relation, arrow } = it.payload;
        if (!doc.items[from] || !doc.items[to]) break;
        edges.push({
          id: it.id,
          fromNode: from,
          fromSide: fromSide ?? "right",
          fromEnd: "none",
          toNode: to,
          toSide: toSide ?? "left",
          toEnd: arrow === false ? "none" : "arrow",
          ...(label ? { label } : relation !== "link" ? { label: relation } : {}),
          ...(RELATION_PRESET[relation] ? { color: RELATION_PRESET[relation] } : {}),
        });
        break;
      }
    }
  }
  // Keep edges only when both endpoints were exported as nodes.
  const nodeIds = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => nodeIds.has(e.fromNode) && nodeIds.has(e.toNode)) };
}

export interface ImportNoteRef {
  id: string;
  path: string;
  title: string;
}

export interface ImportOptions {
  notes?: ImportNoteRef[];
  makeId: (kind: ItemKind) => string;
}

export interface ImportResult {
  items: ItemMap;
  warnings: string[];
  cards: number;
  edges: number;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.?\//, "").replace(/^notes\//, "").toLowerCase();
}

function resolveNote(notes: ImportNoteRef[], file: string): ImportNoteRef | undefined {
  const want = normalizePath(file);
  const wantNoExt = want.replace(/\.md$/, "");
  return notes.find((n) => {
    const np = normalizePath(n.path);
    const npNoExt = np.replace(/\.md$/, "");
    return np === want || npNoExt === wantNoExt || fileNameOf(npNoExt) === fileNameOf(wantNoExt);
  });
}

/** Validate the structural envelope of a parsed `.canvas` file. */
export function parseJsonCanvas(text: string): JsonCanvasFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error(`Not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!parsed || typeof parsed !== "object") throw new Error("Not a JSON Canvas file");
  const r = parsed as Record<string, unknown>;
  const nodes = Array.isArray(r.nodes) ? r.nodes : null;
  const edges = Array.isArray(r.edges) ? r.edges : [];
  if (!nodes) throw new Error("JSON Canvas file has no nodes array");
  return { nodes: nodes as JsonCanvasNode[], edges: edges as JsonCanvasEdge[] };
}

function finite(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function isSide(v: unknown): v is Side {
  return typeof v === "string" && (SIDES as string[]).includes(v);
}

/** Map a JSON Canvas file onto new board records (ids minted fresh). */
export function fromJsonCanvas(file: JsonCanvasFile, opts: ImportOptions): ImportResult {
  const items: ItemMap = {};
  const warnings: string[] = [];
  const idMap = new Map<string, string>();
  let z: string | null = null;
  let cards = 0;
  const notes = opts.notes ?? [];

  for (const node of file.nodes) {
    if (!node || typeof node !== "object") continue;
    const kind = str(node.type);
    const x = Math.round(finite(node.x, 0));
    const y = Math.round(finite(node.y, 0));
    const w = Math.max(40, Math.round(finite(node.width, 240)));
    const h = Math.max(32, Math.round(finite(node.height, 120)));
    const accent = presetToColor(str(node.color) || undefined);
    const style = accent ? { accent } : {};
    const id = opts.makeId(kind === "group" ? "frame" : kind === "link" ? "link" : kind === "file" ? "note" : "text");
    z = keyBetween(z, null);
    let item: BoardItem | null = null;
    const base = { id, x, y, w, h, z, ...(Object.keys(style).length ? { style } : {}) };
    switch (kind) {
      case "text": {
        const text: TextItem = { ...base, kind: "text", payload: { text: str(node.text) } };
        item = text;
        cards++;
        break;
      }
      case "link": {
        const url = str(node.url);
        const link: LinkItem = { ...base, kind: "link", payload: { url, title: hostnameOf(url) || url } };
        item = link;
        cards++;
        break;
      }
      case "file": {
        const path = str(node.file);
        const note = resolveNote(notes, path);
        if (note) {
          const card: NoteItem = { ...base, kind: "note", payload: { noteId: note.id } };
          item = card;
        } else if (IMAGE_EXT.test(path)) {
          const img: ImageItem = { ...base, kind: "image", payload: { src: path, caption: "" } };
          item = img;
        } else if (path) {
          const link: LinkItem = { ...base, kind: "link", payload: { url: path, title: fileNameOf(path) || path } };
          item = link;
        } else {
          warnings.push(`Skipped file node ${str(node.id) || "?"} with no file path`);
        }
        cards++;
        break;
      }
      case "group": {
        const frame: FrameItem = { ...base, kind: "frame", payload: { label: str(node.label) || "Frame" } };
        item = frame;
        break;
      }
      default:
        warnings.push(`Skipped unknown node type “${kind || "?"}”`);
        break;
    }
    if (!item) continue;
    const oldId = str(node.id);
    if (oldId) idMap.set(oldId, item.id);
    items[item.id] = item;
  }

  let edgeCount = 0;
  for (const edge of file.edges) {
    if (!edge || typeof edge !== "object") continue;
    const from = idMap.get(str(edge.fromNode));
    const to = idMap.get(str(edge.toNode));
    if (!from || !to || from === to) {
      warnings.push(`Skipped edge ${str(edge.id) || "?"}: missing endpoint`);
      continue;
    }
    const rawLabel = str(edge.label).trim();
    const relation: Relation = isRelation(rawLabel.toLowerCase()) ? (rawLabel.toLowerCase() as Relation) : "link";
    z = keyBetween(z, null);
    const item: EdgeItem = {
      id: opts.makeId("edge"),
      kind: "edge",
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      z,
      payload: {
        from,
        to,
        ...(isSide(edge.fromSide) ? { fromSide: edge.fromSide } : {}),
        ...(isSide(edge.toSide) ? { toSide: edge.toSide } : {}),
        label: rawLabel || (relation !== "link" ? relation : ""),
        relation,
        ...(edge.toEnd === "none" ? { arrow: false } : {}),
      },
    };
    items[item.id] = item;
    edgeCount++;
  }
  return { items, warnings, cards, edges: edgeCount };
}

/** Export file name for a board title. */
export function canvasFileName(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "board"}.canvas`;
}

