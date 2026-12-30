import { describe, expect, it } from "vitest";
import {
  alignNoteToOutline,
  createDemoThought,
  demoTakeOf,
  renderNoteBody,
  type DemoThoughtBlock,
  type DemoThoughtHost,
  type DemoThoughtNote,
} from "../demoThought";
import { parseOutline } from "../outline";
import { byteToUtf16 } from "../bytes";

function makeHost(): { host: DemoThoughtHost; notes: DemoThoughtNote[] } {
  let seq = 1;
  const now = 1_700_000_000_000;
  const block = (id: string, text: string, parent: string | null = null): DemoThoughtBlock => ({
    id,
    text,
    updated_at: now,
    parent,
    order_key: "",
  });
  const note = (id: string, title: string, blocks: DemoThoughtBlock[]): DemoThoughtNote => ({
    id,
    path: `notes/${title.toLowerCase().replace(/\s+/g, "-")}.md`,
    title,
    aliases: [],
    created_ms: now,
    updated_ms: now,
    blocks,
    moments: blocks.map((b) => ({
      id: `mom_init_${b.id}`,
      take_id: demoTakeOf(b.id),
      block_id: b.id,
      text: b.text,
      kind: "auto" as const,
      label: "initial",
      created_at: now,
    })),
    noteMoments: [],
  });
  const alpha = note("01ALPHA0000000000000000001", "Alpha", [
    block("blk_01A1", "Root sentence."),
    block("blk_01A2", "## Section One"),
    block("blk_01A3", "Section body."),
    block("blk_01A4", "Another root."),
  ]);
  const beta = note("01BETA00000000000000000001", "Beta", [
    block("blk_01B1", "Beta opens here."),
    block("blk_01B2", "![[Alpha#Section One]]"),
    block("blk_01B3", "![[Alpha#^blk_01A4]]"),
    block("blk_01B4", "![[Alpha]]"),
  ]);
  const notes = [alpha, beta];
  const host: DemoThoughtHost = {
    notes: () => notes,
    nextId: (prefix) => `${prefix}_T${String(seq++).padStart(4, "0")}`,
    now: () => now + seq * 1000,
    folded: new Map(),
  };
  return { host, notes };
}

describe("demo thought backend", () => {
  it("returns the nested sentence-block tree", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const tree = await thought.tree("Alpha");
    expect(tree.title).toBe("Alpha");
    expect(tree.roots.map((r) => r.block.text)).toEqual([
      "Root sentence.",
      "## Section One",
      "Section body.",
      "Another root.",
    ]);
    expect(tree.roots[0].block.depth).toBe(0);
  });

  it("branches a child under any sentence and folds it", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const child = await thought.branchBlock("Alpha", "blk_01A1", "This is something I am thinking.");
    expect(child.parent).toBe("blk_01A1");
    expect(child.depth).toBe(1);
    const grand = await thought.branchBlock("Alpha", child.id, "Oh this is better.");
    expect(grand.depth).toBe(2);
    let tree = await thought.tree("Alpha");
    expect(tree.roots[0].children.map((c) => c.block.text)).toEqual(["This is something I am thinking."]);
    expect(tree.roots[0].children[0].children[0].block.text).toBe("Oh this is better.");
    // Flat order stays pre-order: root, child, grandchild, then the next root.
    expect(tree.roots.map((r) => r.block.text)[1]).toBe("## Section One");
    await thought.fold("Alpha", "blk_01A1", true);
    tree = await thought.tree("Alpha");
    expect(tree.folded).toEqual(["blk_01A1"]);
    expect(tree.roots[0].folded).toBe(true);
    await thought.fold("Alpha", "blk_01A1", false);
    expect((await thought.tree("Alpha")).folded).toEqual([]);
  });

  it("indents under the previous sibling and outdents to the next sibling of the parent", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const child = await thought.branchBlock("Alpha", "blk_01A1", "First child.");
    const second = await thought.branchBlock("Alpha", "blk_01A1", "Second child.");
    // Second child indents under the first child.
    const indented = await thought.indentBlock("Alpha", second.id);
    expect(indented.parent).toBe(child.id);
    expect(indented.depth).toBe(2);
    // Outdent brings it back to a sibling of its parent (after the parent's subtree).
    const outdented = await thought.outdentBlock("Alpha", second.id);
    expect(outdented.parent).toBe("blk_01A1");
    expect(outdented.depth).toBe(1);
    const tree = await thought.tree("Alpha");
    expect(tree.roots[0].children.map((c) => c.block.text)).toEqual(["First child.", "Second child."]);
    await expect(thought.indentBlock("Alpha", "blk_01A1")).rejects.toThrow();
    await expect(thought.outdentBlock("Alpha", "blk_01A1")).rejects.toThrow();
  });

  it("splits a block at a code-point index into two siblings", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const [left, right] = await thought.splitBlock("Alpha", "blk_01A1", 4);
    expect(left.text).toBe("Root");
    expect(right.text).toBe("sentence.");
    expect(right.parent).toBe(left.parent);
    const tree = await thought.tree("Alpha");
    expect(tree.roots[0].block.text).toBe("Root");
    expect(tree.roots[1].block.text).toBe("sentence.");
  });

  it("splits a block into sentence blocks keeping the first id", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    await thought.editBlock("Alpha", "blk_01A4", "One thing. Two things! Three?");
    const views = await thought.splitSentences("Alpha", "blk_01A4");
    expect(views.map((v) => v.text)).toEqual(["One thing.", "Two things!", "Three?"]);
    expect(views[0].id).toBe("blk_01A4");
    const tree = await thought.tree("Alpha");
    expect(tree.roots.map((r) => r.block.text)).toEqual([
      "Root sentence.",
      "## Section One",
      "Section body.",
      "One thing.",
      "Two things!",
      "Three?",
    ]);
  });

  it("deletes a block and re-parents its children", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const child = await thought.branchBlock("Alpha", "blk_01A1", "Child.");
    await thought.branchBlock("Alpha", child.id, "Grandchild.");
    await thought.deleteBlock("Alpha", child.id);
    const tree = await thought.tree("Alpha");
    expect(tree.roots[0].children.map((c) => c.block.text)).toEqual(["Grandchild."]);
    expect(tree.roots[0].children[0].block.depth).toBe(1);
  });

  it("inserts a block at a flat index and edits / marks / links", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const inserted = await thought.insertBlock("Alpha", 0, "Inserted first.");
    expect(inserted.depth).toBe(0);
    expect((await thought.tree("Alpha")).roots[0].block.text).toBe("Inserted first.");

    const text = "make this bright";
    const edited = await thought.editBlock("Alpha", "blk_01A1", text);
    expect(edited.text).toBe(text);
    const hl = await thought.markBlock("Alpha", "blk_01A1", 5, 9, "highlight", "amber");
    expect(hl.text).toBe("make ==amber:this== bright");
    const bold = await thought.markBlock("Alpha", "blk_01A1", 13, 17, "bold");
    expect(bold.text).toBe("make ==amber:**this**== bright");
    const linked = await thought.markLink("Alpha", "blk_01A1", 0, 4, "https://x.test");
    expect(linked.text).toBe("[make](https://x.test) ==amber:**this**== bright");
    const plain = await thought.unmarkBlock("Alpha", "blk_01A1");
    expect(plain.text).toBe("make this bright");
    await expect(thought.editBlock("Alpha", "blk_01A1", "")).rejects.toThrow();
    await expect(thought.editBlock("Alpha", "blk_01A1", "two\n\nblocks")).rejects.toThrow();
  });

  it("expands embeds live for heading, block and whole-note anchors", async () => {
    const { host, notes } = makeHost();
    const thought = createDemoThought(host);
    let views = await thought.embeds("Beta");
    expect(views.map((v) => [v.host_block_id, v.status, v.blocks.map((b) => b.text)])).toEqual([
      ["blk_01B2", "resolved", ["## Section One", "Section body.", "Another root."]],
      ["blk_01B3", "resolved", ["Another root."]],
      ["blk_01B4", "resolved", ["Root sentence.", "## Section One", "Section body.", "Another root."]],
    ]);
    expect(views[0].source_note_title).toBe("Alpha");
    expect(views[0].raw).toBe("![[Alpha#Section One]]");
    // Editing the source updates the embed on the next read.
    await thought.editBlock("Alpha", "blk_01A3", "Section body, revised.");
    views = await thought.embeds("Beta");
    expect(views[0].blocks.map((b) => b.text)).toEqual(["## Section One", "Section body, revised.", "Another root."]);
    expect(views[0].content).toBe("## Section One\n\nSection body, revised.\n\nAnother root.");
    // A missing block reports block_not_found.
    await thought.editBlock("Beta", "blk_01B3", "![[Alpha#^blk_missing]]");
    views = await thought.embeds("Beta");
    expect(views[1].status).toBe("block_not_found");
    expect(views[1].blocks).toEqual([]);
    void notes;
  });

  it("handles nested and cyclic embeds without looping", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    await thought.editBlock("Alpha", "blk_01A4", "![[Beta#^blk_01B1]]");
    await thought.editBlock("Beta", "blk_01B1", "![[Alpha#^blk_01A4]]");
    const views = await thought.embeds("Beta");
    const self = views.find((v) => v.host_block_id === "blk_01B1")!;
    expect(self.status).toBe("resolved");
    expect(self.blocks[0].text).toBe("![[Beta#^blk_01B1]]");
    expect(self.children[0].blocks[0].text).toBe("![[Alpha#^blk_01A4]]");
    expect(self.children[0].children[0].cycle).toBe(true);
  });

  it("resolves references with the shared resolver", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const whole = await thought.resolveReference("Beta", "Alpha");
    expect(whole.status).toBe("resolved");
    expect(whole.note_id).toBe("01ALPHA0000000000000000001");
    expect(whole.block_ids.length).toBe(4);

    const heading = await thought.resolveReference("Beta", "[[Alpha#Section One]]");
    expect(heading.status).toBe("resolved");
    expect(heading.block_id).toBe("blk_01A2");
    expect(heading.block_ids).toEqual(["blk_01A2", "blk_01A3", "blk_01A4"]);

    const block = await thought.resolveReference("Beta", "Alpha#^blk_01A4");
    expect(block.status).toBe("resolved");
    expect(block.block_id).toBe("blk_01A4");

    const selfAnchor = await thought.resolveReference("Alpha", "#^blk_01A1");
    expect(selfAnchor.status).toBe("resolved");
    expect(selfAnchor.block_id).toBe("blk_01A1");

    const blockOnly = await thought.resolveReference("Beta", "blk_01A3");
    expect(blockOnly.status).toBe("resolved");
    expect(blockOnly.note_title).toBe("Alpha");

    expect((await thought.resolveReference("Beta", "Nope")).status).toBe("note_not_found");
    expect((await thought.resolveReference("Beta", "Alpha#^blk_missing")).status).toBe("block_not_found");
    expect((await thought.resolveReference("Beta", "Alpha#Missing")).status).toBe("heading_not_found");
  });

  it("suggests notes, headings and block ids for [[ autocomplete", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const notes = await thought.suggestLinks("al", 10);
    expect(notes.length).toBe(1);
    expect(notes[0]).toMatchObject({ target: "Alpha", kind: "note", note_title: "Alpha" });
    const embeds = await thought.suggestLinks("!Be", 10);
    expect(embeds[0].target).toBe("Beta");

    const anchors = await thought.suggestLinks("Alpha#", 10);
    expect(anchors[0]).toMatchObject({ target: "Alpha#Section One", kind: "heading" });
    expect(anchors.filter((a) => a.kind === "block").length).toBe(4);

    const partial = await thought.suggestLinks("Al#Sec", 10);
    expect(partial.map((s) => s.target)).toEqual(["Alpha#Section One"]);

    const blocks = await thought.suggestLinks("Alpha#^blk_01A", 10);
    expect(blocks.every((s) => s.kind === "block")).toBe(true);
    expect(blocks.length).toBe(4);
    const one = await thought.suggestLinks("Alpha#^blk_01A3", 10);
    expect(one[0].target).toBe("Alpha#^blk_01A3");
    expect(one[0].preview).toBe("Section body.");
  });

  it("aligns an edited markdown body back into the tree", async () => {
    const { host, notes } = makeHost();
    const thought = createDemoThought(host);
    await thought.branchBlock("Alpha", "blk_01A1", "Child line.");
    const note = notes[0];
    const body = renderNoteBody(note);
    expect(body).toContain("  > Child line.");
    expect(body).toContain("## Section One");
    // Re-importing the same body is a no-op.
    const same = alignNoteToOutline(note, parseOutline(body), host.nextId, host.now());
    expect(same.added + same.updated + same.removed).toBe(0);
    // External edit: new question child under the last root.
    const edited = `${body.trimEnd()}\n\n  ? New child of the last root.\n`;
    const outcome = alignNoteToOutline(note, parseOutline(edited), host.nextId, host.now());
    expect(outcome.added).toBe(1);
    const tree = await thought.tree("Alpha");
    const lastRoot = tree.roots[tree.roots.length - 1];
    expect(lastRoot.block.text).toBe("Another root.");
    expect(lastRoot.children.map((c) => c.block.text)).toEqual(["New child of the last root."]);
    expect(lastRoot.children[0].block.kind).toBe("question");
  });

  it("sets block kinds, outdents branch kinds to plain, and splits sentences keeping the kind", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const q = await thought.setKind("Alpha", "blk_01A1", "question");
    expect(q.kind).toBe("question");
    expect(q.text).toBe("Root sentence.");
    await expect(thought.setKind("Alpha", "blk_01A1", "branch")).rejects.toThrow(/require a parent/);
    await expect(thought.setKind("Alpha", "blk_01A1", "heading")).rejects.toThrow(/derived/);
    const child = await thought.branchBlock("Alpha", "blk_01A1", "Child.");
    expect(child.kind).toBe("branch");
    expect(child.parent).toBe("blk_01A1");
    const span = await thought.setKind("Alpha", child.id, "branch_span");
    expect(span.kind).toBe("branch_span");
    const out = await thought.outdentBlock("Alpha", child.id);
    expect(out.parent).toBeNull();
    expect(out.kind).toBe("plain");
    await thought.setKind("Alpha", "blk_01A4", "claim");
    await thought.editBlock("Alpha", "blk_01A4", "First claim. Second claim.");
    const parts = await thought.splitSentences("Alpha", "blk_01A4");
    expect(parts.map((p) => p.text)).toEqual(["First claim.", "Second claim."]);
    expect(parts.every((p) => p.kind === "claim")).toBe(true);
  });

  it("mark offsets use byte ranges (UTF-8) like the Rust core", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    await thought.editBlock("Alpha", "blk_01A1", "café naïve");
    const start = new TextEncoder().encode("café ").length;
    const end = start + new TextEncoder().encode("naïve").length;
    const out = await thought.markBlock("Alpha", "blk_01A1", start, end, "bold");
    expect(out.text).toBe("café **naïve**");
    expect(byteToUtf16(out.text, start + 2)).toBe(out.text.indexOf("naïve"));
  });
});
