# How it reads — the writing analysis (W65)

A stream can be read two ways: what it says, and how it reads. This is the
second one. Everything runs locally in Rust (`crates/aswattha-core/src/voice.rs`)
over the blocks already in the index; nothing leaves the device, and nothing is
graded — every readout names a concrete spot in the stream so you can look at
the line itself.

## Where it lives

- **In a stream** — the *How it reads* button in the stream header opens a
  panel: what works, what drags, your word profile, variety, rhythm, repeats,
  voice/punctuation, and what the stream is made of. Clicking any line scrolls
  the stream to that block and flashes it.
- **Across the vault** — the **Voice** surface in the title bar. One rolled-up
  profile, the shared habits (fillers, phrases, passive turns), and every
  stream listed with its own verdict and rhythm sparkline.

## What it measures

| Measure | How |
| --- | --- |
| Lexical diversity | Type-token ratio and **MTLD** (forward + reverse, TTR threshold 0.72) — MTLD does not drop just because a stream is longer. |
| Sentence rhythm | Per-sentence word counts: mean, stdev, shortest/longest, and the longest run of consecutive sentences within 3 words of each other. |
| Repeats | Content words used 3+ times, phrases (bigrams/trigrams) used 3+ times, and over-used fillers (very / really / just / actually, thing, stuff, maybe…). |
| Voice & punctuation | Share of passive turns (be-verb + participle) and direct commands; counts of dashes, semicolons, questions, exclamations, colons, ellipses, parentheses, and how many kinds appear. |
| Reading time | Word count at ~220 words a minute. |
| Specificity | Nouns and proper nouns as a share of content words (the parser's POS tagger). |
| Stream mix | How many thoughts are claims, questions, evidence, definitions, contrasts… and how much text is quoted vs in your own voice. |
| Thought kinds | Block kinds from the stream itself. |

## The AI-average comparison

The observation: average (AI-flat) writing concentrates its words in the
*common middle* of the language, while distinctive writing reaches out into
specific, rare words.

Every word is placed in one of five frequency buckets from the bundled top-10k
list (W57): Everyday (≤300), Common (301–1,000), Middle (1,001–3,000), Uncommon
(3,001–10,000), Rare (beyond the list). The chart draws your distribution over
the flat **average curve** `[0.16, 0.18, 0.30, 0.22, 0.14]`, which peaks in the
common middle. The verdict comes from the **tail share** (Uncommon + Rare):

- **flat** — under 8% of words sit outside the common middle
- **even** — 8–16%
- **distinctive** — 16% or more

The band entropy (bits) is shown beside the flat curve's own entropy
(2.27 bits) so the comparison is visible rather than pretended precision.
Rare-word share and tail share are plain percentages — no scores, no grades,
no streak.

## Incremental

Each stream's report is cached in the index (`voice_cache`: note id →
fingerprint of the blocks → report JSON). An unchanged stream is never
recomputed; editing it changes the fingerprint and only that stream is
analysed again. The vault roll-up reads the cached reports.

## The TypeScript mirror

`apps/desktop/src/lib/voice.ts` mirrors the same maths for the browser demo
vault and shares the tests' fixtures; the desktop app calls the Rust core.
