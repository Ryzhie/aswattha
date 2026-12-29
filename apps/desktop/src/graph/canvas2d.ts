// Canvas2D additive-glow renderer for the Explore preview and mini graphs.
// The look follows the ZettelFlow recipe (glow sprites, lighter compositing,
// 2600 ms edge pulses, 3200 ms fresh rings). W3 swaps this class for the
// WebGL2 renderer behind the same GraphRenderer interface.

import { clamp, easeOutCubic, lerp, lighten, rgba } from "../lib/format";
import type { GraphLayout, LayoutNode } from "./layout";

const DAY_MAP: Record<string, string> = {
  "#5cc8ff": "#1492D2",
  "#58e08c": "#1E9E63",
  "#ffc857": "#C4840B",
  "#b78cff": "#7A52D6",
  "#ff7ab8": "#CF4A8C",
  "#b9c1e6": "#8B97B5",
  "#9aa0ff": "#4F55E0",
  "#7c83ff": "#4F55E0",
};

export function colOf(hex: string, day: boolean): string {
  return day ? DAY_MAP[hex] ?? hex : hex;
}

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

export interface GraphViewState {
  mode: "all" | "region" | "node" | "ask";
  region: number;
  highlight: Set<number> | null;
  scrub: number;
  hover: number;
  day: boolean;
  reduced: boolean;
}

const REF_W = 1208;
const REF_H = 834;

export class GraphRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private staticCanvas: HTMLCanvasElement;
  private sctx: CanvasRenderingContext2D;
  private layout: GraphLayout | null = null;
  private W = 1208;
  private H = 834;
  private DPR = 1;
  private SX = 1;
  private SY = 1;
  private CX = 0;
  private CY = 0;
  private state: GraphViewState = {
    mode: "all",
    region: -1,
    highlight: null,
    scrub: 1,
    hover: -1,
    day: false,
    reduced: false,
  };
  private raf = 0;
  private t0 = performance.now();
  private viewStart = 0;
  private staticQueued = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.staticCanvas = document.createElement("canvas");
    this.sctx = this.staticCanvas.getContext("2d")!;
  }

  setLayout(layout: GraphLayout) {
    this.layout = layout;
    this.viewStart = performance.now();
    this.resize();
  }

  setView(partial: Partial<GraphViewState>) {
    const prev = this.state;
    const next = { ...prev, ...partial };
    const staticChanged =
      prev.mode !== next.mode ||
      prev.region !== next.region ||
      prev.highlight !== next.highlight ||
      prev.scrub !== next.scrub ||
      prev.day !== next.day ||
      prev.reduced !== next.reduced;
    this.state = next;
    if (staticChanged) this.scheduleStatic();
  }

  getState(): GraphViewState {
    return this.state;
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    this.W = Math.max(320, Math.round(rect.width));
    this.H = Math.max(240, Math.round(rect.height));
    this.DPR = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.W * this.DPR);
    this.canvas.height = Math.round(this.H * this.DPR);
    this.staticCanvas.width = Math.round(this.W * this.DPR);
    this.staticCanvas.height = Math.round(this.H * this.DPR);
    this.SX = this.W / REF_W;
    this.SY = this.H / REF_H;
    this.CX = this.W * 0.53;
    this.CY = this.H * 0.525;
    if (this.layout) {
      for (const n of this.layout.nodes) {
        n.px = this.CX + n.x * this.SX;
        n.py = this.CY + n.y * this.SY;
      }
    }
    this.renderStatic();
  }

  start() {
    if (this.raf) return;
    this.viewStart = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private multFor(n: LayoutNode): number {
    if (n.t > this.state.scrub + 1e-6) return 0;
    if (this.state.mode === "all") return 1;
    const dim = this.state.day ? 0.24 : 0.14;
    if (this.state.mode === "region") return n.region === this.state.region ? 1 : dim;
    if (this.state.mode === "node" || this.state.mode === "ask") {
      return this.state.highlight?.has(n.i) ? 1 : dim;
    }
    return 1;
  }

  private scheduleStatic() {
    if (this.staticQueued) return;
    this.staticQueued = true;
    requestAnimationFrame(() => {
      this.staticQueued = false;
      this.renderStatic();
    });
  }

  private renderStatic() {
    const layout = this.layout;
    if (!layout) return;
    const day = this.state.day;
    const s = this.sctx;
    s.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    s.clearRect(0, 0, this.W, this.H);
    s.globalCompositeOperation = day ? "source-over" : "lighter";

    // Region nebulae
    for (const reg of layout.regions) {
      const x = this.CX + reg.cx * this.SX;
      const y = this.CY + reg.cy * this.SY;
      const R = Math.max(40, reg.spread * 2.6 * Math.min(this.SX, this.SY));
      const a = day ? 0.09 : 0.125;
      const col = colOf(reg.color, day);
      const g = s.createRadialGradient(x, y, 0, x, y, R);
      g.addColorStop(0, rgba(col, a));
      g.addColorStop(0.55, rgba(col, a * 0.35));
      g.addColorStop(1, rgba(col, 0));
      s.fillStyle = g;
      s.beginPath();
      s.arc(x, y, R, 0, Math.PI * 2);
      s.fill();
    }
    // Two cool washes
    {
      const x1 = this.CX - 150 * this.SX;
      const y1 = this.CY - 130 * this.SY;
      const r1 = 380 * this.SX;
      const g1 = s.createRadialGradient(x1, y1, 0, x1, y1, r1);
      g1.addColorStop(0, day ? "rgba(79,85,224,.05)" : "rgba(124,131,255,.10)");
      g1.addColorStop(1, "rgba(124,131,255,0)");
      s.fillStyle = g1;
      s.fillRect(0, 0, this.W, this.H);
      const x2 = this.CX + 170 * this.SX;
      const y2 = this.CY + 140 * this.SY;
      const r2 = 340 * this.SX;
      const g2 = s.createRadialGradient(x2, y2, 0, x2, y2, r2);
      g2.addColorStop(0, day ? "rgba(122,79,216,.04)" : "rgba(183,140,255,.075)");
      g2.addColorStop(1, "rgba(183,140,255,0)");
      s.fillStyle = g2;
      s.fillRect(0, 0, this.W, this.H);
    }

    // Edges
    for (const e of layout.edges) {
      const a = layout.nodes[e.a];
      const b = layout.nodes[e.b];
      const m = Math.min(this.multFor(a), this.multFor(b));
      if (m <= 0) continue;
      const em = m * m;
      const col = colOf(e.color, day);
      s.strokeStyle = rgba(col, e.alpha * (day ? 1.5 : 1) * em);
      s.lineWidth = e.w * (this.SX * 0.9 + 0.1);
      s.beginPath();
      s.moveTo(a.px, a.py);
      s.lineTo(b.px, b.py);
      s.stroke();
    }

    // Nodes: additive glow sprite + solid core
    for (const n of layout.nodes) {
      const m = this.multFor(n);
      if (m <= 0) continue;
      const col = colOf(n.color, day);
      const R = n.r * (1 + 3.6 * n.glow) * (this.SX * 0.92 + 0.08);
      const gk = n.kind === "hub" ? 0.36 : n.kind === "field" ? 0.46 : 0.26;
      s.globalAlpha = clamp(n.alpha * m * (day ? 0.34 : gk) * Math.min(1, n.glow + 0.1), 0, 1);
      s.drawImage(glowSprite(col, day), n.px - R, n.py - R, R * 2, R * 2);
      s.globalAlpha = clamp(n.alpha * m * (day ? 1 : 0.96), 0, 1);
      s.fillStyle = day ? col : lighten(col, n.kind === "field" ? 0.28 : 0.36);
      s.beginPath();
      s.arc(n.px, n.py, n.r * (this.SX * 0.5 + 0.5) * 0.92, 0, Math.PI * 2);
      s.fill();
    }
    s.globalAlpha = 1;
    s.globalCompositeOperation = "source-over";
  }

  private frame = (now: number) => {
    if (!this.raf) return;
    this.raf = requestAnimationFrame(this.frame);
    const layout = this.layout;
    if (!layout) return;
    const day = this.state.day;
    const reduced = this.state.reduced;
    const c = this.ctx;
    const W = this.W;
    const H = this.H;
    c.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    c.clearRect(0, 0, W, H);
    const t = reduced ? 0 : (now - this.t0) / 1000;
    const k = reduced ? 1 : clamp((now - this.viewStart) / 900, 0, 1);
    const e = easeOutCubic(k);
    const sc = 1 + 0.035 * (1 - e);
    const dx = reduced ? 0 : Math.sin(t * 0.11) * 3.0;
    const dy = reduced ? 0 : Math.cos(t * 0.09) * 2.2;
    const tx = (x: number) => (x - W / 2) * sc + W / 2 + dx;
    const ty = (y: number) => (y - H / 2) * sc + H / 2 + dy;

    c.globalAlpha = e;
    c.globalCompositeOperation = "source-over";
    c.save();
    c.translate(W / 2 + dx, H / 2 + dy);
    c.scale(sc, sc);
    c.translate(-W / 2, -H / 2);
    c.drawImage(this.staticCanvas, 0, 0, W, H);
    c.restore();

    c.globalCompositeOperation = day ? "source-over" : "lighter";
    if (!reduced) {
      // Travelling pulses on edges
      for (const pe of layout.pulses) {
        const a = layout.nodes[pe.a];
        const b = layout.nodes[pe.b];
        const m = Math.min(this.multFor(a), this.multFor(b));
        if (m < 0.5) continue;
        const col = colOf(pe.color, day);
        const u1 = ((now / 2600 + pe.seed * 0.137) % 1 + 1) % 1;
        for (const u of [u1, (u1 + 0.5) % 1]) {
          const x = tx(lerp(a.px, b.px, u));
          const y = ty(lerp(a.py, b.py, u));
          const R = 9 * (this.SX * 0.8 + 0.2);
          c.globalAlpha = e * (day ? 0.5 : 0.78);
          c.drawImage(glowSprite(col, day), x - R, y - R, R * 2, R * 2);
          const u0 = clamp(u - 0.035, 0, 1);
          const u2 = clamp(u + 0.035, 0, 1);
          c.globalAlpha = e * (day ? 0.45 : 0.68);
          c.strokeStyle = day ? col : lighten(col, 0.55);
          c.lineWidth = 1.1;
          c.beginPath();
          c.moveTo(tx(lerp(a.px, b.px, u0)), ty(lerp(a.py, b.py, u0)));
          c.lineTo(tx(lerp(a.px, b.px, u2)), ty(lerp(a.py, b.py, u2)));
          c.stroke();
        }
      }
      // Breathing rings on fresh notes
      for (const n of layout.nodes) {
        if (!n.fresh) continue;
        const m = this.multFor(n);
        if (m < 0.5) continue;
        const col = colOf(n.color, day);
        const u = ((now / 3200 + n.freshSeed) % 1 + 1) % 1;
        const rr = (3 + u * 7) * (this.SX * 0.6 + 0.4);
        c.globalAlpha = e * (day ? 0.5 : 0.6) * (1 - u) * m;
        c.strokeStyle = col;
        c.lineWidth = 1;
        c.beginPath();
        c.arc(tx(n.px), ty(n.py), rr, 0, Math.PI * 2);
        c.stroke();
      }
    }

    // Hover halo
    const hover = this.state.hover;
    if (hover >= 0 && layout.nodes[hover] && this.multFor(layout.nodes[hover]) > 0) {
      const n = layout.nodes[hover];
      const col = colOf(n.color, day);
      const x = tx(n.px);
      const y = ty(n.py);
      const R = 18 * (this.SX * 0.7 + 0.3);
      c.globalAlpha = e * 0.85;
      c.drawImage(glowSprite(col, day), x - R, y - R, R * 2, R * 2);
      c.globalAlpha = e;
      c.strokeStyle = day ? "#0B1220" : "#ffffff";
      c.lineWidth = 1.1;
      c.beginPath();
      c.arc(x, y, Math.max(6, n.r * 2.2 + 3), 0, Math.PI * 2);
      c.stroke();
    }

    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
  };

  hitTest(clientX: number, clientY: number): number {
    const layout = this.layout;
    if (!layout) return -1;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best = -1;
    let bestD = Infinity;
    for (const n of layout.nodes) {
      if (this.multFor(n) <= 0) continue;
      const d = Math.hypot(n.px - x, n.py - y);
      const hitR = Math.max(9, n.r * 2.4 + 5);
      if (d < hitR && d < bestD) {
        bestD = d;
        best = n.i;
      }
    }
    return best;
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
