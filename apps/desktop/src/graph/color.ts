// ZettelFlow graph theme — ported from the plugin's `qq` / `Qxt` / `jxt` /
// `y_e` / `__e` / `Bh` / `LHe` / `DHe` (main.js, ZettelFlow 3.8.5).
//
// ZF reads Obsidian CSS tokens from the graph root and derives a 24-slot
// community palette: 8 Obsidian console colours × 3 mixes (vivid, 35% toward
// text, 30% toward background). State and relation colours use the raw tokens.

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

// Obsidian default dark values for those tokens (the exact hex ZF reads at runtime).
const OBSIDIAN_HEX: Record<string, string> = {
  "--color-blue": "#027aff",
  "--color-green": "#44cf6e",
  "--color-orange": "#e9973f",
  "--color-purple": "#a882ff",
  "--color-cyan": "#53dfdd",
  "--color-pink": "#fa99cd",
  "--color-yellow": "#e0de71",
  "--color-red": "#fb464c",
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

export const RELATION_TOKENS: Record<string, string> = {
  link: "--text-faint",
  supports: "--color-green",
  contradicts: "--color-red",
  expands: "--color-blue",
  "inspired-by": "--color-cyan",
  question: "--color-purple",
  example: "--color-orange",
  implements: "--color-yellow",
};

/** Aswattha's wider relation vocabulary mapped onto ZF's eight relation colours. */
export const RELATION_ALIASES: Record<string, string> = {
  grounds: "supports",
  derives: "supports",
  "used-by": "supports",
  contrasts: "contradicts",
  questions: "question",
  answers: "inspired-by",
  exemplifies: "example",
  causes: "example",
  "prerequisite-of": "implements",
  generalises: "expands",
  "special-case-of": "expands",
  refines: "expands",
  extends: "expands",
  same: "link",
  cites: "inspired-by",
};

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

/** Aswattha night/day tokens mapped onto the Obsidian tokens ZF reads. */
const HOST = {
  night: {
    bg: "#050505",
    text: "#f4f1eb",
    muted: "#a8a296",
    faint: "#8f897d",
    accent: "#7c83ff",
    red: "#fb464c",
    yellow: "#e0de71",
    pink: "#fa99cd",
  },
  day: {
    bg: "#f5f1e8",
    text: "#1a1712",
    muted: "#5a5246",
    faint: "#6a6052",
    accent: "#4f55e0",
    red: "#fb464c",
    yellow: "#e0de71",
    pink: "#fa99cd",
  },
} as const;

function tokenColour(token: string, host: (typeof HOST)["night"] | (typeof HOST)["day"]): RGBA {
  if (OBSIDIAN_HEX[token]) return hexToRgba(OBSIDIAN_HEX[token]);
  if (token === "--text-faint") return hexToRgba(host.faint);
  if (token === "--text-muted") return hexToRgba(host.muted);
  if (token === "--text-normal") return hexToRgba(host.text);
  if (token === "--interactive-accent") return hexToRgba(host.accent);
  return hexToRgba("#8b8b8b");
}

export function buildTheme(day: boolean): ZfTheme {
  const host = day ? HOST.day : HOST.night;
  const bg = hexToRgba(host.bg);
  const text = hexToRgba(host.text);
  const palette: RGBA[] = [];
  for (const mix of MIXES) {
    for (const token of OBSIDIAN_TOKENS) {
      const raw = hexToRgba(OBSIDIAN_HEX[token]);
      palette.push(mix.toward === null ? raw : mixRgba(raw, mix.toward === "text" ? text : bg, mix.amount));
    }
  }
  const state: Record<string, RGBA> = {};
  for (const [key, token] of Object.entries(STATE_TOKENS)) state[key] = tokenColour(token, host);
  const relation: Record<string, RGBA> = {};
  for (const [key, token] of Object.entries(RELATION_TOKENS)) relation[key] = tokenColour(token, host);
  const role: RGBA[] = [tokenColour(ROLE_TOKENS[0], host), tokenColour(ROLE_TOKENS[1], host), tokenColour(ROLE_TOKENS[2], host)];
  return {
    dark: luminance(bg) < 0.45,
    bg,
    text,
    muted: hexToRgba(host.muted),
    faint: hexToRgba(host.faint),
    accent: hexToRgba(host.accent),
    red: hexToRgba(host.red),
    yellow: hexToRgba(host.yellow),
    pink: hexToRgba(host.pink),
    palette,
    state,
    stateDefault: hexToRgba(host.muted),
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
  return type in RELATION_TOKENS ? type : RELATION_ALIASES[type] ?? "link";
}

export function relationColour(theme: ZfTheme, type: string): RGBA {
  return theme.relation[relationKey(type)] ?? theme.faint;
}

export function isContradiction(type: string): boolean {
  return relationKey(type) === "contradicts";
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
