import { describe, expect, it } from "vitest";
// @ts-expect-error — node builtins exist under vitest, the app tsconfig ships no node types
import { readFileSync } from "node:fs";

const css: string = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
const nightBlock = css.slice(0, css.indexOf('html[data-theme="night"]'));
const dayStart = css.indexOf('html[data-theme="day"] {');
const dayBlock = css.slice(dayStart, css.indexOf("\n}", dayStart));

function token(block: string, name: string): string {
  const m = block.match(new RegExp(`--${name}\\s*:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`missing --${name}`);
  return m[1].toLowerCase();
}

function rgb(hex: string): [number, number, number] {
  const h = hex.slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function hsl(hex: string): [number, number, number] {
  const [r0, g0, b0] = rgb(hex);
  const r = r0 / 255, g = g0 / 255, b = b0 / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h: number;
  if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function lum(hex: string): number {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const [r, g, b] = rgb(hex);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: string, b: string): number {
  const la = lum(a), lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function lab(hex: string): [number, number, number] {
  const f = (v: number) => {
    const c = v / 255;
    return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92;
  };
  const [r, g, b] = rgb(hex);
  const R = f(r), G = f(g), B = f(b);
  const t = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  const x = t((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = t(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = t((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function deltaE(a: string, b: string): number {
  const A = lab(a), B = lab(b);
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
}

const ROLES = ["sky", "green", "amber", "violet", "rose", "teal"];
const CHARM = [
  "charm-hotpink", "charm-coral", "charm-amber", "charm-lime", "charm-mint", "charm-teal",
  "charm-sky", "charm-electric", "charm-indigo", "charm-violet", "charm-magenta", "charm-rose",
];

const THEMES = [
  { name: "night", block: nightBlock, minS: 0.23, maxS: 0.5, markLift: 0.03 },
  { name: "day", block: dayBlock, minS: 0.36, maxS: 0.64, markLift: -0.03 },
];

describe("W80 colour visibility — palette B role hues", () => {
  for (const theme of THEMES) {
    it(`${theme.name}: role hues carry enough saturation to read as colours`, () => {
      for (const role of ["accent", ...ROLES]) {
        const [, s] = hsl(token(theme.block, role));
        expect(s, `${theme.name} --${role} saturation`).toBeGreaterThanOrEqual(theme.minS);
        expect(s, `${theme.name} --${role} stays dusty, not neon`).toBeLessThanOrEqual(theme.maxS);
      }
    });

    it(`${theme.name}: every hue and mark clears the WCAG text floor on its surfaces`, () => {
      const surfaces = ["bg-0", "bg-1", "bg-2", "panel-solid", "panel-2"];
      const colours = ["accent", "accent-hi", ...ROLES];
      for (const role of colours) {
        for (const surface of surfaces) {
          const ratio = contrast(token(theme.block, role), token(theme.block, surface));
          expect(ratio, `${theme.name} --${role} on --${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const role of ["accent", ...ROLES]) {
        const mark = token(theme.block, `${role}-mark`);
        for (const surface of ["bg-2", "panel-solid", "panel-2"]) {
          expect(contrast(mark, token(theme.block, surface)), `${theme.name} --${role}-mark on --${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`${theme.name}: mark tokens keep the hue and tune lightness for small marks`, () => {
      for (const role of ["accent", ...ROLES, ...CHARM]) {
        const base = token(theme.block, role);
        const mark = token(theme.block, `${role}-mark`);
        const [hb, , lb] = hsl(base);
        const [hm, sm, lm] = hsl(mark);
        const dh = Math.min(Math.abs(hm - hb), 360 - Math.abs(hm - hb));
        expect(dh, `${theme.name} --${role}-mark hue drift`).toBeLessThanOrEqual(4);
        expect(lm - lb, `${theme.name} --${role}-mark lightness`).toBeGreaterThan(theme.markLift - 0.015);
        if (theme.markLift > 0) expect(lm).toBeGreaterThan(lb);
        else expect(lm).toBeLessThan(lb);
        expect(sm).toBeGreaterThanOrEqual(0.2);
      }
    });

    it(`${theme.name}: marks stay distinguishable from each other and the background`, () => {
      const marks = ROLES.map((r) => token(theme.block, `${r}-mark`));
      for (let i = 0; i < marks.length; i++) {
        for (let j = i + 1; j < marks.length; j++) {
          expect(deltaE(marks[i], marks[j]), `${ROLES[i]} vs ${ROLES[j]}`).toBeGreaterThanOrEqual(12);
        }
        expect(deltaE(marks[i], token(theme.block, "bg-2")), `${ROLES[i]} vs surface`).toBeGreaterThanOrEqual(40);
      }
      const charms = CHARM.map((c) => token(theme.block, `${c}-mark`));
      for (let i = 0; i < charms.length; i++) {
        for (let j = i + 1; j < charms.length; j++) {
          expect(deltaE(charms[i], charms[j]), `${CHARM[i]} vs ${CHARM[j]}`).toBeGreaterThanOrEqual(6);
        }
        expect(deltaE(charms[i], token(theme.block, "bg-2")), `${CHARM[i]} vs surface`).toBeGreaterThanOrEqual(40);
      }
    });
  }
});
