import { describe, expect, it } from "vitest";
import {
  autoAdopts,
  buildConceptGraph,
  contentTerms,
  detectClusters,
  greedyModularity,
  suggestConceptName,
  type DetectEdge,
  type DetectNote,
} from "../conceptDetect";
import { CONCEPT_PALETTE, conceptCss, distinctnessWords, integrationWords } from "../concepts";
import type { ConceptScore } from "../types";

const note = (id: string, tags: string[] = [], terms: string[] = []): DetectNote => ({
  id,
  title: id.toUpperCase(),
  path: `notes/${id}.md`,
  tags,
  terms,
});

const edge = (from: string, to: string, kind: string): DetectEdge => ({ from, to, kind });

function fixture(): { notes: DetectNote[]; edges: DetectEdge[] } {
  const notes: DetectNote[] = [];
  for (let i = 0; i < 4; i++) notes.push(note(`t${i}`, ["thermo"]));
  for (let i = 0; i < 4; i++) notes.push(note(`l${i}`));
  notes.push(note("solo"));
  const edges: DetectEdge[] = [];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) edges.push(edge(`t${i}`, `t${j}`, "supports"));
  edges.push(edge("l0", "l1", "supports"));
  edges.push(edge("l1", "l2", "supports"));
  edges.push(edge("l2", "l3", "supports"));
  return { notes, edges };
}

describe("W68 concept detection", () => {
  it("finds a tight cluster and refuses a loose chain", () => {
    const { notes, edges } = fixture();
    const g = buildConceptGraph(notes, edges);
    const found = detectClusters(g);
    expect(found).toHaveLength(1);
    expect(found[0].members).toEqual(["t0", "t1", "t2", "t3"]);
    expect(found[0].score.integration).toBeGreaterThan(0.9);
    expect(found[0].score.distinctness).toBeGreaterThan(0.9);
    expect(found[0].score.internal_relations).toBe(6);
    expect(autoAdopts(found[0])).toBe(true);
  });

  it("is deterministic under edge order and repeats", () => {
    const { notes, edges } = fixture();
    const a = detectClusters(buildConceptGraph(notes, edges));
    const shuffled = [...edges].reverse();
    shuffled.unshift(shuffled.pop()!);
    const b = detectClusters(buildConceptGraph(notes, shuffled));
    expect(b[0].members).toEqual(a[0].members);
    expect(b[0].score.integration).toBe(a[0].score.integration);
    expect(b[0].score.distinctness).toBe(a[0].score.distinctness);
    for (let i = 0; i < 4; i++) {
      expect(detectClusters(buildConceptGraph(notes, edges))[0].members).toEqual(a[0].members);
    }
  });

  it("greedy modularity splits two triangles joined by a weak bridge", () => {
    const labels = greedyModularity(6, [
      [0, 1, 1],
      [1, 2, 1],
      [0, 2, 1],
      [3, 4, 1],
      [4, 5, 1],
      [3, 5, 1],
      [2, 3, 0.2],
    ]);
    expect(labels[0]).toBe(labels[1]);
    expect(labels[1]).toBe(labels[2]);
    expect(labels[3]).toBe(labels[4]);
    expect(labels[4]).toBe(labels[5]);
    expect(labels[0]).not.toBe(labels[3]);
  });

  it("external ties lower distinctness but the tight core still qualifies", () => {
    const { notes, edges } = fixture();
    const all = [...notes];
    const ties = [...edges];
    for (let i = 0; i < 4; i++) {
      all.push(note(`x${i}`));
      ties.push(edge(`t${i}`, `x${i}`, "supports"));
    }
    const tight = detectClusters(buildConceptGraph(notes, edges));
    const bridged = detectClusters(buildConceptGraph(all, ties));
    expect(bridged).toHaveLength(1);
    expect(bridged[0].members).toEqual(["t0", "t1", "t2", "t3"]);
    expect(bridged[0].score.distinctness).toBeLessThan(tight[0].score.distinctness);
    expect(bridged[0].score.distinctness).toBeCloseTo(0.6, 5);
  });

  it("names a branch from a shared tag, then shared terms, then titles", () => {
    const { notes, edges } = fixture();
    const g = buildConceptGraph(notes, edges);
    const idx = ["t0", "t1", "t2", "t3"].map((id) => g.index.get(id)!);
    expect(suggestConceptName(g, idx)).toBe("Thermo");
    expect(suggestConceptName(g, idx, new Set(["thermo"]))).not.toBe("Thermo");
    const tagged = buildConceptGraph([note("a", [], ["entropy"]), note("b", [], ["entropy"]), note("c", [], ["entropy"])], []);
    expect(suggestConceptName(tagged, [0, 1, 2])).toBe("Entropy");
    expect(contentTerms("The Entropy of a closed system")).toContain("entropy");
  });

  it("states the scores in plain words", () => {
    const score: ConceptScore = {
      integration: 0.86,
      density: 0.78,
      coherence: 0.42,
      distinctness: 0.9,
      internal_relations: 5,
      internal_echoes: 1,
      cut_to_outside: 1.2,
      assessed_ms: 0,
    };
    expect(integrationWords(score)).toContain("Very tightly integrated");
    expect(integrationWords(score)).toContain("%");
    expect(integrationWords(score)).not.toMatch(/0\.\d/);
    expect(distinctnessWords(score)).toContain("90%");
    expect(distinctnessWords(score).toLowerCase()).toContain("stay inside");
  });

  it("maps every palette colour to a token", () => {
    expect(CONCEPT_PALETTE).toHaveLength(8);
    for (const c of CONCEPT_PALETTE) {
      expect(conceptCss(c.id)).toBe(`var(${c.css.match(/--[\w-]+/)![0]})`);
    }
    expect(conceptCss("unknown")).toBe("var(--accent-mark)");
  });
});
