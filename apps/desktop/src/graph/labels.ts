// ZettelFlow graph overlay — ported from the plugin's `drawOverlay` / `B2e` /
// `H2e` / `$2e` / `ckt` / `jSt` (main.js, ZettelFlow 3.8.5).
//
// Drawn on a 2D canvas above the graph: role glyphs (root ring / fruit diamond),
// hover/marked rings, 900 ms appearing rings, rounded node-label pills (up to
// 34, collision-rejected) and uppercase region labels in the community colour.
// Aswattha's optional fresh-note rings use ZF's mini-graph breathing ring
// (3 + u·7 px, alpha .5·(1-u)).

import { paletteColour, rgbaCss, type ZfTheme } from "./color";
import { displayMeta } from "../zettel/relationModel";
import { projectPoint, type Cam3 } from "./camera";
import type { Bounds, ZfScene } from "./layout";
import type { Nebulae, PaintBuffers } from "./paint";

const LABEL_H = 19;
const LABEL_PAD = 12;
const EDGE_MARGIN = 4;
const LABEL_FONT_PX = 12;
const REGION_FONT_PX = 11.5;
const MAX_LABEL_CHARS = 34;

const DENSITY = {
  few: { answer: 7, rest: 6 },
  more: { answer: 16, rest: 14 },
} as const;

export type LabelDensity = "few" | "more" | "off";

export interface OverlayFrame {
  width: number;
  height: number;
  dpr: number;
  theme: ZfTheme;
  camera: Cam3;
  matrix: Float32Array;
  scene: ZfScene | null;
  positions: Float32Array;
  paint: PaintBuffers;
  bounds: Bounds | null;
  nebulae: Nebulae;
  hover: number | null;
  marked: Set<number>;
  ranked: number[];
  hubs: number[];
  density: LabelDensity;
  appearing: Map<number, number>;
  time: number;
  reduced: boolean;
  fontFamily: string;
  fresh: { i: number; seed: number }[];
  rings: boolean;
  now: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PlacedLabel extends Rect {
  index: number;
  text: string;
  strong: boolean;
}

function truncateLabel(s: string): string {
  return s.length > MAX_LABEL_CHARS ? `${s.slice(0, MAX_LABEL_CHARS - 1)}…` : s;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function labelOrder(args: {
  hover: number | null;
  marked: Set<number>;
  ranked: number[] | null;
  hubs: number[];
  extra: number[];
  density: "few" | "more";
}): { index: number; strong: boolean }[] {
  const out: { index: number; strong: boolean }[] = [];
  const seen = new Set<number>();
  const add = (index: number, strong: boolean) => {
    if (seen.has(index)) return;
    seen.add(index);
    out.push({ index, strong });
  };
  if (args.hover !== null) add(args.hover, true);
  for (const i of args.marked) add(i, true);
  const table = DENSITY[args.density];
  const rest = args.ranked ? args.ranked.slice(0, table.answer) : args.hubs.slice(0, table.rest);
  for (const i of rest) add(i, false);
  for (const i of args.extra) add(i, false);
  return out;
}

export class LabelRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private DPR = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
  }

  resize(W: number, H: number, DPR: number): void {
    this.DPR = DPR;
    const w = Math.max(1, Math.round(W * DPR));
    const h = Math.max(1, Math.round(H * DPR));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  draw(f: OverlayFrame): void {
    const ctx = this.ctx;
    const { width: W, height: H, theme, camera, matrix, scene, positions, paint } = f;
    ctx.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!scene) return;

    const projectNode = (i: number): { x: number; y: number; r: number } | null => {
      if (paint.nodeColor[i * 4 + 3] <= 0.004) return null;
      const p = projectPoint(matrix, camera, positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], W, H);
      if (!p) return null;
      const scale = camera.flat
        ? Math.min(1.5, Math.max(0.55, p.scale * 1.05))
        : Math.min(1.7, Math.max(0.45, p.scale * 1.15));
      return { x: p.x, y: p.y, r: paint.nodeSize[i] * scale };
    };

    // Role glyphs: roots (sources) wear a ring, fruit (outputs) a diamond.
    if (scene.role) {
      ctx.lineWidth = 1.4;
      for (let i = 0; i < scene.n; i++) {
        const r = scene.role[i];
        if (r === 0) continue;
        const a = paint.nodeColor[i * 4 + 3];
        if (a <= 0.02) continue;
        const p = projectNode(i);
        if (!p) continue;
        ctx.strokeStyle = rgbaCss(theme.role[r], 0.9 * a);
        ctx.beginPath();
        if (r === 1) {
          ctx.arc(p.x, p.y, p.r + 4, 0, Math.PI * 2);
        } else {
          const d = p.r + 4.5;
          ctx.moveTo(p.x, p.y - d);
          ctx.lineTo(p.x + d, p.y);
          ctx.lineTo(p.x, p.y + d);
          ctx.lineTo(p.x - d, p.y);
          ctx.closePath();
        }
        ctx.stroke();
      }
      ctx.lineWidth = 1.5;
    }

    // Hover + marked rings.
    const ringed = new Set(f.marked);
    if (f.hover !== null) ringed.add(f.hover);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = rgbaCss(theme.text, 0.85);
    for (const i of ringed) {
      const p = projectNode(i);
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + 5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Appearing rings (900 ms) from the time scrubber.
    for (const [i, t0] of f.appearing) {
      const v = (f.now - t0) / 900;
      const p = projectNode(i);
      if (v >= 1 || !p) {
        f.appearing.delete(i);
        continue;
      }
      const col = paletteColour(theme, scene.community[i]);
      ctx.strokeStyle = rgbaCss(col, 0.7 * (1 - v));
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + v * 16, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Optional fresh-note breathing rings (ZF mini graph's fresh halo).
    if (f.rings && !f.reduced) {
      for (const fr of f.fresh) {
        const p = projectNode(fr.i);
        if (!p) continue;
        const u = 0.5 + 0.5 * Math.sin((f.now / 1000) * 2 + fr.seed * Math.PI * 2);
        const col = paletteColour(theme, scene.community[fr.i]);
        ctx.strokeStyle = rgbaCss(col, 0.5 * (1 - u));
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.5, 3 + u * 7), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.lineWidth = 1.5;
    }

    // W67 — the hovered note's edges wear their relation's glyph and hue at the
    // midpoint, so a line is never read without its meaning.
    if (f.hover !== null) {
      const hovered = f.hover;
      const seenLabel = new Set<string>();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let v = 0; v < scene.edges.length / 2; v++) {
        const ia = scene.edges[v * 2];
        const ib = scene.edges[v * 2 + 1];
        if (ia !== hovered && ib !== hovered) continue;
        const alpha = paint.edgeColor[v * 4 + 3];
        if (alpha < 0.02) continue;
        const pa = projectNode(ia);
        const pb = projectNode(ib);
        if (!pa || !pb) continue;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const len = Math.hypot(dx, dy);
        if (len < 34) continue;
        const mx = (pa.x + pb.x) / 2;
        const my = (pa.y + pb.y) / 2;
        const key = `${Math.round(mx / 10)}:${Math.round(my / 10)}`;
        if (seenLabel.has(key)) continue;
        seenLabel.add(key);
        const meta = displayMeta(scene.edgeType[v]);
        const r = 8.5;
        const col: [number, number, number, number] = [
          paint.edgeColor[v * 4],
          paint.edgeColor[v * 4 + 1],
          paint.edgeColor[v * 4 + 2],
          1,
        ];
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(mx, my, r, 0, Math.PI * 2);
        ctx.fillStyle = f.theme.dark ? "rgba(11,11,12,0.9)" : "rgba(255,253,248,0.94)";
        ctx.fill();
        ctx.strokeStyle = rgbaCss(col, 0.75);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.font = `600 11px ${f.fontFamily}`;
        ctx.fillStyle = rgbaCss(col, 0.98);
        ctx.fillText(meta.glyph, mx, my + 0.5);
      }
      ctx.textAlign = "start";
    }

    if (f.density === "off") return;

    const focusOrLit = f.ranked.length > 0;

    // Node labels: rounded pills.
    ctx.font = `500 ${LABEL_FONT_PX}px ${f.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "start";
    const placed: PlacedLabel[] = [];
    const extra: number[] = [];
    if (scene.tree && scene.role) {
      const roles: number[] = [];
      for (let i = 0; i < scene.n; i++) if (scene.role[i] !== 0) roles.push(i);
      roles.sort((a, b) => scene.degree[b] - scene.degree[a] || a - b);
      for (const i of roles.slice(0, 12)) extra.push(i);
    }
    const order = labelOrder({
      hover: f.hover,
      marked: f.marked,
      ranked: focusOrLit ? f.ranked : null,
      hubs: f.hubs,
      extra,
      density: f.density,
    });
    for (const item of order) {
      const p = projectNode(item.index);
      if (!p) continue;
      const text = truncateLabel(scene.names[item.index] ?? "");
      if (!text) continue;
      const w = ctx.measureText(text).width + LABEL_PAD;
      // Tree layout: labels sit to the right of the node (the trunk is a
      // vertical spine, so stacked-above labels would collide with it); ZF's
      // above-the-node pill is kept for the force cloud.
      let x: number;
      let y: number;
      if (scene.tree) {
        x = p.x + p.r + 8;
        if (x + w > W - EDGE_MARGIN) x = p.x - p.r - 8 - w;
        y = p.y - LABEL_H / 2;
      } else {
        x = p.x - w / 2;
        y = p.y - p.r - 16;
      }
      if (
        x < EDGE_MARGIN ||
        x + w > W - EDGE_MARGIN ||
        y < EDGE_MARGIN ||
        y + LABEL_H > H - EDGE_MARGIN ||
        placed.some((q) => x < q.x + q.w && x + w > q.x && y < q.y + q.h && y + LABEL_H > q.y)
      ) {
        continue;
      }
      placed.push({ index: item.index, text, x, y, w, h: LABEL_H, strong: item.strong });
    }
    for (const q of placed) {
      ctx.fillStyle = rgbaCss(theme.bg, q.strong ? 0.95 : 0.74);
      roundRect(ctx, q.x, q.y, q.w, q.h, 9);
      ctx.fill();
      ctx.fillStyle = rgbaCss(q.strong ? theme.text : theme.muted, 1);
      ctx.fillText(q.text, q.x + 6, q.y + q.h / 2 + 0.5);
    }

    // Region labels: uppercase, community colour, only when nothing is lit.
    const bounds = f.bounds;
    if (bounds && !focusOrLit) {
      ctx.font = `600 ${REGION_FONT_PX}px ${f.fontFamily}`;
      const maxSpan = Math.min(W, H) * 0.3;
      const regions: { index: number; text: string; x: number; y: number; w: number; h: number }[] = [];
      for (let slot = 0; slot < scene.communities.length; slot++) {
        if (!(f.nebulae.radius[slot] > 0)) continue;
        const cx0 = bounds.cx[slot * 3];
        const cz0 = bounds.cx[slot * 3 + 2];
        let cx = cx0;
        let cy = bounds.cx[slot * 3 + 1];
        let cz = cz0;
        if (scene.tree) {
          if (camera.flat) {
            const len = Math.hypot(cx0, cz0) || 1;
            cx = cx0 + (cx0 / len) * bounds.spread[slot] * 1.7;
            cz = cz0 + (cz0 / len) * bounds.spread[slot] * 1.7;
          } else {
            cy -= bounds.spread[slot] * 1.6;
          }
        } else {
          cy += camera.flat ? 0 : bounds.spread[slot] * 1.6;
          cz -= camera.flat ? bounds.spread[slot] * 1.7 : 0;
        }
        const p = projectPoint(matrix, camera, cx, cy, cz, W, H);
        if (!p) continue;
        if (bounds.spread[slot] * p.scale > maxSpan) continue;
        const text = (scene.communities[slot].name ?? "").toUpperCase();
        if (!text) continue;
        const w = ctx.measureText(text).width + 8;
        const h = 16;
        const x = p.x - w / 2;
        const y = p.y - 8;
        if (
          x < 2 ||
          x + w > W - 2 ||
          y < 2 ||
          y + h > H - 2 ||
          placed.some((q) => x < q.x + q.w && x + w > q.x && y < q.y + q.h && y + h > q.y) ||
          regions.some((q) => x < q.x + q.w && x + w > q.x && y < q.y + q.h && y + h > q.y)
        ) {
          continue;
        }
        regions.push({ index: slot, text, x, y, w, h });
      }
      ctx.textAlign = "center";
      for (const q of regions) {
        ctx.fillStyle = rgbaCss(paletteColour(theme, q.index), 0.9);
        ctx.fillText(q.text, q.x + q.w / 2, q.y + 8);
      }
      ctx.textAlign = "start";
    }
  }
}
