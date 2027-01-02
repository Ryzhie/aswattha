// W4 — Board: the edgeless canvas (plans/aswattha-ui.md §C5, ORIG-42, ORIG-61).
//
// Live DOM cards (note, text, image, link, frame) over one canvas2d layer for
// edges, strokes, selection, handles, marquee, snap guides and labels. The
// document lives in `canvas/model.ts`; this screen owns interaction, session
// camera, undo/redo and persistence.

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { bindTouchPointers } from "../lib/touch";
import { bindTrackpadGestures } from "../lib/trackpad";
import {
  RELATION_HINT,
  RELATION_ICON,
  RELATION_PICK_ORDER,
  RELATION_VAR,
  RELATION_VERB,
  SIDES,
  clamp,
  chooseSides,
  clampZoom,
  copySelection,
  deleteItems,
  deserializeBoard,
  distanceToEdge,
  duplicateItems,
  edgeBounds,
  edgeGeomOf,
  edgeGeometry,
  fitCamera,
  hostnameOf,
  isContainer,
  isItemVisible,
  itemIdPrefix,
  itemRect,
  loadSessionCamera,
  makeId,
  markdownExcerpt,
  movingSet,
  nearestSide,
  nextZ,
  normRect,
  pasteClipboard,
  pointInRect,
  rectsIntersect,
  saveSessionCamera,
  screenToWorld,
  serializeBoard,
  sideAnchor,
  snapMove,
  sortedItems,
  translateItems,
  viewportRect,
  worldToScreen,
  type BoardDoc,
  type BoardItem,
  type BoardSummary,
  type Camera,
  type EdgeItem,
  type FrameItem,
  type ImageItem,
  type ItemMap,
  type BoardCardItem,
  type LinkItem,
  type ThoughtItem,
  type NoteItem,
  type Point,
  type Rect,
  type Relation,
  type Side,
  type SnapGuide,
  type StrokeItem,
  type TextItem,
} from "../canvas/model";
import { canvasFileName, fromJsonCanvas, parseJsonCanvas, toJsonCanvas } from "../canvas/jsoncanvas";
import { clearBoardFocus, requestBoardFocus, useBoardFocus } from "../canvas/boardFocus";
import { rankNoteChoices } from "../canvas/notePicker";
import { clearBoardStatus, setBoardStatus } from "../canvas/boardStatus";
import { BoardIcon, type BoardIconName } from "../canvas/icons";
import { drawBoard, drawInkHighlight, readBoardColors, type BoardColors, type LiveEdgeState } from "../canvas/render";
import {
  ERASE_MODES,
  INK_BRUSHES,
  INK_COLORS,
  INK_SIZES,
  appendStrokePoint,
  beginStroke,
  eraseAt,
  eraserRadius,
  hitStrokeAt,
  inkCssVar,
  loadEraserPrefs,
  loadInkPrefs,
  saveEraserPrefs,
  saveInkPrefs,
  selectionAfterStroke,
  strokeHasLength,
  withoutItems,
  type EraserPrefs,
  type InkPrefs,
} from "../canvas/ink";
import { HoldButton } from "../history/HoldButton";
import { STATE_COLOR, STATE_LABEL, folderOf, noteState, wordsIn } from "../lib/format";
import { Icon } from "../lib/icons";
import { Dither } from "../components/Undertone";
import { stripMarkdown } from "../lib/markdown";
import type { NoteState, ThoughtEntry } from "../lib/types";
import { requestBlockFocus } from "../editor/focusBus";
import { RELATION_CONFIDENCE_FLOOR, cardInferText, inferRelation } from "../canvas/relationInfer";
import { useApp } from "../state/store";
import "../styles/board.css";
import { openExternal } from "../lib/openExternal";

type Tool = "select" | "note" | "text" | "image" | "link" | "board" | "thought" | "frame" | "connect" | "pen" | "eraser";
type Corner = "nw" | "ne" | "se" | "sw";
type SaveState = "idle" | "saving" | "saved" | "error";

const TOOLS: { id: Tool; label: string; key: string; icon: BoardIconName }[] = [
  { id: "select", label: "Select", key: "V", icon: "select" },
  { id: "note", label: "Stream card", key: "N", icon: "note" },
  { id: "text", label: "Text card", key: "T", icon: "text" },
  { id: "image", label: "Image card", key: "I", icon: "image" },
  { id: "link", label: "Link card", key: "L", icon: "link" },
  { id: "board", label: "Board card", key: "B", icon: "frame" },
  { id: "thought", label: "Note card", key: "H", icon: "note" },
  { id: "frame", label: "Frame", key: "R", icon: "frame" },
  { id: "connect", label: "Connector", key: "C", icon: "connect" },
  { id: "pen", label: "Ink", key: "P", icon: "pen" },
  { id: "eraser", label: "Eraser", key: "E", icon: "eraser" },
];

const TOOL_HINTS: Record<Tool, string> = {
  select: "",
  note: "Stream tool · click the board to place a card",
  text: "Text tool · click the board to place a card",
  image: "Image tool · click the board to place an image",
  link: "Link tool · click the board to place a link",
  board: "Board card tool · click the board to link another board",
  thought: "Note card tool · click the board to place a note",
  frame: "Frame tool · drag to draw a frame",
  connect: "Connector tool · click the source card, then the target",
  pen: "Ink · drag to draw, P for brushes",
  eraser: "Eraser · drag across a stroke to remove it",
};

const LAST_BOARD_KEY = "aswattha.board.last";
const EMPTY_ITEMS: ItemMap = {};

interface NoteCardData {
  noteId: string;
  title: string;
  folder: string;
  state: NoteState;
  excerpt: string;
  body: string;
  words: number;
  backlinks: number;
  updatedMs: number;
  missing?: boolean;
}

interface PopoverState {
  kind: "image" | "link" | "note" | "board" | "thought";
  sx: number;
  sy: number;
  world: Point;
}

type DragState =
  | { type: "pan"; startClient: Point; startCam: Camera }
  | { type: "marquee"; startWorld: Point; base: Set<string>; additive: boolean }
  | {
      type: "move";
      startWorld: Point;
      startClient: Point;
      baseItems: ItemMap;
      ids: Set<string>;
      snapshot: string;
      pushed: boolean;
      moved: boolean;
    }
  | {
      type: "resize";
      corner: Corner;
      startWorld: Point;
      baseItems: ItemMap;
      id: string;
      snapshot: string;
      pushed: boolean;
      moved: boolean;
    }
  | { type: "frame-draw"; id: string; startWorld: Point; snapshot: string }
  | { type: "connect"; fromId: string; fromSide: Side; target: { id: string; side: Side } | null }
  | { type: "pen"; id: string; snapshot: string; lastWorld: Point; baseX: number; baseY: number; points: [number, number][] }
  | { type: "erase"; snapshot: string; removed: boolean };

interface PinchState {
  startDist: number;
  startZoom: number;
  startMid: Point;
  startCam: Camera;
}

function prefersReduced(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable === true;
}

function isResizableItem(item: BoardItem): boolean {
  return (
    item.kind === "note" ||
    item.kind === "text" ||
    item.kind === "image" ||
    item.kind === "link" ||
    item.kind === "board" ||
    item.kind === "thought" ||
    item.kind === "frame" ||
    item.kind === "stack" ||
    item.kind === "swatch"
  );
}

function isConnectableItem(item: BoardItem): boolean {
  return item.kind === "note" || item.kind === "text" || item.kind === "image" || item.kind === "link" || item.kind === "board" || item.kind === "thought" || item.kind === "swatch";
}

function cornersOf(r: Rect): { corner: Corner; x: number; y: number }[] {
  return [
    { corner: "nw", x: r.x, y: r.y },
    { corner: "ne", x: r.x + r.w, y: r.y },
    { corner: "se", x: r.x + r.w, y: r.y + r.h },
    { corner: "sw", x: r.x, y: r.y + r.h },
  ];
}

function hitCorner(item: BoardItem, sx: number, sy: number, cam: Camera): Corner | null {
  if (!isResizableItem(item)) return null;
  for (const c of cornersOf(itemRect(item))) {
    const p = worldToScreen(c.x, c.y, cam);
    if (Math.abs(p.x - sx) <= 10 && Math.abs(p.y - sy) <= 10) return c.corner;
  }
  return null;
}

function hitSideHandle(item: BoardItem, sx: number, sy: number, cam: Camera): Side | null {
  if (!isConnectableItem(item)) return null;
  for (const side of SIDES) {
    const a = sideAnchor(itemRect(item), side);
    const p = worldToScreen(a.x, a.y, cam);
    if (Math.hypot(p.x - sx, p.y - sy) <= 10) return side;
  }
  return null;
}

function hitFrameBorder(items: ItemMap, sx: number, sy: number, cam: Camera): BoardItem | null {
  const containers = sortedItems(items)
    .filter(isContainer)
    .reverse();
  const tol = 6;
  for (const f of containers) {
    const tl = worldToScreen(f.x, f.y, cam);
    const br = worldToScreen(f.x + f.w, f.y + f.h, cam);
    const inOuter = sx >= tl.x - tol && sx <= br.x + tol && sy >= tl.y - tol && sy <= br.y + tol;
    const inInner = sx > tl.x + tol && sx < br.x - tol && sy > tl.y + tol && sy < br.y - tol;
    if (inOuter && !inInner) return f;
  }
  return null;
}

/** Topmost item under a world point (cards win over containers; containers
 * only respond on their top-left label chip). Pointer capture retargets
 * dblclick to the stage, so double-click resolves hits geometrically. */
function hitItemAtPoint(items: ItemMap, world: Point): BoardItem | null {
  const list = sortedItems(items)
    .filter((it) => it.kind !== "edge" && it.kind !== "meta")
    .reverse();
  for (const it of list) {
    if (isContainer(it)) continue;
    if (pointInRect(world.x, world.y, itemRect(it))) return it;
  }
  for (const it of list) {
    if (!isContainer(it)) continue;
    const r = itemRect(it);
    const inLabel = world.x >= r.x - 4 && world.x <= r.x + 240 && world.y >= r.y - 16 && world.y <= r.y + 26;
    if (inLabel) return it;
  }
  return null;
}

function hitConnectableAt(items: ItemMap, world: Point, excludeId: string): BoardItem | null {
  const cards = sortedItems(items)
    .filter((it) => isConnectableItem(it) && it.id !== excludeId)
    .reverse();
  for (const it of cards) {
    const r = itemRect(it);
    if (world.x >= r.x && world.x <= r.x + r.w && world.y >= r.y && world.y <= r.y + r.h) return it;
  }
  return null;
}

function hitEdgeAt(items: ItemMap, world: Point, zoom: number): string | null {
  const edges = sortedItems(items)
    .filter((it): it is EdgeItem => it.kind === "edge")
    .reverse();
  for (const edge of edges) {
    const geom = edgeGeomOf(items, edge);
    if (!geom) continue;
    if (distanceToEdge(geom, world) * zoom <= 8) return edge.id;
  }
  return null;
}

function BoardImpl({ boardId, active }: { boardId: string; active: boolean }) {
  const app = useApp();
  const activeRef = useRef(active);
  activeRef.current = active;
  const { backend, notes, toast, openNote, upsertNote, openBoard, setTabTitle, closeTab } = app;

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [doc, setDoc] = useState<BoardDoc | null>(null);
  const docRef = useRef<BoardDoc | null>(null);
  const focus = useBoardFocus();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const camRef = useRef<Camera>(cam);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [tool, setToolState] = useState<Tool>("select");
  const toolRef = useRef<Tool>(tool);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editingIdRef = useRef<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredHandle, setHoveredHandle] = useState<{ id: string; side: Side } | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [liveEdge, setLiveEdge] = useState<LiveEdgeState | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [edgePicker, setEdgePicker] = useState<{ edgeId: string; sx: number; sy: number } | null>(null);
  const [formImage, setFormImage] = useState({ src: "", caption: "" });
  const [formLink, setFormLink] = useState({ url: "", title: "" });
  const [noteQuery, setNoteQuery] = useState("");
  const [thoughtQuery, setThoughtQuery] = useState("");
  const [thoughtChoices, setThoughtChoices] = useState<ThoughtEntry[]>([]);
  const [noteData, setNoteData] = useState<Record<string, NoteCardData>>({});
  const noteDataRef = useRef(noteData);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [, setHistoryTick] = useState(0);
  const [ink, setInk] = useState<InkPrefs>(() => loadInkPrefs(boardId));
  const [eraserPrefs, setEraserPrefs] = useState<EraserPrefs>(() => loadEraserPrefs(boardId));
  const [inkOpen, setInkOpen] = useState(false);
  const [inkPos, setInkPos] = useState<{ left: number; top: number } | null>(null);
  const [eraserCursor, setEraserCursor] = useState<Point | null>(null);
  const dockBrushRef = useRef<HTMLButtonElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const spaceRef = useRef(false);
  const [panning, setPanning] = useState(false);

  // the docked palette owns the bottom of the board, so the global toast
  // floats above it while a board is on screen (board.css)
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.dataset.board = "1";
    return () => {
      delete root.dataset.board;
    };
  }, [active]);

  const live = useRef({
    selected,
    tool,
    editingId,
    hoveredId,
    hoveredHandle,
    marquee,
    guides,
    liveEdge,
    connectFrom,
    menuOpen,
    popover,
    edgePicker,
    inkOpen,
    ink,
    eraserPrefs,
    eraserCursor,
  });
  live.current = { selected, tool, editingId, hoveredId, hoveredHandle, marquee, guides, liveEdge, connectFrom, menuOpen, popover, edgePicker, inkOpen, ink, eraserPrefs, eraserCursor };
  toolRef.current = tool;
  editingIdRef.current = editingId;
  noteDataRef.current = noteData;

  const items = doc?.items ?? EMPTY_ITEMS;
  const itemsRef = useRef<ItemMap>(items);
  itemsRef.current = items;

  // refs for imperative paint / persistence
  const dragRef = useRef<DragState | null>(null);
  const pointersRef = useRef<Map<number, Point>>(new Map());
  const pinchRef = useRef<PinchState | null>(null);
  const historyRef = useRef<{ undo: string[]; redo: string[] }>({ undo: [], redo: [] });
  const clipboardRef = useRef<{ items: BoardItem[]; edges: EdgeItem[] } | null>(null);
  const pasteCountRef = useRef(0);
  const editSnapshotRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const colorsRef = useRef<BoardColors | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const dprRef = useRef(1);
  const glideRef = useRef<Camera | null>(null);
  const glideRaf = useRef(0);
  const glideLast = useRef(0);

  const snapshotItems = useCallback(() => JSON.stringify(docRef.current?.items ?? {}), []);

  const applyItems = useCallback((nextItems: ItemMap, extra?: Partial<Pick<BoardDoc, "title" | "mode">>) => {
    const cur = docRef.current;
    if (!cur) return;
    const next: BoardDoc = { ...cur, ...extra, items: nextItems, updated_at_ms: Date.now() };
    docRef.current = next;
    dirtyRef.current = true;
    setDoc(next);
  }, []);

  const pushUndo = useCallback(
    (snap?: string) => {
      const h = historyRef.current;
      h.undo.push(snap ?? snapshotItems());
      if (h.undo.length > 50) h.undo.shift();
      h.redo = [];
      setHistoryTick((t) => t + 1);
    },
    [snapshotItems],
  );

  const applySnapshot = useCallback(
    (snapshot: string) => {
      const parsed = JSON.parse(snapshot) as ItemMap;
      applyItems(parsed);
      setSelected((prev) => {
        const next = new Set<string>();
        for (const id of prev) if (parsed[id]) next.add(id);
        return next;
      });
    },
    [applyItems],
  );

  const undo = useCallback(() => {
    const h = historyRef.current;
    const snap = h.undo.pop();
    if (!snap) {
      toast("Nothing to undo");
      return;
    }
    h.redo.push(snapshotItems());
    applySnapshot(snap);
    setEditingId(null);
    editSnapshotRef.current = null;
    setHistoryTick((t) => t + 1);
    toast("Undone");
  }, [applySnapshot, snapshotItems, toast]);

  const redo = useCallback(() => {
    const h = historyRef.current;
    const snap = h.redo.pop();
    if (!snap) {
      toast("Nothing to redo");
      return;
    }
    h.undo.push(snapshotItems());
    applySnapshot(snap);
    setEditingId(null);
    editSnapshotRef.current = null;
    setHistoryTick((t) => t + 1);
    toast("Redone");
  }, [applySnapshot, snapshotItems, toast]);

  // ── camera ──────────────────────────────────────────────────────────────
  const stopGlide = useCallback(() => {
    glideRef.current = null;
    if (glideRaf.current) {
      cancelAnimationFrame(glideRaf.current);
      glideRaf.current = 0;
    }
  }, []);

  const setCameraNow = useCallback((c: Camera) => {
    camRef.current = c;
    setCam(c);
  }, []);

  const glideTo = useCallback(
    (target: Camera) => {
      stopGlide();
      if (prefersReduced()) {
        setCameraNow(target);
        return;
      }
      glideRef.current = target;
      glideLast.current = performance.now();
      const tick = (now: number) => {
        const t = glideRef.current;
        if (!t || !activeRef.current) {
          glideRef.current = null;
          glideRaf.current = 0;
          return;
        }
        const cur = camRef.current;
        const dt = Math.min(50, Math.max(1, now - glideLast.current));
        glideLast.current = now;
        const k = 1 - Math.pow(0.0022, dt / 1000);
        const next = {
          x: cur.x + (t.x - cur.x) * k,
          y: cur.y + (t.y - cur.y) * k,
          zoom: cur.zoom + (t.zoom - cur.zoom) * k,
        };
        if (Math.abs(t.x - next.x) < 0.35 && Math.abs(t.y - next.y) < 0.35 && Math.abs(t.zoom - next.zoom) < 0.0012) {
          setCameraNow(t);
          glideRef.current = null;
          glideRaf.current = 0;
          return;
        }
        setCameraNow(next);
        glideRaf.current = requestAnimationFrame(tick);
      };
      glideRaf.current = requestAnimationFrame(tick);
    },
    [setCameraNow, stopGlide],
  );

  const zoomAt = useCallback(
    (factor: number, sx: number, sy: number) => {
      stopGlide();
      const c = camRef.current;
      const wx = (sx - c.x) / c.zoom;
      const wy = (sy - c.y) / c.zoom;
      const z = clampZoom(c.zoom * factor);
      setCameraNow({ x: sx - wx * z, y: sy - wy * z, zoom: z });
    },
    [setCameraNow, stopGlide],
  );

  const panBy = useCallback(
    (dx: number, dy: number) => {
      stopGlide();
      const c = camRef.current;
      setCameraNow({ x: c.x + dx, y: c.y + dy, zoom: c.zoom });
    },
    [setCameraNow, stopGlide],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const el = stageRef.current;
      const w = el?.clientWidth ?? sizeRef.current.w;
      const h = el?.clientHeight ?? sizeRef.current.h;
      zoomAt(factor, w / 2, h / 2);
    },
    [zoomAt],
  );

  const fit = useCallback(() => {
    const el = stageRef.current;
    const w = el?.clientWidth ?? sizeRef.current.w;
    const h = el?.clientHeight ?? sizeRef.current.h;
    glideTo(fitCamera(docRef.current?.items ?? {}, w, h));
  }, [glideTo]);

  // ── painting ────────────────────────────────────────────────────────────
  const paint = useCallback((pulseMs: number) => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = dprRef.current;
    if (!colorsRef.current) colorsRef.current = readBoardColors(stage);
    const l = live.current;
    const drawState = {
      width: canvas.width / dpr,
      height: canvas.height / dpr,
      dpr,
      camera: camRef.current,
      items: docRef.current?.items ?? EMPTY_ITEMS,
      selected: l.selected,
      hoveredId: l.hoveredId,
      hoveredHandle: l.hoveredHandle,
      marquee: l.marquee,
      guides: l.guides,
      liveEdge: l.liveEdge,
      editingId: l.editingId,
      colors: colorsRef.current,
      pulseMs,
      reducedMotion: prefersReduced(),
      eraser: l.eraserCursor && l.tool === "eraser" ? { x: l.eraserCursor.x, y: l.eraserCursor.y, radius: eraserRadius(l.eraserPrefs.size) } : null,
    };
    drawBoard(ctx, drawState);
    const under = inkRef.current;
    const uctx = under?.getContext("2d");
    if (under && uctx) drawInkHighlight(uctx, drawState);
  }, []);

  // ── load / session ──────────────────────────────────────────────────────
  const refreshBoards = useCallback(async () => {
    try {
      setBoards(await backend.listBoards());
    } catch {
      /* the menu still works without the list */
    }
  }, [backend]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDoc(null);
    docRef.current = null;
    dirtyRef.current = false;
    setSelected(new Set());
    setEditingId(null);
    editSnapshotRef.current = null;
    setToolState("select");
    setConnectFrom(null);
    setLiveEdge(null);
    setMenuOpen(false);
    setPopover(null);
    setInkOpen(false);
    setEraserCursor(null);
    setInk(loadInkPrefs(boardId));
    setEraserPrefs(loadEraserPrefs(boardId));
    setMarquee(null);
    setGuides([]);
    historyRef.current = { undo: [], redo: [] };
    (async () => {
      try {
        const file = await backend.readBoard(boardId);
        if (cancelled) return;
        const d = deserializeBoard(file);
        docRef.current = d;
        setDoc(d);
        const stage = stageRef.current;
        const w = stage?.clientWidth ?? 0;
        const h = stage?.clientHeight ?? 0;
        const saved = loadSessionCamera(boardId);
        const c = saved ?? fitCamera(d.items, w || 1000, h || 700);
        camRef.current = c;
        setCam(c);
        setLoading(false);
        try {
          localStorage.setItem(LAST_BOARD_KEY, boardId);
        } catch {
          /* ignore */
        }
        void refreshBoards();
      } catch (e) {
        if (!cancelled) {
          setError(String(e instanceof Error ? e.message : e));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [boardId, backend, refreshBoards]);

  // tab title follows the document title
  useEffect(() => {
    if (doc?.title) setTabTitle(`board:${boardId}`, doc.title);
  }, [doc?.title, boardId, setTabTitle]);

  // stage size + canvas backing store
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    dprRef.current = dpr;
    const w = Math.max(1, Math.round(size.w * dpr));
    const h = Math.max(1, Math.round(size.h * dpr));
    for (const canvas of [canvasRef.current, inkRef.current]) {
      if (!canvas) continue;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    }
  }, [size]);

  // Per-note Edgeless (W24): select and centre the requested card. If the card
  // was persisted by another surface while this tab stayed mounted, merge it
  // in from disk before selecting it.
  useEffect(() => {
    if (!active || loading || !focus || focus.boardId !== boardId) return;
    const cur = docRef.current;
    if (!cur) return;
    const stage = stageRef.current;
    const w = stage?.clientWidth ?? sizeRef.current.w;
    const h = stage?.clientHeight ?? sizeRef.current.h;
    const centreOn = (item: BoardItem) => {
      setSelected(new Set([focus.itemId]));
      setToolState("select");
      setEditingId(null);
      if (w > 0 && h > 0) {
        const zoom = Math.min(1.25, Math.max(0.75, camRef.current.zoom || 1));
        glideTo({
          x: w / 2 - (item.x + item.w / 2) * zoom,
          y: h / 2 - (item.y + item.h / 2) * zoom,
          zoom,
        });
      }
      clearBoardFocus(boardId, focus.itemId);
    };
    const local = cur.items[focus.itemId];
    if (local) {
      centreOn(local);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const file = await backend.readBoard(boardId);
        if (cancelled) return;
        const persisted = deserializeBoard(file);
        const added = persisted.items[focus.itemId];
        if (!added || !docRef.current) {
          clearBoardFocus(boardId, focus.itemId);
          return;
        }
        applyItems({ ...docRef.current.items, [focus.itemId]: added });
        centreOn(added);
      } catch {
        clearBoardFocus(boardId, focus.itemId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, applyItems, backend, boardId, focus, glideTo, loading]);

  // the relation picker closes on any click outside it or its chip
  useEffect(() => {
    if (!edgePicker) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.closest(".board-edge-picker, .be-chip")) return;
      setEdgePicker(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [edgePicker]);

  // theme colours
  useEffect(() => {
    const stage = stageRef.current;
    colorsRef.current = stage ? readBoardColors(stage) : null;
  }, [app.theme, loading]);

  // repaint after every render — coalesced to one rAF and skipped while the
  // board tab is hidden.
  useEffect(() => {
    if (!active) return;
    let raf = requestAnimationFrame((now) => {
      raf = 0;
      paint(now);
    });
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  });

  const hasSelectedEdge = useMemo(() => {
    if (!doc) return false;
    for (const id of selected) if (doc.items[id]?.kind === "edge") return true;
    return false;
  }, [doc, selected]);

  // selected connector pulse (2600 ms) — only while the board is active and
  // the window is visible.
  useEffect(() => {
    if (!active || !hasSelectedEdge || prefersReduced()) return;
    let raf = 0;
    let stopped = false;
    const loop = (now: number) => {
      raf = 0;
      if (stopped) return;
      paint(now);
      if (!document.hidden) raf = requestAnimationFrame(loop);
    };
    const start = () => {
      if (!raf && !stopped && !document.hidden) raf = requestAnimationFrame(loop);
    };
    const onVis = () => {
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      } else start();
    };
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [active, hasSelectedEdge, paint]);

  // session camera (never part of the document)
  useEffect(() => {
    if (loading) return;
    const timer = window.setTimeout(() => saveSessionCamera(boardId, cam), 250);
    return () => window.clearTimeout(timer);
  }, [cam, boardId, loading]);

  // unmount: stop rAF loops; leaving the tab also stops any camera glide
  useEffect(
    () => () => {
      if (glideRaf.current) cancelAnimationFrame(glideRaf.current);
    },
    [],
  );
  useEffect(() => {
    if (!active) stopGlide();
  }, [active, stopGlide]);

  // ── persistence ─────────────────────────────────────────────────────────
  const saveNow = useCallback(async () => {
    const d = docRef.current;
    if (!d) return;
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    dirtyRef.current = false;
    setSaveState("saving");
    try {
      await backend.saveBoard(serializeBoard(d));
      if (!dirtyRef.current) setSaveState("saved");
    } catch (e) {
      dirtyRef.current = true;
      setSaveState("error");
      toast(`Could not save board: ${String(e)}`, "error");
    }
  }, [backend, toast]);

  useEffect(() => {
    if (!doc || !dirtyRef.current) return;
    setSaveState("saving");
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void saveNow();
    }, 500);
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [doc, saveNow]);

  useEffect(
    () => () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const d = docRef.current;
      if (d && dirtyRef.current) {
        dirtyRef.current = false;
        void backend.saveBoard(serializeBoard(d));
      }
    },
    [backend],
  );

  // ── note card data ──────────────────────────────────────────────────────
  const noteIdsKey = useMemo(() => {
    if (!doc) return "";
    const set = new Set<string>();
    for (const it of Object.values(doc.items)) if (it.kind === "note") set.add(it.payload.noteId);
    return [...set].sort().join("|");
  }, [doc]);

  const noteIds = useMemo(() => (noteIdsKey ? noteIdsKey.split("|") : []), [noteIdsKey]);
  const noteSig = noteIds
    .map((id) => {
      const n = notes.find((x) => x.id === id);
      return `${id}:${n?.updated_ms ?? 0}`;
    })
    .join(",");

  useEffect(() => {
    let cancelled = false;
    const missing: string[] = [];
    for (const id of noteIds) {
      const cached = noteDataRef.current[id];
      const n = notes.find((x) => x.id === id);
      const wantMs = n?.updated_ms ?? 0;
      if (!cached || cached.updatedMs !== wantMs) missing.push(id);
    }
    if (!missing.length) return;
    (async () => {
      const updates: Record<string, NoteCardData> = {};
      for (const id of missing) {
        try {
          const res = await backend.readNote(id);
          const body = res.markdown;
          updates[id] = {
            noteId: id,
            title: res.note.title,
            folder: folderOf(res.note.path) || "notes",
            state: noteState(res.note),
            excerpt: markdownExcerpt(body),
            body,
            words: wordsIn(body),
            backlinks: res.backlinks.length,
            updatedMs: res.note.updated_ms,
          };
        } catch {
          const n = notes.find((x) => x.id === id);
          updates[id] = {
            noteId: id,
            title: n?.title ?? "Missing stream",
            folder: n ? folderOf(n.path) || "notes" : "notes",
            state: n ? noteState(n) : "archived",
            excerpt: "This stream is not in the vault.",
            body: "",
            words: 0,
            backlinks: 0,
            updatedMs: n?.updated_ms ?? 0,
            missing: true,
          };
        }
      }
      if (!cancelled) setNoteData((prev) => ({ ...prev, ...updates }));
    })();
    return () => {
      cancelled = true;
    };
  }, [noteIdsKey, noteSig, backend, notes, noteIds]);

  // ── status bar ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!active) return;
    if (!doc) {
      setBoardStatus({ boardId, cards: 0, frames: 0, connectors: 0, strokes: 0 });
      return;
    }
    let cards = 0;
    let frames = 0;
    let connectors = 0;
    let strokes = 0;
    for (const it of Object.values(doc.items)) {
      if (it.kind === "meta") continue;
      if (isContainer(it)) frames++;
      else if (it.kind === "edge") connectors++;
      else if (it.kind === "stroke") strokes++;
      else cards++;
    }
    setBoardStatus({ boardId, cards, frames, connectors, strokes });
  }, [active, boardId, doc]);

  useEffect(
    () => () => {
      clearBoardStatus(boardId);
    },
    [boardId],
  );

  // ── tool selection ──────────────────────────────────────────────────────
  const chooseTool = useCallback(
    (next: Tool) => {
      setToolState(next);
      if (next !== "connect") {
        setConnectFrom(null);
        setLiveEdge(null);
      }
      if (next !== "select") setPopover(null);
      if (next !== "pen" && next !== "eraser") setInkOpen(false);
      if (next !== "eraser") setEraserCursor(null);
      const hint = TOOL_HINTS[next];
      if (hint) toast(hint);
    },
    [toast],
  );

  // ── ink (W86): the brush, nib and colour persist per board and session ──
  const updateInk = useCallback(
    (patch: Partial<InkPrefs>) => {
      setInk((prev) => {
        const next = { ...prev, ...patch };
        saveInkPrefs(boardId, next);
        return next;
      });
    },
    [boardId],
  );

  const updateEraser = useCallback(
    (patch: Partial<EraserPrefs>) => {
      setEraserPrefs((prev) => {
        const next = { ...prev, ...patch };
        saveEraserPrefs(boardId, next);
        return next;
      });
    },
    [boardId],
  );

  /** W99 — the docked palette makes a colour one click away: picking one
   *  switches to the pen if another tool was in hand. */
  const pickInkColor = useCallback(
    (color: InkPrefs["color"]) => {
      updateInk({ color });
      if (toolRef.current !== "pen") chooseTool("pen");
    },
    [chooseTool, updateInk],
  );

  /** The brush drawer opens off the dock's brush name and sits above it when
   *  there is room, else below. */
  const openInkPopover = useCallback((anchor: HTMLElement | null) => {
    const stage = stageRef.current;
    const btn = anchor;
    const W = 264;
    const H = 190;
    if (stage && btn) {
      const sr = stage.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      const w = sr.width || sizeRef.current.w;
      const h = sr.height || sizeRef.current.h;
      const left = clamp(br.left - sr.left + br.width / 2 - W / 2, 8, Math.max(8, w - W - 8));
      const above = br.top - sr.top - H - 8;
      const top = above >= 8 ? above : clamp(Math.round(br.bottom - sr.top + 8), 8, Math.max(8, h - H - 8));
      setInkPos({ left: Math.round(left), top: Math.round(top) });
    }
    setInkOpen(true);
  }, []);

  const toggleInkPopover = useCallback(
    (anchor: HTMLElement | null) => {
      if (inkOpen) {
        setInkOpen(false);
        return;
      }
      openInkPopover(anchor);
    },
    [inkOpen, openInkPopover],
  );

  // ── edit operations ─────────────────────────────────────────────────────
  /** The text a connector infers its meaning from: the SOURCE card's words. */
  const inferTextOf = useCallback((item: BoardItem): string => {
    if (item.kind === "note") {
      const nd = noteDataRef.current[item.payload.noteId];
      const raw = nd ? `${nd.title}\n${nd.body || nd.excerpt}` : "";
      return stripMarkdown(raw).trim();
    }
    return cardInferText({ kind: item.kind, payload: item.payload as Record<string, unknown> });
  }, []);

  /** Open a note card's note. A card whose note is gone says so in place —
   *  it never navigates to some other note or board. */
  const openCardNote = useCallback(
    (noteId: string) => {
      const nd = noteDataRef.current[noteId];
      if (nd?.missing) {
        toast("This stream is not in the vault — the card points at a missing stream", "error");
        return;
      }
      openNote(noteId);
    },
    [openNote, toast],
  );

  const anchorPickerAt = useCallback((edgeId: string, worldMid: Point) => {
    const stage = stageRef.current;
    if (!stage) return;
    const sp = worldToScreen(worldMid.x, worldMid.y, camRef.current);
    setEdgePicker({ edgeId, sx: sp.x, sy: sp.y });
  }, []);

  const createEdge = useCallback(
    (fromId: string, toId: string, fromSide?: Side, toSide?: Side) => {
      const cur = docRef.current;
      if (!cur) return;
      const a = cur.items[fromId];
      const b = cur.items[toId];
      if (!a || !b || fromId === toId) return;
      pushUndo();
      // W49: the connector's meaning is INFERRED from the source card's
      // sentence — never drawn from a counter. Same gesture → same relation.
      const guess = inferRelation(inferTextOf(a));
      const auto = (() => {
        const ra = itemRect(a);
        const rb = itemRect(b);
        if (rb.x > ra.x + ra.w + 8) return { fromSide: "right" as Side, toSide: "left" as Side };
        if (ra.x > rb.x + rb.w + 8) return { fromSide: "left" as Side, toSide: "right" as Side };
        if (rb.y > ra.y + ra.h) return { fromSide: "bottom" as Side, toSide: "top" as Side };
        return { fromSide: "top" as Side, toSide: "bottom" as Side };
      })();
      const id = makeId("edg");
      const edge: EdgeItem = {
        id,
        kind: "edge",
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        z: nextZ(cur.items),
        payload: {
          from: fromId,
          to: toId,
          fromSide: fromSide ?? auto.fromSide,
          toSide: toSide ?? auto.toSide,
          label: guess.relation === "link" ? "" : guess.relation,
          relation: guess.relation,
        },
      };
      applyItems({ ...cur.items, [id]: edge });
      setSelected(new Set([id]));
      const geom = edgeGeometry(a, b, edge.payload.fromSide, edge.payload.toSide);
      if (guess.confidence < RELATION_CONFIDENCE_FLOOR) {
        // low confidence: show the picker with the top guess preselected —
        // one tap adjusts, Esc keeps the inference. Never silent, never vague.
        anchorPickerAt(id, geom.mid);
      }
    },
    [anchorPickerAt, applyItems, inferTextOf, pushUndo],
  );

  const setEdgeRelation = useCallback(
    (edgeId: string, relation: Relation) => {
      const cur = docRef.current;
      if (!cur) return;
      const edge = cur.items[edgeId];
      if (!edge || edge.kind !== "edge") return;
      pushUndo();
      const label = edge.payload.label === "" || edge.payload.label === edge.payload.relation ? relation : edge.payload.label;
      const next: EdgeItem = { ...edge, payload: { ...edge.payload, relation, label } };
      applyItems({ ...cur.items, [edgeId]: next });
      toast(`Connector · ${RELATION_VERB[relation]}`, "ok");
    },
    [applyItems, pushUndo, toast],
  );

  /** Place a card for the note the person picked. A note that is already on
   *  this board is brought into view instead of being duplicated. */
  const placeNoteCard = useCallback(
    (noteId: string, world: Point) => {
      const cur = docRef.current;
      if (!cur) return;
      const existing = Object.values(cur.items).find((it) => it.kind === "note" && it.payload.noteId === noteId);
      if (existing) {
        requestBoardFocus(boardId, existing.id);
        setToolState("select");
        return;
      }
      pushUndo();
      const id = makeId("crd");
      const card: NoteItem = {
        id,
        kind: "note",
        x: Math.round(world.x - 142),
        y: Math.round(world.y - 75),
        w: 284,
        h: 150,
        z: nextZ(cur.items),
        payload: { noteId },
      };
      applyItems({ ...cur.items, [id]: card });
      setSelected(new Set([id]));
      setToolState("select");
    },
    [applyItems, boardId, pushUndo],
  );

  const placeNewNoteCard = useCallback(
    async (world: Point) => {
      try {
        const created = await backend.createNote({ title: "Untitled", body: "", folder: "03 ANALYSIS", note_type: "fleeting", tags: [] });
        upsertNote(created);
        placeNoteCard(created.id, world);
      } catch (e) {
        toast(`Could not create a stream: ${String(e)}`, "error");
      }
    },
    [backend, placeNoteCard, toast, upsertNote],
  );

  /** A card that links another board: one click on it opens that board. */
  const placeBoardCard = useCallback(
    (world: Point, targetId: string) => {
      const cur = docRef.current;
      if (!cur) return;
      pushUndo();
      const id = makeId("bdc");
      const card: BoardCardItem = {
        id,
        kind: "board",
        x: Math.round(world.x - 130),
        y: Math.round(world.y - 48),
        w: 260,
        h: 96,
        z: nextZ(cur.items),
        payload: { boardId: targetId },
      };
      applyItems({ ...cur.items, [id]: card });
      setSelected(new Set([id]));
      setToolState("select");
    },
    [applyItems, pushUndo],
  );

  /** W63 — a thought card: one block on the board; it opens its stream at the thought. */
  const placeThoughtCard = useCallback(
    (entry: ThoughtEntry, world: Point) => {
      const cur = docRef.current;
      if (!cur) return;
      pushUndo();
      const id = makeId("crd");
      const card: ThoughtItem = {
        id,
        kind: "thought",
        x: Math.round(world.x - 140),
        y: Math.round(world.y - 64),
        w: 280,
        h: 128,
        z: nextZ(cur.items),
        payload: {
          noteId: entry.note_id,
          blockId: entry.id,
          text: entry.text,
          streamTitle: entry.stream_title,
        },
      };
      applyItems({ ...cur.items, [id]: card });
      setSelected(new Set([id]));
      setToolState("select");
    },
    [applyItems, pushUndo],
  );

  const openThoughtCard = useCallback(
    (noteId: string, blockId: string) => {
      requestBlockFocus(noteId, blockId);
      openNote(noteId);
    },
    [openNote],
  );

  const openBoardCard = useCallback(
    (targetId: string) => {
      const target = boards.find((b) => b.id === targetId);
      void openBoard(targetId, target?.title);
    },
    [boards, openBoard],
  );

  const placeText = useCallback(
    (world: Point) => {
      const cur = docRef.current;
      if (!cur) return;
      pushUndo();
      const id = makeId("txt");
      const card: TextItem = {
        id,
        kind: "text",
        x: Math.round(world.x - 116),
        y: Math.round(world.y - 52),
        w: 232,
        h: 104,
        z: nextZ(cur.items),
        payload: { text: "" },
      };
      editSnapshotRef.current = null;
      applyItems({ ...cur.items, [id]: card });
      setSelected(new Set([id]));
      setEditingId(id);
      setToolState("select");
    },
    [applyItems, pushUndo],
  );

  const openPopover = useCallback(
    (kind: "image" | "link" | "note" | "board" | "thought", sx: number, sy: number, world: Point) => {
      setPopover({ kind, sx, sy, world });
      setFormImage({ src: "", caption: "" });
      setFormLink({ url: "", title: "" });
      setNoteQuery("");
      setThoughtQuery("");
      if (kind === "board") void refreshBoards();
      if (kind === "thought") {
        void backend
          .thoughtLibrary?.()
          .then((list) => setThoughtChoices(list))
          .catch(() => setThoughtChoices([]));
      }
      setToolState("select");
    },
    [backend, refreshBoards],
  );

  /** W99 — the board's Add stream button opens the stream picker right there:
   *  search an existing stream and it lands as a card, no sidebar round trip. */
  const openAddStream = useCallback(() => {
    const el = stageRef.current;
    const w = el?.clientWidth ?? sizeRef.current.w;
    const h = el?.clientHeight ?? sizeRef.current.h;
    const sx = Math.max(12, Math.round(w / 2 - 164));
    const sy = Math.max(12, Math.round(h / 2 - 176));
    const world = screenToWorld(w / 2, h / 2, camRef.current);
    openPopover("note", sx, sy, world);
  }, [openPopover]);

  const submitImage = useCallback(() => {
    const cur = docRef.current;
    const pop = live.current.popover;
    if (!cur || !pop) return;
    const src = formImage.src.trim();
    if (!src) {
      toast("Add an image URL or choose a file", "error");
      return;
    }
    pushUndo();
    const id = makeId("img");
    const card: ImageItem = {
      id,
      kind: "image",
      x: Math.round(pop.world.x - 120),
      y: Math.round(pop.world.y - 95),
      w: 240,
      h: 190,
      z: nextZ(cur.items),
      payload: { src, caption: formImage.caption.trim() },
    };
    applyItems({ ...cur.items, [id]: card });
    setSelected(new Set([id]));
    setPopover(null);
    toast("Image card added", "ok");
  }, [applyItems, formImage, pushUndo, toast]);

  const submitLink = useCallback(() => {
    const cur = docRef.current;
    const pop = live.current.popover;
    if (!cur || !pop) return;
    const url = formLink.url.trim();
    if (!url) {
      toast("Add a link URL", "error");
      return;
    }
    pushUndo();
    const id = makeId("lnk");
    const title = formLink.title.trim() || hostnameOf(url) || url;
    const card: LinkItem = {
      id,
      kind: "link",
      x: Math.round(pop.world.x - 130),
      y: Math.round(pop.world.y - 48),
      w: 260,
      h: 96,
      z: nextZ(cur.items),
      payload: { url, title },
    };
    applyItems({ ...cur.items, [id]: card });
    setSelected(new Set([id]));
    setPopover(null);
    toast("Link card added", "ok");
  }, [applyItems, formLink, pushUndo, toast]);

  const handleDelete = useCallback(() => {
    const cur = docRef.current;
    const sel = live.current.selected;
    if (!cur || !sel.size) return;
    const first = cur.items[[...sel][0]];
    pushUndo();
    applyItems(deleteItems(cur.items, sel));
    setSelected(new Set());
    setEditingId(null);
    const n = sel.size;
    let text: string;
    if (n > 1) text = `${n} items deleted`;
    else if (first?.kind === "frame") text = "Frame removed";
    else if (first?.kind === "stack") text = "Stack removed";
    else if (first?.kind === "edge") text = "Connector removed";
    else if (first?.kind === "text") text = "Text card removed";
    else if (first?.kind === "stroke") text = "Stroke removed";
    else text = "Card removed from the board";
    toast(text, "info", { label: "Undo", run: undo });
  }, [applyItems, pushUndo, toast, undo]);

  /** W99 — emptying the whole board is guarded: it takes a hold, and undo
   *  brings every card and stroke back. */
  const handleClearBoard = useCallback(() => {
    const cur = docRef.current;
    if (!cur) return;
    const keep: ItemMap = {};
    for (const [id, it] of Object.entries(cur.items)) if (it.kind === "meta") keep[id] = it;
    if (Object.keys(keep).length === Object.keys(cur.items).length) {
      toast("The board is already empty");
      return;
    }
    setMenuOpen(false);
    pushUndo();
    applyItems(keep);
    setSelected(new Set());
    setEditingId(null);
    toast("Board cleared", "info", { label: "Undo", run: undo });
  }, [applyItems, pushUndo, toast, undo]);

  const handleCopy = useCallback(() => {
    const cur = docRef.current;
    const sel = live.current.selected;
    if (!cur || !sel.size) return;
    const clip = copySelection(cur.items, sel);
    if (!clip.items.length) return;
    clipboardRef.current = clip;
    pasteCountRef.current = 0;
    toast(`Copied ${clip.items.length} ${clip.items.length === 1 ? "item" : "items"}`);
  }, [toast]);

  const handlePaste = useCallback(() => {
    const clip = clipboardRef.current;
    const cur = docRef.current;
    if (!clip || !cur) return;
    pasteCountRef.current += 1;
    pushUndo();
    const res = pasteClipboard(cur.items, clip, 24 * pasteCountRef.current);
    applyItems(res.items);
    setSelected(res.ids);
  }, [applyItems, pushUndo]);

  const handleCut = useCallback(() => {
    const cur = docRef.current;
    const sel = live.current.selected;
    if (!cur || !sel.size) return;
    const clip = copySelection(cur.items, sel);
    if (!clip.items.length) return;
    clipboardRef.current = clip;
    pasteCountRef.current = 0;
    pushUndo();
    applyItems(deleteItems(cur.items, sel));
    setSelected(new Set());
    toast(`Cut ${clip.items.length} ${clip.items.length === 1 ? "item" : "items"}`, "info", { label: "Undo", run: undo });
  }, [applyItems, pushUndo, toast, undo]);

  const handleDuplicate = useCallback(() => {
    const cur = docRef.current;
    const sel = live.current.selected;
    if (!cur || !sel.size) return;
    pushUndo();
    const res = duplicateItems(cur.items, sel, 24);
    if (!res.ids.size) return;
    applyItems(res.items);
    setSelected(res.ids);
    toast("Duplicated");
  }, [applyItems, pushUndo, toast]);

  const nudge = useCallback(
    (dx: number, dy: number) => {
      const cur = docRef.current;
      const sel = live.current.selected;
      if (!cur || !sel.size) return;
      pushUndo();
      const ids = movingSet(cur.items, sel);
      applyItems(translateItems(cur.items, ids, dx, dy));
    },
    [applyItems, pushUndo],
  );

  // ── text / label editing ────────────────────────────────────────────────
  const enterEdit = useCallback((id: string) => {
    const cur = docRef.current;
    if (!cur) return;
    const it = cur.items[id];
    if (!it || (it.kind !== "text" && it.kind !== "frame" && it.kind !== "stack")) return;
    editSnapshotRef.current = JSON.stringify(cur.items);
    setEditingId(id);
    setSelected(new Set([id]));
    setToolState("select");
  }, []);

  const updateText = useCallback(
    (id: string, text: string) => {
      const cur = docRef.current;
      if (!cur) return;
      const it = cur.items[id];
      if (!it || it.kind !== "text") return;
      applyItems({ ...cur.items, [id]: { ...it, payload: { text } } });
    },
    [applyItems],
  );

  const updateLabel = useCallback(
    (id: string, label: string) => {
      const cur = docRef.current;
      if (!cur) return;
      const it = cur.items[id];
      if (!it || (it.kind !== "frame" && it.kind !== "stack")) return;
      applyItems({ ...cur.items, [id]: { ...it, payload: { ...it.payload, label } } });
    },
    [applyItems],
  );

  const commitEdit = useCallback(() => {
    const id = editingIdRef.current;
    if (!id) return;
    const cur = docRef.current;
    const snap = editSnapshotRef.current;
    editSnapshotRef.current = null;
    editingIdRef.current = null;
    setEditingId(null);
    if (!cur) return;
    const it = cur.items[id];
    if (!it) return;
    if (it.kind === "frame" || it.kind === "stack") {
      if (!it.payload.label.trim()) {
        applyItems({ ...cur.items, [id]: { ...it, payload: { ...it.payload, label: it.kind === "stack" ? "Stack" : "Frame" } } });
      }
    }
    if (it.kind === "text" && !it.payload.text.trim() && snap === null) {
      // an empty text card created by the tool is dropped on blur
      const next = { ...cur.items };
      delete next[id];
      applyItems(next);
      setSelected(new Set());
      return;
    }
    if (snap) {
      const before = JSON.parse(snap) as ItemMap;
      if (JSON.stringify(before[id] ?? null) !== JSON.stringify(it)) pushUndo(snap);
    }
  }, [applyItems, pushUndo]);

  const cancelEdit = useCallback(() => {
    const id = editingIdRef.current;
    const snap = editSnapshotRef.current;
    editSnapshotRef.current = null;
    editingIdRef.current = null;
    setEditingId(null);
    if (!id) return;
    const cur = docRef.current;
    if (!cur) return;
    if (snap) {
      const before = JSON.parse(snap) as ItemMap;
      if (before[id]) applyItems({ ...cur.items, [id]: before[id] });
    } else {
      const next = { ...cur.items };
      delete next[id];
      applyItems(next);
      setSelected(new Set());
    }
  }, [applyItems]);

  // ── pointer interactions ────────────────────────────────────────────────
  // Mouse and pen arrive as Pointer Events; fingers arrive through the Touch
  // Event adapter (touch.ts) which calls the same handlers with this shape.
  type PointerLike = {
    pointerId: number;
    pointerType: string;
    clientX: number;
    clientY: number;
    button: number;
    shiftKey: boolean;
    metaKey?: boolean;
    ctrlKey?: boolean;
    target: EventTarget | null;
    preventDefault(): void;
  };

  const stagePoint = (clientX: number, clientY: number): Point => {
    const r = stageRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: clientX - r.left, y: clientY - r.top };
  };

  const cancelActiveDrag = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setMarquee(null);
    setGuides([]);
    setLiveEdge(null);
    setPanning(false);
    const cur = docRef.current;
    if (!drag || !cur) return;
    if (drag.type === "pen" || drag.type === "frame-draw") {
      const next = { ...cur.items };
      delete next[drag.id];
      applyItems(next);
    } else if (drag.type === "erase") {
      if (drag.removed) applyItems(JSON.parse(drag.snapshot) as ItemMap);
    } else if ((drag.type === "move" || drag.type === "resize") && drag.snapshot) {
      applyItems(JSON.parse(drag.snapshot) as ItemMap);
    }
  };

  const startPinch = () => {
    const pts = [...pointersRef.current.values()];
    if (pts.length < 2 || !stageRef.current) return;
    const [a, b] = pts;
    const r = stageRef.current.getBoundingClientRect();
    const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    stopGlide();
    pinchRef.current = { startDist: Math.max(1, dist), startZoom: camRef.current.zoom, startMid: mid, startCam: { ...camRef.current } };
    setMarquee(null);
    setLiveEdge(null);
  };

  const updatePinch = () => {
    const p = pinchRef.current;
    const pts = [...pointersRef.current.values()];
    if (!p || pts.length < 2 || !stageRef.current) return;
    const [a, b] = pts;
    const r = stageRef.current.getBoundingClientRect();
    const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const zoom = clampZoom(p.startZoom * (dist / p.startDist));
    const wx = (p.startMid.x - p.startCam.x) / p.startZoom;
    const wy = (p.startMid.y - p.startCam.y) / p.startZoom;
    setCameraNow({ x: mid.x - wx * zoom, y: mid.y - wy * zoom, zoom });
  };

  const handlePointerDown = (e: PointerLike) => {
    if (e.button === 2) return;
    const target = e.target as HTMLElement;
    if (!docRef.current || !stageRef.current) return;
    if (target.closest("textarea, input, [contenteditable='true']")) return;
    const stage = stageRef.current;
    const { x: sx, y: sy } = stagePoint(e.clientX, e.clientY);
    const camNow = camRef.current;
    const world = screenToWorld(sx, sy, camNow);
    if (live.current.menuOpen) setMenuOpen(false);
    if (live.current.popover) setPopover(null);
    if (live.current.inkOpen) setInkOpen(false);
    if (editingIdRef.current) commitEdit();
    if (e.pointerType === "touch") {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointersRef.current.size === 2) {
        // Two fingers always navigate: whatever the active tool was doing is
        // rolled back so the pinch starts from a clean state.
        cancelActiveDrag();
        startPinch();
        return;
      }
      if (pointersRef.current.size > 2) return;
    }
    if (e.button === 1 || spaceRef.current) {
      e.preventDefault();
      stopGlide();
      dragRef.current = { type: "pan", startClient: { x: e.clientX, y: e.clientY }, startCam: { ...camNow } };
      setPanning(true);
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }
    const curTool = toolRef.current;
    const cur = docRef.current;
    if (curTool === "pen" || curTool === "eraser") {
      const inkNow = live.current.ink;
      const snapshot = JSON.stringify(cur.items);
      if (curTool === "eraser" || inkNow.brush === "eraser") {
        const er = live.current.eraserPrefs;
        const res = eraseAt(cur.items, world, eraserRadius(er.size), er.mode, () => makeId("str"));
        if (res.changed) applyItems(res.items);
        dragRef.current = { type: "erase", snapshot, removed: res.changed };
        try {
          stage.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        return;
      }
      const id = makeId("str");
      const stroke: StrokeItem = beginStroke(id, world, inkNow, nextZ(cur.items));
      // W86: ink never selects (or shows handles) while it is being drawn.
      setSelected(selectionAfterStroke());
      setHoveredId(null);
      setHoveredHandle(null);
      applyItems({ ...cur.items, [id]: stroke });
      dragRef.current = { type: "pen", id, snapshot, lastWorld: world, baseX: stroke.x, baseY: stroke.y, points: [[0, 0]] };
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }
    if (curTool === "frame") {
      const snapshot = JSON.stringify(cur.items);
      const id = makeId("frm");
      const frame: FrameItem = {
        id,
        kind: "frame",
        x: Math.round(world.x),
        y: Math.round(world.y),
        w: 1,
        h: 1,
        z: nextZ(cur.items),
        payload: { label: "Frame" },
      };
      pushUndo(snapshot);
      applyItems({ ...cur.items, [id]: frame });
      setSelected(new Set([id]));
      dragRef.current = { type: "frame-draw", id, startWorld: world, snapshot };
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }
    if (curTool === "note") {
      openPopover("note", sx, sy, world);
      return;
    }
    if (curTool === "text") {
      placeText(world);
      return;
    }
    if (curTool === "image" || curTool === "link") {
      openPopover(curTool, sx, sy, world);
      return;
    }
    if (curTool === "board") {
      openPopover("board", sx, sy, world);
      return;
    }
    if (curTool === "thought") {
      openPopover("thought", sx, sy, world);
      return;
    }

    const hitEl = target.closest<HTMLElement>("[data-item-id]");
    const hitId = hitEl?.dataset.itemId ?? null;
    const hitItem = hitId ? cur.items[hitId] : undefined;
    const sel = live.current.selected;

    if (curTool === "connect") {
      if (hitItem && isConnectableItem(hitItem)) {
        const from = live.current.connectFrom;
        if (!from) {
          setConnectFrom(hitItem.id);
          setSelected(new Set([hitItem.id]));
        } else if (from !== hitItem.id) {
          createEdge(from, hitItem.id);
          setConnectFrom(null);
          setLiveEdge(null);
          setToolState("select");
        } else {
          setConnectFrom(null);
        }
      } else {
        setConnectFrom(null);
        setLiveEdge(null);
        setToolState("select");
      }
      return;
    }

    if (sel.size === 1) {
      const only = cur.items[[...sel][0]];
      if (only) {
        const corner = hitCorner(only, sx, sy, camNow);
        if (corner) {
          dragRef.current = {
            type: "resize",
            corner,
            startWorld: world,
            baseItems: cur.items,
            id: only.id,
            snapshot: JSON.stringify(cur.items),
            pushed: false,
            moved: false,
          };
          try {
            stage.setPointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
          return;
        }
      }
    }

    const handleCandidates: BoardItem[] = [];
    if (live.current.hoveredId) {
      const h = cur.items[live.current.hoveredId];
      if (h && isConnectableItem(h)) handleCandidates.push(h);
    }
    if (sel.size === 1) {
      const only = cur.items[[...sel][0]];
      if (only && isConnectableItem(only) && !handleCandidates.some((c) => c.id === only.id)) handleCandidates.push(only);
    }
    // W49: a press near a pin starts a connect even when hover missed (the
    // outer half of the pin sits outside the card) — grab geometrically.
    for (const it of sortedItems(cur.items)) {
      if (!isConnectableItem(it) || handleCandidates.some((c) => c.id === it.id)) continue;
      if (hitSideHandle(it, sx, sy, camNow)) handleCandidates.push(it);
    }
    for (const cand of handleCandidates) {
      const side = hitSideHandle(cand, sx, sy, camNow);
      if (side) {
        dragRef.current = { type: "connect", fromId: cand.id, fromSide: side, target: null };
        setLiveEdge({ fromId: cand.id, fromSide: side, to: world, target: null });
        try {
          stage.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        return;
      }
    }

    if (hitItem && (e.metaKey || e.ctrlKey) && curTool === "select") {
      // W102: ⌘/Ctrl-click opens the card straight away, like a double-click.
      openItem(hitItem);
      return;
    }

    if (hitItem && hitItem.kind !== "edge" && hitItem.kind !== "meta") {
      let nextSel: Set<string>;
      if (e.shiftKey) {
        nextSel = new Set(sel);
        if (nextSel.has(hitItem.id)) {
          nextSel.delete(hitItem.id);
          setSelected(nextSel);
          return;
        }
        nextSel.add(hitItem.id);
      } else if (sel.has(hitItem.id)) {
        nextSel = new Set(sel);
      } else {
        nextSel = new Set([hitItem.id]);
      }
      setSelected(nextSel);
      dragRef.current = {
        type: "move",
        startWorld: world,
        startClient: { x: e.clientX, y: e.clientY },
        baseItems: cur.items,
        ids: movingSet(cur.items, nextSel),
        snapshot: JSON.stringify(cur.items),
        pushed: false,
        moved: false,
      };
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }

    const frameHit = hitFrameBorder(cur.items, sx, sy, camNow);
    if (frameHit) {
      const nextSel = e.shiftKey ? new Set([...sel, frameHit.id]) : new Set([frameHit.id]);
      setSelected(nextSel);
      dragRef.current = {
        type: "move",
        startWorld: world,
        startClient: { x: e.clientX, y: e.clientY },
        baseItems: cur.items,
        ids: movingSet(cur.items, nextSel),
        snapshot: JSON.stringify(cur.items),
        pushed: false,
        moved: false,
      };
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }

    // canvas edge hit → select connector
    const edgeHit = hitEdgeAt(cur.items, world, camNow.zoom);
    if (edgeHit) {
      setSelected(new Set([edgeHit]));
      return;
    }

    // W86: ink selects only on a deliberate click (topmost stroke under the
    // tip), never on lift and never while drawing.
    const strokeHit = hitStrokeAt(cur.items, world, camNow.zoom);
    if (strokeHit) {
      let nextSel: Set<string>;
      if (e.shiftKey) {
        nextSel = new Set(sel);
        if (nextSel.has(strokeHit)) {
          nextSel.delete(strokeHit);
          setSelected(nextSel);
          return;
        }
        nextSel.add(strokeHit);
      } else if (sel.has(strokeHit)) {
        // a marquee holds several items: dragging any one of them moves them all
        nextSel = new Set(sel);
      } else {
        nextSel = new Set([strokeHit]);
      }
      setSelected(nextSel);
      dragRef.current = {
        type: "move",
        startWorld: world,
        startClient: { x: e.clientX, y: e.clientY },
        baseItems: cur.items,
        ids: movingSet(cur.items, nextSel),
        snapshot: JSON.stringify(cur.items),
        pushed: false,
        moved: false,
      };
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }

    if (e.pointerType === "touch") {
      // One finger on empty canvas pans (a finger has no shift-drag or space).
      if (sel.size > 0) setSelected(new Set());
      stopGlide();
      dragRef.current = { type: "pan", startClient: { x: e.clientX, y: e.clientY }, startCam: { ...camNow } };
      setPanning(true);
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }
    if (!e.shiftKey) setSelected(new Set());
    dragRef.current = { type: "marquee", startWorld: world, base: e.shiftKey ? new Set(sel) : new Set(), additive: e.shiftKey };
    try {
      stage.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const handlePointerMove = (e: PointerLike) => {
    if (e.pointerType === "touch" && pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinchRef.current) {
      updatePinch();
      return;
    }
    const stage = stageRef.current;
    if (!stage) return;
    const { x: sx, y: sy } = stagePoint(e.clientX, e.clientY);
    const camNow = camRef.current;
    const world = screenToWorld(sx, sy, camNow);
    const drag = dragRef.current;
    const cur = docRef.current;

    if (live.current.tool === "eraser" && !pinchRef.current) {
      const c = live.current.eraserCursor;
      if (!c || Math.abs(c.x - sx) > 0.5 || Math.abs(c.y - sy) > 0.5) setEraserCursor({ x: sx, y: sy });
    } else if (live.current.eraserCursor) {
      setEraserCursor(null);
    }

    if (!drag) {
      const target = e.target as HTMLElement;
      const hitEl = target.closest<HTMLElement>("[data-item-id]");
      const id = hitEl?.dataset.itemId ?? null;
      const it = id && cur ? cur.items[id] : undefined;
      const hoverable = it && isConnectableItem(it) ? it.id : null;
      let handle: { id: string; side: Side } | null = null;
      if (it && hoverable) {
        for (const side of SIDES) {
          const a = sideAnchor(itemRect(it), side);
          const p = worldToScreen(a.x, a.y, camNow);
          if (Math.hypot(p.x - sx, p.y - sy) <= 10) {
            handle = { id: hoverable, side };
            break;
          }
        }
      }
      // W86: hover outlines and handles belong to the select tool only —
      // never to a drawing tool, and never while a stroke is in progress.
      const hoverAllowed = live.current.tool === "select";
      if (hoverAllowed) {
        if (hoverable !== live.current.hoveredId) setHoveredId(hoverable);
        if (handle?.id !== live.current.hoveredHandle?.id || handle?.side !== live.current.hoveredHandle?.side) setHoveredHandle(handle);
      } else if (live.current.hoveredId || live.current.hoveredHandle) {
        setHoveredId(null);
        setHoveredHandle(null);
      }
      const cf = live.current.connectFrom;
      if (live.current.tool === "connect" && cf && cur) {
        const from = cur.items[cf];
        if (from) {
          const targetCard = hoverable && hoverable !== cf && cur.items[hoverable] ? cur.items[hoverable] : null;
          // the preview leaves from the side the finished edge will use
          const fromSide = targetCard
            ? chooseSides(itemRect(from), itemRect(targetCard)).fromSide
            : nearestSide(itemRect(from), world);
          setLiveEdge({
            fromId: cf,
            fromSide,
            to: world,
            target: targetCard ? { id: targetCard.id, side: nearestSide(itemRect(targetCard), world) } : null,
          });
        }
      }
      return;
    }

    if (!cur) return;

    if (drag.type === "pan") {
      setCameraNow({
        x: drag.startCam.x + (e.clientX - drag.startClient.x),
        y: drag.startCam.y + (e.clientY - drag.startClient.y),
        zoom: drag.startCam.zoom,
      });
      return;
    }

    if (drag.type === "marquee") {
      const rect = normRect(drag.startWorld.x, drag.startWorld.y, world.x, world.y);
      setMarquee(rect);
      const next = new Set(drag.additive ? drag.base : []);
      if (rect.w > 2 || rect.h > 2) {
        for (const it of Object.values(cur.items)) {
          if (it.kind === "edge" || it.kind === "meta" || isContainer(it)) continue;
          if (rectsIntersect(rect, itemRect(it))) next.add(it.id);
        }
      }
      setSelected(next);
      return;
    }

    if (drag.type === "move") {
      const dxRaw = world.x - drag.startWorld.x;
      const dyRaw = world.y - drag.startWorld.y;
      if (!drag.moved && Math.hypot(dxRaw * camNow.zoom, dyRaw * camNow.zoom) < 3) return;
      drag.moved = true;
      if (!drag.pushed) {
        pushUndo(drag.snapshot);
        drag.pushed = true;
      }
      const snap = snapMove(drag.baseItems, drag.ids, dxRaw, dyRaw, 6 / camNow.zoom);
      const dx = Math.round(snap.dx);
      const dy = Math.round(snap.dy);
      setGuides(snap.guides);
      applyItems(translateItems(drag.baseItems, drag.ids, dx, dy));
      return;
    }

    if (drag.type === "resize") {
      const dxRaw = world.x - drag.startWorld.x;
      const dyRaw = world.y - drag.startWorld.y;
      if (!drag.moved && Math.hypot(dxRaw * camNow.zoom, dyRaw * camNow.zoom) < 2) return;
      drag.moved = true;
      if (!drag.pushed) {
        pushUndo(drag.snapshot);
        drag.pushed = true;
      }
      const orig = drag.baseItems[drag.id];
      if (!orig) return;
      const minW = orig.kind === "frame" || orig.kind === "stack" ? 140 : 120;
      const minH = orig.kind === "frame" || orig.kind === "stack" ? 90 : 64;
      let x = orig.x;
      let y = orig.y;
      let w = orig.w;
      let h = orig.h;
      if (drag.corner === "se") {
        w = orig.w + dxRaw;
        h = orig.h + dyRaw;
      } else if (drag.corner === "sw") {
        x = orig.x + dxRaw;
        w = orig.w - dxRaw;
        h = orig.h + dyRaw;
      } else if (drag.corner === "ne") {
        y = orig.y + dyRaw;
        w = orig.w + dxRaw;
        h = orig.h - dyRaw;
      } else {
        x = orig.x + dxRaw;
        y = orig.y + dyRaw;
        w = orig.w - dxRaw;
        h = orig.h - dyRaw;
      }
      if (w < minW) {
        if (drag.corner === "sw" || drag.corner === "nw") x = orig.x + orig.w - minW;
        w = minW;
      }
      if (h < minH) {
        if (drag.corner === "ne" || drag.corner === "nw") y = orig.y + orig.h - minH;
        h = minH;
      }
      const nextItem = { ...orig, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) } as BoardItem;
      applyItems({ ...drag.baseItems, [drag.id]: nextItem });
      return;
    }

    if (drag.type === "frame-draw") {
      const frame = cur.items[drag.id];
      if (!frame) return;
      const x = Math.min(drag.startWorld.x, world.x);
      const y = Math.min(drag.startWorld.y, world.y);
      const w = Math.max(80, Math.abs(world.x - drag.startWorld.x));
      const h = Math.max(60, Math.abs(world.y - drag.startWorld.y));
      applyItems({ ...cur.items, [drag.id]: { ...frame, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) } as BoardItem });
      return;
    }

    if (drag.type === "connect") {
      const targetItem = hitConnectableAt(cur.items, world, drag.fromId);
      let target: { id: string; side: Side } | null = null;
      if (targetItem) {
        let side = nearestSide(itemRect(targetItem), world);
        for (const s of SIDES) {
          const a = sideAnchor(itemRect(targetItem), s);
          const p = worldToScreen(a.x, a.y, camNow);
          if (Math.hypot(p.x - sx, p.y - sy) <= 14) {
            side = s;
            break;
          }
        }
        target = { id: targetItem.id, side };
      }
      drag.target = target;
      setLiveEdge({ fromId: drag.fromId, fromSide: drag.fromSide, to: world, target });
      return;
    }

    if (drag.type === "pen") {
      const stroke = cur.items[drag.id];
      if (!stroke || stroke.kind !== "stroke") return;
      if (Math.hypot(world.x - drag.lastWorld.x, world.y - drag.lastWorld.y) * camNow.zoom < 1.5) return;
      drag.lastWorld = world;
      const grown = appendStrokePoint(stroke, drag.baseX, drag.baseY, drag.points, world);
      drag.points = grown.points;
      applyItems({ ...cur.items, [drag.id]: grown.stroke });
      return;
    }

    if (drag.type === "erase") {
      const er = live.current.eraserPrefs;
      const res = eraseAt(cur.items, world, eraserRadius(er.size), er.mode, () => makeId("str"));
      if (!res.changed) return;
      drag.removed = true;
      applyItems(res.items);
    }
  };

  const handlePointerUp = (e: PointerLike, cancelled = false) => {
    if (e.pointerType === "touch") {
      pointersRef.current.delete(e.pointerId);
      if (pinchRef.current && pointersRef.current.size === 1) {
        // One finger lifted after a pinch: the finger still down keeps panning
        // (and never falls back into drawing).
        pinchRef.current = null;
        dragRef.current = null;
        const rest = [...pointersRef.current.values()][0];
        if (!cancelled && rest) {
          dragRef.current = { type: "pan", startClient: { x: rest.x, y: rest.y }, startCam: { ...camRef.current } };
          setPanning(true);
        }
        return;
      }
      if (pointersRef.current.size < 2) pinchRef.current = null;
    }
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      stageRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (drag.type === "pan") {
      setPanning(false);
      return;
    }
    if (drag.type === "marquee") {
      setMarquee(null);
      return;
    }
    if (drag.type === "move") {
      setGuides([]);
      return;
    }
    if (drag.type === "resize") return;
    if (drag.type === "frame-draw") {
      const cur = docRef.current;
      const f = cur?.items[drag.id];
      if (cur && f) {
        if (f.w < 140 || f.h < 90) {
          applyItems({ ...cur.items, [drag.id]: { ...f, w: Math.max(f.w, 320), h: Math.max(f.h, 200) } as BoardItem });
        }
      }
      setToolState("select");
      return;
    }
    if (drag.type === "connect") {
      const target = drag.target;
      setLiveEdge(null);
      if (target) createEdge(drag.fromId, target.id, drag.fromSide, target.side);
      return;
    }
    if (drag.type === "erase") {
      if (drag.removed) pushUndo(drag.snapshot);
      return;
    }
    if (drag.type === "pen") {
      const cur = docRef.current;
      const stroke = cur?.items[drag.id];
      if (!cur || !stroke || stroke.kind !== "stroke") return;
      if (!strokeHasLength(drag.points, stroke)) {
        applyItems(withoutItems(cur.items, [drag.id]));
      } else {
        pushUndo(drag.snapshot);
        // A finished stroke selects nothing: selection comes only from a
        // deliberate click or marquee once the pen is down.
        setSelected(selectionAfterStroke());
      }
    }
  };

  const touchHandlersRef = useRef<{ down: (e: PointerLike) => void; move: (e: PointerLike) => void; up: (e: PointerLike, cancelled?: boolean) => void }>({
    down: handlePointerDown,
    move: handlePointerMove,
    up: handlePointerUp,
  });
  touchHandlersRef.current = { down: handlePointerDown, move: handlePointerMove, up: handlePointerUp };

  // Fingers drive the canvas through Touch Events (see lib/touch.ts); the
  // adapter translates them into the same pointer handlers mouse and pen use.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    return bindTouchPointers(el, {
      down: (e) => touchHandlersRef.current.down(e),
      move: (e) => touchHandlersRef.current.move(e),
      up: (e, cancelled) => touchHandlersRef.current.up(e, cancelled),
    });
  }, []);

  const openItem = (it: BoardItem) => {
    if (it.kind === "note") {
      openCardNote(it.payload.noteId);
    } else if (it.kind === "text" || it.kind === "frame" || it.kind === "stack") {
      enterEdit(it.id);
    } else if (it.kind === "link" && it.payload.url) {
      void openExternal(it.payload.url);
    } else if (it.kind === "board") {
      openBoardCard(it.payload.boardId);
    } else if (it.kind === "thought") {
      openThoughtCard(it.payload.noteId, it.payload.blockId);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const cur = docRef.current;
    if (!cur || !stageRef.current) return;
    const target = e.target as HTMLElement;
    if (target.closest("textarea, input, [data-board-ui]")) return;
    const { x: sx, y: sy } = stagePoint(e.clientX, e.clientY);
    const camNow = camRef.current;
    const world = screenToWorld(sx, sy, camNow);
    const hitEl = target.closest<HTMLElement>("[data-item-id]");
    const it = (hitEl?.dataset.itemId ? cur.items[hitEl.dataset.itemId] : undefined) ?? hitItemAtPoint(cur.items, world);
    if (it) {
      openItem(it);
      return;
    }
    const edgeHit = hitEdgeAt(cur.items, world, camNow.zoom);
    if (edgeHit) {
      const edge = cur.items[edgeHit];
      if (edge && edge.kind === "edge") {
        setSelected(new Set([edge.id]));
        setEdgePicker({ edgeId: edge.id, sx: e.clientX - (stageRef.current?.getBoundingClientRect().left ?? 0), sy: e.clientY - (stageRef.current?.getBoundingClientRect().top ?? 0) });
      }
    }
  };

  // ── wheel + trackpad (W102): two-finger scroll pans, pinch zooms around
  // the pointer, a mouse wheel notch still zooms ──────────────────────────
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    return bindTrackpadGestures(
      el,
      {
        pan: (dx, dy) => {
          if (docRef.current) panBy(dx, dy);
        },
        zoom: (factor, x, y) => {
          if (docRef.current) zoomAt(factor, x, y);
        },
      },
      {
        ignore: (ev) => {
          const t = ev.target as HTMLElement | null;
          return !!t?.closest?.("[data-board-ui], textarea, input, [contenteditable='true']");
        },
      },
    );
  }, [panBy, zoomAt]);

  // ── keyboard shortcuts ──────────────────────────────────────────────────
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});

  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const typing = isTypingTarget(target);
    if (e.key === "Escape") {
      if (typing) return;
      if (live.current.menuOpen) {
        setMenuOpen(false);
        return;
      }
      if (live.current.edgePicker) {
        setEdgePicker(null);
        return;
      }
      if (live.current.popover) {
        setPopover(null);
        return;
      }
      if (live.current.inkOpen) {
        setInkOpen(false);
        return;
      }
      if (live.current.editingId) {
        cancelEdit();
        return;
      }
      if (live.current.connectFrom || live.current.liveEdge) {
        setConnectFrom(null);
        setLiveEdge(null);
        return;
      }
      if (live.current.tool !== "select") {
        setToolState("select");
        return;
      }
      if (live.current.selected.size) {
        setSelected(new Set());
        return;
      }
      return;
    }
    if (typing) return;
    if (!docRef.current) return;
    if (e.code === "Space") {
      e.preventDefault();
      if (!spaceRef.current) {
        spaceRef.current = true;
        setSpaceHeld(true);
      }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod) {
      const k = e.key.toLowerCase();
      if (k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (k === "y") {
        e.preventDefault();
        redo();
      } else if (k === "d") {
        e.preventDefault();
        handleDuplicate();
      } else if (k === "c") {
        if (live.current.selected.size) {
          e.preventDefault();
          handleCopy();
        }
      } else if (k === "x") {
        if (live.current.selected.size) {
          e.preventDefault();
          handleCut();
        }
      } else if (k === "v") {
        e.preventDefault();
        handlePaste();
      } else if (k === "a") {
        e.preventDefault();
        const cur = docRef.current;
        if (!cur) return;
        setSelected(new Set(Object.values(cur.items).filter((it) => it.kind !== "edge" && it.kind !== "meta").map((it) => it.id)));
      } else if (k === "s") {
        e.preventDefault();
        void saveNow().then(() => toast("Board saved", "ok"));
      }
      return;
    }
    if (e.altKey) return;
    switch (e.key) {
      case "v":
      case "V":
        chooseTool("select");
        break;
      case "n":
      case "N":
        chooseTool("note");
        break;
      case "t":
      case "T":
        chooseTool("text");
        break;
      case "i":
      case "I":
        chooseTool("image");
        break;
      case "l":
      case "L":
        chooseTool("link");
        break;
      case "b":
      case "B":
        chooseTool("board");
        break;
      case "r":
      case "R":
        chooseTool("frame");
        break;
      case "c":
      case "C":
        chooseTool("connect");
        break;
      case "p":
      case "P":
        chooseTool("pen");
        break;
      case "e":
      case "E":
        chooseTool("eraser");
        break;
      case "f":
      case "F":
        fit();
        break;
      case "+":
      case "=":
        zoomBy(1.2);
        break;
      case "-":
      case "_":
        zoomBy(1 / 1.2);
        break;
      case "Delete":
      case "Backspace":
        e.preventDefault();
        handleDelete();
        break;
      case "Enter": {
        const sel = [...live.current.selected];
        if (sel.length === 1) {
          const it = docRef.current?.items[sel[0]];
          if (it?.kind === "note") openCardNote(it.payload.noteId);
          else if (it?.kind === "board") openBoardCard(it.payload.boardId);
          else if (it?.kind === "thought") openThoughtCard(it.payload.noteId, it.payload.blockId);
          else if (it?.kind === "text" || it?.kind === "frame" || it?.kind === "stack") enterEdit(it.id);
        }
        break;
      }
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown": {
        if (!live.current.selected.size) break;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        nudge(dx, dy);
        break;
      }
      default:
        break;
    }
  };
  keyHandlerRef.current = onKeyDown;

  useEffect(() => {
    if (!active) return;
    const onDown = (e: KeyboardEvent) => keyHandlerRef.current(e);
    const onUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spaceRef.current = false;
        setSpaceHeld(false);
      }
    };
    const onBlur = () => {
      spaceRef.current = false;
      setSpaceHeld(false);
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
      spaceRef.current = false;
    };
  }, [active]);

  // ── board menu actions ──────────────────────────────────────────────────
  const handleNewBoard = async () => {
    setMenuOpen(false);
    try {
      const file = await backend.createBoard("Untitled board");
      await refreshBoards();
      await openBoard(file.id, file.title);
      toast("Board created", "ok");
    } catch (e) {
      toast(`Could not create a board: ${String(e)}`, "error");
    }
  };

  const handleDeleteBoard = async () => {
    setMenuOpen(false);
    if (boards.length <= 1) {
      toast("Keep at least one board");
      return;
    }
    try {
      const others = boards.filter((b) => b.id !== boardId);
      await backend.deleteBoard(boardId);
      await refreshBoards();
      if (others[0]) await openBoard(others[0].id, others[0].title);
      closeTab(`board:${boardId}`);
      toast("Board deleted", "ok");
    } catch (e) {
      toast(`Could not delete board: ${String(e)}`, "error");
    }
  };

  const handleExport = () => {
    const cur = docRef.current;
    if (!cur) return;
    setMenuOpen(false);
    const jc = toJsonCanvas(cur, {
      noteText: (id) => {
        const nd = noteDataRef.current[id];
        return nd ? { title: nd.title, body: nd.body } : undefined;
      },
    });
    const name = canvasFileName(cur.title);
    const blob = new Blob([JSON.stringify(jc, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Exported ${name} · ${jc.nodes.length} nodes · ${jc.edges.length} edges`, "ok");
  };

  const handleImportClick = () => {
    setMenuOpen(false);
    importInputRef.current?.click();
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const jc = parseJsonCanvas(text);
      const imported = fromJsonCanvas(jc, {
        notes: notes.map((n) => ({ id: n.id, path: n.path, title: n.title })),
        makeId: (kind) => makeId(itemIdPrefix(kind)),
      });
      const title = file.name.replace(/\.canvas$/i, "").trim() || "Imported board";
      const created = await backend.createBoard(title);
      const base = deserializeBoard(created);
      const merged: ItemMap = { ...base.items, ...imported.items };
      await backend.saveBoard(serializeBoard({ ...base, items: merged, updated_at_ms: Date.now() }));
      await refreshBoards();
      await openBoard(created.id, title);
      const warn = imported.warnings.length ? ` · ${imported.warnings.length} skipped` : "";
      toast(`Imported ${imported.cards} cards · ${imported.edges} connectors${warn}`, "ok");
    } catch (err) {
      toast(`Import failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  };

  // ── derived render data ─────────────────────────────────────────────────
  const viewport = viewportRect(cam, size.w || 1, size.h || 1);
  const lodLow = cam.zoom < 0.3;
  const allItems = doc ? sortedItems(doc.items).filter((it) => it.kind !== "meta") : [];
  const containers = allItems.filter(isContainer);
  const cards = allItems.filter(
    (it) => it.kind !== "edge" && !isContainer(it) && it.kind !== "stroke",
  );
  const visibleContainers = containers.filter((it) => isItemVisible(it, viewport, { selected: selected.has(it.id), editing: editingId === it.id }));
  // W70 undertone: one frame leader naming the largest frame and how many cards it holds.
  const leadFrame = visibleContainers.reduce<BoardItem | null>((best, it) => (!best || it.w * it.h > best.w * best.h ? it : best), null);
  const leadAnchor = leadFrame ? worldToScreen(leadFrame.x + leadFrame.w, leadFrame.y, cam) : null;
  const leadCards = leadFrame
    ? cards.filter(
        (c) =>
          c.x + c.w / 2 >= leadFrame.x &&
          c.x + c.w / 2 <= leadFrame.x + leadFrame.w &&
          c.y + c.h / 2 >= leadFrame.y &&
          c.y + c.h / 2 <= leadFrame.y + leadFrame.h,
      ).length
    : 0;
  const showLead = !!leadAnchor && leadAnchor.x > 0 && leadAnchor.y > 0 && leadAnchor.x < size.w - 150 && leadAnchor.y < size.h - 40;
  const visibleCards = cards.filter((it) => isItemVisible(it, viewport, { selected: selected.has(it.id), editing: editingId === it.id }));
  // W49: relation chips — one DOM button per connector, drawn in screen space
  const visibleEdges = (() => {
    if (!doc) return [] as { edge: EdgeItem; sx: number; sy: number }[];
    const out: { edge: EdgeItem; sx: number; sy: number }[] = [];
    for (const it of Object.values(doc.items)) {
      if (it.kind !== "edge") continue;
      const geom = edgeGeomOf(doc.items, it);
      if (!geom) continue;
      const b = edgeBounds(geom);
      if (b.x > viewport.x + viewport.w || b.x + b.w < viewport.x || b.y > viewport.y + viewport.h || b.y + b.h < viewport.y) continue;
      const sp = worldToScreen(geom.mid.x, geom.mid.y, cam);
      if (sp.x < -60 || sp.y < -40 || sp.x > size.w + 60 || sp.y > size.h + 40) continue;
      out.push({ edge: it, sx: sp.x, sy: sp.y });
    }
    return out;
  })();
  const isEmpty = !!doc && allItems.length === 0;
  const noteChoices = popover?.kind === "note" ? rankNoteChoices(notes, noteQuery) : [];
  const thoughtChoicesShown =
    popover?.kind === "thought"
      ? thoughtChoices
          .filter((e) => {
            const q = thoughtQuery.trim().toLowerCase();
            if (!q) return true;
            return e.text.toLowerCase().includes(q) || e.stream_title.toLowerCase().includes(q);
          })
          .slice(0, 40)
      : [];
  const dotSize = Math.max(12, 20 * cam.zoom);
  const activeBrush = INK_BRUSHES.find((b) => b.id === ink.brush) ?? INK_BRUSHES[0];

  const updateBoardTitle = (title: string) => {
    const cur = docRef.current;
    if (!cur) return;
    applyItems(cur.items, { title });
  };

  const renderCard = (item: BoardItem) => {
    const isSel = selected.has(item.id);
    const cls = `board-card kind-${item.kind} ${isSel ? "sel" : ""} ${editingId === item.id ? "editing" : ""}`;
    const style: CSSProperties = { left: item.x, top: item.y, width: item.w, height: item.h };
    const common = {
      "data-item-id": item.id,
      "data-kind": item.kind,
      className: cls,
      style,
    };
    if (item.kind === "note") {
      const nd = noteData[item.payload.noteId];
      const fallbackTitle = notes.find((n) => n.id === item.payload.noteId)?.title;
      return (
        <div key={item.id} {...common}>
          <div className="bc-top">
            <i style={{ background: nd ? STATE_COLOR[nd.state] : "var(--faint)" }} />
            <span>{nd ? `${nd.folder} · ${STATE_LABEL[nd.state]}` : "Stream"}</span>
            <button
              className="bc-open"
              data-no-drag
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                openCardNote(item.payload.noteId);
              }}
              title="Open stream (Enter)"
              aria-label="Open stream"
            >
              <BoardIcon name="open" size={12} />
            </button>
          </div>
          <div className="bc-title">{nd?.title ?? fallbackTitle ?? "Stream"}</div>
          <div className="bc-text">{nd ? nd.excerpt || "Empty stream" : "…"}</div>
          <div className="bc-meta">
            {nd ? (
              <>
                <span>{nd.words} words</span>
                <span>·</span>
                <span>{nd.backlinks} backlinks</span>
              </>
            ) : (
              <span>loading…</span>
            )}
          </div>
        </div>
      );
    }
    if (item.kind === "thought") {
      return (
        <div key={item.id} {...common}>
          <div className="bc-top">
            <i style={{ background: "var(--accent)" }} />
            <span>Note</span>
            <button
              className="bc-open"
              data-no-drag
              data-testid="thought-card-open"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                openThoughtCard(item.payload.noteId, item.payload.blockId);
              }}
              title="Open the stream at this note (Enter)"
              aria-label="Open note"
            >
              <BoardIcon name="open" size={12} />
            </button>
          </div>
          <div className="bc-text bc-thought">{stripMarkdown(item.payload.text) || "…"}</div>
          <div className="bc-meta">
            <span>{item.payload.streamTitle || "stream"}</span>
          </div>
        </div>
      );
    }
    if (item.kind === "text") {
      return (
        <div key={item.id} {...common}>
          {editingId === item.id ? (
            <textarea
              className="bc-edit"
              data-no-drag
              value={item.payload.text}
              placeholder="Type something…"
              spellCheck={false}
              onChange={(e) => updateText(item.id, e.target.value)}
              onBlur={commitEdit}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") {
                  e.preventDefault();
                  cancelEdit();
                }
              }}
              ref={(el) => {
                if (el && el.dataset.focused !== "1") {
                  el.dataset.focused = "1";
                  // Focus after the pointerdown that created the card settles:
                  // the browser's default mousedown focus would otherwise blur
                  // the fresh textarea and drop the empty card.
                  window.setTimeout(() => {
                    if (!el.isConnected) return;
                    el.focus();
                    el.setSelectionRange(el.value.length, el.value.length);
                  }, 0);
                }
              }}
            />
          ) : (
            <div className="bc-text">
              {item.payload.text || <span className="bc-placeholder">Double-click to write</span>}
            </div>
          )}
        </div>
      );
    }
    if (item.kind === "image") {
      const from = item.payload.source;
      return (
        <div key={item.id} {...common}>
          {item.payload.src ? (
            <img className="bc-img" src={item.payload.src} alt={item.payload.caption || "Image"} draggable={false} />
          ) : (
            <div className="bc-img-empty">Image</div>
          )}
          {item.payload.caption ? <div className="bc-caption">{item.payload.caption}</div> : null}
          {from ? (
            <button
              className="bc-source"
              data-no-drag
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                app.openBookAt(from.bookId, { location: `p${from.page + 1}` });
              }}
              title="Open the page this snapshot came from"
              data-testid="bc-source"
            >
              <BoardIcon name="open" size={11} />
              <span>{from.bookTitle || "Book"} · p. {from.page + 1}</span>
            </button>
          ) : null}
        </div>
      );
    }
    if (item.kind === "board") {
      const target = item.payload.boardId === boardId ? { id: boardId, title: doc?.title ?? "Board", item_count: 0 } : boards.find((b) => b.id === item.payload.boardId);
      return (
        <div key={item.id} {...common}>
          <div className="bc-top">
            <BoardIcon name="frame" size={12} />
            <span>Board</span>
            <button
              className="bc-open"
              data-no-drag
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (item.payload.boardId === boardId) return;
                openBoardCard(item.payload.boardId);
              }}
              title="Open board (Enter)"
              aria-label="Open board"
            >
              <BoardIcon name="open" size={12} />
            </button>
          </div>
          <div className="bc-title">{target ? target.title : "Missing board"}</div>
          <div className="bc-meta">{target ? (target.id === boardId ? "this board" : `${target.item_count} notes`) : "This board is not in the vault"}</div>
        </div>
      );
    }
    if (item.kind === "link") {
      return (
        <div key={item.id} {...common}>
          <div className="bc-top">
            <BoardIcon name="link" size={12} />
            <span className="bc-domain">{hostnameOf(item.payload.url)}</span>
          </div>
          <div className="bc-title">{item.payload.title || hostnameOf(item.payload.url)}</div>
          <div className="bc-url">{item.payload.url}</div>
        </div>
      );
    }
    if (item.kind === "swatch") {
      return (
        <div key={item.id} {...common}>
          <div className="bc-swatch" style={{ background: item.payload.color }} />
          {item.payload.label ? <div className="bc-caption">{item.payload.label}</div> : null}
        </div>
      );
    }
    return null;
  };

  return (
    <div
      ref={stageRef}
      className={`board-stage tool-${tool} ${panning ? "panning" : ""} ${spaceHeld ? "space-pan" : ""} ${lodLow ? "lod-low" : ""}`}
      data-testid="board-stage"
      data-selected-count={selected.size}
      data-ink-brush={tool === "eraser" ? "eraser" : ink.brush}
      data-ink-color={ink.color}
      data-ink-size={ink.size}
      data-eraser-mode={eraserPrefs.mode}
      data-eraser-size={eraserPrefs.size}
      onPointerDown={(e) => {
        if (e.pointerType !== "touch") handlePointerDown(e);
      }}
      onPointerMove={(e) => {
        if (e.pointerType !== "touch") handlePointerMove(e);
      }}
      onPointerUp={(e) => {
        if (e.pointerType !== "touch") handlePointerUp(e);
      }}
      onPointerCancel={(e) => {
        if (e.pointerType !== "touch") handlePointerUp(e, true);
      }}
      onPointerLeave={() => setEraserCursor(null)}
      onDoubleClick={handleDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        className="board-dots"
        aria-hidden="true"
        style={{ backgroundSize: `${dotSize}px ${dotSize}px`, backgroundPosition: `${cam.x}px ${cam.y}px` }}
      />
      <Dither density="soft" field className="board-tex" />
      <div className="board-vignette" aria-hidden="true" />

      {doc && (
        <div className="board-world" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})` }}>
          {visibleContainers.map((f) => {
            const isSel = selected.has(f.id);
            const label = f.payload.label;
            const isStack = f.kind === "stack";
            return (
              <div
                key={f.id}
                className={`board-frame ${isSel ? "sel" : ""} ${isStack ? "kind-stack" : ""}`}
                data-item-id={f.id}
                data-kind={f.kind}
                style={{ left: f.x, top: f.y, width: f.w, height: f.h }}
              >
                {editingId === f.id ? (
                  <input
                    className="bf-label-input"
                    data-no-drag
                    value={label}
                    spellCheck={false}
                    onChange={(e) => updateLabel(f.id, e.target.value)}
                    onBlur={commitEdit}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") {
                        e.preventDefault();
                        (e.target as HTMLInputElement).blur();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        cancelEdit();
                      }
                    }}
                    ref={(el) => {
                      if (el && el.dataset.focused !== "1") {
                        el.dataset.focused = "1";
                        el.focus();
                        el.select();
                      }
                    }}
                  />
                ) : (
                  <span className="bf-label" title="Drag to move the frame and its cards · double-click to rename">
                    <span className="bf-kind">{isStack ? "Stack" : "Frame"}</span> · {label}
                  </span>
                )}
              </div>
            );
          })}
          {visibleCards.map(renderCard)}
        </div>
      )}

      <canvas ref={inkRef} className="board-canvas board-canvas-highlight" aria-hidden="true" />
      <canvas ref={canvasRef} className="board-canvas" aria-hidden="true" />

      {doc && visibleEdges.length > 0 && (
        <div className="board-edges" data-testid="board-edges">
          {visibleEdges.map(({ edge, sx, sy }) => {
            const rel = edge.payload.relation;
            const custom = edge.payload.label && edge.payload.label !== rel ? edge.payload.label : "";
            const verb = custom || RELATION_VERB[rel];
            const isSel = selected.has(edge.id);
            return (
              <button
                key={edge.id}
                type="button"
                className={`be-chip rel-${rel} ${isSel ? "sel" : ""}`}
                data-testid="edge-chip"
                data-edge-id={edge.id}
                style={{ left: sx, top: sy, ["--c" as string]: `var(${RELATION_VAR[rel]})` }}
                title={`${verb} — click to change what this connector means`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelected(new Set([edge.id]));
                  setEdgePicker({ edgeId: edge.id, sx, sy });
                }}
              >
                <Icon name={RELATION_ICON[rel]} size={12} />
                <span>{verb}</span>
              </button>
            );
          })}
        </div>
      )}

      {edgePicker && doc && (() => {
        const edge = doc.items[edgePicker.edgeId];
        if (!edge || edge.kind !== "edge") return null;
        const cur = edge.payload.relation;
        const W = 216;
        const H = RELATION_PICK_ORDER.length * 30 + 12;
        let px = edgePicker.sx - W / 2;
        let py = edgePicker.sy + 16;
        if (px < 8) px = 8;
        if (px + W > size.w - 8) px = Math.max(8, size.w - W - 8);
        if (py + H > size.h - 8) py = Math.max(8, edgePicker.sy - H - 16);
        return (
          <div className="board-edge-picker" data-testid="edge-picker" role="menu" style={{ left: px, top: py }} onPointerDown={(e) => e.stopPropagation()}>
            {RELATION_PICK_ORDER.map((rel) => (
              <button
                key={rel}
                type="button"
                role="menuitem"
                className={`bep-row ${rel === cur ? "cur" : ""}`}
                style={{ ["--c" as string]: `var(${RELATION_VAR[rel]})` }}
                onClick={(e) => {
                  e.stopPropagation();
                  setEdgeRelation(edgePicker.edgeId, rel);
                  setEdgePicker(null);
                }}
              >
                <span className="bep-glyph">
                  <Icon name={RELATION_ICON[rel]} size={12} />
                </span>
                <span className="bep-verb">{RELATION_VERB[rel]}</span>
                <span className="bep-hint">{RELATION_HINT[rel]}</span>
                {rel === cur && <span className="bep-cur" aria-hidden="true" />}
              </button>
            ))}
          </div>
        );
      })()}

      <div className="board-crumb" data-board-ui onPointerDown={(e) => e.stopPropagation()}>
        <span className="bc-folder" data-testid="board-eyebrow">Board · edgeless</span>
        <span className="bc-sep">/</span>
        <button
          className="bc-titlebtn"
          onClick={() => {
            setMenuOpen((o) => !o);
            void refreshBoards();
          }}
          title="Boards, import and export"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          {doc?.title ?? "Board"} <BoardIcon name="chevronDown" size={12} />
        </button>
        <span className="bc-mode">{(doc?.mode ?? "board").toUpperCase()}</span>
        {saveState === "saving" && <span className="bc-save">saving…</span>}
        {saveState === "error" && <span className="bc-save err">not saved</span>}
      </div>

      {menuOpen && (
        <div className="board-menu" role="menu" data-board-ui onPointerDown={(e) => e.stopPropagation()}>
          <div className="bm-group">Boards</div>
          <div className="bm-list">
            {boards.length === 0 && <div className="bm-empty">No boards yet.</div>}
            {boards.map((b) => (
              <button
                key={b.id}
                className={`bm-item ${b.id === boardId ? "sel" : ""}`}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  if (b.id !== boardId) void openBoard(b.id, b.title);
                }}
              >
                <span className="bm-item-title">{b.title}</span>
                <span className="bm-item-meta">{b.item_count}</span>
              </button>
            ))}
          </div>
          <div className="bm-sep" />
          <div className="bm-rename">
            <label htmlFor={`board-title-${boardId}`}>Board title</label>
            <input
              id={`board-title-${boardId}`}
              value={doc?.title ?? ""}
              spellCheck={false}
              onChange={(e) => updateBoardTitle(e.target.value)}
              onBlur={(e) => {
                if (!e.target.value.trim()) updateBoardTitle("Untitled board");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
          </div>
          <div className="bm-sep" />
          <button className="bm-action" role="menuitem" onClick={() => void handleNewBoard()}>
            <BoardIcon name="plus" size={16} /> New board
          </button>
          <button className="bm-action" role="menuitem" onClick={handleImportClick}>
            <BoardIcon name="upload" size={16} /> Import JSON Canvas…
          </button>
          <button className="bm-action" role="menuitem" onClick={handleExport}>
            <BoardIcon name="download" size={16} /> Export JSON Canvas
          </button>
          <div className="bm-sep" />
          <button className="bm-action" role="menuitem" onClick={undo}>
            <BoardIcon name="undo" size={16} /> Undo <kbd>Ctrl Z</kbd>
          </button>
          <button className="bm-action" role="menuitem" onClick={redo}>
            <BoardIcon name="redo" size={16} /> Redo <kbd>Ctrl ⇧ Z</kbd>
          </button>
          <div className="bm-sep" />
          <div className="bm-sep" />
          <HoldButton
            label="Hold to clear board"
            holdingLabel="Clearing…"
            className="bm-clear"
            title="Hold for 600 ms to remove every card and stroke from this board"
            onComplete={() => handleClearBoard()}
          />
          <button className="bm-action danger" role="menuitem" onClick={() => void handleDeleteBoard()}>
            <BoardIcon name="trash" size={16} /> Delete board
          </button>
        </div>
      )}

      <div className="board-tools" role="toolbar" aria-label="Board tools" data-board-ui onPointerDown={(e) => e.stopPropagation()}>
        {TOOLS.map((t) => {
          const brushLabel = INK_BRUSHES.find((b) => b.id === ink.brush)?.label ?? "Pen";
          const label = t.id === "pen" ? `Ink · ${brushLabel}` : t.label;
          return (
            <button
              key={t.id}
              className={tool === t.id ? "on" : ""}
              data-tool={t.id}
              aria-label={`${label} (${t.key})`}
              aria-pressed={tool === t.id}
              title={`${label} (${t.key})`}
              onClick={() => chooseTool(t.id)}
            >
              <BoardIcon name={t.icon} size={16} />
              {t.id === "pen" && (
                <span
                  className="ink-dot"
                  data-testid="ink-dot"
                  aria-hidden="true"
                  style={{ background: ink.brush === "eraser" ? "var(--dim)" : `var(${inkCssVar(ink.color)})` }}
                />
              )}
            </button>
          );
        })}
      </div>

      {inkOpen && inkPos && (
        <div
          className="board-ink"
          data-testid="ink-pop"
          data-board-ui
          role="dialog"
          aria-label="Brush"
          style={{ left: inkPos.left, top: inkPos.top }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="bink-head">
            <span className="bink-title">Brush</span>
            <span className="bink-cur">{INK_BRUSHES.find((b) => b.id === (tool === "eraser" ? "eraser" : ink.brush))?.label ?? "Pen"}</span>
          </div>
          <div className="bink-brushes" role="radiogroup" aria-label="Brush">
            {INK_BRUSHES.map((b) => {
              const active = (tool === "eraser" ? "eraser" : ink.brush) === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`bink-brush ${active ? "on" : ""}`}
                  data-brush={b.id}
                  onClick={() => {
                    if (b.id === "eraser") {
                      if (tool !== "eraser") chooseTool("eraser");
                      setInkOpen(false);
                      return;
                    }
                    updateInk({ brush: b.id });
                    if (tool !== "pen") chooseTool("pen");
                    setInkOpen(false);
                  }}
                >
                  <span className="bink-glyph">
                    <BoardIcon name={b.glyph} size={16} />
                  </span>
                  <span className="bink-name">{b.label}</span>
                  <span className="bink-hint">{b.hint}</span>
                  {active && <span className="bink-tick" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {showLead && leadAnchor && (
        <div className="tex-leaders board-leader" aria-hidden="true">
          <svg>
            <path
              d={`M${leadAnchor.x} ${leadAnchor.y} H${leadAnchor.x + 20} L${leadAnchor.x + 34} ${leadAnchor.y - 14}`}
            />
            <circle cx={leadAnchor.x} cy={leadAnchor.y} r={2} />
          </svg>
          <span className="tex-lead-cap" style={{ left: leadAnchor.x + 40, top: leadAnchor.y - 22 }}>
            Frame<b>{leadCards} {leadCards === 1 ? "card" : "cards"}</b>
          </span>
        </div>
      )}
      <div className="board-zoom" data-board-ui onPointerDown={(e) => e.stopPropagation()}>
        <button onClick={() => zoomBy(1 / 1.2)} title="Zoom out (−)" aria-label="Zoom out">
          <BoardIcon name="minus" size={16} />
        </button>
        <span className="zval" data-testid="board-zoom">
          {Math.round(cam.zoom * 100)}%
        </span>
        <button onClick={() => zoomBy(1.2)} title="Zoom in (+)" aria-label="Zoom in">
          <BoardIcon name="plus" size={16} />
        </button>
        <button onClick={fit} title="Fit (F)" aria-label="Fit board">
          <BoardIcon name="fit" size={16} />
        </button>
      </div>

      <div className="board-dock" data-board-ui data-testid="board-dock" role="toolbar" aria-label="Ink palette" onPointerDown={(e) => e.stopPropagation()}>
        {tool === "eraser" ? (
          <>
            <button
              type="button"
              ref={dockBrushRef}
              className="bdk-brush on"
              data-testid="dock-brush"
              aria-label="Eraser"
              aria-haspopup="dialog"
              aria-expanded={inkOpen}
              title="Eraser (E) — choose a brush in the drawer"
              onClick={() => toggleInkPopover(dockBrushRef.current)}
            >
              <BoardIcon name="eraser" size={16} />
              <span>Eraser</span>
            </button>
            <span className="bdk-sep" aria-hidden="true" />
            <div className="bdk-seg" role="radiogroup" aria-label="Eraser mode">
              {ERASE_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={eraserPrefs.mode === m.id}
                  className={eraserPrefs.mode === m.id ? "on" : ""}
                  data-testid={`eraser-mode-${m.id}`}
                  title={m.hint}
                  onClick={() => updateEraser({ mode: m.id })}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <span className="bdk-sep" aria-hidden="true" />
            <div className="bdk-sizes" role="radiogroup" aria-label="Eraser thickness">
              {INK_SIZES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={eraserPrefs.size === s.id}
                  aria-label={`${s.label} eraser`}
                  className={eraserPrefs.size === s.id ? "on" : ""}
                  data-testid={`eraser-size-${s.id}`}
                  title={`${s.label} eraser`}
                  onClick={() => updateEraser({ size: s.id })}
                >
                  <i />
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="bdk-colors" role="radiogroup" aria-label="Ink colour">
              {INK_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={ink.color === c.id}
                  aria-label={`${c.label} ink`}
                  title={c.label}
                  className={`bdk-sw ${ink.color === c.id ? "on" : ""}`}
                  data-testid={`ink-color-${c.id}`}
                  style={{ ["--c" as string]: `var(${c.cssVar})` }}
                  onClick={() => pickInkColor(c.id)}
                />
              ))}
            </div>
            <span className="bdk-sep" aria-hidden="true" />
            <button
              type="button"
              ref={dockBrushRef}
              className="bdk-brush"
              data-testid="dock-brush"
              aria-label={`Brush · ${activeBrush.label}`}
              aria-haspopup="dialog"
              aria-expanded={inkOpen}
              title={`${activeBrush.label} — choose a brush`}
              onClick={() => toggleInkPopover(dockBrushRef.current)}
            >
              <BoardIcon name={activeBrush.glyph} size={16} />
              <span>{activeBrush.label}</span>
            </button>
            <span className="bdk-sep" aria-hidden="true" />
            <div className="bdk-sizes" role="radiogroup" aria-label="Nib size">
              {INK_SIZES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={ink.size === s.id}
                  aria-label={`${s.label} nib`}
                  className={ink.size === s.id ? "on" : ""}
                  data-testid={`ink-size-${s.id}`}
                  title={`${s.label} nib`}
                  onClick={() => updateInk({ size: s.id })}
                >
                  <i />
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="board-hint" data-board-ui>
        {tool === "connect" ? (
          connectFrom ? (
            <>
              <span>
                <kbd>click</kbd> target card
              </span>
              <span>
                <kbd>Esc</kbd> cancel
              </span>
            </>
          ) : (
            <>
              <span>
                <kbd>click</kbd> source card
              </span>
              <span>
                <kbd>V</kbd> select
              </span>
            </>
          )
        ) : (
          <>
            <span>
              <kbd>space</kbd> drag pan
            </span>
            <span>
              <kbd>scroll</kbd> zoom
            </span>
            <span>
              <kbd>double-click</kbd> open stream
            </span>
            <span>
              <kbd>F</kbd> fit
            </span>
          </>
        )}
      </div>

      {isEmpty && !popover && (
        <div className="board-empty" data-board-ui onPointerDown={(e) => e.stopPropagation()}>
          <p>An empty board. Add a stream here, or start with a frame.</p>
          <button className="ui-btn ui-btn-primary" data-testid="board-add-stream" onClick={openAddStream}>
            Add stream
          </button>
        </div>
      )}

      {popover && (
        <div
          className="board-pop"
          data-board-ui
          style={{
            left: clamp(popover.sx + 12, 12, Math.max(12, size.w - 296)),
            top: clamp(popover.sy + 12, 12, Math.max(12, size.h - (popover.kind === "note" ? 372 : 220))),
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {popover.kind === "thought" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const top = thoughtChoicesShown[0];
                if (top) {
                  placeThoughtCard(top, popover.world);
                  setPopover(null);
                }
              }}
            >
              <div className="bp-title">Note card</div>
              <input
                value={thoughtQuery}
                placeholder="Search notes…"
                autoFocus
                data-testid="thought-picker-input"
                aria-label="Search notes"
                onChange={(e) => setThoughtQuery(e.target.value)}
              />
              <div className="bp-notes" role="listbox" aria-label="Notes">
                {thoughtChoicesShown.length === 0 && (
                  <div className="bp-empty">
                    {thoughtChoices.length === 0 ? "No notes yet — write some in a stream." : `No note matches “${thoughtQuery}”.`}
                  </div>
                )}
                {thoughtChoicesShown.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    role="option"
                    className="bp-note"
                    data-testid="thought-picker-option"
                    data-thought-id={e.id}
                    onClick={() => {
                      placeThoughtCard(e, popover.world);
                      setPopover(null);
                    }}
                  >
                    <span className="bp-note-title">{e.text.slice(0, 96)}</span>
                    <span className="bp-note-folder">
                      {e.stream_title}
                      {e.section ? ` · ${e.section}` : ""}
                    </span>
                  </button>
                ))}
              </div>
              <div className="bp-actions">
                <button type="button" className="ui-btn ui-btn-secondary" onClick={() => setPopover(null)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : popover.kind === "board" ? (
            <form onSubmit={(e) => e.preventDefault()}>
              <div className="bp-title">Board card</div>
              <div className="bp-notes" role="listbox" aria-label="Boards">
                {boards.filter((b) => b.id !== boardId).length === 0 && (
                  <div className="bp-empty">No other boards yet — make one in the Boards shelf.</div>
                )}
                {boards
                  .filter((b) => b.id !== boardId)
                  .map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      role="option"
                      className="bp-note"
                      data-testid="board-picker-option"
                      data-board-id={b.id}
                      onClick={() => {
                        placeBoardCard(popover.world, b.id);
                        setPopover(null);
                      }}
                    >
                      <span className="bp-note-title">{b.title}</span>
                      <span className="bp-note-folder">{b.item_count} blocks</span>
                    </button>
                  ))}
              </div>
              <div className="bp-actions">
                <button type="button" className="ui-btn ui-btn-secondary" onClick={() => setPopover(null)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : popover.kind === "note" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const top = noteChoices[0];
                if (top) {
                  placeNoteCard(top.id, popover.world);
                  setPopover(null);
                }
              }}
            >
              <div className="bp-title">Stream card</div>
              <input
                value={noteQuery}
                placeholder="Search streams…"
                autoFocus
                data-testid="note-picker-input"
                aria-label="Search streams"
                onChange={(e) => setNoteQuery(e.target.value)}
              />
              <div className="bp-notes" role="listbox" aria-label="Streams">
                {noteChoices.length === 0 && <div className="bp-empty">No stream matches “{noteQuery}”. Make a new one below.</div>}
                {noteChoices.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    className="bp-note"
                    data-testid="note-picker-option"
                    data-note-id={c.id}
                    onClick={() => {
                      placeNoteCard(c.id, popover.world);
                      setPopover(null);
                    }}
                  >
                    <span className="bp-note-title">{c.title}</span>
                    <span className="bp-note-folder">{c.folder}</span>
                  </button>
                ))}
              </div>
              <div className="bp-actions">
                <button type="button" className="ui-btn ui-btn-secondary" onClick={() => setPopover(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  data-testid="note-picker-new"
                  onClick={() => {
                    const world = popover.world;
                    setPopover(null);
                    void placeNewNoteCard(world);
                  }}
                >
                  New stream card
                </button>
              </div>
            </form>
          ) : popover.kind === "image" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitImage();
              }}
            >
              <div className="bp-title">Image card</div>
              <label>
                Image URL or data URL
                <input
                  value={formImage.src}
                  placeholder="https://… or choose a file"
                  autoFocus
                  onChange={(e) => setFormImage((f) => ({ ...f, src: e.target.value }))}
                />
              </label>
              <label className="bp-file">
                <span>Choose a file…</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === "string") setFormImage((f) => ({ ...f, src: reader.result as string }));
                    };
                    reader.readAsDataURL(file);
                  }}
                />
              </label>
              <label>
                Caption
                <input
                  value={formImage.caption}
                  placeholder="Optional caption"
                  onChange={(e) => setFormImage((f) => ({ ...f, caption: e.target.value }))}
                />
              </label>
              <div className="bp-actions">
                <button type="button" className="ui-btn ui-btn-secondary" onClick={() => setPopover(null)}>
                  Cancel
                </button>
                <button type="submit" className="ui-btn ui-btn-primary">
                  Add image
                </button>
              </div>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitLink();
              }}
            >
              <div className="bp-title">Link card</div>
              <label>
                URL
                <input
                  value={formLink.url}
                  placeholder="https://example.com/essay"
                  autoFocus
                  onChange={(e) => setFormLink((f) => ({ ...f, url: e.target.value }))}
                />
              </label>
              <label>
                Title
                <input
                  value={formLink.title}
                  placeholder="Defaults to the domain"
                  onChange={(e) => setFormLink((f) => ({ ...f, title: e.target.value }))}
                />
              </label>
              <div className="bp-actions">
                <button type="button" className="ui-btn ui-btn-secondary" onClick={() => setPopover(null)}>
                  Cancel
                </button>
                <button type="submit" className="ui-btn ui-btn-primary">
                  Add link
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {loading && <div className="board-loading">Opening board…</div>}
      {error && (
        <div className="board-loading error">
          <p>Could not open this board: {error}</p>
        </div>
      )}

      <input ref={importInputRef} type="file" accept=".canvas,application/json" className="sr-only" onChange={(e) => void handleImportFile(e)} data-board-ui tabIndex={-1} aria-hidden="true" />
    </div>
  );
}

export const Board = memo(BoardImpl);
