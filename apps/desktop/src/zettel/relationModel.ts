// Typed relations made human: the seven everyday verbs, the legacy kinds the
// vault already stores, inline "contradicts [[X]]" shorthand, text-cue
// suggestions, note search, and the grouping helpers shared by the note strip,
// the rail, the Connections panel, the Canopy hover card and the unit tests.
//
// W67 — the vocabulary itself lives in one place, `data/relations.json`, read
// here and by `crates/aswattha-core/src/relations.rs`, so a relation reads the
// same in the core, the Canopy, the local tree and the note.

import vocabulary from "../../../../data/relations.json";
import type { IconName } from "../lib/icons";
import type { GraphEdge, NoteSummary } from "../lib/types";
import type { Relation } from "./states";

export type RelationDirection = "forward" | "mutual";

export interface RelationMeta {
  id: string;
  /** Outgoing verb: "this note ___ that note". */
  verb: string;
  /** Incoming phrasing: "this note ___ that note" read from the target. */
  inverse: string;
  /** CSS colour (a palette-B theme token, so day/night adapt). */
  hue: string;
  /** The palette-B token name (e.g. "--green"). */
  token: string;
  /** Night hex for the graph renderers. */
  hex: string;
  /** Day hex for canvas renderers. */
  hexDay: string;
  /** One glyph that stands for the relation wherever an edge is read. */
  glyph: string;
  icon: IconName;
  /** Arrow reads one way, or the same verb both ways. */
  direction: RelationDirection;
  /** One of the seven everyday verbs offered first. */
  palette: boolean;
  group: string;
  /** One line of plain meaning: "A is evidence for B". */
  hint: string;
}

interface VocabRow {
  id: string;
  verb: string;
  inverse: string;
  glyph: string;
  icon: string;
  hue: string;
  night: string;
  day: string;
  direction: string;
  palette: boolean;
  group: string;
  hint: string;
  aliases?: string[];
}

const ROWS = (vocabulary as { relations: VocabRow[] }).relations;

function foldKind(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const META: RelationMeta[] = ROWS.map((r) => ({
  id: r.id,
  verb: r.verb,
  inverse: r.inverse,
  hue: "var(" + r.hue + ")",
  token: r.hue,
  hex: r.night,
  hexDay: r.day,
  glyph: r.glyph,
  icon: r.icon as IconName,
  direction: r.direction === "forward" ? "forward" : "mutual",
  palette: !!r.palette,
  group: r.group,
  hint: r.hint,
}));

/** The one-tap palette, in the order a person scans it. */
export const RELATION_PALETTE: RelationMeta[] = META.filter((m) => m.palette);

/** Every canonical relation: the everyday verbs, the legacy kinds, then the neutral `related`. */
export const ALL_RELATIONS: RelationMeta[] = META;

const BY_ID = new Map<string, RelationMeta>();
const ALIASES: Record<string, string> = {};
for (let i = 0; i < META.length; i++) {
  BY_ID.set(META[i].id, META[i]);
  ALIASES[foldKind(META[i].id)] = META[i].id;
  for (const a of ROWS[i].aliases ?? []) ALIASES[foldKind(a)] = META[i].id;
}

/** Every stored synonym mapped onto its canonical id. */
export const RELATION_ALIASES: Record<string, string> = { ...ALIASES };

/** The neutral untyped relation a plain wikilink falls back to. */
export const NEUTRAL_RELATION: RelationMeta = BY_ID.get("related") ?? {
  id: "related",
  verb: "relates to",
  inverse: "related from",
  hue: "var(--dim)",
  token: "--dim",
  hex: "#a6a299",
  hexDay: "#575043",
  glyph: "∼",
  icon: "link",
  direction: "mutual",
  palette: false,
  group: "associative",
  hint: "A and B belong together — pick a sharper type if one fits",
};

/** Normalise any stored or typed kind onto its canonical id. */
export function normaliseKind(kind: string): string {
  const folded = foldKind(kind);
  if (!folded) return NEUTRAL_RELATION.id;
  if (BY_ID.has(folded)) return folded;
  return ALIASES[folded] ?? folded;
}

function unknownMeta(kind: string): RelationMeta {
  const label = kind.trim() || NEUTRAL_RELATION.verb;
  return {
    id: foldKind(kind) || NEUTRAL_RELATION.id,
    verb: label,
    inverse: label,
    hue: "var(--dim)",
    token: "--dim",
    hex: "#a6a299",
    hexDay: "#575043",
    glyph: "∼",
    icon: "link",
    direction: "mutual",
    palette: false,
    group: "associative",
    hint: "A relation written in your own words",
  };
}

export function relationInfo(kind: string): RelationMeta {
  const hit = BY_ID.get(normaliseKind(kind));
  return hit ?? unknownMeta(kind);
}

/** A plain `[[wikilink]]` (or an empty kind) is the untyped link. */
export function isUntyped(kind: string | null | undefined): boolean {
  const k = foldKind(kind ?? "");
  return k === "" || k === "link" || k === "links";
}

/**
 * How an edge reads: a typed relation's own meta, and the neutral `relates to`
 * for a plain link, so no edge ever shows as a bare line with no meaning.
 */
export function displayMeta(kind: string | null | undefined): RelationMeta {
  if (isUntyped(kind) || isInferred(kind)) return NEUTRAL_RELATION;
  return relationInfo(kind ?? "");
}

/** The wording for reading a relation: verb outgoing, inverse incoming. */
export function relationRead(kind: string | null | undefined, incoming: boolean): string {
  const meta = displayMeta(kind);
  return incoming ? meta.inverse : meta.verb;
}

/** The plain sentence: "this note — supports → that note" (inverse when incoming). */
export function relationSentence(
  meta: RelationMeta,
  thisTitle: string,
  thatTitle: string,
  incoming: boolean,
): string {
  return thisTitle.trim() + " — " + (incoming ? meta.inverse : meta.verb) + " → " + thatTitle.trim();
}

/** The same meta read from the other end (used for incoming rows). */
export function invertedMeta(meta: RelationMeta): RelationMeta {
  return { ...meta, verb: meta.inverse, inverse: meta.verb };
}

/** True when a Gardener suggestion (dashed) is not yet a typed relation. */
export function isInferred(kind: string | null | undefined, origin?: string | null): boolean {
  if (origin === "inferred") return true;
  const k = foldKind(kind ?? "");
  return k === "bond" || k === "similar" || k === "suggested";
}

/** Everything on a graph edge that is not a plain wikilink is a typed relation. */
export function isRelationKind(kind: string): boolean {
  const k = kind.trim().toLowerCase();
  return k !== "" && k !== "link";
}

export function paletteOrder(kind: string): number {
  const id = relationInfo(kind).id;
  const i = RELATION_PALETTE.findIndex((m) => m.id === id);
  return i === -1 ? RELATION_PALETTE.length : i;
}

/** Suggested relation first, the rest in palette order. */
export function orderedPalette(suggestedId: string): RelationMeta[] {
  const first = RELATION_PALETTE.find((m) => m.id === suggestedId);
  return first ? [first, ...RELATION_PALETTE.filter((m) => m.id !== suggestedId)] : [...RELATION_PALETTE];
}

/** Every type: the suggested one first, then the everyday verbs, then the legacy kinds, then `relates to`. */
export function orderedKinds(suggestedId: string): RelationMeta[] {
  const first = ALL_RELATIONS.find((m) => m.id === suggestedId && m.palette);
  const pal = orderedPalette(suggestedId).filter((m) => m.id !== first?.id);
  const rest = ALL_RELATIONS.filter((m) => !m.palette && m.id !== NEUTRAL_RELATION.id);
  return [...(first ? [first] : []), ...pal, ...rest, NEUTRAL_RELATION];
}

/** Search the typed list: matches the verb, its inverse, the id, the group and the glyph. */
export function searchKinds(query: string, excludeNeutral = false): RelationMeta[] {
  const q = query.trim().toLowerCase();
  const pool = ALL_RELATIONS.filter((m) => !(excludeNeutral && m.id === NEUTRAL_RELATION.id));
  if (!q) return [...pool];
  const hits: Array<{ m: RelationMeta; score: number }> = [];
  for (const m of pool) {
    const verb = m.verb.toLowerCase();
    const inv = m.inverse.toLowerCase();
    let score = 0;
    if (m.id === q || verb === q || inv === q) score = 100;
    else if (verb.startsWith(q) || inv.startsWith(q) || m.id.startsWith(q)) score = 80;
    else if (verb.includes(q) || inv.includes(q) || m.id.includes(q)) score = 50;
    else if (m.group.includes(q) || m.hint.toLowerCase().includes(q)) score = 20;
    else if (q.length === 1 && m.glyph === q) score = 30;
    if (score > 0) hits.push({ m, score });
  }
  hits.sort((a, b) => b.score - a.score || Number(b.m.palette) - Number(a.m.palette));
  return hits.map((h) => h.m);
}

// ── Inline shorthand: "contradicts [[X]]" in the note body ──────────────────

const INLINE_PHRASES: Array<[string, string]> = [
  ["is an example of", "exemplifies"],
  ["is a special case of", "special-case-of"],
  ["is a prerequisite of", "prerequisite-of"],
  ["for example", "exemplifies"],
  ["for instance", "exemplifies"],
  ["example of", "exemplifies"],
  ["an example of", "exemplifies"],
  ["special case of", "special-case-of"],
  ["prerequisite of", "prerequisite-of"],
  ["builds upon", "expands"],
  ["builds on", "expands"],
  ["elaborates on", "expands"],
  ["contrasts with", "contrasts"],
  ["inspired by", "inspired-by"],
  ["inspired-by", "inspired-by"],
  ["inspired_by", "inspired-by"],
  ["derives from", "derives"],
  ["same as", "same"],
  ["e.g.", "exemplifies"],
  ["example", "exemplifies"],
  ["examples", "exemplifies"],
  ["exemplifies", "exemplifies"],
  ["contradicts", "contradicts"],
  ["contradict", "contradicts"],
  ["supports", "supports"],
  ["questions", "questions"],
  ["question", "questions"],
  ["expands", "expands"],
  ["expand", "expands"],
  ["extends", "expands"],
  ["extend", "expands"],
  ["implements", "implements"],
  ["implement", "implements"],
  ["contrasts", "contrasts"],
  ["contrast", "contrasts"],
  ["grounds", "grounds"],
  ["derives", "derives"],
  ["answers", "answers"],
  ["answer", "answers"],
  ["causes", "causes"],
  ["cause", "causes"],
  ["refines", "refines"],
  ["refine", "refines"],
  ["generalises", "generalises"],
  ["generalizes", "generalises"],
  ["cites", "cites"],
  ["cite", "cites"],
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function phraseRegex(phrase: string): RegExp {
  const body = escapeRegExp(phrase).replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|[\\s([{"'“”‘’.,;:!?—–-])${body}\\s*[:,\\-–—]?\\s*$`, "i");
}

const PHRASE_MATCHERS = [...INLINE_PHRASES]
  .sort((a, b) => b[0].length - a[0].length)
  .map(([phrase, kind]) => ({ kind, re: phraseRegex(phrase) }));

export function wikilinkTarget(inner: string): string {
  return inner.split("|")[0].split("#")[0].trim();
}

/**
 * Read relations written straight into prose: a verb immediately before a
 * wikilink ("contradicts [[X]]", "example: [[X]]", "inspired by [[X]]").
 * Only phrases that sit right before the link count; ordinary prose is ignored.
 */
export function extractInlineRelations(text: string): Relation[] {
  const out: Relation[] = [];
  if (!text || !text.includes("[[")) return out;
  const re = /\[\[([^\[\]\n]+?)\]\]/g;
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const target = wikilinkTarget(m[1]);
    if (!target) continue;
    const lineStart = text.lastIndexOf("\n", m.index - 1) + 1;
    const before = text.slice(lineStart, m.index);
    if (!before.trim()) continue;
    const hit = PHRASE_MATCHERS.find((p) => p.re.test(before));
    if (!hit) continue;
    const key = `${hit.kind}::${target.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: hit.kind, target });
  }
  return out;
}

export interface MergeResult {
  all: Relation[];
  added: Relation[];
}

/**
 * Fold inline shorthand into the stored relations without duplicating an
 * existing bond (same kind family + same resolved note). Targets are written
 * as the note's real title when one resolves, so frontmatter stays tidy.
 */
export function mergeInlineRelations(
  existing: Relation[],
  inline: Relation[],
  resolve: (target: string) => NoteSummary | null,
  selfId?: string,
): MergeResult {
  const keyOf = (kind: string, target: string): string => {
    const res = resolve(target);
    const id = res ? `id:${res.id}` : `t:${target.trim().toLowerCase()}`;
    return `${relationInfo(kind).id}::${id}`;
  };
  const seen = new Set<string>();
  const all: Relation[] = [];
  for (const r of existing) {
    all.push({ kind: r.kind, target: r.target });
    seen.add(keyOf(r.kind, r.target));
  }
  const added: Relation[] = [];
  for (const r of inline) {
    const res = resolve(r.target);
    if (selfId && res?.id === selfId) continue;
    const target = res ? res.title : r.target.trim();
    if (!target) continue;
    const key = keyOf(r.kind, target);
    if (seen.has(key)) continue;
    seen.add(key);
    const rel = { kind: r.kind, target };
    all.push(rel);
    added.push(rel);
  }
  return { all, added };
}

// ── Note search for "Which note?" ───────────────────────────────────────────

export function searchNotes(notes: NoteSummary[], query: string, excludeId?: string, limit = 7): NoteSummary[] {
  const q = query.trim().toLowerCase();
  const pool = notes.filter((n) => n.id !== excludeId);
  if (!q) return pool.slice().sort((a, b) => b.updated_ms - a.updated_ms).slice(0, limit);
  const tokens = q.split(/\s+/).filter(Boolean);
  const wordStart = new RegExp(`(^|[\\s\\-_/.,:;()])${escapeRegExp(q)}`);
  const scored: Array<{ n: NoteSummary; score: number }> = [];
  for (const n of pool) {
    const title = n.title.toLowerCase();
    let score = 0;
    if (title === q) score = 100;
    else if (title.startsWith(q)) score = 80;
    else if (wordStart.test(title)) score = 60;
    else if (title.includes(q)) score = 40;
    else if (tokens.length > 1 && tokens.every((t) => title.includes(t))) score = 35;
    else if (n.aliases.some((a) => a.toLowerCase().includes(q))) score = 30;
    else if (n.path.toLowerCase().includes(q)) score = 20;
    else if (n.tags.some((t) => t.toLowerCase().includes(q))) score = 10;
    if (score > 0) scored.push({ n, score });
  }
  scored.sort((a, b) => b.score - a.score || b.n.updated_ms - a.n.updated_ms);
  return scored.slice(0, limit).map((s) => s.n);
}

// ── Suggesting the most likely relation from the note's own words ───────────

interface Cue {
  kind: string;
  re: RegExp;
  weight: number;
  label: string;
}

const CUES: Cue[] = [
  { kind: "supports", re: /\bbecause\b/gi, weight: 2, label: "because" },
  { kind: "supports", re: /\bevidence\b/gi, weight: 2, label: "evidence" },
  { kind: "supports", re: /\bconfirms?\b/gi, weight: 2, label: "confirms" },
  { kind: "supports", re: /\bsupports?\b/gi, weight: 2, label: "supports" },
  { kind: "supports", re: /\bproves?\b/gi, weight: 2, label: "proves" },
  { kind: "supports", re: /\bshows that\b/gi, weight: 2, label: "shows that" },
  { kind: "supports", re: /\btherefore\b/gi, weight: 2, label: "therefore" },
  { kind: "supports", re: /\bthus\b/gi, weight: 2, label: "thus" },
  { kind: "supports", re: /\bdemonstrates?\b/gi, weight: 2, label: "demonstrates" },
  { kind: "supports", re: /\bvalidates?\b/gi, weight: 2, label: "validates" },
  { kind: "supports", re: /\b(agrees?|as shown)\b/gi, weight: 1, label: "agrees" },
  { kind: "contradicts", re: /\bhowever\b/gi, weight: 2, label: "however" },
  { kind: "contradicts", re: /\bwrong\b/gi, weight: 2, label: "wrong" },
  { kind: "contradicts", re: /\bfalse\b/gi, weight: 2, label: "false" },
  { kind: "contradicts", re: /\bcontradicts?\b/gi, weight: 2, label: "contradicts" },
  { kind: "contradicts", re: /\bdisagrees?\b/gi, weight: 2, label: "disagrees" },
  { kind: "contradicts", re: /\bcontrary\b/gi, weight: 2, label: "contrary" },
  { kind: "contradicts", re: /\brefutes?\b/gi, weight: 2, label: "refutes" },
  { kind: "contradicts", re: /\bnot true\b/gi, weight: 2, label: "not true" },
  { kind: "contradicts", re: /\bcounterexample\b/gi, weight: 2, label: "counterexample" },
  { kind: "contradicts", re: /\bmisleading\b/gi, weight: 2, label: "misleading" },
  { kind: "contradicts", re: /\b(but|yet|nevertheless|actually|instead)\b/gi, weight: 1, label: "but" },
  { kind: "expands", re: /\bexpands?\b/gi, weight: 2, label: "expands" },
  { kind: "expands", re: /\bextends?\b/gi, weight: 2, label: "extends" },
  { kind: "expands", re: /\b(builds?|built|building) (on|upon)\b/gi, weight: 2, label: "builds on" },
  { kind: "expands", re: /\belaborates?\b/gi, weight: 2, label: "elaborates" },
  { kind: "expands", re: /\badds? to\b/gi, weight: 2, label: "adds to" },
  { kind: "expands", re: /\b(furthermore|moreover|goes further)\b/gi, weight: 2, label: "moreover" },
  { kind: "expands", re: /\b(also|beyond)\b/gi, weight: 1, label: "also" },
  { kind: "questions", re: /\bhow come\b/gi, weight: 2, label: "how come" },
  { kind: "questions", re: /\b(doubts?|wonders?|unclear)\b/gi, weight: 2, label: "doubt" },
  { kind: "questions", re: /\bquestions?\b/gi, weight: 2, label: "questions" },
  { kind: "questions", re: /\b(why|whether|maybe)\b/gi, weight: 1, label: "why" },
  { kind: "questions", re: /\?/g, weight: 1, label: "?" },
  { kind: "exemplifies", re: /\b(for example|for instance|such as)\b/gi, weight: 2, label: "for example" },
  { kind: "exemplifies", re: /\be\.g\./gi, weight: 2, label: "e.g." },
  { kind: "exemplifies", re: /\b(examples?|illustrates?)\b/gi, weight: 2, label: "example" },
  { kind: "exemplifies", re: /\bsay,/gi, weight: 1, label: "say," },
  { kind: "inspired-by", re: /\binspired by\b/gi, weight: 3, label: "inspired by" },
  { kind: "inspired-by", re: /\binspired\b/gi, weight: 2, label: "inspired" },
  { kind: "inspired-by", re: /\b(borrowed|drew on|draws on|based on|after reading)\b/gi, weight: 2, label: "based on" },
  { kind: "implements", re: /\b(implements?|implemented|in practice|in code|make it real|realise|realize|prototype|ships?|shipped|coded?)\b/gi, weight: 2, label: "implements" },
  { kind: "implements", re: /\b(build|built|builds|building)\b(?!\s+(?:on|upon))/gi, weight: 1, label: "build" },
];

export interface RelationSuggestion {
  kind: string;
  meta: RelationMeta;
  score: number;
  cue: string | null;
}

/**
 * Pick the most likely relation from simple text cues in the note (and, at
 * half weight, the target's title). Ties fall back to palette order, and a
 * note with no cues suggests "supports".
 */
export function suggestRelation(text: string, targetTitle = ""): RelationSuggestion {
  const scores = new Map<string, number>();
  const cues = new Map<string, string>();
  const count = (s: string, re: RegExp): number => {
    if (!s) return 0;
    const m = s.match(re);
    return m ? Math.min(3, m.length) : 0;
  };
  for (const c of CUES) {
    const n = count(text || "", c.re) + count(targetTitle || "", c.re) * 0.5;
    if (n <= 0) continue;
    const id = relationInfo(c.kind).id;
    scores.set(id, (scores.get(id) ?? 0) + n * c.weight);
    if (!cues.has(id)) cues.set(id, c.label);
  }
  let kind = "supports";
  let best = 0;
  for (const m of RELATION_PALETTE) {
    const s = scores.get(m.id) ?? 0;
    if (s > best) {
      best = s;
      kind = m.id;
    }
  }
  return { kind, meta: relationInfo(kind), score: best, cue: best > 0 ? cues.get(kind) ?? null : null };
}

// ── Grouping for the rail, the strip and the Canopy hover card ──────────────

export interface OutgoingTarget {
  kind: string;
  target: string;
  resolved: NoteSummary | null;
}

export interface OutgoingGroup {
  id: string;
  meta: RelationMeta;
  count: number;
  targets: OutgoingTarget[];
}

export function outgoingGroups(relations: Relation[], resolve: (target: string) => NoteSummary | null): OutgoingGroup[] {
  const groups = new Map<string, OutgoingGroup>();
  for (const r of relations) {
    const meta = relationInfo(r.kind);
    let g = groups.get(meta.id);
    if (!g) {
      g = { id: meta.id, meta, count: 0, targets: [] };
      groups.set(meta.id, g);
    }
    const resolved = resolve(r.target);
    const key = resolved ? `id:${resolved.id}` : `t:${r.target.trim().toLowerCase()}`;
    if (g.targets.some((t) => (t.resolved ? `id:${t.resolved.id}` : `t:${t.target.trim().toLowerCase()}`) === key)) continue;
    g.targets.push({ kind: r.kind, target: r.target, resolved });
    g.count = g.targets.length;
  }
  return [...groups.values()].sort((a, b) => paletteOrder(a.id) - paletteOrder(b.id));
}

export interface RelationLink {
  kind: string;
  meta: RelationMeta;
  noteId: string;
  title: string;
  count: number;
}

export interface IncomingGroup {
  id: string;
  meta: RelationMeta;
  count: number;
  sources: RelationLink[];
}

export function incomingGroups(
  edges: GraphEdge[],
  noteId: string,
  titleOf: (id: string) => string | undefined,
): IncomingGroup[] {
  const map = new Map<string, { meta: RelationMeta; sources: Map<string, RelationLink> }>();
  for (const e of edges) {
    if (e.to !== noteId || e.from === noteId || !isRelationKind(e.kind)) continue;
    const meta = relationInfo(e.kind);
    let g = map.get(meta.id);
    if (!g) {
      g = { meta, sources: new Map() };
      map.set(meta.id, g);
    }
    const prev = g.sources.get(e.from);
    if (prev) prev.count += Math.max(1, e.count || 1);
    else
      g.sources.set(e.from, {
        kind: e.kind,
        meta,
        noteId: e.from,
        title: titleOf(e.from) ?? e.from,
        count: Math.max(1, e.count || 1),
      });
  }
  return [...map.values()]
    .map((g) => ({
      id: g.meta.id,
      meta: g.meta,
      count: g.sources.size,
      sources: [...g.sources.values()].sort((a, b) => a.title.localeCompare(b.title)),
    }))
    .sort((a, b) => b.count - a.count || paletteOrder(a.id) - paletteOrder(b.id));
}

export interface NodeRelations {
  outgoing: RelationLink[];
  incoming: RelationLink[];
}

/** Outgoing + incoming typed relations for one graph node (hover card). */
export function nodeRelations(
  noteId: string,
  edges: GraphEdge[],
  titleOf: (id: string) => string | undefined,
): NodeRelations {
  const out = new Map<string, RelationLink>();
  const inc = new Map<string, RelationLink>();
  const add = (map: Map<string, RelationLink>, e: GraphEdge, otherId: string) => {
    const meta = relationInfo(e.kind);
    const key = `${meta.id}:${otherId}`;
    const prev = map.get(key);
    if (prev) prev.count += Math.max(1, e.count || 1);
    else
      map.set(key, {
        kind: e.kind,
        meta,
        noteId: otherId,
        title: titleOf(otherId) ?? otherId,
        count: Math.max(1, e.count || 1),
      });
  };
  for (const e of edges) {
    if (!isRelationKind(e.kind)) continue;
    if (e.from === noteId && e.to !== noteId) add(out, e, e.to);
    else if (e.to === noteId && e.from !== noteId) add(inc, e, e.from);
  }
  const order = (a: RelationLink, b: RelationLink) =>
    paletteOrder(a.meta.id) - paletteOrder(b.meta.id) || a.title.localeCompare(b.title);
  return { outgoing: [...out.values()].sort(order), incoming: [...inc.values()].sort(order) };
}
