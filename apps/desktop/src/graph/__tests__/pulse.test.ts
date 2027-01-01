import { describe, expect, it } from "vitest";
import {
  buildPulseScene,
  hitTestPulse,
  PULSE_MAX_BONDS,
  PULSE_MAX_NODES,
  pulseGrowth,
  snapshotPulse,
  type PulseInput,
  type PulseInputNode,
} from "../pulse";

function makeNode(i: number, over: Partial<PulseInputNode> = {}): PulseInputNode {
  return {
    id: `n${i}`,
    title: `Note ${i}`,
    region: i % 4,
    x: Math.cos(i * 0.7) * 120 + (i % 3) * 30,
    y: Math.sin(i * 0.9) * 90 + (i % 5) * 18,
    links: (i * 3) % 7,
    backlinks: (i * 5) % 5,
    fresh: i % 11 === 0,
    ...over,
  };
}

function makeInput(n = 32): PulseInput {
  const nodes = Array.from({ length: n }, (_, i) => makeNode(i));
  const edges: PulseInput["edges"] = [];
  for (let i = 0; i < n; i++) {
    edges.push({ a: i, b: (i + 1) % n, w: 1 + (i % 3) });
    if (i % 3 === 0) edges.push({ a: i, b: (i + 5) % n, w: 2 + (i % 4) });
  }
  return { nodes, edges };
}

describe("W79 — vault pulse scene", () => {
  const W = 213;
  const H = 182;

  it("is deterministic for the same vault and card size", () => {
    const a = buildPulseScene(makeInput(), W, H);
    const b = buildPulseScene(makeInput(), W, H);
    expect(a.nodes.map((n) => [n.id, n.x, n.y, n.dx, n.dy, n.r])).toEqual(
      b.nodes.map((n) => [n.id, n.x, n.y, n.dx, n.dy, n.r]),
    );
    expect(a.bonds).toEqual(b.bonds);
    expect(a.clusters).toEqual(b.clusters);
    expect(a.pulseOrder).toEqual(b.pulseOrder);
  });

  it("draws the real layout: coordinates are an affine map of the graph's own", () => {
    const input = makeInput(24);
    const scene = buildPulseScene(input, W, H);
    const bySource = new Map(scene.nodes.map((n) => [n.source, n]));
    for (let i = 0; i < input.nodes.length; i++) {
      for (const j of [i + 1, i + 7]) {
        if (j >= input.nodes.length) continue;
        const a = input.nodes[i];
        const b = input.nodes[j];
        const sa = bySource.get(i)!;
        const sb = bySource.get(j)!;
        if (Math.abs(a.x - b.x) > 1) expect(Math.sign(sb.x - sa.x)).toBe(Math.sign(b.x - a.x));
        if (Math.abs(a.y - b.y) > 1) expect(Math.sign(sb.y - sa.y)).toBe(Math.sign(b.y - a.y));
      }
    }
    // Every real edge appears (within the cap) and every bond joins real notes.
    const pairs = new Set(scene.bonds.map((b) => [scene.nodes[b.a].id, scene.nodes[b.b].id].sort().join("|")));
    for (const e of input.edges) {
      const pair = [input.nodes[e.a].id, input.nodes[e.b].id].sort().join("|");
      if (scene.bonds.length < PULSE_MAX_BONDS) expect(pairs.has(pair)).toBe(true);
    }
  });

  it("keeps every dot inside the card and every bond valid", () => {
    const scene = buildPulseScene(makeInput(), W, H);
    expect(scene.nodes.length).toBe(32);
    for (const node of scene.nodes) {
      expect(node.x).toBeGreaterThan(0);
      expect(node.x).toBeLessThan(W);
      expect(node.y).toBeGreaterThan(0);
      expect(node.y).toBeLessThan(H);
    }
    for (const bond of scene.bonds) {
      expect(bond.a).toBeGreaterThanOrEqual(0);
      expect(bond.b).toBeLessThan(scene.nodes.length);
      expect(scene.nodes[bond.a].id).not.toBe(scene.nodes[bond.b].id);
    }
    expect(new Set(scene.bonds.map((b) => b.key)).size).toBe(scene.bonds.length);
  });

  it("caps the miniature on a huge vault, keeping every community represented", () => {
    const big = makeInput(400);
    const scene = buildPulseScene(big, W, H);
    expect(scene.nodes.length).toBeLessThanOrEqual(PULSE_MAX_NODES);
    expect(scene.bonds.length).toBeLessThanOrEqual(PULSE_MAX_BONDS);
    expect(new Set(scene.nodes.map((n) => n.region)).size).toBe(4);
    expect(new Set(scene.nodes.map((n) => n.cluster)).size).toBe(scene.clusters.length);
  });

  it("seeds a gentle breath per cluster, bounded in spin and duration", () => {
    const scene = buildPulseScene(makeInput(), W, H);
    expect(scene.clusters.length).toBeGreaterThan(1);
    for (const cluster of scene.clusters) {
      expect(Math.abs(cluster.spin)).toBeGreaterThanOrEqual(2.2);
      expect(Math.abs(cluster.spin)).toBeLessThanOrEqual(4);
      expect(cluster.dur).toBeGreaterThanOrEqual(900);
      expect(cluster.dur).toBeLessThanOrEqual(1300);
      expect(cluster.delay).toBeGreaterThanOrEqual(0);
      expect(cluster.delay).toBeLessThan(260);
    }
    expect(new Set(scene.clusters.map((c) => `${c.spin}|${c.dur}`)).size).toBe(scene.clusters.length);
  });

  it("sends a light along the strongest visible bonds", () => {
    const scene = buildPulseScene(makeInput(), W, H);
    expect(scene.pulseOrder.length).toBeGreaterThan(0);
    expect(scene.pulseOrder.length).toBeLessThanOrEqual(4);
    const weights = scene.pulseOrder.map((i) => scene.bonds[i].w);
    for (let i = 1; i < weights.length; i++) expect(weights[i - 1]).toBeGreaterThanOrEqual(weights[i]);
    for (const i of scene.pulseOrder) {
      const b = scene.bonds[i];
      expect(Math.hypot(scene.nodes[b.a].x - scene.nodes[b.b].x, scene.nodes[b.a].y - scene.nodes[b.b].y)).toBeGreaterThanOrEqual(24);
    }
  });

  it("hit-tests the dot under the pointer for hover and click", () => {
    const scene = buildPulseScene(makeInput(), W, H);
    const target = scene.nodes[3];
    const hit = hitTestPulse(scene, target.x, target.y);
    expect(hit?.node.id).toBe(target.id);
    expect(hitTestPulse(scene, target.x + 2, target.y - 1)?.node.id).toBe(target.id);
    expect(hitTestPulse(scene, -50, -50)).toBeNull();
  });

  it("reports new notes and new links for growth ripples", () => {
    const input = makeInput(12);
    const base = snapshotPulse(input);
    expect(pulseGrowth(base, input)).toEqual({ nodes: [], edges: [] });
    const grown: PulseInput = {
      nodes: [...input.nodes, makeNode(99, { id: "new-note", title: "New note" })],
      edges: [...input.edges, { a: 0, b: 12, w: 3 }],
    };
    const growth = pulseGrowth(base, grown);
    expect(growth.nodes).toEqual(["new-note"]);
    expect(growth.edges).toEqual([{ a: "n0", b: "new-note" }]);
  });
});
