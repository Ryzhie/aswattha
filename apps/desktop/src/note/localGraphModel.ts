// Note-side local graph: pure neighbourhood builder + tree layout.
//
// When a note is open, its local graph is the note at the centre, its direct
// neighbours on a ring (outgoing links, backlinks, typed relations, notes
// grounded in the same source) and the branches coming off each neighbour
// (second hop, expanded per neighbour). No React or DOM here — the Canvas2D
// view in LocalGraph.tsx and the unit tests both consume these functions.
// (Named ...Model so the module never collides with LocalGraph.tsx on a
// case-insensitive filesystem such as Windows.)

import { noteState, STATE_COLOR, STATE_LABEL } from "../lib/format";
import type {
  Backlink,
  Graph,
  GraphNode,
  LinkRef,
  NoteState,
  NoteSummary,
} from "../lib/types";
import type { Relation } from "../zettel/states";

export type NodeRole = "source" | "concept" | "output";
export type LocalNodeKind = "centre" | "neighbour" | "branch";
export type LocalEdgeKind = "link" | "backlink" | "relation" | "source" | "branch";

export const ROLE_COLOR: Record<NodeRole, string> = {
  source: "#87b1c5",
  concept: "#9197d3",
  output: "#91bd9c",
};

export const ROLE_LABEL: Record<NodeRole, string> = {
  source: "Source",
  concept: "Concept",
  output: "Output",
};

export const RELATION_COLOR = "#ceb478";
export const SOURCE_LINK_COLOR = "#87bfb9";

/** Same-source siblings shown on the ring before the rest fall to branches. */
export const SAME_SOURCE_LIMIT = 12;

const LINK_KINDS = new Set(["link", "embed", "transclude", "wikilink", "ref", "reference"]);

export function isLinkKind(kind: string): boolean {
  return LINK_KINDS.has(kind.trim().toLowerCase());
}

export function roleOf(note: { note_type?: string | null; tags?: string[] | null; path?: string | null }): NodeRole {
  const t = (note.note_type ?? "").trim().toLowerCase();
  const tags = (note.tags ?? []).map((x) => x.trim().toLowerCase());
  const path = (note.path ?? "").replace(/\\/g, "/");
  if (t === "source" || tags.includes("source") || path.startsWith("notes/sources/") || path.includes("/sources/")) {
    return "source";
  }
  if (
    t === "output" ||
    tags.includes("output") ||
    tags.includes("essay") ||
    tags.includes("publish") ||
    path.startsWith("notes/outputs/") ||
    path.includes("/outputs/")
  ) {
    return "output";
  }
  return "concept";
}

/** Wikilink targets in a markdown body (embeds included; alias/anchor stripped). */
export function parseWikilinks(body: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /!?\[\[([^[\]\n]+?)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const raw = m[1].split("|")[0].split("#")[0].trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
  }
  return out;
}

export function resolveTarget(target: string, notes: NoteSummary[]): NoteSummary | null {
  const t = target.trim().toLowerCase();
  if (!t) return null;
  const bare = t.replace(/\.md$/, "");
  return (
    notes.find((n) => n.id.toLowerCase() === t) ??
    notes.find((n) => n.title.trim().toLowerCase() === t) ??
    notes.find((n) => (n.aliases ?? []).some((a) => a.trim().toLowerCase() === t)) ??
    notes.find((n) => {
      const p = n.path.replace(/\\/g, "/").toLowerCase();
      return p === t || p === `notes/${bare}.md` || p === bare || p === `notes/${bare}`;
    }) ??
    notes.find((n) => {
      const p = n.path.replace(/\\/g, "/").toLowerCase().replace(/\.md$/, "");
      return p.split("/").pop() === bare;
    }) ??
    null
  );
}

interface LocalMeta {
  id: string;
  title: string;
  path: string;
  note_type?: string | null;
  tags: string[];
  aliases?: string[];
  updated_ms?: number;
}

export interface LocalGraphNode {
  id: string;
  title: string;
  role: NodeRole;
  state: NoteState;
  stateLabel: string;
  roleLabel: string;
  stateColor: string;
  roleColor: string;
  kind: LocalNodeKind;
  /** Semantic labels of the bonds to the centre (relation kinds, "same source"). */
  relationLabels: string[];
  kinds: LocalEdgeKind[];
  /** Parent neighbour ids for a branch node; empty for the centre and neighbours. */
  via: string[];
  hasFurther: boolean;
  furtherCount: number;
  expanded: boolean;
  isSourceNote: boolean;
  tags: string[];
  path: string;
  updatedMs: number;
}

export interface LocalGraphEdge {
  from: string;
  to: string;
  kind: LocalEdgeKind;
  label?: string;
  count: number;
  /** Pulse travel direction: "out" centre→node, "in" node→centre, "twig" neighbour→branch. */
  direction: "out" | "in" | "twig";
}

export interface Neighbourhood {
  centre: LocalGraphNode;
  neighbours: LocalGraphNode[];
  branches: LocalGraphNode[];
  edges: LocalGraphEdge[];
  counts: { neighbours: number; further: number; visible: number };
}

export interface NeighbourhoodInput {
  noteId: string;
  notes: NoteSummary[];
  graph: Graph | null;
  links?: LinkRef[];
  backlinks?: Backlink[];
  relations?: Relation[];
  /** Live markdown body — wikilinks typed here appear before the save lands. */
  body?: string;
  expanded?: ReadonlySet<string>;
}

function makeNode(meta: LocalMeta, kind: LocalNodeKind, expanded: boolean): LocalGraphNode {
  const state = noteState(meta);
  const role = roleOf(meta);
  return {
    id: meta.id,
    title: meta.title || "Untitled",
    role,
    state,
    stateLabel: STATE_LABEL[state],
    roleLabel: ROLE_LABEL[role],
    stateColor: STATE_COLOR[state],
    roleColor: ROLE_COLOR[role],
    kind,
    relationLabels: [],
    kinds: [],
    via: [],
    hasFurther: false,
    furtherCount: 0,
    expanded,
    isSourceNote: role === "source",
    tags: meta.tags ?? [],
    path: meta.path ?? "",
    updatedMs: meta.updated_ms ?? 0,
  };
}

function pushUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) list.push(value);
}

export function buildNeighbourhood(input: NeighbourhoodInput): Neighbourhood {
  const { noteId, notes, graph } = input;
  const expanded = input.expanded ?? new Set<string>();
  const byId = new Map<string, NoteSummary>();
  for (const n of notes) byId.set(n.id, n);
  const gNodes = new Map<string, GraphNode>();
  if (graph) for (const n of graph.nodes) gNodes.set(n.id, n);

  const metaOf = (id: string): LocalMeta | null => {
    const s = byId.get(id);
    if (s) {
      return {
        id: s.id,
        title: s.title,
        path: s.path,
        note_type: s.note_type,
        tags: s.tags ?? [],
        aliases: s.aliases ?? [],
        updated_ms: s.updated_ms,
      };
    }
    const g = gNodes.get(id);
    if (g) {
      return {
        id: g.id,
        title: g.title,
        path: g.path,
        note_type: null,
        tags: g.tags ?? [],
        aliases: g.aliases ?? [],
        updated_ms: g.updated_ms,
      };
    }
    return null;
  };

  const centreMeta = metaOf(noteId) ?? { id: noteId, title: "Untitled", path: "", note_type: null, tags: [] };
  const centre = makeNode(centreMeta, "centre", false);

  const direct = new Map<string, LocalGraphNode>();
  const edgeMap = new Map<string, LocalGraphEdge>();

  const addEdge = (
    from: string,
    to: string,
    kind: LocalEdgeKind,
    label: string | undefined,
    direction: LocalGraphEdge["direction"],
    count = 1,
  ) => {
    const key = `${from}|${to}|${kind}|${label ?? ""}`;
    const hit = edgeMap.get(key);
    if (hit) {
      hit.count += Math.max(1, count);
      return;
    }
    edgeMap.set(key, { from, to, kind, label, count: Math.max(1, count), direction });
  };

  const touch = (id: string, kind: LocalEdgeKind, label?: string): LocalGraphNode | null => {
    if (id === noteId) return null;
    const meta = metaOf(id);
    if (!meta) return null;
    let node = direct.get(id);
    if (!node) {
      node = makeNode(meta, "neighbour", expanded.has(id));
      direct.set(id, node);
    }
    pushUnique(node.kinds, kind);
    if (label) pushUnique(node.relationLabels, label);
    return node;
  };

  const resolveId = (target: string | null | undefined, toId?: string | null): string | null => {
    if (toId && metaOf(toId)) return toId;
    if (!target) return null;
    return resolveTarget(target, notes)?.id ?? null;
  };

  // ── 1. Outgoing wikilinks (saved links + live body) ──────────────────────
  for (const l of input.links ?? []) {
    const id = resolveId(l.target, l.to_id);
    if (!id || id === noteId) continue;
    if (touch(id, "link")) addEdge(noteId, id, "link", undefined, "out", l.count ?? 1);
  }
  for (const target of parseWikilinks(input.body ?? "")) {
    const id = resolveId(target);
    if (!id || id === noteId) continue;
    if (touch(id, "link")) addEdge(noteId, id, "link", undefined, "out", 1);
  }
  if (graph) {
    for (const e of graph.edges) {
      if (e.from !== noteId || !isLinkKind(e.kind)) continue;
      if (touch(e.to, "link")) addEdge(noteId, e.to, "link", undefined, "out", e.count);
    }
  }

  // ── 2. Backlinks ─────────────────────────────────────────────────────────
  for (const b of input.backlinks ?? []) {
    if (b.from_id === noteId) continue;
    if (touch(b.from_id, "backlink")) addEdge(b.from_id, noteId, "backlink", undefined, "in", b.count ?? 1);
  }
  if (graph) {
    for (const e of graph.edges) {
      if (e.to !== noteId || !isLinkKind(e.kind)) continue;
      if (touch(e.from, "backlink")) addEdge(e.from, noteId, "backlink", undefined, "in", e.count);
    }
  }

  // ── 3. Typed relations (frontmatter + graph edges: relations and bonds) ──
  for (const r of input.relations ?? []) {
    const id = resolveId(r.target);
    if (!id || id === noteId) continue;
    if (touch(id, "relation", r.kind)) addEdge(noteId, id, "relation", r.kind, "out", 1);
  }
  if (graph) {
    for (const e of graph.edges) {
      if (isLinkKind(e.kind)) continue;
      const label = e.kind;
      if (e.from === noteId && e.to !== noteId) {
        if (touch(e.to, "relation", label)) addEdge(noteId, e.to, "relation", label, "out", e.count);
      } else if (e.to === noteId && e.from !== noteId) {
        if (touch(e.from, "relation", label)) addEdge(e.from, noteId, "relation", label, "in", e.count);
      }
    }
  }

  // ── 4. Same-source links: notes grounded in the same source note ─────────
  if (graph) {
    const sourceNeighbours = [...direct.values()].filter((n) => n.isSourceNote);
    const extra: { id: string; count: number; sourceId: string }[] = [];
    const seen = new Set<string>();
    for (const s of sourceNeighbours) {
      for (const e of graph.edges) {
        if (e.to !== s.id || !isLinkKind(e.kind)) continue;
        const other = e.from;
        if (other === noteId || other === s.id || direct.has(other) || seen.has(other)) continue;
        if (!metaOf(other)) continue;
        seen.add(other);
        extra.push({ id: other, count: e.count, sourceId: s.id });
      }
    }
    extra.sort((a, b) => (metaOf(b.id)?.updated_ms ?? 0) - (metaOf(a.id)?.updated_ms ?? 0) || a.id.localeCompare(b.id));
    for (const cand of extra.slice(0, SAME_SOURCE_LIMIT)) {
      if (touch(cand.id, "source", "same source")) {
        addEdge(noteId, cand.id, "source", "same source", "out", cand.count);
      }
    }
  }

  // ── 5. Branches (second hop) off each neighbour ──────────────────────────
  const edges = graph?.edges ?? [];
  const branchMap = new Map<string, LocalGraphNode>();
  const adjacency = new Map<string, Map<string, { labels: string[]; count: number }>>();
  for (const n of direct.values()) {
    const cand = new Map<string, { labels: string[]; count: number }>();
    for (const e of edges) {
      let other: string | null = null;
      if (e.from === n.id) other = e.to;
      else if (e.to === n.id) other = e.from;
      if (!other || other === n.id || other === noteId || direct.has(other)) continue;
      if (!metaOf(other)) continue;
      let hit = cand.get(other);
      if (!hit) {
        hit = { labels: [], count: 0 };
        cand.set(other, hit);
      }
      if (!isLinkKind(e.kind)) pushUnique(hit.labels, e.kind);
      hit.count += Math.max(1, e.count);
    }
    adjacency.set(n.id, cand);
    n.furtherCount = cand.size;
    n.hasFurther = cand.size > 0;
    if (!n.expanded) continue;
    for (const [otherId, info] of cand) {
      const meta = metaOf(otherId);
      if (!meta) continue;
      let branch = branchMap.get(otherId);
      if (!branch) {
        branch = makeNode(meta, "branch", false);
        branch.kinds.push("branch");
        branchMap.set(otherId, branch);
      }
      pushUnique(branch.via, n.id);
      for (const label of info.labels) pushUnique(branch.relationLabels, label);
      addEdge(n.id, otherId, "branch", info.labels[0], "twig", info.count);
    }
  }

  const kindRank = (n: LocalGraphNode): number => {
    if (n.kinds.includes("link")) return 0;
    if (n.kinds.includes("relation")) return 1;
    if (n.kinds.includes("backlink")) return 2;
    return 3;
  };
  const neighbours = [...direct.values()].sort(
    (a, b) => kindRank(a) - kindRank(b) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  );
  const order = new Map<string, number>();
  neighbours.forEach((n, i) => order.set(n.id, i));
  const branches = [...branchMap.values()].sort(
    (a, b) =>
      (order.get(a.via[0]) ?? 999) - (order.get(b.via[0]) ?? 999) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );

  // Distinct second-hop nodes across all neighbours (shown or not).
  const furtherIds = new Set<string>();
  for (const cand of adjacency.values()) for (const id of cand.keys()) furtherIds.add(id);

  return {
    centre,
    neighbours,
    branches,
    edges: [...edgeMap.values()],
    counts: {
      neighbours: neighbours.length,
      further: furtherIds.size,
      visible: branches.length,
    },
  };
}

// ── Layout: centre → ring of neighbours → children fanned out in arcs ──────

export interface PlacedNode {
  id: string;
  x: number;
  y: number;
  r: number;
  kind: LocalNodeKind;
  angle: number;
}

export interface PlacedChip {
  id: string;
  x: number;
  y: number;
  expanded: boolean;
  count: number;
}

export interface LocalGraphLayout {
  width: number;
  height: number;
  centre: PlacedNode;
  nodes: PlacedNode[];
  chips: PlacedChip[];
  positions: Record<string, PlacedNode>;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Deterministic 0..1 pseudo-random seeded by a key (FNV-1a + xorshift).
 *  Same node id → same jitter, so the tree is organic but never jitters
 *  between renders (W54). */
export function seededUnit(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function layoutLocalGraph(nh: Neighbourhood, width: number, height: number): LocalGraphLayout {
  const w = Math.max(120, width);
  const h = Math.max(120, height);
  const cx = w / 2;
  const cy = h * 0.48;
  const minDim = Math.min(w, h);
  const R1 = clamp(minDim * 0.265, 46, 84);
  const R2 = clamp(minDim * 0.43, 82, 126);

  const centre: PlacedNode = { id: nh.centre.id, x: cx, y: cy, r: 10, kind: "centre", angle: 0 };
  const nodes: PlacedNode[] = [];
  const chips: PlacedChip[] = [];
  const positions: Record<string, PlacedNode> = { [centre.id]: centre };

  const ns = nh.neighbours;
  if (ns.length === 0) return { width: w, height: h, centre, nodes, chips, positions };

  const childrenOf = new Map<string, LocalGraphNode[]>();
  for (const b of nh.branches) {
    const parent = b.via[0];
    if (!parent) continue;
    const list = childrenOf.get(parent) ?? [];
    list.push(b);
    childrenOf.set(parent, list);
  }

  const weights = ns.map((n) => {
    const kids = childrenOf.get(n.id)?.length ?? 0;
    return n.expanded ? 1 + kids * 0.9 : 1;
  });
  const total = weights.reduce((a, b) => a + b, 0) || 1;

  let cum = 0;
  ns.forEach((n, i) => {
    const weight = weights[i];
    const a0 = -Math.PI / 2 + (cum / total) * Math.PI * 2;
    const a1 = -Math.PI / 2 + ((cum + weight) / total) * Math.PI * 2;
    // W54 — seeded organic jitter: branches leave the trunk at slightly
    // uneven angles and lengths (same node → same place every time).
    const theta = (a0 + a1) / 2 + (seededUnit(`${n.id}:a`) - 0.5) * 0.2;
    cum += weight;
    const rad = R1 * (0.86 + seededUnit(`${n.id}:r`) * 0.28);
    const nx = clamp(cx + Math.cos(theta) * rad, 14, w - 14);
    const ny = clamp(cy + Math.sin(theta) * rad, 14, h - 14);
    const placed: PlacedNode = { id: n.id, x: nx, y: ny, r: 6.5, kind: "neighbour", angle: theta };
    nodes.push(placed);
    positions[n.id] = placed;

    if (n.furtherCount > 0) {
      // Chip sits on the ring, just inward of the node: clear of twigs (outward)
      // and clear of the title label (below).
      chips.push({
        id: n.id,
        x: clamp(nx - Math.cos(theta) * 15, 11, w - 11),
        y: clamp(ny - Math.sin(theta) * 15, 11, h - 11),
        expanded: n.expanded,
        count: n.furtherCount,
      });
    }

    const kids = childrenOf.get(n.id) ?? [];
    if (!n.expanded || kids.length === 0) return;
    const sector = a1 - a0;
    const k = kids.length;
    const step = k > 1 ? Math.min((sector * 0.82) / (k - 1), 0.44) : 0;
    kids.forEach((kid, j) => {
      const phi = (k === 1 ? theta : theta + (j - (k - 1) / 2) * step) + (seededUnit(`${kid.id}:a`) - 0.5) * 0.12;
      const rad2 = (k > 6 ? R2 - (j % 2) * 15 : R2) * (0.9 + seededUnit(`${kid.id}:r`) * 0.2);
      const px = clamp(cx + Math.cos(phi) * rad2, 14, w - 14);
      const py = clamp(cy + Math.sin(phi) * rad2, 14, h - 14);
      const bp: PlacedNode = { id: kid.id, x: px, y: py, r: 4.3, kind: "branch", angle: phi };
      nodes.push(bp);
      positions[kid.id] = bp;
    });
  });

  return { width: w, height: h, centre, nodes, chips, positions };
}

// ── Expanded state (per note, in-memory for the session) ───────────────────

const expandedStore = new Map<string, Set<string>>();

export function loadExpanded(noteId: string): Set<string> {
  return new Set(expandedStore.get(noteId) ?? []);
}

export function saveExpanded(noteId: string, expanded: ReadonlySet<string>): void {
  expandedStore.set(noteId, new Set(expanded));
}

export function toggleExpanded(expanded: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(expanded);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

// ── Panel open/closed preference ───────────────────────────────────────────

export const GRAPH_PANEL_PREF_KEY = "aswattha.localGraph.open";

/** Open by default when a note is open; remembered across sessions. */
export function readGraphPanelPref(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return true;
    return window.localStorage.getItem(GRAPH_PANEL_PREF_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeGraphPanelPref(open: boolean): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(GRAPH_PANEL_PREF_KEY, open ? "1" : "0");
  } catch {
    /* storage unavailable — default behaviour still applies */
  }
}
