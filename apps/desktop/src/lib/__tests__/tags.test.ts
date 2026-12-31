import { describe, expect, it } from "vitest";
import {
  collectTagCounts,
  extractInlineTags,
  fuzzyTagScore,
  mergeNoteTags,
  normalizeTag,
  normalizeTags,
  rewriteTagInText,
  suggestTags,
} from "../tags";
import { createDemoBackend } from "../demo";

describe("normalizeTag", () => {
  it("lowercases, strips # and collapses spaces", () => {
    expect(normalizeTag("#Maths")).toBe("maths");
    expect(normalizeTag("  Machine Learning ")).toBe("machine-learning");
    expect(normalizeTag("#maths/calculus")).toBe("maths/calculus");
    expect(normalizeTag("#")).toBeNull();
    expect(normalizeTag("   ")).toBeNull();
    expect(normalizeTag("---")).toBeNull();
  });

  it("dedupes while keeping first-seen order", () => {
    expect(normalizeTags(["Maths", "#maths", "physics", "Physics"])).toEqual(["maths", "physics"]);
  });
});

describe("extractInlineTags", () => {
  it("extracts hashtags from prose and dedupes", () => {
    expect(extractInlineTags("We studied #maths and #calculus, then #maths/vectors.\n\n#Maths again.")).toEqual([
      "maths",
      "calculus",
      "maths/vectors",
    ]);
  });

  it("skips headings, code spans, fenced code, URLs, wiki anchors and link targets", () => {
    const text = [
      "# Heading",
      "",
      "Not tags: # 5, C#, https://example.com/#frag, [[note#heading]], [x](#anchor).",
      "",
      "Inline `#code` here.",
      "",
      "```",
      "#fenced",
      "```",
      "",
      "Real #tag here.",
    ].join("\n");
    expect(extractInlineTags(text)).toEqual(["tag"]);
  });

  it("requires a word boundary and a letter/underscore start", () => {
    expect(extractInlineTags("word#tag")).toEqual([]);
    expect(extractInlineTags("#123")).toEqual([]);
    expect(extractInlineTags("(#paren) #ok")).toEqual(["ok"]);
  });
});

describe("rewriteTagInText", () => {
  it("renames inline tags without touching code spans", () => {
    expect(rewriteTagInText("About #maths and `#maths` and #maths/calc.", "maths", "mathematics")).toBe(
      "About #mathematics and `#maths` and #maths/calc.",
    );
  });

  it("removes inline tags and cleans up one adjacent space", () => {
    expect(rewriteTagInText("hello #maths world", "maths", null)).toBe("hello world");
    expect(rewriteTagInText("#maths at the start", "maths", null)).toBe("at the start");
    expect(rewriteTagInText("kept `#maths` and #maths", "maths", null)).toBe("kept `#maths` and");
    expect(rewriteTagInText("Only inline #maths.", "maths", null)).toBe("Only inline.");
  });
});

describe("mergeNoteTags", () => {
  it("splits explicit frontmatter tags from derived inline-only tags", () => {
    expect(mergeNoteTags(["maths", "Calculus"], ["#maths", "limits", "#LIMITS"])).toEqual({
      explicit: ["maths", "calculus"],
      derived: ["limits"],
      all: ["maths", "calculus", "limits"],
    });
  });
});

describe("tag autocomplete ranking", () => {
  const vault = [
    { tag: "physics", count: 9, frontmatter_count: 9, inline_count: 0 },
    { tag: "philosophy", count: 2, frontmatter_count: 2, inline_count: 0 },
    { tag: "maths", count: 8, frontmatter_count: 8, inline_count: 0 },
    { tag: "mathematics", count: 1, frontmatter_count: 1, inline_count: 0 },
  ];

  it("fuzzy-matches prefixes, substrings and subsequences", () => {
    expect(fuzzyTagScore("phy", "physics")).not.toBeNull();
    expect(fuzzyTagScore("sics", "physics")).not.toBeNull();
    expect(fuzzyTagScore("mth", "mathematics")).not.toBeNull();
    expect(fuzzyTagScore("zzz", "physics")).toBeNull();
  });

  it("ranks exact/prefix matches first and excludes tags already on the note", () => {
    expect(suggestTags("math", vault, new Set()).map((t) => t.tag)).toEqual(["maths", "mathematics"]);
    expect(suggestTags("ph", vault, new Set(["physics"])).map((t) => t.tag)).toEqual(["philosophy"]);
    expect(suggestTags("math", vault, new Set(["maths", "mathematics"]))).toEqual([]);
  });
});

describe("collectTagCounts", () => {
  it("counts distinct notes plus frontmatter and inline sources, sorted by count", () => {
    const counts = collectTagCounts([
      { tags: ["maths", "shared"], inlineTags: ["shared", "inline-only"] },
      { tags: ["shared"], inlineTags: [] },
      { tags: ["maths"], inlineTags: ["inline-only"] },
    ]);
    expect(counts.map((c) => [c.tag, c.count])).toEqual([
      ["inline-only", 2],
      ["maths", 2],
      ["shared", 2],
    ]);
    const shared = counts.find((c) => c.tag === "shared")!;
    expect([shared.frontmatter_count, shared.inline_count]).toEqual([2, 1]);
    const inlineOnly = counts.find((c) => c.tag === "inline-only")!;
    expect([inlineOnly.frontmatter_count, inlineOnly.inline_count]).toEqual([0, 2]);
  });
});

describe("demo backend tags", () => {
  it("sets, lists, renames and deletes tags including inline hashtags", async () => {
    const backend = createDemoBackend();
    const notes = await backend.listNotes();
    const target = notes.find((n) => n.title === "Differentiating from first principles")!;
    expect(target.tags).toContain("maths");

    // Inline hashtag in the body counts as a tag and merges into the graph node.
    const before = await backend.readNote(target.id);
    const write = await backend.writeNote(target.id, `${before.markdown.trim()}\n\nA fresh thought about #limits.`);
    expect(write.note.id).toBe(target.id);
    const afterWrite = await backend.readNote(target.id);
    expect(afterWrite.note.inline_tags).toEqual(["limits"]);
    let counts = await backend.tagCounts();
    const limits = counts.find((c) => c.tag === "limits")!;
    expect([limits.count, limits.frontmatter_count, limits.inline_count]).toEqual([1, 0, 1]);
    const g1 = await backend.graph();
    expect(g1.nodes.find((n) => n.id === target.id)!.tags).toContain("limits");

    // set_note_tags replaces frontmatter tags only; inline tags stay derived.
    const updated = await backend.setNoteTags(target.id, ["Analysis", "#calculus", "analysis"]);
    expect(updated.tags).toEqual(["analysis", "calculus"]);
    expect((await backend.readNote(target.id)).note.inline_tags).toEqual(["limits"]);

    // Rename rewrites frontmatter and inline tags across notes.
    const renamed = await backend.renameTag("limits", "bounds");
    expect(renamed.from).toBe("limits");
    expect(renamed.to).toBe("bounds");
    expect(renamed.notes_changed).toBeGreaterThanOrEqual(1);
    const afterRename = await backend.readNote(target.id);
    expect(afterRename.note.inline_tags).toEqual(["bounds"]);
    expect(afterRename.markdown).toContain("#bounds");
    expect(afterRename.markdown).not.toContain("#limits");
    counts = await backend.tagCounts();
    expect(counts.some((c) => c.tag === "limits")).toBe(false);
    expect(counts.find((c) => c.tag === "bounds")!.count).toBe(1);

    // Editing the text removes the inline tag.
    await backend.writeNote(target.id, "No hashtags left here.");
    const afterEdit = await backend.readNote(target.id);
    expect(afterEdit.note.inline_tags).toEqual([]);
    counts = await backend.tagCounts();
    expect(counts.some((c) => c.tag === "bounds")).toBe(false);

    // Delete removes the tag from frontmatter everywhere.
    const deleted = await backend.deleteTag("analysis");
    expect(deleted.tag).toBe("analysis");
    expect(deleted.notes_changed).toBe(1);
    const afterDelete = await backend.readNote(target.id);
    expect(afterDelete.note.tags).toEqual(["calculus"]);
    expect((await backend.tagCounts()).some((c) => c.tag === "analysis")).toBe(false);
  });
});
