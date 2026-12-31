import { describe, expect, it } from "vitest";
import type { NoteSummary } from "../../lib/types";
import { templateById } from "../flowTemplates";
import {
  extractQuote,
  flowLabel,
  inferFlowType,
  inferRelationKind,
  inferTitle,
  prefillAnswers,
  suggestRelationTarget,
  suggestSourceNotes,
  suggestStateForText,
} from "../infer";

function note(title: string, extra: Partial<NoteSummary> = {}): NoteSummary {
  return {
    id: `id_${title}`,
    path: `notes/${title.toLowerCase().replace(/\s+/g, "-")}.md`,
    title,
    note_type: "permanent",
    tags: [],
    aliases: [],
    created: "2026-12-01T00:00:00.000Z",
    updated: "2026-12-01T00:00:00.000Z",
    updated_ms: 1,
    block_count: 1,
    ...extra,
  };
}

describe("inferFlowType", () => {
  it("reads a question as a question flow", () => {
    expect(inferFlowType("Why do notes die in folders?")?.templateId).toBe("question");
    expect(inferFlowType("What would make me notice that a note has gone stale?")?.templateId).toBe("question");
    expect(inferFlowType("Why do notes die in folders")?.templateId).toBe("question");
    expect(inferFlowType("I keep circling this. Why do notes die in folders?")?.templateId).toBe("question");
  });

  it("reads an assertion as a claim flow", () => {
    expect(inferFlowType("Notes should be inferred, not selected.")?.templateId).toBe("claim");
    expect(inferFlowType("A specification is a claim about the future written in the present tense.")?.templateId).toBe("claim");
    expect(inferFlowType("The planner should answer one question on open.")?.templateId).toBe("claim");
  });

  it("reads a definition as a concept flow", () => {
    expect(inferFlowType("A derivative is the limit of a chord's gradient.")?.templateId).toBe("permanent");
    expect(inferFlowType("Derivative: the limit of a chord's gradient as the second point approaches the first")?.templateId).toBe("permanent");
  });

  it("reads a quote or source excerpt as a literature flow", () => {
    expect(inferFlowType("“A specification is a promise with a diff attached.” — Variorum, how my ideas changed")?.templateId).toBe("literature");
    expect(inferFlowType("> An integral is a running total of tiny contributions.")?.templateId).toBe("literature");
    expect(inferFlowType("Reading: The Beginning of Infinity — Deutsch, ch. 2")?.templateId).toBe("literature");
  });

  it("reads a half-idea as an idea flow", () => {
    expect(inferFlowType("idk something about the graph feeling alive")?.templateId).toBe("fleeting");
    expect(inferFlowType("maybe the graph should show stale notes differently")?.templateId).toBe("fleeting");
    expect(inferFlowType("thinking about what a stale note even is...")?.templateId).toBe("fleeting");
  });

  it("returns null for empty text and a reason + confidence for real text", () => {
    expect(inferFlowType("")).toBeNull();
    expect(inferFlowType("  a ")).toBeNull();
    const inf = inferFlowType("Why do notes die in folders?");
    expect(inf).not.toBeNull();
    expect(inf!.reason).toContain("question");
    expect(inf!.confidence).toBeGreaterThan(0.3);
    expect(inf!.confidence).toBeLessThanOrEqual(1);
    expect(inf!.label).toBe("Question flow");
    expect(flowLabel("permanent")).toBe("Concept flow");
  });
});

describe("inferTitle", () => {
  it("derives a clean editable title from the first line", () => {
    expect(inferTitle("Why do notes die in folders?")).toBe("Why do notes die in folders");
    expect(inferTitle("I keep circling this. Why do notes die in folders?", "question")).toBe("Why do notes die in folders");
    expect(inferTitle("“A specification is a promise with a diff attached.” — Variorum, how my ideas changed")).toBe(
      "A specification is a promise with a diff attached",
    );
    expect(inferTitle("“A specification is a promise with a diff attached.” — Variorum", "literature")).toBe(
      "A specification is a promise with a diff attached",
    );
    expect(inferTitle("Reading: The Beginning of Infinity — Deutsch, ch. 2")).toBe("The Beginning of Infinity");
    expect(inferTitle("Reading: The Beginning of Infinity — Deutsch, ch. 2", "literature")).toBe("The Beginning of Infinity");
    expect(inferTitle("claim: folders are cheap")).toBe("folders are cheap");
    expect(inferTitle("   ")).toBe("Untitled");
  });
});

describe("prefillAnswers", () => {
  const t = (id: string) => templateById(id)!;

  it("prefills a question flow and keeps the rest for the following prompts", () => {
    const answers = prefillAnswers(t("question"), "I keep circling this. Why do notes die in folders? Because links decay.");
    expect(answers.question).toBe("Why do notes die in folders?");
    expect(answers.matters).toBe("I keep circling this.");
    expect(answers.answer).toBe("Because links decay.");
  });

  it("prefills a claim flow sentence by sentence", () => {
    const answers = prefillAnswers(t("claim"), "A spec is a claim. It can be checked against the build. Some specs set direction.");
    expect(answers.claim).toBe("A spec is a claim.");
    expect(answers.evidence).toBe("It can be checked against the build.");
    expect(answers.counterpoint).toBe("Some specs set direction.");
  });

  it("prefills a concept flow kernel and definition", () => {
    const answers = prefillAnswers(t("permanent"), "A derivative is the limit of a chord's gradient. Write the difference quotient.");
    expect(answers.kernel).toBe("A derivative is the limit of a chord's gradient.");
    expect(answers.definition).toBe("Write the difference quotient.");
  });

  it("prefills a literature flow from a quote, its attribution and any gloss", () => {
    const answers = prefillAnswers(t("literature"), "“An integral is a running total.” — NCERT Calculus Ch. 7\nI keep meeting it in probability.");
    expect(answers.quote).toBe("An integral is a running total.");
    expect(answers.source).toBe("NCERT Calculus Ch. 7");
    expect(answers.gloss).toBe("I keep meeting it in probability.");
    const onlyQuote = prefillAnswers(t("literature"), "“An integral is a running total.” — NCERT Calculus Ch. 7");
    expect(onlyQuote.source).toBe("NCERT Calculus Ch. 7");
    expect(onlyQuote.gloss).toBeUndefined();
  });

  it("keeps the whole seed for a fleeting idea", () => {
    expect(prefillAnswers(t("fleeting"), "idk something about the graph")).toEqual({ spark: "idk something about the graph" });
    expect(extractQuote("“An integral is a running total.” — NCERT")).toMatchObject({ quote: "An integral is a running total.", attribution: "NCERT" });
  });
});

describe("inferRelationKind", () => {
  it("infers the most likely relation from the proposal text", () => {
    expect(inferRelationKind("because the data shows it").kind).toBe("supports");
    expect(inferRelationKind("That is wrong — they cannot both be true.").kind).toBe("contradicts");
    expect(inferRelationKind("What if the opposite is true?").kind).toBe("questions");
    expect(inferRelationKind("For example, the chain rule on a circle.").kind).toBe("exemplifies");
    expect(inferRelationKind("This note implements the planner design.").kind).toBe("used-by");
    expect(inferRelationKind("According to the paper by Deutsch, it holds.").kind).toBe("cites");
    expect(inferRelationKind("It extends the idea further.").kind).toBe("extends");
    expect(inferRelationKind("It sharpens the claim and clarifies it.").kind).toBe("refines");
  });

  it("respects the allowed list and the default", () => {
    expect(inferRelationKind("However, folders are cheap.", { allowed: ["contrasts", "contradicts", "questions"] }).kind).toBe("contrasts");
    expect(inferRelationKind("That is wrong and contradicts it", { allowed: ["contrasts", "questions"], defaultKind: "questions" }).kind).toBe(
      "questions",
    );
    const fallback = inferRelationKind("zzz", { allowed: ["supports", "extends"], defaultKind: "extends" });
    expect(fallback.kind).toBe("extends");
    expect(fallback.reason).toBe("most likely connection");
  });

  it("reads connect-proposal evidence", () => {
    expect(inferRelationKind("shares #spec #mechanics", { allowed: ["supports", "extends", "contrasts"] }).kind).toBe("supports");
    expect(inferRelationKind("2 shared terms: derivative, limit", { allowed: ["supports", "extends", "contrasts"] }).kind).toBe("extends");
  });
});

describe("suggestRelationTarget", () => {
  const notes = [
    note("Why notes die in folders", { tags: ["system"] }),
    note("Rebuilding the planner", { tags: ["system", "planner"] }),
    note("Reading: The Beginning of Infinity", { tags: ["reading"] }),
    note("spec.ma", { aliases: ["spec"] }),
  ];

  it("matches a note named or echoed in the text", () => {
    expect(suggestRelationTarget("Why do notes die in folders?", notes)?.target).toBe("Why notes die in folders");
    expect(suggestRelationTarget("The planner should answer one question on open", notes)?.target).toBe("Rebuilding the planner");
    expect(suggestRelationTarget("See [[spec.ma]] for the claim", notes)?.target).toBe("spec.ma");
    expect(suggestRelationTarget("hello world", notes)).toBeNull();
  });

  it("suggests source notes for a citation", () => {
    const empty = suggestSourceNotes("", notes);
    expect(empty.map((s) => s.note.title)).toContain("Reading: The Beginning of Infinity");
    const matched = suggestSourceNotes("Beginning of Infinity", notes);
    expect(matched[0].note.title).toBe("Reading: The Beginning of Infinity");
  });
});

describe("suggestStateForText", () => {
  it("maps the inferred kind to a starting lifecycle state", () => {
    expect(suggestStateForText("Why do notes die in folders?").state).toBe("fleeting");
    expect(suggestStateForText("“A specification is a promise with a diff attached.” — Variorum").state).toBe("literature");
    expect(suggestStateForText("Notes should be inferred, not selected.").state).toBe("developing");
    expect(suggestStateForText("A derivative is the limit of a chord's gradient.").state).toBe("permanent");
  });
});
