import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, normalizeSettings } from "../../sync/defaults";
import { WALL_CAP, WALL_MAX, wallBleed } from "../windowGlass";

describe("window transparency", () => {
  it("is off by default", () => {
    expect(DEFAULT_SETTINGS.window_transparency).toBe(0);
  });

  it("clamps the amount to the 0-30 slider", () => {
    expect(normalizeSettings({ window_transparency: 99 }).window_transparency).toBe(WALL_MAX);
    expect(normalizeSettings({ window_transparency: -5 }).window_transparency).toBe(0);
    expect(normalizeSettings({ window_transparency: 12.6 }).window_transparency).toBe(13);
    expect(normalizeSettings({ window_transparency: Number.NaN }).window_transparency).toBe(0);
  });

  it("caps the wallpaper bleed per theme so text keeps its contrast floor", () => {
    expect(wallBleed(0, "night")).toBe(0);
    expect(wallBleed(WALL_MAX, "night")).toBeCloseTo(WALL_CAP.night, 6);
    expect(wallBleed(WALL_MAX, "day")).toBeCloseTo(WALL_CAP.day, 6);
    expect(wallBleed(15, "day")).toBeCloseTo(WALL_CAP.day / 2, 6);
    expect(wallBleed(99, "night")).toBeCloseTo(WALL_CAP.night, 6);
  });
});
