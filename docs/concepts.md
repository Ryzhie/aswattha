# Concepts — clusters that stand as branches of the tree

W68. A **concept** is a cluster of closely interconnected notes: well integrated
inside, distinct from the rest, and owned as its own branch of the eternal tree.

## Detection (deterministic, no RNG)

`crates/aswattha-core/src/concepts.rs` builds a weighted note graph:

| evidence | weight |
|---|---|
| explicit typed relation (any kind, open string) | 1.0 |
| plain wikilink | 0.55 |
| inferred bond (`bond` / `similar` / `contrasts`) | 0.20 |
| semantic similarity above 0.60 (MiniLM vectors) | +0.45 max |

Pairs keep the max of their evidence classes plus the semantic share (capped at
1.0). Ties below 0.25 are ignored by clustering. Communities come from greedy
agglomerative modularity (newman–CNM) with sorted iteration and stable
tie-breaks (lowest community pair wins). Every cluster is pruned until each
member holds at least two ties inside the cluster.

## Scoring

- **density** — average tie weight per pair inside the cluster.
- **coherence** — mean pairwise semantic similarity (when vectors exist).
- **integration** = 0.55 · density score + 0.45 · coherence score
  (density only when no vectors exist); `density score = clamp((density − 0.30) / 0.55)`.
- **distinctness** — share of the cluster's connectivity that stays inside:
  `W_in / (W_in + W_out)`.

A cluster **qualifies** at `≥ 3` members, `integration ≥ 0.50`, `distinctness ≥ 0.60`.
Strong clusters (`integration ≥ 0.62`, `distinctness ≥ 0.68`) are adopted as
branches automatically on recompute; others show up in the suggestion list to
accept or dismiss (`concepts_dismiss` remembers the set).

## Persistence and lifecycle

Concepts persist to `.aswattha/concepts.json` (`ConceptStore`), never recomputed
on open. Recompute runs only on request (`concepts_recompute`) or on a spaced
background tick (`concepts_tick`, at most once per 12 hours). When a detected
cluster is recognisably the same (overlap ≥ 0.5) the concept keeps its id,
name and colour; auto-detected concepts that vanish dissolve, hand-made ones
stay. `name_edited`, `color_edited` and `manual` protect the person's choices.

## Vault API

`concepts`, `concept_suggestions`, `concept_detail`, `concepts_recompute`,
`concepts_tick`, `concept_for_note`, `concept_promote`, `concept_add_note`,
`concept_remove_note`, `concept_rename`, `concept_set_color`, `concept_merge`,
`concept_dissolve`, `concept_dismiss`, `concept_accept`.

Every membership operation leaves the notes untouched (`concept_dissolve` adds
the member set to the dismissed list so the detector does not rebuild it at once).

## Where it shows

- **Canopy** — `Graph.concepts` carries branches; the layout adds one concept
  hub per branch, a stem edge to every member (in the branch's palette hue) and
  marks member-to-member ties *inside* so the paint pass draws them lighter.
- **Canopy panel** — CONCEPTS list, suggestions with Accept / Dismiss, and
  "New branch from notes" for promoting a set by hand.
- **Concept view** — notes laid out by their exact relations, integration and
  distinctness in plain words, the ties holding it together, members with
  add / remove, rename, palette, merge and dissolve.
- **Note rail + local tree** — a "Branch" line names the concept a note
  belongs to and opens it.
