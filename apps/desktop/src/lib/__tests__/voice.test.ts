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

describe("W76 deeper analysis (TS mirror)", () => {
  it("builds a sentence-length histogram and the longest sentence", () => {
    const r = analyzeVoiceBlocks("n", [
      {
        id: "b1",
        kind: "plain",
        text: "Short one. Another short line. Still short again. One more small line. Then a sentence that stretches on and on with clause after clause after clause until the reader wonders where it will ever end and keeps going well past thirty words in total here for sure.",
      },
    ]);
    expect(r.length_bins).toHaveLength(8);
    expect(r.length_bins.reduce((a, b) => a + b.count, 0)).toBe(r.sentences);
    expect(r.rhythm.longest).toBeGreaterThanOrEqual(30);
    expect(r.longest_sentence).toBeTruthy();
    expect(r.longest_sentence!.words).toBe(r.rhythm.longest);
    expect(r.longest_sentence!.block_id).toBe("b1");
    expect(r.longest_sentence!.text).toContain("stretches");
  });

  it("counts repeated openings and their share", () => {
    const r = analyzeVoiceText("o", "The river runs. The stone waits. The lantern flickers. Copper corrodes. Verdigris hoards green.");
    expect(r.openings.top[0].text).toBe("the");
    expect(r.openings.top[0].count).toBe(3);
    expect(r.openings.top.length).toBeLessThanOrEqual(3);
    expect(r.openings.top[0].block_id).toBeTruthy();
    expect(r.openings.repeated).toBe(3);
    expect(r.openings.repeated_share).toBeCloseTo(0.6, 2);
    const phrase = analyzeVoiceText("p", "In order to see, look. In order to learn, ask. In order to know, write. The river is deep.");
    expect(phrase.openings.top[0].text).toBe("in order");
    expect(phrase.openings.top[0].count).toBe(3);
  });

  it("maps where repeats cluster per paragraph", () => {
    const r = analyzeVoiceBlocks("h", [
      { id: "p1", kind: "plain", text: "Very good. Very clear. Very simple." },
      { id: "p2", kind: "plain", text: "The lattice binds across the lattice while the lattice holds." },
      { id: "p3", kind: "plain", text: "A quiet finish with nothing much repeated here." },
    ]);
    expect(r.repetition_map.bars).toHaveLength(3);
    const p1 = r.repetition_map.bars[0];
    expect(p1.block_id).toBe("p1");
    expect(p1.hits).toBeGreaterThanOrEqual(3);
    expect(p1.phrases.some((p) => p.text === "very" && p.count === 3)).toBe(true);
    expect(r.repetition_map.bars[1].hits).toBeGreaterThanOrEqual(3);
    expect(r.repetition_map.max_hits).toBe(Math.max(p1.hits, r.repetition_map.bars[1].hits));
    expect(r.repetition_map.hottest).not.toBeNull();
    expect(r.repetition_map.bars[2].hits).toBe(0);
  });

  it("separates hedges, intensifiers and assertions", () => {
    const r = analyzeVoiceText(
      "hd",
      "This might be right. Perhaps the river is deep. It seems to work. It seems to hold. The copper is very rare and really heavy. We tried because it was there; therefore it holds, however it may fail.",
    );
    expect(r.hedging.hedges).toBeGreaterThanOrEqual(5);
    expect(r.hedging.top_hedges.some((h) => h.word === "might")).toBe(true);
    expect(r.hedging.top_hedges.some((h) => h.word === "perhaps")).toBe(true);
    expect(r.hedging.top_hedges.some((h) => h.word === "seems" || h.word === "seem")).toBe(true);
    expect(r.hedging.intensifiers).toBeGreaterThanOrEqual(2);
    expect(r.hedging.top_intensifiers.some((h) => h.word === "really")).toBe(true);
    expect(r.hedging.hedge_sentences + r.hedging.question_sentences + r.hedging.assertive_sentences).toBe(r.sentences);
    expect(r.hedging.hedge_sentences).toBeGreaterThanOrEqual(3);
    expect(r.hedging.assertive_sentences).toBeGreaterThanOrEqual(1);
  });

  it("counts connectives from the discourse engine with frequencies", () => {
    const r = analyzeVoiceText(
      "cn",
      "We tried because it was there. Therefore it holds. However, because the river rose, the bridge closed. On the other hand, the road stayed open.",
    );
    expect(r.connectives.total).toBeGreaterThanOrEqual(4);
    const find = (t: string) => r.connectives.used.find((c) => c.text === t);
    expect(find("because")?.count).toBe(2);
    expect(find("therefore")).toBeTruthy();
    expect(find("however")).toBeTruthy();
    const oth = find("on the other hand");
    expect(oth?.count).toBe(1);
    expect(oth?.relation).toBe("contrast");
    expect(find("on the other")).toBeFalsy();
    expect(r.connectives.kinds).toBe(r.connectives.used.length);
  });

  it("reads the flow shape from the discourse recogniser", () => {
    const causal = analyzeVoiceText(
      "st",
      "The rain fell, which led to a flood. The flood led to the bridge washing away. Therefore the road was closed, and consequently the town was cut off.",
    );
    expect(causal.structure.dominant).toBeTruthy();
    expect(causal.structure.confidence).toBeGreaterThan(0);
    expect(causal.structure.shapes.length).toBeGreaterThan(0);
    const two = analyzeVoiceText(
      "ts",
      "The plan looks good. On the one hand it is cheap and fast. On the other hand it is slow to build and hard to keep. However, it still wins.",
    );
    expect(two.structure.dominant).not.toBe("plain");
  });

  it("measures density and the words behind each kind", () => {
    const r = analyzeVoiceBlocks("d", [
      { id: "c1", kind: "claim", text: "The river is deep and cold." },
      { id: "q1", kind: "question", text: "Why does it hold?" },
    ]);
    expect(r.density.notes).toBe(2);
    expect(r.density.avg_words_per_note).toBeCloseTo(r.words / 2, 2);
    expect(r.density.sentences_per_100_words).toBeCloseTo((r.sentences / r.words) * 100, 2);
    const claim = r.thoughts.kinds.find((k) => k.kind === "claim")!;
    expect(claim.words).toBeGreaterThanOrEqual(5);
  });

  it("writes a next step specific to this stream", () => {
    const open = analyzeVoiceBlocks("ns", [
      { id: "o1", kind: "plain", text: "The river runs. The stone waits. The lantern flickers. Copper corrodes." },
    ]);
    expect(open.next_step).toBeTruthy();
    expect(open.next_step!.text).toContain("“the” opens 3 sentences");
    expect(open.next_step!.block_id).toBe("o1");

    const long = analyzeVoiceBlocks("nl", [
      {
        id: "l1",
        kind: "plain",
        text: "Copper corrodes the way a river carries a stone slowly and then all at once over the long fen, marking every joint and every seam with a thin green film that hardens in the damp autumn air and stays there. Quartz capillaries catch the flame while marsh gas curls beneath the bridge and the lantern gutters against the wind, throwing a wavering amber light across the wet stones and the black water that runs under the arch all night long.",
      },
    ]);
    expect(long.next_step).toBeTruthy();
    expect(long.next_step!.text).toContain("longest sentences run");
    expect(long.next_step!.text).toContain("words — try splitting");
    expect(long.next_step!.block_id).toBe("l1");
  });

  it("rolls the new metrics up into the vault view", () => {
    const a = analyzeVoiceBlocks("a", [
      { id: "a1", kind: "claim", text: "Copper corrodes because the air is wet. Therefore the patina grows. However the core holds." },
    ]);
    const b = analyzeVoiceBlocks("b", [
      { id: "b1", kind: "plain", text: "It is very good. It is really good. This might be fine." },
    ]);
    const vault = rollupVaultVoice([
      { noteId: "a", title: "Copper", updatedMs: 1, report: a },
      { noteId: "b", title: "Generic", updatedMs: 2, report: b },
    ]);
    expect(vault.length_bins).toHaveLength(8);
    expect(vault.length_bins.reduce((x, y) => x + y.count, 0)).toBe(vault.sentences);
    expect(vault.hedging.top_hedges.some((h) => h.word === "might")).toBe(true);
    expect(vault.connectives.used.some((c) => c.text === "because")).toBe(true);
    expect(vault.density.notes).toBe(2);
    expect(vault.density.avg_words_per_note).toBeGreaterThan(0);
    expect(vault.structures.length).toBeGreaterThan(0);
    expect(vault.openings.total).toBeGreaterThanOrEqual(vault.openings.repeated);
  });
});
