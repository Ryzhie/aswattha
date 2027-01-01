// The reading trail: the notes you came through in Read mode, in order. When a
// link is followed the target is pushed onto `followed`; the trail is the way's
// chapters read so far plus those followed notes. Pure, so the reader and its
// tests share one definition of where Back and the crumbs land.

import type { WayThrough } from "./ways";

export interface TrailEntry {
  id: string;
  title: string;
  /** The chapter of the way this was read as, or null when it was reached by a link. */
  chapter: number | null;
}

export interface NoteTitle {
  id: string;
  title: string;
}

export function buildTrail(
  way: WayThrough | null,
  chapterIndex: number,
  followed: string[],
  notes: NoteTitle[],
): TrailEntry[] {
  const out: TrailEntry[] = [];
  if (way) {
    const upto = Math.min(chapterIndex, way.chapters.length - 1);
    for (let i = 0; i <= upto && i >= 0; i++) {
      out.push({ id: way.chapters[i].noteId, title: way.chapters[i].title, chapter: i });
    }
  }
  for (const id of followed) {
    out.push({ id, title: notes.find((n) => n.id === id)?.title ?? "Note", chapter: null });
  }
  return out;
}

/** Follow a link: the target joins the trail (never a duplicate of the note on screen). */
export function followNote(followed: string[], id: string, currentId: string | null): string[] {
  if (id === currentId) return followed;
  return [...followed, id];
}

/** Clicking a crumb: a chapter goes back to its index, a linked note drops everything after it. */
export function jumpTrail(
  trail: TrailEntry[],
  index: number,
  way: WayThrough | null,
  chapterIndex: number,
  followed: string[],
): { chapterIndex: number; followed: string[] } {
  const entry = trail[index];
  if (!entry) return { chapterIndex, followed };
  if (entry.chapter !== null) return { chapterIndex: entry.chapter, followed: [] };
  const baseLen = way ? Math.min(chapterIndex, way.chapters.length - 1) + 1 : 0;
  const keep = index - baseLen + 1;
  return { chapterIndex, followed: followed.slice(0, Math.max(0, keep)) };
}

/** One step back along the trail. */
export function popFollow(followed: string[]): string[] {
  return followed.length > 1 ? followed.slice(0, -1) : [];
}
