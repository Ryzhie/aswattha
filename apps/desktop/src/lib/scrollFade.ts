// Scroll-edge fade: a scrollable surface fades its own top and bottom edges
// softly while there is more content beyond them, and releases each edge at
// the end. The hook sets data-fade-top / data-fade-bottom on the scroller and
// the stylesheet turns those into a mask.

import { useEffect, type RefObject } from "react";

export function updateScrollFade(el: HTMLElement): void {
  const top = el.scrollTop > 1;
  const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  const nextTop = top ? "true" : "false";
  const nextBottom = bottom ? "true" : "false";
  if (el.dataset.fadeTop !== nextTop) el.dataset.fadeTop = nextTop;
  if (el.dataset.fadeBottom !== nextBottom) el.dataset.fadeBottom = nextBottom;
}

export function bindScrollFade(el: HTMLElement): () => void {
  let raf = 0;
  const update = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      updateScrollFade(el);
    });
  };
  el.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  const ro = new ResizeObserver(update);
  ro.observe(el);
  const mo = new MutationObserver(update);
  mo.observe(el, { childList: true, subtree: true });
  update();
  return () => {
    if (raf) cancelAnimationFrame(raf);
    el.removeEventListener("scroll", update);
    window.removeEventListener("resize", update);
    ro.disconnect();
    mo.disconnect();
  };
}

export function useScrollFade(ref: RefObject<HTMLElement | null>, watch?: unknown): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return bindScrollFade(el);
  }, [ref, watch]);
}
