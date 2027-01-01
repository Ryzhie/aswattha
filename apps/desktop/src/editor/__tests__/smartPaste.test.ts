import { describe, expect, it } from "vitest";
import {
  applyPastePlan,
  planPaste,
  revertPaste,
  type PastePlacement,
} from "../smartPaste";
import { createDemoThought, type DemoThoughtHost, type DemoThoughtNote } from "../demoThought";
import type { BlockTreeNode, ThoughtBlockView } from "../types";

const RISHI =
  "This Young Monster (2017) by Charlie Fox is a book for the outcasts and misfits who happily accept their role hugging the metaphorical walls of the world, observing and creating in their own much preferred universe. Fox, a self-described freak, paints his pages in dark, ferocious works of art, telling personal stories about his love for the likes of Harmony Korine, John Waters, Mike Kelley, and more. The world is filled with beauties and beasts, and after devouring This Young Monster, I choose to be a beast with Fox and his fellow monsters, forever feasting on the work of intellectual strays.";

const FLOW =
  "The lake is cold because the snow melted. Therefore the fish swim deep. As a result it stays healthy.";

function makeNote(text: string): { note: DemoThoughtNote; host: DemoThoughtHost } {
  const now = 1_700_000_000_000;
  const note: DemoThoughtNote = {
    id: "01NOTE00000000000000000001",
    path: "notes/paste.md",
    title: "Paste",
    aliases: [],
    created_ms: now,
    updated_ms: now,
    blocks: [
      {
        id: "blk_P1",
        text,
        updated_at: now,
        parent: null,
        order_key: "",
      },
    ],
    moments: [],
    noteMoments: [],
  };
  const notes = [note];
  let seq = 1;
  const host: DemoThoughtHost = {
    notes: () => notes,
    nextId: (prefix) => `${prefix}_T${String(seq++).padStart(4, "0")}`,
    now: () => now + seq * 1000,
    folded: new Map(),
  };
  return { note, host };
}

function flatten(nodes: BlockTreeNode[], depth = 0): { block: ThoughtBlockView; depth: number }[] {
  const out: { block: ThoughtBlockView; depth: number }[] = [];
  for (const n of nodes) {
    out.push({ block: n.block, depth });
    out.push(...flatten(n.children, depth + 1));
  }
  return out;
}

async function blocksOf(thought: ReturnType<typeof createDemoThought>, noteId: string) {
  const tree = await thought.tree(noteId);
  return flatten(tree.roots);
}

describe("planPaste — the passage reads itself", () => {
  it("breaks a several-sentence paragraph into one note per sentence, each with its inferred kind", () => {
    const plan = planPaste(RISHI);
    expect(plan.shape).toBe("sentences");
    expect(plan.splits).toBe(true);
    expect(plan.units).toHaveLength(3);
    expect(plan.units.every((u) => u.kind === "claim")).toBe(true);
    expect(plan.units[0].text.startsWith("This Young Monster (2017) by Charlie Fox")).toBe(true);
    expect(plan.units[2].text.endsWith("intellectual strays.")).toBe(true);
  });

  it("reads the kinds off the sentences themselves (question, definition, evidence)", () => {
    const plan = planPaste(
      "Why does the lake freeze from the top? A thermocline is the boundary where the temperature drops sharply. The surface ice keeps the water beneath it from freezing.",
    );
    expect(plan.shape).toBe("sentences");
    expect(plan.units.map((u) => u.kind)).toEqual(["question", "definition", "claim"]);
  });

  it("leaves a single sentence — or one long sentence — as one note", () => {
    expect(planPaste("A single sentence that stands alone.").splits).toBe(false);
    const long =
      "This is one very long sentence that runs on and on with commas, clauses, and turns of phrase, and it keeps going well past any reasonable length without ever stopping to end its point because it is a single thought.";
    const plan = planPaste(long);
    expect(plan.splits).toBe(false);
    expect(plan.shape).toBe("single");
  });

  it("leaves a short fragment as one note", () => {
    expect(planPaste("a fragment").splits).toBe(false);
    expect(planPaste("tokyo, 3am").splits).toBe(false);
  });

  it("breaks a bulleted list into one note per item", () => {
    const plan = planPaste("- the root above\n- the branches below\n- the fruit at the end");
    expect(plan.shape).toBe("list");
    expect(plan.splits).toBe(true);
    expect(plan.units.map((u) => u.text)).toEqual(["the root above", "the branches below", "the fruit at the end"]);
  });

  it("keeps numbered items as steps", () => {
    const plan = planPaste("1. Open the file\n2. Change the name\n3. Save it");
    expect(plan.shape).toBe("list");
    expect(plan.units.map((u) => u.text)).toEqual(["Open the file", "Change the name", "Save it"]);
    expect(plan.units.every((u) => u.kind === "step")).toBe(true);
  });

  it("reads a wrapped or `> ` passage as a quote", () => {
    const marked = planPaste("> Good explanations are hard to vary.");
    expect(marked.shape).toBe("quote");
    expect(marked.units).toEqual([{ text: "Good explanations are hard to vary.", kind: "quote" }]);
    const quoted = planPaste("“Good explanations are hard to vary.”");
    expect(quoted.shape).toBe("quote");
    expect(quoted.units[0].text).toBe("Good explanations are hard to vary.");
    const attributed = planPaste("“Good explanations are hard to vary.” — David Deutsch");
    expect(attributed.shape).toBe("quote");
    expect(attributed.units[0].text).toBe("Good explanations are hard to vary. — David Deutsch");
    // A paragraph that merely opens with a quoted word is prose, not a borrowing.
    expect(planPaste("“Hello.” She waved and walked away.").shape).toBe("single");
  });

  it("reads markdown headings as section boundaries", () => {
    const plan = planPaste(
      "# First movement\nThe snow melted quickly. Therefore the river rose fast.\n# Second movement\nAs a result the valley stayed green.",
    );
    expect(plan.shape).toBe("headings");
    expect(plan.splits).toBe(true);
    expect(plan.units.filter((u) => u.heading).map((u) => u.text)).toEqual(["# First movement", "# Second movement"]);
    expect(plan.units.filter((u) => !u.heading)).toHaveLength(3);
  });
});

describe("applying a smart paste to the note", () => {
  it("splits the edited block into N notes with their kinds", async () => {
    const { note, host } = makeNote("");
    const thought = createDemoThought(host);
    const receipt = await applyPastePlan(thought, note.id, planPaste(RISHI), {
      mode: "edit",
      blockId: "blk_P1",
      beforeText: "",
      beforeKind: "plain",
      blob: RISHI,
    });
    const blocks = await blocksOf(thought, note.id);
    expect(blocks).toHaveLength(3);
    expect(blocks.map((b) => b.block.kind)).toEqual(["claim", "claim", "claim"]);
    expect(blocks[0].block.id).toBe("blk_P1");
    expect(blocks[0].block.text).toBe(planPaste(RISHI).units[0].text);
    expect(receipt.created).toHaveLength(2);
  });

  it("creates list items and keeps steps", async () => {
    const { note, host } = makeNote("");
    const thought = createDemoThought(host);
    await applyPastePlan(thought, note.id, planPaste("1. Open the file\n2. Change the name\n3. Save it"), {
      mode: "edit",
      blockId: "blk_P1",
      beforeText: "",
      beforeKind: "plain",
    });
    const blocks = await blocksOf(thought, note.id);
    expect(blocks.map((b) => b.block.text)).toEqual(["Open the file", "Change the name", "Save it"]);
    expect(blocks.every((b) => b.block.kind === "step")).toBe(true);
  });

  it("turns the edited block into a Quote for a pasted quote", async () => {
    const { note, host } = makeNote("");
    const thought = createDemoThought(host);
    await applyPastePlan(thought, note.id, planPaste("“Good explanations are hard to vary.”"), {
      mode: "edit",
      blockId: "blk_P1",
      beforeText: "",
      beforeKind: "plain",
    });
    const blocks = await blocksOf(thought, note.id);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].block.kind).toBe("quote");
    expect(blocks[0].block.text).toBe("Good explanations are hard to vary.");
  });

  it("nests the notes under the block when pasting inside a branch", async () => {
    const { note, host } = makeNote("A branch head");
    const thought = createDemoThought(host);
    await applyPastePlan(thought, note.id, planPaste("The snow melted quickly. Therefore the river rose fast."), {
      mode: "edit",
      blockId: "blk_P1",
      nested: true,
      beforeText: "A branch head",
      beforeKind: "plain",
    });
    const blocks = await blocksOf(thought, note.id);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].depth).toBe(0);
    expect(blocks[1].depth).toBe(1);
    expect(blocks[1].block.text).toBe("Therefore the river rose fast.");
  });

  it("keeps the head in the block and puts the tail last when pasting mid-sentence", async () => {
    const { note, host } = makeNote("Head text. Tail text.");
    const thought = createDemoThought(host);
    await applyPastePlan(thought, note.id, planPaste("The snow melted quickly. Therefore the river rose fast."), {
      mode: "edit",
      blockId: "blk_P1",
      head: "Head text. ",
      tail: " Tail text.",
      beforeText: "Head text. Tail text.",
      beforeKind: "plain",
    });
    const blocks = await blocksOf(thought, note.id);
    expect(blocks.map((b) => b.block.text)).toEqual([
      "Head text.",
      "The snow melted quickly.",
      "Therefore the river rose fast.",
      "Tail text.",
    ]);
  });

  it("keeps the edited note's own kind on its head text", async () => {
    const { note, host } = makeNote("A sentence is the unit of a thought stream.");
    const thought = createDemoThought(host);
    await applyPastePlan(thought, note.id, planPaste("The snow melted quickly. Therefore the river rose fast."), {
      mode: "edit",
      blockId: "blk_P1",
      head: "A sentence is the unit of a thought stream. ",
      tail: "",
      nested: true,
      beforeText: "A sentence is the unit of a thought stream.",
      beforeKind: "claim",
    });
    const blocks = await blocksOf(thought, note.id);
    expect(blocks[0].block.kind).toBe("claim");
    expect(blocks[0].block.text).toBe("A sentence is the unit of a thought stream.");
    expect(blocks[1].depth).toBe(1);
  });

  it("hangs the notes under a pasted heading as its branch", async () => {
    const { note, host } = makeNote("");
    const thought = createDemoThought(host);
    await applyPastePlan(
      thought,
      note.id,
      planPaste("# First movement\nThe snow melted quickly. Therefore the river rose fast."),
      { mode: "edit", blockId: "blk_P1", beforeText: "", beforeKind: "plain" },
    );
    const blocks = await blocksOf(thought, note.id);
    expect(blocks.map((b) => b.block.text)).toEqual([
      "# First movement",
      "The snow melted quickly.",
      "Therefore the river rose fast.",
    ]);
    expect(blocks[0].block.kind).toBe("heading");
    expect(blocks[1].depth).toBe(1);
    expect(blocks[2].depth).toBe(1);
  });

  it("leaves the flow edges the engine infers on the split notes", async () => {
    const { note, host } = makeNote("");
    const thought = createDemoThought(host);
    await applyPastePlan(thought, note.id, planPaste(FLOW), {
      mode: "edit",
      blockId: "blk_P1",
      beforeText: "",
      beforeKind: "plain",
    });
    const blocks = await blocksOf(thought, note.id);
    expect(blocks).toHaveLength(3);
    const links = await thought.blockLinks(note.id);
    expect(links.length).toBeGreaterThan(0);
    expect(links.some((l) => l.type === "leads_to" && l.origin === "inferred")).toBe(true);
  });

  it("makes new notes from a draft row too", async () => {
    const { note, host } = makeNote("Anchor");
    const thought = createDemoThought(host);
    const receipt = await applyPastePlan(thought, note.id, planPaste("- one thing\n- another thing"), {
      mode: "child",
      blockId: "blk_P1",
    });
    const blocks = await blocksOf(thought, note.id);
    expect(blocks).toHaveLength(3);
    expect(blocks[1].depth).toBe(1);
    expect(blocks[2].depth).toBe(1);
    expect(receipt.fresh).toBe(true);
    expect(receipt.created).toHaveLength(2);
  });
});

describe("undo and the one-note fallback", () => {
  it("restores the paste as it came in, in one step", async () => {
    const { note, host } = makeNote("Before the paste.");
    const thought = createDemoThought(host);
    const placement: PastePlacement = {
      mode: "edit",
      blockId: "blk_P1",
      head: "Before the paste. ",
      tail: "",
      beforeText: "Before the paste.",
      beforeKind: "plain",
      blob: "Before the paste. " + RISHI,
    };
    const receipt = await applyPastePlan(thought, note.id, planPaste(RISHI), placement);
    const after = await blocksOf(thought, note.id);
    expect(after).toHaveLength(4);

    await revertPaste(thought, receipt, "undo");
    const back = await blocksOf(thought, note.id);
    expect(back).toHaveLength(1);
    expect(back[0].block.id).toBe("blk_P1");
    expect(back[0].block.text).toBe("Before the paste.");
    expect(back[0].block.kind).toBe("plain");
  });

  it("undoes a draft paste by removing every note it made", async () => {
    const { note, host } = makeNote("Anchor");
    const thought = createDemoThought(host);
    const receipt = await applyPastePlan(thought, note.id, planPaste(RISHI), {
      mode: "sibling",
      blockId: "blk_P1",
      blob: RISHI,
    });
    expect((await blocksOf(thought, note.id)).length).toBe(4);
    await revertPaste(thought, receipt, "undo");
    const back = await blocksOf(thought, note.id);
    expect(back).toHaveLength(1);
    expect(back[0].block.text).toBe("Anchor");
  });

  it("keeps a draft paste as one note from its first block", async () => {
    const { note, host } = makeNote("Anchor");
    const thought = createDemoThought(host);
    const receipt = await applyPastePlan(thought, note.id, planPaste(RISHI), {
      mode: "sibling",
      blockId: "blk_P1",
      blob: RISHI,
    });
    await revertPaste(thought, receipt, "blob");
    const back = await blocksOf(thought, note.id);
    expect(back).toHaveLength(2);
    expect(back[1].block.text).toBe(RISHI);
  });

  it("can keep the whole paste as one note instead", async () => {
    const { note, host } = makeNote("");
    const thought = createDemoThought(host);
    const receipt = await applyPastePlan(thought, note.id, planPaste(RISHI), {
      mode: "edit",
      blockId: "blk_P1",
      beforeText: "",
      beforeKind: "plain",
      blob: RISHI,
    });
    await revertPaste(thought, receipt, "blob");
    const back = await blocksOf(thought, note.id);
    expect(back).toHaveLength(1);
    expect(back[0].block.text).toBe(RISHI);
  });
});
