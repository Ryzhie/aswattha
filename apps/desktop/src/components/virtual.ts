import { useEffect, useRef, useState } from "react";

export interface VirtualWindow {
  start: number;
  end: number;
  total: number;
}

/**
 * Fixed-row-height windowing over a scroll container: the returned `start..end`
 * slice is all a list has to render, and `total` is the full spacer height
 * that keeps the scrollbar and the scroll position honest.
 *
 * `getOffset` is the list's top edge relative to the scroller's content box
 * (0 when the list itself scrolls; a header offset when a page scrolls).
 */
export function useVirtualWindow(
  count: number,
  rowHeight: number,
  scroller: HTMLElement | null,
  getOffset: () => number = () => 0,
  overscan = 6,
): VirtualWindow {
  const offsetRef = useRef(getOffset);
  offsetRef.current = getOffset;
  const [win, setWin] = useState<VirtualWindow>(() => ({
    start: 0,
    end: Math.min(count, 24),
    total: count * rowHeight,
  }));

  useEffect(() => {
    let raf = 0;
    const measure = () => {
      raf = 0;
      const viewH = scroller ? scroller.clientHeight || 600 : 600;
      const top = Math.max(0, scroller ? scroller.scrollTop - offsetRef.current() : 0);
      const start = Math.max(0, Math.floor(top / rowHeight) - overscan);
      const end = Math.min(count, Math.ceil((top + viewH) / rowHeight) + overscan);
      const total = count * rowHeight;
      setWin((prev) =>
        prev.start === start && prev.end === end && prev.total === total ? prev : { start, end, total },
      );
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    if (!scroller) return;
    scroller.addEventListener("scroll", schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(scroller);
    window.addEventListener("resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      scroller.removeEventListener("scroll", schedule);
      ro.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [count, rowHeight, scroller, overscan]);

  return win;
}
