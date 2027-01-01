// Selection focus — ported from ZettelFlow's Explore graph (main.js, 3.8.5):
// `Q0` (neighbourhood), `setStep` (same-community cluster frame, min 420,
// shift 1.2 while a card is open), `onGraphClick` (click toggles focus, empty
// click clears), `A2e` (frame from radius) and `Cee` (exponential ease).

import { frameCamera, type Cam3, type CamGoal } from "./camera";
import type { GraphLayout } from "./layout";

/** Distance floor ZF passes to `frame` when focusing a node (min: 420). */
export const CLUSTER_MIN = 420;

/** ZF's `cardShift()`: the frame steps back 20% while a card is open. */
export const CARD_SHIFT = 1.2;

/** `Q0`: the node plus every direct neighbour (1 hop) — the lit set. */
export function neighbourhood(layout: GraphLayout, i: number): Set<number> {
  const out = new Set<number>();
  const n = layout.nodes[i];
  if (!n) return out;
  out.add(i);
  for (const j of n.adj) out.add(j);
  return out;
}

/** The nodes the camera frames on focus (`setStep`): the 1-hop neighbourhood
 *  filtered to the node's own region (community) — cross-region neighbours
 *  stay lit as dim edges but do not widen the shot. */
export function clusterIndices(layout: GraphLayout, i: number): number[] {
  const n = layout.nodes[i];
  if (!n) return [];
  const out: number[] = [i];
  for (const j of n.adj) {
    if (j === i || j < 0 || j >= layout.nodes.length) continue;
    if (layout.nodes[j].region === n.region) out.push(j);
  }
  return out;
}

/** `A2e` over the cluster positions: centroid target, dist = max(min,
 *  max radius · 2.25 · shift) in 3D, bbox span · 1.9 · shift flat. */
export function clusterGoal(layout: GraphLayout, i: number, cam: Cam3, cardOpen = false): CamGoal | null {
  const ids = clusterIndices(layout, i);
  if (ids.length === 0) return null;
  const pts = new Float32Array(ids.length * 3);
  for (let k = 0; k < ids.length; k++) {
    const j = ids[k];
    pts[k * 3] = layout.positions[j * 3];
    pts[k * 3 + 1] = layout.positions[j * 3 + 1];
    pts[k * 3 + 2] = layout.positions[j * 3 + 2];
  }
  return frameCamera(cam, pts, ids.length, { min: CLUSTER_MIN, shift: cardOpen ? CARD_SHIFT : 1 });
}
