// W107 — the browser demo vault's YouTube module. A small, fixed reference
// list so the Input surface can be exercised (and screenshot-tested) without
// yt-dlp or a network; the desktop vault keeps the real store.

import type { YouTubeChannel, YouTubeRefresh, YouTubeState, YTSegment, YTTranscript, YTVideo } from "./types";

const DAY = 86_400_000;

export interface YouTubeBackendMethods {
  youtubeState(): Promise<YouTubeState>;
  youtubeAddChannel(input: string): Promise<YouTubeState>;
  youtubeRemoveChannel(id: string): Promise<YouTubeState>;
  youtubeRefresh(channel?: string | null): Promise<YouTubeRefresh>;
  youtubeTranscript(videoId: string): Promise<YTTranscript>;
  youtubeSetIntent(videoId: string, intent: string | null): Promise<YTVideo>;
  youtubeSetWatched(videoId: string, watched: boolean): Promise<YTVideo>;
}

function demoState(): YouTubeState {
  const now = Date.now();
  const channels: YouTubeChannel[] = [
    {
      id: "UCYO_jab_esuFRV4b17AJtAw",
      url: "https://www.youtube.com/@3blue1brown/videos",
      name: "3Blue1Brown",
      handle: "@3blue1brown",
      added_at: now - 30 * DAY,
      last_refreshed_at: now - DAY,
      last_error: null,
    },
    {
      id: "UCHnyfMqiRRG1u-2MsSQLbXA",
      url: "https://www.youtube.com/@Veritasium/videos",
      name: "Veritasium",
      handle: "@veritasium",
      added_at: now - 24 * DAY,
      last_refreshed_at: now - 2 * DAY,
      last_error: null,
    },
    {
      id: "UC6nSFpj9HTCZ5t-N3Rm3-HA",
      url: "https://www.youtube.com/@vihart/videos",
      name: "Vihart",
      handle: "@vihart",
      added_at: now - 12 * DAY,
      last_refreshed_at: null,
      last_error: "yt-dlp: Sign in to confirm you’re not a bot.",
    },
  ];
  const videos: YTVideo[] = [
    {
      id: "j2OwxOGwadU",
      title: "This solution defies* expectations",
      channel_id: channels[0].id,
      channel_name: channels[0].name,
      published: "2026-12-20",
      published_ts: Math.floor((now - 13 * DAY) / 1000),
      duration_s: 1038,
      views: 1_300_000,
      intent: "the cover-by-disks argument — where the twist actually happens",
      watched: false,
      added_at: now - DAY,
      updated_at: now - DAY,
    },
    {
      id: "zqzk43bSdDI",
      title: "We've been asking: “What if AI solved the Riemann Hypothesis?”",
      channel_id: channels[0].id,
      channel_name: channels[0].name,
      published: "2026-12-03",
      published_ts: Math.floor((now - 30 * DAY) / 1000),
      duration_s: 819,
      views: 4_100_000,
      intent: null,
      watched: true,
      added_at: now - DAY,
      updated_at: now - DAY,
    },
    {
      id: "kt3M2YQc1pA",
      title: "The 4,000-year-old mystery of the world's oldest map",
      channel_id: channels[1].id,
      channel_name: channels[1].name,
      published: "2026-12-28",
      published_ts: Math.floor((now - 5 * DAY) / 1000),
      duration_s: 1642,
      views: 920_000,
      intent: null,
      watched: false,
      added_at: now - DAY,
      updated_at: now - DAY,
    },
    {
      id: "R7p4y0K5fLk",
      title: "Why almost every “natural” number is wrong",
      channel_id: channels[1].id,
      channel_name: channels[1].name,
      published: "2026-11-14",
      published_ts: Math.floor((now - 49 * DAY) / 1000),
      duration_s: 1247,
      views: 2_040_000,
      intent: "check the base-rate argument against what the course says",
      watched: true,
      added_at: now - DAY,
      updated_at: now - 3 * DAY,
    },
    {
      id: "h7L3p9wVq0E",
      title: "A proof you can hold in your hand",
      channel_id: channels[0].id,
      channel_name: channels[0].name,
      published: "2026-10-21",
      published_ts: Math.floor((now - 73 * DAY) / 1000),
      duration_s: 764,
      views: 640_000,
      intent: null,
      watched: false,
      added_at: now - DAY,
      updated_at: now - DAY,
    },
  ];
  return { schema: 1, channels, videos };
}

const DEMO_TRANSCRIPT: YTSegment[] = [
  {
    start_ms: 0,
    end_ms: 12_000,
    text: "Suppose you have 10 points somewhere on the plane, and you want to cover them all with unit disks.",
  },
  {
    start_ms: 12_000,
    end_ms: 28_000,
    text: "Each disk has a radius of one, and the one rule is the disks have to be disjoint. There can never be any overlap.",
  },
  {
    start_ms: 28_000,
    end_ms: 41_000,
    text: "The question is, can you always do this, or is it possible to construct some adversarial set of 10 points that inevitably forces two disks to overlap?",
  },
  {
    start_ms: 41_000,
    end_ms: 52_000,
    text: "So just to get a little intuition, 10 sufficiently close points could easily be covered by one disk.",
  },
  {
    start_ms: 64_000,
    end_ms: 75_000,
    text: "At the end here, I'll talk about how actually it doesn't really matter, but for the sake of choosing one, let's say they're open.",
  },
  {
    start_ms: 91_000,
    end_ms: 102_000,
    text: "Now before I dive into the solution, please feel abundantly encouraged to pause and ponder and give the puzzle a go.",
  },
];

export function createDemoYouTube(): YouTubeBackendMethods {
  let state = demoState();
  const copy = (): YouTubeState => ({ schema: state.schema, channels: state.channels.map((c) => ({ ...c })), videos: state.videos.map((v) => ({ ...v })) });
  return {
    async youtubeState() {
      return copy();
    },
    async youtubeAddChannel(input: string) {
      const raw = input.trim();
      if (!raw) throw new Error("Paste a channel link, @handle or channel id.");
      const url = raw.startsWith("@")
        ? `https://www.youtube.com/${raw}/videos`
        : raw.startsWith("http")
          ? raw.includes("/videos")
            ? raw
            : `${raw.replace(/\/$/, "")}/videos`
          : `https://www.youtube.com/channel/${raw}/videos`;
      if (!url.includes("youtube.com")) throw new Error("That link is not a YouTube channel.");
      if (state.channels.some((c) => c.url === url)) return copy();
      const handle = raw.startsWith("@") ? raw : null;
      state.channels.push({
        id: `demo-${state.channels.length + 1}`,
        url,
        name: handle ?? "New channel",
        handle,
        added_at: Date.now(),
        last_refreshed_at: null,
        last_error: "The demo vault does not fetch YouTube — open a vault to refresh.",
      });
      return copy();
    },
    async youtubeRemoveChannel(id: string) {
      state = { ...state, channels: state.channels.filter((c) => c.id !== id), videos: state.videos.filter((v) => v.channel_id !== id) };
      return copy();
    },
    async youtubeRefresh(channel?: string | null) {
      const now = Date.now();
      const results = state.channels
        .filter((c) => !channel || c.id === channel)
        .map((c) => {
          c.last_refreshed_at = now;
          c.last_error = "The demo vault does not fetch YouTube — open a vault to refresh.";
          return { channel_id: c.id, name: c.name, fetched: 0, added: 0, error: c.last_error };
        });
      return { state: copy(), results };
    },
    async youtubeTranscript(videoId: string) {
      return { video_id: videoId, lang: "en", fetched_at: Date.now(), segments: DEMO_TRANSCRIPT.map((s) => ({ ...s })) };
    },
    async youtubeSetIntent(videoId: string, intent: string | null) {
      const v = state.videos.find((x) => x.id === videoId);
      if (!v) throw new Error(`video not found: ${videoId}`);
      v.intent = intent?.trim() ? intent.trim() : null;
      v.updated_at = Date.now();
      return { ...v };
    },
    async youtubeSetWatched(videoId: string, watched: boolean) {
      const v = state.videos.find((x) => x.id === videoId);
      if (!v) throw new Error(`video not found: ${videoId}`);
      v.watched = watched;
      v.updated_at = Date.now();
      return { ...v };
    },
  };
}

export function emptyYouTubeBackend(): YouTubeBackendMethods {
  const fail = (): never => {
    throw new Error("The YouTube module is not available in the synthetic vault.");
  };
  const empty: YouTubeState = { schema: 1, channels: [], videos: [] };
  return {
    youtubeState: async () => empty,
    youtubeAddChannel: async () => fail(),
    youtubeRemoveChannel: async () => fail(),
    youtubeRefresh: async () => fail(),
    youtubeTranscript: async () => fail(),
    youtubeSetIntent: async () => fail(),
    youtubeSetWatched: async () => fail(),
  };
}
