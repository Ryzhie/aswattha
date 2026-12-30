import { describe, expect, it } from "vitest";
import {
  blockHeading,
  extractReferences,
  headingMatches,
  linkKind,
  parseReference,
  parseSyntax,
  referenceSyntax,
  slugify,
} from "../reference";
import { parseOutline, renderOutline } from "../outline";
import { applySigil, blockBody, blockKind, blockSigil, parseSigil, SIGIL_MENU, SIGILS } from "../sigils";

describe("reference parsing", () => {
  it("parses notes, headings, blocks, self-anchors and embeds", () => {
    const note = parseReference("Alpha", false)!;
    expect(note.target).toBe("Alpha");
    expect(note.anchor).toBeNull();
    expect(linkKind(note)).toBe("link");

    const heading = parseReference("Alpha#Section One", false)!;
    expect(heading.target).toBe("Alpha");
    expect(heading.anchor).toEqual({ kind: "heading", value: "Section One" });
    expect(referenceSyntax(heading)).toBe("[[Alpha#Section One]]");

    const block = parseReference("Alpha#^blk_01ABC", false)!;
    expect(block.anchor).toEqual({ kind: "block", value: "blk_01ABC" });
    expect(referenceSyntax(block)).toBe("[[Alpha#^blk_01ABC]]");

    const blockNoCaret = parseReference("Alpha#blk_01ABC", false)!;
    expect(blockNoCaret.anchor).toEqual({ kind: "block", value: "blk_01ABC" });

    const self = parseReference("#Heading", false)!;
    expect(self.target).toBe("");
    expect(self.anchor).toEqual({ kind: "heading", value: "Heading" });

    const blockOnly = parseReference("blk_01ABC", false)!;
    expect(blockOnly.target).toBe("");
    expect(blockOnly.anchor).toEqual({ kind: "block", value: "blk_01ABC" });

    const embed = parseReference("Alpha#^blk_01ABC", true)!;
    expect(linkKind(embed)).toBe("transclude");
    expect(referenceSyntax(embed)).toBe("![[Alpha#^blk_01ABC]]");

    const labeled = parseReference("Alpha#H|shown", false)!;
    expect(labeled.label).toBe("shown");
    expect(referenceSyntax(labeled)).toBe("[[Alpha#H|shown]]");

    expect(parseSyntax("![[Alpha#H]]")!.embed).toBe(true);
    expect(parseSyntax("[[Alpha]]")!.target).toBe("Alpha");
    expect(parseReference("", false)).toBeNull();
  });

  it("extracts references from block text", () => {
    const refs = extractReferences("See [[Alpha#H|a]] and ![[Beta#^blk_1]] but not [x](y).");
    expect(refs.length).toBe(2);
    expect(refs[0].target).toBe("Alpha");
    expect(refs[0].anchor).toEqual({ kind: "heading", value: "H" });
    expect(refs[0].label).toBe("a");
    expect(refs[1].embed).toBe(true);
    expect(refs[1].anchor).toEqual({ kind: "block", value: "blk_1" });
  });

  it("matches headings case- and space-insensitively with slug fallback", () => {
    expect(blockHeading("## What the spec has to name")).toBe("What the spec has to name");
    expect(blockHeading("plain")).toBeNull();
    expect(blockHeading("#nospace")).toBeNull();
    expect(headingMatches("## Section One", "section one")).toBe(true);
    expect(headingMatches("## Section One", "Section-One")).toBe(true);
    expect(headingMatches("paragraph", "Section One")).toBe(false);
    expect(slugify("What the spec has to name!")).toBe("what-the-spec-has-to-name");
    expect(slugify("---")).toBe("note");
  });
});

describe("outline projection", () => {
  it("round-trips canonical outline markdown with sigils and indentation", () => {
    const body = [
      "? abstraction is the way of removing the unnecessary details from a topic",
      "",
      "  > this is something that i am thinking",
      "",
      "    ~ oh this is better",
      "",
      "## Heading",
      "",
      "Root again.",
      "",
    ].join("\n");
    const parsed = parseOutline(body);
    expect(parsed.map((b) => [b.text, b.depth, b.kind])).toEqual([
      ["abstraction is the way of removing the unnecessary details from a topic", 0, "question"],
      ["this is something that i am thinking", 1, "branch"],
      ["oh this is better", 2, "fleeting"],
      ["## Heading", 0, "heading"],
      ["Root again.", 0, "plain"],
    ]);
    expect(renderOutline(parsed)).toBe(body);
  });

  it("indents every line of a multi-line child and keeps fenced code intact", () => {
    const blocks = [
      { text: "Root", depth: 0, kind: "plain" as const },
      { text: "```\ncode line\n\nmore\n```", depth: 1, kind: "plain" as const },
    ];
    const rendered = renderOutline(blocks);
    expect(rendered).toBe("Root\n\n  ```\n  code line\n\n  more\n  ```\n");
    expect(parseOutline(rendered).map((b) => [b.text, b.depth, b.kind])).toEqual([
      ["Root", 0, "plain"],
      ["```\ncode line\n\nmore\n```", 1, "plain"],
    ]);
  });

  it("reads steps, implied branches, escapes and branch markers", () => {
    const body = [
      "! A claim.",
      "",
      "> implied child",
      "",
      "\\? literal question",
      "",
      "3. Third step.",
      "",
      ">> span child",
      "",
    ].join("\n");
    const parsed = parseOutline(body);
    expect(parsed.map((b) => [b.text, b.depth, b.kind, b.step ?? null])).toEqual([
      ["A claim.", 0, "claim", null],
      ["implied child", 1, "branch", null],
      ["? literal question", 0, "plain", null],
      ["Third step.", 0, "step", 3],
      ["span child", 1, "branch_span", null],
    ]);
    // Plain text that looks like a sigil is escaped on render.
    expect(renderOutline([{ text: "? literal question", depth: 0, kind: "plain" }])).toBe("\\? literal question\n");
    expect(renderOutline([{ text: "Third step.", depth: 0, kind: "step", step: 3 }])).toBe("3. Third step.\n");
  });
});

describe("sigils", () => {
  it("reads the framework sigil kinds off typed text", () => {
    expect(parseSigil("? Which pigments?").kind).toBe("question");
    expect(parseSigil("! A claim.").kind).toBe("claim");
    expect(parseSigil("= X = Y").kind).toBe("definition");
    expect(parseSigil("+ Evidence.").kind).toBe("evidence");
    expect(parseSigil("/ However.").kind).toBe("contrast");
    expect(parseSigil("~ Maybe.").kind).toBe("fleeting");
    expect(parseSigil("\\ A tangent.").kind).toBe("aside");
    expect(parseSigil("> Branch.").kind).toBe("branch");
    expect(parseSigil(">> Nested branch.").kind).toBe("branch_span");
    expect(parseSigil("3. Third step.").kind).toBe("step");
    expect(parseSigil("3. Third step.").step).toBe(3);
    expect(parseSigil("## Heading").kind).toBe("heading");
    expect(parseSigil("![[Alpha]]").kind).toBe("plain");
    expect(parseSigil("==highlight==").kind).toBe("plain");
    expect(parseSigil("plain sentence").kind).toBe("plain");
  });

  it("strips and replaces sigils", () => {
    expect(parseSigil("? Which pigments?").body).toBe("Which pigments?");
    expect(applySigil("? Which pigments?", "claim")).toBe("! Which pigments?");
    expect(applySigil("! A claim.", "plain")).toBe("A claim.");
    expect(applySigil("A claim.", "evidence")).toBe("+ A claim.");
    expect(applySigil("", "step")).toBe("1. ");
  });

  it("reads kind metadata off a block before the text", () => {
    expect(blockKind({ kind: "question", text: "hello" })).toBe("question");
    expect(blockKind({ text: "? hello" })).toBe("question");
    expect(blockKind({ kind: "branch_span", text: "span" })).toBe("branch_span");
    expect(blockSigil({ kind: "question", text: "hello" })).toBe("?");
    expect(blockSigil({ kind: "step", step: 4, text: "Do it" })).toBe("4.");
    expect(blockSigil({ kind: "heading", text: "## Title" })).toBe("##");
    expect(blockBody({ kind: "question", text: "hello" })).toBe("hello");
    expect(blockBody({ kind: "heading", text: "## Title" })).toBe("Title");
  });

  it("offers the nine framework menu items in order", () => {
    expect(SIGILS.length).toBe(9);
    expect(SIGIL_MENU.map((s) => s.sigil)).toEqual([">", "?", "!", "=", "+", "/", "~", "\\", "1."]);
    expect(SIGIL_MENU.every((s) => s.hotkey)).toBe(true);
  });
});
