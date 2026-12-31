// Deterministic graph layout for the Explore preview and mini graphs.
// Regions are folder groups under `notes/`; root-level notes form the field.
// W3 replaces the renderer, not this data shape.

import { folderOf, hashString, mulberry32, noteState } from "../lib/format";
import type { Graph, GraphEdge, GraphNode, NoteState, NoteSummary } from "../lib/types";
import { isRelationKind, relationInfo } from "../zettel/relationModel";

export const REGION_COLORS = ["#5cc8ff", "#58e08c", "#ffc857", "#b78cff", "#ff7ab8", "#4d9dff", "#ff7a5c", "#e06cff", "#3fd4c4", "#9be564"];
const FIELD_COLOR = "#b9c1e6";

export interface LayoutNode {
  i: number;
  id: string;
  title: string;
  path: string;
  tags: string[];
  x: number;
  y: number;
  z: number;
  wx: number;
  wy: number;
  wz: number;
  r: number;
  glow: number;
  color: string;
  alpha: number;
  region: number;
  kind: "hub" | "node" | "field";
  state: NoteState;
  links: number;
  backlinks: number;
  degree: number;
  createdMs: number;
  updatedMs: number;
  fresh: boolean;
  freshSeed: number;
  t: number;
  adj: number[];
  px: number;
  py: number;
}

export interface LayoutEdge {
  a: number;
  b: number;
  color: string;
  alpha: number;
  w: number;
  bridge: boolean;
  /** Canonical relation id when the edge is a typed relation, else null. */
  relation: string | null;
}

export interface LayoutRegion {
  name: string;
  color: string;
  count: number;
  cx: number;
  cy: number;
  cz: number;
  spread: number;
  members: number[];
}

export interface PulseEdge {
  a: number;
  b: number;
  seed: number;
  color: string;
}

export interface GraphLayout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  pulses: PulseEdge[];
  regions: LayoutRegion[];
  byId: Map<string, number>;
  minCreated: number;
  maxCreated: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export function layoutGraph(graph: Graph, notes: NoteSummary[]): GraphLayout {
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const now = Date.now();
  const weekAgo = now - 7 * 86_400_000;

  // Fresh = written in the last week, capped to a small "what's new" slice:
  // a young vault has every note recent, and thousands of fresh rings and
  // full-bright sprites would white the map out.
  const freshCap = Math.max(8, Math.min(48, Math.round(graph.nodes.length * 0.02)));
  const freshIds = new Set(
    graph.nodes
      .filter((n) => n.updated_ms >= weekAgo)
      .sort((a, b) => b.updated_ms - a.updated_ms || a.id.localeCompare(b.id))
      .slice(0, freshCap)
      .map((n) => n.id),
  );

  // Group nodes by folder; root notes are the field.
  const groupMap = new Map<string, GraphNode[]>();
  const field: GraphNode[] = [];
  for (const node of graph.nodes) {
    const folder = folderOf(node.path);
    if (!folder) {
      field.push(node);
      continue;
    }
    const top = folder.split("/")[0];
    if (!groupMap.has(top)) groupMap.set(top, []);
    groupMap.get(top)!.push(node);
  }
  const groupEntries = [...groupMap.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const regionNames: string[] = [];
  const regionMembersRaw: GraphNode[][] = [];
  if (groupEntries.length <= 10) {
    for (const [name, list] of groupEntries) {
      regionNames.push(name);
      regionMembersRaw.push(list);
    }
  } else {
    for (const [name, list] of groupEntries.slice(0, 9)) {
      regionNames.push(name);
      regionMembersRaw.push(list);
    }
    const rest = groupEntries.slice(9).flatMap(([, list]) => list);
    regionNames.push("other");
    regionMembersRaw.push(rest);
  }

  const regionCount = regionNames.length;
  const regions: LayoutRegion[] = regionNames.map((name, ri) => {
    // Compact golden-spiral core (prototype regions sit within about ±80 world
    // units of the origin, inside the field ellipsoid).
    const angle = ri * 2.399963229728653 + 0.6;
    const rad = regionCount === 1 ? 0 : 16 + 64 * Math.sqrt((ri + 0.5) / regionCount);
    const count = regionMembersRaw[ri].length;
    return {
      name,
      color: REGION_COLORS[ri % REGION_COLORS.length],
      count,
      cx: Math.cos(angle) * rad * 1.15,
      cy: Math.sin(angle) * rad * 0.95,
      // Deterministic depth per region, spread across the ZettelFlow range -112..+102.
      cz: regionCount === 1 ? 0 : -112 + ((ri * 0.61803398875 + 0.17) % 1) * 214,
      spread: Math.max(10, 3 + Math.sqrt(count) * 1.8),
      members: [],
    };
  });

  const nodes: LayoutNode[] = [];
  const byId = new Map<string, number>();

  const pushNode = (gn: GraphNode, x: number, y: number, z: number, region: number) => {
    const summary = noteById.get(gn.id);
    const degree = gn.link_count + gn.backlink_count;
    const color = region >= 0 ? regions[region].color : FIELD_COLOR;
    const fresh = freshIds.has(gn.id);
    const h = hashString(gn.id);
    const u1 = (h % 1000) / 1000;
    const u2 = ((h >>> 10) % 1000) / 1000;
    const hub = region >= 0 && degree >= 6;
    // Sprite size ranges from the ZettelFlow spec: field 0.95–2.0, hubs
    // 2.7–3.8, fresh 1.8–2.6, other cluster notes 1.35–2.5.
    let r: number;
    let glow: number;
    let alpha: number;
    if (fresh) {
      r = 1.8 + u2 * 0.8;
      glow = 0.95;
      alpha = 1;
    } else if (region >= 0) {
      if (hub) {
        r = 2.7 + u1 * 1.1;
        glow = 1;
      } else {
        r = 1.35 + u1 * 1.15;
        glow = 0.72 + u2 * 0.28;
      }
      alpha = 0.92 + u2 * 0.08;
    } else {
      const bright = u1 < 0.08;
      r = bright ? 2.0 + u2 * 0.9 : 0.95 + u2 * 1.0;
      glow = bright ? 0.9 : 0.34 + u1 * 0.3;
      alpha = bright ? 0.95 : 0.4 + u2 * 0.3;
    }
    const node: LayoutNode = {
      i: nodes.length,
      id: gn.id,
      title: gn.title,
      path: gn.path,
      tags: gn.tags,
      x,
      y,
      z,
      wx: x,
      wy: -y,
      wz: z,
      r,
      glow,
      color,
      alpha,
      region,
      kind: region >= 0 ? (hub ? "hub" : "node") : "field",
      state: summary ? noteState(summary) : "permanent",
      links: gn.link_count,
      backlinks: gn.backlink_count,
      degree,
      createdMs: summary ? Date.parse(summary.created) || gn.updated_ms : gn.updated_ms,
      updatedMs: gn.updated_ms,
      fresh,
      freshSeed: 0,
      t: 1,
      adj: [],
      px: 0,
      py: 0,
    };
    byId.set(gn.id, node.i);
    nodes.push(node);
  };

  regions.forEach((region, ri) => {
    const list = regionMembersRaw[ri];
    const rnd = mulberry32(hashString(region.name) ^ 0x9e3779b9);
    list.forEach((gn, k) => {
      const ang = k * GOLDEN + rnd() * 0.9;
      const rad = Math.sqrt((k + 0.5) / Math.max(1, list.length)) * region.spread * (0.75 + rnd() * 0.5);
      const hub = gn.link_count + gn.backlink_count >= 6;
      const z = region.cz + (hub ? 0 : (rnd() - 0.5) * 34);
      pushNode(gn, region.cx + Math.cos(ang) * rad, region.cy + Math.sin(ang) * rad * 0.92, z, ri);
    });
    regions[ri].members = nodes.filter((n) => n.region === ri).map((n) => n.i);
  });

  // Field nodes: soft ellipse around the whole cloud.
  const frnd = mulberry32(0xf13d);
  field.forEach((gn, k) => {
    const ang = k * GOLDEN + frnd() * 0.6;
    const radN = Math.pow((k + 0.5) / Math.max(1, field.length), 0.62);
    const jx = (frnd() - 0.5) * 18;
    const jy = (frnd() - 0.5) * 18;
    const z = (frnd() * 2 - 1) * 230 * Math.sqrt(Math.max(0.06, 1 - radN * radN * 0.82));
    pushNode(gn, Math.cos(ang) * radN * 376 + jx, Math.sin(ang) * radN * 302 + jy, z, -1);
  });

  // Fresh seeds + time normalisation.
  const rnd = mulberry32(0x5eed);
  let minCreated = Infinity;
  let maxCreated = -Infinity;
  for (const n of nodes) {
    n.freshSeed = rnd();
    minCreated = Math.min(minCreated, n.createdMs);
    maxCreated = Math.max(maxCreated, n.createdMs);
  }
  if (!Number.isFinite(minCreated)) {
    minCreated = now - 30 * 86_400_000;
    maxCreated = now;
  }
  if (maxCreated <= minCreated) maxCreated = minCreated + 1;
  for (const n of nodes) {
    n.t = 0.12 + 0.88 * ((n.createdMs - minCreated) / (maxCreated - minCreated));
  }

  // Edges. Typed relations keep their relation colour (and win over a plain
  // wikilink between the same pair).
  const edges: LayoutEdge[] = [];
  const edgeIndex = new Map<string, number>();
  for (const e of graph.edges as GraphEdge[]) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const rel = isRelationKind(e.kind) ? relationInfo(e.kind) : null;
    const existing = edgeIndex.get(key);
    if (existing !== undefined) {
      const prev = edges[existing];
      if (!prev.relation && rel) {
        prev.relation = rel.id;
        prev.color = rel.hex;
        prev.alpha = prev.bridge ? 0.34 : 0.3;
        prev.w = 1.05;
      }
      continue;
    }
    const na = nodes[a];
    const nb = nodes[b];
    const bridge = na.region !== nb.region;
    edgeIndex.set(key, edges.length);
    edges.push({
      a,
      b,
      color: rel ? rel.hex : bridge ? "#9aa0ff" : na.color,
      alpha: rel ? (bridge ? 0.34 : 0.3) : bridge ? 0.2 : na.region === -1 ? 0.1 : 0.13,
      w: rel ? 1.05 : bridge ? 0.95 : 0.75,
      bridge,
      relation: rel ? rel.id : null,
    });
    na.adj.push(b);
    nb.adj.push(a);
  }

  // Pulse edges: bridges first, then a few inside regions and in the field.
  const pulses: PulseEdge[] = [];
  const bridgeEdges = edges.filter((e) => e.bridge).slice(0, 6);
  const innerEdges = edges.filter((e) => !e.bridge && nodes[e.a].region >= 0).filter((_, i) => i % Math.max(1, Math.floor(edges.length / 8)) === 0).slice(0, 4);
  const fieldEdges = edges.filter((e) => nodes[e.a].region === -1 && nodes[e.b].region === -1).slice(0, 2);
  for (const e of [...bridgeEdges, ...innerEdges, ...fieldEdges]) {
    pulses.push({ a: e.a, b: e.b, seed: rnd(), color: e.bridge ? "#9aa0ff" : nodes[e.a].color });
  }

  return { nodes, edges, pulses, regions, byId, minCreated, maxCreated };
}
