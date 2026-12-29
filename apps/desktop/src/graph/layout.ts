// Deterministic graph layout for the Explore preview and mini graphs.
// Regions are folder groups under `notes/`; root-level notes form the field.
// W3 replaces the renderer, not this data shape.

import { folderOf, hashString, mulberry32, noteState } from "../lib/format";
import type { Graph, GraphEdge, GraphNode, NoteState, NoteSummary } from "../lib/types";

export const REGION_COLORS = ["#5cc8ff", "#58e08c", "#ffc857", "#b78cff", "#ff7ab8", "#7c83ff"];
const FIELD_COLOR = "#b9c1e6";

export interface LayoutNode {
  i: number;
  id: string;
  title: string;
  path: string;
  tags: string[];
  x: number;
  y: number;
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
}

export interface LayoutRegion {
  name: string;
  color: string;
  count: number;
  cx: number;
  cy: number;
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
  if (groupEntries.length <= 6) {
    for (const [name, list] of groupEntries) {
      regionNames.push(name);
      regionMembersRaw.push(list);
    }
  } else {
    for (const [name, list] of groupEntries.slice(0, 5)) {
      regionNames.push(name);
      regionMembersRaw.push(list);
    }
    const rest = groupEntries.slice(5).flatMap(([, list]) => list);
    regionNames.push("other");
    regionMembersRaw.push(rest);
  }

  const regionCount = regionNames.length;
  const regions: LayoutRegion[] = regionNames.map((name, ri) => {
    const angle = regionCount === 1 ? 0 : (ri / regionCount) * Math.PI * 2 + 0.4;
    const rx = regionCount === 1 ? 0 : 300;
    const ry = regionCount === 1 ? 0 : 225;
    const count = regionMembersRaw[ri].length;
    return {
      name,
      color: REGION_COLORS[ri % REGION_COLORS.length],
      count,
      cx: Math.cos(angle) * rx,
      cy: Math.sin(angle) * ry,
      spread: Math.max(26, Math.min(96, 18 + Math.sqrt(count) * 11)),
      members: [],
    };
  });

  const nodes: LayoutNode[] = [];
  const byId = new Map<string, number>();

  const pushNode = (gn: GraphNode, x: number, y: number, region: number) => {
    const summary = noteById.get(gn.id);
    const degree = gn.link_count + gn.backlink_count;
    const color = region >= 0 ? regions[region].color : FIELD_COLOR;
    const node: LayoutNode = {
      i: nodes.length,
      id: gn.id,
      title: gn.title,
      path: gn.path,
      tags: gn.tags,
      x,
      y,
      r: 2.0 + Math.sqrt(degree) * 1.15,
      glow: degree >= 6 ? 1 : 0.55 + 0.12 * Math.min(degree, 4),
      color,
      alpha: region >= 0 ? 0.94 : 0.82,
      region,
      kind: region >= 0 ? (degree >= 6 ? "hub" : "node") : "field",
      state: summary ? noteState(summary) : "permanent",
      links: gn.link_count,
      backlinks: gn.backlink_count,
      degree,
      createdMs: summary ? Date.parse(summary.created) || gn.updated_ms : gn.updated_ms,
      updatedMs: gn.updated_ms,
      fresh: gn.updated_ms >= weekAgo,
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
      pushNode(gn, region.cx + Math.cos(ang) * rad, region.cy + Math.sin(ang) * rad * 0.92, ri);
    });
    regions[ri].members = nodes.filter((n) => n.region === ri).map((n) => n.i);
  });

  // Field nodes: soft ellipse around the whole cloud.
  const frnd = mulberry32(0xf13d);
  field.forEach((gn, k) => {
    const ang = k * GOLDEN + frnd() * 0.6;
    const rad = Math.pow((k + 0.5) / Math.max(1, field.length), 0.62) * 380;
    pushNode(gn, Math.cos(ang) * rad + (frnd() - 0.5) * 18, Math.sin(ang) * rad * 0.8 + (frnd() - 0.5) * 18, -1);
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

  // Edges.
  const edges: LayoutEdge[] = [];
  const edgeKey = new Set<string>();
  for (const e of graph.edges as GraphEdge[]) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (edgeKey.has(key)) continue;
    edgeKey.add(key);
    const na = nodes[a];
    const nb = nodes[b];
    const bridge = na.region !== nb.region;
    edges.push({
      a,
      b,
      color: bridge ? "#9aa0ff" : na.color,
      alpha: bridge ? 0.2 : na.region === -1 ? 0.1 : 0.13,
      w: bridge ? 0.95 : 0.75,
      bridge,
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
