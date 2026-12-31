// Graph palette: night hues → day-mapped hues, plus float RGB helpers for GL.

export const DAY_MAP: Record<string, string> = {
  "#5cc8ff": "#1492D2",
  "#58e08c": "#1E9E63",
  "#ffc857": "#C4840B",
  "#b78cff": "#7A52D6",
  "#ff7ab8": "#CF4A8C",
  "#4d9dff": "#2563EB",
  "#ff7a5c": "#C9502F",
  "#e06cff": "#A63FC7",
  "#3fd4c4": "#0E8A80",
  "#9be564": "#5E9E1E",
  "#b9c1e6": "#8a8172",
  "#aab2d8": "#8a8172",
  "#c9c2b4": "#8a8172",
  "#9aa0ff": "#9a7f4f",
  "#c9b48f": "#9a7f4f",
  "#7c83ff": "#4F55E0",
  "#6f7489": "#7e786d",
};

export function colOf(hex: string, day: boolean): string {
  return day ? DAY_MAP[hex] ?? hex : hex;
}

const rgbCache = new Map<string, [number, number, number]>();

/** Hex → normalised RGB, optionally lightened toward white by `k` (0..1). */
export function rgb01(hex: string, lighten = 0): [number, number, number] {
  const key = `${hex}|${lighten}`;
  const hit = rgbCache.get(key);
  if (hit) return hit;
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  const f = (v: number) => (v + (255 - v) * lighten) / 255;
  const out: [number, number, number] = [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)];
  rgbCache.set(key, out);
  return out;
}
