import { describe, expect, it } from "vitest";
import { buildTree, folderName, folderParent, uniqueFolderName } from "../format";
import type { NoteSummary } from "../types";

const note = (id: string, path: string, title = id, updated_ms = 0): NoteSummary => ({
  id,
  path,
  title,
  note_type: null,
  tags: [],
  aliases: [],
  created: "",
  updated: "",
  updated_ms,
  block_count: 0,
});

describe("folder path helpers", () => {
  it("splits parent and name", () => {
    expect(folderParent("01 SPECS/Nested/Deep")).toBe("01 SPECS/Nested");
    expect(folderParent("01 SPECS")).toBe("");
    expect(folderName("01 SPECS/Nested/Deep")).toBe("Deep");
    expect(folderName("01 SPECS")).toBe("01 SPECS");
  });

  it("picks the first free default folder name", () => {
    expect(uniqueFolderName("", [])).toBe("New folder");
    expect(uniqueFolderName("", ["New folder"])).toBe("New folder 2");
    expect(uniqueFolderName("", ["New folder", "New folder 2"])).toBe("New folder 3");
    expect(uniqueFolderName("01 SPECS", ["01 SPECS/New folder"])).toBe("New folder 2");
    expect(uniqueFolderName("01 SPECS", ["New folder"])).toBe("New folder");
  });
});

describe("buildTree with real directories", () => {
  it("shows empty folders (and their ancestors) with count 0", () => {
    const tree = buildTree([], ["01 SPECS", "01 SPECS/Nested/Deep", "02 TOPICS"]);
    expect(tree.map((f) => f.name)).toEqual(["01 SPECS", "02 TOPICS"]);
    const specs = tree[0];
    expect(specs.path).toBe("01 SPECS");
    expect(specs.count).toBe(0);
    expect(specs.notes).toEqual([]);
    expect(specs.folders.map((f) => f.path)).toEqual(["01 SPECS/Nested"]);
    expect(specs.folders[0].count).toBe(0);
    expect(specs.folders[0].folders[0].path).toBe("01 SPECS/Nested/Deep");
  });

  it("merges notes into folders and counts them up the chain", () => {
    const notes = [
      note("a", "notes/01 SPECS/alpha.md", "Alpha", 10),
      note("b", "notes/01 SPECS/beta.md", "Beta", 20),
      note("c", "notes/01 SPECS/Sub/gamma.md", "Gamma", 30),
      note("d", "notes/root.md", "Root", 40),
    ];
    const tree = buildTree(notes, ["01 SPECS", "01 SPECS/Sub", "01 SPECS/Empty", "03 EMPTY"]);
    expect(tree.map((f) => f.name)).toEqual(["01 SPECS", "03 EMPTY"]);
    const specs = tree[0];
    expect(specs.count).toBe(3);
    expect(specs.notes.map((n) => n.id)).toEqual(["b", "a"]);
    expect(specs.folders.map((f) => f.path)).toEqual(["01 SPECS/Empty", "01 SPECS/Sub"]);
    const sub = specs.folders[1];
    expect(sub.count).toBe(1);
    expect(sub.notes.map((n) => n.id)).toEqual(["c"]);
    expect(specs.folders[0].count).toBe(0);
    expect(tree[1].count).toBe(0);
    // Root-level notes are not shown inside any folder (same as before).
    expect(tree.flatMap((f) => f.notes).some((n) => n.id === "d")).toBe(false);
  });

  it("builds folders from note paths when no folder list is passed", () => {
    const notes = [
      note("a", "notes/03 ANALYSIS/spec-ma-fork.md", "Spec MA fork", 5),
      note("b", "notes/03 ANALYSIS/deep/x.md", "X", 6),
    ];
    const tree = buildTree(notes);
    expect(tree.map((f) => f.path)).toEqual(["03 ANALYSIS"]);
    expect(tree[0].folders.map((f) => f.path)).toEqual(["03 ANALYSIS/deep"]);
    expect(tree[0].count).toBe(2);
  });

  it("ignores a notes/ prefix and duplicate folder entries", () => {
    const tree = buildTree([], ["notes/01 SPECS", "01 SPECS/", "01 SPECS"]);
    expect(tree.map((f) => f.path)).toEqual(["01 SPECS"]);
  });
});
