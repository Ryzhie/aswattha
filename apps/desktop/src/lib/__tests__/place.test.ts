import { describe, expect, it } from "vitest";
import { placeFloating } from "../place";

const vp = { width: 1000, height: 800 };

describe("placeFloating", () => {
  it("opens below the anchor when there is room", () => {
    const p = placeFloating({ left: 100, top: 100, right: 200, bottom: 120 }, { width: 200, height: 100 }, { viewport: vp });
    expect(p.side).toBe("bottom");
    expect(p).toEqual({ left: 100, top: 128, side: "bottom" });
  });

  it("flips above the anchor when the bottom would overflow", () => {
    const p = placeFloating(
      { left: 100, top: 700, right: 200, bottom: 740 },
      { width: 200, height: 100 },
      { viewport: vp, gap: 8 },
    );
    expect(p.side).toBe("top");
    expect(p.top + 100).toBeLessThanOrEqual(700 - 8 + 1);
  });

  it("never overlaps the anchor when a side has room", () => {
    const anchor = { left: 300, top: 300, right: 400, bottom: 330 };
    for (const prefer of [["bottom", "top"], ["top", "bottom"], ["right", "left"], ["left", "right"]] as const) {
      const p = placeFloating(anchor, { width: 120, height: 60 }, { viewport: vp, prefer: [...prefer] });
      const overlaps =
        p.left < anchor.right && p.left + 120 > anchor.left && p.top < anchor.bottom && p.top + 60 > anchor.top;
      expect(overlaps).toBe(false);
    }
  });

  it("clamps horizontally inside the viewport", () => {
    const right = placeFloating({ left: 950, top: 100, right: 990, bottom: 120 }, { width: 300, height: 100 }, { viewport: vp });
    expect(right.left).toBe(1000 - 300 - 8);
    const left = placeFloating({ left: 0, top: 100, right: 20, bottom: 120 }, { width: 300, height: 100 }, { viewport: vp, align: "center" });
    expect(left.left).toBe(8);
  });

  it("opens in the pointer's direction when asked", () => {
    const anchor = { left: 300, top: 300, right: 300, bottom: 330 };
    const below = placeFloating(anchor, { width: 200, height: 80 }, { viewport: vp, prefer: ["bottom", "top"], align: "center" });
    const above = placeFloating(anchor, { width: 200, height: 80 }, { viewport: vp, prefer: ["top", "bottom"], align: "center" });
    expect(below.top).toBeGreaterThanOrEqual(anchor.bottom);
    expect(above.top + 80).toBeLessThanOrEqual(anchor.top);
  });

  it("falls back to the side with the most room and stays on screen", () => {
    const p = placeFloating(
      { left: 400, top: 400, right: 500, bottom: 400 },
      { width: 200, height: 600 },
      { viewport: vp },
    );
    expect(p.left).toBeGreaterThanOrEqual(8);
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(p.top + 600).toBeLessThanOrEqual(800 - 8);
  });
});
