// W115 — the browser demo vault's Reddit module. A small fixed set of
// subreddits and posts (original demo prose) so the Input surface's Reddit
// tab, the reader and the shelf can be exercised without a network; the
// desktop vault keeps the real store at .aswattha/input/reddit.json.

import type { RedditPost, RedditRefresh, RedditSaved, RedditState, RedditSub } from "./types";

const DAY = 86_400_000;
const HOUR = 3_600_000;

export interface RedditBackendMethods {
  redditState(): Promise<RedditState>;
  redditAddSubreddit(input: string): Promise<RedditState>;
  redditRemoveSubreddit(id: string): Promise<RedditState>;
  redditRefresh(subreddit?: string | null): Promise<RedditRefresh>;
  redditSave(id: string): Promise<RedditState>;
  redditSetIntent(id: string, intent: string | null): Promise<RedditState>;
  redditSetRead(id: string, read: boolean): Promise<RedditState>;
  redditRemoveSaved(id: string): Promise<RedditState>;
}

function demoPost(
  id: string,
  subredditId: string,
  subreddit: string,
  title: string,
  author: string,
  score: number,
  comments: number,
  hoursAgo: number,
  selfText: string,
  linkUrl: string | null = null,
): RedditPost {
  const created = Date.now() - hoursAgo * HOUR;
  return {
    id,
    reddit_id: id.replace(/^rd_/, ""),
    subreddit_id: subredditId,
    subreddit,
    title,
    author,
    url: `https://www.reddit.com/r/${subreddit}/comments/${id.replace(/^rd_/, "")}/`,
    link_url: linkUrl,
    self_text: selfText,
    score,
    comments,
    created_ts: Math.floor(created / 1000),
    flair: null,
    read: false,
    intent: null,
    saved: false,
    fetched_at: Date.now(),
  };
}

function demoState(): RedditState {
  const subs: RedditSub[] = [
    {
      id: "rsub-askphilosophy",
      name: "askphilosophy",
      display: "r/askphilosophy",
      input: "r/askphilosophy",
      added_at: Date.now() - 20 * DAY,
      last_refreshed_at: Date.now() - HOUR,
      last_error: null,
    },
    {
      id: "rsub-stoicism",
      name: "stoicism",
      display: "r/stoicism",
      input: "r/stoicism",
      added_at: Date.now() - 9 * DAY,
      last_refreshed_at: Date.now() - 2 * HOUR,
      last_error: null,
    },
  ];
  const posts: RedditPost[] = [
    demoPost(
      "rd_moralrealism",
      subs[0].id,
      "askphilosophy",
      "Is there a good argument for moral realism that does not assume it?",
      "ada_example",
      231,
      48,
      26,
      "I keep running into the same loop. Any argument for moral realism seems to assume that some things are already good or required.\n\nWhat would a defence look like that starts from something we all already accept — a practice, a form of life — instead of a premise about the world?",
    ),
    demoPost(
      "rd_aristotle",
      subs[0].id,
      "askphilosophy",
      "On the value of reading Aristotle slowly",
      "grace_h",
      57,
      9,
      40,
      "I spent a month on the first book of the Nicomachean Ethics and got further than a year of reading everything.\n\nWhat I noticed is that the arguments do their work in the order they arrive — read fast and you lose the shape.",
      "https://example.org/aristotle-slowly",
    ),
    demoPost(
      "rd_marcus",
      subs[1].id,
      "stoicism",
      "What does Marcus actually mean by 'the good use of impressions'?",
      "stoic_reader",
      82,
      14,
      5,
      "The phrase is everywhere but rarely pinned down. My reading: an impression is not a judgement, and the work is in the space between the two.",
    ),
  ];
  const kept = posts[1];
  kept.saved = true;
  kept.intent = "the slow-reading claim — does it hold for maths?";
  const saved: RedditSaved[] = [toSaved(kept)];
  return { schema: 1, subreddits: subs, posts, saved };
}

function toSaved(p: RedditPost, existing?: RedditSaved): RedditSaved {
  return {
    id: p.id,
    reddit_id: p.reddit_id,
    subreddit: p.subreddit,
    title: p.title,
    author: p.author,
    url: p.url,
    link_url: p.link_url ?? null,
    text: p.self_text,
    intent: p.intent ?? existing?.intent ?? null,
    read: p.read,
    score: p.score,
    comments: p.comments,
    created_ts: p.created_ts,
    saved_at: existing?.saved_at ?? Date.now(),
    updated_at: existing ? Date.now() : null,
  };
}

export function createDemoReddit(): RedditBackendMethods {
  let state = demoState();
  const copy = (): RedditState => JSON.parse(JSON.stringify(state)) as RedditState;

  return {
    async redditState() {
      return copy();
    },
    async redditAddSubreddit(input: string) {
      const raw = input.trim().replace(/^https?:\/\/(www\.)?reddit\.com\//i, "");
      const name = raw.replace(/^\/?r\//i, "").replace(/[/?#].*$/, "").toLowerCase();
      if (!/^[a-z0-9_]{2,21}$/.test(name)) throw new Error("That is not a subreddit name — try r/askphilosophy.");
      if (state.subreddits.some((s) => s.name === name)) return copy();
      const id = `rsub-${name}`;
      state.subreddits.push({
        id,
        name,
        display: `r/${name}`,
        input: input.trim(),
        added_at: Date.now(),
        last_refreshed_at: Date.now(),
        last_error: null,
      });
      state.posts.push(
        demoPost(
          `rd_${name}_1`,
          id,
          name,
          `A first thread from r/${name}`,
          "demo_reader",
          41,
          12,
          3,
          "The demo vault has no network — open a vault to read the real week's top posts from Reddit.",
        ),
      );
      return copy();
    },
    async redditRemoveSubreddit(id: string) {
      state.subreddits = state.subreddits.filter((s) => s.id !== id);
      state.posts = state.posts.filter((p) => p.subreddit_id !== id);
      return copy();
    },
    async redditRefresh(subreddit?: string | null) {
      const now = Date.now();
      const results = state.subreddits
        .filter((s) => !subreddit || s.id === subreddit)
        .map((s) => {
          s.last_refreshed_at = now;
          s.last_error = "The demo vault does not fetch Reddit — open a vault to refresh.";
          return { subreddit_id: s.id, name: s.name, fetched: 0, added: 0, error: s.last_error };
        });
      return { state: copy(), results };
    },
    async redditSave(id: string) {
      const post = state.posts.find((p) => p.id === id);
      if (!post) throw new Error("That post is no longer in the feed — refresh the subreddit and open it again.");
      const existing = state.saved.find((s) => s.id === id);
      const next = toSaved(post, existing);
      state.saved = existing ? state.saved.map((s) => (s.id === id ? next : s)) : [next, ...state.saved];
      post.saved = true;
      return copy();
    },
    async redditRemoveSaved(id: string) {
      state.saved = state.saved.filter((s) => s.id !== id);
      const post = state.posts.find((p) => p.id === id);
      if (post) post.saved = false;
      return copy();
    },
    async redditSetIntent(id: string, intent: string | null) {
      const next = intent?.trim() ? intent.trim() : null;
      const post = state.posts.find((p) => p.id === id);
      const saved = state.saved.find((s) => s.id === id);
      if (!post && !saved) throw new Error("That post is no longer here — refresh the subreddit.");
      if (post) post.intent = next;
      if (saved) {
        saved.intent = next;
        saved.updated_at = Date.now();
      }
      return copy();
    },
    async redditSetRead(id: string, read: boolean) {
      const post = state.posts.find((p) => p.id === id);
      const saved = state.saved.find((s) => s.id === id);
      if (!post && !saved) throw new Error("That post is no longer here — refresh the subreddit.");
      if (post) post.read = read;
      if (saved) {
        saved.read = read;
        saved.updated_at = Date.now();
      }
      return copy();
    },
  };
}

export function emptyRedditBackend(): RedditBackendMethods {
  const fail = (): never => {
    throw new Error("The Reddit module is not available in the synthetic vault.");
  };
  const empty: RedditState = { schema: 1, subreddits: [], posts: [], saved: [] };
  return {
    redditState: async () => empty,
    redditAddSubreddit: async () => fail(),
    redditRemoveSubreddit: async () => fail(),
    redditRefresh: async () => fail(),
    redditSave: async () => fail(),
    redditSetIntent: async () => fail(),
    redditSetRead: async () => fail(),
    redditRemoveSaved: async () => fail(),
  };
}
