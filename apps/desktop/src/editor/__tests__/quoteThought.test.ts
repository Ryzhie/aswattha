import { describe, expect, it } from "vitest";
import { createDemoThought, demoTakeOf, type DemoThoughtHost, type DemoThoughtNote } from "../demoThought";
import { parseOutline, renderOutline } from "../outline";
import { locatorLabel } from "../QuoteThought";
import { formOf } from "../blockForms";
import { parseBlockKind } from "../sigils";

describe("quote thought form — borrowing is visible", () => {
  it("has its own form: a Quote with a borrowed-passage hint", () => {
    const form = formOf("quote");
    expect(form.label).toBe("Quote");
    expect(form.kind).toBe("quote");
    expect(form.hint.toLowerCase()).toContain("borrowed");
    expect(parseBlockKind("quote")).toBe("quote");
    expect(parseBlockKind("quotation")).toBe("quote");
  });

  it("round-trips through the markdown projection with its own sigil", () => {
    const md = renderOutline([{ text: "Good explanations are hard to vary.", depth: 0, kind: "quote" }]);
    expect(md.startsWith("“ ")).toBe(true);
    const back = parseOutline(md);
    expect(back).toHaveLength(1);
    expect(back[0].kind).toBe("quote");
    expect(back[0].text).toBe("Good explanations are hard to vary.");
  });
});

describe("locator chips read like a reader, not like an id", () => {
  it("labels pages, plates, times and chapters", () => {
    expect(locatorLabel({ source_id: "src_1", page: 14 })).toBe("p. 14");
    expect(locatorLabel({ source_id: "src_1", plate: 3 })).toBe("plate 3");
    expect(locatorLabel({ source_id: "src_1", start_ms: 872_000 })).toBe("14:32");
    expect(locatorLabel({ source_id: "src_1", spine_index: 4 })).toBe("ch. 4");
    expect(locatorLabel({ source_id: "src_1" })).toBe("passage");
  });

  it("prefers the label the reader itself showed (books)", () => {
    expect(locatorLabel({ source_id: "", book_id: 12, label: "Chapter 11" })).toBe("Chapter 11");
    expect(locatorLabel({ source_id: "", book_id: 12, label: "p. 254" })).toBe("p. 254");
  });
});

describe("demo thought backend — quote and synthesis stay two parts", () => {
  function makeNote(): { note: DemoThoughtNote; host: DemoThoughtHost } {
    const now = 1_700_000_000_000;
    const note: DemoThoughtNote = {
      id: "01NOTE00000000000000000001",
      path: "notes/quotes.md",
      title: "Quotes",
      aliases: [],
      created_ms: now,
      updated_ms: now,
      blocks: [
        {
          id: "blk_Q1",
          text: "An existing sentence.",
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

  it("inserts a quote with its source and an empty synthesis prompt", async () => {
    const { note, host } = makeNote();
    const thought = createDemoThought(host);
    const q = await thought.insertQuote(
      note.id,
      "Good explanations are hard to vary.",
      { source_id: "src_1", page: 14 },
      null,
    );
    expect(q.kind).toBe("quote");
    expect(q.text).toBe("Good explanations are hard to vary.");
    expect(q.source_refs).toEqual([{ source_id: "src_1", page: 14 }]);
    expect(q.synthesis ?? null).toBeNull();
  });

  it("keeps the synthesis beside the quote, never merged into it", async () => {
    const { note, host } = makeNote();
    const thought = createDemoThought(host);
    const q = await thought.insertQuote(note.id, "Borrowed line.", { source_id: "src_1", page: 2 }, null);
    const withSynth = await thought.setSynthesis(note.id, q.id, "What it means for me.");
    expect(withSynth.text).toBe("Borrowed line.");
    expect(withSynth.synthesis).toBe("What it means for me.");
    const cleared = await thought.setSynthesis(note.id, q.id, null);
    expect(cleared.synthesis ?? null).toBeNull();
    expect(cleared.text).toBe("Borrowed line.");
  });

  it("turns typed text into a quote and attaches the matched source", async () => {
    const { note, host } = makeNote();
    const thought = createDemoThought(host);
    const q = await thought.quoteBlock(note.id, "blk_Q1", { source_id: "src_1", page: 9 });
    expect(q.kind).toBe("quote");
    expect(q.text).toBe("An existing sentence.");
    expect(q.source_refs).toEqual([{ source_id: "src_1", page: 9 }]);
    // demo takes are preserved through the conversion
    expect(demoTakeOf(q.id)).toBeTruthy();
  });
});
