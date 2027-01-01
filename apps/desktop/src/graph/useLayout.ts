import { useMemo } from "react";
import { useApp } from "../state/store";
import type { Graph } from "../lib/types";
import { layoutGraph, type GraphLayout } from "./layout";
import type { LayoutMode } from "./view";

/** Cap the Canopy/layout budget: huge vaults keep the best-connected and most
 *  recent notes instead of building a layout for every note in the vault. */
export const MAX_CANOPY_NODES = 1200;

export function budgetGraph(graph: Graph): Graph {
  if (graph.nodes.length <= MAX_CANOPY_NODES) return graph;
  const score = new Map<string, number>();
  for (const n of graph.nodes) score.set(n.id, (n.link_count ?? 0) + (n.backlink_count ?? 0));
  const kept = [...graph.nodes]
    .sort((a, b) => (score.get(b.id) ?? 0) - (score.get(a.id) ?? 0) || (b.updated_ms ?? 0) - (a.updated_ms ?? 0))
    .slice(0, MAX_CANOPY_NODES);
  const ids = new Set(kept.map((n) => n.id));
  return {
    nodes: kept,
    edges: graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
    unresolved: graph.unresolved.filter((u) => ids.has(u.from)),
  };
}

/** Memoised layout: recomputed when the graph, note identity/state or the
 *  layout mode changes, not on every autosave. */
export function useGraphLayout(layoutMode: LayoutMode = "tree"): GraphLayout | null {
  const { graph, notes } = useApp();
  const signature = useMemo(
    () => notes.map((n) => `${n.id}:${n.created}:${n.note_type ?? ""}`).join("|"),
    [notes],
  );
  return useMemo(() => {
    if (!graph) return null;
    return layoutGraph(budgetGraph(graph), notes, { layout: layoutMode });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, signature, layoutMode]);
}
