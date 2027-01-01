import { describe, expect, it } from "vitest";
import { createDemoThought, demoTakeOf, type DemoThoughtBlock, type DemoThoughtHost, type DemoThoughtNote } from "../demoThought";
import { tabBranchAction } from "../branching";

function makeBackend() {
  let seq = 1;
  const now = 1_700_000_000_000;
  const block = (id: string, text: string, parent: string | null = null): DemoThoughtBlock => ({
    id,
    text,
    updated_at: now,
    parent,
    order_key: "",
  });
  const note: DemoThoughtNote = {
    id: "01ALPHA0000000000000000001",
    path: "notes/alpha.md",
    title: "Alpha",
    aliases: [],
    created_ms: now,
    updated_ms: now,
    blocks: [block("blk_01A1", "Root sentence."), block("blk_01A2", "Another root.")],
    moments: [
      { id: "mom_a1", take_id: demoTakeOf("blk_01A1"), block_id: "blk_01A1", text: "Root sentence.", kind: "auto", label: "initial", created_at: now },
      { id: "mom_a2", take_id: demoTakeOf("blk_01A2"), block_id: "blk_01A2", text: "Another root.", kind: "auto", label: "initial", created_at: now },
    ],
    noteMoments: [],
  };
  const notes = [note];
  const host: DemoThoughtHost = {
    notes: () => notes,
    nextId: (prefix) => `${prefix}_T${String(seq++).padStart(4, "0")}`,
    now: () => now + seq * 1000,
    folded: new Map(),
  };
  return createDemoThought(host);
}

describe("W75 — branching goes as deep as you like", () => {
  it("nests five levels (and a sixth) under one root with no cap", async () => {
    const thought = makeBackend();
    let parent = "blk_01A1";
    const ids: string[] = [];
    for (let level = 1; level <= 6; level++) {
      const child = await thought.branchBlock("Alpha", parent, `Level ${level} thought.`);
      expect(child.parent).toBe(parent);
      expect(child.depth).toBe(level);
      ids.push(child.id);
      parent = child.id;
    }
    const tree = await thought.tree("Alpha");
    // Walk down from the root: every level is a child of the one above it.
    let node = tree.roots[0];
    expect(node.block.id).toBe("blk_01A1");
    for (let level = 1; level <= 6; level++) {
      expect(node.children).toHaveLength(1);
      node = node.children[0];
      expect(node.block.id).toBe(ids[level - 1]);
      expect(node.block.text).toBe(`Level ${level} thought.`);
      expect(node.block.depth).toBe(level);
    }
    expect(node.children).toHaveLength(0);
    // The flat pre-order list carries every level before the next root.
    const ordered: number[] = [];
    const walk = (n: typeof tree.roots[number]) => {
      ordered.push(n.block.depth);
      n.children.forEach(walk);
    };
    tree.roots.forEach(walk);
    expect(ordered).toEqual([0, 1, 2, 3, 4, 5, 6, 0]);
  });

  it("branches a child under an existing nested child (not its parent)", async () => {
    const thought = makeBackend();
    const child = await thought.branchBlock("Alpha", "blk_01A1", "Child at depth one.");
    const grandchild = await thought.branchBlock("Alpha", child.id, "Grandchild.");
    const great = await thought.branchBlock("Alpha", grandchild.id, "Branched from the child.");
    expect(great.parent).toBe(grandchild.id);
    expect(great.depth).toBe(3);
    const tree = await thought.tree("Alpha");
    const root = tree.roots[0];
    expect(root.children[0].block.id).toBe(child.id);
    expect(root.children[0].children[0].block.id).toBe(grandchild.id);
    expect(root.children[0].children[0].children[0].block.id).toBe(great.id);
  });

  it("Tab on any block being edited branches under that same block", () => {
    expect(tabBranchAction({ editBlockId: "blk_root", draft: null, draftText: "" })).toEqual({
      kind: "child-of-edit",
      anchorId: "blk_root",
    });
    // Inside an existing child it still targets the child, never the root.
    expect(tabBranchAction({ editBlockId: "blk_child_3", draft: null, draftText: "" })).toEqual({
      kind: "child-of-edit",
      anchorId: "blk_child_3",
    });
  });

  it("Tab on a draft with words commits it and branches under itself", () => {
    expect(
      tabBranchAction({
        editBlockId: null,
        draft: { key: "draft_1", mode: "child", anchorId: "blk_root", text: "" },
        draftText: "A sentence being written",
      }),
    ).toEqual({ kind: "commit-and-child" });
  });

  it("Tab on an empty new row turns it into a child of the block it follows", () => {
    expect(
      tabBranchAction({
        editBlockId: null,
        draft: { key: "draft_2", mode: "sibling", anchorId: "blk_root", text: "" },
        draftText: "",
      }),
    ).toEqual({ kind: "indent-empty-draft", anchorId: "blk_root" });
    expect(
      tabBranchAction({
        editBlockId: null,
        draft: { key: "draft_3", mode: "root", anchorId: null, text: "" },
        draftText: "",
      }),
    ).toEqual({ kind: "none" });
  });
});
