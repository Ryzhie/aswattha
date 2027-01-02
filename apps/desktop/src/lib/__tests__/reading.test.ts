// W112 — Input · Books: the spaced resurface schedule, its deterministic
// daily picks, and the small list helpers. No AI, no network: the same state
// and the same day always give the same picks, and a missed day costs nothing.

import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  KEEP_INTERVALS_DAYS,
  agoLabel,
  bookById,
  dueHighlights,
  highlightsForBook,
  nextDueAt,
  pageLabel,
  pagesLine,
  resurfacePicks,
  sortBooks,
} from "../reading";
import { createDemoReading } from "../booksDemo";
import type { ReadingBook, ReadingHighlight, ReadingListState } from "../types";

const NOW = Date.parse("2027-01-02T12:00:00Z");

function hl(over: Partial<ReadingHighlight> = {}): ReadingHighlight {
  return {
    id: "hl_1",
    book_id: "bk_1",
    text: "A line worth keeping.",
    page: 12,
    thought: null,
    created_at: NOW - 2 * DAY_MS,
    times_kept: 0,
    kept_at: null,
    archived: false,
    archived_at: null,
    ...over,
  };
}

function state(highlights: ReadingHighlight[], books: ReadingBook[] = []): ReadingListState {
  return { schema: 1, books, highlights };
}

describe("the resurface schedule", () => {
  it("spaces a highlight 1, 3, 7, 16, 35, 75, then 160 days after it was added", () => {
    expect(KEEP_INTERVALS_DAYS).toEqual([1, 3, 7, 16, 35, 75, 160]);
    const created = NOW - 10 * DAY_MS;
    expect(nextDueAt({ created_at: created, kept_at: null, times_kept: 0 })).toBe(created + DAY_MS);
    expect(nextDueAt({ created_at: created, kept_at: null, times_kept: 1 })).toBe(created + 3 * DAY_MS);
    expect(nextDueAt({ created_at: created, kept_at: null, times_kept: 2 })).toBe(created + 7 * DAY_MS);
    expect(nextDueAt({ created_at: created, kept_at: null, times_kept: 99 })).toBe(created + 160 * DAY_MS);
  });

  it("is not due until the first day has passed", () => {
    const fresh = hl({ id: "hl_fresh", created_at: NOW - 2 * 3600_000 });
    expect(dueHighlights(state([fresh]), NOW)).toHaveLength(0);
    expect(resurfacePicks(state([fresh]), NOW)).toEqual([]);
    const old = hl({ id: "hl_old", created_at: NOW - DAY_MS });
    expect(dueHighlights(state([old]), NOW).map((h) => h.id)).toEqual(["hl_old"]);
  });

  it("keeps a highlight out of the card while it is snoozed, then brings it back", () => {
    const kept = hl({ id: "hl_kept", times_kept: 1, kept_at: NOW - 2 * DAY_MS });
    expect(dueHighlights(state([kept]), NOW)).toHaveLength(0);
    // three days after the keep it is due again
    expect(dueHighlights(state([kept]), NOW + 1 * DAY_MS).map((h) => h.id)).toEqual(["hl_kept"]);
    // and the next keep stretches it to seven days
    const keptTwice = { ...kept, times_kept: 2, kept_at: NOW };
    expect(dueHighlights(state([keptTwice]), NOW + 6 * DAY_MS)).toHaveLength(0);
    expect(dueHighlights(state([keptTwice]), NOW + 7 * DAY_MS)).toHaveLength(1);
  });

  it("never resurfaces an archived highlight", () => {
    const gone = hl({ id: "hl_gone", archived: true, created_at: NOW - 90 * DAY_MS });
    expect(dueHighlights(state([gone]), NOW)).toHaveLength(0);
  });

  it("orders the due ones most overdue first, with a stable tie-break", () => {
    const a = hl({ id: "hl_b", created_at: NOW - 5 * DAY_MS });
    const b = hl({ id: "hl_a", created_at: NOW - 9 * DAY_MS });
    const c = hl({ id: "hl_c", created_at: NOW - 5 * DAY_MS });
    expect(dueHighlights(state([a, b, c]), NOW).map((h) => h.id)).toEqual(["hl_a", "hl_b", "hl_c"]);
  });

  it("picks 1–3 deterministically for a day and rotates by the day number", () => {
    const highlights = Array.from({ length: 6 }, (_, i) =>
      hl({ id: `hl_${i}`, created_at: NOW - (20 - i) * DAY_MS }),
    );
    const s = state(highlights);
    const first = resurfacePicks(s, NOW).map((h) => h.id);
    expect(first).toHaveLength(3);
    // same state, same day → same picks
    expect(resurfacePicks(s, NOW).map((h) => h.id)).toEqual(first);
    expect(resurfacePicks(s, NOW + 3600_000).map((h) => h.id)).toEqual(first);
    // a different day rotates which due ones come up
    const nextDay = resurfacePicks(s, NOW + DAY_MS).map((h) => h.id);
    expect(nextDay).toHaveLength(3);
    expect(nextDay).not.toEqual(first);
    // every pick is genuinely due
    const dueIds = new Set(dueHighlights(s, NOW).map((h) => h.id));
    for (const id of first) expect(dueIds.has(id)).toBe(true);
  });

  it("caps at the number due and never repeats a pick", () => {
    const one = resurfacePicks(state([hl({ id: "hl_only" })]), NOW);
    expect(one.map((h) => h.id)).toEqual(["hl_only"]);
    const two = resurfacePicks(
      state([hl({ id: "hl_a", created_at: NOW - 4 * DAY_MS }), hl({ id: "hl_b", created_at: NOW - 3 * DAY_MS })]),
      NOW,
    );
    expect(two).toHaveLength(2);
    expect(new Set(two.map((h) => h.id)).size).toBe(2);
  });

  it("a missed day changes nothing — there are no streaks or penalties", () => {
    const s = state([hl({ id: "hl_age", created_at: NOW - 30 * DAY_MS })]);
    // looking on day N, or many days later, finds it still due, with its age growing
    expect(resurfacePicks(s, NOW).map((h) => h.id)).toEqual(["hl_age"]);
    expect(resurfacePicks(s, NOW + 40 * DAY_MS).map((h) => h.id)).toEqual(["hl_age"]);
    expect(dueHighlights(s, NOW + 40 * DAY_MS)[0]).toEqual(s.highlights[0]);
  });
});

describe("the book list helpers", () => {
  const books: ReadingBook[] = [
    { id: "bk_old", title: "Finished one", author: "A", status: "finished", pages_read: 200, created_at: 1 },
    { id: "bk_new", title: "Reading one", author: "B", status: "reading", pages_read: 30, created_at: 2 },
    { id: "bk_mid", title: "Another reading", author: "", status: "reading", pages_read: 0, created_at: 5 },
  ];

  it("sorts reading books before finished, newest first inside each", () => {
    expect(sortBooks(books).map((b) => b.id)).toEqual(["bk_mid", "bk_new", "bk_old"]);
  });

  it("finds a book by id and shows its live highlights in page order", () => {
    const s = state(
      [
        hl({ id: "hl_p9", book_id: "bk_new", page: 9, created_at: 1 }),
        hl({ id: "hl_none", book_id: "bk_new", page: null, created_at: 3 }),
        hl({ id: "hl_p4", book_id: "bk_new", page: 4, created_at: 2 }),
        hl({ id: "hl_gone", book_id: "bk_new", page: 5, archived: true }),
        hl({ id: "hl_other", book_id: "bk_old", page: 1 }),
      ],
      books,
    );
    expect(bookById(s, "bk_new")?.title).toBe("Reading one");
    expect(bookById(s, "nope")).toBeNull();
    expect(highlightsForBook(s, "bk_new").map((h) => h.id)).toEqual(["hl_p4", "hl_p9", "hl_none"]);
  });

  it("labels pages and progress in plain words", () => {
    expect(pageLabel(37)).toBe("p. 37");
    expect(pageLabel(0)).toBeNull();
    expect(pageLabel(null)).toBeNull();
    expect(pagesLine({ pages_read: 148, pages_total: 360 })).toBe("p. 148 of 360");
    expect(pagesLine({ pages_read: 148, pages_total: null })).toBe("p. 148");
    expect(pagesLine({ pages_read: 0, pages_total: null })).toBe("not started");
  });

  it("says how long ago a highlight was written", () => {
    expect(agoLabel(NOW - 3600_000, NOW)).toBe("today");
    expect(agoLabel(NOW - DAY_MS, NOW)).toBe("yesterday");
    expect(agoLabel(NOW - 4 * DAY_MS, NOW)).toBe("4 days ago");
    expect(agoLabel(NOW - 21 * DAY_MS, NOW)).toBe("3 weeks ago");
    expect(agoLabel(NOW - 90 * DAY_MS, NOW)).toBe("3 months ago");
  });
});

describe("the demo vault", () => {
  it("has books and older highlights due to resurface today", async () => {
    const demo = createDemoReading();
    const s = await demo.readingState();
    expect(s.books.length).toBeGreaterThanOrEqual(3);
    expect(s.highlights.some((h) => h.archived)).toBe(true);
    const picks = resurfacePicks(s, Date.now());
    expect(picks.length).toBeGreaterThanOrEqual(1);
    expect(picks.length).toBeLessThanOrEqual(3);
    for (const p of picks) expect(p.archived).toBe(false);
  });

  it("adds a book, attaches a highlight (bumping pages read), keeps and archives", async () => {
    const demo = createDemoReading();
    let s = await demo.readingAddBook("  The Beginning of Infinity  ", "David Deutsch");
    const book = s.books[s.books.length - 1];
    expect(book.title).toBe("The Beginning of Infinity");
    expect(book.status).toBe("reading");

    s = await demo.readingAddHighlight({
      book_id: book.id,
      text: "  Problems are soluble.  ",
      page: 37,
      thought: "  Every stuck moment is a problem to dissolve.  ",
    });
    const h = s.highlights[s.highlights.length - 1];
    expect(h.text).toBe("Problems are soluble.");
    expect(h.page).toBe(37);
    expect(h.thought).toBe("Every stuck moment is a problem to dissolve.");
    expect(s.books.find((b) => b.id === book.id)?.pages_read).toBe(37);

    // a fresh highlight is not due yet
    expect(dueHighlights(s, Date.now()).some((x) => x.id === h.id)).toBe(false);

    s = await demo.readingKeepHighlight(h.id);
    const kept = s.highlights.find((x) => x.id === h.id)!;
    expect(kept.times_kept).toBe(1);
    expect(kept.kept_at).toBeTruthy();

    s = await demo.readingArchiveHighlight(h.id);
    expect(s.highlights.find((x) => x.id === h.id)?.archived).toBe(true);
    expect(dueHighlights(s, Date.now()).some((x) => x.id === h.id)).toBe(false);

    s = await demo.readingSetBook({ id: book.id, status: "finished", pages_read: 360, pages_total: 360 });
    const done = s.books.find((b) => b.id === book.id)!;
    expect(done.status).toBe("finished");
    expect(done.pages_read).toBe(360);
    expect(done.finished_at).toBeTruthy();
  });
});
