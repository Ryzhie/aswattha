import { describe, expect, it } from "vitest";
import {
  RELATION_ALIASES,
  RELATION_TOKENS,
  ROLE_CONCEPT,
  ROLE_OUTPUT,
  ROLE_SOURCE,
  buildTheme,
  hexToRgba,
  isContradiction,
  mixRgba,
  paletteColour,
  paletteHex,
  relationColour,
  relationKey,
  roleColour,
  stateColour,
  toHex,
} from "../color";
import {
  ZF_DIST_BASE,
  ZF_FOV,
  buildMatrix,
  defaultCamera,
  dragCamera,
  easeCamera,
  eyeOf,
  flatScale,
  frameCamera,
  frameTree,
  layoutRadius,
  maxDistFor,
  projectPoint,
  spinCamera,
  zoomCamera,
  type Cam3,
} from "../camera";
import { EDGE_DASHED, EDGE_TRAVEL, computePaint, createBuffers, rankNodes, type PaintState } from "../paint";
import {
  ROLE_ID,
  TREE_EDGE,
  TREE_SPINE,
  computeBounds,
  createForceLayout,
  layoutGraph,
  roleOf,
  SIM_REST_CROSS,
  SIM_REST_SAME,
} from "../layout";
import { EDGE_QUAD, FS_EDGE, FS_NODE, FS_NEBULA, FS_STAR, SPRITE_QUAD, VS_EDGE, VS_NODE, VS_NEBULA, VS_STAR } from "../gl3d";
import type { Graph, NoteSummary } from "../../lib/types";

const NIGHT = buildTheme(false);
const DAY = buildTheme(true);
const OBSIDIAN = ["#9298d3", "#8dc4a4", "#cb9a8b", "#af9fd1", "#84c3bc", "#d096a8", "#ccb27b", "#cb9595"];

function fixtureGraph(): { graph: Graph; notes: NoteSummary[] } {
  const mk = (id: string, path: string, title: string, type: string, created: string): NoteSummary => ({
    id,
    path,
    title,
    note_type: type,
    tags: [],
    aliases: [],
    created,
    updated: created,
    updated_ms: Date.parse(created),
    block_count: 3,
  });
  const notes = [
    mk("a", "01 SPECS/a.md", "Alpha", "permanent", "2026-01-05T00:00:00Z"),
    mk("b", "01 SPECS/b.md", "Beta", "developing", "2026-02-05T00:00:00Z"),
    mk("c", "02 MATH/c.md", "Gamma", "permanent", "2026-03-05T00:00:00Z"),
    mk("d", "02 MATH/d.md", "Delta", "fleeting", "2026-04-05T00:00:00Z"),
    mk("e", "root.md", "Field", "permanent", "2026-05-05T00:00:00Z"),
  ];
  const graph: Graph = {
    nodes: notes.map((n) => ({
      id: n.id,
      title: n.title,
      path: n.path,
      tags: [],
      aliases: [],
      updated_ms: n.updated_ms,
      link_count: 1,
      backlink_count: 1,
    })),
    edges: [
      { from: "a", to: "b", kind: "link", count: 1 },
      { from: "a", to: "b", kind: "supports", count: 1 },
      { from: "b", to: "c", kind: "supports", count: 1 },
      { from: "c", to: "d", kind: "contrasts", count: 1 },
      { from: "a", to: "d", kind: "prerequisite-of", count: 1 },
      { from: "d", to: "e", kind: "link", count: 1 },
    ],
    unresolved: [],
  };
  return { graph, notes };
}

describe("ZF palette and tokens", () => {
  it("has 24 slots: 8 vivid, 8 mixed 35% toward text, 8 mixed 30% toward bg", () => {
    expect(NIGHT.palette).toHaveLength(24);
    for (let i = 0; i < 8; i++) {
      expect(toHex(NIGHT.palette[i])).toBe(OBSIDIAN[i]);
      expect(toHex(NIGHT.palette[8 + i])).toBe(toHex(mixRgba(hexToRgba(OBSIDIAN[i]), NIGHT.text, 0.35)));
      expect(toHex(NIGHT.palette[16 + i])).toBe(toHex(mixRgba(hexToRgba(OBSIDIAN[i]), NIGHT.bg, 0.3)));
    }
    expect(paletteHex(NIGHT, 0)).toBe("#9298d3");
    expect(paletteHex(NIGHT, 3)).toBe("#af9fd1");
    expect(paletteHex(NIGHT, 24)).toBe(paletteHex(NIGHT, 0));
    expect(toHex(paletteColour(NIGHT, -1))).toBe(toHex(NIGHT.muted));
  });

  it("maps states and ZF relations to Obsidian tokens", () => {
    expect(toHex(stateColour(NIGHT, "fleeting"))).toBe("#cb9595");
    expect(toHex(stateColour(NIGHT, "permanent"))).toBe("#8dc4a4");
    expect(toHex(stateColour(NIGHT, "developing"))).toBe("#ccb27b");
    expect(toHex(stateColour(NIGHT, "archived"))).toBe(toHex(NIGHT.faint));
    expect(toHex(stateColour(NIGHT, "nonsense"))).toBe(toHex(NIGHT.muted));
    // W67 — every relation takes its hue from the one palette-B vocabulary.
    expect(Object.keys(RELATION_TOKENS)).toHaveLength(20);
    expect(toHex(relationColour(NIGHT, "supports"))).toBe("#91bd9c");
    expect(toHex(relationColour(NIGHT, "contradicts"))).toBe("#cd96a8");
    expect(toHex(relationColour(NIGHT, "expands"))).toBe("#87b1c5");
    expect(toHex(relationColour(NIGHT, "inspired-by"))).toBe("#cb9a8b");
    expect(toHex(relationColour(NIGHT, "question"))).toBe("#af9fce");
    expect(toHex(relationColour(NIGHT, "example"))).toBe("#ceb478");
    expect(toHex(relationColour(NIGHT, "implements"))).toBe("#87bfb9");
    // An untyped link is the neutral "relates to", never a bare faint line.
    expect(toHex(relationColour(NIGHT, "link"))).toBe("#a6a299");
  });

  it("maps Aswattha's relation vocabulary onto one canonical id and hue", () => {
    for (const alias of Object.values(RELATION_ALIASES)) expect(RELATION_TOKENS[alias]).toBeDefined();
    expect(relationKey("extends")).toBe("expands");
    expect(relationKey("contrasts")).toBe("contrasts");
    expect(toHex(relationColour(NIGHT, "contrasts"))).toBe("#c095cb");
    expect(isContradiction("contrasts")).toBe(true);
    expect(isContradiction("contradicts")).toBe(true);
    expect(isContradiction("supports")).toBe(false);
    expect(toHex(relationColour(NIGHT, "prerequisite-of"))).toBe("#87bfb9");
    expect(toHex(relationColour(NIGHT, "exemplifies"))).toBe("#ceb478");
    expect(toHex(relationColour(NIGHT, "cites"))).toBe("#8da6c9");
    expect(toHex(relationColour(NIGHT, "something-custom"))).toBe("#a6a299");
  });

  it("builds the day theme from the same tokens", () => {
    expect(NIGHT.dark).toBe(true);
    expect(DAY.dark).toBe(false);
    expect(toHex(DAY.bg)).toBe("#f9f6ef");
    expect(toHex(NIGHT.bg)).toBe("#070707");
    expect(toHex(NIGHT.text)).toBe("#f1efea");
    expect(toHex(DAY.text)).toBe("#1c1914");
    expect(toHex(DAY.palette[0])).toBe("#262c6c");
    expect(DAY.palette).toHaveLength(24);
  });
});

describe("ZF shaders", () => {
  it("keeps the ported GLSL sources verbatim in structure", () => {
    expect(VS_NODE).toContain("layout(location=0) in vec2 a_corner");
    expect(VS_NODE).toContain("gl_Position = vec4(clip.xy + offset * clip.w, clip.z, clip.w);");
    expect(FS_NODE).toContain("1.0 - smoothstep(0.76, 1.0, d)");
    expect(FS_NODE).toContain("u_glowPass > 0.5");
    expect(VS_EDGE).toContain("vec2 s = mix(sa, sb, a_corner.x) + nrm * a_corner.y * w;");
    expect(VS_EDGE).toContain("float w = a_width * 0.5 + 1.0;");
    expect(VS_EDGE).toContain("v_t = a_corner.x;");
    expect(FS_EDGE).toContain("1.0 - smoothstep(v_half, v_half + 0.9, abs(v_side))");
    expect(FS_EDGE).toContain("mod(v_t * v_len, 9.0) > 4.5");
    expect(FS_EDGE).toContain("u_time / 2600.0");
    expect(VS_EDGE).toContain("v_seed = float(gl_InstanceID);");
    expect(VS_NEBULA).toContain("a_radius");
    expect(FS_NEBULA).toContain("exp(-d * d * 2.4)");
    expect(VS_STAR).toContain("gl_PointSize");
    expect(FS_STAR).toContain("u_star * v_b");
  });

  it("uses the edge quad whose x runs 0→1 along the bond (no extrapolation)", () => {
    expect(Array.from(EDGE_QUAD)).toEqual([0, -1, 1, -1, 0, 1, 1, 1]);
    expect(Array.from(SPRITE_QUAD)).toEqual([-1, -1, 1, -1, -1, 1, 1, 1]);
    const xs = [EDGE_QUAD[0], EDGE_QUAD[2], EDGE_QUAD[4], EDGE_QUAD[6]];
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(1);
  });
});

describe("ZF camera", () => {
  it("defaults to yaw 0.6, pitch -0.32, dist 820 and FOV 2·atan(0.526)", () => {
    const cam = defaultCamera();
    expect(cam).toEqual({ yaw: 0.6, pitch: -0.32, dist: 820, tx: 0, ty: 0, tz: 0, flat: false });
    expect(ZF_FOV).toBeCloseTo(2 * Math.atan(0.526), 12);
    expect(ZF_DIST_BASE).toBeCloseTo(861, 6);
    expect(layoutRadius(0)).toBe(162);
    expect(layoutRadius(100)).toBeCloseTo(140 + 220, 9);
    expect(flatScale({ ...cam, dist: 861 })).toBeCloseTo(1, 12);
  });

  it("places the eye and projects the origin to the stage centre", () => {
    const cam = defaultCamera();
    const eye = eyeOf(cam);
    const cp = Math.cos(cam.pitch);
    expect(eye[0]).toBeCloseTo(cam.dist * cp * Math.sin(cam.yaw), 3);
    expect(eye[1]).toBeCloseTo(-cam.dist * Math.sin(cam.pitch), 3);
    expect(eye[2]).toBeCloseTo(cam.dist * cp * Math.cos(cam.yaw), 3);
    const m = buildMatrix(cam, 1200, 830, new Float32Array(16));
    const origin = projectPoint(m, cam, 0, 0, 0, 1200, 830)!;
    expect(origin.x).toBeCloseTo(600, 3);
    expect(origin.y).toBeCloseTo(415, 3);
    expect(origin.depth).toBeCloseTo(cam.dist, 2);
    expect(origin.scale).toBeCloseTo(830 / 2 / Math.tan(ZF_FOV / 2) / cam.dist, 3);
    const up = projectPoint(m, cam, 0, 60, 0, 1200, 830)!;
    expect(up.y).toBeLessThan(origin.y);
    const nearer = projectPoint(m, cam, eye[0], eye[1], eye[2], 1200, 830);
    expect(nearer).toBeNull();
  });

  it("projects the flat sheet with +x right and +z down", () => {
    const cam: Cam3 = { ...defaultCamera(true), dist: ZF_DIST_BASE, tx: 0, tz: 0 };
    const m = buildMatrix(cam, 1000, 800, new Float32Array(16));
    const o = projectPoint(m, cam, 0, 0, 0, 1000, 800)!;
    expect(o.x).toBeCloseTo(500, 3);
    expect(o.y).toBeCloseTo(400, 3);
    const p = projectPoint(m, cam, 100, 50, 60, 1000, 800)!;
    expect(p.x).toBeCloseTo(600, 3);
    expect(p.y).toBeCloseTo(460, 3);
    expect(p.scale).toBeCloseTo(1, 12);
  });

  it("frames the 3D cloud by radius and the flat sheet by span (A2e)", () => {
    const pts = new Float32Array([10 + 100, 20, 30, 10 - 100, 20, 30, 10, 20 + 100, 30, 10, 20 - 100, 30]);
    const goal = frameCamera(defaultCamera(), pts, 4)!;
    expect(goal.tx).toBeCloseTo(10, 6);
    expect(goal.ty).toBeCloseTo(20, 6);
    expect(goal.tz).toBeCloseTo(30, 6);
    expect(goal.dist).toBeCloseTo(260, 6); // default min 260 floors radius·2.25 = 225
    expect(frameCamera(defaultCamera(), pts, 4, { min: 100 })!.dist).toBeCloseTo(225, 6);
    expect(frameCamera(defaultCamera(), pts, 4, { min: 300 })!.dist).toBe(300);
    const flatPts = new Float32Array([-100, 0, -50, 100, 0, -50, 0, 0, 50, 0, 0, -50]);
    const flatGoal = frameCamera(defaultCamera(true), flatPts, 4)!;
    expect(flatGoal.tx).toBeCloseTo(0, 6);
    expect(flatGoal.tz).toBeCloseTo(0, 6);
    expect(flatGoal.dist).toBeCloseTo(200 * 1.9, 6);
    expect(frameCamera(defaultCamera(true), flatPts, 4, { min: 260, shift: 0.5 })!.dist).toBe(260);
    expect(frameCamera(defaultCamera(), pts, 0)).toBeNull();
  });

  it("eases exponentially (1 - 0.0022^(dt/1000)) and snaps under 0.5", () => {
    const cam = defaultCamera();
    const goal = { dist: 1000 };
    expect(easeCamera(cam, goal, 1000, true)).toBeNull();
    expect(cam.dist).toBe(1000);
    const c2 = defaultCamera();
    const k = 1 - Math.pow(0.0022, 16 / 1000);
    const pending = easeCamera(c2, { dist: 1000 }, 16, false);
    expect(pending).not.toBeNull();
    expect(c2.dist).toBeCloseTo(820 + (1000 - 820) * k, 6);
    for (let i = 0; i < 500 && easeCamera(c2, { dist: 1000 }, 16, false); i++);
    expect(c2.dist).toBe(1000);
  });

  it("matches ZF drag, pan, zoom and idle-spin constants (W49: orbit signs invert — the camera grabs the content; pan/zoom constants keep ZF parity)", () => {
    const cam = defaultCamera();
    const from = { ...cam };
    dragCamera(cam, from, 100, 0, false);
    expect(cam.yaw).toBeCloseTo(from.yaw - 0.5, 12);
    dragCamera(cam, from, 0, 10_000, false);
    expect(cam.pitch).toBe(-1.45);
    const pan = { ...from };
    dragCamera(pan, from, 100, 50, true);
    expect(pan.tx).toBeCloseTo(from.tx - 100 * Math.cos(from.yaw) * (from.dist / 900), 9);
    expect(pan.tz).toBeCloseTo(from.tz + 100 * Math.sin(from.yaw) * (from.dist / 900), 9);
    expect(pan.ty).toBeCloseTo(from.ty + 50 * (from.dist / 900), 9);
    const flat: Cam3 = { ...defaultCamera(true), dist: 861 };
    dragCamera(flat, { ...flat }, 30, -40, false);
    expect(flat.tx).toBeCloseTo(-30, 9);
    expect(flat.tz).toBeCloseTo(40, 9);
    const zoom = defaultCamera();
    zoomCamera(zoom, Math.exp(0.0012 * 240), maxDistFor(32));
    expect(zoom.dist).toBeCloseTo(820 * Math.exp(0.288), 6);
    zoomCamera(zoom, 1e-6, maxDistFor(32));
    expect(zoom.dist).toBe(60);
    zoomCamera(zoom, 1e9, maxDistFor(32));
    expect(zoom.dist).toBeCloseTo(layoutRadius(32) * 9, 6);
    const spin = defaultCamera();
    spinCamera(spin, 1000);
    expect(spin.yaw).toBeCloseTo(0.65, 12);
  });
});

describe("ZF paint pass (D2e)", () => {
  function setup() {
    const { graph, notes } = fixtureGraph();
    const layout = layoutGraph(graph, notes, { layout: "force" });
    const scene = layout.scene;
    const st: PaintState = {
      lit: null,
      focus: null,
      fade: 0,
      colorBy: "region",
      timeCursor: Infinity,
      edgeAsk: null,
      hubs: new Set(scene.hubs),
      tree: false,
    };
    const out = createBuffers(scene.n, scene.edges.length / 2);
    computePaint(scene, NIGHT, st, out);
    return { layout, scene, st, out };
  }

  it("dedupes bonds and prefers a typed relation over a plain link", () => {
    const { layout, scene } = setup();
    expect(scene.n).toBe(5);
    expect(layout.edges).toHaveLength(5);
    const ab = layout.edges.find((e) => (e.a === 0 && e.b === 1) || (e.a === 1 && e.b === 0))!;
    expect(ab.type).toBe("supports");
    expect(layout.edges.find((e) => e.type === "contrasts")!.bridge).toBe(false);
    expect(layout.edges.find((e) => e.type === "prerequisite-of")!.bridge).toBe(true);
    expect(ab.bridge).toBe(false);
    expect(scene.community[4]).toBe(-1);
    expect(scene.communities.map((c) => c.name)).toEqual(["01 SPECS", "02 MATH"]);
    expect(scene.hubs).toHaveLength(5);
    expect(layout.needsSim).toBe(false);
  });

  it("sizes nodes 2.1 + √deg·1.25 with hub glow 1 and other glow .55", () => {
    const { scene, out } = setup();
    for (let i = 0; i < scene.n; i++) {
      const expected = 2.1 + Math.sqrt(scene.degree[i]) * 1.25;
      expect(out.nodeSize[i]).toBeCloseTo(expected, 5);
      expect(out.nodeGlow[i]).toBe(scene.hubs.includes(i) ? 1 : 0.55);
    }
    expect(out.nodeSize[0]).toBeGreaterThan(out.nodeSize[4]);
  });

  it("colours nodes by palette slot, field nodes muted, and state on demand", () => {
    const { scene, st, out } = setup();
    expect(Array.from(out.nodeColor.slice(0, 4)).map((v) => +v.toFixed(4))).toEqual(
      Array.from(paletteColour(NIGHT, 0)).map((v) => +v.toFixed(4)),
    );
    expect(Array.from(out.nodeColor.slice(4, 8)).map((v) => +v.toFixed(4))).toEqual(
      Array.from(paletteColour(NIGHT, 0)).map((v) => +v.toFixed(4)),
    );
    expect(Array.from(out.nodeColor.slice(8, 12)).map((v) => +v.toFixed(4))).toEqual(
      Array.from(paletteColour(NIGHT, 1)).map((v) => +v.toFixed(4)),
    );
    expect(Array.from(out.nodeColor.slice(16, 20)).map((v) => +v.toFixed(4))).toEqual(
      Array.from(NIGHT.muted).map((v) => +v.toFixed(4)),
    );
    const stateOut = createBuffers(scene.n, scene.edges.length / 2);
    computePaint(scene, NIGHT, { ...st, colorBy: "state" }, stateOut);
    expect(toHex([stateOut.nodeColor[0], stateOut.nodeColor[1], stateOut.nodeColor[2], 1] as [number, number, number, number])).toBe("#8dc4a4");
    expect(toHex([stateOut.nodeColor[12], stateOut.nodeColor[13], stateOut.nodeColor[14], 1] as [number, number, number, number])).toBe("#cb9595");
  });

  it("draws resting edges at 0.9 px, alpha .22, dashed on bridges, coloured by relation", () => {
    const { layout, out } = setup();
    for (let k = 0; k < layout.edges.length; k++) {
      // W67 — typed relations read a touch stronger than plain links at rest.
      const typed = layout.edges[k].type !== "link" && !layout.edges[k].inferred;
      expect(out.edgeWidth[k]).toBeCloseTo(typed ? 1.05 : 0.9, 6);
      expect(out.edgeColor[k * 4 + 3]).toBeCloseTo(typed ? 0.34 : 0.22, 6);
      expect(out.edgeFlags[k] & EDGE_DASHED).toBe(layout.edges[k].bridge ? EDGE_DASHED : 0);
      expect(out.edgeFlags[k] & EDGE_TRAVEL).toBe(0);
    }
    const byType = (t: string) => layout.edges.findIndex((e) => e.type === t);
    expect(toHex([out.edgeColor[byType("supports") * 4], out.edgeColor[byType("supports") * 4 + 1], out.edgeColor[byType("supports") * 4 + 2], 1] as [number, number, number, number])).toBe("#91bd9c");
    expect(toHex([out.edgeColor[byType("contrasts") * 4], out.edgeColor[byType("contrasts") * 4 + 1], out.edgeColor[byType("contrasts") * 4 + 2], 1] as [number, number, number, number])).toBe("#c095cb");
    expect(toHex([out.edgeColor[byType("prerequisite-of") * 4], out.edgeColor[byType("prerequisite-of") * 4 + 1], out.edgeColor[byType("prerequisite-of") * 4 + 2], 1] as [number, number, number, number])).toBe("#87bfb9");
  });

  it("lights a region: strong edges 1.4 + .9·fade, alpha .25 + .55·fade; others fade to .18", () => {
    const { layout, scene, st, out } = setup();
    const lit = new Set([0, 1]);
    computePaint(scene, NIGHT, { ...st, lit, fade: 1 }, out);
    for (let i = 0; i < scene.n; i++) {
      const base = 2.1 + Math.sqrt(scene.degree[i]) * 1.25;
      if (lit.has(i)) {
        expect(out.nodeSize[i]).toBeCloseTo(base * 1.25, 5);
        expect(out.nodeGlow[i]).toBeCloseTo(0.9 + 0.5, 5);
        expect(out.nodeColor[i * 4 + 3]).toBeCloseTo(1, 6);
      } else {
        expect(out.nodeSize[i]).toBeCloseTo(base * 0.65, 5);
        expect(out.nodeGlow[i]).toBeCloseTo(0, 6);
        expect(out.nodeColor[i * 4 + 3]).toBeCloseTo(0.18, 6);
      }
    }
    const ab = layout.edges.findIndex((e) => e.a === 0 && e.b === 1);
    expect(out.edgeWidth[ab]).toBeCloseTo(2.3, 6);
    expect(out.edgeColor[ab * 4 + 3]).toBeCloseTo(0.8, 6);
    expect(out.edgeFlags[ab] & EDGE_TRAVEL).toBe(0);
    const bc = layout.edges.findIndex((e) => (e.a === 1 && e.b === 2) || (e.a === 2 && e.b === 1));
    expect(out.edgeWidth[bc]).toBeCloseTo(0.7, 6);
    expect(out.edgeColor[bc * 4 + 3]).toBeCloseTo(0.025, 6);
  });

  it("marks bridge edges dashed and adds travel pulses only when asking bridges", () => {
    const { layout, scene, st, out } = setup();
    const lit = new Set([0, 1, 2, 3, 4]);
    computePaint(scene, NIGHT, { ...st, lit, fade: 1, edgeAsk: "bridges" }, out);
    for (let k = 0; k < layout.edges.length; k++) {
      const e = layout.edges[k];
      if (e.bridge) {
        // ZF: strong bridge edges turn accent and travel, and drop the dash while asking.
        expect(out.edgeFlags[k] & EDGE_DASHED).toBe(0);
        expect(out.edgeFlags[k] & EDGE_TRAVEL).toBe(EDGE_TRAVEL);
        expect(out.edgeWidth[k]).toBeCloseTo(2.3, 6);
        expect(toHex([out.edgeColor[k * 4], out.edgeColor[k * 4 + 1], out.edgeColor[k * 4 + 2], 1] as [number, number, number, number])).toBe(toHex(NIGHT.accent));
      } else {
        expect(out.edgeFlags[k] & EDGE_TRAVEL).toBe(0);
        expect(out.edgeFlags[k] & EDGE_DASHED).toBe(0);
        expect(out.edgeWidth[k]).toBeCloseTo(0.7, 6);
      }
    }
  });

  it("when asking contradictions only contradiction edges stay strong and turn red", () => {
    const { layout, scene, st, out } = setup();
    const lit = new Set([0, 1, 2, 3, 4]);
    computePaint(scene, NIGHT, { ...st, lit, fade: 1, edgeAsk: "contradicts" }, out);
    for (let k = 0; k < layout.edges.length; k++) {
      const e = layout.edges[k];
      if (e.type === "contrasts") {
        expect(out.edgeWidth[k]).toBeCloseTo(2.3, 6);
        expect(out.edgeColor[k * 4 + 3]).toBeCloseTo(0.8, 6);
        expect(toHex([out.edgeColor[k * 4], out.edgeColor[k * 4 + 1], out.edgeColor[k * 4 + 2], 1] as [number, number, number, number])).toBe(toHex(NIGHT.red));
        expect(out.edgeFlags[k] & EDGE_DASHED).toBe(e.bridge ? EDGE_DASHED : 0);
        expect(out.edgeFlags[k] & EDGE_TRAVEL).toBe(0);
      } else {
        expect(out.edgeWidth[k]).toBeCloseTo(0.7, 6);
      }
    }
  });

  it("hides nodes and edges newer than the time cursor", () => {
    const { scene, st, out } = setup();
    const cursor = Date.parse("2026-03-15T00:00:00Z");
    computePaint(scene, NIGHT, { ...st, timeCursor: cursor }, out);
    expect(out.nodeColor[0 * 4 + 3]).toBe(1);
    expect(out.nodeColor[2 * 4 + 3]).toBe(1);
    expect(out.nodeColor[3 * 4 + 3]).toBe(0);
    expect(out.nodeSize[3]).toBe(0);
    expect(out.nodeGlow[3]).toBe(0);
    expect(out.edgeWidth[0]).toBeGreaterThan(0);
    const cd = scene.edges.length / 2 - 2;
    expect(out.edgeColor[cd * 4 + 3]).toBe(0);
    expect(out.edgeWidth[cd]).toBe(0);
  });

  it("ranks hubs by degree", () => {
    const deg = new Uint32Array([1, 4, 2, 5, 3]);
    expect(rankNodes([0, 1, 2, 3, 4], deg, 2)).toEqual([3, 1]);
    expect(rankNodes([0, 1, 2], deg, 5)).toEqual([1, 2, 0]);
  });
});

describe("ZF layout", () => {
  it("settles deterministically for small graphs and keeps the same-community rest shorter", () => {
    expect(SIM_REST_SAME).toBe(26);
    expect(SIM_REST_CROSS).toBe(90);
    const a = fixtureGraph();
    const b = fixtureGraph();
    const l1 = layoutGraph(a.graph, a.notes, { layout: "force" });
    const l2 = layoutGraph(b.graph, b.notes, { layout: "force" });
    expect(l1.needsSim).toBe(false);
    expect(Array.from(l1.positions)).toEqual(Array.from(l2.positions));
    expect(l1.positions.some((v) => v !== 0)).toBe(true);
    const span = (pos: Float32Array, a: number, b: number) =>
      Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]);
    // a-b are in the same region and linked; b-c are cross-region and linked.
    const same = span(l1.positions, 0, 1);
    const cross = span(l1.positions, 1, 2);
    expect(cross).toBeGreaterThan(same);
  });

  it("relaxes a force layout to rest and reports bounds per community", () => {
    const n = 60;
    const community = new Int32Array(n);
    for (let i = 0; i < n; i++) community[i] = i % 3;
    const edges: number[] = [];
    for (let i = 0; i < n - 3; i++) {
      edges.push(i, i + 3);
      if (i % 4 === 0) edges.push(i, i + 1);
    }
    const force = createForceLayout({ n, edges: new Uint32Array(edges), community, communityCount: 3 });
    const before = Array.from(force.positions);
    let guard = 0;
    while (!force.settled() && guard++ < 400) force.tick();
    expect(force.settled()).toBe(true);
    expect(force.ticks).toBeLessThanOrEqual(400);
    expect(Array.from(force.positions)).not.toEqual(before);
    for (const v of force.positions) expect(Number.isFinite(v)).toBe(true);
  });

  it("marks large graphs as needing asynchronous simulation", () => {
    const n = 400;
    const notes: NoteSummary[] = [];
    const nodes = [];
    for (let i = 0; i < n; i++) {
      const id = `n${i}`;
      const path = `${String(i % 4).padStart(2, "0")} REGION/r${i % 4}/n${i}.md`;
      notes.push({
        id,
        path,
        title: `Note ${i}`,
        note_type: "permanent",
        tags: [],
        aliases: [],
        created: "2026-01-01T00:00:00Z",
        updated: "2026-01-01T00:00:00Z",
        updated_ms: Date.parse("2026-01-01T00:00:00Z"),
        block_count: 1,
      });
      nodes.push({ id, title: `Note ${i}`, path, tags: [], aliases: [], updated_ms: Date.parse("2026-01-01T00:00:00Z"), link_count: 0, backlink_count: 0 });
    }
    const edges = [];
    for (let i = 0; i < n - 4; i += 3) edges.push({ from: `n${i}`, to: `n${i + 4}`, kind: "link", count: 1 });
    const layout = layoutGraph({ nodes, edges, unresolved: [] }, notes, { layout: "force" });
    expect(layout.scene.n).toBe(n);
    expect(layout.needsSim).toBe(true);
    expect(layout.scene.communities).toHaveLength(4);
  });
});

describe("edge quad geometry receipt (no needles)", () => {
  // Replicates VS_EDGE: corners = mix(sa, sb, corner.x) + nrm * corner.y * (w/2 + 1),
  // with the fragment fading to zero at |v_side| = w/2 + 0.9.
  function quadBounds(
    a: { x: number; y: number },
    b: { x: number; y: number },
    width: number,
    corners: number[],
  ) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.max(Math.hypot(dx, dy), 0.0001);
    const nx = -dy / len;
    const ny = dx / len;
    const w = width * 0.5 + 1;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < corners.length; i += 2) {
      const t = corners[i];
      const side = corners[i + 1];
      xs.push(a.x + (b.x - a.x) * t + nx * side * w);
      ys.push(a.y + (b.y - a.y) * t + ny * side * w);
    }
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  }

  function receipt(corners: number[], checkBound = true) {
    const { graph, notes } = fixtureGraph();
    const layout = layoutGraph(graph, notes, { layout: "force" });
    const scene = layout.scene;
    const st: PaintState = { lit: null, focus: null, fade: 0, colorBy: "region", timeCursor: Infinity, edgeAsk: null, hubs: new Set(scene.hubs), tree: false };
    const out = createBuffers(scene.n, scene.edges.length / 2);
    computePaint(scene, NIGHT, st, out);
    const cam = defaultCamera();
    const W = 1200;
    const H = 830;
    const m = buildMatrix(cam, W, H, new Float32Array(16));
    const pts = [];
    for (let i = 0; i < scene.n; i++) pts.push(projectPoint(m, cam, layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2], W, H));
    let maxOver = 0;
    let checked = 0;
    for (let k = 0; k < scene.edges.length / 2; k++) {
      const a = pts[scene.edges[k * 2]];
      const b = pts[scene.edges[k * 2 + 1]];
      if (!a || !b) continue;
      checked++;
      const width = out.edgeWidth[k];
      const q = quadBounds(a, b, width, corners);
      const segMinX = Math.min(a.x, b.x);
      const segMaxX = Math.max(a.x, b.x);
      const segMinY = Math.min(a.y, b.y);
      const segMaxY = Math.max(a.y, b.y);
      const over = Math.max(segMinX - q.minX, q.maxX - segMaxX, segMinY - q.minY, q.maxY - segMaxY);
      maxOver = Math.max(maxOver, over);
      // visible pixels fade to zero at width/2 + 0.9, inside the quad's width/2 + 1
      if (checkBound) expect(over).toBeLessThanOrEqual(width / 2 + 1 + 1e-6);
    }
    expect(checked).toBe(5);
    return { maxOver, checked };
  }

  it("keeps every edge pixel within its endpoints' bbox plus width/2 + 1", () => {
    const { maxOver, checked } = receipt(Array.from(EDGE_QUAD));
    expect(checked).toBe(5);
    // W67 — typed relations rest at 1.05 px (plain links at 0.9 px).
    expect(maxOver).toBeLessThanOrEqual(1.05 / 2 + 1);
  });

  it("the old shared sprite quad extrapolated along ±1 (2a−b / 2b−a) and overshoots by an edge length", () => {
    const old = receipt([-1, -1, 1, -1, -1, 1, 1, 1], false);
    expect(old.maxOver).toBeGreaterThan(10);
  });
});

describe("ashvattha roles and tree layout", () => {
  function treeFixture(): { graph: Graph; notes: NoteSummary[] } {
    const mk = (id: string, path: string, title: string, type: string, tags: string[] = []): NoteSummary => ({
      id,
      path,
      title,
      note_type: type,
      tags,
      aliases: [],
      created: "2026-01-05T00:00:00Z",
      updated: "2026-01-05T00:00:00Z",
      updated_ms: Date.parse("2026-01-05T00:00:00Z"),
      block_count: 3,
    });
    const notes = [
      mk("s1", "01 SPECS/s1.md", "Reading One", "source"),
      mk("s2", "02 MATH/s2.md", "Reading Two", "literature"),
      mk("h1", "01 SPECS/h1.md", "Spec Hub", "permanent"),
      mk("h2", "02 MATH/h2.md", "Math Hub", "permanent"),
      mk("a1", "01 SPECS/a1.md", "Alpha One", "permanent"),
      mk("a2", "01 SPECS/a2.md", "Alpha Two", "developing"),
      mk("b1", "02 MATH/b1.md", "Beta One", "permanent"),
      mk("b2", "02 MATH/b2.md", "Beta Two", "fleeting"),
      mk("out", "03 OUTPUTS/out.md", "Published Essay", "evergreen"),
      mk("f1", "loose.md", "Loose Note", "permanent"),
    ];
    const graph: Graph = {
      nodes: notes.map((n) => ({
        id: n.id,
        title: n.title,
        path: n.path,
        tags: [],
        aliases: [],
        updated_ms: n.updated_ms,
        link_count: 1,
        backlink_count: 1,
      })),
      edges: [
        { from: "s1", to: "h1", kind: "link", count: 1 },
        { from: "s2", to: "h2", kind: "link", count: 1 },
        { from: "h1", to: "h2", kind: "link", count: 1 },
        { from: "h1", to: "a1", kind: "supports", count: 1 },
        { from: "h1", to: "a2", kind: "supports", count: 1 },
        { from: "h2", to: "b1", kind: "supports", count: 1 },
        { from: "b1", to: "b2", kind: "supports", count: 1 },
        { from: "a1", to: "b1", kind: "contrasts", count: 1 },
        { from: "b1", to: "out", kind: "link", count: 1 },
        { from: "a2", to: "f1", kind: "link", count: 1 },
      ],
      unresolved: [],
    };
    return { graph, notes };
  }

  it("maps sources, concepts and outputs from note type, path and tags", () => {
    const node = (path: string, tags: string[] = []) => ({ path, tags });
    const sum = (note_type: string, tags: string[] = []) => ({ note_type, tags }) as NoteSummary;
    expect(roleOf(sum("source"), node("01 SPECS/a.md"))).toBe("source");
    expect(roleOf(sum("literature"), node("01 SPECS/a.md"))).toBe("source");
    expect(roleOf(undefined, node("sources/paper.md"))).toBe("source");
    expect(roleOf(sum("permanent", ["Literature"]), node("x.md"))).toBe("source");
    expect(roleOf(sum("evergreen"), node("x.md"))).toBe("output");
    expect(roleOf(sum("published"), node("x.md"))).toBe("output");
    expect(roleOf(sum("permanent", ["piece"]), node("x.md"))).toBe("output");
    expect(roleOf(sum("permanent", ["Published"]), node("x.md"))).toBe("output");
    expect(roleOf(sum("permanent"), node("01 SPECS/a.md"))).toBe("concept");
    expect(roleOf(sum("developing"), node("x.md"))).toBe("concept");
    expect(roleOf(undefined, node("x.md"))).toBe("concept");
    expect(ROLE_ID).toEqual({ concept: 0, source: 1, output: 2 });
  });

  it("builds the tree by default and records roles, trunk and tree edges on the scene", () => {
    const { graph, notes } = treeFixture();
    const layout = layoutGraph(graph, notes);
    const scene = layout.scene;
    const at = (id: string) => layout.byId.get(id)!;
    expect(layout.tree).toBe(true);
    expect(scene.tree).toBe(true);
    expect(scene.role[at("s1")]).toBe(ROLE_SOURCE);
    expect(scene.role[at("s2")]).toBe(ROLE_SOURCE);
    expect(scene.role[at("out")]).toBe(ROLE_OUTPUT);
    expect(scene.role[at("h1")]).toBe(ROLE_CONCEPT);
    expect(Array.from(scene.trunk).reduce((a, b) => a + b, 0)).toBe(3);
    const trunkIds = Array.from(scene.trunk)
      .map((v, i) => (v ? i : -1))
      .filter((i) => i >= 0)
      .map((i) => scene.ids[i]);
    expect(trunkIds).toEqual(["h1", "h2", "b1"]);
    const edgeIdx = (from: string, to: string) => {
      for (let k = 0; k < scene.edges.length / 2; k++) if (scene.edges[k * 2] === at(from) && scene.edges[k * 2 + 1] === at(to)) return k;
      return -1;
    };
    const spine = scene.treeEdge[edgeIdx("h1", "h2")];
    expect(spine & TREE_SPINE).toBe(TREE_SPINE);
    expect(spine & TREE_EDGE).toBe(TREE_EDGE);
    const rootEdge = scene.treeEdge[edgeIdx("s1", "h1")];
    expect(rootEdge & TREE_EDGE).toBe(TREE_EDGE);
    expect(rootEdge & TREE_SPINE).toBe(0);
    // The trunk hub → branch root bond is a limb of the fork.
    expect(scene.treeEdge[edgeIdx("h1", "a1")] & TREE_EDGE).toBe(TREE_EDGE);
    // A cross-region bond stays a dashed sub-branch bridge even when it touches the trunk.
    const crossK = edgeIdx("a1", "b1");
    expect(layout.edges[crossK].bridge).toBe(true);
    expect(scene.treeEdge[crossK] & TREE_EDGE).toBe(TREE_EDGE);
    const force = layoutGraph(graph, notes, { layout: "force" });
    expect(force.tree).toBe(false);
    expect(force.scene.tree).toBe(false);
    expect(Array.from(force.scene.treeEdge).every((f) => f === 0)).toBe(true);
  });

  it("places roots above the trunk, the trunk on the spine, branches below, outputs at the tips", () => {
    const { graph, notes } = treeFixture();
    const layout = layoutGraph(graph, notes);
    const scene = layout.scene;
    const pos = layout.positions;
    const at = (id: string) => layout.byId.get(id)!;
    const y = (i: number) => pos[i * 3 + 1];
    const trunk = Array.from(scene.trunk)
      .map((v, i) => (v ? i : -1))
      .filter((i) => i >= 0);
    const sources = [at("s1"), at("s2")];
    const minSourceY = Math.min(...sources.map(y));
    const maxTrunkY = Math.max(...trunk.map(y));
    expect(minSourceY).toBeGreaterThan(maxTrunkY);
    for (const t of trunk) {
      expect(pos[t * 3]).toBe(0);
      expect(pos[t * 3 + 2]).toBe(0);
    }
    expect(y(trunk[0])).toBeGreaterThan(y(trunk[1]));
    expect(y(trunk[1])).toBeGreaterThan(y(trunk[2]));
    for (const id of ["a1", "a2", "b2", "f1"]) expect(y(at(id))).toBeLessThan(Math.min(...trunk.map(y)));
    expect(y(at("out"))).toBeLessThan(y(at("b2")));
    expect(y(at("out"))).toBeLessThan(0);
    // The output sits in its own branch (region 2) at a larger radius than a branch root.
    const out = at("out");
    expect(Math.hypot(pos[out * 3], pos[out * 3 + 2])).toBeGreaterThan(0.5 * layoutRadius(scene.n));
  });

  it("is deterministic: two runs give identical positions", () => {
    const { graph, notes } = treeFixture();
    const a = layoutGraph(graph, notes);
    const b = layoutGraph(graph, notes);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(Array.from(a.scene.treeEdge)).toEqual(Array.from(b.scene.treeEdge));
  });

  it("paints roles with distinct colours, source/output emphasis and tree limb weights", () => {
    const { graph, notes } = treeFixture();
    const layout = layoutGraph(graph, notes);
    const scene = layout.scene;
    const st: PaintState = {
      lit: null,
      focus: null,
      fade: 0,
      colorBy: "role",
      timeCursor: Infinity,
      edgeAsk: null,
      hubs: new Set(scene.hubs),
      tree: true,
    };
    const out = createBuffers(scene.n, scene.edges.length / 2);
    computePaint(scene, NIGHT, st, out);
    const at = (id: string) => layout.byId.get(id)!;
    const hexAt = (i: number) => toHex([out.nodeColor[i * 4], out.nodeColor[i * 4 + 1], out.nodeColor[i * 4 + 2], 1] as [number, number, number, number]);
    expect(hexAt(at("h1"))).toBe(toHex(roleColour(NIGHT, ROLE_CONCEPT)));
    expect(hexAt(at("s1"))).toBe(toHex(roleColour(NIGHT, ROLE_SOURCE)));
    expect(hexAt(at("out"))).toBe(toHex(roleColour(NIGHT, ROLE_OUTPUT)));
    expect(hexAt(at("s1"))).not.toBe(hexAt(at("h1")));
    for (const id of ["s1", "s2"]) {
      const i = at(id);
      const base = 2.1 + Math.sqrt(scene.degree[i]) * 1.25;
      expect(out.nodeSize[i]).toBeCloseTo(base * 1.32 + 0.8, 5);
      expect(out.nodeGlow[i]).toBe(1);
    }
    const o = at("out");
    const outBase = 2.1 + Math.sqrt(scene.degree[o]) * 1.25;
    expect(out.nodeSize[o]).toBeCloseTo(outBase * 1.16, 5);
    expect(out.nodeGlow[o]).toBe(1);

    const edgeIdx = (from: string, to: string) => {
      for (let k = 0; k < scene.edges.length / 2; k++) if (scene.edges[k * 2] === at(from) && scene.edges[k * 2 + 1] === at(to)) return k;
      return -1;
    };
    const spineK = edgeIdx("h1", "h2");
    expect(out.edgeWidth[spineK]).toBeCloseTo(1.5, 5);
    expect(out.edgeColor[spineK * 4 + 3]).toBeCloseTo(0.62, 5);
    const spineCol = Array.from(out.edgeColor.slice(spineK * 4, spineK * 4 + 3)).map((v) => +v.toFixed(4));
    expect(spineCol).toEqual(Array.from(mixRgba(NIGHT.faint, NIGHT.text, 0.5)).slice(0, 3).map((v) => +v.toFixed(4)));

    const rootK = edgeIdx("s1", "h1");
    expect(out.edgeWidth[rootK]).toBeCloseTo(1.2, 5);
    expect(out.edgeColor[rootK * 4 + 3]).toBeCloseTo(0.5, 5);
    const rootCol = toHex([out.edgeColor[rootK * 4], out.edgeColor[rootK * 4 + 1], out.edgeColor[rootK * 4 + 2], 1] as [number, number, number, number]);
    expect(rootCol).toBe(paletteHex(NIGHT, scene.community[at("s1")]));

    const branchK = edgeIdx("h1", "a1");
    expect(out.edgeWidth[branchK]).toBeCloseTo(1.2, 5);
    expect(out.edgeColor[branchK * 4 + 3]).toBeCloseTo(0.5, 5);
    const branchCol = toHex([out.edgeColor[branchK * 4], out.edgeColor[branchK * 4 + 1], out.edgeColor[branchK * 4 + 2], 1] as [number, number, number, number]);
    expect(branchCol).toBe("#91bd9c");

    const bridgeK = edgeIdx("a1", "b1");
    expect(out.edgeWidth[bridgeK]).toBeCloseTo(0.95, 5);
    expect(out.edgeColor[bridgeK * 4 + 3]).toBeCloseTo(0.34, 5);
    expect(out.edgeFlags[bridgeK] & EDGE_DASHED).toBe(EDGE_DASHED);
    expect(out.edgeFlags[bridgeK] & EDGE_TRAVEL).toBe(EDGE_TRAVEL);

    // Force mode keeps the ZF resting edge pass untouched.
    const force = layoutGraph(graph, notes, { layout: "force" });
    const fst: PaintState = { ...st, tree: false, colorBy: "region", hubs: new Set(force.scene.hubs) };
    const fout = createBuffers(force.scene.n, force.scene.edges.length / 2);
    computePaint(force.scene, NIGHT, fst, fout);
    for (let k = 0; k < force.scene.edges.length / 2; k++) {
      const typed = force.scene.edgeType[k] !== "link";
      expect(fout.edgeWidth[k]).toBeCloseTo(typed ? 1.05 : 0.9, 6);
      expect(fout.edgeColor[k * 4 + 3]).toBeCloseTo(typed ? 0.34 : 0.22, 6);
    }
  });

  it("measures branch bounds from branch notes only in the tree (roots and trunk skipped)", () => {
    const positions = new Float32Array([1000, 0, 0, 10, 0, 0, 20, 0, 0]);
    const base = {
      n: 3,
      community: new Int32Array([0, 0, 0]),
      communities: [{ name: "R", slot: 0, count: 3, members: [0, 1, 2] }],
    };
    const treeScene = {
      ...base,
      tree: true,
      role: new Uint8Array([ROLE_SOURCE, ROLE_CONCEPT, ROLE_CONCEPT]),
      trunk: new Uint8Array([0, 0, 0]),
    };
    const treeBounds = computeBounds(treeScene, positions);
    expect(treeBounds.cx[0]).toBeCloseTo(15, 5);
    expect(treeBounds.size[0]).toBe(2);
    const trunkScene = {
      ...base,
      tree: true,
      role: new Uint8Array([ROLE_CONCEPT, ROLE_CONCEPT, ROLE_CONCEPT]),
      trunk: new Uint8Array([1, 0, 0]),
    };
    expect(computeBounds(trunkScene, positions).cx[0]).toBeCloseTo(15, 5);
    const forceBounds = computeBounds({ ...base }, positions);
    expect(forceBounds.cx[0]).toBeCloseTo(1030 / 3, 4);
    expect(forceBounds.size[0]).toBe(3);
  });

  it("frames the whole tree inside the stage in 3D and flat views", () => {
    const { graph, notes } = treeFixture();
    const layout = layoutGraph(graph, notes);
    const scene = layout.scene;
    const W = 1440;
    const H = 900;
    for (const flat of [false, true]) {
      const cam = defaultCamera(flat);
      const goal = frameTree(cam, layout.positions, scene.n, W, H)!;
      expect(goal).not.toBeNull();
      const framed: Cam3 = { ...cam, ...goal };
      const m = buildMatrix(framed, W, H, new Float32Array(16));
      for (let i = 0; i < scene.n; i++) {
        const p = projectPoint(m, framed, layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2], W, H);
        expect(p).not.toBeNull();
        expect(Math.abs(p!.x - W / 2)).toBeLessThanOrEqual(W * 0.5 * 0.78 + 0.01);
        expect(Math.abs(p!.y - H / 2)).toBeLessThanOrEqual(H * 0.5 * 0.78 + 0.01);
      }
      // A taller stage needs at least as much distance as a short one.
      const short = frameTree(cam, layout.positions, scene.n, W, 400)!;
      expect(short.dist).toBeGreaterThanOrEqual(goal.dist! - 1e-6);
    }
    expect(frameTree(defaultCamera(), layout.positions, 0, W, H)).toBeNull();
  });
});
