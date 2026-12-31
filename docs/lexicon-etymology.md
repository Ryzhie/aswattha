# Lexicon etymology dataset

The Lexicon shows where a word comes from without a network call. The history
lives in one file bundled into both backends:

- `data/etymology.json` — 867 curated words, 609 roots, 126 affixes, compiled
  originally for Aswattha from standard reference facts (Latin, Greek, Old
  English, Old Norse, French, Arabic, Sanskrit, German and English roots and
  affixes; academic word histories).
- Rust: `crates/aswattha-core/src/etymology.rs` embeds the JSON with
  `include_str!` and exposes `etymology_of(word)`.
- TypeScript demo backend: `apps/desktop/src/library/etymology.ts` reads the
  same file and mirrors the algorithm.

## Shape

```json
{
  "version": 1,
  "name": "Aswattha etymology dataset",
  "source": "Original compilation of standard reference facts (roots, affixes, academic word histories)",
  "license": "MIT OR Apache-2.0",
  "affixes": [{ "form": "in-", "variants": [], "kind": "prefix", "language": "Latin", "meaning": "not", "examples": [] }],
  "roots": [{ "key": "metr", "variants": ["metre"], "form": "metron", "language": "Greek", "meaning": "measure", "examples": ["geometry", "symmetry"] }],
  "words": {
    "geometry": {
      "origin": ["Greek", "Latin", "French"],
      "literal": "measuring of the earth",
      "parts": [{ "form": "ge", "gloss": "earth", "language": "Greek", "kind": "root" }],
      "path": "ge 'earth' + metron 'measure'",
      "root": "metr",
      "cognates": ["geometric", "symmetry"]
    }
  }
}
```

## Lookup order

1. Curated entry for the cleaned word (possessive stripped, lowercased,
   stopwords refused).
2. Lemma of the word (`morphology::lemma_of`) and its curated entry.
3. `-ise` / `-ize` and `-yse` / `-yze` spelling variants (curated first, then
   for the lemma).
4. Decomposition into prefix + known root + suffix. Any decomposition is
   labelled `likely` (or `uncertain` when only a loose root prefix matches),
   never `curated`.
5. Otherwise `None`. The UI says the word has no grounded root yet rather than
   inventing one.

`root_key` is the join key for word links: two words that resolve to the same
root key are "same root" siblings on the word card and share a root hub in the
link map.

## Licence

The dataset is part of Aswattha and released under MIT OR Apache-2.0, the same
as the rest of the repository. The lookup code in Rust and TypeScript is
original to this repository.
