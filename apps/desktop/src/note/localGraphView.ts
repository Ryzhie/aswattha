// Pan / zoom view for the note-side local graph (W102). The layout is drawn
// in its own pixel space; the view maps world → panel: screen = world * k + (x, y).

export interface GraphView {
  k: number;
  x: number;
  y: number;
}

export const VIEW_MIN = 0.55;
export const VIEW_MAX = 4;

export function identityView(): GraphView {
  return { k: 1, x: 0, y: 0 };
}

export function panView(view: GraphView, dx: number, dy: number): GraphView {
  return { k: view.k, x: view.x + dx, y: view.y + dy };
}

/** Scale by `factor` keeping the world point under (px, py) fixed. */
export function zoomView(view: GraphView, factor: number, px: number, py: number): GraphView {
  const k = Math.min(VIEW_MAX, Math.max(VIEW_MIN, view.k * factor));
  const f = k / view.k;
  return { k, x: px - (px - view.x) * f, y: py - (py - view.y) * f };
}

export function viewPoint(view: GraphView, p: { x: number; y: number }): { x: number; y: number } {
  return { x: p.x * view.k + view.x, y: p.y * view.k + view.y };
}
