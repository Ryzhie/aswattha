// W53 — the Board's Note card picker. The person names the note (or makes a
// new one); the board never guesses which note a card points at.
import type { NoteSummary } from "../lib/types";
import { folderOf } from "../lib/format";

export interface NoteChoice {
  id: string;
  title: string;
  folder: string;
}

type Pickable = Pick<NoteSummary, "id" | "title" | "path" | "updated_ms">;

/** Filter + order the vault's notes for the picker: a title prefix first, then
 *  title/path matches, most recently touched first within each band. */
export function rankNoteChoices(notes: Pickable[], query: string, limit = 40): NoteChoice[] {
  const q = query.trim().toLowerCase();
  const rows = notes.filter((n) => {
    if (!q) return true;
    return (n.title ?? "").toLowerCase().includes(q) || (n.path ?? "").toLowerCase().includes(q);
  });
  const band = (n: Pickable) => (q && (n.title ?? "").toLowerCase().startsWith(q) ? 0 : 1);
  rows.sort((a, b) => band(a) - band(b) || (b.updated_ms ?? 0) - (a.updated_ms ?? 0));
  return rows.slice(0, limit).map((n) => ({ id: n.id, title: n.title || "Untitled", folder: folderOf(n.path ?? "") || "notes" }));
}
