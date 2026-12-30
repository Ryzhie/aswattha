// Framework-agnostic GraphRenderer: owns the two cameras, the single exponential
// settle, pointer/wheel/pinch/Space-drag controls, the rAF loop (or on-demand
// rendering under prefers-reduced-motion), hit testing, labels and the
// WebGL2 → Canvas2D fallback. React talks to it through useGraphRenderer().

import { clamp, easeOutCubic } from "../lib/format";
import {
  ANCHOR_X,
  ANCHOR_Y,
  CAM2_DEFAULT,
  CAM2_MAX,
  CAM2_MIN,
  CAM3_DEFAULT,
  DIST_MAX,
  DIST_MIN,
  FOV,
  PITCH_LIMIT,
  camBasis,
  cloneCam2,
  cloneCam3,
  computeCam3,
  makeMatrices,
  projectVPTo,
  z2v,
  type Cam2,
  type Cam3,
  type CamMatrices,
} from "./camera";
import { Canvas2DRenderer } from "./canvas2d";
import { Gl3dRenderer } from "./gl3d";
import { LabelRenderer } from "./labels";
import type { GraphLayout } from "./layout";
import {
  DEFAULT_OPTIONS,
  DEFAULT_VIEW,
  multFor,
  type GraphMode,
  type GraphOptions,
  type GraphViewState,
} from "./view";

export interface GraphStats {
  fps: number;
  mode: GraphMode;
  renderer: "WebGL2" | "Canvas2D";
  drawCalls: number;
  nodes: number;
  edges: number;
  reduced: boolean;
}

export interface GraphCallbacks {
  onHover?: (index: number, pos: { x: number; y: number } | null) => void;
  onClickNode?: (index: number) => void;
  onEmptyClick?: () => void;
  onCameraMove?: () => void;
  onClearIsolation?: () => void;
  onFlyIn?: (index: number) => void;
  onReset?: (silent: boolean) => void;
  onSpaceTap?: () => void;
  onStats?: (stats: GraphStats) => void;
  onCamera?: (readout: string) => void;
  onFallback?: () => void;
}

export interface GraphRendererInit {
  canvas2d: HTMLCanvasElement;
  canvas3d: HTMLCanvasElement;
  labels: HTMLCanvasElement;
  stage: HTMLElement;
  overlaySelector: string;
  callbacks?: GraphCallbacks;
}

interface DragState {
  type: "orbit" | "pan";
  x: number;
  y: number;
  moved: boolean;
  id: number;
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable === true;
}

export class GraphRenderer {
  private canvas2d: HTMLCanvasElement;
  private canvas3d: HTMLCanvasElement;
  private stage: HTMLElement;
  private overlaySelector: string;
  private callbacks: GraphCallbacks;
  private c2: Canvas2DRenderer;
  private gl: Gl3dRenderer;
  private labels: LabelRenderer;
  private glOk = false;
  private mode: GraphMode;
  private layout: GraphLayout | null = null;
  private state: GraphViewState = { ...DEFAULT_VIEW };
  private options: GraphOptions = { ...DEFAULT_OPTIONS };

  private cam3: Cam3 = cloneCam3(CAM3_DEFAULT);
  private g3: Cam3 = cloneCam3(CAM3_DEFAULT);
  private cam2: Cam2 = cloneCam2(CAM2_DEFAULT);
  private g2: Cam2 = cloneCam2(CAM2_DEFAULT);
  private mats: CamMatrices = makeMatrices();
  private scratch = new Float32Array(3);
  private W = 1200;
  private H = 834;
  private DPR = 1;
  private bloom = 1;
  private viewStart = 0;
  private active = false;
  private raf = 0;
  private lastT = 0;
  private fpsFrames = 0;
  private fpsAcc = 0;
  private lastReadout = "";
  private drawCalls = 0;

  private projX = new Float32Array(0);
  private projY = new Float32Array(0);
  private projR = new Float32Array(0);
  private projValid = new Uint8Array(0);
  private hitR = new Float32Array(0);
  private score = new Float32Array(0);

  // Pointer controls
  private attached = false;
  private drag: DragState | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { dist: number; cx: number; cy: number } | null = null;
  private space = false;
  private spaceUsed = false;
  private hoverSent = -1;
  private hoverSentX = 0;
  private hoverSentY = 0;
  private clickTimer = 0;
  private pendingClick = -1;

  constructor(init: GraphRendererInit) {
    this.canvas2d = init.canvas2d;
    this.canvas3d = init.canvas3d;
    this.stage = init.stage;
    this.overlaySelector = init.overlaySelector;
    this.callbacks = init.callbacks ?? {};
    this.c2 = new Canvas2DRenderer(init.canvas2d);
    this.gl = new Gl3dRenderer(init.canvas3d);
    this.labels = new LabelRenderer(init.labels);
    this.glOk = this.gl.isOk();
    this.mode = this.glOk ? "3d" : "2d";
    this.canvas3d.addEventListener("webglcontextlost", this.onContextLost);
  }

  private onContextLost = (ev: Event) => {
    ev.preventDefault();
    this.glOk = false;
    this.mode = "2d";
    this.callbacks.onFallback?.();
    this.requestRender();
  };

  isWebglOk(): boolean {
    return this.glOk;
  }

  getMode(): GraphMode {
    return this.mode;
  }

  getFps(): number {
    return this.fpsAcc > 0 ? Math.round((1000 * this.fpsFrames) / this.fpsAcc) : 0;
  }

  getDrawCalls(): number {
    return this.drawCalls;
  }

  getZoomReadout(): string {
    const z = this.mode === "2d" || !this.glOk ? this.cam2.zoom : 820 / this.cam3.dist;
    return `${z.toFixed(1)}×`;
  }

  getCamera() {
    return {
      mode: this.mode,
      cam3: { ...this.cam3 },
      goal3: { ...this.g3 },
      cam2: { ...this.cam2 },
      goal2: { ...this.g2 },
      size: [this.W, this.H] as [number, number],
    };
  }

  // ── State ────────────────────────────────────────────────────────────────

  setLayout(layout: GraphLayout | null): void {
    this.layout = layout;
    if (!layout) {
      this.projX = new Float32Array(0);
      this.projY = new Float32Array(0);
      this.projR = new Float32Array(0);
      this.projValid = new Uint8Array(0);
      this.hitR = new Float32Array(0);
      this.score = new Float32Array(0);
      this.requestRender();
      return;
    }
    const n = layout.nodes.length;
    this.projX = new Float32Array(n);
    this.projY = new Float32Array(n);
    this.projR = new Float32Array(n);
    this.projValid = new Uint8Array(n);
    this.hitR = new Float32Array(n);
    this.score = new Float32Array(n);
    this.bloom = clamp(Math.sqrt(1600 / Math.max(1, n)), 0.5, 1);
    this.gl.setLayout(layout);
    this.c2.setLayout(layout);
    this.viewStart = performance.now();
    this.resize();
  }

  setView(partial: Partial<GraphViewState>): void {
    const prev = this.state;
    this.state = { ...prev, ...partial };
    if (this.state.hover !== prev.hover && this.state.hover < 0) {
      this.hoverSent = -1;
    }
    if (this.state.reduced && !prev.reduced) {
      this.stop();
    } else if (!this.state.reduced && prev.reduced && this.active) {
      this.start();
    }
    this.requestRender();
  }

  setOptions(partial: Partial<GraphOptions>): void {
    this.options = { ...this.options, ...partial };
    this.requestRender();
  }

  setMode(mode: GraphMode): boolean {
    if (mode === "3d" && !this.glOk) return false;
    if (this.mode === mode) return true;
    this.mode = mode;
    this.viewStart = performance.now();
    this.lastReadout = "";
    this.requestRender();
    return true;
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      this.attach();
      this.resize();
      this.viewStart = performance.now();
      if (this.state.reduced) this.renderOnce();
      else this.start();
    } else {
      this.stop();
      this.detach();
    }
  }

  // ── Sizing / loop ────────────────────────────────────────────────────────

  resize(): void {
    const rect = this.stage.getBoundingClientRect();
    this.W = Math.max(360, Math.round(rect.width));
    this.H = Math.max(260, Math.round(rect.height));
    this.DPR = Math.min(window.devicePixelRatio || 1, 2);
    this.c2.resize(this.W, this.H, this.DPR);
    this.gl.resize(this.W, this.H, this.DPR);
    this.labels.resize(this.W, this.H, this.DPR);
    this.requestRender();
  }

  start(): void {
    if (this.raf || !this.active || this.state.reduced) return;
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private requestRender(): void {
    if (!this.active) return;
    if (this.state.reduced) {
      this.renderOnce();
    } else if (!this.raf) {
      this.start();
    }
  }

  private renderOnce(): void {
    this.snapCameras();
    const now = performance.now();
    this.renderFrame(now);
    this.updateReadout();
    const layout = this.layout;
    this.callbacks.onStats?.({
      fps: 0,
      mode: this.mode,
      renderer: this.mode === "3d" && this.glOk ? "WebGL2" : "Canvas2D",
      drawCalls: this.drawCalls,
      nodes: layout?.nodes.length ?? 0,
      edges: layout?.edges.length ?? 0,
      reduced: true,
    });
  }

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = clamp(now - this.lastT, 1, 80);
    this.lastT = now;
    this.stepCameras(dt);
    this.renderFrame(now);
    this.updateReadout();
    this.fpsFrames++;
    this.fpsAcc += dt;
    if (this.fpsAcc >= 500) {
      const fps = Math.round((1000 * this.fpsFrames) / this.fpsAcc);
      this.fpsFrames = 0;
      this.fpsAcc = 0;
      const layout = this.layout;
      this.callbacks.onStats?.({
        fps,
        mode: this.mode,
        renderer: this.mode === "3d" && this.glOk ? "WebGL2" : "Canvas2D",
        drawCalls: this.drawCalls,
        nodes: layout?.nodes.length ?? 0,
        edges: layout?.edges.length ?? 0,
        reduced: false,
      });
    }
  };

  private stepCameras(dt: number): void {
    const k = this.state.reduced ? 1 : 1 - Math.pow(0.0022, dt / 1000);
    this.cam3.yaw += (this.g3.yaw - this.cam3.yaw) * k;
    this.cam3.pitch += (this.g3.pitch - this.cam3.pitch) * k;
    this.cam3.dist += (this.g3.dist - this.cam3.dist) * k;
    this.cam3.tx += (this.g3.tx - this.cam3.tx) * k;
    this.cam3.ty += (this.g3.ty - this.cam3.ty) * k;
    this.cam3.tz += (this.g3.tz - this.cam3.tz) * k;
    this.cam2.x += (this.g2.x - this.cam2.x) * k;
    this.cam2.y += (this.g2.y - this.cam2.y) * k;
    this.cam2.zoom += (this.g2.zoom - this.cam2.zoom) * k;
  }

  private snapCameras(): void {
    Object.assign(this.cam3, this.g3);
    Object.assign(this.cam2, this.g2);
  }

  private updateReadout(): void {
    const readout = this.getZoomReadout();
    if (readout !== this.lastReadout) {
      this.lastReadout = readout;
      this.callbacks.onCamera?.(readout);
    }
  }

  private renderFrame(now: number): void {
    const layout = this.layout;
    if (!layout) return;
    const W = this.W;
    const H = this.H;
    const use3d = this.mode === "3d" && this.glOk;
    if (use3d) {
      computeCam3(this.cam3, W, H, this.mats);
      const k = this.state.reduced ? 1 : clamp((now - this.viewStart) / 900, 0, 1);
      const scale = 1 + 0.035 * (1 - easeOutCubic(k));
      this.gl.render(this.cam3, this.state, this.options, this.mats, { now, scale, bloom: this.bloom });
      this.drawCalls = this.gl.lastDrawCalls;
      this.project3D();
    } else {
      this.c2.render(this.cam2, this.state, this.options, { now, W, H });
      this.drawCalls = 0;
      this.project2D();
    }
    this.labels.draw(layout, this.state, this.options, {
      mode: use3d ? "3d" : "2d",
      cam2: this.cam2,
      cam3: this.cam3,
      W,
      H,
      vp: use3d ? this.mats.vp : null,
      projX: this.projX,
      projY: this.projY,
      projR: this.projR,
      projValid: this.projValid,
    });
  }

  private project3D(): void {
    const layout = this.layout;
    if (!layout) return;
    const M = this.mats;
    const W = this.W;
    const H = this.H;
    const view = M.view;
    const scrub = this.state.scrub;
    for (let i = 0; i < layout.nodes.length; i++) {
      const n = layout.nodes[i];
      if (n.t > scrub + 1e-6) {
        this.projValid[i] = 0;
        continue;
      }
      if (!projectVPTo(M.vp, n.wx, n.wy, n.wz, W, H, this.scratch)) {
        this.projValid[i] = 0;
        continue;
      }
      const vz = view[2] * n.wx + view[6] * n.wy + view[10] * n.wz + view[14];
      const depth = Math.max(10, -vz);
      const pr = (n.r * (1 + 3.6 * n.glow) * M.f) / depth * 0.55;
      this.projX[i] = this.scratch[0];
      this.projY[i] = this.scratch[1];
      this.projR[i] = pr;
      this.projValid[i] = 1;
      this.hitR[i] = Math.max(12, pr * 1.2 + 6);
      this.score[i] = depth / 1000;
    }
  }

  private project2D(): void {
    const layout = this.layout;
    if (!layout) return;
    const W = this.W;
    const H = this.H;
    const z = z2v(this.cam2.zoom, W, H);
    const cx = W * ANCHOR_X;
    const cy = H * ANCHOR_Y;
    const scrub = this.state.scrub;
    for (let i = 0; i < layout.nodes.length; i++) {
      const n = layout.nodes[i];
      if (n.t > scrub + 1e-6) {
        this.projValid[i] = 0;
        continue;
      }
      this.projX[i] = cx + (n.x - this.cam2.x) * z;
      this.projY[i] = cy + (n.y - this.cam2.y) * z;
      this.projR[i] = n.r * z;
      this.projValid[i] = 1;
      this.hitR[i] = Math.max(13, n.r * z * 2.4 + 6);
      this.score[i] = 0;
    }
  }

  // ── Hit testing / camera actions ─────────────────────────────────────────

  hitTest(clientX: number, clientY: number): number {
    const layout = this.layout;
    if (!layout) return -1;
    const rect = this.stage.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const use3d = this.mode === "3d" && this.glOk;
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i < layout.nodes.length; i++) {
      if (!this.projValid[i]) continue;
      if (multFor(layout.nodes[i], this.state) < 0.4) continue;
      const dx = this.projX[i] - mx;
      const dy = this.projY[i] - my;
      const d = Math.hypot(dx, dy);
      const th = this.hitR[i];
      if (d >= th) continue;
      const score = use3d ? this.score[i] + (d / th) * 0.3 : d / th;
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  nodeScreenPosition(i: number): { x: number; y: number } | null {
    if (i < 0 || i >= this.projValid.length || !this.projValid[i]) return null;
    return { x: this.projX[i], y: this.projY[i] };
  }

  orbitBy(dx: number, dy: number): void {
    this.callbacks.onCameraMove?.();
    this.g3.yaw -= dx * 0.0055;
    this.g3.pitch = clamp(this.g3.pitch + dy * 0.0055, -PITCH_LIMIT, PITCH_LIMIT);
    this.requestRender();
  }

  panBy(dx: number, dy: number): void {
    this.callbacks.onCameraMove?.();
    if (this.mode === "2d" || !this.glOk) {
      const z = z2v(this.g2.zoom, this.W, this.H);
      this.g2.x -= dx / z;
      this.g2.y -= dy / z;
    } else {
      camBasis(this.g3, this.mats);
      const b = this.mats;
      const wpp = (2 * this.g3.dist * Math.tan(FOV / 2)) / this.H;
      this.g3.tx += -b.right[0] * dx * wpp + b.up[0] * dy * wpp;
      this.g3.ty += -b.right[1] * dx * wpp + b.up[1] * dy * wpp;
      this.g3.tz += -b.right[2] * dx * wpp + b.up[2] * dy * wpp;
    }
    this.requestRender();
  }

  zoomAt(mx: number, my: number, scale: number): void {
    this.callbacks.onCameraMove?.();
    if (this.mode === "2d" || !this.glOk) {
      const W = this.W;
      const H = this.H;
      const z = z2v(this.g2.zoom, W, H);
      const wx = this.g2.x + (mx - W * ANCHOR_X) / z;
      const wy = this.g2.y + (my - H * ANCHOR_Y) / z;
      const nz = clamp(this.g2.zoom * scale, CAM2_MIN, CAM2_MAX);
      this.g2.zoom = nz;
      this.g2.x = wx - (mx - W * ANCHOR_X) / z2v(nz, W, H);
      this.g2.y = wy - (my - H * ANCHOR_Y) / z2v(nz, W, H);
    } else {
      const W = this.W;
      const H = this.H;
      camBasis(this.g3, this.mats);
      const b = this.mats;
      const tan = Math.tan(FOV / 2);
      const aspect = W / H;
      const nx = ((mx / W) * 2 - 1) * aspect * tan;
      const ny = (1 - (my / H) * 2) * tan;
      let rdx = b.fwd[0] + b.right[0] * nx + b.up[0] * ny;
      let rdy = b.fwd[1] + b.right[1] * nx + b.up[1] * ny;
      let rdz = b.fwd[2] + b.right[2] * nx + b.up[2] * ny;
      const rl = Math.hypot(rdx, rdy, rdz) || 1;
      rdx /= rl;
      rdy /= rl;
      rdz /= rl;
      const denom = rdx * b.fwd[0] + rdy * b.fwd[1] + rdz * b.fwd[2];
      const t = this.g3.dist / Math.max(0.15, denom);
      const px = b.eye[0] + rdx * t;
      const py = b.eye[1] + rdy * t;
      const pz = b.eye[2] + rdz * t;
      const s = clamp(this.g3.dist / scale, DIST_MIN, DIST_MAX) / this.g3.dist;
      this.g3.tx = px + (this.g3.tx - px) * s;
      this.g3.ty = py + (this.g3.ty - py) * s;
      this.g3.tz = pz + (this.g3.tz - pz) * s;
      this.g3.dist *= s;
    }
    this.requestRender();
  }

  zoomStep(factor: number): void {
    this.zoomAt(this.W / 2, this.H / 2, factor);
  }

  resetView(silent = false): void {
    this.callbacks.onCameraMove?.();
    Object.assign(this.g3, CAM3_DEFAULT);
    Object.assign(this.g2, CAM2_DEFAULT);
    this.emitHover(-1, null);
    this.callbacks.onReset?.(silent);
    this.requestRender();
  }

  flyToNode(i: number): void {
    const n = this.layout?.nodes[i];
    if (!n) return;
    this.callbacks.onCameraMove?.();
    if (this.mode === "2d" || !this.glOk) {
      this.g2.x = n.x;
      this.g2.y = n.y;
      this.g2.zoom = 3.2;
    } else {
      this.g3.tx = n.wx;
      this.g3.ty = n.wy;
      this.g3.tz = n.wz;
      this.g3.dist = 280;
    }
    this.requestRender();
  }

  flyToRegion(i: number): void {
    const reg = this.layout?.regions[i];
    if (!reg) return;
    this.callbacks.onCameraMove?.();
    if (this.mode === "2d" || !this.glOk) {
      this.g2.x = reg.cx;
      this.g2.y = reg.cy;
      this.g2.zoom = 1.9;
    } else {
      this.g3.tx = reg.cx;
      this.g3.ty = -reg.cy;
      this.g3.tz = reg.cz;
      this.g3.dist = 360;
    }
    this.requestRender();
  }

  exportPng(): string | null {
    if (!this.layout) return null;
    try {
      this.renderFrame(performance.now());
      if (this.mode === "3d" && this.glOk) return this.canvas3d.toDataURL("image/png");
      return this.canvas2d.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  // ── Pointer / wheel / keyboard controls ──────────────────────────────────

  private inOverlay(target: EventTarget | null): boolean {
    const el = target as Element | null;
    return !!(el && el.closest && el.closest(this.overlaySelector));
  }

  private eventPos(ev: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.stage.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  private emitHover(index: number, pos: { x: number; y: number } | null): void {
    if (index === this.hoverSent && index < 0) return;
    this.hoverSent = index;
    this.hoverSentX = pos?.x ?? 0;
    this.hoverSentY = pos?.y ?? 0;
    this.stage.style.cursor = index >= 0 ? "pointer" : "";
    this.callbacks.onHover?.(index, pos);
  }

  private onPointerDown = (ev: PointerEvent): void => {
    if (this.inOverlay(ev.target)) return;
    try {
      this.stage.setPointerCapture(ev.pointerId);
    } catch {
      /* synthetic pointers have no capture */
    }
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pointers.size === 2) {
      const pts = [...this.pointers.values()];
      this.pinch = {
        dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        cx: (pts[0].x + pts[1].x) / 2,
        cy: (pts[0].y + pts[1].y) / 2,
      };
      this.drag = null;
      return;
    }
    const panMode = ev.button === 2 || ev.button === 1 || this.space;
    if (this.space) this.spaceUsed = true;
    const type: "orbit" | "pan" = this.mode === "2d" || !this.glOk || panMode ? "pan" : "orbit";
    this.drag = { type, x: ev.clientX, y: ev.clientY, moved: false, id: ev.pointerId };
  };

  private onPointerMove = (ev: PointerEvent): void => {
    if (!this.drag && this.pointers.size === 0 && this.inOverlay(ev.target)) {
      const el = ev.target as Element | null;
      const overCard = !!(el && el.closest && el.closest(".hover-card"));
      if (this.hoverSent >= 0 && !overCard) this.emitHover(-1, null);
      return;
    }
    if (this.pointers.has(ev.pointerId)) this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pointers.size === 2 && this.pinch) {
      const pts = [...this.pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const cx = (pts[0].x + pts[1].x) / 2;
      const cy = (pts[0].y + pts[1].y) / 2;
      const r = this.stage.getBoundingClientRect();
      if (this.pinch.dist > 0) this.zoomAt(cx - r.left, cy - r.top, dist / this.pinch.dist);
      this.panBy(cx - this.pinch.cx, cy - this.pinch.cy);
      this.pinch = { dist, cx, cy };
      this.emitHover(-1, null);
      return;
    }
    if (this.drag) {
      const dx = ev.clientX - this.drag.x;
      const dy = ev.clientY - this.drag.y;
      if (!this.drag.moved && Math.hypot(dx, dy) > 3) {
        this.drag.moved = true;
        this.emitHover(-1, null);
      }
      if (this.drag.moved) {
        if (this.drag.type === "orbit") this.orbitBy(dx, dy);
        else this.panBy(dx, dy);
        this.drag.x = ev.clientX;
        this.drag.y = ev.clientY;
      }
      return;
    }
    const hit = this.hitTest(ev.clientX, ev.clientY);
    if (hit !== this.hoverSent) {
      this.emitHover(hit, hit >= 0 ? this.nodeScreenPosition(hit) : null);
    } else if (hit >= 0) {
      const p = this.nodeScreenPosition(hit);
      if (p && (Math.abs(p.x - this.hoverSentX) > 3 || Math.abs(p.y - this.hoverSentY) > 3)) {
        this.emitHover(hit, p);
      }
    }
  };

  private onPointerUp = (ev: PointerEvent): void => {
    const wasClick = !!(this.drag && !this.drag.moved && this.drag.id === ev.pointerId);
    this.pointers.delete(ev.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (wasClick) {
      const hit = this.hitTest(ev.clientX, ev.clientY);
      if (hit >= 0) {
        // Wait out the double-click window: a single click opens the note,
        // a double-click cancels it and flies in instead.
        this.pendingClick = hit;
        if (this.clickTimer) window.clearTimeout(this.clickTimer);
        this.clickTimer = window.setTimeout(() => {
          this.clickTimer = 0;
          const idx = this.pendingClick;
          this.pendingClick = -1;
          if (idx >= 0) this.callbacks.onClickNode?.(idx);
        }, 250);
      } else if (this.callbacks.onEmptyClick) {
        this.callbacks.onEmptyClick();
      } else if (this.state.mode !== "all") {
        this.callbacks.onClearIsolation?.();
      }
    }
    if (this.drag && this.drag.id === ev.pointerId) this.drag = null;
  };

  private onPointerCancel = (ev: PointerEvent): void => {
    this.pointers.delete(ev.pointerId);
    this.pinch = null;
    this.drag = null;
  };

  private onPointerLeave = (): void => {
    if (!this.drag) this.emitHover(-1, null);
  };

  private onWheel = (ev: WheelEvent): void => {
    if (this.inOverlay(ev.target)) return;
    ev.preventDefault();
    const pos = this.eventPos(ev);
    const d = ev.deltaMode === 1 ? ev.deltaY * 18 : ev.deltaY;
    const f = Math.exp(-clamp(d, -280, 280) * (ev.ctrlKey ? 0.011 : 0.0014));
    this.zoomAt(pos.x, pos.y, f);
    this.emitHover(-1, null);
  };

  private onContextMenu = (ev: MouseEvent): void => {
    if (!this.inOverlay(ev.target)) ev.preventDefault();
  };

  private onDragStart = (ev: DragEvent): void => {
    if (!this.inOverlay(ev.target)) ev.preventDefault();
  };

  private onDblClick = (ev: MouseEvent): void => {
    if (this.inOverlay(ev.target)) return;
    if (this.clickTimer) {
      window.clearTimeout(this.clickTimer);
      this.clickTimer = 0;
    }
    this.pendingClick = -1;
    const hit = this.hitTest(ev.clientX, ev.clientY);
    if (hit >= 0) {
      this.flyToNode(hit);
      this.callbacks.onFlyIn?.(hit);
      this.emitHover(-1, null);
    } else {
      this.resetView(true);
    }
  };

  private onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.code !== "Space" && ev.key !== " ") return;
    if (isTyping(ev.target)) return;
    ev.preventDefault();
    if (!ev.repeat) {
      this.space = true;
      this.spaceUsed = false;
    }
  };

  private onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.code !== "Space" && ev.key !== " ") return;
    if (!this.space) return;
    this.space = false;
    if (!this.spaceUsed) this.callbacks.onSpaceTap?.();
    this.spaceUsed = false;
  };

  private onBlur = (): void => {
    this.space = false;
    this.spaceUsed = false;
  };

  private attach(): void {
    if (this.attached) return;
    this.attached = true;
    const s = this.stage;
    s.addEventListener("pointerdown", this.onPointerDown);
    s.addEventListener("pointermove", this.onPointerMove);
    s.addEventListener("pointerup", this.onPointerUp);
    s.addEventListener("pointercancel", this.onPointerCancel);
    s.addEventListener("pointerleave", this.onPointerLeave);
    s.addEventListener("wheel", this.onWheel, { passive: false });
    s.addEventListener("contextmenu", this.onContextMenu);
    s.addEventListener("dblclick", this.onDblClick);
    s.addEventListener("dragstart", this.onDragStart);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
  }

  private detach(): void {
    if (!this.attached) return;
    this.attached = false;
    const s = this.stage;
    s.removeEventListener("pointerdown", this.onPointerDown);
    s.removeEventListener("pointermove", this.onPointerMove);
    s.removeEventListener("pointerup", this.onPointerUp);
    s.removeEventListener("pointercancel", this.onPointerCancel);
    s.removeEventListener("pointerleave", this.onPointerLeave);
    s.removeEventListener("wheel", this.onWheel);
    s.removeEventListener("contextmenu", this.onContextMenu);
    s.removeEventListener("dblclick", this.onDblClick);
    s.removeEventListener("dragstart", this.onDragStart);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.drag = null;
    this.pointers.clear();
    this.pinch = null;
    this.space = false;
    this.stage.style.cursor = "";
  }

  dispose(): void {
    if (this.clickTimer) window.clearTimeout(this.clickTimer);
    this.clickTimer = 0;
    this.pendingClick = -1;
    this.stop();
    this.detach();
    this.canvas3d.removeEventListener("webglcontextlost", this.onContextLost);
    this.gl.dispose();
    this.callbacks = {};
  }
}
