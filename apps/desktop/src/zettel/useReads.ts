import { useCallback, useEffect, useState } from "react";
import type { NoteRead, NoteSummary } from "../lib/types";
import { useApp } from "../state/store";

/** Read every note in the vault (bodies + frontmatter extras) for the
 * ZettelFlow-native screens: claims, wagers, ways through, collisions. */
export function useAllReads(notes: NoteSummary[]) {
  const app = useApp();
  const [reads, setReads] = useState<Map<string, NoteRead>>(new Map());
  const [loading, setLoading] = useState(notes.length > 0);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const noteKey = notes.map((n) => `${n.id}:${n.updated_ms}:${n.note_type ?? ""}`).join("|");

  useEffect(() => {
    let cancelled = false;
    setLoading(notes.length > 0);
    (async () => {
      const entries = await Promise.all(
        notes.map(async (n) => {
          try {
            return [n.id, await app.backend.readNote(n.id)] as const;
          } catch {
            return null;
          }
        }),
      );
      if (cancelled) return;
      const map = new Map<string, NoteRead>();
      for (const e of entries) {
        if (e) map.set(e[0], e[1]);
      }
      setReads(map);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [app.backend, noteKey, tick]);

  return { reads, reload, loading };
}
