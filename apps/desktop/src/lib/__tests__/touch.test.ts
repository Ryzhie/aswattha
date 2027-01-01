import { describe, expect, it } from "vitest";
import { bindTouchPointers, type TouchPointer } from "../touch";

function touch(identifier: number, x: number, y: number): Touch {
  return { identifier, clientX: x, clientY: y } as unknown as Touch;
}

// Node's EventTarget is enough to drive the adapter: the handlers only read
// `touches`, `changedTouches` and `target` off the event.
class FakeSurface extends EventTarget {
  fire(type: string, touches: Touch[], changed: Touch[]): Event {
    const ev = new Event(type, { cancelable: true });
    Object.assign(ev, { touches, changedTouches: changed });
    this.dispatchEvent(ev);
    return ev;
  }
}

function record() {
  const seen: { kind: "down" | "move" | "up"; e: TouchPointer; cancelled?: boolean }[] = [];
  return {
    seen,
    handlers: {
      down: (e: TouchPointer) => seen.push({ kind: "down", e }),
      move: (e: TouchPointer) => seen.push({ kind: "move", e }),
      up: (e: TouchPointer, cancelled: boolean) => seen.push({ kind: "up", e, cancelled }),
    },
  };
}

describe("touch pointer adapter", () => {
  it("translates one finger into down / move / up with a stable pointerId", () => {
    const surface = new FakeSurface();
    const { seen, handlers } = record();
    bindTouchPointers(surface as unknown as HTMLElement, handlers);

    const a = touch(11, 100, 200);
    expect(surface.fire("touchstart", [a], [a]).defaultPrevented).toBe(true);
    surface.fire("touchmove", [touch(11, 130, 215)], [touch(11, 130, 215)]);
    surface.fire("touchend", [], [touch(11, 130, 215)]);

    expect(seen.map((s) => s.kind)).toEqual(["down", "move", "up"]);
    expect(seen[0].e.clientX).toBe(100);
    expect(seen[1].e.clientX).toBe(130);
    expect(seen[0].e.pointerId).toBe(seen[2].e.pointerId);
    expect(seen[0].e.pointerType).toBe("touch");
    expect(seen[2].cancelled).toBe(false);
  });

  it("keeps two fingers as two distinct pointers so a pinch can read both", () => {
    const surface = new FakeSurface();
    const { seen, handlers } = record();
    bindTouchPointers(surface as unknown as HTMLElement, handlers);

    const a = touch(1, 100, 100);
    const b = touch(2, 200, 100);
    surface.fire("touchstart", [a, b], [a, b]);
    surface.fire("touchmove", [touch(1, 80, 100), touch(2, 220, 100)], [touch(1, 80, 100), touch(2, 220, 100)]);

    expect(seen.filter((s) => s.kind === "down")).toHaveLength(2);
    const ids = new Set(seen.filter((s) => s.kind === "down").map((s) => s.e.pointerId));
    expect(ids.size).toBe(2);
    expect(seen.filter((s) => s.kind === "move")).toHaveLength(2);
  });

  it("ignores a third finger and cancels the first two (palm rejection)", () => {
    const surface = new FakeSurface();
    const { seen, handlers } = record();
    bindTouchPointers(surface as unknown as HTMLElement, handlers);

    const a = touch(1, 100, 100);
    const b = touch(2, 200, 100);
    const palm = touch(3, 300, 300);
    surface.fire("touchstart", [a, b], [a, b]);
    surface.fire("touchstart", [a, b, palm], [palm]);

    const cancelled = seen.filter((s) => s.kind === "up" && s.cancelled);
    expect(cancelled).toHaveLength(2);
    seen.length = 0;

    // While the palm is down, nothing new is handled…
    surface.fire("touchstart", [a, b, palm], [a]);
    expect(seen).toHaveLength(0);
    // …until every finger has lifted.
    surface.fire("touchend", [], [a, b, palm]);
    surface.fire("touchstart", [touch(4, 50, 50)], [touch(4, 50, 50)]);
    expect(seen.filter((s) => s.kind === "down")).toHaveLength(1);
  });

  it("marks a touchcancel as cancelled and stops listening after unbind", () => {
    const surface = new FakeSurface();
    const { seen, handlers } = record();
    const unbind = bindTouchPointers(surface as unknown as HTMLElement, handlers);

    const a = touch(7, 10, 10);
    surface.fire("touchstart", [a], [a]);
    surface.fire("touchcancel", [], [a]);
    expect(seen[seen.length - 1].cancelled).toBe(true);

    seen.length = 0;
    unbind();
    surface.fire("touchstart", [touch(8, 0, 0)], [touch(8, 0, 0)]);
    expect(seen).toHaveLength(0);
  });
});
