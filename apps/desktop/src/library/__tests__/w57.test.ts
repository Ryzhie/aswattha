import { describe, expect, it } from "vitest";
import { bandAllowed } from "../../editor/lexiconDeco";
import { createDemoBackend } from "../../lib/demo";
import { BAND_LABEL, bandFor, bandIndex, bandOfRank, bestRank, FREQUENCY_BANDS, rankOf } from "../frequency";

describe("W57 frequency bands", () => {
  it("top-1000 words are Core; boundaries follow the brief", () => {
    expect(bandFor("state")).toBe("core");
    expect(bandFor("link")).toBe("core");
    expect(bandFor("links")).toBe("core");
    expect(bandFor("evidence")).toBe("common");
    expect(bandFor("equation")).toBe("uncommon");
    expect(bandFor("invariant")).toBe("rare");
    expect(bandFor("zyzzogeton")).toBe("rare");
    expect(bandOfRank(1)).toBe("core");
    expect(bandOfRank(1000)).toBe("core");
    expect(bandOfRank(1001)).toBe("common");
    expect(bandOfRank(3000)).toBe("common");
    expect(bandOfRank(3001)).toBe("uncommon");
    expect(bandOfRank(10000)).toBe("uncommon");
    expect(bandOfRank(10001)).toBe("rare");
  });

  it("bands have labels, an order, and every band is covered", () => {
    expect(FREQUENCY_BANDS).toEqual(["core", "common", "uncommon", "rare"]);
    for (const b of FREQUENCY_BANDS) expect(BAND_LABEL[b].length).toBeGreaterThan(0);
    expect(bandIndex("core")).toBe(0);
    expect(bandIndex("rare")).toBe(3);
  });

  it("a known inflection lifts a rare lemma to the inflection's band", () => {
    expect(rankOf("state")).not.toBeNull();
    expect(bestRank("zyzzogeton", ["link"])).toEqual(rankOf("link"));
    expect(bandFor("zyzzogeton", ["link"])).toBe("core");
  });

  it("highlight thresholds never mark common words unless the person asks for all", () => {
    // default (Uncommon + Rare): "state"/"link"/"evidence" stay quiet
    expect(bandAllowed("core", "uncommon")).toBe(false);
    expect(bandAllowed("common", "uncommon")).toBe(false);
    expect(bandAllowed("uncommon", "uncommon")).toBe(true);
    expect(bandAllowed("rare", "uncommon")).toBe(true);
    // rare only: the quietest threshold
    expect(bandAllowed("uncommon", "rare")).toBe(false);
    expect(bandAllowed("rare", "rare")).toBe(true);
    // all: everything, including core
    for (const b of FREQUENCY_BANDS) expect(bandAllowed(b, "all")).toBe(true);
  });
});

describe("W57 demo lexicon bands", () => {
  it("every discovered word has a band, the list leads with words worth learning, and the index carries the band", async () => {
    const backend = createDemoBackend();
    const overview = await backend.lexiconOverview();
    expect(overview.words.length).toBeGreaterThan(0);
    for (const w of overview.words) expect(FREQUENCY_BANDS).toContain(w.band);
    for (let i = 1; i < overview.words.length; i++) {
      expect(bandIndex(overview.words[i - 1].band)).toBeGreaterThanOrEqual(bandIndex(overview.words[i].band));
    }
    const total = Object.values(overview.stats.by_band).reduce((a, b) => a + b, 0);
    expect(total).toBe(overview.stats.total_words);

    const index = await backend.lexiconIndex();
    expect(index.length).toBeGreaterThan(0);
    expect(index.every((e) => FREQUENCY_BANDS.includes(e.band))).toBe(true);
    // the highlight filter keeps mastered (owned) words and common words out
    const highlightable = index.filter((e) => e.mastery !== "owned" && bandAllowed(e.band, "uncommon"));
    expect(highlightable.every((e) => e.band === "uncommon" || e.band === "rare")).toBe(true);
    expect(highlightable.every((e) => e.mastery !== "owned")).toBe(true);
    expect(index.some((e) => e.mastery === "owned")).toBe(true);
    expect(highlightable.length).toBeLessThan(index.length);
  }, 30000);
});
