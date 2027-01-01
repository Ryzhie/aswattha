import { describe, expect, it } from "vitest";
import { strokeForSize } from "../icons";

const screenPx = (size: number) => (strokeForSize(size) * size) / 16;

describe("icon stroke weight", () => {
  it("thins as the icon shrinks — 20px reads as a fine pen, 12px holds about a pixel", () => {
    expect(screenPx(20)).toBeGreaterThanOrEqual(1.4);
    expect(screenPx(20)).toBeLessThanOrEqual(1.6);
    expect(screenPx(16)).toBeGreaterThanOrEqual(1.2);
    expect(screenPx(16)).toBeLessThanOrEqual(1.4);
    expect(screenPx(12)).toBeCloseTo(1, 1);
  });

  it("is always lighter than the old 1.5-on-16 stroke at every render size in the app", () => {
    for (const size of [12, 13, 14, 15, 16, 18, 20, 22, 24]) {
      expect(screenPx(size)).toBeLessThan((1.5 * size) / 16);
      expect(screenPx(size)).toBeGreaterThan(0.9);
    }
  });
});
