// ZettelFlow graph paint pass — ported from the plugin's `D2e` (paint),
// `j2e` (bounds), `B2e` / `q2e` (label ranking) and `V2e` (picking).
//
// One CPU pass fills the flat instance buffers the shaders and the Canvas2D
// fallback both read: node colour/size/glow and edge colour/width/flags.

import { ROLE_OUTPUT, ROLE_SOURCE, isContradiction, mixRgba, paletteColour, relationColour, roleColour, stateColour, type RGBA, type ZfTheme } from "./color";
import { projectPoint, type Cam3 } from "./camera";
import { TREE_EDGE, TREE_SPINE, type Bounds, type ZfScene } from "./layout";
import type { ColourBy } from "./view";

export const EDGE_DASHED = 1;
export const EDGE_TRAVEL = 2;
export const EDGE_GHOST = 4;
/** W67 — the edge ends in a slanted point at its target (typed, directed). */
export const EDGE_ARROW = 8;

export interface PaintBuffers {
  nodeColor: Float32Array;
  nodeSize: Float32Array;
  nodeGlow: Float32Array;
  edgeColor: Float32Array;
  edgeWidth: Float32Array;
  edgeFlags: Float32Array;
  ghosts: number;
}

export interface Nebulae {
  centre: Float32Array;
  radius: Float32Array;
  color: Float32Array;
  count: number;
  version: number;
}

export interface PaintState {
  lit: Set<number> | null;
  focus: Set<number> | null;
  fade: number;
  colorBy: ColourBy;
  timeCursor: number;
  edgeAsk: "bridges" | "contradicts" | null;
  hubs: Set<number>;
  /** True when the layout is the ashvattha tree (spine / branch / sub-branch edges). */
  tree: boolean;
}

export function createBuffers(n: number, edgeCount: number, ghostCount = 0): PaintBuffers {
  const total = edgeCount + ghostCount;
  return {
    nodeColor: new Float32Array(n * 4),
    nodeSize: new Float32Array(n),
    nodeGlow: new Float32Array(n),
    edgeColor: new Float32Array(total * 4),
    edgeWidth: new Float32Array(total),
    edgeFlags: new Float32Array(total),
    ghosts: 0,
  };
}

export function emptyBuffers(): PaintBuffers {
  return createBuffers(0, 0, 0);
}

export function emptyNebulae(): Nebulae {
  return { centre: new Float32Array(0), radius: new Float32Array(0), color: new Float32Array(0), count: 0, version: 0 };
}

function visibleAt(created: number, cursor: number): boolean {
  return created === 0 || created <= cursor;
}

/** Fill the paint buffers for the current view state (`D2e`). */
export function computePaint(
  scene: ZfScene,
  theme: ZfTheme,
  st: PaintState,
  out: PaintBuffers,
  ghostPairs: Uint32Array = EMPTY_U32,
): void {
  const { lit, focus, colorBy, timeCursor, edgeAsk } = st;
  const u = focus ?? lit;
  const d = focus ? 1 : lit ? st.fade : 0;
  const inSet = (v: number) => (u ? u.has(v) : true);
  const faint = theme.faint;
  const dark = theme.dark;
  for (let v = 0; v < scene.n; v++) {
    const hubSlot = scene.concept[v];
    const colour: RGBA = hubSlot
      ? [scene.conceptColor[v * 4], scene.conceptColor[v * 4 + 1], scene.conceptColor[v * 4 + 2], 1]
      : colorBy === "region"
        ? paletteColour(theme, scene.community[v])
        : colorBy === "state"
          ? stateColour(theme, scene.state[v])
          : roleColour(theme, scene.role[v]);
    const base = hubSlot ? 3.6 + Math.sqrt(scene.degree[v]) * 1.15 : 2.1 + Math.sqrt(scene.degree[v]) * 1.25;
    const role = scene.role[v];
    const y = role === ROLE_SOURCE ? base * 1.32 + 0.8 : role === ROLE_OUTPUT ? base * 1.16 : base;
    const glowBase = role === ROLE_SOURCE || role === ROLE_OUTPUT ? 1 : st.hubs.has(v) ? 1 : 0.55;
    const o = v * 4;
    if (!visibleAt(scene.created[v], timeCursor)) {
      out.nodeColor[o] = colour[0];
      out.nodeColor[o + 1] = colour[1];
      out.nodeColor[o + 2] = colour[2];
      out.nodeColor[o + 3] = 0;
      out.nodeSize[v] = 0;
      out.nodeGlow[v] = 0;
      continue;
    }
    if (!u) {
      out.nodeColor[o] = colour[0];
      out.nodeColor[o + 1] = colour[1];
      out.nodeColor[o + 2] = colour[2];
      out.nodeColor[o + 3] = 1;
      out.nodeSize[v] = y;
      out.nodeGlow[v] = glowBase;
      continue;
    }
    if (inSet(v)) {
      out.nodeColor[o] = colour[0];
      out.nodeColor[o + 1] = colour[1];
      out.nodeColor[o + 2] = colour[2];
      out.nodeColor[o + 3] = 1;
      out.nodeSize[v] = y * (1 + 0.25 * d);
      out.nodeGlow[v] = role === ROLE_SOURCE || role === ROLE_OUTPUT ? 1.4 : 0.9 + 0.5 * d;
    } else {
      const b = d;
      out.nodeColor[o] = colour[0] + (faint[0] - colour[0]) * b;
      out.nodeColor[o + 1] = colour[1] + (faint[1] - colour[1]) * b;
      out.nodeColor[o + 2] = colour[2] + (faint[2] - colour[2]) * b;
      out.nodeColor[o + 3] = 1 - 0.82 * b;
      out.nodeSize[v] = y * (1 - 0.35 * b);
      out.nodeGlow[v] = glowBase * (1 - b);
    }
  }

  const m = scene.edges.length / 2;
  for (let v = 0; v < m; v++) {
    const a = scene.edges[v * 2];
    const b = scene.edges[v * 2 + 1];
    const o = v * 4;
    const w = scene.edgeType[v];
    const bridge = scene.bridge[v] === 1;
    let colour = relationColour(theme, w);
    if (!visibleAt(scene.created[a], timeCursor) || !visibleAt(scene.created[b], timeCursor)) {
      out.edgeColor[o] = colour[0];
      out.edgeColor[o + 1] = colour[1];
      out.edgeColor[o + 2] = colour[2];
      out.edgeColor[o + 3] = 0;
      out.edgeWidth[v] = 0;
      out.edgeFlags[v] = 0;
      continue;
    }
    let flags = (scene.edgeDir?.[v] ? EDGE_ARROW : 0) | (scene.edgeInferred?.[v] ? EDGE_DASHED : 0);
    const stemSlot = scene.conceptEdge[v];
    if (stemSlot > 0) {
      // Concept stem: the branch's own stem, drawn in the branch colour.
      out.edgeColor[o] = scene.conceptEdgeColor[v * 4];
      out.edgeColor[o + 1] = scene.conceptEdgeColor[v * 4 + 1];
      out.edgeColor[o + 2] = scene.conceptEdgeColor[v * 4 + 2];
      out.edgeColor[o + 3] = dark ? 0.72 : 0.55;
      out.edgeWidth[v] = 1.75;
      out.edgeFlags[v] = 0;
      continue;
    }
    const insideTie = scene.insideEdge[v] === 1;
    const tf = st.tree ? scene.treeEdge[v] : 0;
    if (!u) {
      let alpha = dark ? 0.22 : 0.3;
      let width = 0.9;
      // W67 — a typed relation reads a touch stronger than a plain link at
      // rest, in its own hue, so the kinds show before anything is hovered.
      if (scene.edgeType[v] !== "link" && !scene.edgeInferred?.[v]) {
        alpha = dark ? 0.34 : 0.44;
        width = 1.05;
      }
      if (st.tree) {
        if (tf & TREE_SPINE) {
          if (w === "link") colour = mixRgba(faint, theme.text, 0.5);
          alpha = dark ? 0.62 : 0.66;
          width = 1.5;
        } else if (bridge) {
          alpha = dark ? 0.34 : 0.4;
          width = 0.95;
          flags |= EDGE_DASHED | EDGE_TRAVEL;
        } else if (tf & TREE_EDGE) {
          if (w === "link") {
            const c = scene.community[a] >= 0 ? scene.community[a] : scene.community[b];
            if (c >= 0) colour = paletteColour(theme, c);
          }
          alpha = dark ? 0.5 : 0.56;
          width = 1.2;
        }
      } else if (bridge) {
        flags |= EDGE_DASHED;
      }
      if (insideTie) {
        alpha *= 0.55;
        width *= 0.72;
      }
      out.edgeColor[o] = colour[0];
      out.edgeColor[o + 1] = colour[1];
      out.edgeColor[o + 2] = colour[2];
      out.edgeColor[o + 3] = alpha;
      out.edgeWidth[v] = width;
      out.edgeFlags[v] = flags;
      continue;
    }
    const passesAsk = edgeAsk === null || (edgeAsk === "bridges" ? bridge : isContradiction(w));
    const strong = inSet(a) && inSet(b) && (focus !== null || passesAsk);
    if (strong && isContradiction(w)) colour = theme.red;
    if (strong && edgeAsk === "bridges" && bridge) {
      colour = theme.accent;
      flags |= EDGE_TRAVEL;
    } else if (bridge) {
      flags |= EDGE_DASHED;
      if (st.tree) flags |= EDGE_TRAVEL;
    }
    out.edgeColor[o] = colour[0];
    out.edgeColor[o + 1] = colour[1];
    out.edgeColor[o + 2] = colour[2];
    const insideK = insideTie ? 0.5 : 1;
    out.edgeColor[o + 3] = (strong ? 0.25 + 0.55 * d : 0.1 * (1 - d) + 0.025) * insideK;
    out.edgeWidth[v] = (strong ? 1.4 + 0.9 * d : 0.7) * (insideTie ? 0.72 : 1);
    out.edgeFlags[v] = flags;
  }

  // Ghost edges (ZF's suggestion pairs); Aswattha passes none, but keep the path.
  const ghosts = ghostPairs.length / 2;
  for (let v = 0; v < ghosts; v++) {
    const o = (m + v) * 4;
    out.edgeColor[o] = theme.pink[0];
    out.edgeColor[o + 1] = theme.pink[1];
    out.edgeColor[o + 2] = theme.pink[2];
    out.edgeColor[o + 3] = 0.35 + 0.45 * d;
    out.edgeWidth[m + v] = 1.6;
    out.edgeFlags[m + v] = EDGE_DASHED | EDGE_GHOST;
  }
  out.ghosts = ghosts;
}

const EMPTY_U32 = new Uint32Array(0);

/** Community nebula billboards (`updateBounds` + `updateNebulaColours`). */
export function updateNebulae(
  neb: Nebulae,
  scene: ZfScene,
  bounds: Bounds,
  theme: ZfTheme,
  st: PaintState,
  fade: number,
): Nebulae {
  const t = scene.communities.length;
  let out = neb;
  if (out.count !== t || out.centre.length !== t * 3) {
    out = {
      centre: new Float32Array(t * 3),
      radius: new Float32Array(t),
      color: new Float32Array(t * 4),
      count: t,
      version: out.version,
    };
  }
  out.centre.set(bounds.cx);
  const glowK = scene.tree ? 1.55 : 2.3;
  for (let r = 0; r < t; r++) out.radius[r] = bounds.size[r] >= 3 ? bounds.spread[r] * glowK : 0;
  const u = st.focus ?? st.lit;
  const inLit = new Uint32Array(t);
  if (u) {
    for (const s of u) {
      const c = scene.community[s];
      if (c >= 0) inLit[c]++;
    }
  }
  const base = (theme.dark ? 0.2 : 0.11) * (st.colorBy === "region" ? 1 : 0.6) * (scene.tree ? 0.85 : 1);
  for (let s = 0; s < t; s++) {
    const c = paletteColour(theme, s);
    const k = u ? (inLit[s] > 0 ? 0.55 + 0.45 * fade : 1 - 0.75 * fade) : 1;
    out.color[s * 4] = c[0];
    out.color[s * 4 + 1] = c[1];
    out.color[s * 4 + 2] = c[2];
    out.color[s * 4 + 3] = base * k;
  }
  out.version++;
  return out;
}

/** Top-N nodes by degree inside a set (`q2e`). */
export function rankNodes(set: Iterable<number>, degree: Uint32Array, limit = 32): number[] {
  const top: number[] = [];
  for (const i of set) {
    if (top.length < limit) {
      top.push(i);
      if (top.length === limit) top.sort((a, b) => degree[b] - degree[a]);
      continue;
    }
    if (degree[i] <= degree[top[limit - 1]]) continue;
    let k = limit - 1;
    while (k > 0 && degree[top[k - 1]] < degree[i]) k--;
    top.splice(k, 0, i);
    top.pop();
  }
  if (top.length < limit) top.sort((a, b) => degree[b] - degree[a]);
  return top;
}

/** Nearest node under the pointer (`V2e`): 14 px minus √degree. */
export function pickNode(
  matrix: Float32Array,
  cam: Cam3,
  positions: Float32Array,
  nodeColor: Float32Array,
  degree: Uint32Array,
  n: number,
  px: number,
  py: number,
  width: number,
  height: number,
  litFilter: Set<number> | null,
): number | null {
  let best: number | null = null;
  let bestScore = 14;
  for (let h = 0; h < n; h++) {
    if (nodeColor[h * 4 + 3] < 0.004) continue;
    if (litFilter && !litFilter.has(h)) continue;
    const p = projectPoint(matrix, cam, positions[h * 3], positions[h * 3 + 1], positions[h * 3 + 2], width, height);
    if (!p) continue;
    const g = Math.hypot(p.x - px, p.y - py) - Math.sqrt(degree[h]);
    if (g < bestScore) {
      bestScore = g;
      best = h;
    }
  }
  return best;
}

/** Node paint colour as RGBA for a given colour mode (helper for tests/chrome). */
export function nodeColourAt(theme: ZfTheme, scene: ZfScene, i: number, colorBy: "region" | "state"): RGBA {
  return colorBy === "region" ? paletteColour(theme, scene.community[i]) : stateColour(theme, scene.state[i]);
}

export { mixRgba };
