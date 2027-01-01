// ZettelFlow Canvas2D graph fallback — ported from the plugin's `Lee` class
// (main.js, ZettelFlow 3.8.5) — plus the home/Vault-Pulse mini graph from
// `RHe` / `IHe` (nebula gradients, drifting points, breathing fresh rings).
//
// The fallback reproduces the WebGL look with the same paint buffers, the same
// ZF camera/matrix, radial glow sprites (64×64, cached per colour) and
// additive compositing in dark mode.

import { paletteColour, rgbaCss, buildTheme, type RGBA, type ZfTheme } from "./color";
import { projectPoint, type Cam3 } from "./camera";
import { hash01, type GraphLayout } from "./layout";
import { EDGE_ARROW, EDGE_DASHED, EDGE_TRAVEL, type Nebulae, type PaintBuffers } from "./paint";

export interface C2DFrame {
  width: number;
  height: number;
  dpr: number;
  camera: Cam3;
  matrix: Float32Array;
  theme: ZfTheme;
  n: number;
  positions: Float32Array;
  positionsVersion: number;
  paint: PaintBuffers;
  paintVersion: number;
  edgeIndex: Uint32Array;
  /** W67 — arrow sense per edge: 0 mutual, 1 a→b, 2 b→a. */
  edgeDir?: Uint8Array;
  edgeVersion: number;
  nebulae: Nebulae;
  stars: boolean;
  time: number;
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

interface ProjectedNode {
  x: number;
  y: number;
  depth: number;
  scale: number;
}

export class Canvas2DRenderer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  readonly kind = "canvas2d" as const;
  drawCalls = 0;
  private projected: (ProjectedNode | null)[] = [];
  private order: number[] = [];
  private glow = new Map<string, HTMLCanvasElement>();
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
    this.canvas = canvas;
    this.ctx = ctx;
  }

  resize(width: number, height: number, dpr: number): void {
    this.dpr = dpr;
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  private sprite(colour: RGBA, dark: boolean): HTMLCanvasElement {
    const key = `${rgbaCss(colour, 1)}|${dark ? 1 : 0}`;
    const hit = this.glow.get(key);
    if (hit) return hit;
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const o = c.getContext("2d");
    if (o) {
      const g = o.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, rgbaCss(colour, dark ? 0.85 : 0.5));
      g.addColorStop(0.3, rgbaCss(colour, dark ? 0.3 : 0.16));
      g.addColorStop(1, rgbaCss(colour, 0));
      o.fillStyle = g;
      o.fillRect(0, 0, 64, 64);
    }
    this.glow.set(key, c);
    return c;
  }

  render(e: C2DFrame): void {
    const ctx = this.ctx;
    const { width, height, theme, camera, matrix, n, positions, paint, edgeIndex } = e;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = rgbaCss(theme.bg, 1);
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = theme.dark ? "lighter" : "source-over";

    const neb = e.nebulae;
    for (let v = 0; v < neb.count; v++) {
      const p = projectPoint(matrix, camera, neb.centre[v * 3], neb.centre[v * 3 + 1], neb.centre[v * 3 + 2], width, height);
      const radius = p ? neb.radius[v] * p.scale : 0;
      const alpha = neb.color[v * 4 + 3];
      if (!p || !(radius > 0.5) || alpha <= 0.002) continue;
      const col: RGBA = [neb.color[v * 4], neb.color[v * 4 + 1], neb.color[v * 4 + 2], 1];
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius);
      g.addColorStop(0, rgbaCss(col, alpha));
      g.addColorStop(0.55, rgbaCss(col, alpha * 0.35));
      g.addColorStop(1, rgbaCss(col, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalCompositeOperation = "source-over";
    if (this.projected.length !== n) this.projected = Array.from({ length: n }, () => null);
    for (let v = 0; v < n; v++) {
      this.projected[v] =
        paint.nodeColor[v * 4 + 3] < 0.004
          ? null
          : projectPoint(matrix, camera, positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2], width, height);
    }

    ctx.lineCap = "round";
    const edgeCount = edgeIndex.length / 2;
    for (let v = 0; v < edgeCount; v++) {
      const alpha = paint.edgeColor[v * 4 + 3];
      const w = paint.edgeWidth[v];
      if (alpha < 0.004 || w <= 0) continue;
      const flip = e.edgeDir && e.edgeDir[v] === 2;
      const a = this.projected[edgeIndex[v * 2 + (flip ? 1 : 0)]];
      const b = this.projected[edgeIndex[v * 2 + (flip ? 0 : 1)]];
      if (!a || !b) continue;
      const flags = paint.edgeFlags[v];
      const col: RGBA = [paint.edgeColor[v * 4], paint.edgeColor[v * 4 + 1], paint.edgeColor[v * 4 + 2], 1];
      ctx.strokeStyle = rgbaCss(col, alpha);
      ctx.lineWidth = w;
      ctx.setLineDash(flags & EDGE_DASHED ? [4.5, 4.5] : []);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      if (flags & EDGE_ARROW) {
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len > 6) {
          ctx.setLineDash([]);
          ctx.fillStyle = rgbaCss(col, alpha);
          ctx.beginPath();
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x - Math.cos(ang - 0.42) * 7, b.y - Math.sin(ang - 0.42) * 7);
          ctx.lineTo(b.x - Math.cos(ang + 0.42) * 7, b.y - Math.sin(ang + 0.42) * 7);
          ctx.closePath();
          ctx.fill();
        }
      }
      if (flags & EDGE_TRAVEL) {
        const k = ((e.time / 2600 + v * 0.137) % 1 + 1) % 1;
        ctx.drawImage(this.sprite(theme.text, theme.dark), a.x + (b.x - a.x) * k - 7, a.y + (b.y - a.y) * k - 7, 14, 14);
      }
    }
    ctx.setLineDash([]);

    this.order.length = 0;
    for (let v = 0; v < n; v++) if (this.projected[v]) this.order.push(v);
    if (!camera.flat) this.order.sort((a, b) => this.projected[b]!.depth - this.projected[a]!.depth);
    const radiusOf = (v: number, p: ProjectedNode): number =>
      paint.nodeSize[v] * (camera.flat ? clampNum(p.scale * 1.05, 0.55, 1.5) : clampNum(p.scale * 1.15, 0.45, 1.7));

    ctx.globalCompositeOperation = theme.dark ? "lighter" : "source-over";
    for (const v of this.order) {
      const glow = paint.nodeGlow[v];
      if (glow <= 0) continue;
      const p = this.projected[v]!;
      const r = radiusOf(v, p) * (1 + 3.6 * glow);
      const col: RGBA = [paint.nodeColor[v * 4], paint.nodeColor[v * 4 + 1], paint.nodeColor[v * 4 + 2], 1];
      ctx.globalAlpha = paint.nodeColor[v * 4 + 3] * (theme.dark ? 0.55 : 0.4) * Math.min(1, glow);
      ctx.drawImage(this.sprite(col, theme.dark), p.x - r, p.y - r, r * 2, r * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    for (const v of this.order) {
      const p = this.projected[v]!;
      const col: RGBA = [paint.nodeColor[v * 4], paint.nodeColor[v * 4 + 1], paint.nodeColor[v * 4 + 2], 1];
      ctx.fillStyle = rgbaCss(col, paint.nodeColor[v * 4 + 3]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.8, radiusOf(v, p)), 0, Math.PI * 2);
      ctx.fill();
    }
    this.drawCalls = 1;
  }

  dispose(): void {
    this.glow.clear();
  }
}

/** Create the Canvas2D fallback backend (`I2e`). */
export function createC2dBackend(canvas: HTMLCanvasElement): Canvas2DRenderer | null {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }
  return ctx ? new Canvas2DRenderer(canvas, ctx) : null;
}

interface GlimpseRegion {
  x: number;
  y: number;
  r: number;
  slot: number;
}

interface GlimpsePoint {
  x: number;
  y: number;
  slot: number;
  fresh: boolean;
  phase: number;
}

/** Build the home/Vault-Pulse glimpse (`RHe`): up to 8 region blobs, ≤ 600 points. */
function buildGlimpse(layout: GraphLayout, zoom: number): { points: GlimpsePoint[]; regions: GlimpseRegion[] } {
  const counts = new Map<number, number>();
  for (const n of layout.nodes) counts.set(n.region, (counts.get(n.region) ?? 0) + 1);
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 8);
  const maxCount = Math.max(1, ...entries.map(([, c]) => c));
  const regMap = new Map<number, GlimpseRegion>();
  entries.forEach(([slot, count], v) => {
    const ang = (v / Math.max(1, entries.length)) * Math.PI * 2 + 0.6;
    const ellipse = entries.length === 1 ? 0 : 0.28;
    regMap.set(slot, {
      x: 0.5 + Math.cos(ang) * ellipse,
      y: 0.5 + Math.sin(ang) * ellipse * 0.7,
      r: (0.07 + 0.09 * Math.sqrt(count / maxCount)) * zoom,
      slot,
    });
  });
  const fresh = layout.nodes.filter((n) => n.fresh);
  const stale = layout.nodes.filter((n) => !n.fresh);
  const room = Math.max(0, 600 - fresh.length);
  const step = stale.length > room ? stale.length / Math.max(1, room) : 1;
  const picked = fresh.slice(0, 600);
  for (let i = 0; i < stale.length && picked.length < 600; i += step) picked.push(stale[Math.floor(i)]);
  const points: GlimpsePoint[] = picked.map((n) => {
    const reg = regMap.get(n.region);
    const ang = hash01(n.id) * Math.PI * 2;
    const rad = Math.sqrt(hash01(`${n.id}#`));
    const base = reg ?? {
      x: 0.5 + (hash01(`${n.id}x`) - 0.5) * 0.9,
      y: 0.5 + (hash01(`${n.id}y`) - 0.5) * 0.8,
      r: 0.02,
    };
    return {
      x: base.x + Math.cos(ang) * rad * base.r,
      y: base.y + Math.sin(ang) * rad * base.r * 0.8,
      slot: reg ? n.region : -1,
      fresh: n.fresh,
      phase: hash01(`${n.id}~`) * Math.PI * 2,
    };
  });
  return { points, regions: [...regMap.values()] };
}

/** Static additive mini graph for the sidebar Vault Pulse and Home's Explore card (`IHe`). */
export function renderMiniGraph(canvas: HTMLCanvasElement, layout: GraphLayout, day: boolean, zoom = 1): void {
  const rect = canvas.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  if (!w || !h) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
  if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const theme = buildTheme(day);
  const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const time = reduced ? 0 : performance.now() / 1000;
  const glimpse = buildGlimpse(layout, zoom);

  ctx.globalCompositeOperation = theme.dark ? "lighter" : "source-over";
  for (const reg of glimpse.regions) {
    const r = Math.max(1, reg.r * w * 1.3);
    const col = paletteColour(theme, reg.slot);
    const g = ctx.createRadialGradient(reg.x * w, reg.y * h, 0, reg.x * w, reg.y * h, r);
    g.addColorStop(0, rgbaCss(col, theme.dark ? 0.22 : 0.12));
    g.addColorStop(1, rgbaCss(col, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(reg.x * w, reg.y * h, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";
  for (const p of glimpse.points) {
    const x = (p.x + Math.sin(time * 0.3 + p.phase) * 0.004) * w;
    const y = (p.y + Math.cos(time * 0.27 + p.phase) * 0.006) * h;
    const col = paletteColour(theme, p.slot);
    ctx.fillStyle = rgbaCss(col, p.fresh ? 0.95 : 0.7);
    ctx.beginPath();
    ctx.arc(x, y, p.fresh ? 2.4 : 1.4, 0, Math.PI * 2);
    ctx.fill();
    if (!p.fresh) continue;
    const u = 0.5 + 0.5 * Math.sin(time * 2 + p.phase);
    ctx.strokeStyle = rgbaCss(col, 0.5 * (1 - u));
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.5, 3 + u * 7), 0, Math.PI * 2);
    ctx.stroke();
  }
}
