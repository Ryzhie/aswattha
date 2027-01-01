import { describe, expect, it } from "vitest";
import { defaultCamera, easeCamera, frameCamera, type Cam3 } from "../camera";
import { CARD_SHIFT, CLUSTER_MIN, clusterGoal, clusterIndices, neighbourhood } from "../focus";
import { layoutGraph } from "../layout";
import type { Graph, NoteSummary } from "../../lib/types";

function fixtureGraph(): { graph: Graph; notes: NoteSummary[] } {
  const mk = (id: string, path: string, title: string, type: string, created: string): NoteSummary => ({
    id,
    path,
    title,
    note_type: type,
    tags: [],
    aliases: [],
    created,
    updated: created,
    updated_ms: Date.parse(created),
    block_count: 3,
  });
  const notes = [
    mk("a", "01 SPECS/a.md", "Alpha", "permanent", "2026-01-05T00:00:00Z"),
    mk("b", "01 SPECS/b.md", "Beta", "developing", "2026-02-05T00:00:00Z"),
    mk("c", "02 MATH/c.md", "Gamma", "permanent", "2026-03-05T00:00:00Z"),
    mk("d", "02 MATH/d.md", "Delta", "fleeting", "2026-04-05T00:00:00Z"),
    mk("e", "root.md", "Field", "permanent", "2026-05-05T00:00:00Z"),
  ];
  const graph: Graph = {
    nodes: notes.map((n) => ({
      id: n.id,
      title: n.title,
      path: n.path,
      tags: [],
      aliases: [],
      updated_ms: n.updated_ms,
      link_count: 1,
      backlink_count: 1,
    })),
    edges: [
      { from: "a", to: "b", kind: "link", count: 1 },
      { from: "a", to: "b", kind: "supports", count: 1 },
      { from: "b", to: "c", kind: "supports", count: 1 },
      { from: "c", to: "d", kind: "contrasts", count: 1 },
      { from: "a", to: "d", kind: "prerequisite-of", count: 1 },
      { from: "d", to: "e", kind: "link", count: 1 },
    ],
    unresolved: [],
  };
  return { graph, notes };
}

describe("ZF selection focus (Q0 / setStep / A2e)", () => {
  const { graph, notes } = fixtureGraph();
  const layout = layoutGraph(graph, notes, { layout: "force" });
  const idx = (id: string) => layout.byId.get(id)!;

  it("lights the node and its 1-hop neighbours (Q0)", () => {
    const a = idx("a");
    const set = neighbourhood(layout, a);
    expect(Array.from(set).sort()).toEqual([a, idx("b"), idx("d")].sort());
    expect(neighbourhood(layout, -1).size).toBe(0);
  });

  it("frames only the same-region part of the neighbourhood (setStep)", () => {
    const a = idx("a");
    const b = idx("b");
    const nodes = layout.nodes;
    expect(nodes[a].region).toBe(nodes[b].region);
    expect(nodes[idx("d")].region).not.toBe(nodes[a].region);
    expect(clusterIndices(layout, a)).toEqual([a, b]);
    expect(clusterIndices(layout, -1)).toEqual([]);
    // A node whose neighbours all sit in other regions frames alone.
    expect(clusterIndices(layout, idx("e"))).toEqual([idx("e")]);
  });

  it("computes the cluster goal from the spread with ZF's min 420 and card shift 1.2", () => {
    const a = idx("a");
    const cam = defaultCamera();
    const ids = clusterIndices(layout, a);
    const pts = new Float32Array(ids.length * 3);
    ids.forEach((j, k) => {
      pts[k * 3] = layout.positions[j * 3];
      pts[k * 3 + 1] = layout.positions[j * 3 + 1];
      pts[k * 3 + 2] = layout.positions[j * 3 + 2];
    });
    const expected = frameCamera(cam, pts, ids.length, { min: CLUSTER_MIN, shift: 1 })!;
    const goal = clusterGoal(layout, a, cam)!;
    expect(goal).toEqual(expected);
    expect(goal.dist!).toBeGreaterThanOrEqual(420);
    const shifted = clusterGoal(layout, a, cam, true)!;
    expect(shifted.dist).toBeCloseTo(frameCamera(cam, pts, ids.length, { min: CLUSTER_MIN, shift: CARD_SHIFT })!.dist!, 6);
    expect(shifted.tx).toBeCloseTo(expected.tx!, 9);
    // A lone node still lands on the min distance, centred on itself.
    const lone = clusterGoal(layout, idx("e"), cam)!;
    expect(lone.dist).toBe(420);
    expect(lone.tx).toBeCloseTo(layout.positions[idx("e") * 3], 6);
  });

  it("eases into the cluster with ZF's exponential curve and no overshoot", () => {
    const a = idx("a");
    const cam: Cam3 = { ...defaultCamera(), dist: 1200, tx: 300, ty: -80, tz: 120 };
    const goal = clusterGoal(layout, a, cam)!;
    const dists: number[] = [];
    let frames = 0;
    while (easeCamera(cam, goal, 16, false) && frames < 400) {
      dists.push(cam.dist);
      frames++;
    }
    // Converges in ~1.2 s at 60 fps (ZF's 0.0022 residual per second + 0.5 snap).
    expect(frames * 16).toBeGreaterThan(600);
    expect(frames * 16).toBeLessThan(2000);
    // Monotonic toward the target (no bounce) and sub-frame steps shrink.
    for (let i = 1; i < dists.length; i++) {
      expect(Math.abs(goal.dist! - dists[i])).toBeLessThanOrEqual(Math.abs(goal.dist! - dists[i - 1]));
    }
    expect(cam.dist).toBe(goal.dist!);
    expect(cam.tx).toBe(goal.tx);
    // The first 16 ms frame keeps the ZF ratio 1 - 0.0022^(dt/1000).
    const first: Cam3 = { ...cam, dist: 1200 };
    easeCamera(first, goal, 16, false);
    expect(first.dist).toBeCloseTo(1200 + (goal.dist! - 1200) * (1 - Math.pow(0.0022, 16 / 1000)), 9);
  });

  it("reduced motion snaps to the cluster goal in one step", () => {
    const a = idx("a");
    const cam = defaultCamera();
    const goal = clusterGoal(layout, a, cam)!;
    expect(easeCamera(cam, goal, 16, true)).toBeNull();
    expect(cam.dist).toBe(goal.dist!);
  });
});
