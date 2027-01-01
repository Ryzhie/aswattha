import { describe, expect, it } from "vitest";
import {
  RELATIONS,
  RELATION_HINT,
  RELATION_ICON,
  RELATION_PICK_ORDER,
  RELATION_VAR,
  RELATION_VERB,
  isRelation,
  type Relation,
} from "../model";
import { RELATION_CONFIDENCE_FLOOR, inferRelation } from "../relationInfer";

describe("connector picker vocabulary", () => {
  it("offers every relation exactly once, in scan order", () => {
    expect([...RELATION_PICK_ORDER].sort()).toEqual([...RELATIONS, "link"].sort());
    expect(new Set(RELATION_PICK_ORDER).size).toBe(RELATION_PICK_ORDER.length);
  });

  it("every relation has a verb, a hint, a glyph and a hue (never colour alone)", () => {
    for (const rel of RELATION_PICK_ORDER) {
      expect(RELATION_VERB[rel].length).toBeGreaterThan(0);
      expect(RELATION_HINT[rel].length).toBeGreaterThan(0);
      expect(RELATION_ICON[rel].length).toBeGreaterThan(0);
      expect(RELATION_VAR[rel]).toMatch(/^--/);
    }
  });

  it("question vs supports vs contradicts keep distinct hues (visual form matches meaning)", () => {
    const hues = (["question", "supports", "contradicts", "implements"] as Relation[]).map((r) => RELATION_VAR[r]);
    expect(new Set(hues).size).toBe(hues.length);
  });

  it("the inferred relation is always a picker row, and low confidence sits below the floor", () => {
    for (const text of ["", "spec.ma", "What makes a note finished?", "But the trunk came first."]) {
      const g = inferRelation(text);
      expect(RELATION_PICK_ORDER).toContain(g.relation);
      expect(isRelation(g.relation) || g.relation === "link").toBe(true);
    }
    expect(inferRelation("spec.ma").confidence).toBeLessThan(RELATION_CONFIDENCE_FLOOR);
    expect(inferRelation("What makes a note finished?").confidence).toBeGreaterThanOrEqual(RELATION_CONFIDENCE_FLOOR);
  });
});
