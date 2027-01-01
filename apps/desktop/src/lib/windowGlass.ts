// W101 — window transparency. One amount (0..30) drives the CSS plate, the
// settings preview and the OS window effect. The share of the plate that
// actually turns to glass is capped per theme so the text keeps its contrast
// floor over the worst-case wallpaper behind the window.
export const WALL_MAX = 30;

export const WALL_CAP: Record<"night" | "day", number> = { night: 0.1, day: 0.11 };

/** Share of the app plate that becomes see-through at `amount`. */
export function wallBleed(amount: number, theme: "night" | "day"): number {
  const clamped = Math.min(WALL_MAX, Math.max(0, amount));
  return (clamped / WALL_MAX) * WALL_CAP[theme];
}
