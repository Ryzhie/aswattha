# Lexicon frequency bands (W57)

The Lexicon sorts every word into a **commonness band** from an offline
English frequency list, so the words you already know ("link", "state") stop
being underlined and stop leading the discovery list.

## Dataset

`data/word_frequency_10k.txt` — the 10,000 most common English words, one per
line, **line number = rank** (1-based), no counts, no header. 74 KB; loaded on
first use by the Rust core (`crates/aswattha-core/src/frequency.rs`,
`include_str!`) and by the demo mirror (`apps/desktop/src/library/frequency.ts`).

- **Source:** the `google-10000-english` list (first20hours/google-10000-english),
  derived from Peter Norvig's `count_1w` compilation of the **Google Web
  Trillion Word Corpus** n-gram frequency counts (Google n-grams, CC BY 3.0).
  The repository carries no SPDX licence of its own; the list is redistributed
  here with attribution as a derived word-rank list (not the original corpus).
- **Register:** web English (written). A spoken/subtitle list ranks "link" at
  ~3,100 and "state" at ~700, which would mark "link" as uncommon; web rank
  matches how the words read in notes (state #111, link #282, links #169).
- **Filtering:** only `[a-z]+` tokens, de-duplicated, first 10,000 kept.

## Bands

| Band | Rank | Meaning |
|---|---|---|
| Core | ≤ 1000 | the top thousand — you already know these; never highlighted by default |
| Common | 1001–3000 | everyday words |
| Uncommon | 3001–10000 | worth learning |
| Rare | beyond 10,000 / not listed | the words that make your prose yours |

A word's band is taken from the **most common rank among its lemma and its
forms** (`band_for(lemma, forms)`): a rare-looking lemma whose inflection is
common ("—", "links") inherits the common band.

## Where it is used

- `LexiconWord.band` is stored with each lexicon word (`lexicon.json`);
  `WordSummary.band`, `LexiconIndexEntry.band` (+ `mastery`) carry it to the UI.
- `LexiconOverview.words` is ordered **Rare → Uncommon → Common → Core**, then
  usage — discovery puts words worth learning first. `stats.by_band` counts
  each band.
- **Lexicon screen:** band chips (Core / Common / Uncommon / Rare) plus a
  **Show common words** toggle, off by default — the list opens on the words
  worth learning. Each row carries a quiet band label; the word card shows the
  band and its rank.
- **In-text highlighting:** `bandAllowed(band, threshold)` filters the highlight
  index. Settings → Editor → *Which words get underlined*:
  `Rare only` **(default)** · `Uncommon + Rare` · `All`. Core and Common words
  are never underlined at the default; **mastered (Owned) words stop being
  underlined at every threshold**.
