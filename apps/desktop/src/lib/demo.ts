// Demo backend: an in-memory vault that implements the same Backend contract
// as the Tauri command layer. Used when the UI runs in a plain browser (Vite
// dev / screenshot harness) so every surface can be exercised without a vault
// on disk. The status bar labels it "demo vault".

import { deserializeBoard, serializeBoard, type BoardDoc, type BoardFile, type BoardSummary } from "../canvas/model";
import { checkTransition, relationsFromExtra, relationsMapJson, STATES, type Relation, type StateEvidence } from "../zettel/states";
import { wordDiff } from "../history/diff";
import { extractWikilinks, parseBlocks, renderBlocks } from "./markdown";
import { collectTagCounts, extractInlineTags, normalizeTag, normalizeTags, rewriteTagInText } from "./tags";
import { createDemoLibrary } from "../library/demoLibrary";
import { createDemoBooks } from "../library/booksDemo";
import { alignNoteToOutline, createDemoThought, renderNoteBody } from "../editor/demoThought";
import { analyzeVoiceBlocks, rollupVaultVoice } from "./voice";
import { headingText, parseOutline, type OutlineBlock } from "../editor/outline";
import {
  adjacency,
  autoAdopts,
  buildConceptGraph,
  contentTerms,
  detectClusters,
  holdingsFor,
  membersScore,
  suggestConceptName,
  type ConceptGraph,
  type DetectScore,
} from "./conceptDetect";
import {
  CONCEPT_PALETTE,
  distinctnessLabel,
  distinctnessWords,
  integrationLabel,
  integrationWords,
} from "./concepts";
import type { BlockKind } from "../editor/sigils";
import type {
  AnnotationView,
  Attempt,
  AttemptInput,
  Backlink,
  Backend,
  BlockLinkKind,
  BlockLinkView,
  BlockSuggestion,
  BlockView,
  Bootstrap,
  CommitResult,
  Concept,
  ConceptDetail,
  ConceptRecomputeReport,
  ConceptSuggestion,
  CrystallizeOptions,
  CrystallizePreview,
  DiffResult,
  FlowCommitInput,
  FlowDraft,
  Fork,
  Graph,
  GraphEdge,
  GraphNode,
  Highlight,
  HistoryView,
  HomeSummary,
  InferredKind,
  Judgement,
  JudgementInput,
  Lens,
  LinkOrigin,
  LinkRef,
  Moment,
  NewNoteInput,
  NoteAtBlock,
  NoteAtView,
  NoteMoment,
  NoteMomentEntry,
  NoteRead,
  NoteState,
  NoteSummary,
  NoteView,
  NoteWriteResult,
  QuoteConvertInput,
  QuoteInsertInput,
  PracticeStore,
  RelationInput,
  RelationSuggestion,
  SearchHit,
  SourceRef,
  TagCount,
  TagDeleteResult,
  TagRenameResult,
  Thought,
  ThoughtEntry,
  ThoughtLinkView,
  ThoughtPatch,
  VaultInfo,
  VaultTree,
} from "./types";

interface DemoTake {
  id: string;
  label: string | null;
  status: string;
  parent_take_id: string | null;
  fan_position: number;
  created_at: number;
  updated_at: number;
  text: string;
}

interface DemoBlock {
  id: string;
  /** Text of the chosen take (cached for the existing single-take helpers). */
  text: string;
  updated_at: number;
  takes: DemoTake[];
  default_take: string;
  chosen_take: string;
  parent?: string | null;
  order_key?: string;
  kind?: BlockKind;
  step?: number | null;
  source_refs?: SourceRef[];
  section?: string | null;
}

interface DemoNote {
  id: string;
  path: string;
  title: string;
  note_type: string | null;
  tags: string[];
  aliases: string[];
  created_ms: number;
  updated_ms: number;
  blocks: DemoBlock[];
  moments: Moment[];
  noteMoments: NoteMoment[];
  extra: Record<string, unknown>;
  lenses: Lens[];
  forks: Fork[];
  sections?: { id: string; name: string; summary?: string | null; created_at: number; updated_at: number }[];
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
const THOUGHTS_KEY = "aswattha.demo.thoughts.v1";
const DRAFTS_KEY = "aswattha.demo.flowDrafts.v1";
const PRACTICE_KEY = "aswattha.demo.practice.v1";

/** Frontmatter extras seeded onto the demo notes so states, claims, wagers
 * and typed relations have real material to work with. */
const SEED_EXTRA: Record<string, Record<string, unknown>> = {
  "spec.ma": {
    claim: "A specification is a claim about the future written in the present tense.",
    kernel: "A spec only earns its keep if it can be wrong.",
    relations: {
      supports: ["Differentiating from first principles"],
      contrasts: ["Why streams die in folders"],
    },
  },
  "Rebuilding the planner": {
    kernel: "The planner should answer one question on open: what is the next thing worth doing?",
    relations: { contrasts: ["Why streams die in folders"] },
  },
  "Differentiating from first principles": {
    claim: "A derivative is the limit of a chord's gradient as the two points collapse into one.",
    kernel: "A tangent is the chord you get when the second point stops being somewhere else.",
    source: "NCERT Calculus Ch. 13",
    relations: { "prerequisite-of": ["Chain rule, geometrically"] },
  },
  "Chain rule, geometrically": {
    claim: "The chain rule is just rates multiplying.",
    relations: { supports: ["Differentiating from first principles"] },
  },
  "Integration as accumulation": {
    source: "NCERT Calculus Ch. 7",
    relations: { supports: ["By parts without the table"] },
  },
  "By parts without the table": {
    relations: { extends: ["Integration as accumulation"] },
  },
  "Current electricity — field notes": { source: "A-level Physics spec 3.5" },
  "Progressive waves — definitions": {
    claim: "A progressive wave transfers energy without transferring matter.",
    relations: { "prerequisite-of": ["Phase difference, two sources"] },
  },
  "Stationary waves on a string": {
    claim: "Two identical waves travelling in opposite directions superpose into a standing pattern.",
    expect: "The nodes will stay fixed when the frequency doubles.",
    by: "2027-01-15",
    relations: { contrasts: ["Progressive waves — definitions"] },
  },
};

interface SeedNote {
  title: string;
  folder: string;
  type?: string | null;
  tags?: string[];
  updatedHoursAgo: number;
  createdDaysAgo: number;
  body: string;
  versions?: { label: string; daysAgo: number }[];
}

const SEEDS: SeedNote[] = [
  {
    title: "spec.ma",
    folder: "03 ANALYSIS",
    type: "fleeting",
    tags: ["spec", "mechanics"],
    updatedHoursAgo: 3,
    createdDaysAgo: 12,
    versions: [],
    body: `A specification is a claim about the future written in the present tense. It only earns its keep if it can be wrong: a reader should be able to check it against the thing that gets built and say *this held* or *this did not*.

Most of what I write in [[Rebuilding the planner]] is really about this: the plan is a [[Permanent streams without a source]] problem wearing a calendar costume. It also shows up in [[Differentiating from first principles]], [[Integration as accumulation]], [[Why streams die in folders]], [[The ashvattha inversion]] and [[Questions I keep circling]].

## What the spec has to name

Three things, in order: the invariant that must survive every edit, the measurement that proves it, and the version where the claim changed.

\\> "A specification is a promise with a diff attached."

— Variorum, "how my ideas changed over time"

\`\`\`rust
fn holds(spec: &Spec, build: &Build) -> Verdict {
    spec.checks().all(|c| c.holds(build))
}
\`\`\`

<<<<<<< HEAD
The rail beside each note is its whole history — manual saves in accent, quiet saves folded. Restore always saves now first.

History is append-only: restore saves now first.`,
=======
The promise only holds if the diff is visible: a specification that cannot show where it changed is already a wish.`,
>>>>>>> eb4abab (WIP Pass 1 coherence: design system, shell, Welcome/Home/Note/Library/Reader rebuild)
  },
  {
    title: "Rebuilding the planner",
    folder: "03 ANALYSIS",
    type: "developing",
    tags: ["system", "planner"],
    updatedHoursAgo: 2,
    createdDaysAgo: 6,
    versions: [{ label: "first sketch", daysAgo: 2 }],
    body: `Every time the list gets long I stop trusting the order and start a new one. That is not a discipline problem — it is a missing invariant, the one [[spec.ma]] keeps asking for.

The planner should answer one question on open: what is the next thing worth doing? Everything else is [[The ashvattha inversion]] applied to tasks: prune inputs before they reach the trunk.

Related: [[Why streams die in folders]] and [[Weekly review — 29 Dec]].`,
  },
  {
    title: "Differentiating from first principles",
    folder: "03 ANALYSIS",
    type: "permanent",
    tags: ["maths", "calculus"],
    updatedHoursAgo: 26,
    createdDaysAgo: 20,
    body: `A derivative is the limit of a chord's gradient as the two points collapse into one. Write the difference quotient, expand, cancel, then let \`h\` go to zero.

The geometric picture is what sticks: a tangent is the chord you get when the second point stops being somewhere else. Next: [[Chain rule, geometrically]] and [[Stationary points checklist]].

Links back to [[spec.ma]] because a definition is also a claim that can be tested.`,
  },
  {
    title: "Chain rule, geometrically",
    folder: "03 ANALYSIS",
    type: "permanent",
    tags: ["maths", "calculus"],
    updatedHoursAgo: 50,
    createdDaysAgo: 18,
    body: `If \`y\` changes three times as fast as \`u\`, and \`u\` changes twice as fast as \`x\`, then \`y\` changes six times as fast as \`x\`. The rule is just rates multiplying.

Related: [[Differentiating from first principles]], [[Implicit differentiation — worked]].`,
  },
  {
    title: "Stationary points checklist",
    folder: "03 ANALYSIS",
    type: "permanent",
    tags: ["maths", "calculus"],
    updatedHoursAgo: 72,
    createdDaysAgo: 17,
    body: `1. Differentiate. 2. Solve \`dy/dx = 0\`. 3. Classify with the second derivative or a sign table. 4. Say what the point means in the problem's units.

Built on [[Differentiating from first principles]].`,
  },
  {
    title: "Integration as accumulation",
    folder: "03 ANALYSIS",
    type: "literature",
    tags: ["maths", "calculus"],
    updatedHoursAgo: 28,
    createdDaysAgo: 14,
    versions: [{ label: "add the area picture", daysAgo: 2 }],
    body: `An integral is a running total of tiny contributions. The area under a curve is one instance; distance from velocity is another; probability mass is a third.

Once the picture is "add up thin slices", [[By parts without the table]] and [[Substitution: choosing u]] stop feeling like recipes.`,
  },
  {
    title: "By parts without the table",
    folder: "03 ANALYSIS",
    type: "developing",
    tags: ["maths", "calculus"],
    updatedHoursAgo: 96,
    createdDaysAgo: 13,
    body: `Integration by parts is the product rule read backwards: \`∫u dv = uv − ∫v du\`. Pick \`u\` so that differentiating it makes things simpler.

Related: [[Integration as accumulation]].`,
  },
  {
    title: "Substitution: choosing u",
    folder: "03 ANALYSIS",
    type: "permanent",
    tags: ["maths", "calculus"],
    updatedHoursAgo: 120,
    createdDaysAgo: 13,
    body: `Choose \`u\` to be the inner function whose derivative is already sitting somewhere in the integrand. If you cannot find its derivative, try a different \`u\`.

Related: [[Integration as accumulation]].`,
  },
  {
    title: "Implicit differentiation — worked",
    folder: "03 ANALYSIS",
    type: "permanent",
    tags: ["maths", "calculus"],
    updatedHoursAgo: 8 * 24,
    createdDaysAgo: 22,
    body: `Differentiate both sides with respect to \`x\`, remembering that \`y\` is a function of \`x\` so every \`y\` term picks up \`dy/dx\` by the chain rule.

See [[Chain rule, geometrically]].`,
  },
  {
    title: "Rates of change in context",
    folder: "03 ANALYSIS",
    type: "literature",
    tags: ["maths", "calculus"],
    updatedHoursAgo: 9 * 24,
    createdDaysAgo: 21,
    body: `Connected rates problems are chain-rule problems with units attached. Write what you are given, what you want, and the equation that links them.

See [[Differentiating from first principles]].`,
  },
  {
    title: "Why streams die in folders",
    folder: "03 ANALYSIS",
    type: "fleeting",
    tags: ["system"],
    updatedHoursAgo: 5,
    createdDaysAgo: 3,
    body: `A folder is a decision made once. A link is a decision made every time you reread. Streams filed once and never linked are streams that were never really thought about.

Counter-claim to test: folders are cheap, links are expensive. See [[Rebuilding the planner]], [[The ashvattha inversion]], [[spec.ma]].`,
  },
  {
    title: "The ashvattha inversion",
    folder: "00 SYSTEM",
    type: "fleeting",
    tags: ["system", "gita"],
    updatedHoursAgo: 24,
    createdDaysAgo: 5,
    body: `In the Gita the ashvattha tree is rooted above and branches below. Knowledge grows by pruning what you take in — the roots — not by adding more leaves.

This is why [[Why streams die in folders]] and why curation beats capture. See also [[spec.ma]] and [[Rebuilding the planner]].`,
  },
  {
    title: "Questions I keep circling",
    folder: "03 ANALYSIS",
    type: "fleeting",
    tags: ["questions"],
    updatedHoursAgo: 26,
    createdDaysAgo: 2,
    body: `What would make me notice that a stream has gone stale? Why do I trust a list more after rewriting it? Is a thought that never becomes a stream still thinking?

See [[spec.ma]] and [[Why streams die in folders]].`,
  },
  {
    title: "Weekly review — 29 Dec",
    folder: "00 SYSTEM",
    type: "permanent",
    tags: ["review"],
    updatedHoursAgo: 6,
    createdDaysAgo: 2,
    body: `What moved this week: [[Rebuilding the planner]] and the spec claims behind it. What stalled: [[Questions I keep circling]] — they are still questions, which may be the right state.

One thing to cut next week: another reading queue.`,
  },
  {
    title: "spec.ph",
    folder: "01 SPECS",
    type: "fleeting",
    tags: ["spec", "physics"],
    updatedHoursAgo: 48,
    createdDaysAgo: 15,
    versions: [{ label: "add waves", daysAgo: 2 }],
    body: `Physics claims that must survive the mark scheme: define the quantity, name the unit, state the direction. Links: [[Current electricity — field notes]], [[Progressive waves — definitions]], [[spec.ma]].`,
  },
  {
    title: "Current electricity — field notes",
    folder: "01 SPECS",
    type: "literature",
    tags: ["physics"],
    updatedHoursAgo: 72,
    createdDaysAgo: 15,
    body: `Current is charge per second; drift velocity is tiny and the signal is fast because the field travels, not the electrons. See [[Kirchhoff in one page]] and [[Resistivity: why length matters]].`,
  },
  {
    title: "Kirchhoff in one page",
    folder: "01 SPECS",
    type: "permanent",
    tags: ["physics"],
    updatedHoursAgo: 96,
    createdDaysAgo: 15,
    body: `Charge in equals charge out at a junction; energy per coulomb around a loop sums to zero. Everything else in circuits is Ohm's law wearing a hat.

See [[Current electricity — field notes]] and [[Potential dividers]].`,
  },
  {
    title: "Potential dividers",
    folder: "01 SPECS",
    type: "permanent",
    tags: ["physics"],
    updatedHoursAgo: 6 * 24,
    createdDaysAgo: 16,
    body: `Two resistors in series split the potential difference in the ratio of their resistances. Add a load and the ratio changes — that is the whole trick question.

See [[Kirchhoff in one page]].`,
  },
  {
    title: "Resistivity: why length matters",
    folder: "01 SPECS",
    type: "developing",
    tags: ["physics"],
    updatedHoursAgo: 5 * 24,
    createdDaysAgo: 16,
    body: `Resistance grows with length and shrinks with cross-sectional area: \`R = ρL/A\`. Resistivity is the material's own stubbornness.

See [[Current electricity — field notes]].`,
  },
  {
    title: "Progressive waves — definitions",
    folder: "01 SPECS",
    type: "permanent",
    tags: ["physics"],
    updatedHoursAgo: 48,
    createdDaysAgo: 18,
    body: `A progressive wave transfers energy without transferring matter. Amplitude, wavelength, frequency, phase — each one needs a definition that fits a two-mark question.

See [[Phase difference, two sources]] and [[Stationary waves on a string]].`,
  },
  {
    title: "Phase difference, two sources",
    folder: "01 SPECS",
    type: "literature",
    tags: ["physics"],
    updatedHoursAgo: 7 * 24,
    createdDaysAgo: 18,
    body: `Phase difference is the fraction of a cycle one wave is ahead of another, measured in radians. Path difference turns into phase difference through \`2π/λ\`.

See [[Progressive waves — definitions]].`,
  },
  {
    title: "Stationary waves on a string",
    folder: "01 SPECS",
    type: "fleeting",
    tags: ["physics"],
    updatedHoursAgo: 24,
    createdDaysAgo: 4,
    body: `Two identical waves travelling in opposite directions superpose. The result looks still, but energy is sloshing between the nodes.

See [[Progressive waves — definitions]] and [[Nodes and antinodes]].`,
  },
  {
    title: "Nodes and antinodes",
    folder: "01 SPECS",
    type: "permanent",
    tags: ["physics"],
    updatedHoursAgo: 8 * 24,
    createdDaysAgo: 19,
    body: `A node is a point of zero displacement; an antinode is a point of maximum displacement. Adjacent nodes are half a wavelength apart.

See [[Stationary waves on a string]].`,
  },
  {
    title: "Permanent streams without a source",
    folder: "05 SCHOOL",
    type: "developing",
    tags: ["streams", "method"],
    updatedHoursAgo: 48,
    createdDaysAgo: 10,
    body: `A permanent stream should be able to say where it came from and what it argues with. Without a source it is an opinion with good formatting.

See [[spec.ma]] and [[Questions I keep circling]].`,
  },
  {
    title: "Vectors: adding without arrows",
    folder: "05 SCHOOL",
    type: "permanent",
    tags: ["maths", "vectors"],
    updatedHoursAgo: 9 * 24,
    createdDaysAgo: 25,
    body: `Adding vectors is adding displacements: go along one, then along the other. Column vectors make it arithmetic; geometry keeps it honest.

See [[Scalar product intuition]].`,
  },
  {
    title: "Scalar product intuition",
    folder: "05 SCHOOL",
    type: "permanent",
    tags: ["maths", "vectors"],
    updatedHoursAgo: 11 * 24,
    createdDaysAgo: 25,
    body: `The scalar product measures how much one vector points along another. When it is zero, they are perpendicular.

See [[Vectors: adding without arrows]].`,
  },
  {
    title: "Exponentials and logs",
    folder: "05 SCHOOL",
    type: "literature",
    tags: ["maths"],
    updatedHoursAgo: 12 * 24,
    createdDaysAgo: 30,
    body: `A logarithm answers "what power?". Exponential growth is constant proportional growth: the bigger it is, the faster it grows.

See [[Why e appears in growth]].`,
  },
  {
    title: "Why e appears in growth",
    folder: "05 SCHOOL",
    type: "developing",
    tags: ["maths"],
    updatedHoursAgo: 13 * 24,
    createdDaysAgo: 28,
    body: `\`e\` is the base whose growth rate equals its size: \`d/dx e^x = e^x\`. It is not a constant someone picked; it is the fixed point of "rate equals amount".

See [[Exponentials and logs]].`,
  },
  {
    title: "Reading: The Beginning of Infinity",
    folder: "",
    type: "literature",
    tags: ["reading"],
    updatedHoursAgo: 3 * 24,
    createdDaysAgo: 9,
    body: `Good explanations are hard to vary: every detail does work. Bad explanations can be swapped around without changing the story.

This is the same test as [[spec.ma]]. See also [[The ashvattha inversion]] and [[Questions I keep circling]].`,
  },
  {
    title: "A thought stream",
    folder: "03 ANALYSIS",
    type: "developing",
    tags: ["stream", "method"],
    updatedHoursAgo: 1,
    createdDaysAgo: 1,
    body: `! A sentence is the unit of a thought stream. Every note can branch into the thought that follows from it.

  ? What happens when the branch is itself a question? It becomes a thread you can fold away.

    ~ Maybe the stream is less a line than a tree that grows while you write.

! **Branches** keep the main line readable while the deep thinking stays ==one Tab away==. A branch is not a tangent; it is the part of the thought you are not ready to finish, held open in the {amber:amber of the margin}.

![[spec.ma#What the spec has to name]]

![[Rebuilding the planner]]

<<<<<<< HEAD
Back to [[spec.ma]] and [[Why streams die in folders]]. Streams stay easy to mark when prose is separate from links.`,
=======
Back to [[spec.ma]] and [[Why notes die in folders]]. A note that keeps its links separate from its sentences is easier to reread: the argument stays in the prose, and the connections stay visible beside it.`,
  },
  {
    title: "Field guide",
    folder: "00 SYSTEM",
    type: "permanent",
    tags: ["system", "guide"],
    updatedHoursAgo: 12,
    createdDaysAgo: 10,
    body: `! A field guide to the marks this vault understands. Everything here is plain Markdown plus a few sigils at the start of a block.

? What does each sigil make? Start a block with one and the form follows: ! claim, ? question, + evidence, / contrast, = definition, ~ quick note, \\ aside, 1. step, > branch.

= A mark is formatting that stays in the text: **bold**, *italic*, ==highlight==, {amber:amber}, \`code\`, and [[links]] to another note.

+ Evidence reads as a quotation when it sits in the stream:
> "A specification is a promise with a diff attached."
— Variorum, "how my ideas changed over time"

![[spec.ma#What the spec has to name]]

![[Rebuilding the planner]]

# Headings
## A section
### A smaller section

- A list item
- Another list item

\`\`\`rust
fn holds(spec: &Spec, build: &Build) -> Verdict {
    spec.checks().all(|c| c.holds(build))
}
\`\`\`

A link points at another note by name: [[spec.ma]], [[Why notes die in folders]], [[A thought stream]]. An embed shows the note live: ![[spec.ma]].`,
>>>>>>> eb4abab (WIP Pass 1 coherence: design system, shell, Welcome/Home/Note/Library/Reader rebuild)
  },
  {
    title: "Garden publish: first stream",
    folder: "",
    type: "developing",
    tags: ["publish"],
    updatedHoursAgo: 2 * 24,
    createdDaysAgo: 3,
    body: `The first stream to leave the vault should be the one with the most to say: [[spec.ma]]. Publishing is a diff, not a switch — nothing leaves without seeing what changed.

Depends on [[Permanent streams without a source]].`,
  },
];

function blocksFromOutline(
  outline: OutlineBlock[],
  nextId: (prefix: string) => string,
  at: number,
): DemoBlock[] {
  const blocks: DemoBlock[] = outline.map((item) => {
    const id = nextId("blk");
    const takeId = `tak_${id.slice(4)}`;
    return {
      id,
      text: item.text,
      updated_at: at,
      takes: [
        {
          id: takeId,
          label: null,
          status: "active",
          parent_take_id: null,
          fan_position: 0,
          created_at: at,
          updated_at: at,
          text: item.text,
        },
      ],
      default_take: takeId,
      chosen_take: takeId,
      parent: null,
      kind: item.kind ?? "plain",
      step: item.step ?? null,
    };
  });
  const stack: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    const d = Math.max(0, outline[i].depth);
    while (stack.length > d) stack.pop();
    blocks[i].parent = d === 0 || !stack.length ? null : blocks[stack[stack.length - 1]].id;
    if (stack.length === d) stack.push(i);
    else {
      stack.length = d;
      stack.push(i);
    }
  }
  const counters = new Map<string, number>();
  for (const b of blocks) {
    const key = b.parent ?? "";
    const n = (counters.get(key) ?? 0) + 1;
    counters.set(key, n);
    b.order_key = String(n).padStart(6, "0");
  }
  return blocks;
}

function makeVault(): DemoNote[] {
  const now = Date.now();
  const notes: DemoNote[] = [];
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_${String(seq++).padStart(6, "0")}`;

  for (const seed of SEEDS) {
    const id = `01DEMO${String(notes.length + 1).padStart(20, "0")}`;
    const created = now - seed.createdDaysAgo * DAY;
    const updated = now - seed.updatedHoursAgo * HOUR;
    const slug = seed.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const path = seed.folder ? `notes/${seed.folder}/${slug}.md` : `notes/${slug}.md`;
    const outline = parseOutline(seed.body);
    const note: DemoNote = {
      id,
      path,
      title: seed.title,
      note_type: seed.type ?? null,
      tags: seed.tags ?? [],
      aliases: [],
      created_ms: created,
      updated_ms: updated,
      blocks: [],
      moments: [],
      noteMoments: [],
      extra: { ...(SEED_EXTRA[seed.title] ?? {}) },
      lenses: [],
      forks: [],
    };
    note.blocks = blocksFromOutline(outline, nextId, updated);
    note.blocks.forEach((block, i) => {
      const text = block.text;
      const take = block.chosen_take;
      const firstMomentAt = i === 0 ? created : Math.min(updated, created + i * 60000);
      note.moments.push({
        id: nextId("mom"),
        take_id: take,
        block_id: block.id,
        text,
        kind: "auto",
        label: "initial",
        created_at: firstMomentAt,
      });
    });
    // Seed a manual version (and the moments it pinned) for notes that have one.
    for (const v of seed.versions ?? []) {
      const at = now - v.daysAgo * DAY;
      const entries: NoteMomentEntry[] = [];
      for (const block of note.blocks) {
        const take = block.chosen_take;
        const existing = note.moments.filter((m) => m.block_id === block.id).sort((a, b) => a.created_at - b.created_at);
        const latest = existing[existing.length - 1];
        const differs = !latest || latest.text !== block.text;
        let momentId: string;
        if (differs) {
          const m: Moment = {
            id: nextId("mom"),
            take_id: take,
            block_id: block.id,
            text: block.text,
            kind: "auto",
            label: "snapshot",
            created_at: at,
          };
          note.moments.push(m);
          momentId = m.id;
        } else {
          momentId = latest.id;
        }
        entries.push({ block_id: block.id, take_id: take, position: entries.length, moment_id: momentId });
      }
      note.noteMoments.push({
        id: nextId("nmo"),
        kind: "manual",
        label: v.label,
        created_at: at,
        entries,
      });
    }
    // Initial note moment for every note.
    const initialEntries: NoteMomentEntry[] = note.blocks.map((b, i) => ({
      block_id: b.id,
      take_id: b.chosen_take,
      position: i,
      moment_id: note.moments.find((m) => m.block_id === b.id)!.id,
    }));
    note.noteMoments.unshift({
      id: nextId("nmo"),
      kind: "auto",
      label: "initial",
      created_at: created,
      entries: initialEntries,
    });
    if (seed.title === "spec.ma") {
      seedSpecHistory(note, notes, now, nextId);
    }
    notes.push(note);
  }
  return notes;
}

function seedSpecHistory(
  note: DemoNote,
  notes: DemoNote[],
  now: number,
  nextId: (prefix: string) => string,
) {
  const at = (daysAgo: number, hours = 0) => now - daysAgo * DAY - hours * HOUR;
  const texts = note.blocks.map((b) => b.text);
  const T0 = texts[0];
  const T1 = texts[1];
  const T2 = texts[2];
  const T3 = texts[3];
  const T4 = texts[4];
  const T5 = texts[5];
  const T6 = texts[6];
  const T7 = texts[7] ?? "The rail beside each note is its whole history — manual saves in accent, quiet saves folded.";
  const T8 = texts[8] ?? "History is append-only: restore saves now first.";
  const created = at(12);

  const b0_12 = "A specification is a claim about the future written in the present tense.";
  const b0_10 = "A specification is a claim about the future written in the present tense. It has to be checkable.";
  const b0_9 = "A specification is a claim about the future written in the present tense. It has to be checkable by a reader.";
  const b0_4 = "A specification is a claim about the future written in the present tense. It only earns its keep if it can be wrong, and a wrong claim should be cheap to find.";
  const b0_2 = "A specification is a claim about the future written in the present tense. It only earns its keep if it can be wrong: a reader should be able to check it against the thing that gets built.";
  const b1_12 = "Most of what I write in [[Rebuilding the planner]] is really about this: the plan is a [[Permanent streams without a source]] problem wearing a calendar costume.";

  note.moments = [];
  note.noteMoments = [];
  note.lenses = [];
  note.forks = [];

  const mkTake = (id: string, text: string, created_at: number, extra: Partial<DemoTake> = {}): DemoTake => ({
    id,
    label: null,
    status: "active",
    parent_take_id: null,
    fan_position: 0,
    created_at,
    updated_at: created_at,
    text,
    ...extra,
  });

  const defs: { takes: DemoTake[]; defaultTake: string; updatedAt: number }[] = [
    {
      takes: [
        mkTake("tak_spec_0_a", T0, at(1), { fan_position: 0 }),
        mkTake("tak_spec_0_b", "A specification is a claim about the future.", at(3), {
          label: "short take",
          parent_take_id: "tak_spec_0_a",
          fan_position: 1,
        }),
      ],
      defaultTake: "tak_spec_0_a",
      updatedAt: at(1),
    },
    { takes: [mkTake("tak_spec_1_a", T1, at(4))], defaultTake: "tak_spec_1_a", updatedAt: at(4) },
    { takes: [mkTake("tak_spec_2_a", T2, created)], defaultTake: "tak_spec_2_a", updatedAt: at(4) },
    { takes: [mkTake("tak_spec_3_a", T3, created)], defaultTake: "tak_spec_3_a", updatedAt: at(4) },
    { takes: [mkTake("tak_spec_4_a", T4, created)], defaultTake: "tak_spec_4_a", updatedAt: at(4) },
    { takes: [mkTake("tak_spec_5_a", T5, created)], defaultTake: "tak_spec_5_a", updatedAt: at(4) },
    { takes: [mkTake("tak_spec_6_a", T6, created)], defaultTake: "tak_spec_6_a", updatedAt: at(4) },
    { takes: [mkTake("tak_spec_7_a", T7, at(2))], defaultTake: "tak_spec_7_a", updatedAt: at(2) },
    { takes: [mkTake("tak_spec_8_a", T8, at(2))], defaultTake: "tak_spec_8_a", updatedAt: at(2) },
  ];

  note.blocks = defs.map((d, i) => ({
    id: `blk_spec_${i}`,
    text: d.takes[0].text,
    updated_at: d.updatedAt,
    takes: d.takes,
    default_take: d.defaultTake,
    chosen_take: d.defaultTake,
    parent: null,
    order_key: String(i + 1).padStart(6, "0"),
    kind: headingText(d.takes[0].text) ? "heading" : "plain",
    step: null,
  }));

  const addMoment = (
    blockId: string,
    takeId: string,
    text: string,
    kind: "manual" | "auto",
    label: string | null,
    created_at: number,
  ) => {
    const m: Moment = {
      id: nextId("mom"),
      take_id: takeId,
      block_id: blockId,
      text,
      kind,
      label,
      created_at,
    };
    note.moments.push(m);
    return m;
  };

  const m0_12 = addMoment("blk_spec_0", "tak_spec_0_a", b0_12, "auto", "initial", at(12));
  const m0_10 = addMoment("blk_spec_0", "tak_spec_0_a", b0_10, "auto", "imported", at(10));
  addMoment("blk_spec_0", "tak_spec_0_a", b0_9, "auto", "imported", at(9, 5));
  const m0_4 = addMoment("blk_spec_0", "tak_spec_0_a", b0_4, "manual", "tighten the claim", at(4));
  const m0_2 = addMoment("blk_spec_0", "tak_spec_0_a", b0_2, "auto", "imported", at(2));
  addMoment("blk_spec_0", "tak_spec_0_a", T0, "auto", "imported", at(1));
  addMoment("blk_spec_0", "tak_spec_0_b", "A specification is a claim about the future.", "manual", "shortened", at(3));

  const m1_12 = addMoment("blk_spec_1", "tak_spec_1_a", b1_12, "auto", "initial", at(12));
  const m1_4 = addMoment("blk_spec_1", "tak_spec_1_a", T1, "manual", "tighten the claim", at(4));
  const m2_12 = addMoment("blk_spec_2", "tak_spec_2_a", T2, "auto", "initial", created);
  const m3_12 = addMoment("blk_spec_3", "tak_spec_3_a", T3, "auto", "initial", created);
  const m4_12 = addMoment("blk_spec_4", "tak_spec_4_a", T4, "auto", "initial", created);
  const m5_12 = addMoment("blk_spec_5", "tak_spec_5_a", T5, "auto", "initial", created);
  const m6_12 = addMoment("blk_spec_6", "tak_spec_6_a", T6, "auto", "initial", created);
  const m7_2 = addMoment("blk_spec_7", "tak_spec_7_a", T7, "auto", "imported", at(2));
  const m8_2 = addMoment("blk_spec_8", "tak_spec_8_a", T8, "auto", "imported", at(2));

  const entry = (blockId: string, takeId: string, position: number, momentId: string): NoteMomentEntry => ({
    block_id: blockId,
    take_id: takeId,
    position,
    moment_id: momentId,
  });

  const addNoteMoment = (kind: "manual" | "auto", label: string, created_at: number, entries: NoteMomentEntry[]) => {
    const nm: NoteMoment = { id: nextId("nmo"), kind, label, created_at, entries };
    note.noteMoments.push(nm);
    return nm;
  };

  const earlyEntries = (m0: string) => [
    entry("blk_spec_0", "tak_spec_0_a", 0, m0),
    entry("blk_spec_1", "tak_spec_1_a", 1, m1_12.id),
    entry("blk_spec_2", "tak_spec_2_a", 2, m2_12.id),
    entry("blk_spec_3", "tak_spec_3_a", 3, m3_12.id),
    entry("blk_spec_4", "tak_spec_4_a", 4, m4_12.id),
    entry("blk_spec_5", "tak_spec_5_a", 5, m5_12.id),
    entry("blk_spec_6", "tak_spec_6_a", 6, m6_12.id),
  ];

  addNoteMoment("auto", "initial", at(12), earlyEntries(m0_12.id));
  addNoteMoment("auto", "imported", at(10), earlyEntries(m0_10.id));
  addNoteMoment("auto", "imported", at(10) + 5 * 60_000, earlyEntries(m0_10.id));

  addNoteMoment("manual", "tighten the claim", at(4), [
    entry("blk_spec_0", "tak_spec_0_a", 0, m0_4.id),
    entry("blk_spec_1", "tak_spec_1_a", 1, m1_4.id),
    entry("blk_spec_2", "tak_spec_2_a", 2, m2_12.id),
    entry("blk_spec_3", "tak_spec_3_a", 3, m3_12.id),
    entry("blk_spec_4", "tak_spec_4_a", 4, m4_12.id),
    entry("blk_spec_5", "tak_spec_5_a", 5, m5_12.id),
  ]);

  const afterGraphEntries = [
    entry("blk_spec_0", "tak_spec_0_a", 0, m0_2.id),
    entry("blk_spec_1", "tak_spec_1_a", 1, m1_4.id),
    entry("blk_spec_2", "tak_spec_2_a", 2, m2_12.id),
    entry("blk_spec_3", "tak_spec_3_a", 3, m3_12.id),
    entry("blk_spec_4", "tak_spec_4_a", 4, m4_12.id),
    entry("blk_spec_5", "tak_spec_5_a", 5, m5_12.id),
    entry("blk_spec_6", "tak_spec_6_a", 6, m6_12.id),
    entry("blk_spec_7", "tak_spec_7_a", 7, m7_2.id),
    entry("blk_spec_8", "tak_spec_8_a", 8, m8_2.id),
  ];
  const afterGraph = addNoteMoment("manual", "after graph pass", at(1, 6), afterGraphEntries);
  addNoteMoment("auto", "imported", at(1, 5), afterGraphEntries);
  addNoteMoment("auto", "imported", at(1, 4), afterGraphEntries);

  note.lenses.push({
    id: "lens_spec_brief",
    name: "Brief",
    choices: { blk_spec_0: "tak_spec_0_b" },
    created_at: at(2),
  });

  const forkTexts = afterGraphEntries.map((e) => note.moments.find((m) => m.id === e.moment_id)?.text ?? "");
  const forkId = `01DEMOFORK${String(notes.length + 1).padStart(12, "0")}`;
  const forkCreated = at(1, 6) + 60_000;
  const forkBlocks: DemoBlock[] = forkTexts.map((text, i) => {
    const bid = `blk_fork_${i}`;
    const tid = `tak_fork_${i}`;
    return {
      id: bid,
      text,
      updated_at: forkCreated,
      takes: [mkTake(tid, text, forkCreated)],
      default_take: tid,
      chosen_take: tid,
      parent: null,
      order_key: String(i + 1).padStart(6, "0"),
      kind: headingText(text) ? "heading" : "plain",
      step: null,
    };
  });
  const forkMoments: Moment[] = forkBlocks.map((b, i) => ({
    id: nextId("mom"),
    take_id: b.chosen_take,
    block_id: b.id,
    text: b.text,
    kind: "auto",
    label: "initial",
    created_at: forkCreated + i,
  }));
  const forkNote: DemoNote = {
    id: forkId,
    path: "notes/03 ANALYSIS/spec-ma-fork.md",
    title: "spec.ma (fork)",
    note_type: "fleeting",
    tags: ["spec", "mechanics", "fork"],
    aliases: [],
    created_ms: forkCreated,
    updated_ms: forkCreated,
    blocks: forkBlocks,
    moments: forkMoments,
    extra: {},
    noteMoments: [
      {
        id: nextId("nmo"),
        kind: "auto",
        label: "initial",
        created_at: forkCreated,
        entries: forkBlocks.map((b, i) => entry(b.id, b.chosen_take, i, forkMoments[i].id)),
      },
    ],
    lenses: [],
    forks: [],
  };
  notes.push(forkNote);
  note.forks.push({
    id: nextId("frk"),
    note_id: forkId,
    title: forkNote.title,
    from_moment_id: afterGraph.id,
    from_label: "after graph pass",
    created_at: forkCreated,
  });
}

function slugify(title: string): string {
  const s = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s || "untitled";
}

function pathSlug(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? path;
  return base.replace(/\.md$/, "");
}

function demoInferKind(text: string): InferredKind {
  const t = text.trim();
  if (!t) return { kind: "plain", confidence: 0, reason: "empty" };
  if (t.startsWith("# ")) return { kind: "heading", confidence: 0.95, reason: "starts with “#”" };
  if (t.endsWith("?")) return { kind: "question", confidence: 0.92, reason: "ends with “?”" };
  if (t.includes(" : ") || t.includes(" = ") || /\bmeans\b/i.test(t) || /\bis defined as\b/i.test(t))
    return { kind: "definition", confidence: 0.85, reason: "“: / = / means / is defined as”" };
  if (/^[“"]/.test(t)) return { kind: "evidence", confidence: 0.86, reason: "opens with a quote mark" };
  if (
    /^(but|yet|however|vs\.?|not|instead|unlike)\b/i.test(t) ||
    t.includes(", not ") ||
    t.includes(" — it's ") ||
    t.includes(" — it’s ")
  )
    return { kind: "contrast", confidence: 0.8, reason: "starts with a contrast cue" };
  if (/^(maybe|perhaps|possibly|might)\b/i.test(t) || t.includes("~"))
    return { kind: "fleeting", confidence: 0.8, reason: "starts with “maybe / perhaps / possibly / might”" };
  if (t.startsWith("(") && t.endsWith(")")) return { kind: "aside", confidence: 0.86, reason: "parenthetical" };
  if (/^\d+[.)]\s/.test(t) || /^(first|then|next|finally)\b/i.test(t))
    return { kind: "step", confidence: 0.84, reason: "numbered or ordinal step" };
  if (text.startsWith("\t") || t.startsWith(">") || t.startsWith("↳"))
    return { kind: "branch", confidence: 0.8, reason: "indented or branched" };
  if (t.split(/\s+/).length > 5) return { kind: "claim", confidence: 0.65, reason: "a bare declarative sentence" };
  return { kind: "plain", confidence: 0.5, reason: "a short fragment" };
}

export function createDemoBackend(): Backend {
  // W55 — demo-vault stand-in for the local semantic engine (the real one
  // runs in Rust): the states of the Settings pane are simulated so the pane
  // can be exercised in a browser preview.
  let demoInstalled = false;
  let demoEmbedded = 0;
  let demoGeminiCalls = 0;
  let demoGeminiCache = 0;
  let notes = makeVault();
  let counter = 9000;
  const nextId = (prefix: string) => `${prefix}_d${String(counter++).padStart(5, "0")}`;
  const now = () => Date.now();

  let thoughts: Thought[] = loadThoughts();

  // ── boards (edgeless canvas) ────────────────────────────────────────────
  const BOARDS_KEY = "aswattha.demo.boards.v2";

  function seedBoard(): Record<string, BoardFile> {
    const t = now();
    const noteId = (title: string) => notes.find((n) => n.title === title)?.id;
    const items: BoardDoc["items"] = {
      frm_1: { id: "frm_1", kind: "frame", x: 96, y: 70, w: 792, h: 498, z: "A", payload: { label: "Argument map" } },
      crd_1: { id: "crd_1", kind: "note", x: 150, y: 132, w: 290, h: 158, z: "B", payload: { noteId: noteId("spec.ma") ?? "" } },
      crd_2: { id: "crd_2", kind: "note", x: 548, y: 104, w: 290, h: 150, z: "C", payload: { noteId: noteId("Rebuilding the planner") ?? "" } },
      crd_3: { id: "crd_3", kind: "note", x: 536, y: 356, w: 290, h: 146, z: "D", payload: { noteId: noteId("Permanent streams without a source") ?? "" } },
      crd_4: { id: "crd_4", kind: "note", x: 150, y: 396, w: 276, h: 132, z: "E", payload: { noteId: noteId("Why streams die in folders") ?? "" } },
      txt_1: { id: "txt_1", kind: "text", x: 936, y: 236, w: 238, h: 112, z: "F", payload: { text: "Does the spec earn its keep? Check it against the build." } },
      edg_1: { id: "edg_1", kind: "edge", x: 0, y: 0, w: 0, h: 0, z: "G", payload: { from: "crd_1", to: "crd_2", fromSide: "right", toSide: "left", label: "supports", relation: "supports" } },
      edg_2: { id: "edg_2", kind: "edge", x: 0, y: 0, w: 0, h: 0, z: "H", payload: { from: "crd_1", to: "crd_3", fromSide: "right", toSide: "left", label: "expands", relation: "expands" } },
      edg_3: { id: "edg_3", kind: "edge", x: 0, y: 0, w: 0, h: 0, z: "I", payload: { from: "crd_4", to: "crd_1", fromSide: "top", toSide: "bottom", label: "example", relation: "example" } },
    };
    for (const [id, it] of Object.entries(items)) {
      if (it.kind === "note" && !it.payload.noteId) delete items[id];
    }
    const doc: BoardDoc = {
      schema: 1,
      id: "brd_demo_argument",
      title: "Argument map",
      mode: "board",
      created_at_ms: t - 3 * DAY,
      updated_at_ms: t - HOUR,
      items,
    };
    return { [doc.id]: serializeBoard(doc) };
  }

  function saveBoards(next: Record<string, BoardFile>) {
    try {
      localStorage.setItem(BOARDS_KEY, JSON.stringify({ boards: next }));
    } catch {
      /* ignore */
    }
  }

  function loadBoards(): Record<string, BoardFile> {
    try {
      const raw = localStorage.getItem(BOARDS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { boards?: Record<string, BoardFile> };
        if (parsed && parsed.boards && typeof parsed.boards === "object" && Object.keys(parsed.boards).length) {
          return parsed.boards;
        }
      }
    } catch {
      /* storage unavailable — reseed */
    }
    const seeded = seedBoard();
    saveBoards(seeded);
    return seeded;
  }

  let boards: Record<string, BoardFile> = loadBoards();

  function summarizeBoard(file: BoardFile): BoardSummary {
    const doc = deserializeBoard(file);
    let itemCount = 0;
    for (const it of Object.values(doc.items)) if (it.kind !== "meta") itemCount++;
    return {
      id: doc.id,
      title: doc.title,
      mode: doc.mode,
      created_at_ms: doc.created_at_ms,
      updated_at_ms: doc.updated_at_ms,
      item_count: itemCount,
    };
  }

  function loadThoughts(): Thought[] {
    const t = now();
    const seeded: Thought[] = [
      {
        id: "thg_d00001",
        text: "Why does the planner keep breaking at the weekly review? Every time the list gets long I stop trusting the order and start a new one.",
        at: t - 2 * HOUR,
      },
      {
        id: "thg_d00002",
        text: "Maybe a stream should only earn a place in the graph once it argues with something. spec.ma is the only one that does that right now.",
        at: t - 5 * HOUR,
      },
      {
        id: "thg_d00003",
        text: "The friction is the feature: if it asks for a title, I close the app. Keep the bar on Home.",
        at: t - 26 * HOUR,
      },
    ];
    try {
      const raw = localStorage.getItem(THOUGHTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Thought[];
        if (Array.isArray(parsed) && parsed.length) return parsed;
      }
    } catch {
      /* storage unavailable — keep the seed */
    }
    saveThoughts(seeded);
    return seeded;
  }

  function saveThoughts(list: Thought[]) {
    try {
      localStorage.setItem(THOUGHTS_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
  }

  function loadDrafts(): FlowDraft[] {
    try {
      const raw = localStorage.getItem(DRAFTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as FlowDraft[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      /* ignore */
    }
    const seeded: FlowDraft[] = [
      {
        id: "dft_seed01",
        template_id: "literature",
        title: "Integration as accumulation — NCERT",
        step: 1,
        answers: {
          source: "NCERT Calculus Ch. 7",
          gloss: "An integral adds up thin slices to get a running total.",
        },
        created_at: now() - 3 * HOUR,
        updated_at: now() - 25 * 60_000,
      },
    ];
    saveDrafts(seeded);
    return seeded;
  }

  function saveDrafts(list: FlowDraft[]) {
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
  }

  function noteByTitle(title: string): DemoNote | undefined {
    return notes.find((n) => n.title === title);
  }

  function loadPractice(): PracticeStore {
    try {
      const raw = localStorage.getItem(PRACTICE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PracticeStore;
        if (parsed && Array.isArray(parsed.attempts)) return parsed;
      }
    } catch {
      /* ignore */
    }
    const t = now();
    const chain = noteByTitle("Chain rule, geometrically");
    const integration = noteByTitle("Integration as accumulation");
    const byParts = noteByTitle("By parts without the table");
    const planner = noteByTitle("Rebuilding the planner");
    const spec = noteByTitle("spec.ma");
    const seeded: PracticeStore = {
      version: 1,
      highlights: integration
        ? [
            {
              id: "hlt_seed01",
              note_id: integration.id,
              note_title: integration.title,
              quote: "An integral is a running total of tiny contributions.",
              created_at: t - 2 * DAY,
            },
          ]
        : [],
      attempts: [
        ...(chain
          ? [
              {
                id: "att_seed01",
                kind: "claim_return",
                note_id: chain.id,
                note_title: chain.title,
                prompt: "Return the claim: The chain rule is just rates multiplying.",
                answer: "If y changes three times as fast as u and u twice as fast as x, y changes six times as fast as x.",
                grade: "confirmed",
                confidence: 4,
                created_at: t - 3 * DAY,
              } satisfies Attempt,
            ]
          : []),
        ...(integration
          ? [
              {
                id: "att_seed02",
                kind: "blind_recall",
                note_id: integration.id,
                note_title: integration.title,
                grade: "partial",
                coverage: 0.62,
                confidence: 3,
                answer: "An integral is the area under a curve.",
                created_at: t - DAY,
              } satisfies Attempt,
            ]
          : []),
        ...(byParts
          ? [
              {
                id: "att_seed03",
                kind: "which_arrow",
                note_id: byParts.id,
                note_title: byParts.title,
                arrow: "anchor",
                answer: "I could not picture the product rule behind it.",
                created_at: t - 12 * HOUR,
              } satisfies Attempt,
            ]
          : []),
      ],
      judgements: [
        ...(planner && spec
          ? [
              {
                id: "jdg_seed01",
                kind: "connect",
                target: planner.id,
                proposal: "Connect “Rebuilding the planner” to “spec.ma” (contrasts)",
                verdict: "accepted",
                created_at: t - 2 * DAY,
              } satisfies Judgement,
            ]
          : []),
      ],
      dismissed_collisions: [],
    };
    savePractice(seeded);
    return seeded;
  }

  function savePractice(store: PracticeStore) {
    try {
      localStorage.setItem(PRACTICE_KEY, JSON.stringify(store));
    } catch {
      /* ignore */
    }
  }

  let drafts: FlowDraft[] = loadDrafts();
  let practice: PracticeStore = loadPractice();

  function findNote(query: string): DemoNote {
    const q = query.trim().toLowerCase();
    const found =
      notes.find((n) => n.id === query) ??
      notes.find((n) => n.id.toLowerCase() === q) ??
      notes.find((n) => n.title.toLowerCase() === q) ??
      notes.find((n) => n.aliases.some((a) => a.toLowerCase() === q)) ??
      notes.find((n) => n.path.toLowerCase() === q) ??
      notes.find((n) => pathSlug(n.path).toLowerCase() === q) ??
      notes.find((n) => n.title.toLowerCase().includes(q));
    if (!found) throw new Error(`note not found: ${query}`);
    return found;
  }

  function resolveTarget(target: string): DemoNote | undefined {
    const t = target.trim().toLowerCase();
    if (!t) return undefined;
    return (
      notes.find((n) => n.id === target) ??
      notes.find((n) => n.title.toLowerCase() === t) ??
      notes.find((n) => n.aliases.some((a) => a.toLowerCase() === t)) ??
      notes.find((n) => n.path.toLowerCase() === t || n.path.toLowerCase() === `notes/${t}.md`) ??
      notes.find((n) => pathSlug(n.path).toLowerCase() === t)
    );
  }

  function bodyOf(note: DemoNote): string {
    return renderNoteBody(note);
  }

  function inlineTagsOf(note: DemoNote): string[] {
    return extractInlineTags(bodyOf(note));
  }

  function effectiveTagsOf(note: DemoNote): string[] {
    return normalizeTags([...note.tags, ...inlineTagsOf(note)]);
  }

  function summaryOf(note: DemoNote): NoteSummary {
    return {
      id: note.id,
      path: note.path,
      title: note.title,
      note_type: note.note_type,
      tags: note.tags,
      aliases: note.aliases,
      created: new Date(note.created_ms).toISOString(),
      updated: new Date(note.updated_ms).toISOString(),
      updated_ms: note.updated_ms,
      block_count: note.blocks.length,
    };
  }

  function setChosen(block: DemoBlock, takeId: string) {
    const t = block.takes.find((x) => x.id === takeId);
    if (!t) return;
    block.chosen_take = takeId;
    block.text = t.text;
  }

  function setTakeText(block: DemoBlock, takeId: string, text: string, at: number) {
    const t = block.takes.find((x) => x.id === takeId);
    if (!t) return;
    t.text = text;
    t.updated_at = at;
    if (block.chosen_take === takeId) block.text = text;
  }

  function momentsOf(note: DemoNote, blockId: string): Moment[] {
    return note.moments.filter((m) => m.block_id === blockId).sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  }

  function takeMomentsOf(note: DemoNote, takeId: string): Moment[] {
    return note.moments.filter((m) => m.take_id === takeId).sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  }

  function mkTake(id: string, text: string, created_at: number, extra: Partial<DemoTake> = {}): DemoTake {
    return {
      id,
      label: null,
      status: "active",
      parent_take_id: null,
      fan_position: 0,
      created_at,
      updated_at: created_at,
      text,
      ...extra,
    };
  }

  function blockView(note: DemoNote, block: DemoBlock): BlockView {
    const moments = momentsOf(note, block.id);
    return {
      id: block.id,
      position: note.blocks.indexOf(block),
      take_id: block.chosen_take,
      text: block.text,
      takes: block.takes.map((t) => ({
        id: t.id,
        label: t.label,
        status: t.status,
        chosen: t.id === block.chosen_take,
        text: t.text,
        moment_count: note.moments.filter((m) => m.take_id === t.id).length,
        updated_at: t.updated_at,
      })),
      moment_count: moments.length,
      updated_at: block.updated_at,
      links: [],
    };
  }

  function captureNoteMoment(note: DemoNote, kind: "manual" | "auto", label: string | null, at: number): NoteMoment {
    const entries: NoteMomentEntry[] = [];
    for (const block of note.blocks) {
      const take = block.takes.find((t) => t.id === block.chosen_take) ?? block.takes[0];
      if (!take) continue;
      const latest = takeMomentsOf(note, take.id).slice(-1)[0];
      let momentId: string;
      if (!latest || latest.text !== take.text) {
        const m: Moment = {
          id: nextId("mom"),
          take_id: take.id,
          block_id: block.id,
          text: take.text,
          kind: "auto",
          label: "snapshot",
          created_at: at,
        };
        note.moments.push(m);
        momentId = m.id;
      } else {
        momentId = latest.id;
      }
      entries.push({ block_id: block.id, take_id: take.id, position: entries.length, moment_id: momentId });
    }
    const nm: NoteMoment = {
      id: nextId("nmo"),
      kind,
      label: label?.trim() || null,
      created_at: at,
      entries,
    };
    note.noteMoments.push(nm);
    return nm;
  }

  function linkInfo(note: DemoNote): { links: LinkRef[]; backlinks: Backlink[] } {
    const body = bodyOf(note);
    const links: LinkRef[] = [];
    const seen = new Set<string>();
    for (const wl of extractWikilinks(body)) {
      const target = resolveTarget(wl.target);
      if (target && target.id === note.id) continue;
      const key = wl.target;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ to_id: target?.id ?? null, target: wl.target, kind: "link", count: 1 });
    }
    const backlinks: Backlink[] = [];
    for (const other of notes) {
      if (other.id === note.id) continue;
      const hit = extractWikilinks(bodyOf(other)).find((wl) => {
        const t = resolveTarget(wl.target);
        return t?.id === note.id;
      });
      if (hit) {
        backlinks.push({ from_id: other.id, from_title: other.title, from_path: other.path, kind: "link", count: 1 });
      }
    }
    return { links, backlinks };
  }

  function noteView(note: DemoNote): NoteView {
    const byId = new Map(note.blocks.map((b) => [b.id, b]));
    const depthOf = (id: string): number => {
      let d = 0;
      let cur = byId.get(id)?.parent ?? null;
      const seen = new Set<string>([id]);
      while (cur && byId.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        d++;
        cur = byId.get(cur)?.parent ?? null;
      }
      return d;
    };
    return {
      ...summaryOf(note),
      blocks: note.blocks.map((b, i) => {
        const moments = momentsOf(note, b.id);
        return {
          id: b.id,
          position: i,
          take_id: b.chosen_take,
          text: b.text,
          takes: b.takes.map((t) => ({
            id: t.id,
            label: t.label,
            status: t.status,
            chosen: t.id === b.chosen_take,
            text: t.text,
            moment_count: note.moments.filter((m) => m.take_id === t.id).length,
            updated_at: t.updated_at,
          })),
          moment_count: moments.length,
          updated_at: b.updated_at,
          parent: b.parent ?? null,
          depth: depthOf(b.id),
          order_key: b.order_key ?? "",
          kind: b.kind ?? "plain",
          step: b.step ?? null,
          source_refs: b.source_refs ?? [],
        };
      }),
      edges: [],
      extra: { ...(note.extra ?? {}) },
      embeds: [],
      inline_tags: inlineTagsOf(note),
    };
  }

  function readNote(id: string): NoteRead {
    const note = findNote(id);
    const { links, backlinks } = linkInfo(note);
    const view = noteView(note);
    view.embeds = thought.embedsSync(note.id);
    return { note: view, markdown: bodyOf(note), backlinks, links };
  }

  function rawGraph(): Graph {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const unresolved: Graph["unresolved"] = [];
    const outCount = new Map<string, number>();
    const inCount = new Map<string, number>();
    const addEdge = (from: string, to: string, kind: string) => {
      if (from === to) return;
      const existing = edges.find((e) => e.from === from && e.to === to && e.kind === kind);
      if (existing) existing.count += 1;
      else edges.push({ from, to, kind, count: 1 });
      outCount.set(from, (outCount.get(from) ?? 0) + 1);
      inCount.set(to, (inCount.get(to) ?? 0) + 1);
    };
    for (const note of notes) {
      for (const wl of extractWikilinks(bodyOf(note))) {
        const target = resolveTarget(wl.target);
        if (!target) {
          unresolved.push({ from: note.id, target: wl.target, kind: "link", count: 1 });
          continue;
        }
        addEdge(note.id, target.id, "link");
      }
      for (const rel of relationsFromExtra(note.extra)) {
        const target = resolveTarget(rel.target);
        if (target) addEdge(note.id, target.id, rel.kind);
      }
    }
    for (const note of notes) {
      nodes.push({
        id: note.id,
        title: note.title,
        path: note.path,
        tags: effectiveTagsOf(note),
        aliases: note.aliases,
        updated_ms: note.updated_ms,
        link_count: outCount.get(note.id) ?? 0,
        backlink_count: inCount.get(note.id) ?? 0,
      });
    }
    return { nodes, edges, unresolved };
  }

  // ── concepts (W68) ──────────────────────────────────────────────────────
  let concepts: Concept[] = [];
  let conceptDismissed: string[][] = [];
  let conceptBooted = false;

  function conceptGraph(): ConceptGraph {
    const g = rawGraph();
    const terms = new Map<string, string[]>();
    for (const n of notes) terms.set(n.id, contentTerms(n.title + " " + bodyOf(n)));
    return buildConceptGraph(
      g.nodes.map((n) => ({ id: n.id, title: n.title, path: n.path, tags: n.tags, terms: terms.get(n.id) ?? [] })),
      g.edges,
    );
  }

  const conceptSummary = (n: number, score: DetectScore) =>
    score.internal_relations + score.internal_echoes > 0
      ? `${n} notes held together by ${score.internal_relations} relation${score.internal_relations === 1 ? "" : "s"} and ${score.internal_echoes} close echo${score.internal_echoes === 1 ? "" : "es"}.`
      : `${n} notes that sit close together.`;

  function nextConceptColour(): string {
    const used = new Set(concepts.map((c) => c.color));
    return CONCEPT_PALETTE.find((p) => !used.has(p.id))?.id ?? CONCEPT_PALETTE[concepts.length % CONCEPT_PALETTE.length].id;
  }

  function jaccardOf(a: string[], b: string[]): number {
    if (a.length === 0 && b.length === 0) return 0;
    const sa = new Set(a);
    const sb = new Set(b);
    let inter = 0;
    for (const x of sa) if (sb.has(x)) inter += 1;
    const union = new Set([...sa, ...sb]).size;
    return union === 0 ? 0 : inter / union;
  }

  function overlapOf(a: string[], b: string[]): number {
    const big = Math.max(a.length, b.length);
    if (big === 0) return 0;
    const sb = new Set(b);
    let inter = 0;
    for (const x of a) if (sb.has(x)) inter += 1;
    return inter / big;
  }

  function buildConcept(
    cg: ConceptGraph,
    memberIds: string[],
    opts: { name?: string | null; origin?: string; score?: DetectScore; color?: string } = {},
  ): Concept {
    const members = [...new Set(memberIds)].sort();
    const idx = members.map((id) => cg.index.get(id)).filter((i): i is number => i !== undefined);
    const taken = new Set(concepts.map((c) => c.name.toLowerCase()));
    const score = opts.score ?? membersScore(cg, members);
    const typed = opts.name?.trim() ?? "";
    return {
      id: nextId("cn"),
      name: typed || suggestConceptName(cg, idx, taken),
      summary: conceptSummary(members.length, score),
      members,
      color: opts.color ?? nextConceptColour(),
      created_ms: now(),
      updated_ms: now(),
      name_edited: Boolean(typed),
      color_edited: false,
      origin: opts.origin ?? "detected",
      manual: (opts.origin ?? "detected") !== "detected",
      score,
    };
  }

  function ensureDemoConcepts() {
    if (conceptBooted) return;
    conceptBooted = true;
    const cg = conceptGraph();
    const clusters = detectClusters(cg);
    let adopted = 0;
    for (const c of clusters) {
      if (adopted >= 2) break;
      // The demo vault shows the branch form even when a cluster is only
      // moderately integrated; the real vault keeps the strict auto bar.
      if (!autoAdopts(c) && adopted >= 0 && clusters.length > 2 && c !== clusters[0]) continue;
      const members = [...c.members].sort();
      if (concepts.some((x) => overlapOf(x.members, members) >= 0.5)) continue;
      concepts.push(buildConcept(cg, members, { origin: "detected", score: c.score }));
      adopted += 1;
    }
    if (concepts.length === 0) {
      // Demo vault: when no dense cluster qualifies, group by a shared tag so
      // the branch form is still exercised in the browser preview.
      const byTag = new Map<string, string[]>();
      for (const n of notes) {
        for (const t of new Set(effectiveTagsOf(n).map((x) => x.toLowerCase()))) {
          byTag.set(t, [...(byTag.get(t) ?? []), n.id]);
        }
      }
      const groups = [...byTag.entries()]
        .filter(([, ids]) => ids.length >= 3)
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
        .slice(0, 2);
      for (const [, ids] of groups) {
        concepts.push(buildConcept(cg, ids, { origin: "detected" }));
      }
    }
    if (concepts.length === 0 && notes.length >= 3) {
      const g = rawGraph();
      const top = [...g.nodes]
        .sort(
          (a, b) =>
            b.link_count + b.backlink_count - (a.link_count + a.backlink_count) || a.title.localeCompare(b.title),
        )
        .slice(0, 3)
        .map((n) => n.id);
      if (top.length >= 2) concepts.push(buildConcept(cg, top, { origin: "promoted", name: "Core ideas" }));
    }
  }

  function conceptBranches() {
    ensureDemoConcepts();
    return concepts
      .filter((c) => c.members.length >= 2)
      .map((c) => ({
        id: c.id,
        name: c.name,
        color: c.color,
        summary: c.summary,
        members: c.members,
        integration: c.score.integration,
        distinctness: c.score.distinctness,
      }));
  }

  function suggestionsFromGraph(): ConceptSuggestion[] {
    ensureDemoConcepts();
    const cg = conceptGraph();
    const clusters = detectClusters(cg);
    const taken = new Set(concepts.map((c) => c.name.toLowerCase()));
    const out: ConceptSuggestion[] = [];
    for (const c of clusters) {
      const members = [...c.members].sort();
      if (concepts.some((x) => overlapOf(x.members, members) >= 0.5)) continue;
      if (conceptDismissed.some((d) => jaccardOf(d, members) >= 0.6)) continue;
      const idx = members.map((id) => cg.index.get(id)).filter((i): i is number => i !== undefined);
      const name = suggestConceptName(cg, idx, taken);
      taken.add(name.toLowerCase());
      out.push({ members, name, summary: conceptSummary(members.length, c.score), color: nextConceptColour(), score: c.score });
      if (out.length >= 12) break;
    }
    if (out.length === 0) {
      // Demo vault fallback: the next unclaimed tag group reads as a suggestion.
      const cg = conceptGraph();
      const byTag = new Map<string, string[]>();
      for (const n of notes) {
        for (const t of new Set(effectiveTagsOf(n).map((x) => x.toLowerCase()))) {
          byTag.set(t, [...(byTag.get(t) ?? []), n.id]);
        }
      }
      const groups = [...byTag.entries()]
        .filter(([, ids]) => ids.length >= 3)
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
      for (const [, ids] of groups) {
        const members = [...ids].sort();
        if (concepts.some((x) => overlapOf(x.members, members) >= 0.5)) continue;
        if (conceptDismissed.some((d) => jaccardOf(d, members) >= 0.6)) continue;
        const idx = members.map((id) => cg.index.get(id)).filter((i): i is number => i !== undefined);
        const score = membersScore(cg, members);
        out.push({
          members,
          name: suggestConceptName(cg, idx, taken),
          summary: conceptSummary(members.length, score),
          color: nextConceptColour(),
          score,
        });
        if (out.length >= 3) break;
      }
    }
    return out;
  }

  function findConcept(query: string): Concept | undefined {
    ensureDemoConcepts();
    const q = query.trim().toLowerCase();
    return (
      concepts.find((c) => c.id.toLowerCase() === q || c.id.toLowerCase().startsWith(q)) ??
      concepts.find((c) => c.name.toLowerCase() === q) ??
      concepts.find((c) => c.name.toLowerCase().includes(q))
    );
  }

  function graph(): Graph {
    const g = rawGraph();
    return { ...g, concepts: conceptBranches() };
  }

  // ── folders (real directories in the vault; demo keeps an explicit set) ──
  const RESERVED_FOLDER_NAMES = new Set(["attachments", "assets", "sources"]);
  const explicitFolders = new Set<string>();

  function isReservedFolderName(name: string): boolean {
    return !name || name.startsWith(".") || RESERVED_FOLDER_NAMES.has(name.toLowerCase());
  }

  function validateFolderName(input: string): string {
    const name = input.trim();
    if (!name || name === "." || name === "..") throw new Error("folder name cannot be empty");
    if (name.includes("/") || name.includes("\\") || name.includes("\0")) {
      throw new Error(`folder name cannot contain slashes: ${name}`);
    }
    if (name.startsWith(".")) throw new Error(`folder name cannot start with '.': ${name}`);
    if (RESERVED_FOLDER_NAMES.has(name.toLowerCase())) throw new Error(`reserved folder name: ${name}`);
    return name;
  }

  function normalizeFolderPath(input: string): string {
    const raw = input.trim().replace(/\\/g, "/");
    if (!raw) throw new Error("folder path cannot be empty");
    if (raw.startsWith("/")) throw new Error(`folder path must be relative: ${input}`);
    let trimmed = raw.replace(/\/+$/, "");
    if (trimmed.startsWith("./")) trimmed = trimmed.slice(2);
    if (trimmed === "notes") trimmed = "";
    else if (trimmed.startsWith("notes/")) trimmed = trimmed.slice("notes/".length);
    if (!trimmed) throw new Error("folder path cannot be empty");
    return trimmed
      .split("/")
      .map((seg) => validateFolderName(seg))
      .join("/");
  }

  function derivedFolders(): Set<string> {
    const set = new Set<string>();
    const add = (folder: string) => {
      if (!folder) return;
      let acc = "";
      for (const part of folder.split("/")) {
        if (!part) continue;
        acc = acc ? `${acc}/${part}` : part;
        set.add(acc);
      }
    };
    for (const n of notes) {
      const norm = n.path.replace(/\\/g, "/").replace(/^notes\//, "");
      const idx = norm.lastIndexOf("/");
      if (idx !== -1) add(norm.slice(0, idx));
    }
    for (const f of explicitFolders) add(f);
    return set;
  }

  function listFolders(): string[] {
    return [...derivedFolders()]
      .filter((f) => f.split("/").every((seg) => !isReservedFolderName(seg)))
      .sort();
  }

  function tree(): VaultTree {
    return {
      notes: notes.map(summaryOf).sort((a, b) => b.updated_ms - a.updated_ms),
      folders: listFolders(),
    };
  }

  function createFolder(relPath: string): VaultTree {
    const folder = normalizeFolderPath(relPath);
    explicitFolders.add(folder);
    return tree();
  }

  function rewriteLinkText(text: string, map: (target: string) => string | null): string {
    const links = extractWikilinks(text);
    if (!links.length) return text;
    let out = text;
    for (let i = links.length - 1; i >= 0; i--) {
      const l = links[i];
      const next = map(l.target);
      if (!next || next === l.target) continue;
      let inner = next;
      if (l.heading) inner += `#${l.heading}`;
      if (l.label) inner += `|${l.label}`;
      out = out.slice(0, l.start) + `${l.embed ? "!" : ""}[[${inner}]]` + out.slice(l.end);
    }
    return out;
  }

  function rewriteLinksAcrossNotes(map: (target: string) => string | null): void {
    const t = now();
    for (const n of notes) {
      let touched = false;
      for (const b of n.blocks) {
        let changed = false;
        for (const take of b.takes) {
          const next = rewriteLinkText(take.text, map);
          if (next !== take.text) {
            take.text = next;
            take.updated_at = t;
            changed = true;
          }
        }
        if (changed) {
          const chosen = b.takes.find((x) => x.id === b.chosen_take);
          if (chosen) b.text = chosen.text;
          b.updated_at = t;
          touched = true;
        }
      }
      if (touched) n.updated_ms = t;
    }
  }

  function renameFolder(path: string, newName: string): VaultTree {
    const folder = normalizeFolderPath(path);
    const name = validateFolderName(newName);
    const existing = derivedFolders();
    if (!existing.has(folder)) throw new Error(`folder not found: ${folder}`);
    const parent = folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "";
    const nextFolder = parent ? `${parent}/${name}` : name;
    if (nextFolder === folder) return tree();
    if (existing.has(nextFolder)) throw new Error(`folder already exists: ${nextFolder}`);
    const prefix = `notes/${folder}/`;
    const t = now();
    const moved: Array<[string, string]> = [];
    for (const n of notes) {
      if (!n.path.startsWith(prefix)) continue;
      const oldPath = n.path;
      const newPath = `notes/${nextFolder}/${n.path.slice(prefix.length)}`;
      n.path = newPath;
      n.updated_ms = t;
      moved.push([oldPath, newPath]);
    }
    for (const f of [...explicitFolders]) {
      if (f === folder) {
        explicitFolders.delete(f);
        explicitFolders.add(nextFolder);
      } else if (f.startsWith(`${folder}/`)) {
        explicitFolders.delete(f);
        explicitFolders.add(`${nextFolder}/${f.slice(folder.length + 1)}`);
      }
    }
    explicitFolders.add(nextFolder);
    const map = new Map<string, string>();
    for (const [oldPath, newPath] of moved) {
      const oldNoExt = oldPath.replace(/\.md$/, "");
      const newNoExt = newPath.replace(/\.md$/, "");
      const oldRel = oldNoExt.replace(/^notes\//, "");
      const newRel = newNoExt.replace(/^notes\//, "");
      for (const [o, next] of [
        [oldPath, newPath],
        [oldNoExt, newNoExt],
        [`${oldRel}.md`, `${newRel}.md`],
        [oldRel, newRel],
      ]) {
        if (o.includes("/")) map.set(o.toLowerCase(), next);
      }
    }
    if (map.size) rewriteLinksAcrossNotes((target) => map.get(target.trim().toLowerCase()) ?? null);
    return tree();
  }

  function titleSlug(title: string): string {
    const s = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80)
      .replace(/^-+|-+$/g, "");
    return s || "note";
  }

  function uniquePath(folder: string | null | undefined, title: string): string {
    const clean = (folder ?? "")
      .replace(/\\/g, "/")
      .split("/")
      .map((s) => s.trim())
      .filter((s) => s && s !== "." && s !== "..")
      .join("/");
    const slug = slugify(title || "untitled");
    let candidate = clean ? `notes/${clean}/${slug}.md` : `notes/${slug}.md`;
    let n = 2;
    while (notes.some((x) => x.path === candidate)) {
      candidate = clean ? `notes/${clean}/${slug}-${n}.md` : `notes/${slug}-${n}.md`;
      n++;
    }
    return candidate;
  }

  function createNote(input: NewNoteInput & { source_refs?: SourceRef[] }): NoteSummary {
    const t = now();
    const title = (input.title || "").trim() || "Untitled";
    const id = `01DEMO${String(notes.length + 1).padStart(14, "0")}${String(counter++).slice(-6)}`;
    const note: DemoNote = {
      id,
      path: uniquePath(input.folder, title),
      title,
      note_type: input.note_type ?? null,
      tags: input.tags ?? [],
      aliases: [],
      created_ms: t,
      updated_ms: t,
      blocks: [],
      moments: [],
      noteMoments: [],
      extra: { ...(input.extra ?? {}) },
      lenses: [],
      forks: [],
    };
    note.blocks = blocksFromOutline(parseOutline(input.body ?? ""), nextId, t);
    if (input.source_refs?.length && note.blocks.length) {
      note.blocks[0].source_refs = input.source_refs.map((r) => ({ ...r }));
    }
    for (const block of note.blocks) {
      note.moments.push({ id: nextId("mom"), take_id: block.chosen_take, block_id: block.id, text: block.text, kind: "auto", label: "initial", created_at: t });
    }
    note.noteMoments.push({
      id: nextId("nmo"),
      kind: "auto",
      label: "initial",
      created_at: t,
      entries: note.blocks.map((b, i) => ({
        block_id: b.id,
        take_id: b.chosen_take,
        position: i,
        moment_id: takeMomentsOf(note, b.chosen_take)[0].id,
      })),
    });
    notes = [note, ...notes];
    return summaryOf(note);
  }

  function writeNote(id: string, body: string): NoteWriteResult {
    const note = findNote(id);
    const t = now();
    const before = bodyOf(note);
    const { added, updated, removed, momentsAdded } = alignNoteToOutline(note, parseOutline(body), nextId, t);
    const changed = added + updated + removed > 0;
    if (changed) note.updated_ms = t;
    const after = bodyOf(note);
    return {
      note: summaryOf(note),
      markdown: after,
      outcome: {
        note_id: note.id,
        path: note.path,
        title: note.title,
        status: before === after ? "noop" : "updated",
        blocks_added: added,
        blocks_updated: updated,
        blocks_removed: removed,
        moments_added: momentsAdded,
      },
    };
  }

  function renameNote(id: string, title: string): NoteSummary {
    const note = findNote(id);
    const next = title.trim();
    if (!next) throw new Error("title cannot be empty");
    if (next.includes("\n") || next.includes("\r")) throw new Error("title cannot contain newlines");
    if (next === note.title) return summaryOf(note);
    const oldTitle = note.title;
    const oldPath = note.path;
    const folder = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "notes";
    const slug = titleSlug(next);
    let candidate = `${folder}/${slug}.md`;
    let n = 2;
    while (candidate !== oldPath && notes.some((x) => x.id !== note.id && x.path === candidate)) {
      candidate = `${folder}/${slug}-${n}.md`;
      n++;
    }
    if (!note.aliases.includes(oldTitle)) note.aliases.push(oldTitle);
    note.title = next;
    note.path = candidate;
    note.updated_ms = now();
    const oldSlug = pathSlug(oldPath);
    const newSlug = pathSlug(candidate);
    const oldNoExt = oldPath.replace(/\.md$/, "");
    const newNoExt = candidate.replace(/\.md$/, "");
    const oldRel = oldNoExt.replace(/^notes\//, "");
    const newRel = newNoExt.replace(/^notes\//, "");
    const oldTitleKey = oldTitle.trim().toLowerCase();
    const map = new Map<string, string>([[oldTitleKey, next]]);
    if (oldSlug.toLowerCase() !== oldTitleKey) map.set(oldSlug.toLowerCase(), newSlug);
    for (const [o, v] of [
      [oldPath, candidate],
      [oldNoExt, newNoExt],
      [`${oldRel}.md`, `${newRel}.md`],
      [oldRel, newRel],
    ]) {
      const key = o.toLowerCase();
      if (!map.has(key)) map.set(key, v);
    }
    rewriteLinksAcrossNotes((target) => map.get(target.trim().toLowerCase()) ?? null);
    return summaryOf(note);
  }

  function moveNote(id: string, path: string): NoteSummary {
    const note = findNote(id);
    const next = path.trim();
    if (!next || next === note.path) return summaryOf(note);
    if (notes.some((n) => n.id !== note.id && n.path === next)) {
      throw new Error(`note path already in use: ${next}`);
    }
    note.path = next;
    note.updated_ms = now();
    return summaryOf(note);
  }

  function setNoteTags(id: string, tags: string[]): NoteSummary {
    const note = findNote(id);
    const next = normalizeTags(tags);
    if (JSON.stringify(next) !== JSON.stringify(note.tags)) {
      note.tags = next;
      note.updated_ms = now();
    }
    return summaryOf(note);
  }

  function tagCounts(): TagCount[] {
    return collectTagCounts(notes.map((n) => ({ tags: n.tags, inlineTags: inlineTagsOf(n) })));
  }

  function renameTag(from: string, to: string): TagRenameResult {
    const oldTag = normalizeTag(from);
    const newTag = normalizeTag(to);
    if (!oldTag) throw new Error(`invalid tag name: ${from}`);
    if (!newTag) throw new Error("tag name cannot be empty");
    if (oldTag === newTag) return { from: oldTag, to: newTag, notes_changed: 0, note_ids: [] };
    const t = now();
    const changed: string[] = [];
    for (const note of notes) {
      let touched = false;
      const nextFm = normalizeTags(
        note.tags.map((raw) => (normalizeTag(raw) === oldTag ? newTag : normalizeTag(raw) ?? raw.trim().toLowerCase())),
      );
      if (JSON.stringify(nextFm) !== JSON.stringify(note.tags)) {
        note.tags = nextFm;
        touched = true;
      }
      for (const block of note.blocks) {
        const next = rewriteTagInText(block.text, oldTag, newTag);
        if (next !== block.text) {
          setTakeText(block, block.chosen_take, next, t);
          block.updated_at = t;
          touched = true;
        }
      }
      if (touched) {
        note.updated_ms = t;
        changed.push(note.id);
      }
    }
    return { from: oldTag, to: newTag, notes_changed: changed.length, note_ids: changed };
  }

  function deleteTag(tag: string): TagDeleteResult {
    const target = normalizeTag(tag);
    if (!target) throw new Error(`invalid tag name: ${tag}`);
    const t = now();
    const changed: string[] = [];
    for (const note of notes) {
      let touched = false;
      const nextFm = normalizeTags(
        note.tags
          .map((raw) => normalizeTag(raw) ?? raw.trim().toLowerCase())
          .filter((x) => x !== target),
      );
      if (JSON.stringify(nextFm) !== JSON.stringify(note.tags)) {
        note.tags = nextFm;
        touched = true;
      }
      for (const block of note.blocks) {
        const next = rewriteTagInText(block.text, target, null);
        if (next !== block.text) {
          setTakeText(block, block.chosen_take, next, t);
          block.updated_at = t;
          touched = true;
        }
      }
      if (touched) {
        note.updated_ms = t;
        changed.push(note.id);
      }
    }
    return { tag: target, notes_changed: changed.length, note_ids: changed };
  }

  function history(id: string): HistoryView {
    const note = findNote(id);
    return {
      note_id: note.id,
      blocks: note.blocks.map((b, i) => ({
        block_id: b.id,
        position: i,
        chosen_take_id: b.chosen_take,
        takes: b.takes.map((t) => ({
          take_id: t.id,
          label: t.label,
          chosen: t.id === b.chosen_take,
          moments: takeMomentsOf(note, t.id).slice().reverse(),
        })),
      })),
      note_moments: note.noteMoments.slice().sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id)),
    };
  }

  function versionSave(id: string, label?: string): NoteMoment {
    const note = findNote(id);
    const t = now();
    const nm = captureNoteMoment(note, "manual", label ?? null, t);
    note.updated_ms = t;
    return nm;
  }

  function restoreMoment(id: string, blockId: string, momentId: string): NoteRead {
    const note = findNote(id);
    const block = note.blocks.find((b) => b.id === blockId);
    const moment = note.moments.find((m) => m.id === momentId);
    if (!block || !moment) throw new Error("moment not found");
    const take = block.takes.find((t) => t.id === moment.take_id);
    if (!take) throw new Error("take not found");
    const t = now();
    if (take.text !== moment.text) {
      note.moments.push({ id: nextId("mom"), take_id: take.id, block_id: block.id, text: take.text, kind: "auto", label: "before restore", created_at: t });
      setTakeText(block, take.id, moment.text, t);
      block.updated_at = t;
      note.updated_ms = t;
    }
    setChosen(block, take.id);
    return readNote(id);
  }

  function restoreVersion(id: string, versionId: string): NoteRead {
    const note = findNote(id);
    const nm = note.noteMoments.find((m) => m.id === versionId);
    if (!nm) throw new Error("version not found");
    const t = now();
    captureNoteMoment(note, "auto", "before restore", t);
    const restoredBlocks: DemoBlock[] = [];
    for (const entry of [...nm.entries].sort((a, b) => a.position - b.position)) {
      const moment = note.moments.find((m) => m.id === entry.moment_id);
      if (!moment) throw new Error("moment not found");
      let block = note.blocks.find((b) => b.id === entry.block_id);
      if (!block) {
        const takeId = entry.take_id;
        block = {
          id: entry.block_id,
          text: moment.text,
          updated_at: t,
          takes: [mkTake(takeId, moment.text, t)],
          default_take: takeId,
          chosen_take: takeId,
          parent: null,
          order_key: String(entry.position + 1).padStart(6, "0"),
          kind: headingText(moment.text) ? "heading" : "plain",
          step: null,
        };
        note.moments.push({ id: nextId("mom"), take_id: takeId, block_id: block.id, text: moment.text, kind: "auto", label: "restored", created_at: t });
      } else {
        let take = block.takes.find((x) => x.id === entry.take_id);
        if (!take) {
          take = mkTake(entry.take_id, moment.text, t, { fan_position: block.takes.length });
          block.takes.push(take);
        }
        if (take.text !== moment.text) {
          note.moments.push({ id: nextId("mom"), take_id: take.id, block_id: block.id, text: take.text, kind: "auto", label: "before restore", created_at: t });
          setTakeText(block, take.id, moment.text, t);
        }
        setChosen(block, take.id);
        block.updated_at = t;
      }
      restoredBlocks.push(block);
    }
    note.blocks = restoredBlocks;
    {
      const counters = new Map<string, number>();
      for (const b of note.blocks) {
        const p = b.parent ?? "";
        const n = (counters.get(p) ?? 0) + 1;
        counters.set(p, n);
        b.order_key = String(n).padStart(6, "0");
      }
    }
    note.updated_ms = t;
    const label = nm.label ? `restored from ${nm.label}` : `restored from ${nm.id}`;
    captureNoteMoment(note, "manual", label, t);
    return readNote(id);
  }

  function bodyAt(note: DemoNote, query: string): string {
    const q = query.trim();
    if (q.toLowerCase() === "now") return bodyOf(note);
    const nm = note.noteMoments.find((m) => m.id === q) ?? note.noteMoments.find((m) => m.label === q);
    if (!nm) throw new Error(`version not found: ${query}`);
    const texts = [...nm.entries]
      .sort((a, b) => a.position - b.position)
      .map((e) => note.moments.find((m) => m.id === e.moment_id)?.text ?? "");
    return renderBlocks(texts);
  }

  function noteAt(id: string, versionId: string): NoteAtView {
    const note = findNote(id);
    const nm = note.noteMoments.find((m) => m.id === versionId);
    if (!nm) throw new Error("version not found");
    const blocks: NoteAtBlock[] = [...nm.entries]
      .sort((a, b) => a.position - b.position)
      .map((e) => ({
        block_id: e.block_id,
        take_id: e.take_id,
        position: e.position,
        moment_id: e.moment_id,
        text: note.moments.find((m) => m.id === e.moment_id)?.text ?? "",
      }));
    return { note_id: note.id, note_moment: nm, blocks };
  }

  function compareVersions(id: string, from: string, to: string): DiffResult {
    const note = findNote(id);
    return wordDiff(bodyAt(note, from), bodyAt(note, to));
  }

  function compareMoments(id: string, blockId: string, from: string, to: string): DiffResult {
    const note = findNote(id);
    const block = note.blocks.find((b) => b.id === blockId);
    if (!block) throw new Error("block not found");
    const textFor = (q: string) => {
      if (q.trim().toLowerCase() === "now") return block.text;
      const m = note.moments.find((x) => x.id === q) ?? note.moments.find((x) => x.block_id === blockId && x.id.startsWith(q));
      if (!m) throw new Error(`moment not found: ${q}`);
      return m.text;
    };
    return wordDiff(textFor(from), textFor(to));
  }

  function blockCommit(id: string, blockId: string, label?: string): CommitResult {
    const note = findNote(id);
    const block = note.blocks.find((b) => b.id === blockId);
    if (!block) throw new Error("block not found");
    const t = now();
    const m: Moment = {
      id: nextId("mom"),
      take_id: block.chosen_take,
      block_id: block.id,
      text: block.text,
      kind: "manual",
      label: label?.trim() || null,
      created_at: t,
    };
    note.moments.push(m);
    block.updated_at = t;
    note.updated_ms = t;
    return { note_id: note.id, moments: [m], note_moment: null };
  }

  function quietCapture(id: string): Moment[] {
    const note = findNote(id);
    const t = now();
    const out: Moment[] = [];
    for (const block of note.blocks) {
      const take = block.takes.find((x) => x.id === block.chosen_take);
      if (!take) continue;
      const latest = takeMomentsOf(note, take.id).slice(-1)[0];
      if (latest && latest.text === take.text) continue;
      if (!latest && !take.text) continue;
      const m: Moment = { id: nextId("mom"), take_id: take.id, block_id: block.id, text: take.text, kind: "auto", label: "quiet", created_at: t };
      note.moments.push(m);
      out.push(m);
    }
    if (out.length) note.updated_ms = t;
    return out;
  }

  function branchTake(id: string, blockId: string, fromTake?: string, label?: string): BlockView {
    const note = findNote(id);
    const block = note.blocks.find((b) => b.id === blockId);
    if (!block) throw new Error("block not found");
    const source = fromTake
      ? block.takes.find((t) => t.id === fromTake || t.id.startsWith(fromTake))
      : block.takes.find((t) => t.id === block.chosen_take);
    if (!source) throw new Error("take not found");
    const t = now();
    const takeId = nextId("tak");
    const fanPosition = Math.max(0, ...block.takes.map((x) => x.fan_position + 1));
    block.takes.push(
      mkTake(takeId, source.text, t, {
        label: label?.trim() || null,
        parent_take_id: source.id,
        fan_position: fanPosition,
      }),
    );
    setChosen(block, takeId);
    block.updated_at = t;
    note.updated_ms = t;
    note.moments.push({ id: nextId("mom"), take_id: takeId, block_id: block.id, text: source.text, kind: "auto", label: "branched", created_at: t });
    return blockView(note, block);
  }

  function newBlankTake(id: string, blockId: string, label?: string): BlockView {
    const note = findNote(id);
    const block = note.blocks.find((b) => b.id === blockId);
    if (!block) throw new Error("block not found");
    const t = now();
    const takeId = nextId("tak");
    const fanPosition = Math.max(0, ...block.takes.map((x) => x.fan_position + 1));
    block.takes.push(mkTake(takeId, "", t, { label: label?.trim() || null, fan_position: fanPosition }));
    setChosen(block, takeId);
    block.updated_at = t;
    note.updated_ms = t;
    note.moments.push({ id: nextId("mom"), take_id: takeId, block_id: block.id, text: "", kind: "auto", label: "new blank take", created_at: t });
    return blockView(note, block);
  }

  function chooseTake(id: string, blockId: string, takeId: string): BlockView {
    const note = findNote(id);
    const block = note.blocks.find((b) => b.id === blockId);
    if (!block) throw new Error("block not found");
    if (!block.takes.some((t) => t.id === takeId)) throw new Error("take not found");
    const t = now();
    setChosen(block, takeId);
    block.updated_at = t;
    note.updated_ms = t;
    return blockView(note, block);
  }

  function labelTake(id: string, blockId: string, takeId: string, label?: string): BlockView {
    const note = findNote(id);
    const block = note.blocks.find((b) => b.id === blockId);
    if (!block) throw new Error("block not found");
    const take = block.takes.find((t) => t.id === takeId);
    if (!take) throw new Error("take not found");
    take.label = label?.trim() || null;
    take.updated_at = now();
    return blockView(note, block);
  }

  function listLenses(id: string): Lens[] {
    return findNote(id).lenses.slice();
  }

  function saveLens(id: string, name: string): Lens {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("a lens needs a name");
    const note = findNote(id);
    const choices: Record<string, string> = {};
    for (const block of note.blocks) {
      if (block.chosen_take !== block.default_take) choices[block.id] = block.chosen_take;
    }
    const lens: Lens = { id: nextId("lens"), name: trimmed, choices, created_at: now() };
    note.lenses.push(lens);
    return lens;
  }

  function applyLens(id: string, lensId: string): NoteRead {
    const note = findNote(id);
    const t = now();
    if (lensId.trim().toLowerCase() === "default") {
      for (const block of note.blocks) setChosen(block, block.default_take);
    } else {
      const lens =
        note.lenses.find((l) => l.id === lensId) ??
        note.lenses.find((l) => l.name.toLowerCase() === lensId.toLowerCase());
      if (!lens) throw new Error(`lens not found: ${lensId}`);
      for (const block of note.blocks) {
        const override = lens.choices[block.id];
        const target = override && block.takes.some((x) => x.id === override) ? override : block.default_take;
        setChosen(block, target);
      }
    }
    note.updated_ms = t;
    return readNote(id);
  }

  function forkNote(id: string, versionId?: string): NoteSummary {
    const note = findNote(id);
    const t = now();
    const version = versionId?.trim() && versionId.trim().toLowerCase() !== "now" ? versionId.trim() : null;
    const body = version ? bodyAt(note, version) : bodyOf(note);
    const nm = version ? note.noteMoments.find((m) => m.id === version) ?? null : null;
    const rel = note.path.replace(/^notes\//, "");
    const folder = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : null;
    const created = createNote({
      title: `${note.title} (fork)`,
      body,
      note_type: note.note_type,
      tags: note.tags,
      folder,
    });
    note.forks.push({
      id: nextId("frk"),
      note_id: created.id,
      title: created.title,
      from_moment_id: nm?.id ?? null,
      from_label: nm?.label ?? null,
      created_at: t,
    });
    return created;
  }

  function listForks(id: string): Fork[] {
    return findNote(id).forks.slice();
  }

  function saveDiffNote(id: string, from: string, to: string, fromLabel?: string, toLabel?: string): NoteSummary {
    const note = findNote(id);
    const diff = compareVersions(id, from, to);
    const fl = fromLabel?.trim() || from;
    const tl = toLabel?.trim() || to;
    const title = `Diff · ${note.title} · ${fl} → ${tl}`;
    const lines: string[] = [];
    lines.push(`# ${note.title}`, "");
    lines.push(`*${fl}* → *${tl}* · ${diff.change_count} change${diff.change_count === 1 ? "" : "s"}.`, "");
    if (diff.changes.length === 0) {
      lines.push("No changes.");
    } else {
      diff.changes.forEach((c, i) => {
        lines.push(`## ${i + 1}`, "");
        if (c.old) lines.push(`~~${c.old.replace(/\n/g, " ")}~~`, "");
        if (c.new) lines.push(`**→ ${c.new.replace(/\n/g, " ")}**`, "");
      });
    }
    return createNote({ title, body: lines.join("\n"), tags: ["diff", "variorum"] });
  }

  function search(query: string, limit = 20): SearchHit[] {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const hits: SearchHit[] = [];
    for (const note of notes) {
      const title = note.title.toLowerCase();
      const tags = note.tags.join(" ").toLowerCase();
      const body = bodyOf(note);
      const lower = body.toLowerCase();
      if (!tokens.every((tok) => title.includes(tok) || tags.includes(tok) || lower.includes(tok))) continue;
      let score = 0;
      for (const tok of tokens) {
        if (title.includes(tok)) score += 6;
        if (tags.includes(tok)) score += 2;
        const occurrences = lower.split(tok).length - 1;
        score += Math.min(occurrences, 8);
      }
      const first = lower.indexOf(tokens[0]);
      let snippet: string;
      if (first === -1) {
        snippet = body.slice(0, 140).replace(/\s+/g, " ").trim();
      } else {
        const start = Math.max(0, first - 56);
        const end = Math.min(body.length, first + 120);
        snippet = (start > 0 ? "…" : "") + body.slice(start, end).replace(/\s+/g, " ").trim() + (end < body.length ? "…" : "");
      }
      hits.push({ note_id: note.id, path: note.path, title: note.title, snippet, score });
    }
    hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    return hits.slice(0, limit);
  }

  function homeSummary(): HomeSummary {
    const t = now();
    const weekAgo = t - 7 * DAY;
    const g = graph();
    const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
    let written = 0;
    let fresh = 0;
    let versions = 0;
    const activity = new Set<string>();
    const dayKey = (ms: number) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    };
    let last: DemoNote | null = null;
    const fleeting: { links: number; updated: number; note: DemoNote }[] = [];
    const hubs: { links: number; updated: number; note: DemoNote }[] = [];
    for (const note of notes) {
      if (note.note_type === "source") continue;
      if (note.updated_ms >= weekAgo) written++;
      if (note.created_ms >= weekAgo) fresh++;
      versions += note.noteMoments.filter((m) => m.created_at >= weekAgo).length;
      activity.add(dayKey(note.updated_ms));
      if (!last || note.updated_ms > last.updated_ms) last = note;
      const node = nodeById.get(note.id);
      const links = node ? node.link_count + node.backlink_count : 0;
      if (note.note_type === "fleeting") fleeting.push({ links, updated: note.updated_ms, note });
      else if (note.note_type !== "archived") hubs.push({ links, updated: note.updated_ms, note });
    }
    for (const th of thoughts) activity.add(dayKey(th.at));
    // streak
    const today = new Date(t);
    const keyOf = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    let cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    if (!activity.has(keyOf(cursor))) cursor = new Date(cursor.getTime() - DAY);
    let streak = 0;
    while (activity.has(keyOf(cursor))) {
      streak++;
      cursor = new Date(cursor.getTime() - DAY);
    }
    const week: string[] = [];
    for (let back = 6; back >= 0; back--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
      week.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    }
    fleeting.sort((a, b) => b.links - a.links || a.updated - b.updated);
    hubs.sort((a, b) => b.links - a.links || a.updated - b.updated);
    const tends = [
      ...fleeting.slice(0, 5).map(({ links, note }) => ({ id: note.id, title: note.title, path: note.path, state: "fleeting" as const, links })),
      ...hubs.slice(0, Math.max(0, 5 - fleeting.length)).map(({ links, note }) => ({ id: note.id, title: note.title, path: note.path, state: "permanent" as const, links })),
    ];
    return {
      notes: notes.filter((n) => n.note_type !== "source").length,
      written_this_week: written,
      new_this_week: fresh,
      thoughts_kept: thoughts.length,
      versions_this_week: versions,
      streak_days: streak,
      last_note: last
        ? {
            id: last.id,
            title: last.title,
            path: last.path,
            updated_ms: last.updated_ms,
            backlinks: nodeById.get(last.id)?.backlink_count ?? 0,
          }
        : null,
      tends,
      week,
    };
  }

  // ----- ZettelFlow-native layer: states, relations, wizard, practice -----

  const RESERVED_KEYS = new Set(["id", "title", "type", "tags", "aliases", "created", "updated"]);

  function practiceReturnPassed(noteId: string): boolean {
    return practice.attempts.some(
      (a) =>
        a.note_id === noteId &&
        ((a.kind === "claim_return" || a.kind === "wager_return") && (a.grade === "confirmed" || a.grade === "modified")) ||
        (a.kind === "blind_recall" && a.grade === "unchanged"),
    );
  }

  function contextsOf(noteId: string): number {
    const g = graph();
    return g.edges.filter((e) => e.from === noteId || e.to === noteId).length;
  }

  function takeOf(block: DemoBlock): string {
    return block.chosen_take;
  }

  function addNoteMoment(note: DemoNote, label: string, at: number) {
    const entries: NoteMomentEntry[] = [];
    for (const block of note.blocks) {
      const moments = momentsOf(note, block.id);
      const latest = moments[moments.length - 1];
      let momentId: string;
      if (!latest || latest.text !== block.text) {
        const m: Moment = { id: nextId("mom"), take_id: takeOf(block), block_id: block.id, text: block.text, kind: "auto", label: "snapshot", created_at: at };
        note.moments.push(m);
        momentId = m.id;
      } else {
        momentId = latest.id;
      }
      entries.push({ block_id: block.id, take_id: takeOf(block), position: entries.length, moment_id: momentId });
    }
    note.noteMoments.push({ id: nextId("nmo"), kind: "manual", label, created_at: at, entries });
  }

  function noteStateOf(note: DemoNote): NoteState {
    const t = (note.note_type ?? "").trim().toLowerCase();
    return (STATES as string[]).includes(t) ? (t as NoteState) : "permanent";
  }

  function setNoteState(id: string, to: string, reason?: string): NoteSummary {
    const note = findNote(id);
    if (!(STATES as string[]).includes(to)) throw new Error(`unknown note state: ${to}`);
    const from = noteStateOf(note);
    const target = to as NoteState;
    if (from === target) return summaryOf(note);
    const evidence: StateEvidence = { returnsPassed: practiceReturnPassed(note.id), contexts: contextsOf(note.id) };
    const check = checkTransition({ from, to: target, extra: note.extra, tags: note.tags, body: bodyOf(note), evidence });
    if (!check.allowed) throw new Error(check.rule);
    const t = now();
    const trimmed = reason?.trim();
    const history = Array.isArray(note.extra.state_history) ? [...(note.extra.state_history as unknown[])] : [];
    history.push({ from, to: target, at: t, verdict: "accepted", ...(trimmed ? { reason: trimmed } : {}) });
    note.extra = { ...note.extra, state_history: history };
    note.note_type = target;
    note.updated_ms = t;
    addNoteMoment(note, `state: ${from} → ${target}${trimmed ? ` · ${trimmed}` : ""}`, t);
    return summaryOf(note);
  }

  function setNoteRelations(id: string, relations: RelationInput[]): NoteSummary {
    for (const r of relations) {
      if (!r.kind?.trim() || !r.target?.trim()) throw new Error("a relation needs a type and a target");
    }
    const note = findNote(id);
    const map = relationsMapJson(relations);
    const extra = { ...note.extra };
    if (Object.keys(map).length === 0) delete extra.relations;
    else extra.relations = map;
    note.extra = extra;
    note.updated_ms = now();
    return summaryOf(note);
  }

  function setNoteExtra(id: string, key: string, value: unknown): NoteSummary {
    const k = key.trim();
    if (!k) throw new Error("extra key is empty");
    if (RESERVED_KEYS.has(k)) throw new Error(`${k} is a reserved frontmatter key`);
    const note = findNote(id);
    const extra = { ...note.extra };
    if (value === null || value === undefined) delete extra[k];
    else extra[k] = value;
    note.extra = extra;
    note.updated_ms = now();
    return summaryOf(note);
  }

  function thoughtTitle(text: string): string {
    const firstLine = text.split("\n")[0].trim();
    const words = firstLine.split(/\s+/).slice(0, 7);
    let title = words.join(" ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!title) title = "Untitled thought";
    else if ([...title].length > 56) title = [...title].slice(0, 53).join("").trimEnd() + "…";
    return title;
  }

  function crystallizePreview(id: string, opts?: CrystallizeOptions): CrystallizePreview {
    const thought = thoughts.find((t) => t.id === id);
    if (!thought) throw new Error("thought not found");
    const title = opts?.title?.trim() || thoughtTitle(thought.text);
    const rawState = (opts?.state ?? "fleeting").trim().toLowerCase();
    const state = (STATES as string[]).includes(rawState) ? rawState : "fleeting";
    const aboutNote = opts?.about ? resolveTarget(opts.about) : undefined;
    const blocks = parseBlocks(thought.text);
    const linksToAdd: string[] = [];
    if (aboutNote) {
      linksToAdd.push(aboutNote.title);
      if (!thought.text.includes(`[[${aboutNote.title}]]`)) blocks.push(`About: [[${aboutNote.title}]]`);
    }
    return {
      thought_id: id,
      title,
      state,
      path: uniquePath(opts?.folder, title),
      blocks,
      tags: opts?.tags ?? [],
      about_note: aboutNote ? { id: aboutNote.id, title: aboutNote.title } : null,
      links_to_add: linksToAdd,
    };
  }

  function crystallizeThought(id: string, opts?: CrystallizeOptions): NoteSummary {
    const plan = crystallizePreview(id, opts);
    const note = createNote({
      title: plan.title,
      body: renderBlocks(plan.blocks),
      note_type: plan.state,
      tags: plan.tags,
      folder: opts?.folder ?? null,
      extra: plan.about_note ? { about: plan.about_note.title } : {},
    });
    thoughts = thoughts.filter((t) => t.id !== id);
    saveThoughts(thoughts);
    return note;
  }

  function updateThought(id: string, patch: ThoughtPatch): Thought {
    const idx = thoughts.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error("thought not found");
    if (patch.status != null && !["kept", "set_aside", "decided_against"].includes(patch.status)) {
      throw new Error(`unknown thought status: ${patch.status}`);
    }
    if (patch.text != null && !patch.text.trim()) throw new Error("a thought needs some words");
    const prev = thoughts[idx];
    const next: Thought = { ...prev };
    if (patch.text != null) next.text = patch.text.trim();
    if (patch.status != null) next.status = patch.status === "kept" ? null : patch.status;
    if (patch.about != null) next.about = patch.about.trim() || null;
    if (patch.add_challenge != null && patch.add_challenge.trim()) {
      next.challenges = [...(prev.challenges ?? []), patch.add_challenge.trim()];
    }
    if (patch.add_link != null && patch.add_link.trim()) {
      const links = prev.links ?? [];
      next.links = links.includes(patch.add_link.trim()) ? links : [...links, patch.add_link.trim()];
    }
    if (patch.quote != null) next.quote = patch.quote.trim() || null;
    next.updated_at = now();
    thoughts = thoughts.map((t, i) => (i === idx ? next : t));
    saveThoughts(thoughts);
    return next;
  }

  function forkThought(id: string, text?: string): Thought {
    const original = thoughts.find((t) => t.id === id);
    if (!original) throw new Error("thought not found");
    const variant: Thought = {
      id: nextId("thg"),
      text: text?.trim() || original.text,
      at: now(),
      about: original.about ?? null,
      quote: original.quote ?? null,
      fork_of: original.id,
    };
    thoughts = [variant, ...thoughts];
    saveThoughts(thoughts);
    return variant;
  }

  function restoreThought(thought: Thought): Thought {
    if (!thought.text?.trim()) throw new Error("a thought needs some words");
    if (!thoughts.some((t) => t.id === thought.id)) {
      thoughts = [thought, ...thoughts];
      saveThoughts(thoughts);
    }
    return thought;
  }

  function flowDraftSave(draft: FlowDraft): FlowDraft {
    if (!draft.template_id?.trim()) throw new Error("a flow draft needs a template");
    const t = now();
    const next: FlowDraft = {
      ...draft,
      id: draft.id?.trim() ? draft.id : nextId("dft"),
      created_at: draft.created_at || t,
      updated_at: t,
      answers: { ...(draft.answers ?? {}) },
    };
    const idx = drafts.findIndex((d) => d.id === next.id);
    drafts = idx === -1 ? [next, ...drafts] : drafts.map((d, i) => (i === idx ? next : d));
    saveDrafts(drafts);
    return next;
  }

  function flowDraftDelete(id: string): boolean {
    const before = drafts.length;
    drafts = drafts.filter((d) => d.id !== id);
    saveDrafts(drafts);
    return drafts.length !== before;
  }

  function flowCommit(input: FlowCommitInput): NoteSummary {
    const title = input.title?.trim();
    if (!title) throw new Error("a flow needs a title before it can create a note");
    const rawState = (input.state ?? "fleeting").trim().toLowerCase();
    if (!(STATES as string[]).includes(rawState)) throw new Error(`unknown note state: ${rawState}`);
    const extra: Record<string, unknown> = { ...(input.extra ?? {}) };
    const rels: Relation[] = (input.relations ?? []).filter((r) => r.kind.trim() && r.target.trim());
    if (rels.length) extra.relations = relationsMapJson(rels);
    const blocks = (input.blocks ?? []).map((b) => b.trim()).filter(Boolean);
    const note = createNote({
      title,
      body: blocks.join("\n\n"),
      note_type: rawState,
      tags: input.tags ?? [],
      folder: input.folder ?? null,
      extra,
    });
    if (input.draft_id) flowDraftDelete(input.draft_id);
    return note;
  }

  function practiceAddHighlight(noteQuery: string, quote: string): Highlight {
    const note = findNote(noteQuery);
    const q = quote.trim();
    if (!q) throw new Error("a highlight needs a passage");
    const existing = practice.highlights.find((h) => h.note_id === note.id && h.quote === q);
    if (existing) return existing;
    const h: Highlight = {
      id: nextId("hlt"),
      note_id: note.id,
      note_title: note.title,
      quote: q,
      created_at: now(),
    };
    practice = { ...practice, highlights: [...practice.highlights, h] };
    savePractice(practice);
    return h;
  }

  function practiceRemoveHighlight(id: string): boolean {
    const before = practice.highlights.length;
    practice = { ...practice, highlights: practice.highlights.filter((h) => h.id !== id) };
    savePractice(practice);
    return practice.highlights.length !== before;
  }

  function practiceRecordAttempt(input: AttemptInput): Attempt {
    const kinds = ["claim_return", "wager_return", "highlight_return", "blind_recall", "collision", "which_arrow"];
    if (!kinds.includes(input.kind)) throw new Error(`unknown practice loop: ${input.kind}`);
    if (input.confidence != null && (input.confidence < 1 || input.confidence > 5)) throw new Error("confidence is 1 to 5");
    const attempt: Attempt = {
      id: nextId("att"),
      kind: input.kind,
      note_id: input.note_id || null,
      note_title: input.note_title || null,
      prompt: input.prompt || null,
      answer: input.answer || null,
      grade: input.grade || null,
      arrow: input.arrow || null,
      coverage: input.coverage ?? null,
      confidence: input.confidence ?? null,
      highlight_id: input.highlight_id || null,
      target_id: input.target_id || null,
      created_at: now(),
    };
    let highlights = practice.highlights;
    if (attempt.highlight_id) {
      highlights = highlights.map((h) =>
        h.id === attempt.highlight_id
          ? {
              ...h,
              last_return_at: attempt.created_at,
              verdict: attempt.grade === "still_true" || attempt.grade === "changed_mind" ? attempt.grade : h.verdict ?? null,
            }
          : h,
      );
    }
    practice = { ...practice, highlights, attempts: [...practice.attempts, attempt] };
    savePractice(practice);
    return attempt;
  }

  function practiceRecordJudgement(input: JudgementInput): Judgement {
    if (!input.kind?.trim()) throw new Error("a judgement needs a kind");
    if (!input.proposal?.trim()) throw new Error("a judgement needs a proposal");
    if (!["accepted", "modified", "rejected", "not_now"].includes(input.verdict)) {
      throw new Error(`unknown verdict: ${input.verdict}`);
    }
    const judgement: Judgement = {
      id: nextId("jdg"),
      kind: input.kind.trim(),
      target: input.target || null,
      proposal: input.proposal.trim(),
      verdict: input.verdict,
      note: input.note || null,
      created_at: now(),
    };
    practice = { ...practice, judgements: [...practice.judgements, judgement] };
    savePractice(practice);
    return judgement;
  }

  function practiceSetHighlightVerdict(id: string, verdict: string): Highlight | null {
    if (!["still_true", "changed_mind"].includes(verdict)) throw new Error(`unknown highlight verdict: ${verdict}`);
    let updated: Highlight | null = null;
    const highlights = practice.highlights.map((h) => {
      if (h.id !== id) return h;
      updated = { ...h, verdict, last_return_at: now() };
      return updated;
    });
    if (updated) {
      practice = { ...practice, highlights };
      savePractice(practice);
    }
    return updated;
  }

  function practiceDismissCollision(a: string, b: string): void {
    if (!a || !b || a === b) throw new Error("a collision needs two different notes");
    const [x, y] = a <= b ? [a, b] : [b, a];
    if (practice.dismissed_collisions.some((d) => d.a === x && d.b === y)) return;
    practice = {
      ...practice,
      dismissed_collisions: [...practice.dismissed_collisions, { a: x, b: y, at: now() }],
    };
    savePractice(practice);
  }
  const library = createDemoLibrary({
    notes: () => notes,
    nextId,
    now,
    createNote,
    findNote,
    writeNote,
    removeNote: (id: string) => {
      notes = notes.filter((n) => n.id !== id);
    },
    keepThought: (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) throw new Error("a thought needs some words");
      const thought: Thought = { id: nextId("thg"), text: trimmed, at: now() };
      thoughts = [thought, ...thoughts];
      saveThoughts(thoughts);
      return thought;
    },
  });
  const books = createDemoBooks();
  const folded = new Map<string, Set<string>>();
  const thought = createDemoThought({
    notes: () => notes,
    nextId,
    now,
    folded,
    createStream: (input) => {
      const created = createNote({ title: input.title, body: input.body, tags: input.tags ?? [] });
      return { id: created.id, title: created.title };
    },
  });

  const vault: VaultInfo = {
    path: "~/Aswattha (demo vault)",
    name: "Aswattha",
    note_count: 0,
    state_dir: "in-memory demo",
    index_path: "in-memory demo",
  };

  const backend: Backend = {
    ...library,
    ...books,
    kind: "demo",
    async bootstrap(): Promise<Bootstrap> {
      if (typeof location !== "undefined" && /[?&]welcome\b/.test(location.search)) {
        return {
          vault: null,
          last_vault: null,
          recent_vaults: ["~/Aswattha", "~/Projects/garden"],
          boot_error: null,
          config_path: "browser demo — no vault on disk",
        };
      }
      return {
        vault: { ...vault, note_count: notes.length },
        last_vault: null,
        recent_vaults: [],
        boot_error: null,
        config_path: "browser demo — no vault on disk",
      };
    },
    async openVault() {
      return { ...vault, note_count: notes.length };
    },
    async createVault() {
      return { ...vault, note_count: notes.length };
    },
    async pickFolder() {
      return null;
    },
    async listNotes() {
      return notes.map(summaryOf).sort((a, b) => b.updated_ms - a.updated_ms);
    },
    async readNote(id: string) {
      return readNote(id);
    },
    async writeNote(id: string, body: string) {
      return writeNote(id, body);
    },
    async createNote(input: NewNoteInput) {
      return createNote(input);
    },
    async renameNote(id: string, title: string) {
      return renameNote(id, title);
    },
    async moveNote(id: string, path: string) {
      return moveNote(id, path);
    },
    async setNoteTags(id: string, tags: string[]) {
      return setNoteTags(id, tags);
    },
    async tagCounts() {
      return tagCounts();
    },
    async renameTag(from: string, to: string) {
      return renameTag(from, to);
    },
    async deleteTag(tag: string) {
      return deleteTag(tag);
    },
    async listFolders() {
      return listFolders();
    },
    async createFolder(relPath: string) {
      return createFolder(relPath);
    },
    async renameFolder(path: string, newName: string) {
      return renameFolder(path, newName);
    },
    async resolveNote(query: string) {
      try {
        return summaryOf(findNote(query));
      } catch {
        return null;
      }
    },
    async search(query: string, limit?: number) {
      return search(query, limit);
    },
    async semanticStatus() {
      const total = notes.length;
      return {
        model: "all-MiniLM-L6-v2-int8",
        model_dir: "~/.local/share/aswattha/models/all-MiniLM-L6-v2-int8",
        installed: demoInstalled,
        dim: 384,
        notes: total,
        embedded: demoEmbedded,
        pending: Math.max(0, total - demoEmbedded),
      };
    },
    async semanticInstall() {
      demoInstalled = true;
      demoEmbedded = 0;
      return {
        model: "all-MiniLM-L6-v2-int8",
        model_dir: "~/.local/share/aswattha/models/all-MiniLM-L6-v2-int8",
        installed: true,
        dim: 384,
        notes: notes.length,
        embedded: 0,
        pending: notes.length,
      };
    },
    async semanticVectorise(limit = 0) {
      const step = limit > 0 ? limit : 64;
      const before = demoEmbedded;
      demoEmbedded = Math.min(notes.length, demoEmbedded + step);
      return { embedded: demoEmbedded - before, remaining: notes.length - demoEmbedded, notes: notes.length, ms: 14 };
    },
    async semanticSearch(query: string, limit = 20) {
      return search(query, limit);
    },
    async semanticTagSuggestions() {
      const byTag = new Map<string, string[]>();
      for (const n of notes) {
        for (const t of n.tags) {
          if (!byTag.has(t)) byTag.set(t, []);
          byTag.get(t)!.push(n.id);
        }
      }
      return [...byTag.entries()]
        .filter(([, ids]) => ids.length >= 2)
        .slice(0, 6)
        .map(([tag, ids]) => ({ tag, note_ids: ids, terms: [tag], score: 0.82 }));
    },
    async geminiStatus() {
      return { configured: true, model: "gemini-2.5-flash", calls_today: demoGeminiCalls, cached: demoGeminiCache };
    },
    async geminiSuggestTags(noteId: string) {
      const n = notes.find((x) => x.id === noteId);
      const words = (n?.title ?? "note")
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 3)
        .slice(0, 2);
      demoGeminiCalls += 1;
      demoGeminiCache += 1;
      return { note_id: noteId, tags: words.length ? words : ["idea"], source: "cache", sent_chars: 0 };
    },
    async setBondWeight(weight: number) {
      return Math.min(1, Math.max(0, weight));
    },
    async graph() {
      return graph();
    },
    async thoughtLibrary() {
      const entries: ThoughtEntry[] = [];
      const byTitle = new Map(notes.map((n) => [n.title.toLowerCase(), n]));
      for (const n of notes) {
        const blockLinks = await thought.blockLinks(n.id);
        const textById = new Map(n.blocks.map((b) => [b.id, b.text]));
        const sections = new Map((n.sections ?? []).map((sec) => [sec.id, sec] as const));
        for (const b of n.blocks) {
          const links: ThoughtLinkView[] = [];
          const backlinks: ThoughtLinkView[] = [];
          for (const l of blockLinks) {
            if (l.from === b.id) {
              links.push({
                kind: "link",
                direction: "out",
                label: l.type,
                target: (textById.get(l.to) ?? "").slice(0, 90),
                target_note_id: n.id,
                target_block_id: l.to,
              });
            } else if (l.to === b.id) {
              backlinks.push({
                kind: "link",
                direction: "in",
                label: l.type,
                target: (textById.get(l.from) ?? "").slice(0, 90),
                target_note_id: n.id,
                target_block_id: l.from,
              });
            }
          }
          for (const w of extractWikilinks(b.text)) {
            const hit = w.target ? byTitle.get(w.target.toLowerCase()) : n;
            links.push({
              kind: "mention",
              direction: "out",
              label: w.label ? `${w.target}|${w.label}` : w.target,
              target: hit?.title ?? w.target,
              target_note_id: hit?.id ?? null,
              target_block_id: w.heading && w.heading.startsWith("^") ? w.heading.slice(1) : null,
            });
          }
          const sec = b.section ? sections.get(b.section) : undefined;
          entries.push({
            id: b.id,
            note_id: n.id,
            stream_title: n.title,
            stream_path: n.path,
            text: b.text,
            kind: b.kind ?? "plain",
            section_id: b.section ?? null,
            section: sec?.name ?? null,
            tags: n.tags,
            created_ms: n.created_ms,
            updated_ms: b.updated_at ?? n.updated_ms,
            words: b.text.split(/\s+/).filter(Boolean).length,
            links,
            backlinks,
          });
        }
      }
      entries.sort((a, b) => b.updated_ms - a.updated_ms || a.id.localeCompare(b.id));
      return entries;
    },
    async concepts() {
      ensureDemoConcepts();
      return concepts
        .map((c) => ({ ...c, members: [...c.members] }))
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    },
    async conceptSuggestions() {
      return suggestionsFromGraph();
    },
    async conceptDetail(id: string): Promise<ConceptDetail> {
      const c = findConcept(id);
      if (!c) throw new Error("concept not found: " + id);
      const cg = conceptGraph();
      const score = membersScore(cg, c.members);
      const concept: Concept = { ...c, score, summary: conceptSummary(c.members.length, score) };
      const members = c.members
        .map((mid) => {
          const n = notes.find((x) => x.id === mid);
          return n ? { id: n.id, title: n.title, path: n.path, tags: effectiveTagsOf(n) } : null;
        })
        .filter((m): m is { id: string; title: string; path: string; tags: string[] } => m !== null);
      const holding = holdingsFor(cg, c.members);
      const idx = c.members.map((mid) => cg.index.get(mid)).filter((i): i is number => i !== undefined);
      const set = new Set(idx);
      const adj = adjacency(cg);
      const outside = new Set<number>();
      for (const i of idx) for (const [j, w] of adj[i] ?? []) if (!set.has(j) && w >= 0.25) outside.add(j);
      return {
        concept,
        members,
        holding,
        integration_label: integrationLabel(score),
        integration_words: integrationWords(score),
        distinctness_label: distinctnessLabel(score),
        distinctness_words: distinctnessWords(score),
        outside_ties: outside.size,
      };
    },
    async conceptsRecompute(): Promise<ConceptRecomputeReport> {
      ensureDemoConcepts();
      const cg = conceptGraph();
      const clusters = detectClusters(cg);
      const matched = new Set<number>();
      let created = 0;
      let updated = 0;
      let dissolved = 0;
      let kept = 0;
      for (const c of clusters) {
        const members = [...c.members].sort();
        let best = -1;
        let bestOv = 0;
        concepts.forEach((x, i) => {
          if (matched.has(i)) return;
          const ov = overlapOf(x.members, members);
          if (ov >= 0.5 && ov > bestOv) {
            best = i;
            bestOv = ov;
          }
        });
        if (best >= 0) {
          const prev = concepts[best];
          const before = [...prev.members];
          const taken = new Set(concepts.filter((_, i) => i !== best).map((x) => x.name.toLowerCase()));
          const idx = members.map((id) => cg.index.get(id)).filter((i): i is number => i !== undefined);
          const rename = !prev.name_edited && jaccardOf(before, members) < 0.8 ? suggestConceptName(cg, idx, taken) : prev.name;
          concepts[best] = {
            ...prev,
            name: rename,
            members,
            score: c.score,
            updated_ms: now(),
            summary: conceptSummary(members.length, c.score),
          };
          matched.add(best);
          updated += 1;
        } else if (autoAdopts(c) && concepts.length < 24) {
          concepts.push(buildConcept(cg, members, { origin: "detected", score: c.score }));
          matched.add(concepts.length - 1);
          created += 1;
        }
      }
      const next: Concept[] = [];
      concepts.forEach((c, i) => {
        if (matched.has(i)) {
          next.push(c);
          return;
        }
        const auto = c.origin === "detected" && !c.name_edited && !c.color_edited && !c.manual;
        if (auto) dissolved += 1;
        else {
          kept += 1;
          next.push(c);
        }
      });
      concepts = next;
      return {
        created,
        updated,
        dissolved,
        kept,
        suggestions: suggestionsFromGraph().length,
        concepts: concepts
          .map((c) => ({ ...c }))
          .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
        ms: 0,
      };
    },
    async conceptsTick() {
      ensureDemoConcepts();
      return null;
    },
    async conceptPromote(name: string | null, members: string[]): Promise<Concept> {
      const cg = conceptGraph();
      const c = buildConcept(cg, members, { name, origin: "promoted" });
      concepts.push(c);
      conceptDismissed = conceptDismissed.filter((d) => jaccardOf(d, c.members) < 0.6);
      return c;
    },
    async conceptAddNote(concept: string, note: string): Promise<Concept> {
      const c = findConcept(concept);
      if (!c) throw new Error("concept not found: " + concept);
      if (!c.members.includes(note)) {
        c.members = [...c.members, note].sort();
        c.manual = true;
        c.updated_ms = now();
        const cg = conceptGraph();
        c.score = membersScore(cg, c.members);
        c.summary = conceptSummary(c.members.length, c.score);
      }
      return { ...c, members: [...c.members] };
    },
    async conceptRemoveNote(concept: string, note: string): Promise<Concept> {
      const c = findConcept(concept);
      if (!c) throw new Error("concept not found: " + concept);
      c.members = c.members.filter((m) => m !== note);
      c.manual = true;
      c.updated_ms = now();
      const cg = conceptGraph();
      c.score = membersScore(cg, c.members);
      c.summary = conceptSummary(c.members.length, c.score);
      if (c.members.length === 0) concepts = concepts.filter((x) => x.id !== c.id);
      return { ...c, members: [...c.members] };
    },
    async conceptRename(concept: string, name: string): Promise<Concept> {
      const c = findConcept(concept);
      if (!c) throw new Error("concept not found: " + concept);
      c.name = name.trim();
      c.name_edited = true;
      c.updated_ms = now();
      return { ...c, members: [...c.members] };
    },
    async conceptSetColor(concept: string, color: string): Promise<Concept> {
      const c = findConcept(concept);
      if (!c) throw new Error("concept not found: " + concept);
      c.color = color;
      c.color_edited = true;
      c.updated_ms = now();
      return { ...c, members: [...c.members] };
    },
    async conceptMerge(concept: string, other: string): Promise<Concept> {
      const a = findConcept(concept);
      const b = findConcept(other);
      if (!a || !b) throw new Error("concept not found");
      if (a.id === b.id) throw new Error("a concept cannot merge with itself");
      a.members = [...new Set([...a.members, ...b.members])].sort();
      a.manual = true;
      a.origin = "merged";
      a.updated_ms = now();
      concepts = concepts.filter((x) => x.id !== b.id);
      const cg = conceptGraph();
      a.score = membersScore(cg, a.members);
      a.summary = conceptSummary(a.members.length, a.score);
      return { ...a, members: [...a.members] };
    },
    async conceptDissolve(concept: string): Promise<void> {
      const c = findConcept(concept);
      if (!c) throw new Error("concept not found: " + concept);
      concepts = concepts.filter((x) => x.id !== c.id);
      if (c.members.length >= 3) conceptDismissed.push([...c.members].sort());
    },
    async conceptDismiss(members: string[]): Promise<void> {
      const set = [...new Set(members)].sort();
      if (set.length === 0) return;
      if (conceptDismissed.some((d) => jaccardOf(d, set) >= 0.6)) return;
      conceptDismissed.push(set);
    },
    async conceptAccept(members: string[], name: string | null): Promise<Concept> {
      const cg = conceptGraph();
      const c = buildConcept(cg, members, { name, origin: "promoted" });
      concepts.push(c);
      conceptDismissed = conceptDismissed.filter((d) => jaccardOf(d, c.members) < 0.6);
      return c;
    },
    async history(id: string) {
      return history(id);
    },
    async versionSave(id: string, label?: string) {
      return versionSave(id, label);
    },
    async restoreMoment(id: string, blockId: string, momentId: string) {
      return restoreMoment(id, blockId, momentId);
    },
    async restoreVersion(id: string, versionId: string) {
      return restoreVersion(id, versionId);
    },
    async noteAt(id: string, versionId: string) {
      return noteAt(id, versionId);
    },
    async compareVersions(id: string, from: string, to: string) {
      return compareVersions(id, from, to);
    },
    async compareMoments(id: string, blockId: string, from: string, to: string) {
      return compareMoments(id, blockId, from, to);
    },
    async blockCommit(id: string, blockId: string, label?: string) {
      return blockCommit(id, blockId, label);
    },
    async quietCapture(id: string) {
      return quietCapture(id);
    },
    async branchTake(id: string, blockId: string, fromTake?: string, label?: string) {
      return branchTake(id, blockId, fromTake, label);
    },
    async newBlankTake(id: string, blockId: string, label?: string) {
      return newBlankTake(id, blockId, label);
    },
    async chooseTake(id: string, blockId: string, takeId: string) {
      return chooseTake(id, blockId, takeId);
    },
    async labelTake(id: string, blockId: string, takeId: string, label?: string) {
      return labelTake(id, blockId, takeId, label);
    },
    async listLenses(id: string) {
      return listLenses(id);
    },
    async saveLens(id: string, name: string) {
      return saveLens(id, name);
    },
    async applyLens(id: string, lensId: string) {
      return applyLens(id, lensId);
    },
    async forkNote(id: string, versionId?: string) {
      return forkNote(id, versionId);
    },
    async listForks(id: string) {
      return listForks(id);
    },
    async saveDiffNote(id: string, from: string, to: string, fromLabel?: string, toLabel?: string) {
      return saveDiffNote(id, from, to, fromLabel, toLabel);
    },
    async listThoughts() {
      return thoughts.slice().sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    },
    async keepThought(text: string) {
      const trimmed = text.trim();
      if (!trimmed) throw new Error("a thought needs some words");
      const thought: Thought = { id: nextId("thg"), text: trimmed, at: now() };
      thoughts = [thought, ...thoughts];
      saveThoughts(thoughts);
      return thought;
    },
    async deleteThought(id: string) {
      const before = thoughts.length;
      thoughts = thoughts.filter((t) => t.id !== id);
      saveThoughts(thoughts);
      return thoughts.length !== before;
    },
    async updateThought(id: string, patch: ThoughtPatch) {
      return updateThought(id, patch);
    },
    async forkThought(id: string, text?: string) {
      return forkThought(id, text);
    },
    async restoreThought(thought: Thought) {
      return restoreThought(thought);
    },
    async crystallizePreview(id: string, opts?: CrystallizeOptions) {
      return crystallizePreview(id, opts);
    },
    async crystallizeThought(id: string, opts?: CrystallizeOptions) {
      return crystallizeThought(id, opts);
    },
    async setNoteState(id: string, to: string, reason?: string) {
      return setNoteState(id, to, reason);
    },
    async setNoteRelations(id: string, relations: RelationInput[]) {
      return setNoteRelations(id, relations);
    },
    async setNoteExtra(id: string, key: string, value: unknown) {
      return setNoteExtra(id, key, value);
    },
    async blockLinks(id: string) {
      return thought.blockLinks(id);
    },
    async setBlockLink(
      id: string,
      from: string,
      to: string,
      kind: BlockLinkKind,
      origin: LinkOrigin = "explicit",
    ): Promise<BlockLinkView> {
      return thought.setBlockLink(id, from, to, kind, origin);
    },
    async clearBlockLink(id: string, from: string, kind: BlockLinkKind) {
      return thought.clearBlockLink(id, from, kind);
    },
    async confirmBlockLink(id: string, edgeId: string) {
      return thought.confirmBlockLink(id, edgeId);
    },
    async inferBlockLinks(id: string) {
      return thought.blockLinks(id);
    },
    async suggestBlockTarget(): Promise<BlockSuggestion | null> {
      return null;
    },
    async inferBlockKind(text: string): Promise<InferredKind> {
      return demoInferKind(text);
    },
    async blockAnnotations(): Promise<Record<string, AnnotationView[]>> {
      return {};
    },
    async suggestRelationType(): Promise<RelationSuggestion> {
      return { type_id: "extends", reason: "no strong cue — the default associative link" };
    },
    async flowDrafts() {
      return drafts.slice().sort((a, b) => b.updated_at - a.updated_at);
    },
    async flowDraftSave(draft: FlowDraft) {
      return flowDraftSave(draft);
    },
    async flowDraftDelete(id: string) {
      return flowDraftDelete(id);
    },
    async flowCommit(input: FlowCommitInput) {
      return flowCommit(input);
    },
    async practiceState() {
      return {
        ...practice,
        highlights: practice.highlights.slice(),
        attempts: practice.attempts.slice(),
        judgements: practice.judgements.slice(),
        dismissed_collisions: practice.dismissed_collisions.slice(),
      };
    },
    async practiceAddHighlight(note: string, quote: string) {
      return practiceAddHighlight(note, quote);
    },
    async practiceRemoveHighlight(id: string) {
      return practiceRemoveHighlight(id);
    },
    async practiceRecordAttempt(input: AttemptInput) {
      return practiceRecordAttempt(input);
    },
    async practiceRecordJudgement(input: JudgementInput) {
      return practiceRecordJudgement(input);
    },
    async practiceSetHighlightVerdict(id: string, verdict: string) {
      return practiceSetHighlightVerdict(id, verdict);
    },
    async practiceDismissCollision(a: string, b: string) {
      practiceDismissCollision(a, b);
    },
    async homeSummary() {
      return homeSummary();
    },
    async windowAction() {
      /* window controls are desktop-only */
    },
    async listBoards() {
      return Object.values(boards)
        .map(summarizeBoard)
        .sort((a, b) => b.updated_at_ms - a.updated_at_ms || a.id.localeCompare(b.id));
    },
    async readBoard(id: string) {
      const file = boards[id];
      if (!file) throw new Error(`board not found: ${id}`);
      return file;
    },
    async saveBoard(file: BoardFile) {
      const next: BoardFile = { ...file, updated_at_ms: now() };
      boards = { ...boards, [next.id]: next };
      saveBoards(boards);
      return summarizeBoard(next);
    },
    async createBoard(title?: string) {
      const id = `brd_${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const t = now();
      const doc: BoardDoc = {
        schema: 1,
        id,
        title: title?.trim() || "Untitled board",
        mode: "board",
        created_at_ms: t,
        updated_at_ms: t,
        items: {},
      };
      const file = serializeBoard(doc);
      boards = { ...boards, [id]: file };
      saveBoards(boards);
      return file;
    },
    async deleteBoard(id: string) {
      if (!boards[id]) return false;
      const next = { ...boards };
      delete next[id];
      boards = next;
      saveBoards(boards);
      return true;
    },
    async voiceNote(id: string) {
      const note = notes.find((n) => n.id === id);
      if (!note) throw new Error(`note not found: ${id}`);
      return analyzeVoiceBlocks(
        note.id,
        note.blocks.map((b) => ({ id: b.id, kind: b.kind ?? "plain", text: b.text })),
      );
    },
    async voiceVault() {
      const entries = notes.map((n) => ({
        noteId: n.id,
        title: n.title,
        updatedMs: n.updated_ms,
        report: analyzeVoiceBlocks(
          n.id,
          n.blocks.map((b) => ({ id: b.id, kind: b.kind ?? "plain", text: b.text })),
        ),
      }));
      return rollupVaultVoice(entries);
    },
    async quoteInsert(input: QuoteInsertInput) {
      const block = await thought.insertQuote(
        input.note,
        input.text,
        input.source ?? null,
        input.synthesis ?? null,
        input.after ?? null,
      );
      if (input.annotation && input.source?.source_id) {
        const stream = notes.find((n) => n.id === input.note) ?? notes.find((n) => n.title === input.note);
        try {
          await library.sourceAnnotate({
            source_id: input.source.source_id,
            block_id: input.annotation.block_id,
            start: input.annotation.start,
            end: input.annotation.end,
            quote: input.text,
            kind: "note",
            note: `Quoted in [[${stream?.title ?? "a stream"}]]`,
            target_block_id: block.id,
          });
        } catch {
          /* the quote itself is already in the stream */
        }
      }
      return block;
    },
    async quoteConvert(note: string, blockId: string, input: QuoteConvertInput) {
      const block = await thought.quoteBlock(note, blockId, input.source ?? null);
      if (input.annotation && input.source?.source_id) {
        const stream = notes.find((n) => n.id === note) ?? notes.find((n) => n.title === note);
        try {
          await library.sourceAnnotate({
            source_id: input.source.source_id,
            block_id: input.annotation.block_id,
            start: input.annotation.start,
            end: input.annotation.end,
            quote: block.text,
            kind: "note",
            note: `Quoted in [[${stream?.title ?? "a stream"}]]`,
            target_block_id: block.id,
          });
        } catch {
          /* the quote itself is already in the stream */
        }
      }
      return block;
    },
    thought,
  };
  return backend;
}
