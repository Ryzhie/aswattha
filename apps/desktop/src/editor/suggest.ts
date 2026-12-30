// Link/embed autocomplete ranking — mirrors `Vault::suggest_links` in
// aswattha-core/src/embeds.rs. Used by the demo backend; the Tauri backend
// calls the core directly.

import { blockHeading, slugify } from "./reference";
import type { LinkSuggestion } from "./types";

export interface SuggestNote {
  id: string;
  title: string;
  aliases: string[];
  path: string;
  updated_ms: number;
}

export interface SuggestBlock {
  id: string;
  text: string;
}

export function resolveNoteLoose<T extends SuggestNote>(notes: T[], query: string): T | null {
  const raw = query.trim();
  if (!raw) return null;
  const q = raw.toLowerCase();
  const exact = notes.find((n) => n.id === raw);
  if (exact) return exact;
  const byTitle = notes.find((n) => n.title.trim().toLowerCase() === q);
  if (byTitle) return byTitle;
  const bySlug = notes.find((n) => slugify(n.title) === slugify(raw));
  if (bySlug) return bySlug;
  const byAlias = notes.find((n) => n.aliases.some((a) => a.trim().toLowerCase() === q));
  if (byAlias) return byAlias;
  const byPath = notes.find((n) => {
    const p = n.path.toLowerCase();
    return p === q || p === `notes/${q}.md` || p === `${q}.md` || p.replace(/^notes\//, "").replace(/\.md$/, "") === q;
  });
  if (byPath) return byPath;
  const stem = (n: T) => (n.path.split("/").pop() ?? "").replace(/\.md$/, "").toLowerCase();
  const byStem = notes.find((n) => stem(n) === q);
  if (byStem) return byStem;
  const prefixMatches = notes.filter((n) => n.id.toLowerCase().startsWith(q));
  if (prefixMatches.length === 1) return prefixMatches[0];
  return null;
}

export function rankLinkSuggestions(
  prefixRaw: string,
  limitRaw: number,
  notes: SuggestNote[],
  blocksOf: (noteId: string) => SuggestBlock[],
): LinkSuggestion[] {
  const prefix = prefixRaw.trim().replace(/^!/, "");
  const limit = Math.max(1, limitRaw);
  const hash = prefix.indexOf("#");
  if (hash !== -1) {
    const notePart = prefix.slice(0, hash).trim();
    const anchorPrefix = prefix.slice(hash + 1).trim();
    if (!notePart) return [];
    let note = resolveNoteLoose(notes, notePart);
    if (!note) {
      const q = notePart.toLowerCase();
      const qs = slugify(notePart);
      note =
        notes.find(
          (n) =>
            n.title.trim().toLowerCase().startsWith(q) ||
            slugify(n.title).startsWith(qs) ||
            n.aliases.some((a) => a.trim().toLowerCase().startsWith(q)),
        ) ?? null;
    }
    if (!note) return [];
    const blocks = blocksOf(note.id);
    const out: LinkSuggestion[] = [];
    const wantBlocksOnly = anchorPrefix.startsWith("^");
    if (!wantBlocksOnly) {
      const ap = anchorPrefix.toLowerCase();
      for (const b of blocks) {
        const heading = blockHeading(b.text);
        if (!heading) continue;
        const hl = heading.toLowerCase();
        if (!ap || hl.startsWith(ap) || hl.includes(ap)) {
          out.push({
            target: `${note.title}#${heading}`,
            kind: "heading",
            note_id: note.id,
            note_title: note.title,
            block_id: b.id,
            preview: heading,
          });
          if (out.length >= limit) return out;
        }
      }
    }
    if (!anchorPrefix || wantBlocksOnly) {
      const rest = (anchorPrefix.startsWith("^") ? anchorPrefix.slice(1) : "").toLowerCase();
      for (const b of blocks) {
        if (rest && !b.id.toLowerCase().startsWith(rest)) continue;
        const preview = Array.from(b.text.replace(/\n/g, " ")).slice(0, 80).join("");
        out.push({
          target: `${note.title}#^${b.id}`,
          kind: "block",
          note_id: note.id,
          note_title: note.title,
          block_id: b.id,
          preview,
        });
        if (out.length >= limit) break;
      }
    }
    return out;
  }
  const q = prefix.toLowerCase();
  const scored: Array<{ score: number; note: SuggestNote }> = [];
  for (const n of notes) {
    const title = n.title.trim().toLowerCase();
    const slug = slugify(n.title);
    const path = n.path.toLowerCase();
    let score: number;
    if (!q) score = 3;
    else if (title.startsWith(q) || slug.startsWith(q)) score = 0;
    else if (n.aliases.some((a) => a.trim().toLowerCase().startsWith(q))) score = 1;
    else if (title.includes(q) || path.includes(q)) score = 2;
    else if (n.id.toLowerCase().startsWith(q)) score = 1;
    else continue;
    scored.push({ score, note: n });
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      b.note.updated_ms - a.note.updated_ms ||
      a.note.title.toLowerCase().localeCompare(b.note.title.toLowerCase()),
  );
  return scored.slice(0, limit).map(({ note }) => ({
    target: note.title,
    kind: "note" as const,
    note_id: note.id,
    note_title: note.title,
    preview: note.path,
  }));
}
