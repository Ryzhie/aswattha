import { describe, expect, it } from "vitest";
import { countEdits, suggestState } from "../states";

describe("suggestState", () => {
  it("suggests fleeting for a short note with no links", () => {
    const s = suggestState({ body: "just a thought about graphs", extra: {}, tags: [] });
    expect(s.state).toBe("fleeting");
    expect(s.reason).toBe("5 words, no links yet");
    expect(s.label).toBe("Quick note — 5 words, no links yet");
  });

  it("suggests literature when a source is recorded with a gloss", () => {
    const s = suggestState({
      body: "An integral is a running total of tiny contributions.",
      extra: { source: "NCERT Calculus Ch. 7" },
      tags: ["maths"],
    });
    expect(s.state).toBe("literature");
    expect(s.reason).toContain("source recorded");
  });

  it("suggests developing with links and edits as the reason", () => {
    const s = suggestState({
      current: "fleeting",
      body: "An idea being built, with enough words to matter but no kernel yet.",
      extra: {},
      tags: [],
      links: 6,
      edits: 4,
    });
    expect(s.state).toBe("developing");
    expect(s.reason).toBe("6 links, edited 4 times");
    expect(s.label).toBe("Developing — 6 links, edited 4 times");
    expect(s.allowed).toBe(true);
  });

  it("suggests permanent when a kernel is bonded into the web", () => {
    const body =
      "A specification is a claim about the future written in the present tense. It only earns its keep if it can be wrong, and a reader can check it against the thing that gets built.";
    const s = suggestState({ current: "fleeting", body, extra: { claim: "A spec is a claim." }, tags: [], links: 6, edits: 3 });
    expect(s.state).toBe("permanent");
    expect(s.reason).toContain("claim written");
    expect(s.reason).toContain("6 links");
    expect(s.reason).toContain("edited 3 times");
    expect(s.allowed).toBe(true);
  });

  it("suggests evergreen only with a passed return and two contexts", () => {
    const body = "A kernel sentence that is long enough to count as a real note body for this test.";
    const s = suggestState({ current: "permanent", body, extra: { claim: "Kernel." }, tags: [], links: 3, returnsPassed: true });
    expect(s.state).toBe("evergreen");
    expect(s.reason).toContain("Return passed");
    expect(s.reason).toContain("3 links");
  });

  it("never suggests a state the transition rules block", () => {
    const body =
      "A long note with more than forty words but no kernel, no source, no wikilink and no relations at all. It goes on and on with plain sentences that say very little, so the evidence only earns developing by length while the rules still require a kernel or a bond before developing is allowed from fleeting.";
    const s = suggestState({ current: "fleeting", body, extra: {}, tags: [], links: 0 });
    expect(s.allowed).toBe(true);
    expect(s.state).toBe("fleeting");
  });

  it("keeps an archived note archived", () => {
    const s = suggestState({ current: "archived", body: "Old note with a claim.", extra: { claim: "x" }, tags: [], links: 2 });
    expect(s.state).toBe("archived");
    expect(s.reason).toBe("withdrawn or superseded");
  });

  it("counts edits from block moments and state history", () => {
    expect(countEdits([{ moment_count: 3 }, { moment_count: 1 }], { state_history: [{}, {}] })).toBe(4);
    expect(countEdits(undefined, {})).toBe(0);
  });
});
