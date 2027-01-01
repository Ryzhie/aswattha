import { describe, expect, it } from "vitest";
import { createDemoThought, demoTakeOf, type DemoThoughtBlock, type DemoThoughtHost, type DemoThoughtNote } from "../demoThought";
import { parseOutline } from "../outline";

function makeHost(): { host: DemoThoughtHost; notes: DemoThoughtNote[] } {
  let seq = 1;
  const now = 1_700_000_000_000;
  const block = (id: string, text: string): DemoThoughtBlock => ({
    id,
    text,
    updated_at: now,
    parent: null,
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
  const notes: DemoThoughtNote[] = [
    note("nte_stream", "Night sky", [
      block("blk_alpha", "Entropy sets the arrow of time."),
      block("blk_beta", "A beginning implies a cause."),
      block("blk_gamma", "The dark sky is evidence of a beginning."),
      block("blk_delta", "Light travels farther than we think."),
    ]),
    note("nte_garden", "Garden", [block("blk_garden", "A place for grown thoughts.")]),
  ];
  const host: DemoThoughtHost = {
    notes: () => notes,
    nextId: (prefix) => `${prefix}_${String(seq++).padStart(4, "0")}`,
    now: () => now,
    folded: new Map(),
    createStream: (input) => {
      const id = `nte_new_${seq++}`;
      const created = note(id, input.title, []);
      created.blocks = parseOutline(input.body).map((b, i) => ({
        id: `blk_new_${seq++}_${i}`,
        text: b.text,
        updated_at: now,
        parent: b.depth > 0 ? created.blocks[0]?.id ?? null : null,
        order_key: "",
      }));
      notes.push(created);
      return { id, title: created.title };
    },
  };
  return { host, notes };
}

describe("W63 — demo stream sections, promote, refs", () => {
  it("creates a section from a selection and moves the thoughts together", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const tree = await thought.sectionCreate("nte_stream", "Middle ideas", null, ["blk_beta", "blk_gamma"]);
    expect(tree.sections?.length).toBe(1);
    expect(tree.sections?.[0].name).toBe("Middle ideas");
    expect(tree.sections?.[0].count).toBe(2);
    const order = tree.roots.map((r) => r.block.id);
    expect(order[0]).toBe("blk_alpha");
    expect(order[1]).toBe("blk_beta");
    expect(order[2]).toBe("blk_gamma");
    expect(tree.roots[1].block.section).toBe(tree.sections?.[0].id);
    expect(tree.roots[0].block.section).toBeNull();
  });

  it("moves a thought between sections and out again", async () => {
    const { host } = makeHost();
    const thought = createDemoThought(host);
    const first = await thought.sectionCreate("nte_stream", null, null, ["blk_alpha"]);
    const one = first.sections?.[0].id as string;
    const second = await thought.sectionCreate("nte_stream", "Later", null, ["blk_gamma", "blk_delta"]);
    const two = second.sections?.find((s) => s.name === "Later")?.id as string;
    expect(second.sections?.length).toBe(2);

    // Drag Gamma into the first section: it joins Alpha.
    const moved = await thought.sectionAssign("nte_stream", "blk_gamma", one);
    const gamma = moved.roots.find((r) => r.block.id === "blk_gamma");
    expect(gamma?.block.section).toBe(one);
    expect(moved.sections?.find((s) => s.id === one)?.count).toBe(2);

    // Drag it out: it lands ungrouped at the end.
    const out = await thought.sectionAssign("nte_stream", "blk_gamma", null);
    const gammaOut = out.roots.find((r) => r.block.id === "blk_gamma");
    expect(gammaOut?.block.section).toBeNull();
    expect(out.roots[out.roots.length - 1].block.id).toBe("blk_gamma");
    expect(out.sections?.find((s) => s.id === two)?.count).toBe(1);
  });

  it("promotes a thought into its own stream and the origin lists the backlink", async () => {
    const { host, notes } = makeHost();
    const thought = createDemoThought(host);
    const created = await thought.promoteThought("nte_stream", "blk_alpha", null);
    expect(created.title.length).toBeGreaterThan(0);
    const stream = notes.find((n) => n.id === created.id);
    expect(stream?.blocks.some((b) => b.text.includes("[[Night sky#^blk_alpha]]"))).toBe(true);

    const refs = await thought.thoughtRefs("nte_stream");
    const hit = refs.find((r) => r.block_id === "blk_alpha" && r.from_note_id === created.id);
    expect(hit?.from_note_title).toBe(created.title);
  });

  it("synthesises several thoughts into one new stream", async () => {
    const { host, notes } = makeHost();
    const thought = createDemoThought(host);
    const synth = await thought.synthesizeThoughts("nte_stream", ["blk_alpha", "blk_beta"], "My synthesis");
    expect(synth.title).toBe("My synthesis");
    const stream = notes.find((n) => n.id === synth.id);
    expect(stream?.blocks.length).toBe(4);
    const refs = await thought.thoughtRefs("nte_stream");
    expect(refs.some((r) => r.from_note_id === synth.id && r.block_id === "blk_beta")).toBe(true);
  });

  it("folds a thought into another stream", async () => {
    const { host, notes } = makeHost();
    const thought = createDemoThought(host);
    await thought.promoteInto("nte_stream", ["blk_beta"], "nte_garden");
    const garden = notes.find((n) => n.id === "nte_garden");
    expect(garden?.blocks.some((b) => b.text.includes("A beginning implies a cause."))).toBe(true);
    expect(garden?.blocks.some((b) => b.text.includes("[[Night sky#^blk_beta]]"))).toBe(true);
  });
});
