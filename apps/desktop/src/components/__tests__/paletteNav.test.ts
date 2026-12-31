import { describe, expect, it } from "vitest";
import { movePaletteSelection, nearestScrollTop } from "../paletteNav";

describe("movePaletteSelection", () => {
  it("wraps next and prev around the list", () => {
    expect(movePaletteSelection(0, 5, "next")).toBe(1);
    expect(movePaletteSelection(4, 5, "next")).toBe(0);
    expect(movePaletteSelection(0, 5, "prev")).toBe(4);
    expect(movePaletteSelection(3, 5, "prev")).toBe(2);
  });

  it("clamps out-of-range indexes and empty lists", () => {
    expect(movePaletteSelection(3, 0, "next")).toBe(0);
    expect(movePaletteSelection(3, 0, "last")).toBe(0);
    expect(movePaletteSelection(9, 5, "prev")).toBe(3);
    expect(movePaletteSelection(-2, 5, "next")).toBe(1);
  });

  it("jumps to first and last", () => {
    expect(movePaletteSelection(3, 5, "first")).toBe(0);
    expect(movePaletteSelection(1, 5, "last")).toBe(4);
  });

  it("pages by a screenful and clamps to the ends", () => {
    expect(movePaletteSelection(0, 20, "page-next", 5)).toBe(5);
    expect(movePaletteSelection(18, 20, "page-next", 5)).toBe(19);
    expect(movePaletteSelection(2, 20, "page-prev", 5)).toBe(0);
    expect(movePaletteSelection(0, 20, "page-next", 0)).toBe(1);
    expect(movePaletteSelection(0, 20, "page-prev", 5)).toBe(0);
  });
});

describe("nearestScrollTop", () => {
  it("leaves scrollTop alone when the row is inside the padded viewport", () => {
    expect(nearestScrollTop(100, 300, 150, 188, 12)).toBe(100);
  });

  it("scrolls minimally down when the row passes the bottom padding", () => {
    expect(nearestScrollTop(100, 300, 380, 418, 12)).toBe(130);
  });

  it("scrolls minimally up when the row passes the top padding", () => {
    expect(nearestScrollTop(100, 300, 90, 128, 12)).toBe(78);
  });

  it("never scrolls above the top", () => {
    expect(nearestScrollTop(0, 300, 8, 46, 12)).toBe(0);
    expect(nearestScrollTop(5, 300, 8, 46, 12)).toBe(0);
  });

  it("does nothing when the list has no height", () => {
    expect(nearestScrollTop(50, 0, 10, 48, 12)).toBe(50);
  });
});
