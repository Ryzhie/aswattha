import { describe, expect, it } from "vitest";
import {
  FLOW_CONFIDENCE_FLOOR,
  FLOW_KINDS,
  flowKindDef,
  inferFlowKind,
  isFlowKind,
  outgoingBlockLinks,
  visibleBlockLinks,
} from "../flowLinks";

describe("flow connector vocabulary (W34 §4.1)", () => {
  it("covers the five block-link kinds exactly once, in scan order", () => {
    expect(FLOW_KINDS.map((k) => k.kind)).toEqual(["opposes", "questions", "supports", "defines", "answers"]);
    for (const k of FLOW_KINDS) expect(isFlowKind(k.kind)).toBe(true);
    expect(isFlowKind("related")).toBe(false);
  });

  it("every kind carries a verb, passive verb, glyph, hue and hint — never colour alone", () => {
    for (const k of FLOW_KINDS) {
      expect(k.verb.length).toBeGreaterThan(0);
      expect(k.passive.length).toBeGreaterThan(0);
      expect(k.glyph.length).toBeGreaterThan(0);
      expect(k.hint.length).toBeGreaterThan(0);
      expect(["rose", "violet", "green", "sky"]).toContain(k.hue);
    }
    expect(flowKindDef("opposes").verb).toBe("opposes");
    expect(flowKindDef("opposes").passive).toBe("opposed by");
  });

  it("contrast, question, support and definition keep distinct hues and glyphs", () => {
    const looks = (["opposes", "questions", "supports", "defines"] as const).map((kind) => flowKindDef(kind));
    expect(new Set(looks.map((l) => l.hue)).size).toBe(4);
    expect(new Set(looks.map((l) => l.glyph)).size).toBe(4);
  });
});

describe("inferFlowKind — the same gesture always yields the same kind", () => {
  const source = { text: "But a note is never finished when its blocks look tidy.", kind: "plain" };
  const target = { text: "A note is finished when its blocks are clear.", kind: "claim" };

  it("is pure: repeated calls on the same pair return the same guess", () => {
    const a = inferFlowKind(source, target);
    const b = inferFlowKind(source, target);
    expect(a).toEqual(b);
    expect(a.kind).toBe("opposes");
    expect(a.confidence).toBeGreaterThanOrEqual(FLOW_CONFIDENCE_FLOOR);
  });

  it("reads the cues in the core's order: question → definition → evidence → contrast", () => {
    expect(inferFlowKind({ text: "What makes a note finished?" }, target)).toMatchObject({ kind: "questions" });
    expect(inferFlowKind({ text: "Camp : a temporary shelter" }, target)).toMatchObject({ kind: "defines" });
    expect(inferFlowKind({ text: "“A note is finished when its blocks are clear.”" }, target)).toMatchObject({
      kind: "supports",
    });
    expect(inferFlowKind(source, target)).toMatchObject({ kind: "opposes" });
  });

  it("answers a question target, and a stored block kind wins over the sentence", () => {
    const q = { text: "Why do notes die in folders?", kind: "question" };
    expect(inferFlowKind({ text: "A folder is a decision made once.", kind: "claim" }, q)).toMatchObject({
      kind: "answers",
    });
    expect(inferFlowKind({ text: "plain words", kind: "contrast" }, target)).toMatchObject({ kind: "opposes" });
  });

  it("flags a fragment below the confidence floor so the picker opens on the guess", () => {
    const g = inferFlowKind({ text: "spec.ma" }, { text: "Permanent notes without a source" });
    expect(g.confidence).toBeLessThan(FLOW_CONFIDENCE_FLOOR);
    expect(FLOW_KINDS.map((k) => k.kind)).toContain(g.kind);
  });
});

describe("visibleBlockLinks — one connector per block", () => {
  const base = { created_at: 1, stale: false } as const;
  it("hides the app's guess for a block once the person made an explicit link from it", () => {
    const links = [
      { ...base, id: "a", from: "b1", to: "b0", type: "questions" as const, origin: "inferred" as const, confidence: 0.8 },
      { ...base, id: "b", from: "b1", to: "b0", type: "opposes" as const, origin: "explicit" as const },
      { ...base, id: "c", from: "b2", to: "b0", type: "supports" as const, origin: "inferred" as const, confidence: 0.9 },
    ];
    expect(visibleBlockLinks(links).map((l) => l.id)).toEqual(["b", "c"]);
  });
});

describe("outgoingBlockLinks — a block's chip is the relation it states", () => {
  const base = { created_at: 1, stale: false } as const;
  it("keeps only the links the block itself bears, never incoming ones", () => {
    const links = [
      { ...base, id: "a", from: "b1", to: "b0", type: "questions" as const, origin: "explicit" as const },
      { ...base, id: "b", from: "b0", to: "b2", type: "supports" as const, origin: "inferred" as const },
      { ...base, id: "c", from: "b2", to: "b1", type: "opposes" as const, origin: "explicit" as const },
    ];
    expect(outgoingBlockLinks(links, "b0").map((l) => l.id)).toEqual(["b"]);
    expect(outgoingBlockLinks(links, "b1").map((l) => l.id)).toEqual(["a"]);
    expect(outgoingBlockLinks(links, "b9")).toEqual([]);
  });
});
