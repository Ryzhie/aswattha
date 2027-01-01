import { describe, expect, it } from "vitest";
import {
  buildFolderIndex,
  filterFolderEntries,
  folderIndexId,
  normalizeFolderPath,
  sortFolderEntries,
  type FolderBranchNode,
  type FolderNoteNode,
  type FolderTreeEntry,
} from "../folderIndex";
import type { Concept, Graph, NoteSummary } from "../types";

function note(id: string, path: string, title: string, updated_ms = 0, note_type: string | null = null): NoteSummary {
  return {
    id,
    path,
    title,
    note_type,
    tags: [],
    aliases: [],
    created: "",
    updated: "",
    updated_ms,
    block_count: 1,
  };
}

const ID_A = "01JAR4Z7M0K7F2MQ6T4W8B9X01A";
const ID_B = "01JAR4Z7M0K7F2MQ6T4W8B9X01B";
const ID_C = "01JAR4Z7M0K7F2MQ6T4W8B9X01C";
const ID_D = "01JAR4Z7M0K7F2MQ6T4W8B9X01D";
const ID_E = "01JAR4Z7M0K7F2MQ6T4W8B9X01E";

const NOTES: NoteSummary[] = [
  note(ID_A, "notes/03 ANALYSIS/alpha.md", "Alpha", 500, "permanent"),
  note(ID_B, "notes/03 ANALYSIS/beta.md", "Beta", 400, "fleeting"),
  note(ID_C, "notes/03 ANALYSIS/gamma.md", "Gamma", 300, "literature"),
  note(ID_D, "notes/03 ANALYSIS/Sub/delta.md", "Delta", 200, "developing"),
  note(ID_E, "notes/01 SPECS/epsilon.md", "Epsilon", 100, "permanent"),
];

const GRAPH: Graph = {
  nodes: [],
  unresolved: [],
  edges: [
    { from: ID_A, to: ID_B, kind: "link", count: 1 },
    { from: ID_A, to: ID_B, kind: "supports", count: 1 },
    { from: ID_A, to: ID_C, kind: "link", count: 1 },
    { from: ID_B, to: ID_C, kind: "link", count: 1 },
    { from: ID_C, to: ID_E, kind: "link", count: 1 },
    { from: ID_E, to: ID_A, kind: "bonds", count: 1, origin: "inferred" },
  ],
};

const CONCEPTS: Concept[] = [
  {
    id: "cl_mech",
    name: "Mechanics of thought",
    summary: "",
    members: [ID_A, ID_B],
    color: "sky",
    created_ms: 0,
    updated_ms: 0,
    origin: "manual",
    score: {
      integration: 0,
      density: 0,
      coherence: 0,
      distinctness: 0,
      internal_relations: 0,
      internal_echoes: 0,
      cut_to_outside: 0,
      assessed_ms: 0,
    },
  },
];

describe("folderIndexId", () => {
  it("is the uppercased tail of the note id", () => {
    expect(folderIndexId(ID_A)).toBe("B9X01A");
    expect(folderIndexId("01demo000000000000000001")).toBe("000001");
    expect(folderIndexId("note-ab_cd-ef12")).toBe("CDEF12");
    expect(folderIndexId("")).toBe("000000");
  });

  it("normalises folder paths", () => {
    expect(normalizeFolderPath("notes/03 ANALYSIS/")).toBe("03 ANALYSIS");
    expect(normalizeFolderPath("\\03 ANALYSIS")).toBe("03 ANALYSIS");
    expect(normalizeFolderPath("")).toBe("");
  });
});

describe("buildFolderIndex", () => {
  const index = buildFolderIndex({
    folder: "03 ANALYSIS",
    notes: NOTES,
    folders: ["03 ANALYSIS", "03 ANALYSIS/Sub", "01 SPECS"],
    graph: GRAPH,
    concepts: CONCEPTS,
  });

  it("collects the branch's notes with stable index ids", () => {
    expect(index.name).toBe("03 ANALYSIS");
    expect(index.pathLabel).toBe("notes/03 ANALYSIS");
    expect(index.entries.map((e) => e.title)).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
    for (const e of index.entries) expect(e.indexId).toBe(folderIndexId(e.id));
    expect(index.entries.map((e) => e.indexId)).toEqual(["B9X01A", "B9X01B", "B9X01D", "B9X01C"]);
  });

  it("counts real links only — inside, out, and per note", () => {
    const c = index.counts;
    expect(c.notes).toBe(4);
    expect(c.branches).toBe(1);
    expect(c.linksInside).toBe(3);
    expect(c.linksOut).toBe(1);
    expect(c.updatedMs).toBe(500);
    const alpha = index.entries.find((e) => e.title === "Alpha")!;
    expect(alpha.linksOut).toBe(2);
    expect(alpha.linksIn).toBe(0);
    const gamma = index.entries.find((e) => e.title === "Gamma")!;
    expect(gamma.linksIn).toBe(2);
    expect(gamma.linksOut).toBe(1);
    // an inferred bond is not a link
    expect(alpha.linksIn).toBe(0);
    expect(alpha.concept?.name).toBe("Mechanics of thought");
    expect(index.entries.find((e) => e.title === "Gamma")!.concept).toBeNull();
  });

  it("nests notes under the note they link from, and sub-folders as sub-branches", () => {
    expect(index.tree.map((n) => n.kind)).toEqual(["note", "branch"]);
    const root = index.tree[0] as FolderNoteNode;
    expect(root.entry.title).toBe("Alpha");
    expect(root.children.map((c) => (c as FolderNoteNode).entry.title)).toEqual(["Beta", "Gamma"]);
    const sub = index.tree[1] as FolderBranchNode;
    expect(sub.name).toBe("Sub");
    expect(sub.counts.notes).toBe(1);
    expect(sub.counts.linksInside).toBe(0);
    expect(sub.children.map((c) => (c as FolderNoteNode).entry.title)).toEqual(["Delta"]);
  });

  it("puts notes in a link loop in the tree rather than dropping them", () => {
    const loop: Graph = {
      nodes: [],
      unresolved: [],
      edges: [
        { from: ID_A, to: ID_B, kind: "link", count: 1 },
        { from: ID_B, to: ID_A, kind: "link", count: 1 },
      ],
    };
    const loopIndex = buildFolderIndex({ folder: "03 ANALYSIS", notes: NOTES, folders: [], graph: loop });
    const titles: string[] = [];
    const walk = (items: FolderTreeEntry[]) => {
      for (const n of items) {
        if (n.kind === "note") {
          titles.push(n.entry.title);
          walk(n.children);
        }
      }
    };
    walk(loopIndex.tree);
    expect(titles).toContain("Alpha");
    expect(titles).toContain("Beta");
  });

  it("shows a folder with only sub-folders as branches", () => {
    const empty = buildFolderIndex({
      folder: "05 EMPTY",
      notes: NOTES,
      folders: ["05 EMPTY", "05 EMPTY/Sub"],
    });
    expect(empty.entries).toEqual([]);
    expect(empty.counts.notes).toBe(0);
    expect(empty.counts.branches).toBe(1);
    expect(empty.counts.updatedMs).toBeNull();
    expect(empty.tree.map((n) => n.kind)).toEqual(["branch"]);
    expect((empty.tree[0] as FolderBranchNode).name).toBe("Sub");
  });

  it("is empty when the folder holds nothing", () => {
    const empty = buildFolderIndex({ folder: "99 NOTHING", notes: NOTES, folders: [] });
    expect(empty.entries).toEqual([]);
    expect(empty.tree).toEqual([]);
    expect(empty.counts.linksInside).toBe(0);
    expect(empty.counts.linksOut).toBe(0);
  });
});

describe("table helpers", () => {
  const index = buildFolderIndex({
    folder: "03 ANALYSIS",
    notes: NOTES,
    folders: ["03 ANALYSIS", "03 ANALYSIS/Sub"],
    graph: GRAPH,
    concepts: CONCEPTS,
  });

  it("sorts every column both ways", () => {
    const byTitle = sortFolderEntries(index.entries, "title", 1);
    expect(byTitle.map((e) => e.title)).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
    const byTitleDesc = sortFolderEntries(index.entries, "title", -1);
    expect(byTitleDesc.map((e) => e.title)).toEqual(["Gamma", "Delta", "Beta", "Alpha"]);
    const byIn = sortFolderEntries(index.entries, "linksIn", -1);
    expect(byIn[0].title).toBe("Gamma");
    const byUpdated = sortFolderEntries(index.entries, "updated", -1);
    expect(byUpdated[0].title).toBe("Alpha");
    const byIndex = sortFolderEntries(index.entries, "index", 1);
    expect(byIndex.map((e) => e.indexId)).toEqual(["B9X01A", "B9X01B", "B9X01C", "B9X01D"]);
    const byConcept = sortFolderEntries(index.entries, "concept", -1);
    expect(byConcept[0].concept?.name).toBe("Mechanics of thought");
    expect(byConcept[byConcept.length - 1].concept).toBeNull();
    const byWords = sortFolderEntries(index.entries, "words", -1, { [ID_D]: 10, [ID_A]: 50 });
    expect(byWords[0].id).toBe(ID_A);
  });

  it("filters by title, index id, kind and branch", () => {
    expect(filterFolderEntries(index.entries, "gamma").map((e) => e.title)).toEqual(["Gamma"]);
    expect(filterFolderEntries(index.entries, "b9x01b").map((e) => e.title)).toEqual(["Beta"]);
    expect(filterFolderEntries(index.entries, "fleeting").map((e) => e.title)).toEqual(["Beta"]);
    expect(filterFolderEntries(index.entries, "mechanics").map((e) => e.title)).toEqual(["Alpha", "Beta"]);
    expect(filterFolderEntries(index.entries, "  ")).toHaveLength(4);
    expect(filterFolderEntries(index.entries, "zzz")).toEqual([]);
  });
});
