// Touch Event → pointer adapter for canvas surfaces (Board, Canopy graph).
//
// WebKitGTK ignores `touch-action` and only translates touches into Pointer
// Events in newer builds, so the canvas hosts drive drawing, pan and pinch
// from Touch Events directly, cancel the webview's own gestures with
// preventDefault(), and ignore Pointer Events whose pointerType is "touch".
// Mouse and pen keep using Pointer Events untouched.

export interface TouchPointer {
  pointerId: number;
  pointerType: "touch";
  clientX: number;
  clientY: number;
  button: number;
  shiftKey: boolean;
  target: EventTarget | null;
  preventDefault(): void;
}

export interface TouchPointerHandlers {
  down(e: TouchPointer): void;
  move(e: TouchPointer): void;
  up(e: TouchPointer, cancelled: boolean): void;
}

const MAX_FINGERS = 2;

export function bindTouchPointers(el: HTMLElement, handlers: TouchPointerHandlers): () => void {
  const ids = new Map<number, number>();
  let next = -2;
  let suppressed = false;

  const make = (id: number, t: Touch, target: EventTarget | null): TouchPointer => ({
    pointerId: id,
    pointerType: "touch",
    clientX: t.clientX,
    clientY: t.clientY,
    button: 0,
    shiftKey: false,
    target,
    preventDefault: () => {},
  });

  const idFor = (t: Touch): number => {
    let id = ids.get(t.identifier);
    if (id === undefined) {
      id = next--;
      ids.set(t.identifier, id);
    }
    return id;
  };

  const cancelAll = (target: EventTarget | null) => {
    for (const id of [...ids.values()]) {
      handlers.up(
        { pointerId: id, pointerType: "touch", clientX: 0, clientY: 0, button: 0, shiftKey: false, target, preventDefault: () => {} },
        true,
      );
    }
    ids.clear();
  };

  const onStart = (ev: TouchEvent) => {
    ev.preventDefault();
    if (suppressed) return;
    if (ev.touches.length > MAX_FINGERS) {
      // Palm rejection: a third contact aborts whatever the first two were
      // doing and nothing new starts until every finger lifts.
      suppressed = true;
      cancelAll(ev.target);
      return;
    }
    for (const t of Array.from(ev.changedTouches)) {
      if (ids.size >= MAX_FINGERS) break;
      handlers.down(make(idFor(t), t, ev.target));
    }
  };

  const onMove = (ev: TouchEvent) => {
    ev.preventDefault();
    if (suppressed) return;
    for (const t of Array.from(ev.changedTouches)) {
      const id = ids.get(t.identifier);
      if (id === undefined) continue;
      handlers.move(make(id, t, ev.target));
    }
  };

  const onEnd = (ev: TouchEvent) => {
    ev.preventDefault();
    if (suppressed) {
      if (ev.touches.length === 0) suppressed = false;
      return;
    }
    const cancelled = ev.type === "touchcancel";
    for (const t of Array.from(ev.changedTouches)) {
      const id = ids.get(t.identifier);
      if (id === undefined) continue;
      ids.delete(t.identifier);
      handlers.up(make(id, t, ev.target), cancelled);
    }
  };

  el.addEventListener("touchstart", onStart, { passive: false });
  el.addEventListener("touchmove", onMove, { passive: false });
  el.addEventListener("touchend", onEnd, { passive: false });
  el.addEventListener("touchcancel", onEnd, { passive: false });
  return () => {
    el.removeEventListener("touchstart", onStart);
    el.removeEventListener("touchmove", onMove);
    el.removeEventListener("touchend", onEnd);
    el.removeEventListener("touchcancel", onEnd);
  };
}
