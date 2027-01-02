// Note-side local graph panel — a compact Canvas2D view of the current note's
import "./localgraph.css";
// neighbourhood: centre note, direct neighbours on a ring, and the branches
// coming off each neighbour (second hop, expanded per neighbour). Same visual
// language as the Canopy (additive glow, thin lines, gentle pulse) but kept in
// its own module so it never touches the main graph renderer.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { STATE_COLOR } from "../lib/format";
import { placeFloating } from "../lib/place";
import { bindTrackpadGestures } from "../lib/trackpad";
import type { NoteState } from "../lib/types";
import { useApp } from "../state/store";
import { ConceptLine } from "../components/ConceptLine";
import { ALL_RELATIONS, NEUTRAL_RELATION, displayMeta, relationSentence, type RelationMeta } from "../zettel/relationModel";
import { relationsFromExtra } from "../zettel/states";
import type { Backlink, LinkRef, NoteView } from "../lib/types";
import {
  buildNeighbourhood,
  layoutLocalGraph,
  loadExpanded,
  RELATION_COLOR,
  ROLE_COLOR,
  ROLE_LABEL,
  saveExpanded,
  SOURCE_LINK_COLOR,
  toggleExpanded,
  type LocalGraphEdge,
  type LocalGraphLayout,
  type LocalGraphNode,
  type Neighbourhood,
  seededUnit,
  type NodeRole,
} from "./localGraphModel";
import { identityView, panView, viewPoint, zoomView, type GraphView } from "./localGraphView";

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
  /** Night hex → the live token value for the active theme. */
  byHex: Record<string, string>;
}

const FALLBACK_PALETTE: Palette = {
  ink: "#f1efea",
  dim: "#a6a299",
  faint: "#8c887f",
  panel: "#141416",
  fontSans: '"Archivo", system-ui, sans-serif',
  fontMono: '"JetBrains Mono", ui-monospace, monospace',
  byHex: {},
};

/** Night hex constants map onto the token that carries their hue. */
const ROLE_TOKEN: Record<string, string> = {
  [ROLE_COLOR.source]: "--sky-mark",
  [ROLE_COLOR.concept]: "--accent-mark",
  [ROLE_COLOR.output]: "--green-mark",
  [RELATION_COLOR]: "--amber-mark",
  [SOURCE_LINK_COLOR]: "--teal-mark",
};

const STATE_TOKEN: Record<NoteState, string> = {
  fleeting: "--amber-mark",
  literature: "--sky-mark",
  developing: "--violet-mark",
  permanent: "--green-mark",
  evergreen: "--accent-mark",
  archived: "--dim",
};

const ROLE_VAR: Record<NodeRole, string> = {
  source: "var(--sky-mark)",
  concept: "var(--accent-mark)",
  output: "var(--green-mark)",
};

function tokenOfHue(hue: string): string | null {
  const m = /^var\((--[\w-]+)\)$/.exec(hue.trim());
  return m ? m[1] : null;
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
  const byHex: Record<string, string> = {};
  const bind = (hex: string, token: string | null) => {
    if (token) byHex[hex.toLowerCase()] = pick(token, hex);
  };
  for (const [hex, token] of Object.entries(ROLE_TOKEN)) bind(hex, token);
  for (const [state, hex] of Object.entries(STATE_COLOR) as Array<[NoteState, string]>) bind(hex, STATE_TOKEN[state]);
  for (const rel of ALL_RELATIONS) bind(rel.hex, tokenOfHue(rel.hue));
  return {
    ink: pick("--ink", FALLBACK_PALETTE.ink),
    dim: pick("--dim", FALLBACK_PALETTE.dim),
    faint: pick("--faint", FALLBACK_PALETTE.faint),
    panel: pick("--panel-solid", FALLBACK_PALETTE.panel),
    fontSans: pick("--font-sans", FALLBACK_PALETTE.fontSans),
    fontMono: pick("--font-mono", FALLBACK_PALETTE.fontMono),
    byHex,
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
  /** 0..1 grow-in of the tree on load (W54); 1 when settled or reduced. */
  grow: number;
  /** W102 pan/zoom view (identity = fit to the panel). */
  view: GraphView;
}

interface Curve {
  e: LocalGraphEdge;
  p0: Point;
  c1: Point;
  c2: Point;
  p1: Point;
  w0: number;
  w1: number;
  color: string;
  alpha: number;
  phase: number;
  hot: boolean;
  /** the tip's tangent angle — used to orient a leaf when the node is an output */
  tipAngle: number;
  /** W67 — the relation this limb reads as (null for branches). */
  meta: RelationMeta | null;
  /** W67 — a forward relation ends in an arrowhead at its target. */
  directed: boolean;
}

interface Point {
  x: number;
  y: number;
}

function cubicAt(p0: Point, c1: Point, c2: Point, p1: Point, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * c1.x + c * c2.x + d * p1.x, y: a * p0.y + b * c1.y + c * c2.y + d * p1.y };
}

function cubicTangent(p0: Point, c1: Point, c2: Point, p1: Point, t: number): Point {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  return {
    x: a * (c1.x - p0.x) + b * (c2.x - c1.x) + c * (p1.x - c2.x),
    y: a * (c1.y - p0.y) + b * (c2.y - c1.y) + c * (p1.y - c2.y),
  };
}

/** Fill a tapered ribbon along the cubic from t=0..tEnd: thick at the trunk
 *  side, hairline at the tip — the branch reads as a limb, not a wire. */
function taperedStroke(
  ctx: CanvasRenderingContext2D,
  p0: Point,
  c1: Point,
  c2: Point,
  p1: Point,
  w0: number,
  w1: number,
  tEnd: number,
): void {
  const steps = 22;
  const left: Point[] = [];
  const right: Point[] = [];
  const n = Math.max(1, Math.round(steps * tEnd));
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * tEnd;
    const p = cubicAt(p0, c1, c2, p1, t);
    const tg = cubicTangent(p0, c1, c2, p1, t);
    const len = Math.hypot(tg.x, tg.y) || 1;
    const nx = -tg.y / len;
    const ny = tg.x / len;
    const w = (w0 + (w1 - w0) * Math.pow(t, 0.8)) / 2;
    left.push({ x: p.x + nx * w, y: p.y + ny * w });
    right.push({ x: p.x - nx * w, y: p.y - ny * w });
  }
  ctx.beginPath();
  ctx.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < left.length; i++) ctx.lineTo(left[i].x, left[i].y);
  for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
  ctx.closePath();
  ctx.fill();
}

/** The trunk stem: a short taper root under the centre node (wider at the
 *  base, merging into the trunk ring at the top). */
function trunkStem(ctx: CanvasRenderingContext2D, c: Point, color: string, alpha: number): void {
  ctx.save();
  ctx.fillStyle = rgba(color, alpha);
  const top = 11;
  const bot = 24;
  ctx.beginPath();
  ctx.moveTo(c.x - 0.7, c.y + top);
  ctx.quadraticCurveTo(c.x - 1.3, c.y + bot - 5, c.x - 1.9, c.y + bot);
  ctx.lineTo(c.x + 1.9, c.y + bot);
  ctx.quadraticCurveTo(c.x + 1.3, c.y + bot - 5, c.x + 0.7, c.y + top);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** A leaf at the tip of an output branch: pointed lens along the tangent,
 *  vein in the state colour — outputs read as leaves, not dots. */
function leafTip(ctx: CanvasRenderingContext2D, p: Point, angle: number, fill: string, vein: string, hot: boolean): void {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(angle);
  const len = hot ? 9 : 8;
  ctx.beginPath();
  ctx.moveTo(-len, 0);
  ctx.quadraticCurveTo(0, -5.4, len, 0);
  ctx.quadraticCurveTo(0, 5.4, -len, 0);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = vein;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-len + 2, 0);
  ctx.lineTo(len - 1.5, 0);
  ctx.strokeStyle = vein;
  ctx.lineWidth = 0.9;
  ctx.stroke();
  ctx.restore();
}

function drawFrame(ctx: CanvasRenderingContext2D, st: DrawState, pal: Palette, now: number): void {
  const { layout, nh, nodeById, hoverId, width: W, height: H, reduced, grow, view } = st;
  const day = document.documentElement.dataset.theme === "day";
  const dayCol = (hex: string, _day?: boolean) => pal.byHex[hex.toLowerCase()] ?? hex;
  const c = layout.centre;
  const pos = layout.positions;
  const isHover = (id: string) => hoverId === id;
  const g = Math.max(0, Math.min(1, grow));

  ctx.clearRect(0, 0, W, H);
  // W102: the view transform — pan and pinch-zoom move the whole drawing.
  ctx.save();
  ctx.translate(view.x, view.y);
  ctx.scale(view.k, view.k);

  // Which branch path is hovered (W54): the chain from the centre to the
  // hovered node — those edges and nodes light up, the rest ease back.
  const chainEdges = new Set<string>();
  const chainNodes = new Set<string>();
  if (hoverId) {
    chainNodes.add(hoverId);
    const h = nodeById.get(hoverId);
    if (h && h.kind === "branch") {
      const parent = h.via[0];
      if (parent) {
        chainNodes.add(parent);
        chainEdges.add(`${nh.centre.id}|${parent}`);
        chainEdges.add(`${parent}|${hoverId}`);
      }
    } else if (h && h.kind === "neighbour") {
      chainEdges.add(`${nh.centre.id}|${hoverId}`);
    } else if (h && h.kind === "centre") {
      for (const n of nh.neighbours) chainNodes.add(n.id);
    }
  }
  const dimFactor = (hot: boolean, base: number) => (hoverId && !hot ? base * 0.3 : base);

  // Soft wash behind the centre note.
  {
    const col = dayCol(nh.centre.roleColor, day);
    const R = Math.min(W, H) * 0.46;
    const gr = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, R);
    gr.addColorStop(0, rgba(col, (day ? 0.08 : 0.17) * g));
    gr.addColorStop(0.55, rgba(col, (day ? 0.03 : 0.06) * g));
    gr.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = gr;
    ctx.beginPath();
    ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
    ctx.fill();
  }

  // The trunk stem under the centre node — the current note is the trunk.
  if (g > 0.05) trunkStem(ctx, c, dayCol(nh.centre.roleColor, day), (day ? 0.32 : 0.5) * Math.min(1, g * 1.4));

  // Curves — organic cubic branches with seeded bend, a tapered limb.
  const pairTotal = new Map<string, number>();
  for (const e of nh.edges) {
    if (e.kind === "branch") continue;
    const k = [e.from, e.to].sort().join("|");
    pairTotal.set(k, (pairTotal.get(k) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();
  const curves: Curve[] = [];
  let edgeIndex = 0;

  for (const e of nh.edges) {
    const a = pos[e.from];
    const b = pos[e.to];
    const fromNode = nodeById.get(e.from);
    const toNode = nodeById.get(e.to);
    if (!a || !b || !fromNode || !toNode) continue;
    let color: string;
    const meta: RelationMeta | null =
      e.kind === "relation" || e.kind === "link" || e.kind === "backlink" ? displayMeta(e.label) : null;
    if (meta) color = dayCol(meta.hex, day);
    else if (e.kind === "source") color = dayCol(SOURCE_LINK_COLOR, day);
    else if (e.kind === "branch") color = dayCol(toNode.roleColor, day);
    else color = dayCol((e.from === nh.centre.id ? toNode : fromNode).roleColor, day);

    const p0: Point = { x: a.x, y: a.y };
    const p1: Point = { x: b.x, y: b.y };
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    // seeded bend: each branch bows to its own side by its own amount
    const seed = seededUnit(`${e.from}|${e.to}|${e.kind}|b`);
    const bend = (seed - 0.5) * 2 * len * (e.kind === "branch" ? 0.28 : 0.21);
    let c1: Point = { x: p0.x + ux * len * 0.33 + nx * bend, y: p0.y + uy * len * 0.33 + ny * bend };
    let c2: Point = { x: p0.x + ux * len * 0.67 + nx * bend * 0.55, y: p0.y + uy * len * 0.67 + ny * bend * 0.55 };

    if (e.kind !== "branch") {
      const pairKey = [e.from, e.to].sort().join("|");
      const total = pairTotal.get(pairKey) ?? 1;
      const idx = pairSeen.get(pairKey) ?? 0;
      pairSeen.set(pairKey, idx + 1);
      if (total > 1) {
        // parallel bonds fan apart like twin branches
        const off = (idx - (total - 1) / 2) * 18;
        c1 = { x: c1.x + nx * off, y: c1.y + ny * off };
        c2 = { x: c2.x + nx * off, y: c2.y + ny * off };
      }
    }

    const key = `${e.from}|${e.to}`;
    const hot = chainEdges.has(key);
    const alpha = dimFactor(
      hot,
      day
        ? e.kind === "relation" || e.kind === "source"
          ? 0.6
          : e.kind === "branch"
            ? 0.42
            : 0.48
        : e.kind === "relation" || e.kind === "source"
          ? 0.56
          : e.kind === "branch"
            ? 0.36
            : 0.42,
    );
    const w0 = e.kind === "branch" ? 1.5 : e.kind === "relation" ? 2.5 : 2.2;
    const w1 = e.kind === "branch" ? 0.5 : e.kind === "relation" ? 1 : 0.85;
    const tg = cubicTangent(p0, c1, c2, p1, 1);
    curves.push({
      e,
      p0,
      c1,
      c2,
      p1,
      w0: w0 + (hot ? 0.5 : 0),
      w1: w1 + (hot ? 0.25 : 0),
      color,
      alpha,
      phase: edgeIndex * 0.137,
      hot,
      tipAngle: Math.atan2(tg.y, tg.x),
      meta,
      directed: !!meta && meta.direction === "forward",
    });
    edgeIndex++;
  }

  // Draw the limbs with the grow-in: each branch unfurls slightly after the
  // one before, so the tree opens like a tree.
  const totalEdges = Math.max(1, curves.length);
  curves.forEach((cv, i) => {
    const delay = (i / totalEdges) * 0.25;
    const tEnd = Math.max(0, Math.min(1, (g - delay) / 0.75));
    if (tEnd <= 0) return;
    ctx.fillStyle = rgba(cv.color, cv.alpha * Math.min(1, tEnd * 3));
    if (cv.e.kind === "source") {
      // source links keep their dashed kind: a thin dashed limb
      ctx.save();
      ctx.strokeStyle = rgba(cv.color, cv.alpha);
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cv.p0.x, cv.p0.y);
      ctx.bezierCurveTo(cv.c1.x, cv.c1.y, cv.c2.x, cv.c2.y, cv.p1.x, cv.p1.y);
      ctx.stroke();
      ctx.restore();
    } else {
      taperedStroke(ctx, cv.p0, cv.c1, cv.c2, cv.p1, cv.w0, cv.w1, tEnd);
    }
    if (cv.directed && tEnd >= 0.999) {
      const ang = cv.tipAngle;
      const L = 7.5;
      ctx.fillStyle = rgba(cv.color, cv.alpha);
      ctx.beginPath();
      ctx.moveTo(cv.p1.x, cv.p1.y);
      ctx.lineTo(cv.p1.x - Math.cos(ang - 0.42) * L, cv.p1.y - Math.sin(ang - 0.42) * L);
      ctx.lineTo(cv.p1.x - Math.cos(ang + 0.42) * L, cv.p1.y - Math.sin(ang + 0.42) * L);
      ctx.closePath();
      ctx.fill();
    }
  });

  // W67 — each limb wears its relation's glyph at the middle, so the type is
  // readable at a glance (hue + glyph), never a bare line.
  if (g >= 0.9) {
    ctx.globalCompositeOperation = "source-over";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `600 10px ${pal.fontMono}`;
    for (const cv of curves) {
      if (!cv.meta) continue;
      const mid = cubicAt(cv.p0, cv.c1, cv.c2, cv.p1, 0.5);
      const a = ctx.globalAlpha;
      ctx.globalAlpha = (hoverId && !cv.hot ? 0.35 : 0.92) * a;
      ctx.beginPath();
      ctx.arc(mid.x, mid.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = pal.panel;
      ctx.fill();
      ctx.strokeStyle = rgba(cv.color, 0.7);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = cv.color;
      ctx.fillText(cv.meta.glyph, mid.x, mid.y + 0.5);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = "start";
  }

  // Travelling pulses along the bonds (2600 ms, two per limb, direction-aware).
  if (!reduced && g >= 1) {
    ctx.globalCompositeOperation = day ? "source-over" : "lighter";
    curves.forEach((cv) => {
      const t0 = (((now / 2600 + cv.phase) % 1) + 1) % 1;
      for (let p = 0; p < 2; p++) {
        let u = (t0 + p * 0.5) % 1;
        if (cv.e.direction === "in") u = 1 - u;
        const x = cubicAt(cv.p0, cv.c1, cv.c2, cv.p1, u).x;
        const y = cubicAt(cv.p0, cv.c1, cv.c2, cv.p1, u).y;
        const R = cv.e.kind === "branch" ? 6 : 9;
        ctx.globalAlpha = (day ? 0.45 : 0.72) * (hoverId && !cv.hot ? 0.35 : 1);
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
  const nodeAlpha = (id: string) => {
    const delay = 0.35 + 0.25 * (seededUnit(`${id}:g`) % 1);
    return clamp((g - delay) / 0.35, 0, 1);
  };
  for (const n of nh.branches) {
    const p = pos[n.id];
    if (!p) continue;
    const na = nodeAlpha(n.id);
    if (na <= 0) continue;
    const hov = isHover(n.id) || chainNodes.has(n.id);
    const dim = hoverId && !chainNodes.has(n.id) ? 0.35 : 1;
    glow(p.x, p.y, hov ? 26 : 18, dayCol(n.roleColor, day), (day ? 0.16 : 0.26) * na * dim + (hov ? 0.16 : 0));
    glow(p.x, p.y, 9, dayCol(n.stateColor, day), (day ? 0.12 : 0.2) * na * dim);
  }
  for (const n of nh.neighbours) {
    const p = pos[n.id];
    if (!p) continue;
    const na = nodeAlpha(n.id);
    if (na <= 0) continue;
    const hov = isHover(n.id) || chainNodes.has(n.id);
    const dim = hoverId && !chainNodes.has(n.id) ? 0.35 : 1;
    glow(p.x, p.y, hov ? 42 : 30, dayCol(n.roleColor, day), (day ? 0.22 : 0.34) * na * dim + (hov ? 0.2 : 0));
    glow(p.x, p.y, 12, dayCol(n.stateColor, day), (day ? 0.14 : 0.26) * na * dim);
  }
  {
    const hov = isHover(nh.centre.id);
    glow(c.x, c.y, hov ? 54 : 46, dayCol(nh.centre.roleColor, day), (day ? 0.28 : 0.44) * Math.min(1, g * 1.4));
    glow(c.x, c.y, 16, dayCol(nh.centre.stateColor, day), (day ? 0.2 : 0.36) * Math.min(1, g * 1.4));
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
  a: for (const n of nh.branches) {
    const p = pos[n.id];
    if (!p) continue;
    const na = nodeAlpha(n.id);
    if (na <= 0) continue;
    const stateCol = dayCol(n.stateColor, day);
    const roleCol = dayCol(n.roleColor, day);
    const hov = isHover(n.id) || chainNodes.has(n.id);
    ctx.globalAlpha = na * (hoverId && !chainNodes.has(n.id) ? 0.35 : 1);
    if (n.role === "output") {
      const cv = curves.find((cc) => cc.p1.x === p.x && cc.p1.y === p.y);
      leafTip(ctx, p, cv ? cv.tipAngle : p.angle, rgba(roleCol, 0.82), stateCol, hov);
      ctx.globalAlpha = 1;
      continue a;
    }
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
      ctx.strokeStyle = pal.ink;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8.2, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.globalAlpha = 1;
  for (const n of nh.neighbours) {
    const p = pos[n.id];
    if (!p) continue;
    const na = nodeAlpha(n.id);
    if (na <= 0) continue;
    const stateCol = dayCol(n.stateColor, day);
    const roleCol = dayCol(n.roleColor, day);
    const hov = isHover(n.id) || chainNodes.has(n.id);
    ctx.globalAlpha = na * (hoverId && !chainNodes.has(n.id) ? 0.35 : 1);
    if (n.role === "output") {
      const cv = curves.find((cc) => cc.p1.x === p.x && cc.p1.y === p.y);
      leafTip(ctx, p, cv ? cv.tipAngle : p.angle, rgba(roleCol, 0.82), stateCol, hov);
      ctx.globalAlpha = 1;
      continue;
    }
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
      ctx.strokeStyle = pal.ink;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 11.6, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.globalAlpha = 1;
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
    ctx.strokeStyle = rgba(pal.ink, 0.22);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 17, 0, Math.PI * 2);
    ctx.stroke();
    if (isHover(nh.centre.id)) {
      ctx.strokeStyle = pal.ink;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 20.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Labels — centre title + short neighbour titles (full titles on hover).
  // Labels that would collide with a node or an earlier label are skipped:
  // the list below the canvas and the hover tooltip still name every node.
  if (g > 0.6) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, (g - 0.6) / 0.4);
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
      const ly = c.y + 27;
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
    ctx.restore();
  }
  ctx.restore();
}

export function LocalGraph({ noteId, meta, links, backlinks, body }: LocalGraphProps) {
  const app = useApp();
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(noteId));
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [view, setView] = useState<GraphView>(() => identityView());
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [themeTick, setThemeTick] = useState(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<Palette>(FALLBACK_PALETTE);

  useEffect(() => {
    setExpanded(loadExpanded(noteId));
    setHoverId(null);
    setView(identityView());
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

  // W102: trackpad gestures — two-finger scroll pans, pinch zooms around the
  // pointer (same shared binder as the Canopy and the Board).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    return bindTrackpadGestures(el, {
      pan: (dx, dy) => setView((v) => panView(v, dx, dy)),
      zoom: (factor, x, y) => setView((v) => zoomView(v, factor, x, y)),
    });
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

  const sentencesFor = (n: LocalGraphNode): string[] => {
    const out: string[] = [];
    for (const e of nh.edges) {
      if (e.kind === "branch" || e.kind === "source") continue;
      const touches = (e.from === nh.centre.id && e.to === n.id) || (e.to === nh.centre.id && e.from === n.id);
      if (!touches) continue;
      const meta = displayMeta(e.label);
      const incoming = e.to === nh.centre.id;
      const line = relationSentence(meta, nh.centre.title, n.title, incoming);
      if (!out.includes(line)) out.push(line);
    }
    if (out.length === 0 && (n.kinds.includes("link") || n.kinds.includes("backlink"))) {
      out.push(relationSentence(NEUTRAL_RELATION, nh.centre.title, n.title, n.kinds.includes("backlink")));
    }
    return out;
  };
  const active = app.activeTab?.kind === "note" && app.activeTab.noteId === noteId;

  // W54 grow-in: the tree opens once per neighbourhood/size change (ease-out
  // cubic, 900 ms), then settles. Reduced motion paints the finished tree.
  const growKey = `${noteId}|${layout.nodes.length}|${nh.edges.length}|${size.w}x${size.h}`;
  const growKeyRef = useRef("");
  const growStartRef = useRef(0);
  if (growKeyRef.current !== growKey) {
    growKeyRef.current = growKey;
    growStartRef.current = typeof performance !== "undefined" ? performance.now() : 0;
  }
  const growNow = (now: number): number => {
    if (reduced) return 1;
    const t = clamp((now - growStartRef.current) / 900, 0, 1);
    return 1 - Math.pow(1 - t, 3);
  };

  const stateRef = useRef<DrawState>({
    layout,
    nh,
    nodeById,
    hoverId,
    width: size.w,
    height: size.h,
    reduced,
    grow: 1,
    view,
  });
  stateRef.current = { layout, nh, nodeById, hoverId, width: size.w, height: size.h, reduced, grow: stateRef.current.grow, view };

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
    const now = performance.now();
    st.grow = growNow(now);
    drawFrame(ctx, st, paletteRef.current, now);
  }, []);

  useEffect(() => {
    if (!active || reduced || size.w < 10 || size.h < 10) return;
    // W100 — the grow-in is the only motion here; park the loop once it has
    // settled (the layout effect above repaints for hover, resize and theme).
    if (performance.now() - growStartRef.current >= 900) return;
    let raf = 0;
    const loop = () => {
      draw();
      if (performance.now() - growStartRef.current < 900) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active, reduced, size.w, size.h, draw, growKey]);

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
  const hoveredWorld = hoverId ? layout.positions[hoverId] ?? null : null;
  const hoveredPos = hoveredWorld ? viewPoint(view, hoveredWorld) : null;
  const tipRef = useRef<HTMLDivElement | null>(null);
  const [tipPos, setTipPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!hoveredNode || !hoveredPos) {
      setTipPos((prev) => (prev ? null : prev));
      return;
    }
    const el = tipRef.current;
    const w = el?.offsetWidth || 196;
    const h = el?.offsetHeight || 92;
    const r = hoveredNode.kind === "neighbour" ? 14 : 12;
    const p = placeFloating(
      { left: hoveredPos.x - r, right: hoveredPos.x + r, top: hoveredPos.y - r, bottom: hoveredPos.y + r },
      { width: w, height: h },
      { prefer: ["right", "left", "bottom", "top"], gap: 10, pad: 6, viewport: { width: layout.width, height: layout.height } },
    );
    setTipPos((prev) => (prev && prev.left === p.left && prev.top === p.top ? prev : { left: p.left, top: p.top }));
  }, [hoveredNode, hoveredPos, layout.width, layout.height]);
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
              ? "this stream stands alone"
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
        <div className="lg-concept">
          <ConceptLine noteId={noteId} />
        </div>
      </div>

      <div
        className="lg-stage"
        ref={stageRef}
        data-testid="lg-stage"
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          setView(identityView());
        }}
      >
        <canvas ref={canvasRef} className="lg-canvas" data-testid="lg-canvas" aria-hidden="true" />

        {layout.nodes.map((pw) => {
          const n = nodeById.get(pw.id);
          if (!n || n.kind === "centre") return null;
          const hit = n.kind === "neighbour" ? 28 : 18;
          const p = viewPoint(view, pw);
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
          style={{
            left: viewPoint(view, layout.centre).x,
            top: viewPoint(view, layout.centre).y,
            width: 40,
            height: 40,
          }}
          data-testid="lg-node-centre"
          data-node-id={nh.centre.id}
          data-title={nh.centre.title}
          aria-label={`${nh.centre.title} (current stream)`}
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
              style={{ left: viewPoint(view, chip).x, top: viewPoint(view, chip).y }}
              data-testid="lg-chip"
              data-node-id={chip.id}
              aria-expanded={chip.expanded}
              aria-label={
                chip.expanded
                  ? `Collapse branches of ${n.title}`
                  : `Show ${chip.count} further ${chip.count === 1 ? "stream" : "streams"} from ${n.title}`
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
            ref={tipRef}
            className="lg-tip"
            data-testid="lg-tip"
            style={tipPos ? { left: tipPos.left, top: tipPos.top } : undefined}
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
                {sentencesFor(hoveredNode).length > 0 && (
                  <div className="lg-tip-kinds lg-tip-sentence" data-testid="lg-tip-sentence">
                    {sentencesFor(hoveredNode).slice(0, 3).map((line) => (
                      <div key={line}>{line}</div>
                    ))}
                  </div>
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
                    {(n.relationLabels.length > 0 || n.kinds.includes("link") || n.kinds.includes("backlink")) && (
                      <span className="lg-row-kind">
                        {(n.relationLabels.length > 0 ? n.relationLabels : ["related"])
                          .map((l) => displayMeta(l).glyph + " " + displayMeta(l).verb)
                          .join(" · ")}
                      </span>
                    )}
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
                          : `Show ${n.furtherCount} further ${n.furtherCount === 1 ? "stream" : "streams"} from ${n.title}`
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
                      {b.relationLabels.length > 0 && (
                        <span className="lg-row-kind">
                          {b.relationLabels.map((l) => displayMeta(l).glyph + " " + displayMeta(l).verb).join(" · ")}
                        </span>
                      )}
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
            <i style={{ ["--c" as string]: ROLE_VAR[r] }} />
            {ROLE_LABEL[r]}
          </span>
        ))}
        <span className="lg-legend-hint">ring = role · core = state</span>
      </div>
    </div>
  );
}
