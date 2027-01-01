// ZettelFlow graph model + layout — ported from the plugin's `Q2e` / `Ree` /
// `G2e` / `yV` / `ikt` (main.js, ZettelFlow 3.8.5) and mapped onto Aswattha
// data: regions → communities, bonds → edges, notes → nodes.
//
// The initial layout places each community on a Fibonacci sphere of radius
// `yV(n) = 140 + 22·√n` with a Gaussian blob per community and field notes on
// an outer shell; the force layout (Barnes-Hut octree, same-community rest 26,
// cross-community rest 90, repulsion -42, damping .58, 260-tick alpha decay)
// relaxes it. Small graphs settle synchronously; large ones are ticked by the
// renderer in 6 ms slices so the UI stays responsive.

import { ROLE_CONCEPT, ROLE_OUTPUT, ROLE_SOURCE, buildTheme, paletteHex, relationColour, toHex, type NodeRole } from "./color";
import { layoutRadius } from "./camera";
import { folderOf, noteState } from "../lib/format";
import type { Graph, GraphEdge, GraphNode, NoteState, NoteSummary } from "../lib/types";
import { branchHex } from "../lib/concepts";
import { displayMeta, isInferred, isRelationKind, isUntyped, relationInfo } from "../zettel/relationModel";
import type { LayoutMode } from "./view";

export const SIM_SEED = 7;
export const SYNC_SIM_LIMIT = 320;
export const SIM_ALPHA_DECAY = 1 - Math.pow(0.002, 0.0038461538461538464);
export const SIM_DAMPING = 0.58;
export const SIM_THETA = 1;
export const SIM_REPULSION = -42;
export const SIM_REST_SAME = 26;
export const SIM_REST_CROSS = 90;
export const SIM_COMMUNITY_GRAVITY = 0.045;
export const SIM_GLOBAL_GRAVITY = 0.006;
export const SIM_MIN_DIST2 = 1;

/** Tree edge flags (`scene.treeEdge`): a branch/root edge, and the trunk spine. */
export const TREE_EDGE = 1;
export const TREE_SPINE = 2;
export const TREE_STEM = 4;

const NIGHT = buildTheme(false);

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
  role: NodeRole;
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
  /** Directed bond endpoints (from → to, as the vault records the link). */
  from: number;
  to: number;
  color: string;
  alpha: number;
  w: number;
  bridge: boolean;
  type: string;
  /** Canonical relation id when the edge is a typed relation, else null. */
  relation: string | null;
  /** Concept slot when this edge is a concept stem (hub → member), else -1. */
  concept: number;
  stem: boolean;
  /** Both ends sit inside the same concept branch — drawn lighter. */
  inside: boolean;
  /** W67 — the glyph that stands for this edge's relation. */
  glyph: string;
  /** W67 — an inferred suggestion, drawn dashed until confirmed. */
  inferred: boolean;
  /** W67 — true when the arrow reads from → to (mutual kinds read both ways). */
  directed: boolean;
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

export interface ZfScene {
  ids: string[];
  names: string[];
  n: number;
  edges: Uint32Array;
  edgeType: string[];
  /** W67 — per-edge arrow sense: 0 mutual/untyped, 1 a→b, 2 b→a. */
  edgeDir: Uint8Array;
  /** W67 — per-edge inferred flag (dashed suggestion). */
  edgeInferred: Uint8Array;
  bridge: Uint8Array;
  degree: Uint32Array;
  community: Int32Array;
  state: string[];
  created: Float64Array;
  communities: { name: string; slot: number; count: number; members: number[] }[];
  hubs: number[];
  index: Map<string, number>;
  /** Node role: 0 concept, 1 source (literature/source note), 2 output (evergreen/piece). */
  role: Uint8Array;
  /** Trunk nodes on the ashvattha spine (tree layout only). */
  trunk: Uint8Array;
  /** Per-edge tree flags (TREE_EDGE / TREE_SPINE); zero in force layout. */
  treeEdge: Uint8Array;
  /** True when the layout is the deterministic ashvattha tree. */
  tree: boolean;
  /** 0 = note, k + 1 = concept hub k. */
  concept: Uint8Array;
  /** RGB (a = 1) of each concept hub, else zero. */
  conceptColor: Float32Array;
  /** 0 = ordinary tie, k + 1 = stem of concept k. */
  conceptEdge: Uint8Array;
  /** 1 when both ends sit inside the same concept branch. */
  insideEdge: Uint8Array;
  /** RGB (a = 1) per stem edge, in the branch's colour. */
  conceptEdgeColor: Float32Array;
}

export interface GraphLayout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  pulses: PulseEdge[];
  regions: LayoutRegion[];
  byId: Map<string, number>;
  minCreated: number;
  maxCreated: number;
  scene: ZfScene;
  positions: Float32Array;
  needsSim: boolean;
  seed: number;
  tree: boolean;
}

export interface Bounds {
  cx: Float32Array;
  spread: Float32Array;
  size: Uint32Array;
}

/** FNV-1a hash → [0, 1) (`hL`). */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/** Deterministic LCG from the ZF force layout (`ikt`). */
function lcg(seed: number): () => number {
  let e = seed >>> 0;
  return () => {
    e = (e + 1831565813) >>> 0;
    let t = e;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Initial community-sphere layout (`Ree`). */
export function initialLayout(input: {
  n: number;
  community: Int32Array;
  communityCount: number;
  seed?: number;
}): Float32Array {
  const { n, community, communityCount } = input;
  const rnd = lcg(input.seed ?? SIM_SEED);
  const gaussian = () => {
    let d = 0;
    let h = 0;
    while (d === 0) d = rnd();
    while (h === 0) h = rnd();
    return Math.sqrt(-2 * Math.log(d)) * Math.cos(2 * Math.PI * h);
  };
  const counts = new Uint32Array(Math.max(1, communityCount));
  for (let i = 0; i < n; i++) if (community[i] >= 0) counts[community[i]]++;
  const s = 140 + 22 * Math.sqrt(Math.max(1, n));
  const centres = new Float32Array(Math.max(1, communityCount) * 3);
  const golden = Math.PI * (1 + Math.sqrt(5));
  for (let d = 0; d < communityCount; d++) {
    const polar = Math.acos(1 - (2 * (d + 0.5)) / Math.max(1, communityCount));
    const az = golden * d;
    const r = s * (communityCount === 1 ? 0 : 0.55 + 0.45 * (d / Math.max(1, communityCount - 1)));
    centres[d * 3] = Math.cos(az) * Math.sin(polar) * r;
    centres[d * 3 + 1] = Math.cos(polar) * r * 0.7;
    centres[d * 3 + 2] = Math.sin(az) * Math.sin(polar) * r;
  }
  const out = new Float32Array(n * 3);
  for (let d = 0; d < n; d++) {
    const c = community[d];
    if (c >= 0) {
      const spread = 8 + 4.5 * Math.sqrt(counts[c]);
      out[d * 3] = centres[c * 3] + gaussian() * spread;
      out[d * 3 + 1] = centres[c * 3 + 1] + gaussian() * spread;
      out[d * 3 + 2] = centres[c * 3 + 2] + gaussian() * spread;
    } else {
      const polar = Math.acos(2 * rnd() - 1);
      const az = rnd() * Math.PI * 2;
      const r = s * (1.15 + rnd() * 0.35);
      out[d * 3] = Math.cos(az) * Math.sin(polar) * r;
      out[d * 3 + 1] = Math.cos(polar) * r * 0.7;
      out[d * 3 + 2] = Math.sin(az) * Math.sin(polar) * r;
    }
  }
  return out;
}

export interface ForceLayout {
  positions: Float32Array;
  tick(): number;
  readonly alpha: number;
  readonly ticks: number;
  settled(): boolean;
}

/** 3D force layout with Barnes-Hut octree repulsion (`G2e`). */
export function createForceLayout(input: {
  n: number;
  edges: Uint32Array;
  community: Int32Array;
  communityCount: number;
  initial?: Float32Array;
  alpha?: number;
  seed?: number;
}): ForceLayout {
  const { n, edges, community } = input;
  const communityCount = Math.max(1, input.communityCount);
  const pos =
    input.initial && input.initial.length === n * 3
      ? input.initial
      : initialLayout({ n, community, communityCount, seed: input.seed });
  const acc = new Float32Array(n * 3);
  let alpha = input.alpha ?? 1;
  let ticks = 0;

  const degree = new Uint32Array(n);
  for (let i = 0; i < edges.length; i += 2) {
    degree[edges[i]]++;
    degree[edges[i + 1]]++;
  }
  const edgeCount = edges.length / 2;
  const strength = new Float32Array(edgeCount);
  const bias = new Float32Array(edgeCount);
  const rest = new Float32Array(edgeCount);
  for (let i = 0; i < edgeCount; i++) {
    const a = edges[i * 2];
    const b = edges[i * 2 + 1];
    strength[i] = 1 / Math.max(1, Math.min(degree[a], degree[b]));
    bias[i] = degree[a] / Math.max(1, degree[a] + degree[b]);
    rest[i] = community[a] >= 0 && community[a] === community[b] ? SIM_REST_SAME : SIM_REST_CROSS;
  }

  const g = communityCount;
  const centroid = new Float32Array(g * 3);
  const ccount = new Uint32Array(g);

  // Barnes-Hut octree (grows by doubling like ZF's `q`).
  let cap = Math.max(64, n * 4);
  let children = new Int32Array(cap * 8);
  let leafItem = new Int32Array(cap);
  let count = new Float32Array(cap);
  let sumX = new Float32Array(cap);
  let sumY = new Float32Array(cap);
  let sumZ = new Float32Array(cap);
  let size = new Float32Array(cap);
  let midX = new Float32Array(cap);
  let midY = new Float32Array(cap);
  let midZ = new Float32Array(cap);
  let internal = new Uint8Array(cap);
  let used = 0;
  const stack = new Int32Array(4096);

  const grow = () => {
    const next = cap * 2;
    const copy = <T extends Float32Array | Int32Array | Uint8Array>(arr: T, len: number): T => {
      const out = new (arr.constructor as { new (len: number): T })(len);
      out.set(arr);
      return out;
    };
    children = copy(children, next * 8);
    leafItem = copy(leafItem, next);
    count = copy(count, next);
    sumX = copy(sumX, next);
    sumY = copy(sumY, next);
    sumZ = copy(sumZ, next);
    size = copy(size, next);
    midX = copy(midX, next);
    midY = copy(midY, next);
    midZ = copy(midZ, next);
    internal = copy(internal, next);
    cap = next;
  };

  const alloc = (x: number, y: number, z: number, s: number): number => {
    if (used >= cap) grow();
    const id = used++;
    children.fill(-1, id * 8, id * 8 + 8);
    leafItem[id] = -1;
    internal[id] = 0;
    count[id] = 0;
    sumX[id] = 0;
    sumY[id] = 0;
    sumZ[id] = 0;
    size[id] = s;
    midX[id] = x;
    midY[id] = y;
    midZ[id] = z;
    return id;
  };

  const octant = (node: number, x: number, y: number, z: number): number =>
    (x >= midX[node] ? 1 : 0) | (y >= midY[node] ? 2 : 0) | (z >= midZ[node] ? 4 : 0);

  const childAt = (node: number, oct: number): number => {
    const existing = children[node * 8 + oct];
    if (existing >= 0) return existing;
    const half = size[node] / 2;
    const child = alloc(
      midX[node] + (oct & 1 ? half : -half),
      midY[node] + (oct & 2 ? half : -half),
      midZ[node] + (oct & 4 ? half : -half),
      half,
    );
    children[node * 8 + oct] = child;
    internal[node] = 1;
    return child;
  };

  const insert = (i: number): void => {
    const px = pos[i * 3];
    const py = pos[i * 3 + 1];
    const pz = pos[i * 3 + 2];
    let node = 0;
    for (let step = 0; step < 48; step++) {
      const leaf = internal[node] === 0;
      if (leaf && count[node] === 0) {
        leafItem[node] = i;
        count[node] = 1;
        sumX[node] = px;
        sumY[node] = py;
        sumZ[node] = pz;
        return;
      }
      if (leaf && leafItem[node] >= 0 && size[node] > 0.001) {
        const prev = leafItem[node];
        leafItem[node] = -1;
        const qx = pos[prev * 3];
        const qy = pos[prev * 3 + 1];
        const qz = pos[prev * 3 + 2];
        const target = childAt(node, octant(node, qx, qy, qz));
        leafItem[target] = prev;
        count[target] = 1;
        sumX[target] = qx;
        sumY[target] = qy;
        sumZ[target] = qz;
      } else if (leaf) {
        count[node] += 1;
        sumX[node] += px;
        sumY[node] += py;
        sumZ[node] += pz;
        return;
      }
      count[node] += 1;
      sumX[node] += px;
      sumY[node] += py;
      sumZ[node] += pz;
      node = childAt(node, octant(node, px, py, pz));
    }
  };

  const build = (): void => {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = pos[i * 3];
      const y = pos[i * 3 + 1];
      const z = pos[i * 3 + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const half = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1) / 2 + 1;
    used = 0;
    alloc((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2, half);
    for (let i = 0; i < n; i++) insert(i);
    for (let i = 0; i < used; i++) {
      const c = count[i];
      if (c !== 0) {
        sumX[i] /= c;
        sumY[i] /= c;
        sumZ[i] /= c;
      }
    }
  };

  const repel = (i: number, k: number): void => {
    const px = pos[i * 3];
    const py = pos[i * 3 + 1];
    const pz = pos[i * 3 + 2];
    let fx = 0;
    let fy = 0;
    let fz = 0;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      const cnt = count[node];
      if (cnt === 0) continue;
      let dx = sumX[node] - px;
      let dy = sumY[node] - py;
      let dz = sumZ[node] - pz;
      let d2 = dx * dx + dy * dy + dz * dz;
      const leaf = internal[node] === 0;
      const width2 = size[node] * 2;
      if (leaf || (width2 * width2) / d2 < SIM_THETA) {
        if (leaf && leafItem[node] === i && cnt === 1) continue;
        const self = leaf && leafItem[node] === i ? 1 : 0;
        const others = cnt - self;
        if (others <= 0) continue;
        if (d2 < SIM_MIN_DIST2) {
          dx = ((i * 7919) % 13) / 13 - 0.5 || 0.3;
          dy = ((i * 104729) % 11) / 11 - 0.5 || -0.2;
          dz = ((i * 1299709) % 7) / 7 - 0.5 || 0.1;
          d2 = SIM_MIN_DIST2;
        }
        const f = (k * others) / d2;
        fx += dx * f;
        fy += dy * f;
        fz += dz * f;
        continue;
      }
      for (let c = 0; c < 8; c++) {
        const child = children[node * 8 + c];
        if (child >= 0 && sp < stack.length) stack[sp++] = child;
      }
    }
    acc[i * 3] += fx;
    acc[i * 3 + 1] += fy;
    acc[i * 3 + 2] += fz;
  };

  return {
    positions: pos,
    tick(): number {
      if (n === 0) {
        alpha = 0;
        return 0;
      }
      alpha += (0 - alpha) * SIM_ALPHA_DECAY;
      ticks++;
      for (let i = 0; i < edgeCount; i++) {
        const a = edges[i * 2];
        const b = edges[i * 2 + 1];
        let dx = pos[b * 3] + acc[b * 3] - pos[a * 3] - acc[a * 3];
        let dy = pos[b * 3 + 1] + acc[b * 3 + 1] - pos[a * 3 + 1] - acc[a * 3 + 1];
        let dz = pos[b * 3 + 2] + acc[b * 3 + 2] - pos[a * 3 + 2] - acc[a * 3 + 2];
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.001;
        const k = ((dist - rest[i]) / dist) * alpha * strength[i];
        dx *= k;
        dy *= k;
        dz *= k;
        const w = bias[i];
        acc[b * 3] -= dx * w;
        acc[b * 3 + 1] -= dy * w;
        acc[b * 3 + 2] -= dz * w;
        acc[a * 3] += dx * (1 - w);
        acc[a * 3 + 1] += dy * (1 - w);
        acc[a * 3 + 2] += dz * (1 - w);
      }
      build();
      const rep = SIM_REPULSION * alpha;
      for (let i = 0; i < n; i++) repel(i, rep);
      centroid.fill(0);
      ccount.fill(0);
      for (let i = 0; i < n; i++) {
        const c = community[i];
        if (c < 0) continue;
        centroid[c * 3] += pos[i * 3];
        centroid[c * 3 + 1] += pos[i * 3 + 1];
        centroid[c * 3 + 2] += pos[i * 3 + 2];
        ccount[c]++;
      }
      for (let c = 0; c < g; c++) {
        const k = Math.max(1, ccount[c]);
        centroid[c * 3] /= k;
        centroid[c * 3 + 1] /= k;
        centroid[c * 3 + 2] /= k;
      }
      const cg = SIM_COMMUNITY_GRAVITY * alpha;
      const gg = SIM_GLOBAL_GRAVITY * alpha;
      for (let i = 0; i < n; i++) {
        const c = community[i];
        if (c >= 0) {
          acc[i * 3] += (centroid[c * 3] - pos[i * 3]) * cg;
          acc[i * 3 + 1] += (centroid[c * 3 + 1] - pos[i * 3 + 1]) * cg;
          acc[i * 3 + 2] += (centroid[c * 3 + 2] - pos[i * 3 + 2]) * cg;
        }
        acc[i * 3] -= pos[i * 3] * gg;
        acc[i * 3 + 1] -= pos[i * 3 + 1] * gg;
        acc[i * 3 + 2] -= pos[i * 3 + 2] * gg;
      }
      for (let i = 0; i < n * 3; i++) acc[i] *= SIM_DAMPING;
      for (let i = 0; i < n * 3; i++) pos[i] += acc[i];
      return alpha;
    },
    get alpha() {
      return alpha;
    },
    get ticks() {
      return ticks;
    },
    settled: () => alpha < 0.002,
  };
}

/** Per-community centroid, spread and size (`j2e`). */
export function computeBounds(
  scene: Pick<ZfScene, "n" | "community" | "communities"> & Partial<Pick<ZfScene, "tree" | "role" | "trunk">>,
  positions: Float32Array,
): Bounds {
  const t = scene.communities.length;
  const cx = new Float32Array(t * 3);
  const size = new Uint32Array(t);
  const spread = new Float32Array(t);
  // In the tree, roots sit on the root arc and trunk nodes on the spine: the
  // branch glow/label is measured from the branch's own notes.
  const skip = (i: number) =>
    !!scene.tree && (scene.role?.[i] === ROLE_SOURCE || scene.trunk?.[i] === 1);
  const allSize = new Uint32Array(t);
  for (let i = 0; i < scene.n; i++) {
    const s = scene.community[i];
    if (s < 0) continue;
    allSize[s]++;
    if (skip(i)) continue;
    cx[s * 3] += positions[i * 3];
    cx[s * 3 + 1] += positions[i * 3 + 1];
    cx[s * 3 + 2] += positions[i * 3 + 2];
    size[s]++;
  }
  const useAll = new Uint8Array(t);
  for (let s = 0; s < t; s++) {
    if (size[s] === 0 && allSize[s] > 0) {
      useAll[s] = 1;
      size[s] = allSize[s];
    }
    const k = Math.max(1, size[s]);
    if (useAll[s]) {
      cx[s * 3] = 0;
      cx[s * 3 + 1] = 0;
      cx[s * 3 + 2] = 0;
      for (let i = 0; i < scene.n; i++) {
        if (scene.community[i] !== s) continue;
        cx[s * 3] += positions[i * 3];
        cx[s * 3 + 1] += positions[i * 3 + 1];
        cx[s * 3 + 2] += positions[i * 3 + 2];
      }
    }
    cx[s * 3] /= k;
    cx[s * 3 + 1] /= k;
    cx[s * 3 + 2] /= k;
  }
  for (let i = 0; i < scene.n; i++) {
    const s = scene.community[i];
    if (s < 0) continue;
    if (!useAll[s] && skip(i)) continue;
    const dx = positions[i * 3] - cx[s * 3];
    const dy = positions[i * 3 + 1] - cx[s * 3 + 1];
    const dz = positions[i * 3 + 2] - cx[s * 3 + 2];
    spread[s] += dx * dx + dy * dy + dz * dz;
  }
  for (let s = 0; s < t; s++) spread[s] = Math.sqrt(spread[s] / Math.max(1, size[s]));
  return { cx, spread, size };
}

function groupRegions(graph: Graph): { names: string[]; members: GraphNode[][] } {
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
  const entries = [...groupMap.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const names: string[] = [];
  const members: GraphNode[][] = [];
  if (entries.length <= 10) {
    for (const [name, list] of entries) {
      names.push(name);
      members.push(list);
    }
  } else {
    for (const [name, list] of entries.slice(0, 9)) {
      names.push(name);
      members.push(list);
    }
    names.push("other");
    members.push(entries.slice(9).flatMap(([, list]) => list));
  }
  return { names, members };
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}


// ── Roles + the ashvattha tree ───────────────────────────────────────────────
//
// Aswattha is the ashvattha tree: roots (sources / literature) above, trunk
// (core ideas) down the middle, branches by subject (regions), sub-branches
// crossing between branches (cross-links, drawn as pulsing dashed strands) and
// leaves / fruit (outputs: evergreen notes, published pieces) at the tips.
// The layout is deterministic — link direction, role and region decide every
// position — so the tree grows as the vault grows.

const SOURCE_TAGS = new Set(["source", "literature"]);
const OUTPUT_TYPES = new Set(["evergreen", "piece", "output", "essay", "published"]);
const OUTPUT_TAGS = new Set(["publish", "published", "piece", "output", "essay", "evergreen"]);
const STATE_RANK: Record<string, number> = { permanent: 0, developing: 1, evergreen: 2, fleeting: 3, literature: 4, archived: 5 };

export function roleOf(summary: NoteSummary | undefined, node: Pick<GraphNode, "tags" | "path">): NodeRole {
  const type = (summary?.note_type ?? "").trim().toLowerCase();
  const path = (node.path ?? "").replace(/\\/g, "/").replace(/^notes\//, "").toLowerCase();
  const tags = [...(summary?.tags ?? []), ...(node.tags ?? [])].map((t) => t.trim().toLowerCase());
  if (type === "source" || type === "literature" || path.startsWith("sources/") || tags.some((t) => SOURCE_TAGS.has(t))) return "source";
  if (OUTPUT_TYPES.has(type) || tags.some((t) => OUTPUT_TAGS.has(t))) return "output";
  return "concept";
}

export const ROLE_ID: Record<NodeRole, 0 | 1 | 2> = { concept: 0, source: 1, output: 2 };

export interface TreeLayoutInput {
  n: number;
  ids: string[];
  names: string[];
  community: Int32Array;
  role: Uint8Array;
  state: string[];
  degree: Uint32Array;
  /** Undirected pairs [a, b] per edge (scene order). */
  edges: Uint32Array;
  /** Directed endpoints per edge (link direction from → to). */
  from: Uint32Array;
  to: Uint32Array;
  communityCount: number;
  /** 1 for concept hub nodes — excluded from the trunk and branches. */
  isHub?: Uint8Array;
}

export interface TreeLayoutResult {
  positions: Float32Array;
  parent: Int32Array;
  level: Int32Array;
  trunk: number[];
  treeEdge: Uint8Array;
}

function shortestAngle(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Deterministic ashvattha-tree layout (roots above, trunk, branches, tips). */
export function treeLayout(input: TreeLayoutInput): TreeLayoutResult {
  const { n, ids, names, community, role, state, degree, edges, from, to } = input;
  const communityCount = Math.max(0, input.communityCount);
  const m = edges.length / 2;
  const treeEdge = new Uint8Array(m);
  if (n === 0) {
    return { positions: new Float32Array(0), parent: new Int32Array(0), level: new Int32Array(0), trunk: [], treeEdge };
  }
  const S = layoutRadius(n);
  const isSource = (i: number) => role[i] === ROLE_SOURCE;
  const isOutput = (i: number) => role[i] === ROLE_OUTPUT;
  const isConcept = (i: number) => role[i] === ROLE_CONCEPT;
  const isHub = (i: number) => input.isHub?.[i] === 1;

  const adjOut: number[][] = Array.from({ length: n }, () => []);
  const adjAll: number[][] = Array.from({ length: n }, () => []);
  for (let k = 0; k < m; k++) {
    const a = edges[k * 2];
    const b = edges[k * 2 + 1];
    adjAll[a].push(b);
    adjAll[b].push(a);
    adjOut[from[k]].push(to[k]);
  }

  const stateRank = (i: number) => STATE_RANK[state[i]] ?? 9;
  const byRank = (a: number, b: number) =>
    degree[b] - degree[a] || stateRank(a) - stateRank(b) || cmpStr(names[a], names[b]) || a - b;

  // 1. Trunk: the highest-degree concept notes (core ideas), ordered as a path
  //    that follows real links where it can.
  const trunkMax = Math.max(1, Math.min(6, Math.round(Math.sqrt(n))));
  const candidates: number[] = [];
  for (let i = 0; i < n; i++) if (isConcept(i) && !isHub(i) && degree[i] >= 3) candidates.push(i);
  candidates.sort(byRank);
  let trunk = candidates.slice(0, trunkMax);
  if (trunk.length === 0) {
    const all: number[] = [];
    for (let i = 0; i < n; i++) if (isConcept(i) && !isHub(i)) all.push(i);
    all.sort(byRank);
    trunk = all.slice(0, Math.min(trunkMax, all.length));
  }
  const sourceLinks = (i: number) => {
    let c = 0;
    for (const j of adjAll[i]) if (isSource(j)) c++;
    return c;
  };
  if (trunk.length > 1) {
    // A path through the trunk that follows real links where one exists
    // (backtracking over the <= 6 trunk notes), so the spine is a connected
    // chain of bonds rather than a stack of unrelated hubs.
    const nT = trunk.length;
    const startOrder = [...trunk].sort((a, b) => sourceLinks(b) - sourceLinks(a) || byRank(a, b));
    const used = new Uint8Array(nT);
    const path: number[] = [];
    let best: number[] | null = null;
    const dfs = (cur: number, depth: number): boolean => {
      path.push(cur);
      if (depth === nT) {
        best = path.slice();
        path.pop();
        return true;
      }
      const cand: number[] = [];
      for (let k = 0; k < nT; k++) if (!used[k] && adjAll[cur].includes(trunk[k])) cand.push(k);
      cand.sort((a, b) => byRank(trunk[a], trunk[b]));
      for (const k of cand) {
        used[k] = 1;
        if (dfs(trunk[k], depth + 1)) {
          path.pop();
          return true;
        }
        used[k] = 0;
      }
      path.pop();
      return false;
    };
    for (const s of startOrder) {
      used.fill(0);
      const k = trunk.indexOf(s);
      used[k] = 1;
      if (dfs(s, 1)) break;
    }
    if (best) {
      trunk = best;
    } else {
      const rest = [...trunk];
      rest.sort((a, b) => sourceLinks(b) - sourceLinks(a) || byRank(a, b));
      const ordered: number[] = [rest.shift()!];
      while (rest.length) {
        const cur = ordered[ordered.length - 1];
        const linked = rest.filter((i) => adjAll[cur].includes(i));
        const pool = linked.length ? linked : rest;
        pool.sort(byRank);
        const next = pool[0];
        ordered.push(next);
        rest.splice(rest.indexOf(next), 1);
      }
      trunk = ordered;
    }
  }
  const trunkIndex = new Int32Array(n).fill(-1);
  trunk.forEach((i, k) => (trunkIndex[i] = k));

  // 2. Trunk levels + branch structure.
  const depth = new Int32Array(n).fill(-1);
  const parent = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (isSource(i)) depth[i] = 0;
  trunk.forEach((i, k) => (depth[i] = 1 + k));
  for (let k = 1; k < trunk.length; k++) parent[trunk[k]] = trunk[k - 1];
  if (trunk.length > 0) {
    let best = -1;
    for (const j of adjAll[trunk[0]]) {
      if (!isSource(j)) continue;
      if (best < 0 || degree[j] > degree[best] || (degree[j] === degree[best] && cmpStr(names[j], names[best]) < 0)) best = j;
    }
    if (best >= 0) parent[trunk[0]] = best;
  }

  const geom: number[][] = Array.from({ length: communityCount }, () => []);
  for (let i = 0; i < n; i++) {
    if (community[i] >= 0 && trunkIndex[i] < 0 && !isSource(i) && !isOutput(i) && !isHub(i)) geom[community[i]].push(i);
  }

  const strongestNeighbour = (i: number): number => {
    let best = -1;
    for (const j of adjAll[i]) {
      if (
        best < 0 ||
        degree[j] > degree[best] ||
        (degree[j] === degree[best] && cmpStr(names[j], names[best]) < 0) ||
        (degree[j] === degree[best] && cmpStr(names[j], names[best]) === 0 && j < best)
      )
        best = j;
    }
    return best;
  };

  // Each branch is rooted at its highest-degree concept note; links out of a
  // note are followed before links in. Unreached members hang as twigs.
  const maxDepth = new Int32Array(communityCount);
  for (let r = 0; r < communityCount; r++) {
    const members = geom[r];
    if (members.length === 0) continue;
    const memberSet = new Set(members);
    const ordered = [...members].sort(byRank);
    const root = ordered[0];
    depth[root] = 0;
    const queue: number[] = [root];
    let head = 0;
    const pushFrom = (u: number) => {
      const visit = (v: number) => {
        if (depth[v] !== -1 || !memberSet.has(v)) return;
        depth[v] = depth[u] + 1;
        parent[v] = u;
        queue.push(v);
      };
      for (const v of adjOut[u]) visit(v);
      for (const v of adjAll[u]) visit(v);
    };
    while (head < queue.length) pushFrom(queue[head++]);
    const remaining = members.filter((i) => depth[i] === -1);
    if (remaining.length) {
      const remSet = new Set(remaining);
      const inDeg = (i: number) => {
        let c = 0;
        for (const j of adjAll[i]) if (remSet.has(j) && adjOut[j].includes(i)) c++;
        return c;
      };
      remaining.sort((a, b) => inDeg(a) - inDeg(b) || byRank(a, b));
      for (const twig of remaining) {
        if (depth[twig] !== -1) continue;
        depth[twig] = 1;
        parent[twig] = -1;
        queue.length = 0;
        head = 0;
        queue.push(twig);
        while (head < queue.length) pushFrom(queue[head++]);
      }
    }
    let mx = 0;
    for (const i of members) if (depth[i] > mx) mx = depth[i];
    maxDepth[r] = mx;
  }

  // Field notes (no folder) join the branch of their strongest neighbour.
  const homeRegion = new Int32Array(n).fill(-1);
  const anchorNbr = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (community[i] >= 0) homeRegion[i] = community[i];
  for (let i = 0; i < n; i++) {
    if (community[i] >= 0) continue;
    const seen = new Set<number>();
    let cur = i;
    while (cur >= 0 && !seen.has(cur)) {
      seen.add(cur);
      const j = strongestNeighbour(cur);
      if (j < 0) break;
      anchorNbr[i] = j;
      if (community[j] >= 0) {
        homeRegion[i] = community[j];
        break;
      }
      cur = j;
    }
  }
  const wild: number[] = [];
  for (let i = 0; i < n; i++) {
    if (community[i] >= 0 || isSource(i) || isOutput(i)) continue;
    const r = homeRegion[i];
    if (r < 0) {
      wild.push(i);
      continue;
    }
    const a = anchorNbr[i];
    if (a >= 0 && depth[a] >= 0 && community[a] === r && trunkIndex[a] < 0) {
      depth[i] = depth[a] + 1;
      parent[i] = a;
    } else {
      depth[i] = 1;
      parent[i] = -1;
    }
    geom[r].push(i);
    if (depth[i] > maxDepth[r]) maxDepth[r] = depth[i];
  }

  // Outputs: leaves / fruit at the tips of their branch.
  for (let i = 0; i < n; i++) {
    if (!isOutput(i)) continue;
    const r = homeRegion[i];
    if (r < 0) {
      wild.push(i);
      continue;
    }
    depth[i] = maxDepth[r] + 1;
    maxDepth[r] = depth[i];
    parent[i] = anchorNbr[i] >= 0 && community[anchorNbr[i]] === r ? anchorNbr[i] : -1;
    geom[r].push(i);
  }

  // 3. Positions.
  const pos = new Float32Array(n * 3);
  const TRUNK_TOP = 0.62 * S;
  const TRUNK_GAP = 0.13 * S;
  const yTrunk = (k: number) => TRUNK_TOP - k * TRUNK_GAP;

  const sources: number[] = [];
  for (let i = 0; i < n; i++) if (isSource(i)) sources.push(i);
  sources.sort((a, b) => (community[a] < 0 ? 1e6 : community[a]) - (community[b] < 0 ? 1e6 : community[b]) || byRank(a, b));
  const rootY = 0.86 * S;
  const rootArch = 0.14 * S;
  const rootGap = Math.min(0.36 * S, (2.4 * S) / Math.max(1, sources.length - 1));
  sources.forEach((i, k) => {
    const t = sources.length > 1 ? (2 * k) / (sources.length - 1) - 1 : 0;
    pos[i * 3] = sources.length > 1 ? t * ((sources.length - 1) / 2) * rootGap : 0;
    pos[i * 3 + 1] = rootY + (sources.length > 1 ? (1 - t * t) * rootArch : 0.06 * S);
    pos[i * 3 + 2] = 0.08 * S * Math.sin(k * 1.9 + 0.7);
  });
  trunk.forEach((i, k) => {
    pos[i * 3] = 0;
    pos[i * 3 + 1] = yTrunk(k);
    pos[i * 3 + 2] = 0;
  });

  const theta0 = 0.35;
  const R = Math.max(1, communityCount);
  const thetaOf = (r: number) => theta0 + (2 * Math.PI * r) / R;
  const arc = Math.min(1.25, ((2 * Math.PI) / R) * 0.8);
  const crossBias = (i: number, r: number, base: number): number => {
    const counts = new Map<number, number>();
    for (const j of adjAll[i]) {
      const cj = community[j];
      if (cj >= 0 && cj !== r) counts.set(cj, (counts.get(cj) ?? 0) + 1);
    }
    if (counts.size === 0) return 0;
    let best = -1;
    let bestCount = -1;
    let bestDist = 99;
    for (const [p, c] of counts) {
      const d = Math.abs(shortestAngle(base, thetaOf(p)));
      if (c > bestCount || (c === bestCount && d < bestDist) || (c === bestCount && d === bestDist && (best < 0 || p < best))) {
        best = p;
        bestCount = c;
        bestDist = d;
      }
    }
    return best < 0 ? 0 : shortestAngle(base, thetaOf(best)) * 0.28;
  };
  // Branches fan out from the fork at the foot of the trunk (the ashvattha
  // hangs its crown below the trunk: roots above, branches below).
  const Y_BRANCH_TOP = -0.06 * S;
  const BRANCH_RAD = 0.44 * S;
  const BRANCH_Y = 0.29 * S;
  // Depth is flattened (like ZF's 0.7·y squash) so the crown reads as a tree
  // from the default camera instead of stacking branches behind each other.
  const DEPTH = 0.55;
  // Radial growth is logarithmic past depth 3 so a long chain of notes cannot
  // stretch the tree (and the fit-all camera) linearly with its length.
  const depthDist = (d: number) => (d <= 3 ? d : 2 + Math.log2(1 + (d - 2)));
  for (let r = 0; r < communityCount; r++) {
    const members = geom[r];
    if (members.length === 0) continue;
    const base = thetaOf(r);
    const byDepth = new Map<number, number[]>();
    for (const i of members) {
      const d = Math.max(0, depth[i]);
      if (!byDepth.has(d)) byDepth.set(d, []);
      byDepth.get(d)!.push(i);
    }
    const depths = [...byDepth.keys()].sort((a, b) => a - b);
    const offsetOf = new Int32Array(n).fill(0);
    const lim = arc * 0.56;
    for (const d of depths) {
      const list = byDepth.get(d)!;
      list.sort((a, b) => {
        const pa = parent[a] >= 0 && parent[a] !== a ? offsetOf[parent[a]] : 0;
        const pb = parent[b] >= 0 && parent[b] !== b ? offsetOf[parent[b]] : 0;
        return pa - pb || byRank(a, b);
      });
      const c = list.length;
      // Branches are narrow where they leave the trunk and fan out toward the tips.
      const arcD = arc * (0.28 + 0.24 * Math.min(d, 3));
      for (let j = 0; j < c; j++) {
        const i = list[j];
        const par = parent[i];
        let off: number;
        if (c === 1) off = par >= 0 && byDepth.get(d - 1)?.includes(par) ? offsetOf[par] : 0;
        else off = (j / (c - 1) - 0.5) * arcD;
        off = Math.max(-lim, Math.min(lim, off));
        offsetOf[i] = off;
        const jitter = (hash01(ids[i] + "a") - 0.5) * 0.05;
        const rel = Math.max(-lim, Math.min(lim, off + jitter + crossBias(i, r, base)));
        const az = base + rel;
        const dd = depthDist(d);
        const rad =
          0.26 * S +
          dd * BRANCH_RAD +
          (isOutput(i) ? 0.08 * S : 0) +
          (hash01(ids[i] + "r") - 0.5) * 0.05 * S;
        pos[i * 3] = Math.cos(az) * rad;
        pos[i * 3 + 1] = Y_BRANCH_TOP - dd * BRANCH_Y - (isOutput(i) ? 0.08 * S : 0) + (hash01(ids[i] + "y") - 0.5) * 0.03 * S;
        pos[i * 3 + 2] = Math.sin(az) * rad * DEPTH;
      }
    }
  }
  // Loose notes with no branch to join sit in a sunflower cloud below the
  // crown (sqrt packing, so many loose notes never stretch the fit linearly).
  wild.forEach((i, k) => {
    const h = hash01(ids[i] + "w");
    const ring = Math.sqrt(k + 1);
    const ang = k * 2.399963 + h * 0.8;
    const rad = 0.5 * S + h * 0.2 * S + ring * 0.035 * S;
    pos[i * 3] = Math.cos(ang) * rad * 0.8;
    pos[i * 3 + 1] = Y_BRANCH_TOP - depthDist(maxDepth[0] ?? 0) * BRANCH_Y - 0.2 * S - ring * 0.03 * S + (h - 0.5) * 0.05 * S;
    pos[i * 3 + 2] = Math.sin(ang) * rad * DEPTH;
  });

  // 4. Tree edge flags.
  const isBranchRoot = (i: number) => depth[i] === 0 && trunkIndex[i] < 0 && community[i] >= 0 && !isSource(i) && !isHub(i);
  for (let k = 0; k < m; k++) {
    const a = edges[k * 2];
    const b = edges[k * 2 + 1];
    let f = 0;
    if (parent[a] === b || parent[b] === a) f |= TREE_EDGE;
    if (trunkIndex[a] >= 0 && trunkIndex[b] >= 0) f |= TREE_SPINE | TREE_EDGE;
    if ((trunkIndex[a] >= 0 && isBranchRoot(b)) || (trunkIndex[b] >= 0 && isBranchRoot(a))) f |= TREE_EDGE;
    if (isSource(a) || isSource(b)) f |= TREE_EDGE;
    treeEdge[k] = f;
  }

  return { positions: pos, parent, level: depth, trunk, treeEdge };
}

/** Build the ZF scene + layout from Aswattha's graph export. */
export function layoutGraph(graph: Graph, notes: NoteSummary[], opts: { layout?: LayoutMode } = {}): GraphLayout {
  const tree = (opts.layout ?? "tree") === "tree";
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const now = Date.now();
  const weekAgo = now - 7 * 86_400_000;

  const grouped = groupRegions(graph);
  const communityByName = new Map<string, number>();
  grouped.names.forEach((name, i) => communityByName.set(name, i));

  const noteIdSet = new Set(graph.nodes.map((n) => n.id));
  const branches = (graph.concepts ?? [])
    .map((c) => ({ c, members: c.members.filter((m) => noteIdSet.has(m)) }))
    .filter((b) => b.members.length >= 2);
  const baseN = graph.nodes.length;
  const branchCount = branches.length;
  const n = baseN + branchCount;
  const ids: string[] = new Array(n);
  const names: string[] = new Array(n);
  const community = new Int32Array(n);
  const state: string[] = new Array(n);
  const role = new Uint8Array(n);
  const created = new Float64Array(n);
  const byId = new Map<string, number>();
  const nodes: LayoutNode[] = new Array(n);
  const regionMembers: number[][] = grouped.names.map(() => []);

  for (let i = 0; i < baseN; i++) {
    const gn = graph.nodes[i];
    const summary = noteById.get(gn.id);
    const folder = folderOf(gn.path);
    const top = folder ? folder.split("/")[0] : "";
    const comm = folder ? (communityByName.get(top) ?? -1) : -1;
    const st = summary ? noteState(summary) : "permanent";
    const createdMs = summary ? Date.parse(summary.created) || gn.updated_ms : gn.updated_ms;
    const fresh = gn.updated_ms >= weekAgo;
    const nodeRole = roleOf(summary, gn);
    ids[i] = gn.id;
    names[i] = gn.title;
    community[i] = comm;
    state[i] = st;
    role[i] = ROLE_ID[nodeRole];
    created[i] = createdMs;
    byId.set(gn.id, i);
    if (comm >= 0) regionMembers[comm].push(i);
    nodes[i] = {
      i,
      id: gn.id,
      title: gn.title,
      path: gn.path,
      tags: gn.tags ?? [],
      x: 0,
      y: 0,
      z: 0,
      wx: 0,
      wy: 0,
      wz: 0,
      r: 2.1,
      glow: 0.55,
      color: paletteHex(NIGHT, comm),
      alpha: 1,
      region: comm,
      kind: comm >= 0 ? "node" : "field",
      role: nodeRole,
      state: st,
      links: gn.link_count,
      backlinks: gn.backlink_count,
      degree: 0,
      createdMs,
      updatedMs: gn.updated_ms,
      fresh,
      freshSeed: hash01(`${gn.id}~`),
      t: 0,
      adj: [],
      px: 0,
      py: 0,
    };
  }

  // Concept hubs: one node per concept branch, coloured by its palette hue.
  for (let k = 0; k < branchCount; k++) {
    const br = branches[k];
    const idx = baseN + k;
    const memberIdx = br.members.map((m) => byId.get(m)).filter((v): v is number => v !== undefined);
    const counts = new Map<number, number>();
    for (const mi of memberIdx) {
      if (community[mi] >= 0) counts.set(community[mi], (counts.get(community[mi]) ?? 0) + 1);
    }
    let comm = -1;
    let bestCount = -1;
    for (const [c, cnt] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
      if (cnt > bestCount) {
        bestCount = cnt;
        comm = c;
      }
    }
    const hubCreated = memberIdx.length ? Math.max(...memberIdx.map((mi) => created[mi])) : now;
    ids[idx] = `concept:${br.c.id}`;
    names[idx] = br.c.name;
    community[idx] = comm;
    state[idx] = "permanent";
    role[idx] = ROLE_ID.concept;
    created[idx] = hubCreated;
    byId.set(ids[idx], idx);
    if (comm >= 0) regionMembers[comm].push(idx);
    nodes[idx] = {
      i: idx,
      id: ids[idx],
      title: br.c.name,
      path: "",
      tags: [],
      x: 0,
      y: 0,
      z: 0,
      wx: 0,
      wy: 0,
      wz: 0,
      r: 3.4,
      glow: 1,
      color: branchHex(br.c.color),
      alpha: 1,
      region: comm,
      kind: "hub",
      role: "concept",
      state: "permanent",
      links: memberIdx.length,
      backlinks: memberIdx.length,
      degree: 0,
      createdMs: hubCreated,
      updatedMs: hubCreated,
      fresh: false,
      freshSeed: hash01(`${ids[idx]}~`),
      t: 1,
      adj: [],
      px: 0,
      py: 0,
    };
  }

  // Bonds → edges (unordered dedupe; a typed relation wins over a plain link).
  // The link direction (from → to) is kept for the tree: it decides parents.
  const edgeList: { a: number; b: number; from: number; to: number; type: string; inferred: boolean }[] = [];
  const seen = new Map<string, number>();
  const edgeRank = (kind: string, inferred: boolean) => (inferred ? 0 : isUntyped(kind) ? 1 : 2);
  for (const e of graph.edges as GraphEdge[]) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const kind = (e.kind || "link").toLowerCase();
    const inferred = isInferred(kind, e.origin);
    const existing = seen.get(key);
    if (existing === undefined) {
      seen.set(key, edgeList.length);
      edgeList.push({ a, b, from: a, to: b, type: kind, inferred });
    } else if (edgeRank(kind, inferred) > edgeRank(edgeList[existing].type, edgeList[existing].inferred)) {
      // An explicit typed relation wins over a plain link, and both win over
      // an inferred suggestion.
      edgeList[existing].type = kind;
      edgeList[existing].inferred = inferred;
      edgeList[existing].from = a;
      edgeList[existing].to = b;
    }
  }
  // Concept stems: the hub carries each member note as a branch.
  const conceptMemberOf = new Map<number, number>();
  for (let k = 0; k < branchCount; k++) {
    const hub = baseN + k;
    for (const mid of branches[k].members) {
      const mi = byId.get(mid);
      if (mi === undefined || mi === hub) continue;
      edgeList.push({ a: hub, b: mi, from: hub, to: mi, type: "concept", inferred: false });
      conceptMemberOf.set(mi, k);
    }
  }
  const m = edgeList.length;
  const edgesU32 = new Uint32Array(m * 2);
  const conceptEdge = new Uint8Array(m);
  const insideEdge = new Uint8Array(m);
  const edgeFrom = new Uint32Array(m);
  const edgeTo = new Uint32Array(m);
  const edgeType: string[] = new Array(m);
  const edgeDir = new Uint8Array(m);
  const edgeInferred = new Uint8Array(m);
  const bridge = new Uint8Array(m);
  const degree = new Uint32Array(n);
  const edges: LayoutEdge[] = new Array(m);
  for (let k = 0; k < m; k++) {
    const e = edgeList[k];
    edgesU32[k * 2] = e.a;
    edgesU32[k * 2 + 1] = e.b;
    edgeFrom[k] = e.from;
    edgeTo[k] = e.to;
    edgeType[k] = e.type;
    const stemSlot = e.from >= baseN ? e.from - baseN : e.to >= baseN ? e.to - baseN : -1;
    const stem = stemSlot >= 0;
    const memberSlotA = conceptMemberOf.get(e.a);
    const memberSlotB = conceptMemberOf.get(e.b);
    const inside = !stem && memberSlotA !== undefined && memberSlotA === memberSlotB;
    conceptEdge[k] = stem ? stemSlot + 1 : 0;
    insideEdge[k] = inside ? 1 : 0;
    const br = !stem && community[e.a] >= 0 && community[e.b] >= 0 && community[e.a] !== community[e.b];
    bridge[k] = br ? 1 : 0;
    degree[e.a]++;
    degree[e.b]++;
    const rel = isRelationKind(e.type) && !e.inferred ? relationInfo(e.type) : null;
    const meta = displayMeta(e.type);
    const col = stem ? branchHex(branches[stemSlot].c.color) : rel ? rel.hex : toHex(relationColour(NIGHT, e.type));
    const directed = !!rel && rel.direction === "forward" && e.from !== e.to;
    edgeDir[k] = directed ? (e.from === e.a ? 1 : 2) : 0;
    edgeInferred[k] = e.inferred ? 1 : 0;
    edges[k] = {
      a: e.a,
      b: e.b,
      from: e.from,
      to: e.to,
      color: col,
      alpha: stem ? 0.6 : inside ? 0.12 : 0.22,
      w: stem ? 1.6 : inside ? 0.7 : 0.9,
      bridge: br,
      type: e.type,
      relation: rel ? rel.id : null,
      concept: stemSlot,
      stem,
      inside,
      glyph: meta.glyph,
      inferred: e.inferred,
      directed,
    };
    nodes[e.a].adj.push(e.b);
    nodes[e.b].adj.push(e.a);
  }

  // Hubs: top 14 by degree (name tie-break), exactly like ZF's `hubs` slice.
  const hubs = Array.from({ length: n }, (_, i) => i).sort((a, b) => degree[b] - degree[a] || cmpStr(names[a], names[b]));
  const hubSet = new Set(hubs.slice(0, 14));
  let minCreated = Infinity;
  let maxCreated = -Infinity;
  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    node.degree = degree[i];
    node.r = 2.1 + Math.sqrt(degree[i]) * 1.25;
    node.glow = hubSet.has(i) ? 1 : 0.55;
    if (node.region >= 0) node.kind = hubSet.has(i) ? "hub" : "node";
    if (created[i] > 0) {
      if (created[i] < minCreated) minCreated = created[i];
      if (created[i] > maxCreated) maxCreated = created[i];
    }
  }
  if (!Number.isFinite(minCreated) || !Number.isFinite(maxCreated)) {
    minCreated = now - 30 * 86_400_000;
    maxCreated = now;
  }
  if (maxCreated <= minCreated) maxCreated = minCreated + 1;
  for (let i = 0; i < n; i++) {
    const norm = (created[i] - minCreated) / (maxCreated - minCreated);
    nodes[i].t = created[i] > 0 ? Math.min(1, Math.max(0, norm)) : 0;
  }

  const communities = grouped.names.map((name, slot) => ({
    name,
    slot,
    count: regionMembers[slot].length,
    members: regionMembers[slot],
  }));

  const trunk = new Uint8Array(n);
  const isHubNode = new Uint8Array(n);
  for (let k = 0; k < branchCount; k++) isHubNode[baseN + k] = 1;
  let treeEdge: Uint8Array = new Uint8Array(m);
  let positions: Float32Array;
  let needsSim = false;
  if (tree) {
    const tl = treeLayout({
      n,
      ids,
      names,
      community,
      role,
      state,
      degree,
      edges: edgesU32,
      from: edgeFrom,
      to: edgeTo,
      communityCount: communities.length,
      isHub: isHubNode,
    });
    positions = tl.positions;
    treeEdge = tl.treeEdge;
    for (const i of tl.trunk) trunk[i] = 1;
  } else {
    positions = n > 0 ? initialLayout({ n, community, communityCount: communities.length, seed: SIM_SEED }) : new Float32Array(0);
    if (n > SYNC_SIM_LIMIT) {
      needsSim = true;
    } else if (n > 0) {
      const force = createForceLayout({
        n,
        edges: edgesU32,
        community,
        communityCount: communities.length,
        initial: positions,
        alpha: 1,
        seed: SIM_SEED,
      });
      let guard = 0;
      while (!force.settled() && guard++ < 400) force.tick();
    }
  }

  // Concept hubs sit at the crown of their branch: above the centroid of
  // their notes, so every stem reads as this branch hanging off the hub.
  const layoutS = layoutRadius(n);
  for (let k = 0; k < branchCount; k++) {
    const hub = baseN + k;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let cnt = 0;
    for (const mid of branches[k].members) {
      const mi = byId.get(mid);
      if (mi === undefined) continue;
      cx += positions[mi * 3];
      cy += positions[mi * 3 + 1];
      cz += positions[mi * 3 + 2];
      cnt++;
    }
    if (cnt > 0) {
      positions[hub * 3] = cx / cnt;
      positions[hub * 3 + 1] = cy / cnt + (tree ? 0.075 : 0.06) * layoutS;
      positions[hub * 3 + 2] = cz / cnt;
    }
  }
  if (tree) {
    for (let k = 0; k < m; k++) {
      if (edges[k].stem) treeEdge[k] = TREE_EDGE | TREE_STEM;
    }
  }

  const scene: ZfScene = {
    ids,
    names,
    n,
    edges: edgesU32,
    edgeType,
    edgeDir,
    edgeInferred,
    bridge,
    degree,
    community,
    state,
    created,
    communities,
    hubs,
    index: byId,
    role,
    trunk,
    treeEdge,
    tree,
    concept: (() => {
      const out = new Uint8Array(n);
      for (let k = 0; k < branchCount; k++) out[baseN + k] = k + 1;
      return out;
    })(),
    conceptColor: (() => {
      const out = new Float32Array(n * 4);
      for (let k = 0; k < branchCount; k++) {
        const hex = branchHex(branches[k].c.color).replace("#", "");
        const num = parseInt(hex, 16);
        const o = (baseN + k) * 4;
        out[o] = ((num >> 16) & 255) / 255;
        out[o + 1] = ((num >> 8) & 255) / 255;
        out[o + 2] = (num & 255) / 255;
        out[o + 3] = 1;
      }
      return out;
    })(),
    conceptEdge,
    insideEdge,
    conceptEdgeColor: (() => {
      const out = new Float32Array(m * 4);
      for (let k = 0; k < m; k++) {
        if (!edges[k].stem) continue;
        const hex = branchHex(branches[edges[k].concept].c.color).replace("#", "");
        const num = parseInt(hex, 16);
        out[k * 4] = ((num >> 16) & 255) / 255;
        out[k * 4 + 1] = ((num >> 8) & 255) / 255;
        out[k * 4 + 2] = (num & 255) / 255;
        out[k * 4 + 3] = 1;
      }
      return out;
    })(),
  };

  const bounds = computeBounds(scene, positions);
  const regions: LayoutRegion[] = grouped.names.map((name, ri) => ({
    name,
    color: paletteHex(NIGHT, ri),
    count: regionMembers[ri].length,
    cx: bounds.cx[ri * 3],
    cy: bounds.cx[ri * 3 + 1],
    cz: bounds.cx[ri * 3 + 2],
    spread: bounds.spread[ri],
    members: regionMembers[ri],
  }));

  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    node.wx = positions[i * 3];
    node.wy = positions[i * 3 + 1];
    node.wz = positions[i * 3 + 2];
    node.x = node.wx;
    node.y = -node.wy;
    node.z = node.wz;
  }

  return {
    nodes,
    edges,
    pulses: [],
    regions,
    byId,
    minCreated,
    maxCreated,
    scene,
    positions,
    needsSim,
    seed: SIM_SEED,
    tree,
  };
}
