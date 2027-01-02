// W111 — the browser demo vault's Internet module. A small fixed page and a
// couple of results so the surface can be exercised (and screenshot-tested)
// without a network; the desktop vault fetches the real page over its own
// connection and keeps the shelf in `.aswattha/input/web.json`.

import type { KeepInput, WebSearchResults, WebPage, WebState } from "./types";

const DAY = 86_400_000;

export interface WebBackendMethods {
  webState(): Promise<WebState>;
  webFetch(url: string): Promise<WebPage>;
  webSearch(query: string): Promise<WebSearchResults>;
  webKeep(input: KeepInput): Promise<WebState>;
  webSetIntent(id: string, intent: string | null): Promise<WebState>;
  webRemove(id: string): Promise<WebState>;
}

function demoPage(url: string): WebPage {
  const domain = url.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0].replace(/^www\./i, "");
  const title = domain === "en.wikipedia.org" ? "Ficus religiosa — Wikipedia" : "The Tree of Life — an essay";
  return {
    url,
    title,
    domain,
    paragraphs: [
      "The first thing to notice about a page read this way is how quiet it becomes: the banners and the menus fall away, and what is left is the argument itself, set on paper at a comfortable measure.",
      "A reader inside the app keeps the reasons you came to a page in the same place as the page. You read, you keep what matters, and the one line you write about why it matters stays attached to it.",
      "Nothing here asks for an account or sends a copy of your reading elsewhere. The page is fetched when you ask for it, the text is kept in your own vault, and the original is one click away in your browser.",
      "So the practical advice is small: read the thing slowly, keep the pages that earned it, and write the line that says what you want from them while you still remember why you opened them.",
    ],
    fetched_at: Date.now(),
  };
}

function demoResults(query: string): WebSearchResults {
  return {
    query,
    hits: [
      {
        title: "Ficus religiosa — Wikipedia",
        url: "https://en.wikipedia.org/wiki/Ficus_religiosa",
        domain: "en.wikipedia.org",
        snippet: "Ficus religiosa or sacred fig is a species of fig native to the Indian subcontinent and Indochina.",
      },
      {
        title: "The ashvattha tree — an essay",
        url: "https://www.example.org/ashvattha-tree",
        domain: "example.org",
        snippet: "The tree of life in the Gita, read as a figure for a mind that grows in both directions.",
      },
      {
        title: "Reading slowly — notes",
        url: "https://notes.example.com/slow-reading",
        domain: "notes.example.com",
        snippet: "On staying with a hard paragraph for longer than is comfortable, and what changes in you.",
      },
    ],
    fetched_at: Date.now(),
  };
}

export function createDemoWeb(): WebBackendMethods {
  const now = Date.now();
  let state: WebState = {
    schema: 1,
    entries: [
      {
        id: "web_demo1",
        url: "https://www.themarginalian.org/2026/12/18/the-universe-in-a-grain-of-sand/",
        title: "The Universe in a Grain of Sand",
        domain: "themarginalian.org",
        intent: "the relation-making eye — how it changes how I read",
        paragraphs: [
          "The first thing to notice is how quickly a page stops being a subject and becomes a way of standing in the world.",
          "You do not set it down at the last paragraph; you carry it out into the street, and the street looks different for having been read.",
        ],
        saved_at: now - 2 * DAY,
        updated_at: null,
      },
    ],
  };
  const clone = (): WebState => JSON.parse(JSON.stringify(state)) as WebState;

  return {
    async webState() {
      return clone();
    },
    async webFetch(url: string) {
      if (!/^https?:\/\//i.test(url)) throw new Error("Type a full web address, like example.com.");
      return demoPage(url);
    },
    async webSearch(query: string) {
      if (!query.trim()) throw new Error("Type something to search for.");
      return demoResults(query);
    },
    async webKeep(input: KeepInput) {
      const id = `web_${input.url.replace(/[^a-z0-9]+/gi, "").slice(0, 12).toLowerCase()}`;
      const existing = state.entries.find((e) => e.url === input.url);
      if (existing) {
        existing.title = input.title;
        existing.paragraphs = input.paragraphs;
        existing.updated_at = Date.now();
      } else {
        state = {
          ...state,
          entries: [
            {
              id,
              url: input.url,
              title: input.title,
              domain: input.domain,
              intent: null,
              paragraphs: input.paragraphs,
              saved_at: Date.now(),
              updated_at: null,
            },
            ...state.entries,
          ],
        };
      }
      return clone();
    },
    async webSetIntent(id: string, intent: string | null) {
      const entry = state.entries.find((e) => e.id === id);
      if (!entry) throw new Error(`kept page not found: ${id}`);
      entry.intent = intent?.trim() ? intent.trim() : null;
      entry.updated_at = Date.now();
      return clone();
    },
    async webRemove(id: string) {
      state = { ...state, entries: state.entries.filter((e) => e.id !== id) };
      return clone();
    },
  };
}

export function emptyWebBackend(): WebBackendMethods {
  const fail = (): never => {
    throw new Error("The Internet module is not available in the synthetic vault.");
  };
  const state: WebState = { schema: 1, entries: [] };
  return {
    webState: async () => state,
    webFetch: async () => fail(),
    webSearch: async () => fail(),
    webKeep: async () => fail(),
    webSetIntent: async () => fail(),
    webRemove: async () => fail(),
  };
}
