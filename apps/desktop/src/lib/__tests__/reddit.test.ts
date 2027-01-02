import { describe, expect, it } from "vitest";
import { ageLabel, filterPosts, paragraphsOf, postByline } from "../../screens/Reddit";
import type { RedditPost } from "../types";

function post(over: Partial<RedditPost>): RedditPost {
  return {
    id: "rd_aaaaaaaa",
    reddit_id: "aaa111",
    subreddit_id: "rsub_askphilosophy",
    subreddit: "askphilosophy",
    title: "Is there a good argument for moral realism that does not assume it?",
    author: "ada_example",
    url: "https://www.reddit.com/r/askphilosophy/comments/aaa111/is_there_a_good_argument/",
    link_url: null,
    self_text: "I keep running into the same loop.",
    score: 231,
    comments: 48,
    created_ts: 1_767_225_600,
    flair: "Ethics",
    read: false,
    intent: null,
    saved: false,
    fetched_at: 1_767_225_600_000,
    ...over,
  };
}

describe("reddit feed", () => {
  const posts = [
    post({ id: "a" }),
    post({
      id: "b",
      subreddit_id: "rsub_stoicism",
      subreddit: "stoicism",
      title: "What does Marcus mean by the good use of impressions?",
      author: "stoic_reader",
      intent: "how impressions differ from judgements",
    }),
    post({ id: "c", title: "On reading Aristotle slowly", author: "grace_h", read: true }),
  ];

  it("searches the title, subreddit, author and intent", () => {
    expect(filterPosts(posts, "moral realism", null).map((p) => p.id)).toEqual(["a"]);
    expect(filterPosts(posts, "stoic", null).map((p) => p.id)).toEqual(["b"]);
    expect(filterPosts(posts, "grace", null).map((p) => p.id)).toEqual(["c"]);
    expect(filterPosts(posts, "judgements", null).map((p) => p.id)).toEqual(["b"]);
    expect(filterPosts(posts, "nothing matches", null)).toEqual([]);
  });

  it("filters by subreddit and keeps the listing order", () => {
    expect(filterPosts(posts, "", "rsub_stoicism").map((p) => p.id)).toEqual(["b"]);
    expect(filterPosts(posts, "", "rsub_askphilosophy").map((p) => p.id)).toEqual(["a", "c"]);
    expect(filterPosts(posts, "aristotle", null).map((p) => p.id)).toEqual(["c"]);
  });

  it("splits a post's own text into paragraphs on blank lines", () => {
    expect(paragraphsOf("First line.\n\nSecond paragraph\nwith a wrap.\n\n\nThird.")).toEqual([
      "First line.",
      "Second paragraph with a wrap.",
      "Third.",
    ]);
    expect(paragraphsOf("   ")).toEqual([]);
    expect(paragraphsOf("Single line.")).toEqual(["Single line."]);
  });

  it("reads an age in plain units", () => {
    const now = 1_767_225_600_000;
    expect(ageLabel(now / 1000 - 20, now)).toBe("now");
    expect(ageLabel(now / 1000 - 20 * 60, now)).toBe("20m");
    expect(ageLabel(now / 1000 - 5 * 3600, now)).toBe("5h");
    expect(ageLabel(now / 1000 - 3 * 86400, now)).toBe("3d");
    expect(ageLabel(now / 1000 - 21 * 86400, now)).toBe("3w");
    expect(ageLabel(0, now)).toBe("");
  });

  it("makes the reader byline from the subreddit, author, score, comments and age", () => {
    const now = 1_767_225_600_000 + 5 * 3600 * 1000;
    expect(postByline(posts[0], now)).toBe("r/askphilosophy · u/ada_example · 231 points · 48 comments · 5h ago");
    expect(postByline(post({ author: "", score: 1, comments: 1, created_ts: 0 }), now)).toBe(
      "r/askphilosophy · 1 point · 1 comment",
    );
  });
});
