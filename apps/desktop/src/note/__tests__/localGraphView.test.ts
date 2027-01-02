import { describe, expect, it } from "vitest";
import { identityView, panView, VIEW_MAX, VIEW_MIN, viewPoint, zoomView } from "../localGraphView";

describe("local graph view transform (W102)", () => {
  it("identity maps world to screen 1:1", () => {
    expect(viewPoint(identityView(), { x: 40, y: 80 })).toEqual({ x: 40, y: 80 });
  });

  it("pan shifts everything by the delta", () => {
    const v = panView(identityView(), 12, -8);
    expect(viewPoint(v, { x: 40, y: 80 })).toEqual({ x: 52, y: 72 });
  });

  it("zoom anchors the world point under the pointer", () => {
    const v = identityView();
    const pointer = { x: 120, y: 90 };
    const world = { x: 30, y: 50 };
    const before = viewPoint(v, world);
    const z = zoomView(v, 1.8, before.x, before.y);
    const after = viewPoint(z, world);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    expect(z.k).toBeCloseTo(1.8, 6);
    // and a pointer not on a node still fixes the point that was under it
    const p2 = zoomView(z, 0.7, pointer.x, pointer.y);
    expect(viewPoint(p2, { x: (pointer.x - z.x) / z.k, y: (pointer.y - z.y) / z.k }).x).toBeCloseTo(pointer.x, 6);
  });

  it("zoom clamps to the view bounds", () => {
    expect(zoomView(identityView(), 100, 0, 0).k).toBe(VIEW_MAX);
    expect(zoomView(identityView(), 0.01, 0, 0).k).toBe(VIEW_MIN);
  });
});
