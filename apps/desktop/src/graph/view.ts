// Shared graph view state for the ZF port. The renderer maps these onto ZF's
// paint state (lit / focus / fade / timeCursor / edgeAsk / hubs).

import { STATE_COLOR } from "../lib/format";
import type { LayoutNode } from "./layout";

export type GraphMode = "2d" | "3d";
export type GraphViewMode = "all" | "region" | "node" | "ask" | "role" | "tag";
export type LabelMode = "few" | "more" | "off";
export type ColourBy = "role" | "region" | "state";
export type LayoutMode = "tree" | "force";
export type EdgeAsk = "bridges" | "contradicts" | null;

export interface GraphViewState {
  mode: GraphViewMode;
  region: number;
  /** Focused node index (isolates to node + neighbours), -1 when none. */
  focus: number;
  highlight: Set<number> | null;
  scrub: number;
  hover: number;
  day: boolean;
  reduced: boolean;
  /** Edge question being asked: "bridges" turns bridge edges accent + travel. */
  edgeAsk: EdgeAsk;
  /** A note card is pinned over the graph — ZF's `cardShift()` steps the
   *  focus frame back 20% so the cluster clears the card. */
  cardOpen: boolean;
}

export interface GraphOptions {
  /** Canopy layout: the ashvattha tree (default) or ZettelFlow's force cloud. */
  layout: LayoutMode;
  colourBy: ColourBy;
  labels: LabelMode;
  edges: boolean;
  rings: boolean;
}

export const DEFAULT_OPTIONS: GraphOptions = {
  layout: "tree",
  colourBy: "role",
  labels: "more",
  edges: true,
  rings: true,
};

export const DEFAULT_VIEW: GraphViewState = {
  mode: "all",
  region: -1,
  focus: -1,
  highlight: null,
  scrub: 1,
  hover: -1,
  day: false,
  reduced: false,
  edgeAsk: null,
  cardOpen: false,
};

export function multFor(n: LayoutNode, state: GraphViewState): number {
  if (n.t > state.scrub + 1e-6) return 0;
  if (state.mode === "all") return 1;
  const dim = state.day ? 0.24 : 0.14;
  if (state.mode === "region") return n.region === state.region ? 1 : dim;
  if (state.mode === "node" || state.mode === "ask" || state.mode === "role" || state.mode === "tag") return state.highlight?.has(n.i) ? 1 : dim;
  return 1;
}

export function nodeBaseHex(n: LayoutNode, colourBy: ColourBy): string {
  return colourBy === "state" ? STATE_COLOR[n.state] : n.color;
}
