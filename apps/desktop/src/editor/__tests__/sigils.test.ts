import { describe, expect, it } from "vitest";
import { inferKind, liveKindOf } from "../sigils";

describe("live kind inference", () => {
  it("reads explicit sigils first", () => {
    expect(inferKind("? why is the sky blue")).toBe("question");
    expect(inferKind("! energy is conserved")).toBe("claim");
    expect(inferKind("> a child thought")).toBe("branch");
  });

  it("infers kinds from typed cues without a menu", () => {
    expect(inferKind("Why does entropy always increase?")).toBe("question");
    expect(inferKind("claim: the gradient drives flow")).toBe("claim");
    expect(inferKind("Claim: the gradient drives flow")).toBe("claim");
    expect(inferKind("def: enthalpy = internal energy + pV")).toBe("definition");
    expect(inferKind("evidence: measured 4.2 J")).toBe("evidence");
    expect(inferKind("example: a falling apple")).toBe("evidence");
    expect(inferKind("contrast: unlike the first case")).toBe("contrast");
    expect(inferKind("counter: but the limit fails")).toBe("contrast");
    expect(inferKind("aside: parked for later")).toBe("aside");
    expect(inferKind("question: what is a derivative")).toBe("question");
    expect(inferKind("= rate of change")).toBe("definition");
    expect(inferKind("just an ordinary sentence")).toBe("plain");
    expect(inferKind("   ")).toBe("plain");
  });

  it("lets an inferred cue override the stored kind, otherwise keeps the stored kind", () => {
    expect(liveKindOf("Why now?", "plain")).toBe("question");
    expect(liveKindOf("claim: x", "aside")).toBe("claim");
    expect(liveKindOf("plain words", "evidence")).toBe("evidence");
    expect(liveKindOf("", "question")).toBe("question");
  });
});
