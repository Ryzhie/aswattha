// W112 — Input · Books: the reading list's small pure helpers, most
// importantly the deterministic resurface schedule. No AI, no network: a
// highlight comes back 1, 3, 7, 16, 35, 75 then 160 days after it was added
// (or after it was last kept in mind), and a miss costs nothing — the card
// simply shows what is due whenever the person next looks.

import type { ReadingBook, ReadingHighlight, ReadingListState } from "./types";

export const DAY_MS = 86_400_000;

/** Days between resurfacing, indexed by how many times it has been kept. */
export const KEEP_INTERVALS_DAYS = [1, 3, 7, 16, 35, 75, 160];

/** When this highlight next comes back. */
export function nextDueAt(h: Pick<ReadingHighlight, "created_at" | "kept_at" | "times_kept">): number {
  const base = h.kept_at ?? h.created_at;
  const step = Math.min(Math.max(0, h.times_kept ?? 0), KEEP_INTERVALS_DAYS.length - 1);
  return base + KEEP_INTERVALS_DAYS[step] * DAY_MS;
}

/** Every live highlight that is due now, most overdue first (deterministic). */
export function dueHighlights(state: ReadingListState, now: number): ReadingHighlight[] {
  return state.highlights
    .filter((h) => !h.archived && nextDueAt(h) <= now)
    .slice()
    .sort((a, b) => {
      const d = nextDueAt(a) - nextDueAt(b);
      if (d !== 0) return d;
      const c = a.created_at - b.created_at;
      if (c !== 0) return c;
      return a.id.localeCompare(b.id);
    });
}

/**
 * The 1–3 highlights the day's Resurface card shows. Deterministic for a given
 * day and state: what is due is rotated by the day number so a person who
 * opens the app every day sees a different old highlight, not the same one
 * until they act on it.
 */
export function resurfacePicks(state: ReadingListState, now: number, max = 3): ReadingHighlight[] {
  const due = dueHighlights(state, now);
  if (due.length === 0) return [];
  const day = Math.floor(now / DAY_MS);
  const start = ((day % due.length) + due.length) % due.length;
  const count = Math.min(max, due.length);
  const out: ReadingHighlight[] = [];
  for (let i = 0; i < count; i++) out.push(due[(start + i) % due.length]);
  return out;
}

export function bookById(state: ReadingListState | null, id: string): ReadingBook | null {
  if (!state) return null;
  return state.books.find((b) => b.id === id) ?? null;
}

/** A book's highlights, in page order (page-less quotes last), newest first within a page. */
export function highlightsForBook(state: ReadingListState | null, bookId: string): ReadingHighlight[] {
  if (!state) return [];
  return state.highlights
    .filter((h) => h.book_id === bookId && !h.archived)
    .slice()
    .sort((a, b) => {
      const pa = a.page ?? Number.MAX_SAFE_INTEGER;
      const pb = b.page ?? Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return b.created_at - a.created_at;
    });
}

/** Reading books first, then finished; newest first within each. */
export function sortBooks(books: ReadingBook[]): ReadingBook[] {
  return books.slice().sort((a, b) => {
    if (a.status !== b.status) return a.status === "reading" ? -1 : 1;
    return b.created_at - a.created_at;
  });
}

/** The page line on a book: "p. 148 of 320" / "p. 148" / "not started". */
export function pagesLine(book: Pick<ReadingBook, "pages_read" | "pages_total">): string {
  const read = Math.max(0, book.pages_read || 0);
  const total = book.pages_total && book.pages_total > 0 ? book.pages_total : null;
  if (read === 0 && !total) return "not started";
  if (total) return `p. ${read} of ${total}`;
  return `p. ${read}`;
}

/** How long ago a highlight was written: "today" · "4 days ago" · "3 weeks ago". */
export function agoLabel(createdAt: number, now: number): string {
  const days = Math.max(0, Math.floor((now - createdAt) / DAY_MS));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) {
    const weeks = Math.round(days / 7);
    return `${weeks} week${weeks === 1 ? "" : "s"} ago`;
  }
  const months = Math.max(1, Math.round(days / 30));
  return `${months} month${months === 1 ? "" : "s"} ago`;
}

/** "Chapter 3" style label from a highlight's page. */
export function pageLabel(page?: number | null): string | null {
  return page && page > 0 ? `p. ${page}` : null;
}
