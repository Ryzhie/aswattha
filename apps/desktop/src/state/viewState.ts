// DOM helpers for the on-screen part of a history location: which element in a
// view scrolls and where it was left.

export function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function findViewRoot(tabKey: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLElement>(`[data-tab-key="${escapeAttrValue(tabKey)}"]`);
}

function isScrollable(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const oy = window.getComputedStyle(el).overflowY;
  return oy === "auto" || oy === "scroll" || oy === "overlay";
}

export function findScroller(root: HTMLElement): HTMLElement | null {
  let deepest: HTMLElement | null = null;
  let deepestTop = 0;
  let firstScrollable: HTMLElement | null = null;
  const consider = (el: HTMLElement) => {
    if (!isScrollable(el)) return;
    if (!firstScrollable) firstScrollable = el;
    if (el.scrollTop > deepestTop) {
      deepestTop = el.scrollTop;
      deepest = el;
    }
  };
  consider(root);
  root.querySelectorAll<HTMLElement>("*").forEach(consider);
  return deepest ?? firstScrollable ?? (root.matches(".view") ? root : null);
}

export function readScrollTop(root: HTMLElement): number {
  const scroller = findScroller(root);
  return scroller ? Math.round(scroller.scrollTop) : 0;
}

// Returns true once the content is tall enough to hold `top`, so callers can
// retry while a reopened note or source is still loading.
export function applyScrollTop(root: HTMLElement, top: number): boolean {
  const scroller = findScroller(root);
  if (!scroller) return top <= 0;
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  scroller.scrollTop = Math.min(Math.max(0, top), max);
  return max >= top - 1;
}

export function hasBlockRow(root: HTMLElement, blockId: string): boolean {
  return !!root.querySelector(`[data-block-id="${escapeAttrValue(blockId)}"]`);
}
