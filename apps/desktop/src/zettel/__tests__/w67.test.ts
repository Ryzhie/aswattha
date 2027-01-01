import { describe, expect, it } from "vitest";
import {
  ALL_RELATIONS,
  NEUTRAL_RELATION,
  RELATION_PALETTE,
  displayMeta,
  extractInlineRelations,
  isInferred,
  isUntyped,
  normaliseKind,
  orderedKinds,
  relationInfo,
  relationRead,
  relationSentence,
  searchKinds,
} from "../relationModel";

function lum(hex: string): number {
  const h = hex.replace("#", "");
  const ch = (i: number) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4);
}
function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe("W67 one canonical relation vocabulary", () => {
  it("has unique ids and glyphs and the seven everyday verbs first", () => {
    const ids = ALL_RELATIONS.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const glyphs = ALL_RELATIONS.map((r) => r.glyph);
    expect(new Set(glyphs).size).toBe(glyphs.length);
    expect(RELATION_PALETTE.map((m) => m.id)).toEqual([
      "supports",
      "contradicts",
      "expands",
      "questions",
      "exemplifies",
      "inspired-by",
      "implements",
    ]);
    expect(ALL_RELATIONS.length).toBe(20);
  });

  it("normalises synonyms and legacy spellings onto one id", () => {
    expect(normaliseKind("extends")).toBe("expands");
    expect(normaliseKind("builds on")).toBe("expands");
    expect(normaliseKind("Builds_Upon")).toBe("expands");
    expect(normaliseKind("question")).toBe("questions");
    expect(normaliseKind("example")).toBe("exemplifies");
    expect(normaliseKind("inspired by")).toBe("inspired-by");
    expect(normaliseKind("Contradiction")).toBe("contradicts");
    expect(normaliseKind("prerequisite")).toBe("prerequisite-of");
    expect(normaliseKind("generalizes")).toBe("generalises");
    expect(normaliseKind("")).toBe("related");
    expect(normaliseKind("Resonates With")).toBe("resonates-with");
  });

  it("maps the inverse phrasing for directed kinds and keeps mutual ones", () => {
    expect(relationRead("supports", false)).toBe("supports");
    expect(relationRead("supports", true)).toBe("supported by");
    expect(relationRead("contradicts", true)).toBe("contradicted by");
    expect(relationRead("exemplifies", false)).toBe("is an example of");
    expect(relationRead("same", false)).toBe(relationRead("same", true));
    expect(relationRead("link", true)).toBe("related from");
    expect(relationInfo("supports").direction).toBe("forward");
    expect(relationInfo("same").direction).toBe("mutual");
  });

  it("reads every edge as a plain sentence — never a bare line", () => {
    expect(relationSentence(relationInfo("supports"), "Chain rule", "Differentiation", false)).toBe(
      "Chain rule — supports → Differentiation",
    );
    expect(relationSentence(relationInfo("supports"), "Differentiation", "Chain rule", true)).toBe(
      "Differentiation — supported by → Chain rule",
    );
    expect(relationSentence(displayMeta("link"), "A note", "Another", false)).toBe("A note — relates to → Another");
    expect(isUntyped("link")).toBe(true);
    expect(displayMeta("link").id).toBe(NEUTRAL_RELATION.id);
    expect(relationSentence(displayMeta("bond"), "A", "B", false)).toBe("A — relates to → B");
  });

  it("keeps inferred suggestions apart from written relations", () => {
    expect(isInferred("bond")).toBe(true);
    expect(isInferred("similar")).toBe(true);
    expect(isInferred("supports", "inferred")).toBe(true);
    expect(isInferred("supports", "explicit")).toBe(false);
    expect(isInferred("contrasts")).toBe(false);
  });

  it("searches the typed list as you type", () => {
    expect(searchKinds("contra").map((m) => m.id)).toContain("contradicts");
    expect(searchKinds("contradicts")[0].id).toBe("contradicts");
    expect(searchKinds("example")[0].id).toBe("exemplifies");
    expect(searchKinds("causes")[0].id).toBe("causes");
    expect(searchKinds("zzzz")).toEqual([]);
    expect(orderedKinds("supports")[0].id).toBe("supports");
    expect(orderedKinds("supports")).toHaveLength(ALL_RELATIONS.length);
    expect(orderedKinds("supports")[orderedKinds("supports").length - 1].id).toBe("related");
  });

  it("still parses the inline shorthand in prose", () => {
    expect(extractInlineRelations("supports [[A]]\ncontradicts [[B]]\nextends [[C]]")).toEqual([
      { kind: "supports", target: "A" },
      { kind: "contradicts", target: "B" },
      { kind: "expands", target: "C" },
    ]);
  });

  it("every hue clears WCAG AA (4.5:1) on night and day surfaces", () => {
    const night = ["#070707", "#0b0b0c", "#141416"];
    const day = ["#f9f6ef", "#f2eee5", "#fffdf8"];
    for (const r of ALL_RELATIONS) {
      for (const bg of night) expect(contrast(r.hex, bg)).toBeGreaterThanOrEqual(4.5);
      for (const bg of day) expect(contrast(r.hexDay, bg)).toBeGreaterThanOrEqual(4.5);
      expect(r.token.startsWith("--")).toBe(true);
      expect(r.hue).toBe(`var(${r.token})`);
      expect(r.glyph.length).toBeGreaterThan(0);
    }
  });
});
