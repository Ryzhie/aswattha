// One placement rule for every floating surface (link picker, selection
// toolbar, relation picker, tag picker, graph tip). A popup opens clear of
// its anchor — never on top of the thing it acts on — picks the first side
// with room, and always clamps inside the viewport.

export interface AnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FloatingSize {
  width: number;
  height: number;
}

export type PlaceSide = "bottom" | "top" | "right" | "left";

export interface PlaceOptions {
  /** Sides to try, in order. Default: below then above. */
  prefer?: PlaceSide[];
  /** Gap between the anchor and the popup (px). Default 8. */
  gap?: number;
  /** Minimum distance from the viewport edges (px). Default 8. */
  pad?: number;
  /** Horizontal alignment for a vertical side. Default "start". */
  align?: "start" | "center" | "end";
  /** Vertical alignment for a horizontal side. Default "start". */
  valign?: "start" | "center" | "end";
  /** Viewport to clamp to. Defaults to the window. */
  viewport?: { width: number; height: number };
}

export interface Placement {
  left: number;
  top: number;
  side: PlaceSide;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function viewportSize(opts: PlaceOptions): { width: number; height: number } {
  if (opts.viewport) return opts.viewport;
  if (typeof window === "undefined") return { width: 1440, height: 900 };
  return { width: window.innerWidth, height: window.innerHeight };
}

export function placeFloating(anchor: AnchorRect, size: FloatingSize, opts: PlaceOptions = {}): Placement {
  const gap = opts.gap ?? 8;
  const pad = opts.pad ?? 8;
  const align = opts.align ?? "start";
  const valign = opts.valign ?? "start";
  const vp = viewportSize(opts);
  const order = opts.prefer ?? ["bottom", "top"];
  const maxLeft = Math.max(pad, vp.width - size.width - pad);
  const maxTop = Math.max(pad, vp.height - size.height - pad);

  const xFor = (side: PlaceSide): number => {
    if (side === "left") return anchor.left - gap - size.width;
    if (side === "right") return anchor.right + gap;
    if (align === "end") return anchor.right - size.width;
    if (align === "center") return anchor.left + (anchor.right - anchor.left - size.width) / 2;
    return anchor.left;
  };
  const yFor = (side: PlaceSide): number => {
    if (side === "top") return anchor.top - gap - size.height;
    if (side === "bottom") return anchor.bottom + gap;
    if (valign === "end") return anchor.bottom - size.height;
    if (valign === "center") return anchor.top + (anchor.bottom - anchor.top - size.height) / 2;
    return anchor.top;
  };

  for (const side of order) {
    const left = xFor(side);
    const top = yFor(side);
    const fitsX = side === "left" || side === "right" ? left >= pad && left + size.width <= vp.width - pad : true;
    const fitsY = side === "top" || side === "bottom" ? top >= pad && top + size.height <= vp.height - pad : true;
    if (fitsX && fitsY) {
      return { left: clamp(left, pad, maxLeft), top: clamp(top, pad, maxTop), side };
    }
  }

  // Nothing fits cleanly: pick the side with the most room and slide it into the viewport.
  const room: Record<PlaceSide, number> = {
    bottom: vp.height - anchor.bottom - gap - pad,
    top: anchor.top - gap - pad,
    right: vp.width - anchor.right - gap - pad,
    left: anchor.left - gap - pad,
  };
  const side = order.reduce((best, s) => (room[s] > room[best] ? s : best), order[0]);
  return {
    left: clamp(xFor(side), pad, maxLeft),
    top: clamp(yFor(side), pad, maxTop),
    side,
  };
}

/** The bounding box of an element, guarded for a missing node. */
export function rectOf(el: Element | null | undefined): AnchorRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}
