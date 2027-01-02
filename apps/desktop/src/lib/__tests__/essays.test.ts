import { describe, expect, it } from "vitest";
import { essayByline, filterEssays } from "../../screens/Essays";
import type { EssayEntry } from "../types";

function essay(over: Partial<EssayEntry>): EssayEntry {
  return {
    id: "e1",
    subscription_id: "s1",
    source_name: "Astral Codex Ten",
    title: "Attention as a Practice of Consent",
    author: "Ada Example",
    published: "2026-12-30",
    published_ts: 2000,
    link: "https://example.substack.com/p/attention",
    summary: "What if the eye is a relation-making organ?",
    intent: null,
    synthesis: null,
    read: false,
    added_at: 1,
    updated_at: 1,
    ...over,
  };
}

describe("essays feed", () => {
  const entries = [
    essay({ id: "a", published: "2026-12-30", published_ts: 3000 }),
    essay({ id: "b", subscription_id: "s2", source_name: "Medium · philosophy", author: "Priya Writer", title: "The Note Is Not the Thought", summary: "A note is a promise to think again.", published: "2026-12-21", published_ts: 2000 }),
    essay({ id: "c", title: "The Universe in a Grain of Sand", author: "Ada Example", published: "2026-12-18", published_ts: 1000 }),
    essay({ id: "d", title: "Undated", published: null, published_ts: null }),
  ];

  it("searches title, author, source and summary", () => {
    expect(filterEssays(entries, { query: "grain of sand", subscriptionId: null, sort: "new" }).map((e) => e.id)).toEqual(["c"]);
    expect(filterEssays(entries, { query: "priya", subscriptionId: null, sort: "new" }).map((e) => e.id)).toEqual(["b"]);
    expect(filterEssays(entries, { query: "medium", subscriptionId: null, sort: "new" }).map((e) => e.id)).toEqual(["b"]);
    expect(filterEssays(entries, { query: "promise to think", subscriptionId: null, sort: "new" }).map((e) => e.id)).toEqual(["b"]);
    expect(filterEssays(entries, { query: "nothing matches this", subscriptionId: null, sort: "new" })).toEqual([]);
  });

  it("filters by source", () => {
    expect(filterEssays(entries, { query: "", subscriptionId: "s2", sort: "new" }).map((e) => e.id)).toEqual(["b"]);
    expect(filterEssays(entries, { query: "ada", subscriptionId: "s2", sort: "new" })).toEqual([]);
  });

  it("sorts by date with undated essays sinking", () => {
    expect(filterEssays(entries, { query: "", subscriptionId: null, sort: "new" }).map((e) => e.id)).toEqual(["a", "b", "c", "d"]);
    expect(filterEssays(entries, { query: "", subscriptionId: null, sort: "old" }).map((e) => e.id)).toEqual(["c", "b", "a", "d"]);
  });

  it("builds the reader byline from author, source and date", () => {
    expect(essayByline(entries[1])).toBe("Priya Writer · Medium · philosophy · 21 Dec 2026");
    expect(essayByline({ author: "Ada Example", source_name: "Ada Example", published: "2026-12-18" })).toBe("Ada Example · 18 Dec 2026");
    expect(essayByline({ author: "", source_name: "Some Feed", published: null })).toBe("Some Feed");
  });
});
