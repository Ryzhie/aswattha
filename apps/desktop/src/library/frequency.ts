// W57 — offline English frequency bands for the demo lexicon. A direct
// TypeScript mirror of `crates/aswattha-core/src/frequency.rs`, reading the
// same bundled dataset (`data/word_frequency_10k.txt`): the top 10,000 English
// words by Google Web Trillion Word Corpus frequency, one per line, line
// number = rank. Core ≤ 1000 · Common 1001–3000 · Uncommon 3001–10000 · Rare.

import list from "../../../../data/word_frequency_10k.txt?raw";
import type { FrequencyBand } from "../lib/types";

export const CORE_MAX_RANK = 1000;
export const COMMON_MAX_RANK = 3000;
export const UNCOMMON_MAX_RANK = 10000;

export const FREQUENCY_BANDS: FrequencyBand[] = ["core", "common", "uncommon", "rare"];

export const BAND_LABEL: Record<FrequencyBand, string> = {
  core: "Core",
  common: "Common",
  uncommon: "Uncommon",
  rare: "Rare",
};

/** The quiet one-liner beside a band name. */
export const BAND_HINT: Record<FrequencyBand, string> = {
  core: "top 1,000 words — you already know these",
  common: "rank 1,001–3,000 — everyday words",
  uncommon: "rank 3,001–10,000 — worth learning",
  rare: "past the top 10,000 — the words that make your prose yours",
};

export const BAND_INDEX: Record<FrequencyBand, number> = { core: 0, common: 1, uncommon: 2, rare: 3 };

let rankMap: Map<string, number> | null = null;

function ranks(): Map<string, number> {
  if (!rankMap) {
    rankMap = new Map();
    const lines = list.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const w = lines[i].trim().toLowerCase();
      if (!w) continue;
      if (!rankMap.has(w)) rankMap.set(w, i + 1);
    }
  }
  return rankMap;
}

export function rankOf(word: string): number | null {
  return ranks().get(word.trim().toLowerCase()) ?? null;
}

export function bandOfRank(rank: number): FrequencyBand {
  if (rank <= CORE_MAX_RANK) return "core";
  if (rank <= COMMON_MAX_RANK) return "common";
  if (rank <= UNCOMMON_MAX_RANK) return "uncommon";
  return "rare";
}

/** The most common rank among the lemma and its forms. */
export function bestRank(lemma: string, forms: string[] = []): number | null {
  let best = rankOf(lemma);
  for (const f of forms) {
    const r = rankOf(f);
    if (r !== null && (best === null || r < best)) best = r;
  }
  return best;
}

export function bandFor(lemma: string, forms: string[] = []): FrequencyBand {
  const r = bestRank(lemma, forms);
  return r === null ? "rare" : bandOfRank(r);
}

export function bandIndex(band: FrequencyBand): number {
  return BAND_INDEX[band] ?? 3;
}

/** "· #5,097 of 10,000" or "· not in the top 10,000" — the quiet rank note. */
export function fmtRank(rank: number | null): string {
  if (rank === null) return "not in the top 10,000";
  return `#${String(rank).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} of 10,000`;
}
