import { describe, expect, it } from "vitest";
import { analyzeVoiceBlocks, analyzeVoiceText, mtldBidirectional, rollupVaultVoice } from "../voice";

const FLAT =
  "It is very important to note that this is a good tool that can help people to do things in a better way. " +
  "There are many different types of things that are used in the world today and it is clear that this is a very useful thing. " +
  "It is really important that we just think about the things that are important to us and to the people that we know. " +
  "This is just a very good and very useful thing that can help us to do the things that we want to do in the world.";

const VARIED =
  "Copper corrodes the way a river carries a stone: slowly, then all at once. " +
  "I watched the lantern guttering over the fen — quartz capillaries catching the flame, marsh gas curling beneath the bridge. " +
  "Why does verdigris hoard that particular green? " +
  "Oxide films flake; chloride patinas cling. " +
  "Every hinge on the old clockworks had seized, and the tarnished escapement shivered against its jewelled pivot.";

describe("W65 voice analysis (TS mirror)", () => {
  it("scores a varied stream higher on entropy and rare-word share than a flat one", () => {
    const flat = analyzeVoiceText("flat", FLAT);
    const varied = analyzeVoiceText("varied", VARIED);
    expect(varied.profile.entropy_bits).toBeGreaterThan(flat.profile.entropy_bits);
    expect(varied.profile.rare_share).toBeGreaterThan(flat.profile.rare_share);
    expect(flat.profile.verdict).toBe("flat");
    expect(varied.profile.verdict).not.toBe("flat");
    expect(flat.profile.buckets).toHaveLength(5);
    const baseline = flat.profile.buckets.reduce((a, b) => a + b.baseline, 0);
    expect(baseline).toBeCloseTo(1, 2);
  });

  it("measures lexical diversity: TTR and MTLD", () => {
    const varied = analyzeVoiceText("v", VARIED);
    const flat = analyzeVoiceText("f", FLAT);
    expect(varied.lexical.ttr).toBeGreaterThan(flat.lexical.ttr);
    expect(varied.lexical.mtld).toBeGreaterThan(flat.lexical.mtld);
    expect(mtldBidirectional(Array(60).fill("thing"))).toBeLessThan(5);
  });

  it("reports sentence rhythm and the longest run of similar lengths", () => {
    const blocks = [
      {
        id: "b1",
        kind: "plain",
        text: "Short one here. Another short one too. Still short again. One more small line. Now a much longer sentence stretches far across the page and keeps going for a while to break the run.",
      },
    ];
    const r = analyzeVoiceBlocks("n", blocks);
    expect(r.sentences).toBe(5);
    expect(r.sentence_lengths).toHaveLength(5);
    expect(r.rhythm.same_run).toBeGreaterThanOrEqual(3);
    expect(r.rhythm.stdev).toBeGreaterThan(4);
  });

  it("finds repeated fillers, words and phrases with the block they sit in", () => {
    const text =
      "This is very good. It is very clear. The very same idea is very simple. " +
      "The carbon lattice repeats itself across the lattice. The lattice binds tightly through the lattice. " +
      "We keep the lattice stable because the lattice holds.";
    const r = analyzeVoiceText("rep", text);
    const very = r.repeats.find((x) => x.text === "very");
    expect(very?.kind).toBe("filler");
    expect(very?.count).toBe(4);
    const lattice = r.repeats.find((x) => x.text === "lattice");
    expect(lattice?.kind).toBe("word");
    expect(lattice?.block_id).toBeTruthy();
  });

  it("separates passive turns, commands and punctuation kinds", () => {
    const r = analyzeVoiceText(
      "g",
      "The door was opened by the wind. The window was broken in the night. Look at the edge. Try the second key. Check the hinge before the winter.",
    );
    expect(r.grammar.passive_sentences).toBe(2);
    expect(r.grammar.imperative_sentences).toBe(3);
    const p = analyzeVoiceText("p", "Wait — why here; what about that? Yes! Note this: one… two (three).");
    expect(p.punctuation.kinds).toBe(7);
  });

  it("counts thought kinds and the quoted share", () => {
    const r = analyzeVoiceBlocks("m", [
      { id: "a", kind: "claim", text: "A claim is a sentence you would defend." },
      { id: "b", kind: "question", text: "Why does it hold?" },
      { id: "c", kind: "evidence", text: "He wrote “four simple quoted words” and then \"two more\"." },
    ]);
    const count = (k: string) => r.thoughts.kinds.find((x) => x.kind === k)?.count ?? 0;
    expect(count("claim")).toBe(1);
    expect(count("question")).toBe(1);
    expect(count("evidence")).toBe(1);
    expect(r.thoughts.quoted_words).toBe(6);
    expect(r.thoughts.voice_share + r.thoughts.quoted_share).toBeCloseTo(1, 3);
  });

  it("points readouts at real blocks", () => {
    const blocks = [
      { id: "b0", kind: "claim", text: "Copper corrodes like a slow river." },
      { id: "b1", kind: "evidence", text: "The tarnish was measured at seven microns." },
      { id: "b2", kind: "question", text: "Why does verdigris hoard that green?" },
      {
        id: "b3",
        kind: "plain",
        text: "The longest sentence here stretches out across the page with a very long clause that keeps going and going and going until the reader has quite lost the thread of it entirely and the point fades.",
      },
      { id: "b4", kind: "plain", text: "It is very good. It is very clear it is very simple." },
    ];
    const r = analyzeVoiceBlocks("ro", blocks);
    expect(r.works.length).toBeGreaterThan(0);
    expect(r.works.length).toBeLessThanOrEqual(3);
    expect(r.drags.length).toBeGreaterThan(0);
    expect(r.drags.some((d) => d.title.includes("sentence"))).toBe(true);
    for (const w of r.works) {
      if (w.block_id) expect(blocks.some((b) => b.id === w.block_id)).toBe(true);
    }
  });

  it("rolls streams up into the vault view", () => {
    const a = analyzeVoiceBlocks("a", [{ id: "a1", kind: "claim", text: VARIED }]);
    const b = analyzeVoiceBlocks("b", [{ id: "b1", kind: "plain", text: FLAT }]);
    const vault = rollupVaultVoice([
      { noteId: "a", title: "Copper", updatedMs: 1, report: a },
      { noteId: "b", title: "Generic", updatedMs: 2, report: b },
    ]);
    expect(vault.streams).toBe(2);
    expect(vault.list).toHaveLength(2);
    expect(vault.words).toBe(a.words + b.words);
    const copper = vault.list.find((x) => x.title === "Copper");
    const generic = vault.list.find((x) => x.title === "Generic");
    expect(copper).toBeTruthy();
    expect(generic).toBeTruthy();
    expect(copper!.verdict).not.toBe(generic!.verdict);
    expect(vault.profile.buckets).toHaveLength(5);
  });
});
