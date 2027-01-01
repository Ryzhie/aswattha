import { describe, expect, it } from "vitest";
import { analyseFlow, flowSkeleton } from "../flowInfer";
import { inferKind } from "../sigils";

describe("flow inference — the browser mirror of aswattha-core flow.rs", () => {
  it("reads a causal chain and links cause to effect to conclusion", () => {
    const d = analyseFlow([
      "Because the cache is cold, every request waits on the disk.",
      "That delay leads to a timeout.",
      "Therefore the client retries.",
    ]);
    expect(d.units.map((u) => u.role)).toEqual(["premise", "result", "result"]);
    expect(d.flows.some((f) => f.from === 1 && f.to === 2 && f.rel === "causes")).toBe(true);
    expect(d.skeleton.structure).toBe("causal_chain");
    expect(d.skeleton.confidence).toBeGreaterThan(0.7);
  });

  it("reads a two-sided argument: opposite poles and a closing overall", () => {
    const d = analyseFlow([
      "On the one hand the plan is cheap.",
      "On the other hand it is slow to build.",
      "Overall it is worth it.",
    ]);
    expect(d.flows.some((f) => f.from === 1 && f.to === 0 && f.rel === "contrasts")).toBe(true);
    expect(d.flows.some((f) => f.from === 0 && f.to === 2 && f.rel === "causes")).toBe(true);
    expect(d.flows.some((f) => f.from === 1 && f.to === 2 && f.rel === "causes")).toBe(true);
    expect(d.skeleton.structure).toBe("two_sided");
  });

  it("reads question → answer, example, definition and sequence", () => {
    const qa = analyseFlow(["Why do leaves change colour?", "Because the days get shorter."]);
    expect(qa.units.map((u) => u.role)).toEqual(["question", "answer"]);
    expect(qa.flows.some((f) => f.from === 1 && f.to === 0 && f.rel === "answers")).toBe(true);
    expect(qa.skeleton.structure).toBe("question_answer");

    const ex = analyseFlow(["A prime number is a whole number.", "For example, seven is prime."]);
    expect(ex.flows.some((f) => f.rel === "illustrates")).toBe(true);
    expect(ex.skeleton.structure).toBe("definition_example_claim");

    const def = analyseFlow(["The cache keeps recent data close.", "A cache means a small fast store."]);
    expect(def.flows.some((f) => f.from === 1 && f.to === 0 && f.rel === "defines")).toBe(true);

    const seq = analyseFlow(["First, preheat the oven.", "Next, mix the flour and sugar.", "Finally, bake for forty minutes."]);
    expect(seq.skeleton.structure).toBe("sequence");
  });

  it("W98 — a question that opens with a contrastive connective is a contrast that opposes the note before", () => {
    const d = analyseFlow(["The outline looks tidy.", "But, is it even useful in the end?"]);
    expect(d.units.map((u) => u.role)).toEqual(["claim", "contrast"]);
    expect(d.units[1].cue).toBe("but");
    expect(d.flows.some((f) => f.from === 1 && f.to === 0 && f.rel === "contrasts")).toBe(true);

    const and = analyseFlow(["The outline looks tidy.", "And is it even useful in the end?"]);
    expect(and.units[1].role).toBe("question");
    expect(and.flows.some((f) => f.from === 1 && f.rel === "contrasts")).toBe(false);

    const mid = analyseFlow(["The tool is fast.", "It is, however, hard to learn."]);
    expect(mid.units[1].role).toBe("contrast");
    expect(mid.flows.some((f) => f.from === 1 && f.to === 0 && f.rel === "contrasts")).toBe(true);

    const answered = analyseFlow([
      "We need the tool.",
      "But, is it even useful in the end?",
      "Yes, it saves an hour a day.",
    ]);
    expect(answered.units[1].role).toBe("contrast");
    expect(answered.units[2].role).toBe("answer");
    expect(answered.flows.some((f) => f.from === 2 && f.to === 1 && f.rel === "answers")).toBe(true);
  });

  it("leaves plain narrative plain", () => {
    const d = analyseFlow(["The cat sat on the mat.", "It was a sunny day.", "A bird flew past the window."]);
    expect(d.skeleton.structure).toBe("plain");
    expect(d.flows.length).toBe(0);
  });

  it("gives the same block kinds as the core cue table", () => {
    expect(inferKind("On the other hand, the second option is faster.")).toBe("contrast");
    expect(inferKind("Resilience is the capacity to recover quickly.")).toBe("definition");
    expect(inferKind("Because the cache is cold, it waits on the disk.")).toBe("claim");
    expect(inferKind("Therefore the client retries the request.")).toBe("claim");
    expect(inferKind("Why do leaves change colour?")).toBe("question");
    expect(inferKind("But, is it even useful in the end?")).toBe("contrast");
    expect(inferKind("Still, is it useful?")).toBe("contrast");
    expect(inferKind("And is it even useful in the end?")).toBe("question");
    expect(inferKind("just an ordinary sentence")).toBe("plain");
    expect(inferKind("The ~~old~~ plan is still good")).not.toBe("fleeting");
    expect(inferKind("a half idea ~")).toBe("fleeting");
    expect(flowSkeleton(["On one hand it is cheap.", "On the other hand it is slow.", "Overall it works."]).structure).toBe("two_sided");
  });
});
