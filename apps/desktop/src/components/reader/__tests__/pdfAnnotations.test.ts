import { describe, expect, it } from "vitest";
import { inkLocation, noteLocation, pageOfLocation, parsePdfLocation, rectFromPoints, snapshotLocation } from "../pdfAnnotations";

describe("W96 — PDF annotation anchors", () => {
  it("reads a text highlight locator as a page + offsets", () => {
    expect(parsePdfLocation("p3:12:48")).toEqual({ kind: "text", page: 2, start: 12, end: 48 });
    expect(parsePdfLocation("p3:20:10")).toBeNull();
    expect(parsePdfLocation("c1:10:20")).toBeNull();
  });

  it("round-trips an ink stroke with its brush, colour, size and points", () => {
    const loc = inkLocation(4, "highlighter", "amber", "l", [[0.1, 0.2], [0.123456, 0.5]]);
    const parsed = parsePdfLocation(loc);
    expect(parsed).toEqual({
      kind: "ink",
      page: 3,
      brush: "highlighter",
      color: "amber",
      size: "l",
      points: [
        [0.1, 0.2],
        [0.1235, 0.5],
      ],
    });
  });

  it("round-trips a sticky note pin and a snapshot crop", () => {
    expect(parsePdfLocation(noteLocation(2, 0.25, 0.75))).toEqual({ kind: "note", page: 1, x: 0.25, y: 0.75 });
    expect(parsePdfLocation(snapshotLocation(5, { x: 0.1, y: 0.2, w: 0.5, h: 0.3 }))).toEqual({
      kind: "snapshot",
      page: 4,
      x: 0.1,
      y: 0.2,
      w: 0.5,
      h: 0.3,
    });
    expect(parsePdfLocation("p1:snap:0.1,0.2")).toBeNull();
  });

  it("rejects broken locators instead of guessing", () => {
    expect(parsePdfLocation(null)).toBeNull();
    expect(parsePdfLocation("p0:1:2")).toBeNull();
    expect(parsePdfLocation("p2:ink:pen:amber:m:")).toBeNull();
    expect(parsePdfLocation("p2:ink:brush:amber:m:0.1,0.2")).toBeNull();
    expect(parsePdfLocation("p2:note:0.1")).toBeNull();
  });

  it("finds the page of any annotation and normalises a drag", () => {
    expect(pageOfLocation("p7:10:20")).toBe(6);
    expect(pageOfLocation("c2:0:4")).toBe(2);
    expect(pageOfLocation("nonsense")).toBeNull();
    expect(rectFromPoints(0.6, 0.5, 0.2, 0.1)).toEqual({ x: 0.2, y: 0.1, w: 0.4, h: 0.4 });
    expect(rectFromPoints(-0.2, 0.5, 0.4, 1.4)).toEqual({ x: 0, y: 0.5, w: 0.6, h: 0.5 });
  });
});
