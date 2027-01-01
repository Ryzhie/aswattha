// Rubber-band overscroll on content scrollers: when a pane is already at its
// top or bottom, extra wheel travel nudges the content with resistance and
// springs it back. Disabled under reduced motion, and never steals scrolling.

export function installRubberBand(): () => void {
  const reduced = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  let current: { child: HTMLElement; offset: number; timer: number } | null = null;

  const springBack = (child: HTMLElement) => {
    child.style.transition = "transform var(--t-3) var(--ease)";
    child.style.transform = "";
    window.setTimeout(() => {
      if (child.style.transform === "") {
        child.style.transition = "";
      }
    }, 260);
  };

  const onWheel = (e: WheelEvent) => {
    if (reduced?.matches) return;
    if (e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement | null;
    const scroller = target?.closest<HTMLElement>(".view, .note-scroll, .sb-scroll");
    if (!scroller) return;
    const max = scroller.scrollHeight - scroller.clientHeight;
    if (max <= 4) return;
    const atTop = scroller.scrollTop <= 0 && e.deltaY < 0;
    const atBottom = scroller.scrollTop >= max - 1 && e.deltaY > 0;
    if (!atTop && !atBottom) {
      if (current) {
        const { child, timer } = current;
        current = null;
        window.clearTimeout(timer);
        springBack(child);
      }
      return;
    }
    const child = scroller.firstElementChild as HTMLElement | null;
    if (!child || child.classList.contains("split-drop")) return;
    if (current && current.child !== child) {
      window.clearTimeout(current.timer);
      springBack(current.child);
      current = null;
    }
    if (!current) {
      child.style.transition = "none";
      current = { child, offset: 0, timer: 0 };
    }
    const delta = e.deltaY * 0.22;
    const next = Math.max(-28, Math.min(28, current.offset + delta));
    current.offset = next;
    child.style.transform = `translateY(${next.toFixed(1)}px)`;
    window.clearTimeout(current.timer);
    const ref = current;
    ref.timer = window.setTimeout(() => {
      if (current === ref) current = null;
      springBack(ref.child);
    }, 140);
  };

  window.addEventListener("wheel", onWheel, { passive: true });
  return () => {
    window.removeEventListener("wheel", onWheel);
    if (current) {
      window.clearTimeout(current.timer);
      springBack(current.child);
      current = null;
    }
  };
}
