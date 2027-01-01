// Vault Pulse — the sidebar's living miniature of the vault.
//
// The card is a calm instrument drawn from the real graph: the tree layout's
// own coordinates, the real bonds between those notes, the communities for
// colour. A seeded breath expands each cluster a hair, a faint light crosses
// the strongest bond now and then, and a ripple leaves a note or link that
// just arrived. The component pauses the breath when the app is hidden or
// unfocused so the card rests at zero cost between breaths.

import { hash01 } from "./layout";

export const PULSE_MAX_NODES = 96;
export const PULSE_MAX_BONDS = 64;

export interface PulseInputNode {
  id: string;
  title: string;
  region: number;
  x: number;
  y: number;
  links: number;
  backlinks: number;
  fresh: boolean;
}

export interface PulseInputEdge {
  a: number;
  b: number;
  w: number;
}

export interface PulseInput {
  nodes: PulseInputNode[];
  edges: PulseInputEdge[];
}

/** One community's slow breath: seeded spin, duration and phase. */
export interface PulseCluster {
  x: number;
  y: number;
  /** Degrees of the gentle spin during a breath. */
  spin: number;
  /** Milliseconds for one breath's expansion (seeded). */
  dur: number;
  /** Milliseconds of seeded stagger. */
  delay: number;
}

export interface PulseNode {
  id: string;
  title: string;
  /** Index in the source graph (for edge joins). */
  source: number;
  region: number;
  cluster: number;
  x: number;
  y: number;
  /** Offset from the cluster centroid. */
  dx: number;
  dy: number;
  r: number;
  fresh: boolean;
  degree: number;
}

export interface PulseBond {
  a: number;
  b: number;
  w: number;
  key: string;
}

export interface PulseScene {
  width: number;
  height: number;
  cx: number;
  cy: number;
  nodes: PulseNode[];
  bonds: PulseBond[];
  clusters: PulseCluster[];
  /** Bonds that may carry the travelling light, strongest first. */
  pulseOrder: number[];
}

export interface PulseSnapshot {
  nodes: Set<string>;
  edges: Set<string>;
}

export interface PulseGrowth {
  nodes: string[];
  edges: { a: string; b: string }[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Build the rest frame for a card of `width`×`height` CSS pixels from the real layout (seeded, deterministic). */
export function buildPulseScene(input: PulseInput, width: number, height: number): PulseScene {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const padX = 12;
  const padTop = 30;
  const padBottom = 30;
  const uw = Math.max(24, w - padX * 2);
  const uh = Math.max(24, h - padTop - padBottom);
  const cx = padX + uw / 2;
  const cy = padTop + uh / 2;

  // Budget: the best-connected and freshest notes from every community, so
  // each branch stays represented even on a huge vault.
  const byRegion = new Map<number, { node: PulseInputNode; source: number; score: number }[]>();
  input.nodes.forEach((node, source) => {
    const score = (node.links ?? 0) + (node.backlinks ?? 0) + (node.fresh ? 4 : 0);
    const list = byRegion.get(node.region);
    const item = { node, source, score };
    if (list) list.push(item);
    else byRegion.set(node.region, [item]);
  });
  const regions = [...byRegion.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0] - b[0])
    .slice(0, 8)
    .map(([slot, list]) => ({
      slot,
      list: [...list].sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id)),
    }));

  const picked: { node: PulseInputNode; source: number; slot: number }[] = [];
  let more = true;
  while (more && picked.length < PULSE_MAX_NODES) {
    more = false;
    for (const region of regions) {
      const next = region.list.shift();
      if (!next) continue;
      picked.push({ node: next.node, source: next.source, slot: region.slot });
      more = true;
      if (picked.length >= PULSE_MAX_NODES) break;
    }
  }
  if (picked.length === 0) {
    return { width: w, height: h, cx, cy, nodes: [], bonds: [], clusters: [], pulseOrder: [] };
  }

  // Fit the real layout coordinates into the card. Uniform scale where the
  // aspect lets it breathe; a capped stretch (≤ 1.4×) fills the wide card
  // without turning the tree into a diagram.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of picked) {
    minX = Math.min(minX, p.node.x);
    maxX = Math.max(maxX, p.node.x);
    minY = Math.min(minY, p.node.y);
    maxY = Math.max(maxY, p.node.y);
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  let sx = uw / spanX;
  let sy = uh / spanY;
  if (sx > sy * 1.4) sx = sy * 1.4;
  if (sy > sx * 1.4) sy = sx * 1.4;
  const offX = padX + (uw - spanX * sx) / 2;
  const offY = padTop + (uh - spanY * sy) / 2;

  const raw = picked.map(({ node, source, slot }) => ({
    node,
    source,
    slot,
    px: offX + (node.x - minX) * sx,
    py: offY + (node.y - minY) * sy,
  }));

  const clusterSlots = [...new Set(raw.map((r) => r.slot))];
  const clusterOf = new Map<number, number>();
  clusterSlots.forEach((slot, i) => clusterOf.set(slot, i));

  const clusters: PulseCluster[] = clusterSlots.map((slot, k) => {
    const members = raw.filter((r) => r.slot === slot);
    const x = members.reduce((sum, m) => sum + m.px, 0) / Math.max(1, members.length);
    const y = members.reduce((sum, m) => sum + m.py, 0) / Math.max(1, members.length);
    return {
      x,
      y,
      spin: (k % 2 === 0 ? 1 : -1) * (2.2 + hash01(`pulse-spin${slot}`) * 1.8),
      dur: 900 + hash01(`pulse-dur${slot}`) * 400,
      delay: hash01(`pulse-delay${slot}`) * 260,
    };
  });

  const nodes: PulseNode[] = raw.map(({ node, source, slot, px, py }) => {
    const cluster = clusterOf.get(slot) ?? 0;
    const c = clusters[cluster] ?? { x: cx, y: cy, spin: 0, dur: 1100, delay: 0 };
    const degree = (node.links ?? 0) + (node.backlinks ?? 0);
    const r = 1.35 + Math.min(1.55, Math.sqrt(degree) * 0.36) + (node.fresh ? 0.3 : 0) + hash01(`${node.id}|z`) * 0.25;
    return {
      id: node.id,
      title: node.title,
      source,
      region: node.region,
      cluster,
      x: clamp(px, padX, w - padX),
      y: clamp(py, padTop, h - padBottom),
      dx: px - c.x,
      dy: py - c.y,
      r,
      fresh: !!node.fresh,
      degree,
    };
  });

  const bySource = new Map<number, number>();
  nodes.forEach((n, i) => bySource.set(n.source, i));

  const bondSeen = new Map<string, PulseBond>();
  for (const edge of input.edges) {
    const a = bySource.get(edge.a);
    const b = bySource.get(edge.b);
    if (a === undefined || b === undefined || a === b) continue;
    const ia = Math.min(a, b);
    const ib = Math.max(a, b);
    const key = `${nodes[ia].id}|${nodes[ib].id}`;
    if (bondSeen.has(key)) continue;
    bondSeen.set(key, { a: ia, b: ib, w: edge.w ?? 1, key });
  }
  const bonds = [...bondSeen.values()]
    .sort((x, y) => y.w - x.w || x.key.localeCompare(y.key))
    .slice(0, PULSE_MAX_BONDS)
    .sort((x, y) => x.key.localeCompare(y.key));

  // The travelling light prefers strong bonds long enough to be seen crossing
  // the card; a short tie inside a dense cluster would swallow it.
  const pulseOrder = bonds
    .map((bond, index) => ({
      index,
      w: bond.w,
      len: Math.hypot(nodes[bond.a].x - nodes[bond.b].x, nodes[bond.a].y - nodes[bond.b].y),
    }))
    .filter((c) => c.len >= 24)
    .sort((a, b) => b.w - a.w || b.len - a.len)
    .slice(0, 4)
    .map((c) => c.index);
  if (pulseOrder.length === 0) bonds.forEach((_, i) => { if (i < 4) pulseOrder.push(i); });

  return { width: w, height: h, cx, cy, nodes, bonds, clusters, pulseOrder };
}

/** Nearest node under a pointer (stage coordinates). */
export function hitTestPulse(
  scene: PulseScene,
  x: number,
  y: number,
): { node: PulseNode; x: number; y: number } | null {
  let best: PulseNode | null = null;
  let bestDist = Infinity;
  for (const node of scene.nodes) {
    const dx = node.x - x;
    const dy = node.y - y;
    const dist = dx * dx + dy * dy;
    const reach = Math.max(10, node.r * 2.6 + 4);
    if (dist <= reach * reach && dist < bestDist) {
      best = node;
      bestDist = dist;
    }
  }
  return best ? { node: best, x: best.x, y: best.y } : null;
}

/** Identity snapshot used to spot new notes and new links. */
export function snapshotPulse(input: PulseInput): PulseSnapshot {
  const nodes = new Set<string>();
  for (const n of input.nodes) nodes.add(n.id);
  const edges = new Set<string>();
  for (const e of input.edges) {
    const a = input.nodes[e.a]?.id;
    const b = input.nodes[e.b]?.id;
    if (!a || !b || a === b) continue;
    edges.add(a < b ? `${a}|${b}` : `${b}|${a}`);
  }
  return { nodes, edges };
}

/** What appeared since `prev`: new notes, and links that weren't there before. */
export function pulseGrowth(prev: PulseSnapshot, input: PulseInput): PulseGrowth {
  const nodes: string[] = [];
  for (const n of input.nodes) if (!prev.nodes.has(n.id)) nodes.push(n.id);
  const edges: { a: string; b: string }[] = [];
  for (const e of input.edges) {
    const a = input.nodes[e.a]?.id;
    const b = input.nodes[e.b]?.id;
    if (!a || !b || a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!prev.edges.has(key)) edges.push({ a, b });
  }
  return { nodes, edges };
}
