// Canvas2D label overlay (region names + node titles) drawn from last-frame
// projections, never from the DOM. Collision-rejected; capped at 40 labels.

import { clamp } from "../lib/format";
import { ANCHOR_X, ANCHOR_Y, projectVPTo, z2v, type Cam2, type Cam3 } from "./camera";
import type { GraphLayout, LayoutNode } from "./layout";
import type { GraphOptions, GraphViewState } from "./view";

const REGION_FONT = '600 10px "JetBrains Mono", monospace';
const TITLE_FONT = '500 11px "Inter", sans-serif';
const MAX_LABELS = 40;

export interface LabelFrame {
  mode: "2d" | "3d";
  cam2: Cam2;
  cam3: Cam3;
  W: number;
  H: number;
  vp: Float32Array | null;
  projX: Float32Array;
  projY: Float32Array;
  projR: Float32Array;
  projValid: Uint8Array;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class LabelRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private W = 1200;
  private H = 834;
  private DPR = 1;
  private placed: Rect[] = [];
  private cands: { i: number; x: number; y: number; pr: number; prio: number; r: number; title: string }[] = [];
  private seen = new Set<string>();
  private scratch = new Float32Array(3);

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
  }

  resize(W: number, H: number, DPR: number): void {
    this.W = W;
    this.H = H;
    this.DPR = DPR;
    this.canvas.width = Math.round(W * DPR);
    this.canvas.height = Math.round(H * DPR);
  }

  private fits(x: number, y: number, w: number, h: number): boolean {
    const W = this.W;
    const H = this.H;
    if (x < 6 || y < 6 || x + w > W - 6 || y + h > H - 6) return false;
    for (const r of this.placed) {
      if (x < r.x + r.w + 4 && x + w + 4 > r.x && y < r.y + r.h + 3 && y + h + 3 > r.y) return false;
    }
    return true;
  }

  draw(layout: GraphLayout, state: GraphViewState, options: GraphOptions, frame: LabelFrame): void {
    const ctx = this.ctx;
    const W = frame.W;
    const H = frame.H;
    ctx.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (options.labels === "off") return;

    const day = state.day;
    this.placed.length = 0;
    const placed = this.placed;
    const halo = day ? "rgba(241,245,251,.92)" : "rgba(6,6,11,.88)";
    const inkCol = day ? "#0B1220" : "#eef0f7";
    const dimCol = day ? "rgba(30,41,59,.82)" : "rgba(200,204,220,.82)";
    const drawText = (text: string, x: number, y: number, font: string, fill: string) => {
      ctx.font = font;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = halo;
      ctx.lineJoin = "round";
      ctx.strokeText(text, x, y);
      ctx.fillStyle = fill;
      ctx.fillText(text, x, y);
    };

    const zoomK = frame.mode === "2d" ? frame.cam2.zoom : 820 / frame.cam3.dist;

    // Region labels
    const showRegions =
      options.labels === "always" ||
      (frame.mode === "2d" ? zoomK >= 1.0 : zoomK >= 1.35) ||
      state.mode === "region";
    if (showRegions && state.mode !== "node" && state.mode !== "ask") {
      const z2 = frame.mode === "2d" ? z2v(frame.cam2.zoom, W, H) : 0;
      for (let ri = 0; ri < layout.regions.length; ri++) {
        const reg = layout.regions[ri];
        let x = 0;
        let y = 0;
        if (frame.mode === "2d") {
          x = W * ANCHOR_X + (reg.cx - frame.cam2.x) * z2;
          y = H * ANCHOR_Y + (reg.cy - 26 - frame.cam2.y) * z2;
        } else {
          if (!frame.vp) continue;
          if (!projectVPTo(frame.vp, reg.cx, -reg.cy + 34, reg.cz, W, H, this.scratch)) continue;
          x = this.scratch[0];
          y = this.scratch[1];
        }
        const vis = state.mode === "region" && state.region !== ri ? 0.25 : 1;
        ctx.globalAlpha = vis;
        ctx.font = REGION_FONT;
        const w = ctx.measureText(reg.name).width + 8;
        if (this.fits(x - w / 2, y - 8, w, 16)) {
          placed.push({ x: x - w / 2, y: y - 8, w, h: 16 });
          drawText(reg.name, x, y, REGION_FONT, dimCol);
        }
        ctx.globalAlpha = 1;
        if (placed.length >= MAX_LABELS) break;
      }
    }

    // Node titles
    const showTitles = options.labels === "always" || zoomK >= 2.1;
    if (placed.length < MAX_LABELS && (state.mode === "node" || (showTitles && state.mode !== "region" && state.mode !== "ask"))) {
      const cands = this.cands;
      cands.length = 0;
      for (let i = 0; i < layout.nodes.length; i++) {
        const n = layout.nodes[i];
        if (n.t > state.scrub + 1e-6) continue;
        if (state.mode === "node") {
          if (!(state.highlight && state.highlight.has(i))) continue;
        } else if (!(n.kind === "hub" || n.fresh || (n.kind === "node" && n.i % 5 === 0))) {
          continue;
        }
        if (!frame.projValid[i]) continue;
        const x = frame.projX[i];
        const y = frame.projY[i];
        if (x < 20 || x > W - 20 || y < 20 || y > H - 20) continue;
        cands.push({
          i,
          x,
          y,
          pr: frame.projR[i],
          prio: i === state.focus ? 3 : n.kind === "hub" ? 2 : 1,
          r: n.r,
          title: n.title,
        });
      }
      cands.sort((a, b) => b.prio - a.prio || b.r - a.r);
      ctx.font = TITLE_FONT;
      const seen = this.seen;
      seen.clear();
      for (const c of cands) {
        if (placed.length >= MAX_LABELS) break;
        if (seen.has(c.title)) continue;
        const w = ctx.measureText(c.title).width;
        const lx = clamp(c.x, 8 + w / 2, W - 8 - w / 2);
        const ly = c.y - Math.max(9, c.pr + 10);
        if (!this.fits(lx - w / 2, ly - 8, w, 16)) continue;
        seen.add(c.title);
        placed.push({ x: lx - w / 2, y: ly - 8, w, h: 16 });
        drawText(c.title, lx, ly, TITLE_FONT, inkCol);
      }
    }
  }
}

export type { LayoutNode };
