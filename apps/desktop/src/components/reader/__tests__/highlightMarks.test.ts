import { describe, expect, it } from "vitest";
import { findQuoteOffsets, formatHighlightLocation, parseHighlightLocation } from "../highlightMarks";

describe("highlight location anchors", () => {
  it("round-trips a reflow (chapter) highlight", () => {
    const loc = formatHighlightLocation("chapter", 2, null, 104, 190);
    expect(loc).toBe("c2:104:190");
    expect(parseHighlightLocation(loc)).toEqual({ kind: "chapter", index: 2, start: 104, end: 190 });
  });

  it("round-trips a page highlight with 1-based page numbers", () => {
    const loc = formatHighlightLocation("page", 4, 5, 12, 48);
    expect(loc).toBe("p5:12:48");
    expect(parseHighlightLocation(loc)).toEqual({ kind: "page", index: 4, start: 12, end: 48 });
  });

  it("rejects empty, malformed and inverted ranges", () => {
    expect(parseHighlightLocation(null)).toBeNull();
    expect(parseHighlightLocation("")).toBeNull();
    expect(parseHighlightLocation("c1:10:10")).toBeNull();
    expect(parseHighlightLocation("c1:20:10")).toBeNull();
    expect(parseHighlightLocation("nonsense")).toBeNull();
  });

  it("finds a quote whose words were split across text items without a space", () => {
    const text = "the attention makes its subject larger when you are thinkingabout it — and more";
    const found = findQuoteOffsets(text, "when you are thinking about it");
    expect(found).not.toBeNull();
    expect(text.slice(found!.start, found!.end)).toBe("when you are thinkingabout it");
  });
});
