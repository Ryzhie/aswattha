import { describe, expect, it } from "vitest";
import {
  RELATION_CONFIDENCE_FLOOR,
  cardInferText,
  inferRelation,
} from "../relationInfer";

const text = (s: string) => inferRelation(s);

describe("inferRelation — same card text always yields the same relation", () => {
  it("is deterministic", () => {
    const s = "But a note isn't finished when its blocks are clear — it's finished when it has met its question.";
    const a = text(s);
    const b = text(s);
    expect(a).toEqual(b);
  });

  it("question card → question, high confidence", () => {
    expect(text("What makes a note finished?")).toEqual({
      relation: "question",
      confidence: 0.92,
      reason: "it ends with “?”",
    });
    expect(text("Does the spec earn its keep? Check it against the build.")).toEqual({
      relation: "question",
      confidence: 0.8,
      reason: "it opens with a question",
    });
  });

  it("contrast cues → contradicts", () => {
    for (const s of [
      "But a note isn't finished when its blocks are clear.",
      "However the trunk grows, the roots came first.",
      "This is not a discipline problem — it's a missing invariant.",
      "Unlike folders, the graph keeps every path.",
    ]) {
      expect(text(s).relation).toBe("contradicts");
    }
  });

  it("quotes and source tails → supports", () => {
    expect(text("“The garden and the tree” — Bessis, p. 14").relation).toBe("supports");
    expect(text("\"Discipline is remembering what you want.\" — Goodhart").relation).toBe("supports");
  });

  it("definitions → expands", () => {
    expect(text("Order key : the lexicographic spine of a stream").relation).toBe("expands");
    expect(text("A permanent note means a note that can stand alone").relation).toBe("expands");
  });

  it("example cues → example", () => {
    expect(text("For example, Kirchhoff's loop rule follows from energy conservation").relation).toBe("example");
    expect(text("A spec.ma card, such as the planner one").relation).toBe("example");
  });

  it("steps and consequences → implements", () => {
    expect(text("1. Open the board").relation).toBe("implements");
    expect(text("Therefore the spec keeps asking for one invariant").relation).toBe("implements");
    expect(text("This builds on the folder critique").relation).toBe("implements");
  });

  it("fleeting thoughts and asides stay honest untyped links", () => {
    expect(text("Maybe the trunk should fold").relation).toBe("link");
    expect(text("(parked until the coherence pass)").relation).toBe("link");
  });

  it("bare declaratives expand; fragments fall to the picker floor", () => {
    const claim = text("A permanent note should be able to say where it came from");
    expect(claim.relation).toBe("expands");
    expect(claim.confidence).toBeGreaterThanOrEqual(RELATION_CONFIDENCE_FLOOR);
    const frag = text("spec.ma");
    expect(frag.confidence).toBeLessThan(RELATION_CONFIDENCE_FLOOR);
  });

  it("empty cards open the picker (never silently typed)", () => {
    const g = text("");
    expect(g.confidence).toBeLessThan(RELATION_CONFIDENCE_FLOOR);
  });
});

describe("cardInferText", () => {
  it("reads the right payload per card kind", () => {
    expect(cardInferText({ kind: "text", payload: { text: "Why does it hold?" } })).toBe("Why does it hold?");
    expect(cardInferText({ kind: "image", payload: { caption: "Plate 4" } })).toBe("Plate 4");
    expect(cardInferText({ kind: "link", payload: { url: "https://x.y", title: "Note" } })).toBe("Note https://x.y");
    expect(cardInferText({ kind: "swatch", payload: { label: "onyx" } })).toBe("onyx");
    expect(cardInferText({ kind: "note", payload: {}, noteText: "from the vault" })).toBe("from the vault");
    expect(cardInferText({ kind: "text", payload: {} })).toBe("");
  });
});
