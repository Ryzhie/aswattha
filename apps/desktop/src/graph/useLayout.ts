import { useMemo } from "react";
import { useApp } from "../state/store";
import { layoutGraph, type GraphLayout } from "./layout";
import type { LayoutMode } from "./view";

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
    return layoutGraph(graph, notes, { layout: layoutMode });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, signature, layoutMode]);
}
