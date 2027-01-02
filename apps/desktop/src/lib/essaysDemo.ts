// W108 — the browser demo vault's Essays module. A small fixed set of
// subscriptions and essays (original demo prose) so the Input surface's Essays
// tab and the reader can be exercised without a network; the desktop vault
// keeps the real store.

import type { EssayContent, EssayEntry, EssaysRefresh, EssaysState, EssaySubscription } from "./types";

const DAY = 86_400_000;

export interface EssaysBackendMethods {
  essaysState(): Promise<EssaysState>;
  essaysAddSubscription(input: string): Promise<EssaysState>;
  essaysRemoveSubscription(id: string): Promise<EssaysState>;
  essaysRefresh(subscription?: string | null): Promise<EssaysRefresh>;
  essaysContent(essayId: string): Promise<EssayContent>;
  essaysSetIntent(essayId: string, intent: string | null): Promise<EssayEntry>;
  essaysSetSynthesis(essayId: string, synthesis: string | null): Promise<EssayEntry>;
  essaysSetRead(essayId: string, read: boolean): Promise<EssayEntry>;
}

function demoParagraphs(topic: string): string[] {
  return [
    `The first thing to notice about ${topic} is how quickly it stops being a subject and becomes a way of standing in the world. You do not set it down at the last paragraph; you carry it out into the street, and the street looks different for having been read.`,
    `Most writing on ${topic} begins with a definition and then spends its length apologising for it. I want to try the other order: begin with the experience, which everyone has, and only afterwards ask what the word could mean — if it means anything at all.`,
    `There is a sentence I keep coming back to, written by someone who had thought about ${topic} for fifty years and still sounded unsure: we do not see things, we see the relations between things. Once you hear it you cannot unhear it. The eye is a relation-making organ, and reading is the same operation slowed down.`,
    `What follows from this is uncomfortable. If attention is largely a matter of what we have already consented to notice, then the differences between people are not only differences of ability but of consent — of what they have agreed to let matter. ${topic} is, at bottom, a practice of consent given again each morning.`,
    `I do not think this can be argued into someone. It is more like a taste that arrives by exposure: stay with a hard thing long enough, without flinching into a summary, and one day you find you can see it from the inside. That is the whole method, and it is available to anyone willing to be bored for a while.`,
    `So the practical advice is smaller than it sounds. Choose one thing you actually care about. Go at it slower than is comfortable. Keep a page for what changes in you, not just what changes in the thing. And then, at the end, try to say the whole of it in one sentence you would be embarrassed to publish — that sentence is the seed of the next essay.`,
  ];
}

function demoState(): EssaysState {
  const now = Date.now();
  const subscriptions: EssaySubscription[] = [
    {
      id: "s-astral",
      kind: "substack",
      name: "Astral Codex Ten",
      url: "https://astralcodexten.substack.com/feed",
      input: "astralcodexten.substack.com",
      added_at: now - 30 * DAY,
      last_refreshed_at: now - DAY,
      last_error: null,
    },
    {
      id: "s-medium-philosophy",
      kind: "medium-tag",
      name: "Medium · philosophy",
      url: "https://medium.com/feed/tag/philosophy",
      input: "tag: philosophy",
      added_at: now - 18 * DAY,
      last_refreshed_at: now - 2 * DAY,
      last_error: null,
    },
    {
      id: "s-rss-failing",
      kind: "rss",
      name: "Essays & Marginalia",
      url: "https://essays.example.org/feed",
      input: "https://essays.example.org/feed",
      added_at: now - 9 * DAY,
      last_refreshed_at: null,
      last_error: "the site refused the fetch (HTTP 403)",
    },
  ];
  const entries: EssayEntry[] = [
    {
      id: "e-attention",
      subscription_id: subscriptions[0].id,
      source_name: "Astral Codex Ten",
      title: "Attention as a Practice of Consent",
      author: "Ada Example",
      published: "2026-12-30",
      published_ts: Math.floor((now - 3 * DAY) / 1000),
      link: "https://astralcodexten.substack.com/p/attention-as-a-practice-of-consent",
      summary: "What if the eye is a relation-making organ, and reading is the same operation slowed down?",
      intent: "the relation-making eye — how it changes how I read",
      synthesis: null,
      read: false,
      added_at: now - 3 * DAY,
      updated_at: now - 3 * DAY,
    },
    {
      id: "e-note-taking",
      subscription_id: subscriptions[1].id,
      source_name: "Medium · philosophy",
      title: "The Note Is Not the Thought",
      author: "Priya Writer",
      published: "2026-12-21",
      published_ts: Math.floor((now - 12 * DAY) / 1000),
      link: "https://medium.com/@priya/the-note-is-not-the-thought",
      summary: "A note is a promise to think again; the thought is the thing you do when you return.",
      intent: null,
      synthesis: "says what I want from my streams — a note is a return, not a record",
      read: true,
      added_at: now - 12 * DAY,
      updated_at: now - 12 * DAY,
    },
    {
      id: "e-small-wonders",
      subscription_id: subscriptions[0].id,
      source_name: "Astral Codex Ten",
      title: "The Universe in a Grain of Sand",
      author: "Ada Example",
      published: "2026-12-18",
      published_ts: Math.floor((now - 15 * DAY) / 1000),
      link: "https://astralcodexten.substack.com/p/the-universe-in-a-grain-of-sand",
      summary: "Fragments, light, the ordinary made immense.",
      intent: null,
      synthesis: null,
      read: false,
      added_at: now - 15 * DAY,
      updated_at: now - 15 * DAY,
    },
    {
      id: "e-boredom",
      subscription_id: subscriptions[1].id,
      source_name: "Medium · philosophy",
      title: "In Praise of Being Bored",
      author: "Priya Writer",
      published: "2026-12-02",
      published_ts: Math.floor((now - 31 * DAY) / 1000),
      link: "https://medium.com/@priya/in-praise-of-being-bored",
      summary: "Stay with a hard thing long enough, without flinching into a summary.",
      intent: null,
      synthesis: null,
      read: false,
      added_at: now - 31 * DAY,
      updated_at: now - 31 * DAY,
    },
  ];
  return { schema: 1, subscriptions, entries };
}

export function createDemoEssays(): EssaysBackendMethods {
  let state = demoState();
  const copy = (): EssaysState => JSON.parse(JSON.stringify(state)) as EssaysState;

  return {
    async essaysState() {
      return copy();
    },
    async essaysAddSubscription(input: string) {
      const raw = input.trim();
      if (!raw) throw new Error("Paste a Substack or Medium link (or @handle), or any RSS address.");
      const id = `s-demo-${state.subscriptions.length + 1}`;
      const url = raw.startsWith("http") ? raw : `https://${raw.replace(/^@/, "").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.substack.com/feed`;
      state.subscriptions.push({
        id,
        kind: raw.startsWith("@") ? "medium-author" : raw.includes("medium.com") ? "medium-tag" : "substack",
        name: raw.replace(/^https?:\/\//, "").replace(/\/feed\/?$/, "") || raw,
        url,
        input: raw,
        added_at: Date.now(),
        last_refreshed_at: Date.now(),
        last_error: null,
      });
      return copy();
    },
    async essaysRemoveSubscription(id: string) {
      state = { ...state, subscriptions: state.subscriptions.filter((s) => s.id !== id), entries: state.entries.filter((e) => e.subscription_id !== id) };
      return copy();
    },
    async essaysRefresh(subscription?: string | null) {
      const now = Date.now();
      const results = state.subscriptions
        .filter((s) => !subscription || s.id === subscription)
        .map((s) => {
          s.last_refreshed_at = now;
          s.last_error = "The demo vault does not fetch feeds — open a vault to refresh.";
          return { subscription_id: s.id, name: s.name, fetched: 0, added: 0, error: s.last_error };
        });
      return { state: copy(), results };
    },
    async essaysContent(essayId: string) {
      const e = state.entries.find((x) => x.id === essayId);
      if (!e) throw new Error("That essay is no longer in the feed — it may have been removed with its source.");
      return {
        essay_id: essayId,
        fetched_at: Date.now(),
        paragraphs: demoParagraphs(e.title.replace(/^The /, "the ").toLowerCase()),
        complete: true,
        note: null,
      };
    },
    async essaysSetIntent(essayId: string, intent: string | null) {
      const e = state.entries.find((x) => x.id === essayId);
      if (!e) throw new Error(`essay not found: ${essayId}`);
      e.intent = intent?.trim() ? intent.trim() : null;
      e.updated_at = Date.now();
      return { ...e };
    },
    async essaysSetSynthesis(essayId: string, synthesis: string | null) {
      const e = state.entries.find((x) => x.id === essayId);
      if (!e) throw new Error(`essay not found: ${essayId}`);
      e.synthesis = synthesis?.trim() ? synthesis.trim() : null;
      e.updated_at = Date.now();
      return { ...e };
    },
    async essaysSetRead(essayId: string, read: boolean) {
      const e = state.entries.find((x) => x.id === essayId);
      if (!e) throw new Error(`essay not found: ${essayId}`);
      e.read = read;
      e.updated_at = Date.now();
      return { ...e };
    },
  };
}

export function emptyEssaysBackend(): EssaysBackendMethods {
  const fail = (): never => {
    throw new Error("The Essays module is not available in the synthetic vault.");
  };
  const empty: EssaysState = { schema: 1, subscriptions: [], entries: [] };
  return {
    essaysState: async () => empty,
    essaysAddSubscription: async () => fail(),
    essaysRemoveSubscription: async () => fail(),
    essaysRefresh: async () => fail(),
    essaysContent: async () => fail(),
    essaysSetIntent: async () => fail(),
    essaysSetSynthesis: async () => fail(),
    essaysSetRead: async () => fail(),
  };
}
