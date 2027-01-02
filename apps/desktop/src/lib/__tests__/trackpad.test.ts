import { describe, expect, it } from "vitest";
import {
  bindTrackpadGestures,
  classifyWheel,
  pinchFactor,
  wheelFactor,
  type WheelLike,
} from "../trackpad";

class FakeSurface extends EventTarget {
  left = 100;
  top = 50;
  getBoundingClientRect() {
    return { left: this.left, top: this.top, width: 800, height: 600, right: this.left + 800, bottom: this.top + 600 };
  }
  wheel(init: Partial<WheelLike> & { clientX?: number; clientY?: number }): Event {
    const ev = new Event("wheel", { cancelable: true });
    Object.assign(ev, {
      clientX: init.clientX ?? 300,
      clientY: init.clientY ?? 200,
      deltaX: init.deltaX ?? 0,
      deltaY: init.deltaY ?? 0,
      deltaMode: init.deltaMode ?? 0,
      ctrlKey: init.ctrlKey ?? false,
      metaKey: init.metaKey ?? false,
    });
    this.dispatchEvent(ev);
    return ev;
  }
  gesture(type: string, scale?: number, x = 300, y = 200): Event {
    const ev = new Event(type, { cancelable: true });
    Object.assign(ev, { scale, clientX: x, clientY: y });
    this.dispatchEvent(ev);
    return ev;
  }
}

function record() {
  const pans: { dx: number; dy: number }[] = [];
  const zooms: { factor: number; x: number; y: number }[] = [];
  return {
    pans,
    zooms,
    handlers: {
      pan: (dx: number, dy: number) => pans.push({ dx, dy }),
      zoom: (factor: number, x: number, y: number) => zooms.push({ factor, x, y }),
    },
  };
}

function wheelLike(partial: Partial<WheelLike>): WheelLike {
  return { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, ...partial };
}

describe("wheel classification", () => {
  it("ctrl+wheel and meta+wheel are a pinch", () => {
    expect(classifyWheel(wheelLike({ deltaY: -8, ctrlKey: true }))).toBe("pinch");
    expect(classifyWheel(wheelLike({ deltaY: 10, metaKey: true }))).toBe("pinch");
  });
  it("a discrete mouse notch is a wheel", () => {
    expect(classifyWheel(wheelLike({ deltaY: 100 }), 400)).toBe("wheel");
    expect(classifyWheel(wheelLike({ deltaY: -100 }), 400)).toBe("wheel");
    expect(classifyWheel(wheelLike({ deltaY: 3, deltaMode: 1 }), 400)).toBe("wheel");
  });
  it("trackpad scrolling is a scroll (pan)", () => {
    expect(classifyWheel(wheelLike({ deltaY: 4 }))).toBe("scroll");
    expect(classifyWheel(wheelLike({ deltaX: 6, deltaY: 0 }))).toBe("scroll");
    expect(classifyWheel(wheelLike({ deltaY: 100.5 }), 400)).toBe("scroll");
    // rapid wheel stream = trackpad momentum, not a notch
    expect(classifyWheel(wheelLike({ deltaY: 100 }), 12)).toBe("scroll");
  });
});

describe("gesture factors", () => {
  it("pinch-in (negative delta) zooms in and stays continuous", () => {
    expect(pinchFactor(-10)).toBeGreaterThan(1);
    expect(pinchFactor(10)).toBeLessThan(1);
    expect(pinchFactor(-1) * pinchFactor(-1)).toBeCloseTo(pinchFactor(-2), 6);
    expect(Math.abs(pinchFactor(-1) - 1)).toBeLessThan(0.01);
  });
  it("a mouse wheel notch zooms like before", () => {
    expect(wheelFactor(-100)).toBeGreaterThan(1);
    expect(wheelFactor(100)).toBeLessThan(1);
    expect(wheelFactor(-100)).toBeCloseTo(Math.exp(0.14), 4);
  });
});

describe("trackpad binder", () => {
  it("pinch (ctrl+wheel) zooms anchored at the pointer and prevents default", () => {
    const surface = new FakeSurface();
    const { zooms, handlers } = record();
    bindTrackpadGestures(surface as unknown as HTMLElement, handlers);
    const ev = surface.wheel({ deltaY: -20, ctrlKey: true, clientX: 340, clientY: 260 });
    expect(ev.defaultPrevented).toBe(true);
    expect(zooms).toHaveLength(1);
    expect(zooms[0].factor).toBeGreaterThan(1);
    // element-local anchor: client minus surface origin
    expect(zooms[0].x).toBe(240);
    expect(zooms[0].y).toBe(210);
  });

  it("two-finger scroll pans, content following the hand", () => {
    const surface = new FakeSurface();
    const { pans, handlers } = record();
    bindTrackpadGestures(surface as unknown as HTMLElement, handlers);
    surface.wheel({ deltaY: 6, deltaX: -4 });
    surface.wheel({ deltaY: 9 });
    expect(pans).toEqual([
      { dx: 4, dy: -6 },
      { dx: 0, dy: -9 },
    ]);
  });

  it("a mouse wheel notch zooms", () => {
    const surface = new FakeSurface();
    const { zooms, pans, handlers } = record();
    bindTrackpadGestures(surface as unknown as HTMLElement, handlers);
    surface.wheel({ deltaY: 100, clientX: 200, clientY: 100 });
    expect(pans).toEqual([]);
    expect(zooms).toHaveLength(1);
    expect(zooms[0].factor).toBeLessThan(1);
    expect(zooms[0].x).toBe(100);
    expect(zooms[0].y).toBe(50);
  });

  it("ignored surfaces are neither handled nor prevented", () => {
    const surface = new FakeSurface();
    const { zooms, pans, handlers } = record();
    bindTrackpadGestures(surface as unknown as HTMLElement, handlers, { ignore: () => true });
    const ev = surface.wheel({ deltaY: -20, ctrlKey: true });
    expect(ev.defaultPrevented).toBe(false);
    expect(zooms).toEqual([]);
    surface.wheel({ deltaY: 5 });
    expect(pans).toEqual([]);
  });

  it("Safari gesture events zoom by the relative scale at the pointer", () => {
    const surface = new FakeSurface();
    const { zooms, handlers } = record();
    bindTrackpadGestures(surface as unknown as HTMLElement, handlers);
    expect(surface.gesture("gesturestart").defaultPrevented).toBe(true);
    surface.gesture("gesturechange", 1.25, 350, 250);
    surface.gesture("gesturechange", 1.5, 350, 250);
    expect(zooms).toHaveLength(2);
    expect(zooms[0].factor).toBeCloseTo(1.25, 5);
    expect(zooms[1].factor).toBeCloseTo(1.2, 5);
    expect(zooms[0].x).toBe(250);
    expect(zooms[0].y).toBe(200);
    // a ctrl+wheel during the gesture is swallowed, never double-applied
    const during = surface.wheel({ deltaY: -10, ctrlKey: true });
    expect(during.defaultPrevented).toBe(true);
    expect(zooms).toHaveLength(2);
    expect(surface.gesture("gestureend").defaultPrevented).toBe(true);
  });
});
