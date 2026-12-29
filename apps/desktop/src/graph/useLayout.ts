import { useMemo } from "react";
import { useApp } from "../state/store";
import { layoutGraph, type GraphLayout } from "./layout";

/** Memoised layout: recomputed when the graph changes or note identity/state
 *  changes, not on every autosave. */
export function useGraphLayout(): GraphLayout | null {
  const { graph, notes } = useApp();
  const signature = useMemo(
    () => notes.map((n) => `${n.id}:${n.created}:${n.note_type ?? ""}`).join("|"),
    [notes],
  );
  return useMemo(() => {
    if (!graph) return null;
    return layoutGraph(graph, notes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, signature]);
}
