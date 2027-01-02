// Trackpad gestures → pan / pinch-zoom for canvas surfaces (Explore graph,
// Board, note local graph).
//
// On a laptop trackpad the browser reports two-finger scrolling as pixel wheel
// events, and pinch as a wheel event with `ctrlKey` set (Chromium, WebKit on
// recent versions) or as Safari's `gesturestart` / `gesturechange` /
// `gestureend` pair. A mouse wheel still arrives as a discrete notch. This
// binder turns the first two into pan and anchored zoom, leaves the mouse
// wheel a zoom, and only calls preventDefault when the surface asked for the
// event so the page around the canvas keeps its own scroll.

export type WheelKind = "pinch" | "scroll" | "wheel";

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface TrackpadHandlers {
  /** Move the content by (dx, dy) CSS pixels in the direction the hand moved. */
  pan(dx: number, dy: number): void;
  /** Scale the view by `factor` (> 1 zooms in), keeping the point under
   *  element-local (x, y) fixed. */
  zoom(factor: number, x: number, y: number): void;
}

export interface TrackpadOptions {
  /** Return true to leave an event alone (overlays, scrollable children): it
   *  is neither prevented nor handled. */
  ignore?: (ev: Event) => boolean;
  /** Plain mouse-wheel notches zoom (today's behaviour). Set false to ignore
   *  them instead, e.g. a surface with no zoom. Defaults to true. */
  wheelZoom?: boolean;
}

export interface GestureLike extends Event {
  scale?: number;
  clientX?: number;
  clientY?: number;
  target: EventTarget | null;
}

export function clampDelta(v: number, limit = 240): number {
  return v < -limit ? -limit : v > limit ? limit : v;
}

/** Classify one wheel event. `sinceLastMs` is the gap to the previous wheel
 *  event on the same surface. */
export function classifyWheel(ev: WheelLike, sinceLastMs = Infinity): WheelKind {
  if (ev.ctrlKey || ev.metaKey) return "pinch";
  if (ev.deltaMode !== 0) return "wheel";
  if (ev.deltaX !== 0) return "scroll";
  if (ev.deltaY === 0) return "scroll";
  // Trackpads emit small, fractional pixel deltas in a continuous stream;
  // a mouse wheel sends a big integer notch (100px in Chromium, 3 lines in
  // Firefox) with a pause between clicks.
  if (Math.abs(ev.deltaY) < 50) return "scroll";
  if (!Number.isInteger(ev.deltaY)) return "scroll";
  if (sinceLastMs < 50) return "scroll";
  return "wheel";
}

/** Pinch scale for a ctrl+wheel delta: continuous, no whole-notch jumps. */
export function pinchFactor(deltaY: number): number {
  return Math.exp(-clampDelta(deltaY, 80) * 0.0025);
}

/** Zoom factor for a discrete mouse-wheel notch. */
export function wheelFactor(deltaY: number): number {
  return Math.exp(-clampDelta(deltaY) * 0.0014);
}

const SMOOTH_MS = 55;

export function bindTrackpadGestures(
  el: HTMLElement,
  handlers: TrackpadHandlers,
  opts: TrackpadOptions = {},
): () => void {
  const wheelZoom = opts.wheelZoom !== false;
  const canRaf = typeof requestAnimationFrame === "function";
  let lastWheelAt = -Infinity;
  let gestureActive = false;
  let lastScale = 1;
  let pendingLog = 0;
  let anchorX = 0;
  let anchorY = 0;
  let raf = 0;
  let lastT = 0;

  const local = (clientX: number, clientY: number) => {
    const r = el.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };

  const tick = (t: number) => {
    raf = 0;
    const dt = lastT ? Math.max(1, t - lastT) : 16;
    lastT = t;
    const step = pendingLog * (1 - Math.exp(-dt / SMOOTH_MS));
    pendingLog -= step;
    if (Math.abs(step) > 1e-5) handlers.zoom(Math.exp(step), anchorX, anchorY);
    if (Math.abs(pendingLog) > 1e-4) raf = requestAnimationFrame(tick);
  };

  const queueZoom = (logFactor: number, x: number, y: number) => {
    if (Math.abs(logFactor) < 1e-6) return;
    anchorX = x;
    anchorY = y;
    if (!canRaf) {
      handlers.zoom(Math.exp(logFactor), x, y);
      return;
    }
    pendingLog += logFactor;
    if (!raf) {
      lastT = 0;
      raf = requestAnimationFrame(tick);
    }
  };

  const onWheel = (ev: WheelEvent) => {
    if (opts.ignore?.(ev)) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const gap = now - lastWheelAt;
    lastWheelAt = now;
    const kind = classifyWheel(ev, gap);
    if (kind === "pinch" && gestureActive) {
      ev.preventDefault();
      return;
    }
    if (kind === "wheel" && !wheelZoom) return;
    ev.preventDefault();
    const { x, y } = local(ev.clientX, ev.clientY);
    if (kind === "pinch") {
      queueZoom(Math.log(pinchFactor(ev.deltaY)), x, y);
      return;
    }
    if (kind === "scroll") {
      // Content follows the fingers, like a drag.
      const dx = -clampDelta(ev.deltaX);
      const dy = -clampDelta(ev.deltaY);
      handlers.pan(dx === 0 ? 0 : dx, dy === 0 ? 0 : dy);
      return;
    }
    handlers.zoom(wheelFactor(ev.deltaY), x, y);
  };

  const onGestureStart = (ev: Event) => {
    if (opts.ignore?.(ev)) return;
    ev.preventDefault();
    gestureActive = true;
    lastScale = 1;
  };

  const onGestureChange = (ev: Event) => {
    const ge = ev as GestureLike;
    if (opts.ignore?.(ev)) return;
    ev.preventDefault();
    const scale = typeof ge.scale === "number" && ge.scale > 0 ? ge.scale : 1;
    const factor = scale / Math.max(1e-6, lastScale);
    lastScale = scale;
    const { x, y } = local(ge.clientX ?? 0, ge.clientY ?? 0);
    queueZoom(Math.log(factor), x, y);
  };

  const onGestureEnd = (ev: Event) => {
    gestureActive = false;
    if (opts.ignore?.(ev)) return;
    ev.preventDefault();
  };

  el.addEventListener("wheel", onWheel, { passive: false });
  el.addEventListener("gesturestart", onGestureStart, { passive: false } as AddEventListenerOptions);
  el.addEventListener("gesturechange", onGestureChange, { passive: false } as AddEventListenerOptions);
  el.addEventListener("gestureend", onGestureEnd, { passive: false } as AddEventListenerOptions);
  return () => {
    el.removeEventListener("wheel", onWheel);
    el.removeEventListener("gesturestart", onGestureStart);
    el.removeEventListener("gesturechange", onGestureChange);
    el.removeEventListener("gestureend", onGestureEnd);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    pendingLog = 0;
  };
}
