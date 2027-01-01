// ZettelFlow graph theme — ported from the plugin's `qq` / `Qxt` / `jxt` /
// `y_e` / `__e` / `Bh` / `LHe` / `DHe` (main.js, ZettelFlow 3.8.5).
//
// ZF reads Obsidian CSS tokens from the graph root and derives a 24-slot
// community palette: 8 Obsidian console colours × 3 mixes (vivid, 35% toward
// text, 30% toward background). State and relation colours use the raw tokens.

import { ALL_RELATIONS, RELATION_ALIASES as VOCAB_ALIASES, displayMeta } from "../zettel/relationModel";

export type RGBA = [number, number, number, number];

const OBSIDIAN_TOKENS = [
  "--color-blue",
  "--color-green",
  "--color-orange",
  "--color-purple",
  "--color-cyan",
  "--color-pink",
  "--color-yellow",
  "--color-red",
] as const;

// Palette B muted family: each ZF token is bound to a charm-wheel token so the
// Canopy, Vault Pulse and mini graphs follow the theme and accent instead of
// carrying their own saturated palette. The hexes mirror tokens.css and are
// only the fallback when no stylesheet is present (tests, SSR).
const ZF_BASE: Record<string, { token: string; night: string; day: string }> = {
  "--color-blue": { token: "--charm-indigo-mark", night: "#9298d3", day: "#262c6c" },
  "--color-green": { token: "--charm-mint-mark", night: "#8dc4a4", day: "#2d6544" },
  "--color-orange": { token: "--charm-coral-mark", night: "#cb9a8b", day: "#683729" },
  "--color-purple": { token: "--charm-violet-mark", night: "#af9fd1", day: "#3f2b67" },
  "--color-cyan": { token: "--charm-teal-mark", night: "#84c3bc", day: "#2b6560" },
  "--color-pink": { token: "--charm-rose-mark", night: "#d096a8", day: "#68293c" },
  "--color-yellow": { token: "--charm-amber-mark", night: "#ccb27b", day: "#6d5624" },
  "--color-red": { token: "--charm-hotpink-mark", night: "#cb9595", day: "#652b2b" },
};

const MIXES: { toward: "text" | "bg" | null; amount: number }[] = [
  { toward: null, amount: 0 },
  { toward: "text", amount: 0.35 },
  { toward: "bg", amount: 0.3 },
];

export const STATE_TOKENS: Record<string, string> = {
  fleeting: "--color-red",
  literature: "--color-orange",
  developing: "--color-yellow",
  permanent: "--color-green",
  evergreen: "--color-cyan",
  archived: "--text-faint",
};

// W67 — relations take their hue from the canonical vocabulary (palette-B
// tokens in data/relations.json), so the Canopy reads the same colour as the
// note strip, the local tree and the Connections panel.
export const RELATION_TOKENS: Record<string, string> = Object.fromEntries(
  ALL_RELATIONS.map((m) => [m.id, m.token]),
);

/** Synonym → canonical id, as stored in the one vocabulary. */
export const RELATION_ALIASES: Record<string, string> = { ...VOCAB_ALIASES };

export const ROLE_CONCEPT = 0;
export const ROLE_SOURCE = 1;
export const ROLE_OUTPUT = 2;
export type RoleId = 0 | 1 | 2;
export type NodeRole = "concept" | "source" | "output";
export const ROLE_NAMES: Record<RoleId, string> = { 0: "Concepts", 1: "Sources", 2: "Outputs" };
export const ROLE_TOKENS: Record<RoleId, string> = { 0: "--color-blue", 1: "--color-cyan", 2: "--color-yellow" };
export const ROLE_IDS: NodeRole[] = ["concept", "source", "output"];

export interface ZfTheme {
  dark: boolean;
  bg: RGBA;
  text: RGBA;
  muted: RGBA;
  faint: RGBA;
  accent: RGBA;
  red: RGBA;
  yellow: RGBA;
  pink: RGBA;
  /** 24 slots: 8 vivid, 8 mixed 35% toward text, 8 mixed 30% toward bg. */
  palette: RGBA[];
  state: Record<string, RGBA>;
  stateDefault: RGBA;
  relation: Record<string, RGBA>;
  /** Role colours indexed by RoleId: concept blue, source cyan, output gold. */
  role: RGBA[];
}

export function hexToRgba(hex: string, alpha = 1): RGBA {
  let h = hex.trim().replace("#", "");
  if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [0.6, 0.6, 0.6, alpha];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : alpha];
}

export function mixRgba(a: RGBA, b: RGBA, t: number): RGBA {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
}

export function rgbaCss(c: RGBA, alpha = c[3]): string {
  const ch = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 1000) / 1000;
  return `rgba(${ch(c[0])}, ${ch(c[1])}, ${ch(c[2])}, ${a})`;
}

export function toHex(c: RGBA): string {
  const ch = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  return `#${ch(c[0])}${ch(c[1])}${ch(c[2])}`;
}

export function luminance(c: RGBA): number {
  const f = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

/** Aswattha night/day tokens — palette B fallbacks when the DOM is absent. */
const HOST = {
  night: {
    bg: "#070707",
    text: "#f1efea",
    muted: "#a6a299",
    faint: "#8c887f",
    accent: "#8087ca",
  },
  day: {
    bg: "#f9f6ef",
    text: "#1c1914",
    muted: "#575043",
    faint: "#665e50",
    accent: "#4850a4",
  },
} as const;

function liveToken(name: string): string | null {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return null;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v : null;
}

function baseHex(token: string, day: boolean): string {
  const spec = ZF_BASE[token];
  if (!spec) return "#8c8880";
  return liveToken(spec.token) ?? (day ? spec.day : spec.night);
}

function hostHex(day: boolean, key: "bg" | "text" | "muted" | "faint" | "accent", token: string): string {
  return liveToken(token) ?? HOST[day ? "day" : "night"][key];
}

function tokenColour(token: string, day: boolean): RGBA {
  if (ZF_BASE[token]) return hexToRgba(baseHex(token, day));
  if (token === "--text-faint") return hexToRgba(hostHex(day, "faint", "--faint"));
  if (token === "--text-muted") return hexToRgba(hostHex(day, "muted", "--dim"));
  if (token === "--text-normal") return hexToRgba(hostHex(day, "text", "--ink"));
  if (token === "--interactive-accent") return hexToRgba(hostHex(day, "accent", "--accent"));
  return hexToRgba(hostHex(day, "faint", "--faint"));
}

export function buildTheme(day: boolean): ZfTheme {
  const bg = hexToRgba(hostHex(day, "bg", "--bg-0"));
  const text = hexToRgba(hostHex(day, "text", "--ink"));
  const palette: RGBA[] = [];
  for (const mix of MIXES) {
    for (const token of OBSIDIAN_TOKENS) {
      const raw = hexToRgba(baseHex(token, day));
      palette.push(mix.toward === null ? raw : mixRgba(raw, mix.toward === "text" ? text : bg, mix.amount));
    }
  }
  const state: Record<string, RGBA> = {};
  for (const [key, token] of Object.entries(STATE_TOKENS)) state[key] = tokenColour(token, day);
  const relation: Record<string, RGBA> = {};
  for (const [key, token] of Object.entries(RELATION_TOKENS)) relation[key] = tokenColour(token, day);
  const role: RGBA[] = [tokenColour(ROLE_TOKENS[0], day), tokenColour(ROLE_TOKENS[1], day), tokenColour(ROLE_TOKENS[2], day)];
  return {
    dark: luminance(bg) < 0.45,
    bg,
    text,
    muted: hexToRgba(hostHex(day, "muted", "--dim")),
    faint: hexToRgba(hostHex(day, "faint", "--faint")),
    accent: hexToRgba(hostHex(day, "accent", "--accent")),
    red: hexToRgba(baseHex("--color-red", day)),
    yellow: hexToRgba(baseHex("--color-yellow", day)),
    pink: hexToRgba(baseHex("--color-pink", day)),
    palette,
    state,
    stateDefault: hexToRgba(hostHex(day, "muted", "--dim")),
    relation,
    role,
  };
}

export function paletteColour(theme: ZfTheme, community: number): RGBA {
  if (community < 0 || theme.palette.length === 0) return theme.muted;
  return theme.palette[community % theme.palette.length];
}

export function stateColour(theme: ZfTheme, state: string): RGBA {
  return theme.state[state] ?? theme.stateDefault;
}

export function roleColour(theme: ZfTheme, role: number): RGBA {
  return theme.role[role] ?? theme.role[ROLE_CONCEPT];
}

export function relationKey(type: string): string {
  return displayMeta(type).id;
}

export function relationColour(theme: ZfTheme, type: string): RGBA {
  const meta = displayMeta(type);
  return hexToRgba(theme.dark ? meta.hex : meta.hexDay);
}

/** Ask-for-contradictions also lights the softer counterpoint (contrasts). */
export function isContradiction(type: string): boolean {
  const id = relationKey(type);
  return id === "contradicts" || id === "contrasts";
}

export function paletteHex(theme: ZfTheme, community: number): string {
  return toHex(paletteColour(theme, community));
}

export function stateHex(theme: ZfTheme, state: string): string {
  return toHex(stateColour(theme, state));
}

export function roleHex(theme: ZfTheme, role: number): string {
  return toHex(roleColour(theme, role));
}
