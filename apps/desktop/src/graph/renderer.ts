// GraphRenderer — ported from ZettelFlow's `wV` graph view component (main.js,
// ZettelFlow 3.8.5): owns the ZF camera + exponential ease, idle spin, hover
// picking (`V2e`), drag/orbit/pan/pinch/wheel, time-scrub appearing rings,
// layout ticking, the WebGL2 → Canvas2D fallback and the label overlay.
//
// React talks to it through useGraphRenderer(); Explore keeps its hover card,
// isolation, time slider, legend and 2D/Canopy toggle on top of this API.

import {
  buildMatrix,
  cloneCam,
  defaultCamera,
  dragCamera,
  easeCamera,
  pixelFocal,
  frameCamera,
  frameTree,
  layoutRadius,
  maxDistFor,
  projectPoint,
  spinCamera,
  zoomAtPointer,
  zoomCamera,
  type Cam3,
  type CamGoal,
} from "./camera";
import { buildTheme, type ZfTheme } from "./color";
import { createC2dBackend, type Canvas2DRenderer } from "./canvas2d";
import { createGlBackend, type Gl3dRenderer, type GlFrame } from "./gl3d";
import { LabelRenderer, type OverlayFrame } from "./labels";
import {
  computeBounds,
  createForceLayout,
  type Bounds,
  type ForceLayout,
  type GraphLayout,
  type ZfScene,
} from "./layout";
import {
  computePaint,
  createBuffers,
  emptyBuffers,
  emptyNebulae,
  pickNode,
  rankNodes,
  updateNebulae,
  type Nebulae,
  type PaintBuffers,
  type PaintState,
} from "./paint";
import { DEFAULT_OPTIONS, DEFAULT_VIEW, type GraphMode, type GraphOptions, type GraphViewState } from "./view";
import { clusterGoal } from "./focus";
import { bindTouchPointers } from "../lib/touch";
import { bindTrackpadGestures } from "../lib/trackpad";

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
  onDoubleClick?: (index: number) => void;
  onHoverMove?: (index: number, pos: { x: number; y: number }) => void;
  onCameraSettled?: () => void;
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
  x: number;
  y: number;
  from: Cam3;
  moved: boolean;
  pan: boolean;
  id: number;
}

// Pointer Events for mouse/pen; the Touch Event adapter (lib/touch.ts) calls
// the same handlers with this shape so fingers work without Pointer Events.
interface PtrEvt {
  pointerId: number;
  clientX: number;
  clientY: number;
  button: number;
  shiftKey: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  pointerType?: string;
  target: EventTarget | null;
  preventDefault?: () => void;
}

interface PinchState {
  d: number;
  dist: number;
  midX: number;
  midY: number;
  from: Cam3;
}

const TAP_DELAY_MS = 260;
const DOUBLE_TAP_MS = 380;
const DOUBLE_TAP_SLOP = 30;
const LONG_PRESS_MS = 480;
const LONG_PRESS_SLOP = 6;

const EMPTY_DIR = new Uint8Array(0);
const EMPTY_EDGE = new Uint32Array(0);
const SPIN_WINDOW_MS = 2600;
const FRAME_MARGIN = 300;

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
  private c2: Canvas2DRenderer | null;
  private gl: Gl3dRenderer | null;
  private labels: LabelRenderer;
  private glOk: boolean;
  private mode: GraphMode;

  private layout: GraphLayout | null = null;
  private scene: ZfScene | null = null;
  private positions: Float32Array = new Float32Array(0);
  private positionsVersion = 0;
  private paint: PaintBuffers = emptyBuffers();
  private paintVersion = 0;
  private paintDirty = false;
  private edgeIndex = new Uint32Array(0);
  private edgeVersion = 0;
  private nebulae: Nebulae = emptyNebulae();
  private bounds: Bounds | null = null;
  private force: ForceLayout | null = null;
  private layoutRunning = false;
  private frameBuf: Float32Array = new Float32Array(0);
  private freshRings: { i: number; seed: number }[] = [];

  private view: GraphViewState = { ...DEFAULT_VIEW };
  private options: GraphOptions = { ...DEFAULT_OPTIONS };
  private paintState: PaintState = {
    lit: null,
    focus: null,
    fade: 0,
    colorBy: "role",
    timeCursor: Infinity,
    edgeAsk: null,
    hubs: new Set(),
    tree: true,
  };
  private fade = 0;
  private ranked: number[] = [];
  private hover: number | null = null;
  private marked = new Set<number>();
  private appearing = new Map<number, number>();
  private theme: ZfTheme = buildTheme(false);
  private fontFamilyCache = "";

  private camera: Cam3 = defaultCamera(false);
  private goal: CamGoal | null = null;
  /** Node the view is focused on (-1 none) — drives the selection tween. */
  private focusIndex = -1;
  /** Camera pose (and pending goal, if any) captured when focus began; the
   *  view eases back to it the same way when the focus is released. */
  private savedCam: { cam: Cam3; goal: CamGoal | null } | null = null;
  private matrix = new Float32Array(16);
  private spinUntil = 0;
  private spinInit = false;
  private framedOnce = false;
  private ownerFramed = false;

  private width = 1;
  private height = 1;
  private dpr = 1;
  private glDpr = 1;
  private software = false;
  private slowFrames = 0;
  private reduced = false;
  private active = false;
  private raf = 0;
  private lastT = 0;
  private fpsFrames = 0;
  private fpsAcc = 0;
  private lastReadout = "";
  private drawCalls = 0;
  private dirtyDraw = true;
  private rendering = false;
  private needRender = false;

  private attached = false;
  private drag: DragState | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: PinchState | null = null;
  private space = false;
  private spaceUsed = false;
  private pendingPointer: { x: number; y: number } | null = null;
  private clickTimer = 0;
  private pendingClick = -1;
  private touchTap: { t: number; x: number; y: number } | null = null;
  private longPressTimer = 0;
  private detachTouch: (() => void) | null = null;
  private detachTrackpad: (() => void) | null = null;

  constructor(init: GraphRendererInit) {
    this.canvas2d = init.canvas2d;
    this.canvas3d = init.canvas3d;
    this.stage = init.stage;
    this.overlaySelector = init.overlaySelector;
    this.callbacks = init.callbacks ?? {};
    this.labels = new LabelRenderer(init.labels);
    this.c2 = createC2dBackend(init.canvas2d);
    this.gl = createGlBackend(init.canvas3d);
    this.software = !!this.gl?.software;
    this.glOk = !!this.gl;
    this.mode = this.glOk ? "3d" : "2d";
    this.camera = defaultCamera(this.mode === "2d");
    this.canvas3d.addEventListener("webglcontextlost", this.onContextLost);
  }

  private onContextLost = (ev: Event): void => {
    ev.preventDefault();
    this.glOk = false;
    this.mode = "2d";
    this.camera.flat = true;
    this.goal = null;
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
    const z = 820 / Math.max(1, this.camera.dist);
    return `${z.toFixed(1)}×`;
  }

  getCamera() {
    const g = this.goal ?? {};
    return {
      mode: this.mode,
      cam3: { ...this.camera },
      goal3: { ...this.camera, ...g },
      cam2: { x: this.camera.tx, y: this.camera.tz, zoom: 820 / Math.max(1, this.camera.dist) },
      goal2: { x: g.tx ?? this.camera.tx, y: g.tz ?? this.camera.tz, zoom: 820 / Math.max(1, g.dist ?? this.camera.dist) },
      size: [this.width, this.height] as [number, number],
    };
  }

  // ── State ────────────────────────────────────────────────────────────────

  setLayout(layout: GraphLayout | null): void {
    this.layout = layout;
    this.force = null;
    this.layoutRunning = false;
    this.ownerFramed = false;
    this.focusIndex = -1;
    this.savedCam = null;
    if (!layout) {
      this.scene = null;
      this.positions = new Float32Array(0);
      this.paint = emptyBuffers();
      this.edgeIndex = new Uint32Array(0);
      this.nebulae = emptyNebulae();
      this.bounds = null;
      this.positionsVersion++;
      this.edgeVersion++;
      this.paintVersion++;
      this.paintDirty = false;
      this.requestRender();
      return;
    }
    const scene = layout.scene;
    this.scene = scene;
    this.positions = layout.positions;
    this.positionsVersion++;
    this.paint = createBuffers(scene.n, scene.edges.length / 2, 0);
    this.paintVersion++;
    this.paintDirty = true;
    this.edgeIndex = scene.edges.slice();
    this.edgeVersion++;
    this.frameBuf = new Float32Array(Math.max(3, scene.n * 3));
    this.paintState = { ...this.paintState, hubs: new Set(scene.hubs.slice(0, 14)), tree: layout.tree };
    this.hover = null;
    this.marked.clear();
    this.ranked = [];
    this.appearing.clear();
    this.freshRings = layout.nodes.filter((n) => n.fresh).map((n) => ({ i: n.i, seed: n.freshSeed }));
    if (!this.framedOnce) {
      this.camera.dist = layoutRadius(scene.n) * 2.6;
      this.framedOnce = true;
    }
    if (layout.needsSim) {
      this.force = createForceLayout({
        n: scene.n,
        edges: scene.edges,
        community: scene.community,
        communityCount: scene.communities.length,
        initial: this.positions,
        alpha: 1,
        seed: layout.seed,
      });
      this.layoutRunning = true;
      this.updateBounds();
    } else {
      this.updateBounds();
      this.settled(false);
    }
    this.applyView();
    this.requestRender();
  }

  setView(partial: Partial<GraphViewState>): void {
    const prev = this.view;
    this.view = { ...prev, ...partial };
    if (this.view.day !== prev.day) {
      this.theme = buildTheme(this.view.day);
      this.paintDirty = true;
    }
    if (this.view.reduced !== prev.reduced) {
      this.reduced = this.view.reduced;
      if (this.reduced) {
        this.stop();
      } else if (this.active) {
        this.start();
      }
    }
    this.applyView();
    this.requestRender();
  }

  setOptions(partial: Partial<GraphOptions>): void {
    const prev = this.options;
    this.options = { ...prev, ...partial };
    if (this.options.colourBy !== prev.colourBy) {
      this.paintState = { ...this.paintState, colorBy: this.options.colourBy };
      this.paintDirty = true;
      this.refreshNebulae();
    }
    if (this.options.edges !== prev.edges) this.edgeVersion++;
    this.requestRender();
  }

  setMode(mode: GraphMode): boolean {
    if (mode === "3d" && !this.glOk) return false;
    if (this.mode === mode) return true;
    this.mode = mode;
    const flat = mode === "2d";
    if (this.camera.flat !== flat) {
      this.camera.flat = flat;
      this.goal = null;
      this.savedCam = null;
      this.focusIndex = -1;
      this.spinUntil = 0;
      this.frameAll(true);
    }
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
      if (!this.reduced && !this.spinInit) {
        this.spinInit = true;
        this.spinUntil = performance.now() + SPIN_WINDOW_MS;
      }
      if (this.reduced) this.renderOnce();
      else {
        // Paint once synchronously so the first composited frame after a tab
        // switch is the graph, never a blank canvas.
        this.dirtyDraw = false;
        this.renderNow(performance.now());
        this.start();
      }
    } else {
      this.stop();
      this.detach();
    }
  }

  private applyView(): void {
    const v = this.view;
    const scene = this.scene;
    const layout = this.layout;
    let lit: Set<number> | null = null;
    let focus: Set<number> | null = null;
    let edgeAsk: "bridges" | "contradicts" | null = null;
    if (scene && layout) {
      if (v.mode === "region" && v.region >= 0 && layout.regions[v.region]) {
        lit = new Set(layout.regions[v.region].members);
      } else if (v.mode === "node" && v.focus >= 0 && v.focus < scene.n) {
        focus = new Set([v.focus, ...layout.nodes[v.focus].adj]);
      } else if ((v.mode === "ask" || v.mode === "role" || v.mode === "tag") && v.highlight) {
        lit = v.highlight;
        edgeAsk = v.edgeAsk ?? null;
      }
    }
    const timeCursor = scene && layout ? (v.scrub >= 0.999 ? Infinity : layout.minCreated + (layout.maxCreated - layout.minCreated) * v.scrub) : Infinity;
    const prevCursor = this.paintState.timeCursor;
    if (scene && !v.reduced && timeCursor > prevCursor) {
      const now = performance.now();
      for (let i = 0; i < scene.n; i++) {
        const c = scene.created[i];
        if (c > prevCursor && c <= timeCursor) this.appearing.set(i, now);
      }
    }
    this.paintState = { ...this.paintState, lit, focus, edgeAsk, timeCursor };
    const rankedSet = focus ?? lit;
    this.ranked = rankedSet && scene ? rankNodes(rankedSet, scene.degree) : [];
    this.paintDirty = true;
    this.refreshNebulae();
    this.applyFocusTransition(scene && layout && v.mode === "node" && v.focus >= 0 && v.focus < scene.n ? v.focus : -1);
  }

  /** ZF `setStep`: focusing a node tweens the camera onto its local cluster
   *  (same-region 1-hop neighbourhood, min 420, shifted 1.2 by a pinned card);
   *  releasing the focus eases back to the view it came from. Walking focus
   *  from node to node keeps the original saved view, so backing out always
   *  returns to the pre-focus frame. */
  private applyFocusTransition(next: number): void {
    const prev = this.focusIndex;
    if (next === prev) return;
    if (next >= 0) {
      if (prev < 0) this.savedCam = { cam: cloneCam(this.camera), goal: this.goal ? { ...this.goal } : null };
      this.focusIndex = next;
      this.frameCluster(next);
      return;
    }
    this.focusIndex = -1;
    const saved = this.savedCam;
    this.savedCam = null;
    if (!saved || this.view.mode !== "all") return;
    const goal: CamGoal = saved.goal ?? saved.cam;
    this.ownerFramed = true;
    this.spinUntil = 0;
    if (this.reduced) {
      easeCamera(this.camera, goal, 1e6, true);
      this.goal = null;
    } else {
      this.goal = goal;
    }
    this.requestRender();
  }

  private frameCluster(i: number): void {
    const layout = this.layout;
    if (!layout) return;
    const goal = clusterGoal(layout, i, this.camera, this.view.cardOpen);
    if (!goal) return;
    this.ownerFramed = true;
    this.spinUntil = 0;
    if (this.reduced) {
      easeCamera(this.camera, goal, 1e6, true);
      this.goal = null;
    } else {
      this.goal = goal;
    }
    this.requestRender();
  }

  // ── Sizing / loop ────────────────────────────────────────────────────────

  resize(): void {
    const rect = this.stage.getBoundingClientRect();
    this.width = Math.max(1, Math.round(rect.width));
    this.height = Math.max(1, Math.round(rect.height));
    const rawDpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = rawDpr;
    this.glDpr = this.software ? Math.min(rawDpr, 0.3) : rawDpr;
    this.c2?.resize(this.width, this.height, rawDpr);
    this.gl?.resize(this.width, this.height, this.glDpr);
    this.labels.resize(this.width, this.height, rawDpr);
    this.fontFamilyCache = "";
    this.requestRender();
  }

  start(): void {
    if (this.raf || !this.active || this.reduced) return;
    this.lastT = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.lastT = 0;
  }

  private requestRender(): void {
    this.dirtyDraw = true;
    if (!this.active) return;
    if (this.reduced) {
      if (this.rendering) {
        this.needRender = true;
        return;
      }
      this.renderOnce();
      return;
    }
    if (!this.raf) this.start();
  }

  private renderOnce(): void {
    if (!this.active) return;
    let guard = 0;
    do {
      this.needRender = false;
      this.rendering = true;
      if (this.pendingPointer) {
        const p = this.pendingPointer;
        this.pendingPointer = null;
        this.setHoverInternal(this.pickAt(p.x, p.y));
      }
      if (this.goal) {
        easeCamera(this.camera, this.goal, 1e6, true);
        this.goal = null;
        this.afterCameraStep();
      }
      this.fade = this.paintState.focus || this.paintState.lit ? 1 : 0;
      if (this.layoutRunning && this.force) {
        let n = 0;
        while (!this.force.settled() && n++ < 600) this.force.tick();
        this.positionsVersion++;
        this.updateBounds();
        this.layoutRunning = false;
        this.force = null;
        this.settled(true);
      }
      this.renderNow(0);
      this.rendering = false;
    } while (this.needRender && guard++ < 3);
    this.emitStats(true);
  }

  private frame = (now: number): void => {
    if (!this.active) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = this.lastT ? Math.min(64, Math.max(0, now - this.lastT)) : 16;
    this.lastT = now;
    this.watchSlowFrames(dt);
    this.tickStep(dt, now);
    this.fpsFrames++;
    this.fpsAcc += dt;
    if (this.fpsAcc >= 500) {
      const fps = Math.round((1000 * this.fpsFrames) / this.fpsAcc);
      this.fpsFrames = 0;
      this.fpsAcc = 0;
      this.emitStats(false, fps);
    }
  };

  private watchSlowFrames(dt: number): void {
    if (this.software || !this.gl || !this.glOk) return;
    if (dt > 28) {
      this.slowFrames++;
      if (this.slowFrames >= 24) {
        this.slowFrames = 0;
        this.software = true;
        this.gl.enableLowPower();
        const rawDpr = Math.min(2, window.devicePixelRatio || 1);
        this.glDpr = Math.min(rawDpr, 0.3);
        this.gl.resize(this.width, this.height, this.glDpr);
      }
    } else if (this.slowFrames > 0) {
      this.slowFrames = Math.max(0, this.slowFrames - 1);
    }
  }

  private tickStep(dt: number, now: number): void {
    const targetFade = this.paintState.focus || this.paintState.lit ? 1 : 0;
    const moving =
      !!this.goal ||
      (this.spinUntil > now && !this.camera.flat && !this.drag) ||
      this.layoutRunning ||
      this.paintDirty ||
      !!this.pendingPointer ||
      !!this.drag ||
      this.dirtyDraw ||
      Math.abs(this.fade - targetFade) > 0.002;
    if (!moving) {
      // Idle means zero frames: the scene has settled, so park the loop until
      // the next interaction calls requestRender().
      this.stop();
      this.fpsFrames = 0;
      this.fpsAcc = 0;
      return;
    }
    if (this.pendingPointer) {
      const p = this.pendingPointer;
      this.pendingPointer = null;
      this.setHoverInternal(this.pickAt(p.x, p.y));
    }
    if (this.goal) {
      this.goal = easeCamera(this.camera, this.goal, dt, false);
      this.afterCameraStep();
    }
    if (this.spinUntil > now && !this.camera.flat && !this.drag) spinCamera(this.camera, dt);
    const target = this.paintState.focus || this.paintState.lit ? 1 : 0;
    if (Math.abs(this.fade - target) > 0.002) {
      this.fade += (target - this.fade) * Math.min(1, dt / 160);
      this.paintDirty = true;
    } else if (this.fade !== target) {
      this.fade = target;
      this.paintDirty = true;
    }
    if (this.layoutRunning && this.force) {
      const t0 = performance.now();
      while (performance.now() - t0 < 6 && !this.force.settled()) this.force.tick();
      this.positionsVersion++;
      this.updateBounds();
      if (this.force.settled()) {
        this.layoutRunning = false;
        this.force = null;
        this.settled(false);
      }
    }
    this.dirtyDraw = false;
    this.renderNow(this.reduced ? 0 : now);
  }

  /** Keep a pinned/open card on its node while the camera tweens, and tell
   *  the owner once the camera has come to rest. */
  private afterCameraStep(): void {
    const hi = this.effectiveHover();
    if (hi !== null) {
      const p = this.nodeScreenPosition(hi);
      if (p) this.callbacks.onHoverMove?.(hi, p);
    }
    if (this.goal === null) this.callbacks.onCameraSettled?.();
  }

  private emitStats(reduced: boolean, fps?: number): void {
    const layout = this.layout;
    this.callbacks.onStats?.({
      fps: reduced ? 0 : fps ?? this.getFps(),
      mode: this.mode,
      renderer: this.mode === "3d" && this.glOk ? "WebGL2" : "Canvas2D",
      drawCalls: this.drawCalls,
      nodes: layout?.nodes.length ?? 0,
      edges: layout?.edges.length ?? 0,
      reduced,
    });
  }

  private updateReadout(): void {
    const readout = this.getZoomReadout();
    if (readout !== this.lastReadout) {
      this.lastReadout = readout;
      this.callbacks.onCamera?.(readout);
    }
  }

  private updateBounds(): void {
    if (!this.scene) return;
    this.bounds = computeBounds(this.scene, this.positions);
    this.refreshNebulae();
  }

  private refreshNebulae(): void {
    if (!this.scene || !this.bounds) return;
    this.nebulae = updateNebulae(this.nebulae, this.scene, this.bounds, this.theme, this.paintState, this.fade);
  }

  private settled(instant: boolean): void {
    if (this.ownerFramed) return;
    this.ownerFramed = true;
    this.frameAll(instant);
  }

  private frameIndices(indices: number[] | null, opts: { min?: number; instant?: boolean }): void {
    const scene = this.scene;
    if (!scene) return;
    let arr = this.positions;
    let count = scene.n;
    if (indices) {
      count = 0;
      if (this.frameBuf.length < Math.max(3, indices.length * 3)) this.frameBuf = new Float32Array(indices.length * 3);
      for (const i of indices) {
        if (i < 0 || i >= scene.n) continue;
        this.frameBuf[count * 3] = this.positions[i * 3];
        this.frameBuf[count * 3 + 1] = this.positions[i * 3 + 1];
        this.frameBuf[count * 3 + 2] = this.positions[i * 3 + 2];
        count++;
      }
      arr = this.frameBuf;
    }
    const goal = this.layout?.tree
      ? frameTree(this.camera, arr, count, this.width, this.height, { min: opts.min })
      : frameCamera(this.camera, arr, count, { min: opts.min });
    if (!goal) return;
    this.ownerFramed = true;
    this.spinUntil = 0;
    if (opts.instant || this.reduced) {
      easeCamera(this.camera, goal, 1e6, true);
      this.goal = null;
    } else {
      this.goal = goal;
    }
    this.requestRender();
  }

  private frameAll(instant = false): void {
    this.frameIndices(null, { min: FRAME_MARGIN, instant });
  }

  private fontFamily(): string {
    if (!this.fontFamilyCache) {
      try {
        this.fontFamilyCache = window.getComputedStyle(this.stage).fontFamily || "sans-serif";
      } catch {
        this.fontFamilyCache = "sans-serif";
      }
    }
    return this.fontFamilyCache;
  }

  private effectiveHover(): number | null {
    const scene = this.scene;
    if (!scene) return null;
    if (this.view.hover >= 0 && this.view.hover < scene.n) return this.view.hover;
    return this.hover;
  }

  private renderNow(time: number): void {
    const scene = this.scene;
    if (this.paintDirty && scene) {
      computePaint(scene, this.theme, { ...this.paintState, fade: this.fade }, this.paint);
      this.paintVersion++;
      this.paintDirty = false;
      this.refreshNebulae();
    }
    buildMatrix(this.camera, this.width, this.height, this.matrix);
    const frame: GlFrame = {
      width: this.width,
      height: this.height,
      dpr: this.dpr,
      camera: this.camera,
      matrix: this.matrix,
      theme: this.theme,
      n: scene ? scene.n : 0,
      positions: this.positions,
      positionsVersion: this.positionsVersion,
      paint: this.paint,
      paintVersion: this.paintVersion,
      edgeIndex: this.options.edges ? this.edgeIndex : EMPTY_EDGE,
      edgeDir: this.options.edges && scene ? scene.edgeDir : EMPTY_DIR,
      edgeVersion: this.edgeVersion,
      nebulae: this.nebulae,
      stars: this.theme.dark,
      time,
    };
    if (this.mode === "3d" && this.glOk && this.gl && this.gl.isLost) {
      this.glOk = false;
      this.mode = "2d";
      this.camera.flat = true;
      this.callbacks.onFallback?.();
    }
    let draws = 0;
    try {
      if (this.mode === "3d" && this.glOk && this.gl) {
        this.gl.render(frame);
        draws = this.gl.drawCalls;
      } else if (this.c2) {
        this.c2.render(frame);
        draws = this.c2.drawCalls;
      }
    } catch (err) {
      console.warn("[graph] frame failed; using the 2D canvas", err);
      this.glOk = false;
      this.mode = "2d";
      this.camera.flat = true;
      this.callbacks.onFallback?.();
    }
    this.drawCalls = draws;

    const overlay: OverlayFrame = {
      width: this.width,
      height: this.height,
      dpr: this.dpr,
      theme: this.theme,
      camera: this.camera,
      matrix: this.matrix,
      scene,
      positions: this.positions,
      paint: this.paint,
      bounds: this.bounds,
      nebulae: this.nebulae,
      hover: this.effectiveHover(),
      marked: this.marked,
      ranked: this.ranked,
      hubs: scene ? scene.hubs : [],
      density: this.options.labels,
      appearing: this.appearing,
      time,
      reduced: this.reduced,
      fontFamily: this.fontFamily(),
      fresh: this.freshRings,
      rings: this.options.rings,
      now: time,
    };
    this.labels.draw(overlay);
    this.updateReadout();
  }

  // ── Picking / camera actions ─────────────────────────────────────────────

  private pickAt(px: number, py: number): number | null {
    const scene = this.scene;
    if (!scene) return null;
    buildMatrix(this.camera, this.width, this.height, this.matrix);
    const litFilter = this.paintState.focus === null && this.paintState.lit !== null && this.fade > 0.5 ? this.paintState.lit : null;
    return pickNode(
      this.matrix,
      this.camera,
      this.positions,
      this.paint.nodeColor,
      scene.degree,
      scene.n,
      px,
      py,
      this.width,
      this.height,
      litFilter,
    );
  }

  hitTest(clientX: number, clientY: number): number {
    const rect = this.stage.getBoundingClientRect();
    const hit = this.pickAt(clientX - rect.left, clientY - rect.top);
    return hit === null ? -1 : hit;
  }

  nodeScreenPosition(i: number): { x: number; y: number } | null {
    const scene = this.scene;
    if (!scene || i < 0 || i >= scene.n) return null;
    buildMatrix(this.camera, this.width, this.height, this.matrix);
    const p = projectPoint(this.matrix, this.camera, this.positions[i * 3], this.positions[i * 3 + 1], this.positions[i * 3 + 2], this.width, this.height);
    return p ? { x: p.x, y: p.y } : null;
  }

  orbitBy(dx: number, dy: number): void {
    this.callbacks.onCameraMove?.();
    dragCamera(this.camera, cloneCam(this.camera), dx, dy, false);
    this.goal = null;
    this.requestRender();
  }

  panBy(dx: number, dy: number): void {
    this.callbacks.onCameraMove?.();
    dragCamera(this.camera, cloneCam(this.camera), dx, dy, true);
    this.goal = null;
    this.requestRender();
  }

  zoomStep(factor: number): void {
    this.callbacks.onCameraMove?.();
    this.goal = null;
    this.spinUntil = 0;
    zoomCamera(this.camera, factor, maxDistFor(this.scene?.n ?? 100));
    this.requestRender();
  }

  resetView(silent = false): void {
    this.callbacks.onCameraMove?.();
    this.setHoverInternal(null);
    this.callbacks.onReset?.(silent);
    this.goal = null;
    this.savedCam = null;
    this.focusIndex = -1;
    this.frameAll(false);
  }

  flyToNode(i: number): void {
    this.callbacks.onCameraMove?.();
    this.frameIndices([i], { min: FRAME_MARGIN });
  }

  flyToRegion(i: number): void {
    this.callbacks.onCameraMove?.();
    const reg = this.layout?.regions[i];
    if (!reg || reg.members.length === 0) return;
    this.frameIndices(reg.members, { min: 360 });
  }

  /** Frame a note and its direct bonds — the local neighbourhood. */
  flyToNeighbourhood(i: number): void {
    this.callbacks.onCameraMove?.();
    const n = this.layout?.nodes[i];
    if (!n) return;
    this.frameIndices([i, ...n.adj], { min: 420 });
  }

  exportPng(): string | null {
    if (!this.scene) return null;
    try {
      this.renderNow(performance.now());
      const canvas = this.mode === "3d" && this.glOk ? this.canvas3d : this.canvas2d;
      return canvas.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  // ── Pointer / wheel / keyboard controls ──────────────────────────────────

  private inOverlay(target: EventTarget | null): boolean {
    const el = target as Element | null;
    return !!(el && el.closest && el.closest(this.overlaySelector));
  }

  private setHoverInternal(index: number | null): void {
    if (index === this.hover) return;
    this.hover = index;
    this.stage.style.cursor = index !== null ? "pointer" : "";
    const pos = index !== null ? this.nodeScreenPosition(index) : null;
    this.callbacks.onHover?.(index === null ? -1 : index, pos);
    this.requestRender();
  }

  private anchorPinch(): void {
    const pts = [...this.pointers.values()];
    if (pts.length < 2) {
      this.pinch = null;
      return;
    }
    this.pinch = {
      d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1,
      dist: this.camera.dist,
      midX: (pts[0].x + pts[1].x) / 2,
      midY: (pts[0].y + pts[1].y) / 2,
      from: cloneCam(this.camera),
    };
  }

  private clearLongPress(): void {
    if (this.longPressTimer) {
      window.clearTimeout(this.longPressTimer);
      this.longPressTimer = 0;
    }
  }

  // Long-press on a node pins its card (same as hover + click on a mouse).
  private armLongPress(ev: PtrEvt): void {
    this.clearLongPress();
    const x = ev.clientX;
    const y = ev.clientY;
    this.longPressTimer = window.setTimeout(() => {
      this.longPressTimer = 0;
      const drag = this.drag;
      if (!drag || drag.moved || this.pointers.size !== 1) return;
      const rect = this.stage.getBoundingClientRect();
      const hit = this.pickAt(x - rect.left, y - rect.top);
      if (hit === null) return;
      drag.moved = true;
      if (this.clickTimer) {
        window.clearTimeout(this.clickTimer);
        this.clickTimer = 0;
      }
      this.pendingClick = -1;
      this.touchTap = null;
      this.setHoverInternal(hit);
      this.callbacks.onClickNode?.(hit);
    }, LONG_PRESS_MS);
  }

  private onPointerDown = (ev: PtrEvt): void => {
    if (this.inOverlay(ev.target)) return;
    const touch = ev.pointerType === "touch";
    if (touch && this.pointers.size >= 2) return;
    try {
      this.stage.setPointerCapture?.(ev.pointerId);
    } catch {
      /* synthetic pointers have no capture */
    }
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    this.spinUntil = 0;
    this.goal = null;
    if (this.pointers.size >= 2) {
      // Two fingers always navigate: (re)anchor so a third finger or a
      // lifted one never leaves a stale pinch distance behind.
      this.anchorPinch();
      this.drag = null;
      this.clearLongPress();
      return;
    }
    const pan = touch ? false : ev.shiftKey || ev.button === 1 || ev.button === 2 || this.space;
    if (this.space) this.spaceUsed = true;
    this.drag = { x: ev.clientX, y: ev.clientY, from: cloneCam(this.camera), moved: false, pan, id: ev.pointerId };
    if (touch) this.armLongPress(ev);
  };

  private onPointerMove = (ev: PtrEvt): void => {
    if (this.pointers.has(ev.pointerId)) this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pinch && this.pointers.size >= 2) {
      const pts = [...this.pointers.values()];
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      this.camera.dist = this.pinch.dist;
      // W47: two fingers pan by the midpoint delta…
      dragCamera(this.camera, this.pinch.from, midX - this.pinch.midX, midY - this.pinch.midY, true);
      // …and W49: pinch zooms around the midpoint of the two touches.
      const r = this.stage.getBoundingClientRect();
      const mx = midX - r.left;
      const my = midY - r.top;
      zoomAtPointer(this.camera, mx, my, this.width, this.height, this.pinch.d / d, maxDistFor(this.scene?.n ?? 100));
      this.callbacks.onCameraMove?.();
      this.requestRender();
      return;
    }
    if (this.drag) {
      const dx = ev.clientX - this.drag.x;
      const dy = ev.clientY - this.drag.y;
      if (!this.drag.moved) {
        const slop = ev.pointerType === "touch" ? LONG_PRESS_SLOP : 3;
        if (Math.abs(dx) + Math.abs(dy) > slop) {
          this.drag.moved = true;
          this.clearLongPress();
        }
      }
      if (this.drag.moved) {
        // W49: pan moves content 1:1 under the pointer (world-units per pixel
        // from the drag-start camera; flat mode keeps its own 1:1 scale).
        const o = this.drag.pan && !this.camera.flat ? this.drag.from.dist / pixelFocal(Math.max(1, this.width), Math.max(1, this.height)) : undefined;
        dragCamera(this.camera, this.drag.from, dx, dy, this.drag.pan, o);
        this.stage.classList.add("graph-dragging");
        if (this.hover !== null) this.setHoverInternal(null);
        this.callbacks.onCameraMove?.();
        this.requestRender();
      }
      return;
    }
    if (this.inOverlay(ev.target)) {
      const el = ev.target as Element | null;
      const overCard = !!(el && el.closest && el.closest(".hover-card"));
      if (!overCard && this.hover !== null) this.setHoverInternal(null);
      return;
    }
    const r = this.stage.getBoundingClientRect();
    this.pendingPointer = { x: ev.clientX - r.left, y: ev.clientY - r.top };
    this.requestRender();
  };

  private onPointerUp = (ev: PtrEvt, cancelled = false): void => {
    const touch = ev.pointerType === "touch";
    const drag = this.drag;
    const wasTap = !!(drag && !drag.moved && drag.id === ev.pointerId && !cancelled && ev.button !== 2);
    this.clearLongPress();
    this.pointers.delete(ev.pointerId);
    if (this.pointers.size >= 2) {
      this.anchorPinch();
    } else {
      this.pinch = null;
      if (touch && this.pointers.size === 1) {
        // One finger lifted after a pinch: the remaining finger keeps panning
        // and never turns into a tap or an orbit.
        const [id, rest] = [...this.pointers.entries()][0];
        this.drag = { x: rest.x, y: rest.y, from: cloneCam(this.camera), moved: true, pan: true, id };
        this.stage.classList.remove("graph-dragging");
        return;
      }
    }
    this.stage.classList.remove("graph-dragging");
    if (drag && drag.id === ev.pointerId) this.drag = null;
    if (!wasTap || this.pinch) return;
    const rect = this.stage.getBoundingClientRect();
    const hit = this.pickAt(ev.clientX - rect.left, ev.clientY - rect.top);
    if (touch) {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const prev = this.touchTap;
      const doubled = !!(
        prev &&
        now - prev.t <= DOUBLE_TAP_MS &&
        Math.abs(prev.x - ev.clientX) <= DOUBLE_TAP_SLOP &&
        Math.abs(prev.y - ev.clientY) <= DOUBLE_TAP_SLOP
      );
      if (this.clickTimer) {
        window.clearTimeout(this.clickTimer);
        this.clickTimer = 0;
      }
      const pending = this.pendingClick;
      this.pendingClick = -1;
      this.touchTap = doubled ? null : { t: now, x: ev.clientX, y: ev.clientY };
      if (doubled) {
        // The node under the second tap is the one focused by the first tap;
        // its index may have been renumbered when the isolation changed.
        const target = hit !== null ? hit : pending;
        if (target !== null) {
          this.callbacks.onDoubleClick?.(target);
          this.setHoverInternal(null);
          return;
        }
      }
      if (hit !== null) {
        this.pendingClick = hit;
        this.clickTimer = window.setTimeout(() => {
          this.clickTimer = 0;
          const idx = this.pendingClick;
          this.pendingClick = -1;
          if (idx >= 0) this.callbacks.onClickNode?.(idx);
        }, TAP_DELAY_MS);
        return;
      }
      this.touchTap = null;
      this.emptyTap();
      return;
    }
    if (hit !== null) {
      // W102: ⌘/Ctrl-click opens the note straight away, like a double-click
      // (the trackpad's modifier equivalent of double-tap).
      if (ev.metaKey || ev.ctrlKey) {
        if (this.clickTimer) window.clearTimeout(this.clickTimer);
        this.clickTimer = 0;
        this.pendingClick = -1;
        this.callbacks.onDoubleClick?.(hit);
        this.setHoverInternal(null);
        return;
      }
      this.pendingClick = hit;
      if (this.clickTimer) window.clearTimeout(this.clickTimer);
      this.clickTimer = window.setTimeout(() => {
        this.clickTimer = 0;
        const idx = this.pendingClick;
        this.pendingClick = -1;
        if (idx >= 0) this.callbacks.onClickNode?.(idx);
      }, 250);
    } else {
      this.emptyTap();
    }
  };

  private emptyTap(): void {
    if (this.callbacks.onEmptyClick) this.callbacks.onEmptyClick();
    else if (this.view.mode !== "all") this.callbacks.onClearIsolation?.();
  }

  private onPointerCancel = (ev: PtrEvt): void => {
    this.clearLongPress();
    this.pointers.delete(ev.pointerId);
    if (this.pointers.size >= 2) {
      this.anchorPinch();
    } else {
      this.pinch = null;
      this.drag = null;
    }
    this.stage.classList.remove("graph-dragging");
  };

  private onPointerLeave = (): void => {
    if (!this.drag) this.setHoverInternal(null);
  };

  // W102: trackpad gestures. Two-finger scroll pans the scene (content follows
  // the hand), pinch zooms around the pointer with the same anchoring as the
  // touchscreen pinch; a discrete mouse wheel notch still zooms.
  private wheelPan = (dx: number, dy: number): void => {
    this.goal = null;
    this.spinUntil = 0;
    const from = cloneCam(this.camera);
    const o = !this.camera.flat
      ? from.dist / pixelFocal(Math.max(1, this.width), Math.max(1, this.height))
      : undefined;
    dragCamera(this.camera, from, dx, dy, true, o);
    if (this.hover !== null) this.setHoverInternal(null);
    this.callbacks.onCameraMove?.();
    this.requestRender();
  };

  private wheelZoom = (factor: number, x: number, y: number): void => {
    this.goal = null;
    this.spinUntil = 0;
    // zoomAtPointer's factor is new-dist / old-dist, so zooming in (factor > 1)
    // is 1 / factor.
    zoomAtPointer(this.camera, x, y, this.width, this.height, 1 / factor, maxDistFor(this.scene?.n ?? 100));
    if (this.hover !== null) this.setHoverInternal(null);
    this.callbacks.onCameraMove?.();
    this.requestRender();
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
    const rect = this.stage.getBoundingClientRect();
    const hit = this.pickAt(ev.clientX - rect.left, ev.clientY - rect.top);
    if (hit !== null) {
      // ZF: double-click opens the node (`onOpen` → openLinkText).
      this.callbacks.onDoubleClick?.(hit);
      this.setHoverInternal(null);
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

  // Pointer Events with pointerType "touch" are ignored: fingers are handled
  // through Touch Events so WebKitGTK, which ignores touch-action and may not
  // synthesise touch pointers at all, behaves the same as Chromium.
  private onDomPointerDown = (ev: PointerEvent): void => {
    if (ev.pointerType !== "touch") this.onPointerDown(ev);
  };
  private onDomPointerMove = (ev: PointerEvent): void => {
    if (ev.pointerType !== "touch") this.onPointerMove(ev);
  };
  private onDomPointerUp = (ev: PointerEvent): void => {
    if (ev.pointerType !== "touch") this.onPointerUp(ev);
  };
  private onDomPointerCancel = (ev: PointerEvent): void => {
    if (ev.pointerType !== "touch") this.onPointerCancel(ev);
  };

  private attach(): void {
    if (this.attached) return;
    this.attached = true;
    const s = this.stage;
    s.addEventListener("pointerdown", this.onDomPointerDown);
    s.addEventListener("pointermove", this.onDomPointerMove);
    s.addEventListener("pointerup", this.onDomPointerUp);
    s.addEventListener("pointercancel", this.onDomPointerCancel);
    s.addEventListener("pointerleave", this.onPointerLeave);
    this.detachTrackpad = bindTrackpadGestures(
      s,
      { pan: this.wheelPan, zoom: this.wheelZoom },
      { ignore: (e) => this.inOverlay(e.target) },
    );
    s.addEventListener("contextmenu", this.onContextMenu);
    s.addEventListener("dblclick", this.onDblClick);
    s.addEventListener("dragstart", this.onDragStart);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    this.detachTouch = bindTouchPointers(s, {
      down: (e) => this.onPointerDown(e),
      move: (e) => this.onPointerMove(e),
      up: (e, cancelled) => this.onPointerUp(e, cancelled),
    });
  }

  private detach(): void {
    if (!this.attached) return;
    this.attached = false;
    const s = this.stage;
    s.removeEventListener("pointerdown", this.onDomPointerDown);
    s.removeEventListener("pointermove", this.onDomPointerMove);
    s.removeEventListener("pointerup", this.onDomPointerUp);
    s.removeEventListener("pointercancel", this.onDomPointerCancel);
    s.removeEventListener("pointerleave", this.onPointerLeave);
    this.detachTrackpad?.();
    this.detachTrackpad = null;
    s.removeEventListener("contextmenu", this.onContextMenu);
    s.removeEventListener("dblclick", this.onDblClick);
    s.removeEventListener("dragstart", this.onDragStart);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.detachTouch?.();
    this.detachTouch = null;
    this.clearLongPress();
    this.drag = null;
    this.pointers.clear();
    this.pinch = null;
    this.space = false;
    this.stage.classList.remove("graph-dragging");
    this.stage.style.cursor = "";
  }

  dispose(): void {
    if (this.clickTimer) window.clearTimeout(this.clickTimer);
    this.clickTimer = 0;
    this.pendingClick = -1;
    this.stop();
    this.detach();
    this.canvas3d.removeEventListener("webglcontextlost", this.onContextLost);
    this.gl?.dispose();
    this.c2?.dispose();
    this.gl = null;
    this.c2 = null;
    this.callbacks = {};
  }
}
