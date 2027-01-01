import { useCallback } from "react";
import { useApp } from "../state/store";
import { resolveNote } from "../zettel/ways";

/** Open the note a `[[wikilink]]` names — the same move the stream makes. */
export function useWikiOpener(): (target: string) => void {
  const app = useApp();
  return useCallback(
    (target: string) => {
      const note = resolveNote(target, app.notes);
      if (!note) {
        const title = target.split("#")[0].trim();
        app.toast(title ? `“${title}” is not in the vault yet` : "That link has no note yet");
        return;
      }
      app.openNote(note.id);
    },
    [app],
  );
}
