import { describe, expect, it } from "vitest";
import { etymologyOf } from "../etymology";
import { cleanSurface, lemmaOf, tokenize } from "../morphology";
import { decoratePlain, highlightRanges, LexiconMatcher, stripWord, type LexiconTerm } from "../../editor/lexiconDeco";
import { createDemoBackend } from "../../lib/demo";

describe("etymology dataset", () => {
  it("returns curated etymology for known words", () => {
    const geo = etymologyOf("geometry");
    expect(geo).not.toBeNull();
    expect(geo!.confidence).toBe("curated");
    expect(geo!.root_key).toBe("metr");
    expect(geo!.literal?.toLowerCase()).toContain("earth");
    expect(geo!.parts.some((p) => p.kind === "root" && p.form === "metron")).toBe(true);
    expect(geo!.cognates.length).toBeGreaterThan(0);
  });

  it("resolves possessives, case and -ise spelling variants", () => {
    expect(etymologyOf("Geometry\u2019s")?.root_key).toBe("metr");
    expect(etymologyOf("synchronise")).not.toBeNull();
    const geometric = etymologyOf("geometric");
    expect(geometric?.root_key).toBe("metr");
  });

  it("marks decompositions as likely and refuses to guess unknowns", () => {
    const reform = etymologyOf("reform");
    expect(reform).not.toBeNull();
    expect(reform!.confidence).toBe("likely");
    expect(reform!.root_key).toBe("form");
    expect(reform!.parts.some((p) => p.kind === "prefix" && p.form.startsWith("re"))).toBe(true);
    expect(reform!.hint.startsWith("likely from")).toBe(true);
    expect(etymologyOf("zzzxq")).toBeNull();
    expect(etymologyOf("")).toBeNull();
    expect(etymologyOf("the")).toBeNull();
  }, 30000);
});

describe("surface cleaning and morphology", () => {
  it("cleans surfaces, strips possessives and rejects non-words", () => {
    expect(cleanSurface("Geometry's")).toBe("geometry");
    expect(cleanSurface("geometry\u2019s")).toBe("geometry");
    expect(cleanSurface("words'")).toBe("words");
    expect(cleanSurface("A")).toBeNull();
    expect(cleanSurface("the")).toBeNull();
    expect(cleanSurface("well-known")).toBeNull();
    expect(cleanSurface("123")).toBeNull();
  });

  it("handles irregulars, the -iled rule and vocab-aware lemmas", () => {
    expect(lemmaOf("series")).toBe("series");
    expect(lemmaOf("species")).toBe("species");
    expect(lemmaOf("filed")).toBe("file");
    expect(lemmaOf("oscillating", new Set(["oscillate"]))).toBe("oscillate");
  });

  it("tokenize strips fenced code, inline code, wiki links and markdown links", () => {
    const text = [
      "Geometry measures the earth.",
      "```",
      "const geometry = 1;",
      "```",
      "Use `differentiation` inline, see [[Tangent Lines|tangent]] and [a link](https://example.org/geometry).",
      "A geometric shape.",
    ].join("\n");
    const toks = tokenize(text);
    expect(toks).toContain("geometry");
    expect(toks).toContain("geometric");
    expect(toks).not.toContain("const");
    expect(toks).not.toContain("differentiation");
    expect(toks).not.toContain("https");
    expect(toks).not.toContain("tangent");
  }, 30000);
});

describe("in-text lexicon highlighting", () => {
  const terms: LexiconTerm[] = [
    { id: "w1", lemma: "geometry", forms: ["geometry", "geometries"], gloss: "measuring the earth" },
    { id: "w2", lemma: "tangent", forms: ["tangent", "tangents"], origin_hint: "Latin tangere 'to touch'" },
    { id: "w3", lemma: "reform", forms: ["reform", "reforms"] },
  ];
  const matcher = new LexiconMatcher(terms);

  it("strips possessives and matches case-insensitively", () => {
    expect(stripWord("Geometry\u2019s")).toBe("geometry");
    expect(matcher.match("GEOMETRY")?.id).toBe("w1");
    expect(matcher.match("geometry's")?.id).toBe("w1");
    expect(matcher.match("tangents")?.id).toBe("w2");
    expect(matcher.match("unknown")).toBeNull();
  });

  it("builds a hover tip from gloss, then origin hint, then lemma", () => {
    expect(matcher.tip(terms[0])).toBe("geometry \u2014 measuring the earth");
    expect(matcher.tip(terms[1])).toBe("tangent \u2014 Latin tangere 'to touch'");
    expect(matcher.tip(terms[2])).toBe("reform");
  });

  it("finds highlight ranges with exact UTF-16 offsets", () => {
    const text = "Geometry's tangents and a geometry reform.";
    const ranges = highlightRanges(text, matcher);
    expect(ranges.map((r) => [text.slice(r.start, r.end), r.term.id])).toEqual([
      ["Geometry", "w1"],
      ["tangents", "w2"],
      ["geometry", "w1"],
      ["reform", "w3"],
    ]);
  });

  it("decoratePlain preserves the original text exactly", () => {
    const text = "A tangent, a reform, and geometry\u2019s edge.";
    const pieces = decoratePlain(text, matcher);
    expect(pieces.map((p) => p.text).join("")).toBe(text);
    expect(pieces.filter((p) => p.term).map((p) => p.text)).toEqual(["tangent", "reform", "geometry"]);
    expect(decoratePlain("nothing here", matcher)).toEqual([{ text: "nothing here", term: null }]);
    expect(decoratePlain("tangent", null)).toEqual([{ text: "tangent", term: null }]);
  }, 30000);
});

describe("demo backend lexicon", () => {
  it("auto-discovers, links, ignores and indexes words", async () => {
    const backend = createDemoBackend();
    const created = await backend.createNote({
      title: "W20 lexicon probe",
      body: "Geometry measures the earth. Geometric reasoning draws a tangent to a circle.\n\nGeometry and differentiation share a tangent line.",
      note_type: "own",
    });

    const overview = await backend.lexiconOverview();
    const geom = overview.words.find((w) => w.lemma === "geometry");
    expect(geom).toBeDefined();
    expect(geom!.auto_discovered).toBe(true);
    expect(geom!.ignored).toBe(false);
    expect(geom!.origin_hint).toContain("measuring");
    expect(geom!.etymology_confidence).toBe("curated");
    expect(overview.stats.auto_words).toBeGreaterThan(0);
    expect(overview.stats.with_etymology).toBeGreaterThan(0);
    expect(overview.stats.etymology_coverage).toBeGreaterThan(0);
    expect(overview.stats.etymology_coverage).toBeLessThanOrEqual(1);
    expect(overview.ignored).toEqual([]);
    expect(overview.words.some((w) => w.lemma === "the")).toBe(false);

    const card = await backend.lexiconWord("geometry");
    expect(card.etymology?.confidence).toBe("curated");
    expect(card.etymology?.root_key).toBe("metr");
    expect(card.links).not.toBeNull();
    expect(card.links!.root_siblings.some((w) => w.lemma === "geometric")).toBe(true);
    expect(card.links!.root_siblings.every((w) => w.lemma !== "geometry")).toBe(true);
    expect(card.links!.cooccurring.length).toBeGreaterThan(0);
    expect(card.links!.cooccurring.some((r) => r.word.lemma === "differentiation")).toBe(true);
    const blocks = card.links!.cooccurring.map((r) => r.shared_blocks);
    expect(blocks.every((b, i) => i === 0 || blocks[i - 1] >= b)).toBe(true);
    const scores = card.links!.nearest.map((r) => r.score);
    expect(scores.length).toBeGreaterThan(0);
    expect(scores.every((s, i) => i === 0 || scores[i - 1] >= s)).toBe(true);
    expect(scores.every((s) => s > 0 && s <= 1.0001)).toBe(true);

    const graph = await backend.lexiconGraph();
    expect(graph.nodes.some((n) => n.kind === "word" && n.label === "geometry" && n.id.startsWith("w:"))).toBe(true);
    expect(graph.nodes.some((n) => n.kind === "root" && n.id === "r:metr" && n.size >= 2)).toBe(true);
    expect(graph.edges.some((e) => e.kind === "family")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "root" && e.target === "r:metr")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "cooccur")).toBe(true);
    const nodeIds = new Set(graph.nodes.map((n) => n.id));
    expect(graph.edges.every((e) => nodeIds.has(e.source) && nodeIds.has(e.target))).toBe(true);

    const index = await backend.lexiconIndex();
    const entry = index.find((e) => e.lemma === "geometry");
    expect(entry).toBeDefined();
    expect(entry!.forms.some((f) => f === "geometries")).toBe(true);
    expect(entry!.origin_hint).toContain("measuring");

    // Ignore removes it from list, index and graph; notes stay untouched.
    const ignoredCard = await backend.lexiconSetIgnored({ word_id: geom!.id, ignored: true });
    expect(ignoredCard.word.ignored).toBe(true);
    const after = await backend.lexiconOverview();
    expect(after.words.some((w) => w.lemma === "geometry")).toBe(false);
    expect(after.ignored.some((w) => w.lemma === "geometry")).toBe(true);
    expect(after.stats.ignored_count).toBe(1);
    expect((await backend.lexiconIndex()).some((e) => e.lemma === "geometry")).toBe(false);
    expect((await backend.lexiconGraph()).nodes.some((n) => n.kind === "word" && n.label === "geometry")).toBe(false);
    const note = await backend.readNote(created.id);
    expect(JSON.stringify(note)).toContain("Geometry");

    // Restore brings it back.
    await backend.lexiconSetIgnored({ word_id: geom!.id, ignored: false });
    const restored = await backend.lexiconOverview();
    expect(restored.words.some((w) => w.lemma === "geometry")).toBe(true);
    expect(restored.stats.ignored_count).toBe(0);
  }, 30000);
});
