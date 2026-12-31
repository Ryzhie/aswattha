// Canvas2D additive-glow renderer for the Explore 2D map and mini graphs.
// The 2D map is also the always-works fallback when WebGL2 is unavailable.
// Cameras are stepped by GraphRenderer (renderer.ts); this class only draws.

import { clamp, lerp, lighten, rgba } from "../lib/format";
import { ANCHOR_X, ANCHOR_Y, z2v, type Cam2 } from "./camera";
import { colOf } from "./color";
import type { GraphLayout } from "./layout";
import { multFor, nodeBaseHex, type GraphOptions, type GraphViewState } from "./view";

export { colOf };

const spriteCache = new Map<string, HTMLCanvasElement>();
export function glowSprite(color: string, day: boolean): HTMLCanvasElement {
  const key = `${color}|${day ? "d" : "n"}`;
  const hit = spriteCache.get(key);
  if (hit) return hit;
  const s = document.createElement("canvas");
  s.width = 64;
  s.height = 64;
  const c = s.getContext("2d")!;
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  if (day) {
    g.addColorStop(0, rgba(color, 0.5));
    g.addColorStop(0.3, rgba(color, 0.16));
    g.addColorStop(1, rgba(color, 0));
  } else {
    g.addColorStop(0, rgba(color, 0.85));
    g.addColorStop(0.3, rgba(color, 0.3));
    g.addColorStop(1, rgba(color, 0));
  }
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  spriteCache.set(key, s);
  return s;
}

const GLOW_HUB = 0.36;
const GLOW_CLUSTER = 0.24;
const GLOW_FIELD = 0.46;

export interface Canvas2DFrame {
  now: number;
  W: number;
  H: number;
}

export class Canvas2DRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private layout: GraphLayout | null = null;
  private DPR = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
  }

  setLayout(layout: GraphLayout): void {
    this.layout = layout;
  }

  resize(W: number, H: number, DPR: number): void {
    this.DPR = DPR;
    this.canvas.width = Math.round(W * DPR);
    this.canvas.height = Math.round(H * DPR);
  }

  render(cam: Cam2, state: GraphViewState, options: GraphOptions, frame: Canvas2DFrame): void {
    const layout = this.layout;
    if (!layout) return;
    const ctx = this.ctx;
    const day = state.day;
    const W = frame.W;
    const H = frame.H;
    const now = frame.now;
    const z = z2v(cam.zoom, W, H);
    const cx = W * ANCHOR_X;
    const cy = H * ANCHOR_Y;
    const sx = (x: number) => cx + (x - cam.x) * z;
    const sy = (y: number) => cy + (y - cam.y) * z;

    ctx.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = day ? "source-over" : "lighter";

    // Region nebulae
    for (const reg of layout.regions) {
      const x = sx(reg.cx);
      const y = sy(reg.cy);
      const R = 118 * z;
      if (x < -R || x > W + R || y < -R || y > H + R) continue;
      const a = day ? 0.11 : 0.17;
      const col = colOf(reg.color, day);
      const g = ctx.createRadialGradient(x, y, 0, x, y, R);
      g.addColorStop(0, rgba(col, a));
      g.addColorStop(0.55, rgba(col, a * 0.35));
      g.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, R, 0, Math.PI * 2);
      ctx.fill();
    }
    // Two cool washes
    {
      const x1 = sx(-150);
      const y1 = sy(-130);
      const r1 = 380 * z;
      const g1 = ctx.createRadialGradient(x1, y1, 0, x1, y1, r1);
      g1.addColorStop(0, day ? "rgba(196,176,146,.12)" : "rgba(255,250,242,.05)");
      g1.addColorStop(1, "rgba(255,250,242,0)");
      ctx.fillStyle = g1;
      ctx.beginPath();
      ctx.arc(x1, y1, r1, 0, Math.PI * 2);
      ctx.fill();
      const x2 = sx(170);
      const y2 = sy(140);
      const r2 = 340 * z;
      const g2 = ctx.createRadialGradient(x2, y2, 0, x2, y2, r2);
      g2.addColorStop(0, day ? "rgba(196,176,146,.07)" : "rgba(124,131,255,.06)");
      g2.addColorStop(1, "rgba(124,131,255,0)");
      ctx.fillStyle = g2;
      ctx.beginPath();
      ctx.arc(x2, y2, r2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Edges
    if (options.edges) {
      for (const e of layout.edges) {
        const a = layout.nodes[e.a];
        const b = layout.nodes[e.b];
        const m = Math.min(multFor(a, state), multFor(b, state));
        if (m <= 0) continue;
        const ax = sx(a.x);
        const ay = sy(a.y);
        const bx = sx(b.x);
        const by = sy(b.y);
        if ((ax < -20 && bx < -20) || (ax > W + 20 && bx > W + 20) || (ay < -20 && by < -20) || (ay > H + 20 && by > H + 20)) continue;
        const col = colOf(e.color, day);
        ctx.strokeStyle = rgba(col, clamp(e.alpha * (day ? 1.9 : 1.4) * m * m, 0, 1));
        ctx.lineWidth = Math.max(0.6, e.w * z * 0.9);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
    }

    // Nodes, pass 1: additive glow sprites.
    for (const n of layout.nodes) {
      const m = multFor(n, state);
      if (m <= 0) continue;
      const x = sx(n.x);
      const y = sy(n.y);
      if (x < -40 || x > W + 40 || y < -40 || y > H + 40) continue;
      const col = colOf(nodeBaseHex(n, options.colourBy), day);
      const rs = Math.max(0.6, n.r * z * 1.02);
      const R = rs * (1 + 4.3 * n.glow);
      const gk = n.kind === "hub" ? GLOW_HUB : n.kind === "field" ? GLOW_FIELD : GLOW_CLUSTER;
      ctx.globalAlpha = clamp(n.alpha * m * (day ? 0.36 : gk) * Math.min(1, n.glow + 0.12), 0, 1);
      ctx.drawImage(glowSprite(col, day), x - R, y - R, R * 2, R * 2);
    }

    // Nodes, pass 2: solid cores occlude instead of adding, so dense clusters
    // keep their hue instead of clipping to white (the prototype's blow-out).
    ctx.globalCompositeOperation = "source-over";
    for (const n of layout.nodes) {
      const m = multFor(n, state);
      if (m <= 0) continue;
      const x = sx(n.x);
      const y = sy(n.y);
      if (x < -40 || x > W + 40 || y < -40 || y > H + 40) continue;
      const col = colOf(nodeBaseHex(n, options.colourBy), day);
      const rs = Math.max(0.6, n.r * z * 1.02);
      ctx.globalAlpha = clamp(n.alpha * m * (day ? 1 : 0.96), 0, 1);
      ctx.fillStyle = day ? col : lighten(col, n.kind === "field" ? 0.28 : 0.36);
      ctx.beginPath();
      ctx.arc(x, y, rs * 0.92, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = day ? "source-over" : "lighter";

    if (!state.reduced) {
      // Travelling pulses on edges (2600 ms, two half a cycle apart)
      for (const pe of layout.pulses) {
        const a = layout.nodes[pe.a];
        const b = layout.nodes[pe.b];
        const m = Math.min(multFor(a, state), multFor(b, state));
        if (m < 0.5) continue;
        const col = colOf(pe.color, day);
        const u1 = ((now / 2600 + pe.seed * 0.137) % 1 + 1) % 1;
        for (let p = 0; p < 2; p++) {
          const u = p === 0 ? u1 : (u1 + 0.5) % 1;
          const x = lerp(sx(a.x), sx(b.x), u);
          const y = lerp(sy(a.y), sy(b.y), u);
          const R = 9 * z;
          ctx.globalAlpha = day ? 0.5 : 0.78;
          ctx.drawImage(glowSprite(col, day), x - R, y - R, R * 2, R * 2);
          const u0 = clamp(u - 0.035, 0, 1);
          const u2 = clamp(u + 0.035, 0, 1);
          ctx.globalAlpha = day ? 0.45 : 0.68;
          ctx.strokeStyle = day ? col : lighten(col, 0.55);
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(lerp(sx(a.x), sx(b.x), u0), lerp(sy(a.y), sy(b.y), u0));
          ctx.lineTo(lerp(sx(a.x), sx(b.x), u2), lerp(sy(a.y), sy(b.y), u2));
          ctx.stroke();
        }
      }
      // Expanding rings on fresh notes (3200 ms)
      if (options.rings) {
        for (const n of layout.nodes) {
          if (!n.fresh) continue;
          const m = multFor(n, state);
          if (m < 0.5) continue;
          const col = colOf(nodeBaseHex(n, options.colourBy), day);
          const u = ((now / 3200 + n.freshSeed) % 1 + 1) % 1;
          ctx.globalAlpha = (day ? 0.5 : 0.6) * (1 - u) * m;
          ctx.strokeStyle = col;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(sx(n.x), sy(n.y), (3 + u * 7) * z * 0.7, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // Hover halo + ring
    if (state.hover >= 0 && state.hover < layout.nodes.length) {
      const n = layout.nodes[state.hover];
      if (multFor(n, state) > 0) {
        const col = colOf(nodeBaseHex(n, options.colourBy), day);
        const x = sx(n.x);
        const y = sy(n.y);
        const R = 18 * z;
        ctx.globalAlpha = 0.85;
        ctx.drawImage(glowSprite(col, day), x - R, y - R, R * 2, R * 2);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = day ? "#1a1712" : "#f4f1eb";
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(6, n.r * z * 2.2 + 3), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
}

/** Static additive mini graph for the sidebar Vault pulse and Home's Explore card. */
export function renderMiniGraph(canvas: HTMLCanvasElement, layout: GraphLayout, day: boolean, zoom = 1): void {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const c = canvas.getContext("2d");
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, rect.width, rect.height);
  const w = rect.width;
  const h = rect.height;
  const sc = Math.min(w / 760, h / 620) * zoom;
  const cx = w * 0.5;
  const cy = h * 0.52;
  c.globalCompositeOperation = day ? "source-over" : "lighter";
  for (const reg of layout.regions) {
    const x = cx + reg.cx * sc;
    const y = cy + reg.cy * sc;
    const R = Math.max(12, reg.spread * 1.7 * sc);
    const col = colOf(reg.color, day);
    const g = c.createRadialGradient(x, y, 0, x, y, R);
    g.addColorStop(0, rgba(col, day ? 0.1 : 0.22));
    g.addColorStop(1, rgba(col, 0));
    c.fillStyle = g;
    c.beginPath();
    c.arc(x, y, R, 0, Math.PI * 2);
    c.fill();
  }
  layout.edges.forEach((e, i) => {
    if (i % 2) return;
    const a = layout.nodes[e.a];
    const b = layout.nodes[e.b];
    c.globalAlpha = day ? 0.25 : 0.14;
    c.strokeStyle = colOf(e.color, day);
    c.lineWidth = 0.6;
    c.beginPath();
    c.moveTo(cx + a.x * sc, cy + a.y * sc);
    c.lineTo(cx + b.x * sc, cy + b.y * sc);
    c.stroke();
  });
  for (let i = 0; i < layout.nodes.length; i++) {
    const n = layout.nodes[i];
    if (n.kind !== "hub" && i % 2) continue;
    const col = colOf(n.color, day);
    const x = cx + n.x * sc;
    const y = cy + n.y * sc;
    const r = Math.max(0.65, n.r * sc * 0.9);
    const R = r * (1 + 3.2 * n.glow) * 1.2;
    const gk = n.kind === "field" ? 0.42 : n.kind === "hub" ? 0.32 : 0.2;
    c.globalAlpha = clamp(n.alpha * (day ? 0.38 : gk) * Math.min(1, n.glow + 0.1), 0, 1);
    c.drawImage(glowSprite(col, day), x - R, y - R, R * 2, R * 2);
    c.globalAlpha = clamp(n.alpha * (day ? 0.95 : 0.9), 0, 1);
    c.fillStyle = day ? col : lighten(col, n.kind === "field" ? 0.3 : 0.4);
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;
  c.globalCompositeOperation = "source-over";
}
