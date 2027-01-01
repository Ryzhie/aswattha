// The right side panel is one dock for the whole window: a note publishes what
// it knows (meta, links, history) here so the dock can render it from anywhere
// in the app, and a page that is not a note falls back to page-level info.

import { useSyncExternalStore } from "react";
import type { Backlink, HistoryView, LinkRef, NoteView } from "../lib/types";

export interface RailNoteData {
  noteId: string;
  meta: NoteView;
  backlinks: Backlink[];
  links: LinkRef[];
  history: HistoryView | null;
  words: number;
  body: string;
  onRestoreVersion: (versionId: string) => Promise<void>;
  onSaveVersion: () => Promise<void>;
}

let current: RailNoteData | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function setRailNote(next: RailNoteData): void {
  current = next;
  emit();
}

export function clearRailNote(noteId: string): void {
  if (current?.noteId !== noteId) return;
  current = null;
  emit();
}

export function useRailNote(): RailNoteData | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    () => current,
    () => null,
  );
}
