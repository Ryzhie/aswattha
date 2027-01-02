import { describe, expect, it } from "vitest";
import { filterVideos, fmtDate, fmtDuration, fmtTime, fmtViews, watchUrl } from "../../screens/YouTube";
import type { YTVideo } from "../types";

function video(over: Partial<YTVideo>): YTVideo {
  return {
    id: "v1",
    title: "A video",
    channel_id: "c1",
    channel_name: "Channel one",
    published: "2026-12-20",
    published_ts: 1000,
    duration_s: 100,
    views: 0,
    intent: null,
    watched: false,
    added_at: 1,
    updated_at: 1,
    ...over,
  };
}

describe("YouTube formatters", () => {
  it("formats durations as clock time", () => {
    expect(fmtTime(0)).toBe("0:00");
    expect(fmtTime(59_000)).toBe("0:59");
    expect(fmtTime(63_000)).toBe("1:03");
    expect(fmtTime(3_723_000)).toBe("1:02:03");
    expect(fmtDuration(1038)).toBe("17:18");
  });

  it("formats view counts", () => {
    expect(fmtViews(0)).toBe("");
    expect(fmtViews(999)).toBe("999 views");
    expect(fmtViews(1_300)).toBe("1.3K views");
    expect(fmtViews(130_000)).toBe("130K views");
    expect(fmtViews(1_300_000)).toBe("1.3M views");
    expect(fmtViews(41_000_000)).toBe("41M views");
  });

  it("formats dates from YYYY-MM-DD and refuses to guess", () => {
    expect(fmtDate("2026-12-20")).toBe("20 Dec 2026");
    expect(fmtDate("2027-01-02")).toBe("2 Jan 2027");
    expect(fmtDate(null)).toBe("date unknown");
  });

  it("builds a watch URL, at a timestamp when given", () => {
    expect(watchUrl("abc")).toBe("https://www.youtube.com/watch?v=abc");
    expect(watchUrl("abc", 64_000)).toBe("https://www.youtube.com/watch?v=abc&t=64s");
    expect(watchUrl("abc", 0)).toBe("https://www.youtube.com/watch?v=abc");
  });
});

describe("YouTube feed filter", () => {
  const v1 = video({ id: "a", title: "Disks and planes", channel_id: "c1", published_ts: 100 });
  const v2 = video({ id: "b", title: "Maps of the world", channel_id: "c2", published_ts: 300 });
  const v3 = video({ id: "c", title: "No date yet", channel_id: "c1", published: null, published_ts: null });
  const all = [v1, v2, v3];

  it("sorts newest first, undated last", () => {
    expect(filterVideos(all, { query: "", channelId: null, sort: "new" }).map((v) => v.id)).toEqual(["b", "a", "c"]);
  });

  it("sorts oldest first, undated still last", () => {
    expect(filterVideos(all, { query: "", channelId: null, sort: "old" }).map((v) => v.id)).toEqual(["a", "b", "c"]);
  });

  it("filters by channel and searches the title", () => {
    expect(filterVideos(all, { query: "", channelId: "c1", sort: "new" }).map((v) => v.id)).toEqual(["a", "c"]);
    expect(filterVideos(all, { query: "maps", channelId: null, sort: "new" }).map((v) => v.id)).toEqual(["b"]);
    expect(filterVideos(all, { query: "DISK", channelId: null, sort: "new" }).map((v) => v.id)).toEqual(["a"]);
    expect(filterVideos(all, { query: "nothing", channelId: null, sort: "new" })).toEqual([]);
  });
});
