// A compare/selection aim: the standing "now", a whole-note moment, or a
// single take's moment on one block.

export type Aim =
  | { kind: "now" }
  | { kind: "note-moment"; momentId: string }
  | { kind: "block-moment"; blockId: string; takeId: string; momentId: string };

export function aimKey(a: Aim): string {
  if (a.kind === "now") return "now";
  if (a.kind === "note-moment") return `nm:${a.momentId}`;
  return `bm:${a.blockId}:${a.momentId}`;
}

export function sameAim(a: Aim | null, b: Aim | null): boolean {
  if (!a || !b) return false;
  return aimKey(a) === aimKey(b);
}
