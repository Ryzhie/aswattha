import { describe, expect, it } from "vitest";
import { layoutGraph } from "../../graph/layout";
import type { GraphEdge, GraphNode, NoteSummary } from "../../lib/types";
import {
  RELATION_PALETTE,
  extractInlineRelations,
  incomingGroups,
  isRelationKind,
  mergeInlineRelations,
  nodeRelations,
  orderedPalette,
  outgoingGroups,
  paletteOrder,
  relationInfo,
  searchNotes,
  suggestRelation,
  wikilinkTarget,
} from "../relationModel";

function note(id: string, title: string, extra: Partial<NoteSummary> = {}): NoteSummary {
  return {
    id,
    path: `notes/${title.toLowerCase().replace(/\s+/g, "-")}.md`,
    title,
    tags: [],
    aliases: [],
    created: "2026-12-01T00:00:00Z",
    updated: "2026-12-01T00:00:00Z",
    updated_ms: 1000,
    block_count: 1,
    ...extra,
  };
}

const NOTES = [
  note("n1", "Chain rule, geometrically", { updated_ms: 500 }),
  note("n2", "Differentiating from first principles", { updated_ms: 400 }),
  note("n3", "Why notes die in folders", { updated_ms: 300 }),
  note("n4", "The ashvattha inversion", { updated_ms: 200, aliases: ["Tree of life"] }),
  note("n5", "Integration as accumulation", { updated_ms: 100, tags: ["calculus"] }),
];
const resolve = (target: string) => {
  const t = target.trim().toLowerCase();
  return (
    NOTES.find((n) => n.id === target) ??
    NOTES.find((n) => n.title.toLowerCase() === t) ??
    NOTES.find((n) => n.aliases.some((a) => a.toLowerCase() === t)) ??
    NOTES.find((n) => n.path.replace(/\.md$/, "").split("/").pop()?.toLowerCase() === t) ??
    null
  );
};

describe("relation palette", () => {
  it("has the seven one-tap verbs in order", () => {
    expect(RELATION_PALETTE.map((m) => m.id)).toEqual([
      "supports",
      "contradicts",
      "expands",
      "questions",
      "exemplifies",
      "inspired-by",
      "implements",
    ]);
    expect(RELATION_PALETTE.map((m) => m.verb)).toEqual([
      "supports",
      "contradicts",
      "expands",
      "questions",
      "is an example of",
      "inspired by",
      "implements",
    ]);
  });

  it("maps the older stored kinds and aliases to the same verbs", () => {
    expect(relationInfo("extends").id).toBe("expands");
    expect(relationInfo("extends").verb).toBe("expands");
    expect(relationInfo("question").id).toBe("questions");
    expect(relationInfo("example").id).toBe("exemplifies");
    expect(relationInfo("exemplifies").verb).toBe("is an example of");
    expect(relationInfo("inspired_by").id).toBe("inspired-by");
    expect(relationInfo("inspired by").id).toBe("inspired-by");
    expect(relationInfo("contrasts").verb).toBe("contrasts with");
    expect(relationInfo("prerequisite-of").id).toBe("prerequisite-of");
  });

  it("keeps an unknown kind readable instead of dropping it", () => {
    const m = relationInfo("resonates-with");
    expect(m.verb).toBe("resonates-with");
    expect(m.inverse).toBe("resonates-with");
    expect(m.icon).toBe("link");
  });

  it("treats every edge kind except link as a relation", () => {
    expect(isRelationKind("supports")).toBe(true);
    expect(isRelationKind("extends")).toBe(true);
    expect(isRelationKind("resonates-with")).toBe(true);
    expect(isRelationKind("link")).toBe(false);
    expect(isRelationKind("  ")).toBe(false);
  });

  it("puts the suggested relation first and leaves the rest in palette order", () => {
    const ordered = orderedPalette("contradicts");
    expect(ordered.map((m) => m.id)).toEqual([
      "contradicts",
      "supports",
      "expands",
      "questions",
      "exemplifies",
      "inspired-by",
      "implements",
    ]);
    expect(paletteOrder("extends")).toBe(2);
    expect(paletteOrder("contrasts")).toBe(RELATION_PALETTE.length);
  });
});

describe("extractInlineRelations", () => {
  it("reads all seven shorthands straight from prose", () => {
    const body = [
      "This supports [[Chain rule, geometrically]].",
      "But it contradicts [[Differentiating from first principles]].",
      "It expands [[Integration as accumulation]].",
      "It questions [[Why notes die in folders]].",
      "For example: [[Chain rule, geometrically]]",
      "Inspired by [[The ashvattha inversion]].",
      "It implements [[The ashvattha inversion]].",
    ].join("\n");
    expect(extractInlineRelations(body)).toEqual([
      { kind: "supports", target: "Chain rule, geometrically" },
      { kind: "contradicts", target: "Differentiating from first principles" },
      { kind: "expands", target: "Integration as accumulation" },
      { kind: "questions", target: "Why notes die in folders" },
      { kind: "exemplifies", target: "Chain rule, geometrically" },
      { kind: "inspired-by", target: "The ashvattha inversion" },
      { kind: "implements", target: "The ashvattha inversion" },
    ]);
  });

  it("accepts the brief's exact shorthands including 'example: [[X]]' and 'inspired by [[X]]'", () => {
    expect(extractInlineRelations("contradicts [[A]]")).toEqual([{ kind: "contradicts", target: "A" }]);
    expect(extractInlineRelations("supports [[A]]")).toEqual([{ kind: "supports", target: "A" }]);
    expect(extractInlineRelations("questions [[A]]")).toEqual([{ kind: "questions", target: "A" }]);
    expect(extractInlineRelations("expands [[A]]")).toEqual([{ kind: "expands", target: "A" }]);
    expect(extractInlineRelations("inspired by [[A]]")).toEqual([{ kind: "inspired-by", target: "A" }]);
    expect(extractInlineRelations("example: [[A]]")).toEqual([{ kind: "exemplifies", target: "A" }]);
    expect(extractInlineRelations("implements [[A]]")).toEqual([{ kind: "implements", target: "A" }]);
  });

  it("is case-insensitive and handles aliases, headings and leading punctuation", () => {
    expect(extractInlineRelations("Contradicts [[chain-rule|the chain rule]]")).toEqual([
      { kind: "contradicts", target: "chain-rule" },
    ]);
    expect(extractInlineRelations("- Supports [[Chain rule#Proof]]")).toEqual([
      { kind: "supports", target: "Chain rule" },
    ]);
    expect(extractInlineRelations("(questions [[Why?]])")).toEqual([{ kind: "questions", target: "Why?" }]);
    expect(wikilinkTarget("Target|Alias")).toBe("Target");
  });

  it("ignores wikilinks with no relation verb before them", () => {
    expect(extractInlineRelations("See [[Chain rule, geometrically]] for the proof.")).toEqual([]);
    expect(extractInlineRelations("This supports the claim, but [[Chain rule]] says otherwise.")).toEqual([]);
    expect(extractInlineRelations("unsupported [[A]] and mycontradicts [[B]]")).toEqual([]);
    expect(extractInlineRelations("plain text, no links")).toEqual([]);
  });

  it("does not match a verb from an earlier sentence or line", () => {
    expect(extractInlineRelations("contradicts the old view.\nSee [[A]]")).toEqual([]);
    expect(extractInlineRelations("supports [[A]] and [[B]]")).toEqual([{ kind: "supports", target: "A" }]);
  });

  it("deduplicates repeated shorthands for the same target", () => {
    expect(extractInlineRelations("contradicts [[A]]\nAgain: contradicts [[a]]\nsupports [[A]]")).toEqual([
      { kind: "contradicts", target: "A" },
      { kind: "supports", target: "A" },
    ]);
  });

  it("reads legacy verbs as their families", () => {
    expect(extractInlineRelations("extends [[A]]")).toEqual([{ kind: "expands", target: "A" }]);
    expect(extractInlineRelations("is an example of [[A]]")).toEqual([{ kind: "exemplifies", target: "A" }]);
    expect(extractInlineRelations("contrasts with [[A]]")).toEqual([{ kind: "contrasts", target: "A" }]);
  });
});

describe("mergeInlineRelations", () => {
  it("adds new relations and resolves targets to the real note title", () => {
    const res = mergeInlineRelations([], [{ kind: "contradicts", target: "Tree of life" }], resolve, "n1");
    expect(res.added).toEqual([{ kind: "contradicts", target: "The ashvattha inversion" }]);
    expect(res.all).toEqual(res.added);
  });

  it("does not duplicate an existing relation, across kind aliases and target aliases", () => {
    const existing = [{ kind: "extends", target: "Integration as accumulation" }];
    const res = mergeInlineRelations(
      existing,
      [
        { kind: "expands", target: "integration-as-accumulation" },
        { kind: "supports", target: "Tree of life" },
      ],
      resolve,
      "n1",
    );
    expect(res.added).toEqual([{ kind: "supports", target: "The ashvattha inversion" }]);
    expect(res.all).toHaveLength(2);
  });

  it("skips self-relations and keeps existing order", () => {
    const existing = [{ kind: "supports", target: "Chain rule, geometrically" }];
    const res = mergeInlineRelations(
      existing,
      [
        { kind: "contradicts", target: "n2" },
        { kind: "questions", target: "Chain rule, geometrically" },
      ],
      resolve,
      "n2",
    );
    expect(res.added).toEqual([{ kind: "questions", target: "Chain rule, geometrically" }]);
    expect(res.all[0]).toEqual(existing[0]);
  });

  it("returns nothing added when every shorthand already exists", () => {
    const existing = [{ kind: "contradicts", target: "Chain rule, geometrically" }];
    const res = mergeInlineRelations(existing, [{ kind: "contradicts", target: "Chain rule, geometrically" }], resolve, "n2");
    expect(res.added).toEqual([]);
    expect(res.all).toEqual(existing);
  });
});

describe("suggestRelation", () => {
  it("suggests contradicts for but / however / wrong", () => {
    expect(suggestRelation("However, the standard proof is wrong.").kind).toBe("contradicts");
    expect(suggestRelation("It looks tidy, but the limit is false.").kind).toBe("contradicts");
    expect(suggestRelation("This contradicts the earlier claim.").kind).toBe("contradicts");
  });

  it("suggests supports for because / evidence / confirms", () => {
    expect(suggestRelation("The evidence confirms the limit because the chord collapses.").kind).toBe("supports");
    expect(suggestRelation("The data proves it, therefore the rule holds.").kind).toBe("supports");
  });

  it("suggests expands, questions, exemplifies, inspired-by and implements from their cues", () => {
    expect(suggestRelation("This also expands the idea and builds on the earlier note.").kind).toBe("expands");
    expect(suggestRelation("Built on the earlier note.").kind).toBe("expands");
    expect(suggestRelation("Why does the wave not lose matter? It is unclear whether it does.").kind).toBe("questions");
    expect(suggestRelation("For example, the chain rule shows the pattern.").kind).toBe("exemplifies");
    expect(suggestRelation("Inspired by the ashvattha inversion, I wrote this.").kind).toBe("inspired-by");
    expect(suggestRelation("I will implement this in code and ship the prototype.").kind).toBe("implements");
    expect(suggestRelation("We built the prototype in code.").kind).toBe("implements");
  });

  it("uses the target title as a lighter cue", () => {
    expect(suggestRelation("A short note.", "Why notes die in folders").kind).toBe("questions");
  });

  it("defaults to supports when there is no cue and ignores words that merely contain a cue", () => {
    const empty = suggestRelation("");
    expect(empty.kind).toBe("supports");
    expect(empty.score).toBe(0);
    expect(suggestRelation("butter and unsupported claims").kind).toBe("supports");
  });

  it("reports the cue that won", () => {
    const s = suggestRelation("However, it fails.");
    expect(s.meta.id).toBe("contradicts");
    expect(s.cue).toBe("however");
    expect(s.score).toBeGreaterThan(0);
  });
});

describe("searchNotes", () => {
  it("ranks exact, prefix, word-start, substring, alias, path and tag matches", () => {
    expect(searchNotes(NOTES, "chain rule", "n2")[0].title).toBe("Chain rule, geometrically");
    expect(searchNotes(NOTES, "ashvattha", "n1")[0].id).toBe("n4");
    expect(searchNotes(NOTES, "tree of life", "n1")[0].id).toBe("n4");
    expect(searchNotes(NOTES, "calculus", "n1")[0].id).toBe("n5");
    expect(searchNotes(NOTES, "why", "n1")[0].id).toBe("n3");
  });

  it("excludes the current note and caps results", () => {
    expect(searchNotes(NOTES, "chain", "n1")).toEqual([]);
    expect(searchNotes(NOTES, "", "n1", 2).map((n) => n.id)).toEqual(["n2", "n3"]);
  });

  it("returns nothing when no note matches", () => {
    expect(searchNotes(NOTES, "zzzz")).toEqual([]);
  });
});

describe("grouping helpers", () => {
  const edges: GraphEdge[] = [
    { from: "n2", to: "n1", kind: "contradicts", count: 1 },
    { from: "n3", to: "n1", kind: "contradicts", count: 1 },
    { from: "n4", to: "n1", kind: "supports", count: 1 },
    { from: "n5", to: "n1", kind: "extends", count: 1 },
    { from: "n1", to: "n2", kind: "link", count: 2 },
    { from: "n1", to: "n3", kind: "questions", count: 1 },
    { from: "n1", to: "n1", kind: "supports", count: 1 },
  ];
  const titleOf = (id: string) => NOTES.find((n) => n.id === id)?.title;

  it("groups incoming relations by kind family with source lists and counts", () => {
    const groups = incomingGroups(edges, "n1", titleOf);
    expect(groups.map((g) => [g.id, g.count])).toEqual([
      ["contradicts", 2],
      ["supports", 1],
      ["expands", 1],
    ]);
    const contra = groups[0];
    expect(contra.meta.inverse).toBe("contradicted by");
    expect(contra.sources.map((s) => s.title)).toEqual([
      "Differentiating from first principles",
      "Why notes die in folders",
    ]);
  });

  it("groups outgoing relations by kind with resolved targets", () => {
    const groups = outgoingGroups(
      [
        { kind: "supports", target: "Chain rule, geometrically" },
        { kind: "supports", target: "Tree of life" },
        { kind: "extends", target: "Integration as accumulation" },
        { kind: "contrasts", target: "Missing note" },
      ],
      resolve,
    );
    expect(groups.map((g) => [g.id, g.count])).toEqual([
      ["supports", 2],
      ["expands", 1],
      ["contrasts", 1],
    ]);
    expect(groups[0].targets.map((t) => t.resolved?.id)).toEqual(["n1", "n4"]);
    expect(groups[2].targets[0].resolved).toBeNull();
  });

  it("colours typed relation edges by relation and lets them win over plain links", () => {
    const notes = NOTES.slice(0, 3);
    const nodes: GraphNode[] = notes.map((n) => ({
      id: n.id,
      title: n.title,
      path: n.path,
      tags: n.tags,
      aliases: n.aliases,
      updated_ms: n.updated_ms,
      link_count: 0,
      backlink_count: 0,
    }));
    const layout = layoutGraph(
      {
        nodes,
        edges: [
          { from: "n1", to: "n2", kind: "link", count: 1 },
          { from: "n1", to: "n2", kind: "contradicts", count: 1 },
          { from: "n1", to: "n3", kind: "supports", count: 1 },
        ],
        unresolved: [],
      },
      notes,
    );
    const edge = (x: string, y: string) =>
      layout.edges.find(
        (e) =>
          (layout.nodes[e.a].id === x && layout.nodes[e.b].id === y) ||
          (layout.nodes[e.a].id === y && layout.nodes[e.b].id === x),
      );
    expect(edge("n1", "n2")?.relation).toBe("contradicts");
    expect(edge("n1", "n2")?.color).toBe("#be8c9c");
    expect(edge("n1", "n3")?.relation).toBe("supports");
    expect(edge("n1", "n3")?.color).toBe("#89ab92");
  });

  it("reads both directions for a Canopy hover card", () => {
    const rels = nodeRelations("n1", edges, titleOf);
    expect(rels.outgoing.map((r) => [r.meta.verb, r.title])).toEqual([
      ["questions", "Why notes die in folders"],
    ]);
    expect(rels.incoming.map((r) => [r.meta.inverse, r.title])).toEqual([
      ["supported by", "The ashvattha inversion"],
      ["contradicted by", "Differentiating from first principles"],
      ["contradicted by", "Why notes die in folders"],
      ["expanded by", "Integration as accumulation"],
    ]);
  });
});
