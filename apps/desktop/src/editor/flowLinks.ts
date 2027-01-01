// W49 — note-side flow connectors (W34 §4).
//
// The thought stream's block-to-block links are typed (opposes / questions /
// supports / defines / answers) and the Rust core already proposes inferred
// links (`links.rs`) and stores explicit ones. This module holds what the UI
// needs around that: the one vocabulary used by the edge, the verb chip and
// the picker; a deterministic drag-create inference so the same gesture on
// the same sentence always yields the same connector; and the pure lane
// layout the SVG layer draws.

import type { BlockLinkKind, BlockLinkView } from "../lib/types";

export interface FlowKindDef {
  kind: BlockLinkKind;
  verb: string;
  passive: string;
  glyph: string;
  hue: "rose" | "violet" | "green" | "sky";
  hint: string;
}

/** Order is the picker scan order (W34 §4.1). */
export const FLOW_KINDS: FlowKindDef[] = [
  { kind: "opposes", verb: "opposes", passive: "opposed by", glyph: "◆", hue: "rose", hint: "a counterpoint to that block" },
  { kind: "questions", verb: "questions", passive: "questioned by", glyph: "?", hue: "violet", hint: "raises a doubt about it" },
  { kind: "supports", verb: "supports", passive: "supported by", glyph: "✚", hue: "green", hint: "is evidence for it" },
  { kind: "defines", verb: "defines", passive: "defined by", glyph: "≡", hue: "sky", hint: "pins the term it uses" },
  { kind: "answers", verb: "answers", passive: "answered by", glyph: "✓", hue: "violet", hint: "resolves that question" },
];

const KIND_BY_ID = new Map<BlockLinkKind, FlowKindDef>(FLOW_KINDS.map((k) => [k.kind, k]));

export function flowKindDef(kind: BlockLinkKind): FlowKindDef {
  return KIND_BY_ID.get(kind) ?? FLOW_KINDS[0];
}

export function isFlowKind(raw: string): raw is BlockLinkKind {
  return KIND_BY_ID.has(raw as BlockLinkKind);
}

/** Below this the picker opens on drag-create with the top guess preselected. */
export const FLOW_CONFIDENCE_FLOOR = 0.62;

export interface FlowKindGuess {
  kind: BlockLinkKind;
  confidence: number;
  reason: string;
}

export interface FlowBlockFace {
  text: string;
  kind?: string | null;
}

const CONTRAST_OPEN = /^(but|yet|however|vs\.?|not|instead|unlike)\b/i;

function hasFiniteVerb(lower: string): boolean {
  return /\b(is|are|was|were|be|been|has|have|had|does|do|did|can|could|should|would|will|may|might|must|means|makes|needs|gives|takes|gets|shows|proves|argues)\b/.test(
    lower,
  );
}

/**
 * What does a connector dragged FROM `source` TO `target` mean?
 *
 * The cue order matches `crates/aswattha-core/src/links.rs::infer_kind` so the
 * same sentence proposes the same kind on both sides. The result depends only
 * on the two blocks' text and kinds — never on how many connectors already
 * exist — so the same gesture always gives the same answer.
 */
export function inferFlowKind(source: FlowBlockFace, target: FlowBlockFace): FlowKindGuess {
  const s = (source.text ?? "").trim();
  const t = (target.text ?? "").trim();
  const lower = s.toLowerCase();
  const sourceKind = source.kind ?? "";
  const targetKind = target.kind ?? "";

  if (!s) return { kind: "supports", confidence: 0.4, reason: "the source block has no text yet" };

  // A stored/sigil kind on the source block is the strongest cue.
  if (sourceKind === "question" || s.endsWith("?")) {
    return { kind: "questions", confidence: 0.92, reason: "it ends with “?”" };
  }
  if (sourceKind === "contrast") {
    return { kind: "opposes", confidence: 0.8, reason: "it is a contrast block" };
  }
  if (sourceKind === "evidence") {
    return { kind: "supports", confidence: 0.86, reason: "it is an evidence block" };
  }
  if (sourceKind === "definition") {
    return { kind: "defines", confidence: 0.85, reason: "it is a definition block" };
  }

  // Then the sentence cues, in the core's order.
  if (
    s.includes(" : ") ||
    s.includes(" = ") ||
    lower.includes(" means ") ||
    lower.includes(" is defined as ")
  ) {
    return { kind: "defines", confidence: 0.85, reason: "it defines a term (“: / = / means”)" };
  }
  if (/^[“"«]/.test(s)) {
    return { kind: "supports", confidence: 0.86, reason: "it opens with a quote" };
  }
  if (
    CONTRAST_OPEN.test(s) ||
    lower.includes(", not ") ||
    lower.includes(" — it's ") ||
    lower.includes(" — it’s ")
  ) {
    return { kind: "opposes", confidence: 0.8, reason: "it starts with a contrast cue" };
  }

  const targetIsQuestion = targetKind === "question" || t.endsWith("?");
  if (targetIsQuestion) {
    return { kind: "answers", confidence: 0.78, reason: "it answers that question" };
  }

  if (sourceKind === "claim" || hasFiniteVerb(lower)) {
    return { kind: "supports", confidence: 0.55, reason: "a claim bearing on another — no stronger cue" };
  }
  return { kind: "supports", confidence: 0.45, reason: "no clear cue in the sentence" };
}

/**
 * One connector per source block: once the person has said what a block does
 * (an explicit link), the app's guess for that same block is not drawn beside
 * it — no two connectors compete for one block's meaning.
 */
export function visibleBlockLinks(links: BlockLinkView[]): BlockLinkView[] {
  const explicitFroms = new Set(links.filter((l) => l.origin === "explicit").map((l) => l.from));
  return links.filter((l) => l.origin === "explicit" || !explicitFroms.has(l.from));
}

export interface FlowAnchor {
  x: number;
  y: number;
}

export interface FlowSegment {
  id: string;
  from: string;
  to: string;
  lane: number;
  d: string;
  badge: { x: number; y: number };
  end: { x: number; y: number };
}

/** Vertical lanes inside the stream's left rail (px from the stream's left edge). */
export const FLOW_LANES = [7, 15, 23];

const rounded = (n: number) => Math.round(n * 10) / 10;

/**
 * Pure lane layout for the connectors: the first lane whose occupied
 * intervals do not overlap `[min(y) − 8, max(y) + 8]`, else the least-loaded.
 * Same anchors + same links → same paths, badge spots and lanes.
 */
export function layoutFlowLinks(
  anchors: Record<string, FlowAnchor>,
  links: Array<Pick<BlockLinkView, "id" | "from" | "to">>,
  lanes: number[] = FLOW_LANES,
): FlowSegment[] {
  const occupied: Array<Array<[number, number]>> = lanes.map(() => []);
  const placed: FlowAnchor[] = [];
  const out: FlowSegment[] = [];
  for (const link of links) {
    const a = anchors[link.from];
    const b = anchors[link.to];
    if (!a || !b) continue;
    const top = Math.min(a.y, b.y) - 8;
    const bottom = Math.max(a.y, b.y) + 8;
    let laneIdx = -1;
    for (let i = 0; i < lanes.length; i++) {
      const clash = occupied[i].some(([t, bt]) => !(bottom <= t || top >= bt));
      if (!clash) {
        laneIdx = i;
        break;
      }
    }
    if (laneIdx < 0) {
      let least = Infinity;
      for (let i = 0; i < lanes.length; i++) {
        if (occupied[i].length < least) {
          least = occupied[i].length;
          laneIdx = i;
        }
      }
    }
    occupied[laneIdx].push([top, bottom]);
    const lx = lanes[laneIdx];
    const d = `M ${rounded(a.x)} ${rounded(a.y)} C ${rounded(lx)} ${rounded(a.y)} ${rounded(lx)} ${rounded(b.y)} ${rounded(b.x)} ${rounded(b.y)}`;
    const badge = badgeSpot(a, b, lx, placed);
    placed.push(badge);
    out.push({ id: link.id, from: link.from, to: link.to, lane: laneIdx, d, badge, end: { x: b.x, y: b.y } });
  }
  return out;
}

const BADGE_TRIES = [0.5, 0.36, 0.64, 0.25, 0.75, 0.18, 0.82];
const BADGE_GAP = 54;

function cubicAt(a: FlowAnchor, b: FlowAnchor, lx: number, t: number): { x: number; y: number } {
  const mt = 1 - t;
  const x = mt * mt * mt * a.x + 3 * mt * mt * t * lx + 3 * mt * t * t * lx + t * t * t * b.x;
  const y = mt * mt * mt * a.y + 3 * mt * mt * t * a.y + 3 * mt * t * t * b.y + t * t * t * b.y;
  return { x, y };
}

/**
 * The chip sits on the curve (t = 0.5) unless another chip is already there;
 * then it walks along the curve until it is clear of the placed chips.
 */
function badgeSpot(a: FlowAnchor, b: FlowAnchor, lx: number, placed: FlowAnchor[]): FlowAnchor {
  let best = cubicAt(a, b, lx, 0.5);
  let bestGap = -1;
  for (const t of BADGE_TRIES) {
    const pt = cubicAt(a, b, lx, t);
    const gap = placed.length
      ? Math.min(...placed.map((p) => Math.hypot(p.x - pt.x, p.y - pt.y)))
      : BADGE_GAP;
    if (gap >= BADGE_GAP) return pt;
    if (gap > bestGap) {
      bestGap = gap;
      best = pt;
    }
  }
  return best;
}
