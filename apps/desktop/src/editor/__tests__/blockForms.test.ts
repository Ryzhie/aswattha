import { describe, expect, it } from "vitest";
import { BLOCK_LINKS, FORMS, formOf, linkDef, parseDefinition, parseEvidence } from "../blockForms";

describe("block forms — eleven shapes, one marker each", () => {
  it("covers every BlockKind exactly once", () => {
    const kinds = FORMS.map((f) => f.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const k of [
      "claim",
      "question",
      "definition",
      "evidence",
      "contrast",
      "fleeting",
      "aside",
      "step",
      "branch",
      "heading",
      "plain",
    ]) {
      expect(kinds).toContain(k);
    }
  });

  it("gives every form a distinct glyph and a non-sigil name", () => {
    const glyphs = FORMS.map((f) => f.glyph);
    expect(new Set(glyphs).size).toBe(glyphs.length);
    expect(formOf("question").glyph).toBe("?");
    expect(formOf("contrast").glyph).toBe("◆");
    expect(formOf("evidence").glyph).toBe("❝");
    expect(formOf("step").label).toBe("Step");
  });
});

describe("definition and evidence forms parse their own shape", () => {
  it("splits a term from its definition", () => {
    expect(parseDefinition("Order key : the lexicographic spine of a stream")).toEqual({
      term: "Order key",
      body: "the lexicographic spine of a stream",
    });
    expect(parseDefinition("A permanent note means a note that can stand alone")).toBeNull();
    expect(parseDefinition("this sentence has no term at all : but the left side runs long")).toBeNull();
  });

  it("splits a quoted evidence line from its cite", () => {
    expect(parseEvidence("“The garden and the tree” — Bessis, p. 14")).toEqual({
      quote: "The garden and the tree",
      cite: "Bessis, p. 14",
    });
    expect(parseEvidence("“Discipline is remembering what you want.” — Goodhart")).toEqual({
      quote: "Discipline is remembering what you want.",
      cite: "Goodhart",
    });
    expect(parseEvidence("A bare sentence")).toEqual({ quote: "A bare sentence", cite: "" });
  });

  it("keeps verb and passive paired with glyph and hue for all five link verbs", () => {
    for (const k of ["opposes", "questions", "supports", "defines", "answers"] as const) {
      const d = BLOCK_LINKS[k];
      expect(d.verb.length).toBeGreaterThan(0);
      expect(d.passive.endsWith("by")).toBe(true);
      expect(d.glyph.length).toBeGreaterThan(0);
      expect(d.hue.startsWith("--")).toBe(true);
      expect(linkDef(k)).toBe(d);
    }
    expect(BLOCK_LINKS.answers.passive).toBe("answered by");
    expect(BLOCK_LINKS.opposes.passive).toBe("opposed by");
    expect(BLOCK_LINKS.questions.passive).toBe("questioned by");
    expect(BLOCK_LINKS.supports.passive).toBe("supported by");
    expect(BLOCK_LINKS.defines.passive).toBe("defined by");
  });

  it("carries the flow verbs for causal links and examples", () => {
    expect(BLOCK_LINKS.leads_to.verb).toBe("led to");
    expect(BLOCK_LINKS.leads_to.passive).toBe("because of");
    expect(BLOCK_LINKS.leads_to.glyph.length).toBeGreaterThan(0);
    expect(BLOCK_LINKS.illustrates.verb).toBe("illustrates");
    expect(BLOCK_LINKS.illustrates.passive).toBe("illustrated by");
    expect(linkDef("leads_to")).toBe(BLOCK_LINKS.leads_to);
  });
});
