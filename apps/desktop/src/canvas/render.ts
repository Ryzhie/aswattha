// One canvas2d layer for edges, strokes, selection, handles, marquee and
// guides (ORIG-42 §2.3, plans/aswattha-ui.md §C5, W49). Cards and frames are
// live DOM; relation chips are DOM too (screens/Board.tsx); this layer sits
// above the world with pointer-events:none and repaints from the board state.

import {
  RELATION_VAR,
  SIDES,
  cubicPoint,
  edgeBounds,
  edgeGeomOf,
  itemRect,
  sideAnchor,
  worldToScreen,
  type BoardItem,
  type Camera,
  type ItemMap,
  type Point,
  type Rect,
  type Relation,
  type Side,
  type SnapGuide,
} from "./model";

export interface BoardColors {
  accent: string;
  accentHi: string;
  accentSoft: string;
  dim: string;
  faint: string;
  ink: string;
  ink2: string;
  edge: string;
  edgeStrong: string;
  panelSolid: string;
  day: boolean;
  relations: Record<Relation, string>;
}

export function readBoardColors(el: HTMLElement): BoardColors {
  const cs = getComputedStyle(el);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    accent: v("--accent", "#868cc4"),
    accentHi: v("--accent-hi", "#b0b5e0"),
    accentSoft: v("--accent-soft", "rgba(134,140,196,.15)"),
    dim: v("--dim", "#a6a299"),
    faint: v("--faint", "#8c887f"),
    ink: v("--ink", "#f1efea"),
    ink2: v("--ink-2", "#d2cfc7"),
    edge: v("--edge", "rgba(255,250,240,.09)"),
    edgeStrong: v("--edge-strong", "rgba(255,250,240,.18)"),
    panelSolid: v("--panel-solid", "#141416"),
    day: document.documentElement.dataset.theme === "day",
    relations: {
      supports: v(RELATION_VAR.supports, "#89ab92"),
      contradicts: v(RELATION_VAR.contradicts, "#be8c9c"),
      expands: v(RELATION_VAR.expands, "#7ea3b4"),
      question: v(RELATION_VAR.question, "#a395bf"),
      example: v(RELATION_VAR.example, "#bfa66e"),
      implements: v(RELATION_VAR.implements, "#7faea9"),
      link: v(RELATION_VAR.link, "#a6a299"),
    },
  };
}

export interface LiveEdgeState {
  fromId: string;
  fromSide: Side;
  to: Point;
  target: { id: string; side: Side } | null;
}

export interface DrawState {
  width: number;
  height: number;
  dpr: number;
  camera: Camera;
  items: ItemMap;
  selected: Set<string>;
  hoveredId: string | null;
  hoveredHandle: { id: string; side: Side } | null;
  marquee: Rect | null;
  guides: SnapGuide[];
  liveEdge: LiveEdgeState | null;
  editingId: string | null;
  colors: BoardColors;
  pulseMs: number;
  reducedMotion: boolean;
}

const FONT_MONO = '"JetBrains Mono", ui-monospace, monospace';

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

function offsetScreen(p: Point, side: Side, d: number): Point {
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

function opposite(side: Side): Side {
  switch (side) {
    case "top":
      return "bottom";
    case "bottom":
      return "top";
    case "left":
      return "right";
    case "right":
      return "left";
  }
}

function drawArrow(ctx: CanvasRenderingContext2D, tip: Point, from: Point, color: string, size: number): void {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.001) return;
  const ux = dx / len;
  const uy = dy / len;
  const bx = tip.x - ux * size;
  const by = tip.y - uy * size;
  const half = size * 0.42;
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(bx - uy * half, by + ux * half);
  ctx.lineTo(bx + uy * half, by - ux * half);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawCornerHandles(ctx: CanvasRenderingContext2D, r: Rect, cam: Camera, colors: BoardColors, size = 9): void {
  const corners: Point[] = [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
  for (const c of corners) {
    const s = worldToScreen(c.x, c.y, cam);
    const half = size / 2;
    ctx.save();
    ctx.shadowColor = colors.day ? "transparent" : "rgba(0,0,0,.45)";
    ctx.shadowBlur = 6;
    ctx.fillStyle = colors.panelSolid;
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 1.5;
    roundRectPath(ctx, s.x - half, s.y - half, size, size, 2.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

function isResizable(item: BoardItem): boolean {
  return item.kind === "note" || item.kind === "text" || item.kind === "image" || item.kind === "link" || item.kind === "frame" || item.kind === "stack" || item.kind === "swatch";
}

function isConnectable(item: BoardItem): boolean {
  return item.kind === "note" || item.kind === "text" || item.kind === "image" || item.kind === "link" || item.kind === "swatch";
}

export function drawBoard(ctx: CanvasRenderingContext2D, state: DrawState): void {
  const { width, height, dpr, camera: cam, items, selected, colors } = state;
  if (width <= 0 || height <= 0) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const toScreen = (p: Point): Point => worldToScreen(p.x, p.y, cam);

  // ── world-space: freehand strokes ──────────────────────────────────────
  ctx.save();
  ctx.setTransform(dpr * cam.zoom, 0, 0, dpr * cam.zoom, dpr * cam.x, dpr * cam.y);
  const vpMargin = 80;
  const viewWorld: Rect = {
    x: -cam.x / cam.zoom - vpMargin,
    y: -cam.y / cam.zoom - vpMargin,
    w: width / cam.zoom + vpMargin * 2,
    h: height / cam.zoom + vpMargin * 2,
  };
  for (const it of Object.values(items)) {
    if (it.kind !== "stroke") continue;
    const sel = selected.has(it.id);
    if (
      !sel &&
      (it.x > viewWorld.x + viewWorld.w || it.x + it.w < viewWorld.x || it.y > viewWorld.y + viewWorld.h || it.y + it.h < viewWorld.y)
    ) {
      continue;
    }
    ctx.beginPath();
    const pts = it.payload.points;
    if (!pts.length) continue;
    ctx.moveTo(it.x + pts[0][0], it.y + pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(it.x + pts[i][0], it.y + pts[i][1]);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = (it.payload.width ?? 2) + (sel ? 1 : 0);
    if (sel) {
      ctx.strokeStyle = colors.accent;
      ctx.shadowColor = colors.accent;
      ctx.shadowBlur = 10 / cam.zoom;
    } else {
      ctx.strokeStyle = colors.ink2;
      ctx.globalAlpha = 0.86;
      ctx.shadowBlur = 0;
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }
  ctx.restore();

  // ── screen-space: edges, labels, handles, selection, guides ────────────
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // snap guides
  if (state.guides.length) {
    ctx.save();
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.85;
    for (const g of state.guides) {
      ctx.beginPath();
      if (g.axis === "x") {
        const x = Math.round(g.pos * cam.zoom + cam.x) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      } else {
        const y = Math.round(g.pos * cam.zoom + cam.y) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // edges (unselected first, selected last)
  const edges = Object.values(items)
    .filter((it): it is Extract<BoardItem, { kind: "edge" }> => it.kind === "edge")
    .sort((a, b) => Number(selected.has(a.id)) - Number(selected.has(b.id)));
  for (const edge of edges) {
    const geom = edgeGeomOf(items, edge);
    if (!geom) continue;
    const b = edgeBounds(geom);
    if (
      b.x > viewWorld.x + viewWorld.w ||
      b.x + b.w < viewWorld.x ||
      b.y > viewWorld.y + viewWorld.h ||
      b.y + b.h < viewWorld.y
    ) {
      continue;
    }
    const sel = selected.has(edge.id);
    const rel = edge.payload.relation;
    const relColor = colors.relations[rel] ?? colors.dim;
    const p1 = toScreen(geom.p1);
    const p2 = toScreen(geom.p2);
    const c1 = toScreen(geom.c1);
    const c2 = toScreen(geom.c2);
    const mid = toScreen(geom.mid);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p2.x, p2.y);
    ctx.lineCap = "round";
    ctx.lineWidth = sel ? 2.4 : 1.5;
    ctx.strokeStyle = sel ? colors.accent : relColor;
    ctx.globalAlpha = sel ? 1 : rel === "link" ? 0.62 : 0.85;
    if (sel && !colors.day) {
      ctx.shadowColor = colors.accent;
      ctx.shadowBlur = 14;
    }
    ctx.stroke();
    ctx.restore();

    // arrowhead at the target end
    if (edge.payload.arrow !== false) {
      const dirFrom = Math.hypot(p2.x - c2.x, p2.y - c2.y) > 0.5 ? c2 : p1;
      drawArrow(ctx, p2, dirFrom, sel ? colors.accentHi : relColor, sel ? 10 : 9);
    }

    // midpoint meaning-mark: a small glyph-node per relation so contrast vs
    // example vs support read apart at a glance (the verb chip is DOM above)
    if (rel === "contradicts" || rel === "example" || rel === "implements" || rel === "question") {
      ctx.save();
      ctx.translate(mid.x, mid.y);
      ctx.strokeStyle = relColor;
      ctx.fillStyle = colors.panelSolid;
      ctx.lineWidth = 1.6;
      if (rel === "contradicts") {
        // a strike across the thread — opposition
        ctx.rotate(Math.PI / 4);
        ctx.beginPath();
        ctx.moveTo(-5, 0);
        ctx.lineTo(5, 0);
        ctx.stroke();
      } else if (rel === "example") {
        ctx.beginPath();
        ctx.arc(0, 0, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (rel === "implements") {
        ctx.beginPath();
        ctx.rect(-3, -3, 6, 6);
        ctx.fill();
        ctx.stroke();
      } else {
        // question: an open (unfilled) ring — still seeking
        ctx.beginPath();
        ctx.arc(0, 0, 3.4, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // selected connector: 2600 ms travelling pulse
    if (sel && !state.reducedMotion) {
      const t = ((state.pulseMs % 2600) + 2600) % 2600 / 2600;
      const p = cubicPoint(geom, t);
      const sp = toScreen(p);
      ctx.save();
      ctx.fillStyle = colors.accentHi;
      if (!colors.day) {
        ctx.shadowColor = colors.accent;
        ctx.shadowBlur = 14;
      }
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // live connector preview
  if (state.liveEdge) {
    const from = items[state.liveEdge.fromId];
    if (from) {
      const a = toScreen(sideAnchor(itemRect(from), state.liveEdge.fromSide));
      let b: Point;
      let toSide: Side = opposite(state.liveEdge.fromSide);
      if (state.liveEdge.target) {
        const target = items[state.liveEdge.target.id];
        if (target) {
          toSide = state.liveEdge.target.side;
          b = toScreen(sideAnchor(itemRect(target), toSide));
        } else {
          b = toScreen(state.liveEdge.to);
        }
      } else {
        b = toScreen(state.liveEdge.to);
      }
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const d = Math.max(36 * cam.zoom, dist * 0.42);
      const c1 = offsetScreen(a, state.liveEdge.fromSide, d);
      const c2 = offsetScreen(b, toSide, d);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, b.x, b.y);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = state.liveEdge.target ? colors.accent : colors.dim;
      ctx.globalAlpha = 0.95;
      ctx.setLineDash(state.liveEdge.target ? [] : [5, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      drawArrow(ctx, b, c2, state.liveEdge.target ? colors.accentHi : colors.dim, 9);
      if (state.liveEdge.target) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(b.x, b.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = colors.accent;
        if (!colors.day) {
          ctx.shadowColor = colors.accent;
          ctx.shadowBlur = 12;
        }
        ctx.fill();
        ctx.restore();
      }
    }
  }

  // hovered card handles (drag to connect)
  const handleItems = new Map<string, BoardItem>();
  if (state.hoveredId) {
    const it = items[state.hoveredId];
    if (it && isConnectable(it)) handleItems.set(it.id, it);
  }
  if (selected.size === 1) {
    const only = items[[...selected][0]];
    if (only && isConnectable(only)) handleItems.set(only.id, only);
  }
  for (const it of handleItems.values()) {
    const r = itemRect(it);
    for (const side of SIDES) {
      const s = toScreen(sideAnchor(r, side));
      const hot = state.hoveredHandle && state.hoveredHandle.id === it.id && state.hoveredHandle.side === side;
      ctx.save();
      if (hot && !colors.day) {
        ctx.shadowColor = colors.accent;
        ctx.shadowBlur = 12;
      }
      ctx.beginPath();
      ctx.arc(s.x, s.y, hot ? 5.5 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = hot ? colors.accent : colors.panelSolid;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = hot ? colors.accentHi : colors.edgeStrong;
      ctx.stroke();
      ctx.restore();
    }
  }

  // selection outlines, resize handles, size readout
  const selectedList = [...selected].map((id) => items[id]).filter((it): it is BoardItem => !!it);
  for (const it of selectedList) {
    if (it.kind === "edge" || it.kind === "meta") continue;
    const r = itemRect(it);
    const tl = toScreen({ x: r.x, y: r.y });
    const br = toScreen({ x: r.x + r.w, y: r.y + r.h });
    const w = br.x - tl.x;
    const h = br.y - tl.y;
    const radius = it.kind === "frame" || it.kind === "stack" ? 16 * cam.zoom : 14 * cam.zoom;
    ctx.save();
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.95;
    if (it.kind === "stroke") ctx.setLineDash([5, 4]);
    roundRectPath(ctx, tl.x, tl.y, w, h, radius);
    ctx.stroke();
    ctx.restore();
  }
  if (selectedList.length === 1) {
    const it = selectedList[0];
    if (isResizable(it)) {
      drawCornerHandles(ctx, itemRect(it), cam, colors, it.kind === "frame" || it.kind === "stack" ? 10 : 9);
    }
    if (it.kind !== "frame" && it.kind !== "stack" && it.kind !== "stroke" && it.kind !== "meta" && it.kind !== "edge") {
      const br = toScreen({ x: it.x + it.w, y: it.y + it.h });
      const text = `${Math.round(it.w)} × ${Math.round(it.h)}`;
      ctx.save();
      ctx.font = `500 12px ${FONT_MONO}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const tw = ctx.measureText(text).width;
      const bw = tw + 12;
      const bh = 18;
      let bx = br.x + 8;
      let by = br.y + 10;
      if (bx + bw > width - 6) bx = width - bw - 6;
      if (by + bh > height - 6) by = height - bh - 6;
      roundRectPath(ctx, bx, by, bw, bh, 6);
      ctx.fillStyle = colors.panelSolid;
      ctx.globalAlpha = 0.94;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.edge;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = colors.accentHi;
      ctx.fillText(text, bx + 6, by + bh / 2 + 0.5);
      ctx.restore();
    }
  }

  // marquee
  if (state.marquee) {
    const tl = toScreen({ x: state.marquee.x, y: state.marquee.y });
    const br = toScreen({ x: state.marquee.x + state.marquee.w, y: state.marquee.y + state.marquee.h });
    ctx.save();
    ctx.fillStyle = colors.accentSoft;
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 1;
    roundRectPath(ctx, tl.x, tl.y, br.x - tl.x, br.y - tl.y, 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
