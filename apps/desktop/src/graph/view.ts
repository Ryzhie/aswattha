// Shared graph view state and the isolation multiplier used by both renderers.

import { STATE_COLOR } from "../lib/format";
import type { LayoutNode } from "./layout";

export type GraphMode = "2d" | "3d";
export type GraphViewMode = "all" | "region" | "node" | "ask" | "tag";
export type LabelMode = "auto" | "always" | "off";
export type ColourBy = "region" | "state";

export interface GraphViewState {
  mode: GraphViewMode;
  region: number;
  /** Focused node index (label priority), -1 when none. */
  focus: number;
  highlight: Set<number> | null;
  scrub: number;
  hover: number;
  day: boolean;
  reduced: boolean;
}

export interface GraphOptions {
  colourBy: ColourBy;
  labels: LabelMode;
  edges: boolean;
  rings: boolean;
}

export const DEFAULT_OPTIONS: GraphOptions = {
  colourBy: "region",
  labels: "auto",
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
};

export function multFor(n: LayoutNode, state: GraphViewState): number {
  if (n.t > state.scrub + 1e-6) return 0;
  if (state.mode === "all") return 1;
  const dim = state.day ? 0.24 : 0.14;
  if (state.mode === "region") return n.region === state.region ? 1 : dim;
  if (state.mode === "node" || state.mode === "ask" || state.mode === "tag") return state.highlight?.has(n.i) ? 1 : dim;
  return 1;
}

export function nodeBaseHex(n: LayoutNode, colourBy: ColourBy): string {
  return colourBy === "state" ? STATE_COLOR[n.state] : n.color;
}
