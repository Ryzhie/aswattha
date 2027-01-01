// W68 — deterministic concept detection for the browser demo vault.
//
// Mirrors the Rust core (`crates/aswattha-core/src/concepts.rs`): a weighted
// note graph (explicit relations weigh most, links next, inferred bonds less,
// semantic similarity above a floor adds its own weight), deterministic
// greedy modularity, twig pruning, and an integration / distinctness score.
// No RNG, no Map-order dependence, stable tie-breaks.

export interface DetectNote {
  id: string;
  title: string;
  path?: string;
  tags: string[];
  terms?: string[];
}

export interface DetectEdge {
  from: string;
  to: string;
  kind: string;
}

export interface DetectScore {
  integration: number;
  density: number;
  coherence: number;
  distinctness: number;
  internal_relations: number;
  internal_echoes: number;
  cut_to_outside: number;
  assessed_ms: number;
}

export interface DetectCluster {
  members: string[];
  score: DetectScore;
}

export const CONCEPT_WEIGHTS = {
  relation: 1.0,
  link: 0.55,
  inferred: 0.2,
  semanticMax: 0.45,
  semanticFloor: 0.6,
  minTie: 0.25,
};

export const CONCEPT_BARS = {
  minMembers: 3,
  minIntegration: 0.5,
  minDistinctness: 0.6,
  autoIntegration: 0.62,
  autoDistinctness: 0.68,
};

const round4 = (v: number) => Math.round(v * 10000) / 10000;

interface Tie {
  relation: string | null;
  link: boolean;
  inferred: boolean;
  similarity: number;
  weight: number;
}

export interface ConceptGraph {
  notes: DetectNote[];
  index: Map<string, number>;
  ties: Map<string, Tie>;
}

const tieKey = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`;

function classifyKind(kind: string): { cls: "link" | "relation" | "inferred"; rel: string | null } {
  const k = (kind || "").trim().toLowerCase();
  if (!k || k === "link" || k === "wikilink" || k === "reference") return { cls: "link", rel: null };
  if (k === "bond" || k === "similar" || k === "contrasts" || k === "bonds") return { cls: "inferred", rel: null };
  return { cls: "relation", rel: k };
}

export function buildConceptGraph(
  notes: DetectNote[],
  edges: DetectEdge[],
  vectors?: Map<string, number[]>,
): ConceptGraph {
  const sorted = [...notes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const index = new Map<string, number>();
  sorted.forEach((n, i) => index.set(n.id, i));
  const ties = new Map<string, Tie>();
  const touch = (a: number, b: number): Tie => {
    const key = tieKey(a, b);
    let t = ties.get(key);
    if (!t) {
      t = { relation: null, link: false, inferred: false, similarity: 0, weight: 0 };
      ties.set(key, t);
    }
    return t;
  };
  for (const e of edges) {
    const ia = index.get(e.from);
    const ib = index.get(e.to);
    if (ia === undefined || ib === undefined || ia === ib) continue;
    const { cls, rel } = classifyKind(e.kind);
    const t = touch(ia, ib);
    if (cls === "relation") {
      if (!t.relation) t.relation = rel;
    } else if (cls === "link") t.link = true;
    else t.inferred = true;
  }
  if (vectors && vectors.size > 0) {
    const embedded: number[] = [];
    sorted.forEach((n, i) => {
      if (vectors.has(n.id)) embedded.push(i);
    });
    const cos = (a: number[], b: number[]) => {
      const n = Math.min(a.length, b.length);
      let dot = 0;
      let na = 0;
      let nb = 0;
      for (let i = 0; i < n; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
      }
      return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
    };
    for (let x = 0; x < embedded.length; x++) {
      for (let y = x + 1; y < embedded.length; y++) {
        const a = embedded[x];
        const b = embedded[y];
        const va = vectors.get(sorted[a].id)!;
        const vb = vectors.get(sorted[b].id)!;
        const c = cos(va, vb);
        if (!Number.isFinite(c) || c < CONCEPT_WEIGHTS.semanticFloor) continue;
        const t = touch(a, b);
        t.similarity = Math.max(t.similarity, c);
      }
    }
  }
  for (const [key, t] of [...ties.entries()]) {
    const base = t.relation ? CONCEPT_WEIGHTS.relation : t.link ? CONCEPT_WEIGHTS.link : t.inferred ? CONCEPT_WEIGHTS.inferred : 0;
    const sem =
      t.similarity >= CONCEPT_WEIGHTS.semanticFloor
        ? CONCEPT_WEIGHTS.semanticMax *
          Math.min(1, Math.max(0, (t.similarity - CONCEPT_WEIGHTS.semanticFloor) / (1 - CONCEPT_WEIGHTS.semanticFloor)))
        : 0;
    t.weight = Math.min(1, base + sem);
    if (t.weight < 0.05) ties.delete(key);
  }
  return { notes: sorted, index, ties };
}

export function adjacency(g: ConceptGraph): Array<Array<[number, number]>> {
  const adj: Array<Array<[number, number]>> = g.notes.map(() => []);
  for (const [key, t] of g.ties) {
    if (t.weight < CONCEPT_WEIGHTS.minTie) continue;
    const [a, b] = key.split(":").map(Number);
    adj[a].push([b, t.weight]);
    adj[b].push([a, t.weight]);
  }
  for (const list of adj) list.sort((x, y) => x[0] - y[0]);
  return adj;
}

/** Greedy agglomerative modularity, deterministic tie-breaks. */
export function greedyModularity(n: number, edges: Array<[number, number, number]>): number[] {
  if (n === 0) return [];
  const tot = new Array<number>(n).fill(0);
  const cadj: Array<Map<number, number>> = Array.from({ length: n }, () => new Map());
  const members: Array<Set<number>> = Array.from({ length: n }, (_, i) => new Set([i]));
  let m2 = 0;
  for (const [a, b, w] of edges) {
    if (a === b || a >= n || b >= n || !(w > 0)) continue;
    cadj[a].set(b, (cadj[a].get(b) ?? 0) + w);
    cadj[b].set(a, (cadj[b].get(a) ?? 0) + w);
    tot[a] += w;
    tot[b] += w;
    m2 += 2 * w;
  }
  if (m2 <= 0) return Array.from({ length: n }, (_, i) => i);
  for (;;) {
    let best: { gain: number; a: number; b: number } | null = null;
    const sortedA = cadj.map((_, i) => i);
    for (const a of sortedA) {
      const keys = [...cadj[a].keys()].sort((x, y) => x - y);
      for (const b of keys) {
        if (b <= a || members[b].size === 0 || members[a].size === 0) continue;
        const w = cadj[a].get(b) ?? 0;
        const gain = w - (tot[a] * tot[b]) / m2;
        if (gain > 1e-12 && (!best || gain > best.gain + 1e-12)) best = { gain, a, b };
      }
    }
    if (!best) break;
    const { a, b } = best;
    for (const [x, w] of [...cadj[b].entries()]) {
      cadj[x].delete(b);
      if (x !== a) {
        cadj[a].set(x, (cadj[a].get(x) ?? 0) + w);
        cadj[x].set(a, (cadj[x].get(a) ?? 0) + w);
      }
    }
    cadj[b].clear();
    cadj[a].delete(b);
    tot[a] += tot[b];
    tot[b] = 0;
    for (const node of members[b]) members[a].add(node);
    members[b].clear();
  }
  const labels = new Array<number>(n).fill(0);
  members.forEach((set, rep) => {
    for (const node of set) labels[node] = rep;
  });
  return labels;
}

function pruneCluster(adj: Array<Array<[number, number]>>, members: number[]): number[] {
  const set = new Set(members);
  for (;;) {
    let drop = -1;
    for (const i of [...set].sort((x, y) => x - y)) {
      let inner = 0;
      let outer = 0;
      let innerN = 0;
      for (const [j, w] of adj[i] ?? []) {
        if (set.has(j)) {
          inner += w;
          innerN += 1;
        } else outer += w;
      }
      const share = inner + outer > 0 ? inner / (inner + outer) : 0;
      if (innerN < 2 || share < 0.25) {
        drop = i;
        break;
      }
    }
    if (drop < 0) break;
    set.delete(drop);
  }
  return [...set].sort((x, y) => x - y);
}

export function scoreCluster(g: ConceptGraph, adj: Array<Array<[number, number]>>, members: number[]): DetectScore {
  const n = members.length;
  const set = new Set(members);
  let wIn = 0;
  let relations = 0;
  let echoes = 0;
  for (let x = 0; x < n; x++) {
    for (let y = x + 1; y < n; y++) {
      const t = g.ties.get(tieKey(members[x], members[y]));
      if (!t) continue;
      wIn += t.weight;
      if (t.relation || t.link) relations += 1;
      else if (t.similarity >= CONCEPT_WEIGHTS.semanticFloor) echoes += 1;
    }
  }
  const pairs = n >= 2 ? (n * (n - 1)) / 2 : 1;
  const density = Math.min(1, Math.max(0, wIn / pairs));
  const densityScore = Math.min(1, Math.max(0, (density - 0.3) / 0.55));
  const integration = densityScore;
  let wOut = 0;
  for (const i of set) {
    for (const [j, w] of adj[i] ?? []) {
      if (!set.has(j)) wOut += w;
    }
  }
  const distinctness = wIn + wOut > 0 ? Math.min(1, Math.max(0, wIn / (wIn + wOut))) : 0;
  return {
    integration: round4(integration),
    density: round4(density),
    coherence: 0,
    distinctness: round4(distinctness),
    internal_relations: relations,
    internal_echoes: echoes,
    cut_to_outside: round4(wOut),
    assessed_ms: Date.now(),
  };
}

export function detectClusters(g: ConceptGraph): DetectCluster[] {
  const n = g.notes.length;
  if (n < CONCEPT_BARS.minMembers) return [];
  const adj = adjacency(g);
  const edges: Array<[number, number, number]> = [];
  for (const [key, t] of g.ties) {
    if (t.weight < CONCEPT_WEIGHTS.minTie) continue;
    const [a, b] = key.split(":").map(Number);
    edges.push([a, b, t.weight]);
  }
  if (edges.length === 0) return [];
  const labels = greedyModularity(n, edges);
  const groups = new Map<number, number[]>();
  labels.forEach((c, i) => {
    const list = groups.get(c) ?? [];
    list.push(i);
    groups.set(c, list);
  });
  const out: DetectCluster[] = [];
  for (const group of groups.values()) {
    if (group.length < CONCEPT_BARS.minMembers) continue;
    const pruned = pruneCluster(adj, group);
    if (pruned.length < CONCEPT_BARS.minMembers) continue;
    const score = scoreCluster(g, adj, pruned);
    if (score.integration < CONCEPT_BARS.minIntegration || score.distinctness < CONCEPT_BARS.minDistinctness) continue;
    out.push({ members: pruned.map((i) => g.notes[i].id), score });
  }
  out.sort(
    (a, b) =>
      b.score.integration - a.score.integration ||
      b.score.distinctness - a.score.distinctness ||
      (a.members.join() < b.members.join() ? -1 : 1),
  );
  return out;
}

export function autoAdopts(c: DetectCluster): boolean {
  return (
    c.members.length >= CONCEPT_BARS.minMembers &&
    c.score.integration >= CONCEPT_BARS.autoIntegration &&
    c.score.distinctness >= CONCEPT_BARS.autoDistinctness
  );
}

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "what", "why", "how", "are", "was", "were", "not",
  "but", "its", "it's", "you", "your", "our", "out", "one", "two", "has", "have", "can", "does", "did", "than",
  "then", "them", "they", "their", "when", "where", "which", "who", "will", "would", "should", "could", "about",
  "over", "under", "more", "most", "less", "some", "any", "all", "each", "every", "without", "through", "between",
]);

export function contentTerms(text: string): string[] {
  const out: string[] = [];
  for (const raw of (text || "").toLowerCase().split(/[^a-z0-9']+/)) {
    const w = raw.replace(/^'+|'+$/g, "");
    if (w.length < 3 || STOP.has(w)) continue;
    const stem = w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
    if (!out.includes(stem)) out.push(stem);
  }
  return out;
}

/** Suggest a name from the members (shared tag, shared term, then titles). */
export function suggestConceptName(
  g: ConceptGraph,
  members: number[],
  taken: Set<string> = new Set(),
): string {
  const titleCase = (raw: string) =>
    raw
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  const tagCounts = new Map<string, number>();
  for (const i of members) {
    const seen = new Set<string>();
    for (const t of g.notes[i].tags ?? []) {
      const norm = t.trim().replace(/^#/, "").toLowerCase();
      if (norm) seen.add(norm);
    }
    for (const t of seen) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
  }
  const full = members.length;
  const shared = [...tagCounts.entries()]
    .filter(([, c]) => c === full)
    .map(([t]) => t)
    .sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  for (const tag of shared) {
    const name = titleCase(tag);
    if (name && !taken.has(name.toLowerCase())) return name;
  }
  const termCounts = new Map<string, number>();
  for (const i of members) {
    const seen = new Set<string>(g.notes[i].terms ?? []);
    for (const t of seen) termCounts.set(t, (termCounts.get(t) ?? 0) + 1);
  }
  const ranked = [...termCounts.entries()].sort(
    (a, b) => b[1] - a[1] || b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1),
  );
  for (const [term, count] of ranked) {
    if (count * 2 < full) break;
    const name = titleCase(term);
    if (name && !taken.has(name.toLowerCase())) return name;
  }
  const titles = members
    .map((i) => g.notes[i].title)
    .slice()
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const a = titles[0] ?? "Notes";
  const b = titles[1];
  const base = !b || a.toLowerCase() === b.toLowerCase() ? `${a} cluster` : `${a} & ${b}`;
  let name = base;
  let k = 2;
  while (taken.has(name.toLowerCase())) name = `${base} ${k++}`;
  return name;
}

/** Score an arbitrary set of member ids (used by manual promote / merge). */
export function membersScore(g: ConceptGraph, memberIds: string[]): DetectScore {
  const adj = adjacency(g);
  const idx = [...new Set(memberIds)]
    .map((id) => g.index.get(id))
    .filter((i): i is number => i !== undefined)
    .sort((a, b) => a - b);
  if (idx.length < 2) {
    return {
      integration: 0,
      density: 0,
      coherence: 0,
      distinctness: 0,
      internal_relations: 0,
      internal_echoes: 0,
      cut_to_outside: 0,
      assessed_ms: Date.now(),
    };
  }
  return scoreCluster(g, adj, idx);
}

/** The ties holding a set of members together, strongest first. */
export function holdingsFor(
  g: ConceptGraph,
  memberIds: string[],
): Array<{
  from_id: string;
  from_title: string;
  to_id: string;
  to_title: string;
  kind: string;
  basis: "relation" | "link" | "echo" | "inferred";
  weight: number;
  similarity: number | null;
}> {
  const idx = [...new Set(memberIds)]
    .map((id) => g.index.get(id))
    .filter((i): i is number => i !== undefined)
    .sort((a, b) => a - b);
  const out = [];
  for (let x = 0; x < idx.length; x++) {
    for (let y = x + 1; y < idx.length; y++) {
      const a = Math.min(idx[x], idx[y]);
      const b = Math.max(idx[x], idx[y]);
      const t = g.ties.get(tieKey(a, b));
      if (!t || t.weight < CONCEPT_WEIGHTS.minTie) continue;
      let basis: "relation" | "link" | "echo" | "inferred";
      let kind: string;
      if (t.relation) {
        basis = "relation";
        kind = t.relation;
      } else if (t.link) {
        basis = "link";
        kind = "link";
      } else if (t.similarity >= CONCEPT_WEIGHTS.semanticFloor) {
        basis = "echo";
        kind = "echo";
      } else continue;
      out.push({
        from_id: g.notes[a].id,
        from_title: g.notes[a].title,
        to_id: g.notes[b].id,
        to_title: g.notes[b].title,
        kind,
        basis,
        weight: round4(t.weight),
        similarity: t.similarity > 0 ? round4(t.similarity) : null,
      });
    }
  }
  out.sort(
    (p, q) =>
      q.weight - p.weight ||
      (p.from_id < q.from_id ? -1 : p.from_id > q.from_id ? 1 : 0) ||
      (p.to_id < q.to_id ? -1 : p.to_id > q.to_id ? 1 : 0) ||
      (p.kind < q.kind ? -1 : 1),
  );
  return out;
}

