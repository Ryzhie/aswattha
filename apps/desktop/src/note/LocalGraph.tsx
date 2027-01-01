// Note-side local graph panel — a compact Canvas2D view of the current note's
// neighbourhood: centre note, direct neighbours on a ring, and the branches
// coming off each neighbour (second hop, expanded per neighbour). Same visual
// language as the Canopy (additive glow, thin lines, gentle pulse) but kept in
// its own module so it never touches the main graph renderer.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../state/store";
import { relationInfo } from "../zettel/relationModel";
import { relationsFromExtra } from "../zettel/states";
import type { Backlink, LinkRef, NoteView } from "../lib/types";
import {
  buildNeighbourhood,
  layoutLocalGraph,
  loadExpanded,
  ROLE_COLOR,
  ROLE_LABEL,
  saveExpanded,
  SOURCE_LINK_COLOR,
  toggleExpanded,
  type LocalGraphEdge,
  type LocalGraphLayout,
  type LocalGraphNode,
  type Neighbourhood,
  type NodeRole,
} from "./localGraph";

export interface LocalGraphProps {
  noteId: string;
  meta: NoteView;
  links: LinkRef[];
  backlinks: Backlink[];
  body: string;
}

interface Palette {
  ink: string;
  dim: string;
  faint: string;
  panel: string;
  fontSans: string;
  fontMono: string;
}

const FALLBACK_PALETTE: Palette = {
  ink: "#f4f1eb",
  dim: "#a8a296",
  faint: "#8f897d",
  panel: "#121212",
  fontSans: '"Figtree", system-ui, sans-serif',
  fontMono: '"JetBrains Mono", ui-monospace, monospace',
};

const DAY_MAP: Record<string, string> = {
  "#5cc8ff": "#1492D2",
  "#58e08c": "#1E9E63",
  "#ffc857": "#C4840B",
  "#b78cff": "#7A52D6",
  "#ff7ab8": "#CF4A8C",
  "#7c83ff": "#4F55E0",
  "#6f7489": "#7e786d",
  "#3fd4c4": "#0E8A80",
  "#ff7a5c": "#C9502F",
  "#e06cff": "#A63FC7",
  "#4d9dff": "#2563EB",
  "#9aa0ff": "#9a7f4f",
  "#c9b48f": "#9a7f4f",
  "#c9c2b4": "#8a8172",
  "#b9c1e6": "#8a8172",
};

function dayCol(hex: string, day: boolean): string {
  if (!day) return hex;
  return DAY_MAP[hex.toLowerCase()] ?? hex;
}

function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace("#", "").trim();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  if (Number.isNaN(n)) return [124, 131, 255];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;
}

function lighten(hex: string, k: number): string {
  const [r, g, b] = hexToRgb(hex);
  const f = (v: number) => Math.round(v + (255 - v) * k);
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}

function truncate(text: string, n: number): string {
  const t = text.trim();
  if (t.length <= n) return t;
  return `${t.slice(0, Math.max(1, n - 1)).trimEnd()}…`;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function qbez(a: number, c: number, b: number, t: number): number {
  const u = 1 - t;
  return u * u * a + 2 * u * t * c + t * t * b;
}

const spriteCache = new Map<string, HTMLCanvasElement>();

function glowSprite(color: string, day: boolean): HTMLCanvasElement {
  const key = `${color}|${day ? "d" : "n"}`;
  const hit = spriteCache.get(key);
  if (hit) return hit;
  const s = document.createElement("canvas");
  s.width = 64;
  s.height = 64;
  const c = s.getContext("2d")!;
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  if (day) {
    g.addColorStop(0, rgba(color, 0.45));
    g.addColorStop(0.32, rgba(color, 0.14));
    g.addColorStop(1, rgba(color, 0));
  } else {
    g.addColorStop(0, rgba(color, 0.85));
    g.addColorStop(0.32, rgba(color, 0.28));
    g.addColorStop(1, rgba(color, 0));
  }
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  spriteCache.set(key, s);
  return s;
}

function readPalette(el: HTMLElement): Palette {
  const cs = getComputedStyle(el);
  const pick = (name: string, fallback: string) => (cs.getPropertyValue(name) || "").trim() || fallback;
  return {
    ink: pick("--ink", FALLBACK_PALETTE.ink),
    dim: pick("--dim", FALLBACK_PALETTE.dim),
    faint: pick("--faint", FALLBACK_PALETTE.faint),
    panel: pick("--panel-solid", FALLBACK_PALETTE.panel),
    fontSans: pick("--font-sans", FALLBACK_PALETTE.fontSans),
    fontMono: pick("--font-mono", FALLBACK_PALETTE.fontMono),
  };
}

interface DrawState {
  layout: LocalGraphLayout;
  nh: Neighbourhood;
  nodeById: Map<string, LocalGraphNode>;
  hoverId: string | null;
  width: number;
  height: number;
  reduced: boolean;
}

function drawFrame(ctx: CanvasRenderingContext2D, st: DrawState, pal: Palette, now: number): void {
  const { layout, nh, nodeById, hoverId, width: W, height: H, reduced } = st;
  const day = document.documentElement.dataset.theme === "day";
  const c = layout.centre;
  const pos = layout.positions;
  const isHover = (id: string) => hoverId === id;

  ctx.clearRect(0, 0, W, H);

  // Soft wash behind the centre note.
  {
    const col = dayCol(nh.centre.roleColor, day);
    const R = Math.min(W, H) * 0.46;
    const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, R);
    g.addColorStop(0, rgba(col, day ? 0.08 : 0.17));
    g.addColorStop(0.55, rgba(col, day ? 0.03 : 0.06));
    g.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
    ctx.fill();
  }

  // Edges — direct bonds and twigs (quadratic; control at the midpoint is a line).
  const pairTotal = new Map<string, number>();
  for (const e of nh.edges) {
    if (e.kind === "branch") continue;
    const k = [e.from, e.to].sort().join("|");
    pairTotal.set(k, (pairTotal.get(k) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();
  const curves: { e: LocalGraphEdge; ax: number; ay: number; bx: number; by: number; cx: number; cy: number; color: string }[] = [];

  for (const e of nh.edges) {
    const a = pos[e.from];
    const b = pos[e.to];
    const fromNode = nodeById.get(e.from);
    const toNode = nodeById.get(e.to);
    if (!a || !b || !fromNode || !toNode) continue;
    let color: string;
    if (e.kind === "relation") color = dayCol(relationInfo(e.label ?? "").hex, day);
    else if (e.kind === "source") color = dayCol(SOURCE_LINK_COLOR, day);
    else if (e.kind === "branch") color = dayCol(toNode.roleColor, day);
    else color = dayCol((e.from === nh.centre.id ? toNode : fromNode).roleColor, day);

    let cx = (a.x + b.x) / 2;
    let cy = (a.y + b.y) / 2;
    if (e.kind === "branch") {
      const rm = (Math.hypot(a.x - c.x, a.y - c.y) + Math.hypot(b.x - c.x, b.y - c.y)) / 2;
      const mAng = Math.atan2((a.y + b.y) / 2 - c.y, (a.x + b.x) / 2 - c.x);
      cx = c.x + Math.cos(mAng) * rm;
      cy = c.y + Math.sin(mAng) * rm;
    } else {
      const pairKey = [e.from, e.to].sort().join("|");
      const total = pairTotal.get(pairKey) ?? 1;
      const idx = pairSeen.get(pairKey) ?? 0;
      pairSeen.set(pairKey, idx + 1);
      if (total > 1) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const off = (idx - (total - 1) / 2) * 16;
        cx = (a.x + b.x) / 2 + (-dy / len) * off;
        cy = (a.y + b.y) / 2 + (dx / len) * off;
      }
    }

    const alpha = day
      ? e.kind === "relation" || e.kind === "source"
        ? 0.58
        : e.kind === "branch"
          ? 0.38
          : 0.44
      : e.kind === "relation" || e.kind === "source"
        ? 0.48
        : e.kind === "branch"
          ? 0.26
          : 0.32;
    ctx.strokeStyle = rgba(color, alpha);
    ctx.lineWidth = e.kind === "branch" ? 0.8 : e.kind === "relation" ? 1.15 : 1;
    if (e.kind === "source") ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(cx, cy, b.x, b.y);
    ctx.stroke();
    if (e.kind === "source") ctx.setLineDash([]);
    curves.push({ e, ax: a.x, ay: a.y, bx: b.x, by: b.y, cx, cy, color });
  }

  // Travelling pulses along the bonds (2600 ms, two per bond, direction-aware).
  if (!reduced) {
    ctx.globalCompositeOperation = day ? "source-over" : "lighter";
    curves.forEach((cv, idx) => {
      const t0 = (((now / 2600 + idx * 0.137) % 1) + 1) % 1;
      for (let p = 0; p < 2; p++) {
        let u = (t0 + p * 0.5) % 1;
        if (cv.e.direction === "in") u = 1 - u;
        const x = qbez(cv.ax, cv.cx, cv.bx, u);
        const y = qbez(cv.ay, cv.cy, cv.by, u);
        const R = cv.e.kind === "branch" ? 6 : 9;
        ctx.globalAlpha = day ? 0.45 : 0.72;
        ctx.drawImage(glowSprite(cv.color, day), x - R, y - R, R * 2, R * 2);
      }
    });
    ctx.globalAlpha = 1;
  }

  // Glow pass — additive in night, soft in day.
  ctx.globalCompositeOperation = day ? "source-over" : "lighter";
  const glow = (x: number, y: number, R: number, color: string, alpha: number) => {
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.drawImage(glowSprite(color, day), x - R, y - R, R * 2, R * 2);
  };
  for (const n of nh.branches) {
    const p = pos[n.id];
    if (!p) continue;
    const hov = isHover(n.id);
    glow(p.x, p.y, hov ? 26 : 18, dayCol(n.roleColor, day), (day ? 0.16 : 0.26) + (hov ? 0.16 : 0));
    glow(p.x, p.y, 9, dayCol(n.stateColor, day), day ? 0.12 : 0.2);
  }
  for (const n of nh.neighbours) {
    const p = pos[n.id];
    if (!p) continue;
    const hov = isHover(n.id);
    glow(p.x, p.y, hov ? 42 : 30, dayCol(n.roleColor, day), (day ? 0.22 : 0.34) + (hov ? 0.2 : 0));
    glow(p.x, p.y, 12, dayCol(n.stateColor, day), day ? 0.14 : 0.26);
  }
  {
    const hov = isHover(nh.centre.id);
    glow(c.x, c.y, hov ? 54 : 46, dayCol(nh.centre.roleColor, day), day ? 0.28 : 0.44);
    glow(c.x, c.y, 16, dayCol(nh.centre.stateColor, day), day ? 0.2 : 0.36);
  }
  ctx.globalAlpha = 1;

  // Cores occlude instead of adding, so hues stay true.
  ctx.globalCompositeOperation = "source-over";
  if (!reduced) {
    const u = (((now / 3200) % 1) + 1) % 1;
    ctx.strokeStyle = rgba(dayCol(nh.centre.roleColor, day), (1 - u) * (day ? 0.3 : 0.38));
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 14 + u * 13, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (const n of nh.branches) {
    const p = pos[n.id];
    if (!p) continue;
    const stateCol = dayCol(n.stateColor, day);
    const roleCol = dayCol(n.roleColor, day);
    ctx.fillStyle = day ? stateCol : lighten(stateCol, 0.32);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = rgba(roleCol, 0.72);
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5.6, 0, Math.PI * 2);
    ctx.stroke();
    if (isHover(n.id)) {
      ctx.strokeStyle = day ? "#1a1712" : "#f4f1eb";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8.2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  for (const n of nh.neighbours) {
    const p = pos[n.id];
    if (!p) continue;
    const stateCol = dayCol(n.stateColor, day);
    const roleCol = dayCol(n.roleColor, day);
    ctx.fillStyle = day ? stateCol : lighten(stateCol, 0.36);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = rgba(roleCol, 0.85);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 8.4, 0, Math.PI * 2);
    ctx.stroke();
    if (isHover(n.id)) {
      ctx.strokeStyle = day ? "#1a1712" : "#f4f1eb";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 11.6, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  {
    const stateCol = dayCol(nh.centre.stateColor, day);
    const roleCol = dayCol(nh.centre.roleColor, day);
    ctx.fillStyle = day ? stateCol : lighten(stateCol, 0.3);
    ctx.beginPath();
    ctx.arc(c.x, c.y, 9.5, 0, Math.PI * 2);
    ctx.fill();
    if (!day) {
      ctx.fillStyle = "rgba(255,252,246,.42)";
      ctx.beginPath();
      ctx.arc(c.x, c.y, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = rgba(roleCol, 0.92);
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 13.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = rgba(day ? "#1a1712" : "#f4f1eb", 0.22);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 17, 0, Math.PI * 2);
    ctx.stroke();
    if (isHover(nh.centre.id)) {
      ctx.strokeStyle = day ? "#1a1712" : "#f4f1eb";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 20.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Labels — centre title + short neighbour titles (full titles on hover).
  // Labels that would collide with a node or an earlier label are skipped:
  // the list below the canvas and the hover tooltip still name every node.
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const taken: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const p of layout.nodes) {
    taken.push({ x0: p.x - p.r - 4, y0: p.y - p.r - 4, x1: p.x + p.r + 4, y1: p.y + p.r + 4 });
  }
  taken.push({ x0: c.x - 17, y0: c.y - 17, x1: c.x + 17, y1: c.y + 17 });
  const fits = (r: { x0: number; y0: number; x1: number; y1: number }) =>
    !taken.some((t) => !(r.x1 < t.x0 || r.x0 > t.x1 || r.y1 < t.y0 || r.y0 > t.y1));
  ctx.font = `600 11.5px ${pal.fontSans}`;
  ctx.fillStyle = pal.ink;
  {
    const text = truncate(nh.centre.title, 26);
    const tw = ctx.measureText(text).width;
    const lx = clamp(c.x, tw / 2 + 4, W - tw / 2 - 4);
    const ly = c.y + 23;
    taken.push({ x0: lx - tw / 2 - 3, y0: ly - 2, x1: lx + tw / 2 + 3, y1: ly + 13 });
    ctx.fillText(text, lx, ly);
  }
  if (nh.neighbours.length > 0) {
    const maxChars = nh.neighbours.length <= 4 ? 18 : nh.neighbours.length <= 7 ? 13 : 9;
    ctx.font = `500 9.5px ${pal.fontSans}`;
    ctx.fillStyle = pal.dim;
    for (const n of nh.neighbours) {
      const p = pos[n.id];
      if (!p) continue;
      const text = truncate(n.title, maxChars);
      const tw = ctx.measureText(text).width;
      const lx = clamp(p.x, tw / 2 + 3, W - tw / 2 - 3);
      const ly = Math.min(H - 13, p.y + 17.5);
      const rect = { x0: lx - tw / 2 - 3, y0: ly - 2, x1: lx + tw / 2 + 3, y1: ly + 12 };
      if (!fits(rect)) continue;
      taken.push(rect);
      ctx.fillText(text, lx, ly);
    }
  }
}

export function LocalGraph({ noteId, meta, links, backlinks, body }: LocalGraphProps) {
  const app = useApp();
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(noteId));
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [themeTick, setThemeTick] = useState(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<Palette>(FALLBACK_PALETTE);

  useEffect(() => {
    setExpanded(loadExpanded(noteId));
    setHoverId(null);
  }, [noteId]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const obs = new MutationObserver(() => setThemeTick((t) => t + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-accent", "data-reduced"] });
    return () => obs.disconnect();
  }, []);

  const reduced = useMemo(() => {
    if (typeof window === "undefined") return false;
    return document.documentElement.dataset.reduced === "1" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // themeTick refreshes when the reduced-motion setting changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeTick]);

  const relations = useMemo(() => relationsFromExtra(meta.extra), [meta.extra]);

  const nh = useMemo(
    () =>
      buildNeighbourhood({
        noteId,
        notes: app.notes,
        graph: app.graph,
        links,
        backlinks,
        relations,
        body,
        expanded,
      }),
    [noteId, app.notes, app.graph, links, backlinks, relations, body, expanded],
  );

  const nodeById = useMemo(() => {
    const m = new Map<string, LocalGraphNode>();
    m.set(nh.centre.id, nh.centre);
    for (const n of nh.neighbours) m.set(n.id, n);
    for (const b of nh.branches) m.set(b.id, b);
    return m;
  }, [nh]);

  const layout = useMemo(
    () => layoutLocalGraph(nh, size.w || 272, size.h || 320),
    [nh, size.w, size.h],
  );

  const active = app.activeTab?.kind === "note" && app.activeTab.noteId === noteId;
  const stateRef = useRef<DrawState>({
    layout,
    nh,
    nodeById,
    hoverId,
    width: size.w,
    height: size.h,
    reduced,
  });
  stateRef.current = { layout, nh, nodeById, hoverId, width: size.w, height: size.h, reduced };

  useEffect(() => {
    if (stageRef.current) paletteRef.current = readPalette(stageRef.current);
  }, [themeTick, size.w, size.h]);

  useEffect(() => {
    if (hoverId && !nodeById.has(hoverId)) setHoverId(null);
  }, [nodeById, hoverId]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const st = stateRef.current;
    if (!canvas || st.width < 10 || st.height < 10) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(st.width * dpr);
    const bh = Math.round(st.height * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawFrame(ctx, st, paletteRef.current, performance.now());
  }, []);

  useEffect(() => {
    if (!active || reduced || size.w < 10 || size.h < 10) return;
    let raf = 0;
    const loop = () => {
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active, reduced, size.w, size.h, draw]);

  // Draw synchronously after layout so the first paint already shows the graph.
  useLayoutEffect(() => {
    draw();
  }, [draw, nh, hoverId, size.w, size.h, reduced, active, themeTick]);

  const openNote = useCallback(
    (id: string) => {
      if (id && id !== noteId) app.openNote(id);
    },
    [app, noteId],
  );

  const toggle = useCallback(
    (id: string) => {
      setExpanded((prev) => {
        const next = toggleExpanded(prev, id);
        saveExpanded(noteId, next);
        return next;
      });
    },
    [noteId],
  );

  const collapseAll = useCallback(() => {
    setExpanded(() => {
      const next = new Set<string>();
      saveExpanded(noteId, next);
      return next;
    });
  }, [noteId]);

  const expandedCount = expanded.size;
  const countsText = `${nh.counts.neighbours} ${nh.counts.neighbours === 1 ? "neighbour" : "neighbours"} · ${nh.counts.further} further`;
  const hoveredNode = hoverId ? nodeById.get(hoverId) ?? null : null;
  const hoveredPos = hoverId ? layout.positions[hoverId] ?? null : null;
  const tipBelow = hoveredPos ? hoveredPos.y < 84 : false;
  const roleKeys = Object.keys(ROLE_COLOR) as NodeRole[];

  return (
    <div className="lg-root" data-testid="localgraph" data-note-id={noteId}>
      <div className="lg-head">
        <div className="lg-title-row">
          <span className="lg-title">Local graph</span>
          <span className="lg-counts" data-testid="lg-counts">
            {countsText}
          </span>
        </div>
        <div className="lg-sub-row">
          <span className="lg-sub">
            {nh.counts.neighbours === 0
              ? "this note stands alone"
              : nh.counts.visible > 0
                ? `${nh.counts.visible} ${nh.counts.visible === 1 ? "branch" : "branches"} showing`
                : "expand a neighbour with + to walk outward"}
          </span>
          {expandedCount > 0 && (
            <button type="button" className="lg-collapse-all" data-testid="lg-collapse-all" onClick={collapseAll}>
              Collapse
            </button>
          )}
        </div>
      </div>

      <div className="lg-stage" ref={stageRef} data-testid="lg-stage">
        <canvas ref={canvasRef} className="lg-canvas" data-testid="lg-canvas" aria-hidden="true" />

        {layout.nodes.map((p) => {
          const n = nodeById.get(p.id);
          if (!n || n.kind === "centre") return null;
          const hit = n.kind === "neighbour" ? 28 : 18;
          return (
            <button
              key={n.id}
              type="button"
              className={`lg-hit ${n.kind} ${hoverId === n.id ? "hover" : ""}`}
              style={{ left: p.x, top: p.y, width: hit, height: hit }}
              data-testid={`lg-node-${n.kind}`}
              data-node-id={n.id}
              data-title={n.title}
              aria-label={`Open ${n.title}`}
              onMouseEnter={() => setHoverId(n.id)}
              onMouseLeave={() => setHoverId((h) => (h === n.id ? null : h))}
              onFocus={() => setHoverId(n.id)}
              onBlur={() => setHoverId((h) => (h === n.id ? null : h))}
              onClick={() => openNote(n.id)}
            />
          );
        })}

        <div
          className={`lg-hit centre ${hoverId === nh.centre.id ? "hover" : ""}`}
          style={{ left: layout.centre.x, top: layout.centre.y, width: 40, height: 40 }}
          data-testid="lg-node-centre"
          data-node-id={nh.centre.id}
          data-title={nh.centre.title}
          aria-label={`${nh.centre.title} (current note)`}
          onMouseEnter={() => setHoverId(nh.centre.id)}
          onMouseLeave={() => setHoverId((h) => (h === nh.centre.id ? null : h))}
        />

        {layout.chips.map((chip) => {
          const n = nodeById.get(chip.id);
          if (!n) return null;
          return (
            <button
              key={chip.id}
              type="button"
              className={`lg-chip ${chip.expanded ? "on" : ""}`}
              style={{ left: chip.x, top: chip.y }}
              data-testid="lg-chip"
              data-node-id={chip.id}
              aria-expanded={chip.expanded}
              aria-label={
                chip.expanded
                  ? `Collapse branches of ${n.title}`
                  : `Show ${chip.count} further ${chip.count === 1 ? "note" : "notes"} from ${n.title}`
              }
              onMouseEnter={() => setHoverId(chip.id)}
              onMouseLeave={() => setHoverId((h) => (h === chip.id ? null : h))}
              onClick={() => toggle(chip.id)}
            >
              {chip.expanded ? "−" : `+${chip.count}`}
            </button>
          );
        })}

        {hoveredNode && hoveredPos && (
          <div
            className={`lg-tip ${tipBelow ? "below" : ""}`}
            data-testid="lg-tip"
            style={{
              left: clamp(hoveredPos.x, 88, Math.max(88, layout.width - 88)),
              top: tipBelow ? hoveredPos.y + 20 : hoveredPos.y - 16,
            }}
            role="tooltip"
          >
            <div className="lg-tip-title">{hoveredNode.title}</div>
            <div className="lg-tip-meta">
              <i style={{ ["--core" as string]: hoveredNode.stateColor, ["--ring" as string]: hoveredNode.roleColor }} />
              {hoveredNode.roleLabel} · {hoveredNode.stateLabel}
            </div>
            {hoveredNode.kind === "centre" && (
              <div className="lg-tip-hint">
                Current note · {nh.counts.neighbours} {nh.counts.neighbours === 1 ? "bond" : "bonds"} out
              </div>
            )}
            {hoveredNode.kind === "neighbour" && (
              <>
                {hoveredNode.relationLabels.length > 0 && (
                  <div className="lg-tip-kinds">{hoveredNode.relationLabels.join(" · ")}</div>
                )}
                <div className="lg-tip-hint">
                  Click to open{hoveredNode.furtherCount > 0 ? ` · +${hoveredNode.furtherCount} further` : ""}
                </div>
              </>
            )}
            {hoveredNode.kind === "branch" && (
              <>
                {hoveredNode.relationLabels.length > 0 && (
                  <div className="lg-tip-kinds">{hoveredNode.relationLabels.join(" · ")}</div>
                )}
                <div className="lg-tip-hint">
                  Click to open
                  {hoveredNode.via.length > 0
                    ? ` · via ${hoveredNode.via.map((id) => nodeById.get(id)?.title ?? "").filter(Boolean).join(", ")}`
                    : ""}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {nh.counts.neighbours === 0 ? (
        <div className="lg-empty" data-testid="lg-empty">
          No bonds yet — link a note with [[ or add a relation
        </div>
      ) : (
        <div className="lg-list" data-testid="lg-list">
          {nh.neighbours.map((n) => {
            const kids = nh.branches.filter((b) => b.via.includes(n.id));
            return (
              <div className="lg-group" key={n.id}>
                <div className="lg-row" data-testid="lg-row" data-node-id={n.id} data-title={n.title}>
                  <button type="button" className="lg-row-main" onClick={() => openNote(n.id)} aria-label={`Open ${n.title}`}>
                    <i className="lg-dot" style={{ ["--core" as string]: n.stateColor, ["--ring" as string]: n.roleColor }} />
                    <span className="lg-row-title">{n.title}</span>
                    {n.relationLabels.length > 0 && <span className="lg-row-kind">{n.relationLabels.join(" · ")}</span>}
                  </button>
                  {n.furtherCount > 0 && (
                    <button
                      type="button"
                      className={`lg-toggle ${n.expanded ? "on" : ""}`}
                      data-testid="lg-toggle"
                      data-node-id={n.id}
                      aria-expanded={n.expanded}
                      aria-label={
                        n.expanded
                          ? `Collapse branches of ${n.title}`
                          : `Show ${n.furtherCount} further ${n.furtherCount === 1 ? "note" : "notes"} from ${n.title}`
                      }
                      onClick={() => toggle(n.id)}
                    >
                      {n.expanded ? "−" : `+${n.furtherCount}`}
                    </button>
                  )}
                </div>
                {kids.map((b) => (
                  <div className="lg-row branch" key={`${n.id}:${b.id}`} data-testid="lg-branch-row" data-node-id={b.id} data-title={b.title}>
                    <button type="button" className="lg-row-main" onClick={() => openNote(b.id)} aria-label={`Open ${b.title}`}>
                      <i className="lg-dot" style={{ ["--core" as string]: b.stateColor, ["--ring" as string]: b.roleColor }} />
                      <span className="lg-row-title">{b.title}</span>
                      {b.relationLabels.length > 0 && <span className="lg-row-kind">{b.relationLabels.join(" · ")}</span>}
                    </button>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      <div className="lg-legend" aria-hidden="true">
        {roleKeys.map((r) => (
          <span className="lg-legend-item" key={r}>
            <i style={{ ["--c" as string]: ROLE_COLOR[r] }} />
            {ROLE_LABEL[r]}
          </span>
        ))}
        <span className="lg-legend-hint">ring = role · core = state</span>
      </div>
    </div>
  );
}
