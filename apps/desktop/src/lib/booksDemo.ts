// W112 — the browser demo vault's Input · Books module: three books and a few
// older highlights so the Books tab and the Resurface card can be exercised
// (and screenshot-tested) without a vault on disk. The desktop vault keeps
// the real `.aswattha/books.json` store.

import { DAY_MS } from "./reading";
import type { ReadingBook, ReadingBookPatch, ReadingHighlight, ReadingHighlightInput, ReadingListState } from "./types";

export interface ReadingBackendMethods {
  readingState(): Promise<ReadingListState>;
  readingAddBook(title: string, author: string): Promise<ReadingListState>;
  readingSetBook(patch: ReadingBookPatch): Promise<ReadingListState>;
  readingAddHighlight(input: ReadingHighlightInput): Promise<ReadingListState>;
  readingDeleteHighlight(id: string): Promise<ReadingListState>;
  readingKeepHighlight(id: string): Promise<ReadingListState>;
  readingArchiveHighlight(id: string): Promise<ReadingListState>;
}

function demoState(now: number = Date.now()): ReadingListState {
  const day = (n: number) => now - n * DAY_MS;
  const books: ReadingBook[] = [
    {
      id: "bk_demo1",
      title: "The Beginning of Infinity",
      author: "David Deutsch",
      status: "reading",
      pages_read: 148,
      pages_total: 360,
      created_at: day(40),
      started_at: day(40),
      finished_at: null,
    },
    {
      id: "bk_demo2",
      title: "Thinking, Fast and Slow",
      author: "Daniel Kahneman",
      status: "reading",
      pages_read: 96,
      pages_total: 499,
      created_at: day(20),
      started_at: day(20),
      finished_at: null,
    },
    {
      id: "bk_demo3",
      title: "Meditations",
      author: "Marcus Aurelius",
      status: "finished",
      pages_read: 254,
      pages_total: 254,
      created_at: day(60),
      started_at: day(60),
      finished_at: day(12),
    },
  ];
  const highlights: ReadingHighlight[] = [
    {
      id: "hl_demo1",
      book_id: "bk_demo1",
      text: "Problems are inevitable. Problems are soluble.",
      page: 37,
      thought: "Every stuck moment is a problem to dissolve, not a verdict.",
      created_at: day(30),
      times_kept: 0,
      kept_at: null,
      archived: false,
      archived_at: null,
    },
    {
      id: "hl_demo2",
      book_id: "bk_demo1",
      text: "All progress is due to a single injunction: problems are soluble.",
      page: 45,
      thought: "Progress is a stance before it is a method.",
      created_at: day(28),
      times_kept: 0,
      kept_at: null,
      archived: false,
      archived_at: null,
    },
    {
      id: "hl_demo3",
      book_id: "bk_demo3",
      text: "You have power over your mind — not outside events. Realize this, and you will find strength.",
      page: 63,
      thought: "Only my judgement is mine to choose; the rest is weather.",
      created_at: day(21),
      times_kept: 0,
      kept_at: null,
      archived: false,
      archived_at: null,
    },
    {
      id: "hl_demo4",
      book_id: "bk_demo2",
      text: "Nothing in life is as important as you think it is, while you are thinking about it.",
      page: 54,
      thought: "The attention of the moment makes its subject look larger than it is.",
      created_at: day(9),
      times_kept: 0,
      kept_at: null,
      archived: false,
      archived_at: null,
    },
    {
      id: "hl_demo5",
      book_id: "bk_demo2",
      text: "What you see is all there is.",
      page: 85,
      thought: "Ask what is missing before trusting a confident story.",
      created_at: day(3),
      times_kept: 0,
      kept_at: null,
      archived: false,
      archived_at: null,
    },
    {
      id: "hl_demo6",
      book_id: "bk_demo3",
      text: "Waste no more time arguing what a good man should be. Be one.",
      page: 74,
      thought: null,
      created_at: day(35),
      times_kept: 0,
      kept_at: null,
      archived: true,
      archived_at: day(2),
    },
  ];
  return { schema: 1, books, highlights };
}

function clone(state: ReadingListState): ReadingListState {
  return JSON.parse(JSON.stringify(state)) as ReadingListState;
}

export function createDemoReading(): ReadingBackendMethods {
  let state = demoState();
  return {
    async readingState() {
      return clone(state);
    },
    async readingAddBook(title: string, author: string) {
      const t = Date.now();
      state.books.push({
        id: `bk_demo${state.books.length + 1}`,
        title: title.trim(),
        author: author.trim(),
        status: "reading",
        pages_read: 0,
        pages_total: null,
        created_at: t,
        started_at: t,
        finished_at: null,
      });
      return clone(state);
    },
    async readingSetBook(patch: ReadingBookPatch) {
      state.books = state.books.map((b) => {
        if (b.id !== patch.id) return b;
        const next: ReadingBook = { ...b };
        if (patch.title != null) next.title = patch.title.trim();
        if (patch.author != null) next.author = patch.author.trim();
        if (patch.pages_read != null) next.pages_read = Math.max(0, patch.pages_read);
        if (patch.pages_total != null) next.pages_total = patch.pages_total > 0 ? patch.pages_total : null;
        if (patch.status === "finished") {
          next.status = "finished";
          next.finished_at = Date.now();
        } else if (patch.status === "reading") {
          next.status = "reading";
          next.finished_at = null;
        }
        return next;
      });
      return clone(state);
    },
    async readingAddHighlight(input: ReadingHighlightInput) {
      const book = state.books.find((b) => b.id === input.book_id);
      if (!book) throw new Error(`book not found: ${input.book_id}`);
      const text = input.text.trim();
      if (!text) throw new Error("A highlight needs a quote.");
      const page = input.page && input.page > 0 ? input.page : null;
      if (page && page > book.pages_read) book.pages_read = page;
      state.highlights.push({
        id: `hl_demo${state.highlights.length + 1}`,
        book_id: input.book_id,
        text,
        page,
        thought: input.thought?.trim() || null,
        created_at: Date.now(),
        times_kept: 0,
        kept_at: null,
        archived: false,
        archived_at: null,
      });
      return clone(state);
    },
    async readingDeleteHighlight(id: string) {
      state.highlights = state.highlights.filter((h) => h.id !== id);
      return clone(state);
    },
    async readingKeepHighlight(id: string) {
      state.highlights = state.highlights.map((h) =>
        h.id === id ? { ...h, times_kept: h.times_kept + 1, kept_at: Date.now() } : h,
      );
      return clone(state);
    },
    async readingArchiveHighlight(id: string) {
      state.highlights = state.highlights.map((h) =>
        h.id === id ? { ...h, archived: true, archived_at: Date.now() } : h,
      );
      return clone(state);
    },
  };
}

export function emptyReadingBackend(): ReadingBackendMethods {
  const fail = (): never => {
    throw new Error("The Books list is not available in the synthetic vault.");
  };
  const state: ReadingListState = { schema: 1, books: [], highlights: [] };
  return {
    readingState: async () => clone(state),
    readingAddBook: async () => fail(),
    readingSetBook: async () => fail(),
    readingAddHighlight: async () => fail(),
    readingDeleteHighlight: async () => fail(),
    readingKeepHighlight: async () => fail(),
    readingArchiveHighlight: async () => fail(),
  };
}
