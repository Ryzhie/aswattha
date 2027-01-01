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
  { kind: "opposes", verb: "opposes", passive: "opposed by", glyph: "◆", hue: "rose", hint: "a counterpoint to that note" },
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

const CONTRAST_OPEN = /^(but|yet|however|though|although|even though|still|whereas|nevertheless|nonetheless|conversely|instead|unlike|vs\.?|not)\b/i;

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

  if (!s) return { kind: "supports", confidence: 0.4, reason: "the source note has no text yet" };

  // A stored/sigil kind on the source block is the strongest cue.
  if (sourceKind === "contrast") {
    return { kind: "opposes", confidence: 0.8, reason: "it is a contrast note" };
  }
  // W98 — a leading contrastive connective sets the tone even in a question.
  if (CONTRAST_OPEN.test(s)) {
    return { kind: "opposes", confidence: 0.8, reason: "it starts with a contrast cue" };
  }
  if (sourceKind === "question" || s.endsWith("?")) {
    return { kind: "questions", confidence: 0.92, reason: "it ends with “?”" };
  }
  if (sourceKind === "evidence") {
    return { kind: "supports", confidence: 0.86, reason: "it is an evidence note" };
  }
  if (sourceKind === "definition") {
    return { kind: "defines", confidence: 0.85, reason: "it is a definition note" };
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

/**
 * The chip a block carries is the relation it states: only its outgoing link.
 * `visibleBlockLinks` already keeps one connector per source block, so a block
 * shows at most one chip.
 */
export function outgoingBlockLinks(links: BlockLinkView[], fromId: string): BlockLinkView[] {
  return links.filter((l) => l.from === fromId);
}
