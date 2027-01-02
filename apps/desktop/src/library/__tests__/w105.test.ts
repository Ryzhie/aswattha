import { describe, expect, it } from "vitest";
import { createDemoBackend } from "../../lib/demo";
import type { BookHighlight } from "../../lib/types";
import {
  buildPrompt,
  cleanLine,
  formatClock,
  hashSeed,
  indexAtRotation,
  landingRotation,
  matchShelf,
  mulberry32,
  normaliseTitle,
  seededIndex,
  spineLabel,
  titleScore,
} from "../shelfLogic";

const highlight = (id: number, text: string, extra: Partial<BookHighlight> = {}): BookHighlight => ({
  id,
  book_id: 1,
  text,
  note: null,
  color: "yellow",
  style: "highlight",
  chapter: null,
  location: null,
  page: null,
  starred: false,
  created_at: 0,
  updated_at: 0,
  ...extra,
});

describe("W105 shelf matching", () => {
  it("normalises accents, articles and punctuation", () => {
    expect(normaliseTitle("Gödel, Escher, Bach")).toBe("godel escher bach");
    expect(normaliseTitle("The Joy of X")).toBe("joy x");
    expect(normaliseTitle("  HOW   TO  SOLVE IT ")).toBe("how solve");
    expect(cleanLine("|  ~")).toBe("");
    expect(cleanLine("1234")).toBe("");
  });

  it("matches exact and clipped spines, rejects other objects", () => {
    const lib = [{ title: "The Joy of X", author: "Steven Strogatz", book_id: 7, source: "library" }];
    expect(titleScore("JOY OF X", "The Joy of X")).toBeGreaterThan(0.8);
    const hits = matchShelf(
      [{ text: "THE JOY OF X" }, { text: "THINKING FAST AND SLOW" }, { text: "A JAR OF PENS" }],
      lib,
    );
    expect(hits.map((h) => h.title)).toEqual(["The Joy of X", "Thinking, Fast and Slow"]);
    expect(hits[0].book_id).toBe(7);
    expect(hits[0].source).toBe("library");
    expect(hits[1].book_id).toBeNull();
    expect(hits[1].source).toBe("catalogue");
  });

  it("prefers a library book over the catalogue entry", () => {
    const lib = [{ title: "How to Solve It", author: "George Pólya", book_id: 11, source: "library" }];
    const [hit] = matchShelf([{ text: "HOW TO SOLVE IT" }], lib);
    expect(hit.book_id).toBe(11);
    expect(hit.source).toBe("library");
  });
});

describe("W105 the spin", () => {
  it("is deterministic per seed", () => {
    const a = seededIndex(hashSeed("session:0"), 9);
    const b = seededIndex(hashSeed("session:0"), 9);
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(9);
    const rng = mulberry32(hashSeed("x"));
    const rng2 = mulberry32(hashSeed("x"));
    expect(rng()).toBe(rng2());
  });

  it("lands the chosen wedge under the pointer for every count", () => {
    for (let n = 1; n <= 12; n++) {
      for (let i = 0; i < n; i++) {
        for (const current of [0, 137, -540, 2160]) {
          const target = landingRotation(current, i, n);
          expect(indexAtRotation(target, n)).toBe(i);
          expect(target).toBeGreaterThan(current);
        }
      }
    }
  });
});

describe("W105 the prompt", () => {
  it("draws from the book's own highlights when it has them", () => {
    const book = { title: "Meditations", author: "Marcus Aurelius" };
    const p = buildPrompt(book, [highlight(3, "You have power over your mind.", { chapter: "Book 8" })], 42);
    expect(p.from).toBe("highlight");
    expect(p.quote?.text).toBe("You have power over your mind.");
    expect(p.quote?.highlightId).toBe(3);
    expect(p.quote?.label).toBe("Book 8");
    expect(p.question.length).toBeGreaterThan(10);
    expect(p.question).not.toContain("{title}");
  });

  it("falls back to a title-level prompt when the book has no highlights", () => {
    const book = { title: "The Odyssey", author: "Homer" };
    const p = buildPrompt(book, [], 7);
    expect(p.from).toBe("title");
    expect(p.quote).toBeNull();
    expect(p.question).toContain("The Odyssey");
    expect(p.question).not.toContain("{title}");
    expect(buildPrompt(book, [], 7).question).toBe(p.question);
  });
});

describe("W105 the clock and labels", () => {
  it("formats mm:ss", () => {
    expect(formatClock(300)).toBe("05:00");
    expect(formatClock(61)).toBe("01:01");
    expect(formatClock(59)).toBe("00:59");
    expect(formatClock(0)).toBe("00:00");
    expect(formatClock(-3)).toBe("00:00");
  });

  it("clips a long spine label", () => {
    expect(spineLabel("Meditations", 20)).toBe("Meditations");
    const clipped = spineLabel("Designing Data-Intensive Applications", 16);
    expect(clipped.length).toBeLessThanOrEqual(16);
    expect(clipped.endsWith("…")).toBe(true);
  });
});

describe("W105 demo backend", () => {
  it("reads a shelf, matches, saves with source shelf and never duplicates", async () => {
    const backend = createDemoBackend();
    const read = await backend.shelfOcr!({ text: "THE ODYSSEY\nA JAR OF PENS\n" });
    expect(read.lines.length).toBe(2);
    const matches = await backend.shelfMatch!(read.lines);
    expect(matches.map((m) => m.title)).toEqual(["The Odyssey"]);
    expect(matches[0].book_id).not.toBeNull();

    const first = await backend.shelfSaveBooks!([
      { title: "How to Solve It", author: "George Pólya" },
      { title: "The Odyssey", author: "Homer" },
    ]);
    expect(first.created).toBe(1);
    expect(first.existing).toBe(1);
    const view = await backend.booksView({ sort: "title" });
    const added = view.books.find((b) => b.title === "How to Solve It");
    expect(added).toBeTruthy();
    expect(added?.source).toBe("shelf");

    const again = await backend.shelfSaveBooks!([{ title: "how to solve it", author: "" }]);
    expect(again.created).toBe(0);
    expect(again.existing).toBe(1);
    expect(again.saved[0].id).toBe(added?.id);
  });
});
