// W49 — board connector inference (W34 §4.5 cue table, ported from
// crates/aswattha-core/src/links.rs `infer_kind`, mapped onto the board's
// persisted relation vocabulary). Pure: same card text → same relation.
//
// The person drags from a card's pin; the app proposes what the connector
// MEANS from the source card's sentence and shows it as a chip on the edge.
// One tap on the chip adjusts it. Nothing is ever assigned by accident
// (the old `existing.length % RELATIONS.length` rule is gone).

import type { Relation } from "./model";

export interface RelationGuess {
  relation: Relation;
  /** 0–1, straight from the Rust cue table. */
  confidence: number;
  /** Plain-language why, shown in the picker row title. */
  reason: string;
}

/** Below this the picker opens on create with the top guess preselected. */
export const RELATION_CONFIDENCE_FLOOR = 0.62;

function startsWithWord(s: string, w: string): boolean {
  if (!s.startsWith(w)) return false;
  const next = s[w.length];
  return next === undefined || !/[a-z0-9]/i.test(next);
}

function sourceLikeTail(tail: string): boolean {
  return /(^|\s)(p{1,2}\.|ch\.|pp\.)/i.test(tail) || /^[A-Z][A-Za-z.'’-]{1,40}$/.test(tail.trim());
}

function hasFiniteVerb(lower: string): boolean {
  return /\b(is|are|was|were|be|been|has|have|had|does|do|did|can|could|should|would|will|may|might|must|makes|make|needs|need|means|gives|takes|gets|keeps|runs|works|fails|wins|shows|proves|argues|builds|reads|feels|seems)\b/.test(
    lower,
  );
}

/**
 * What does a connector FROM this card mean? The cue order matches the Rust
 * `infer_kind` table so both layers propose the same thing for the same
 * sentence. Mappings onto the board vocabulary:
 *   question → "question" · definition → "expands" (sky = definition/branch)
 *   evidence → "supports" · contrast → "contradicts" · fleeting/aside → "link"
 *   step / implementation cues → "implements" · example cues → "example"
 *   bare declarative → "expands" · fragment → "link"
 */
export function inferRelation(sourceText: string): RelationGuess {
  const t = (sourceText ?? "").trim();
  if (!t) return { relation: "link", confidence: 0.5, reason: "the card has no text yet" };
  const lower = t.toLowerCase();
  const words = t.split(/\s+/).filter(Boolean).length;
  const terminal = /[.!?;…]$/.test(t);

  // question
  if (t.endsWith("?")) return { relation: "question", confidence: 0.92, reason: "it ends with “?”" };
  if (t.includes("?") && /^(what|why|how|when|where|who|which|whose|whom|is|are|was|were|do|does|did|can|could|should|would|will|have|has|might)\b/i.test(t)) {
    return { relation: "question", confidence: 0.8, reason: "it opens with a question" };
  }

  // definition
  if (t.includes(" : ") || t.includes(" = ") || lower.includes(" means ") || lower.includes(" is defined as ")) {
    return { relation: "expands", confidence: 0.85, reason: "it defines a term" };
  }

  // evidence
  if (t.startsWith("“") || t.startsWith('"') || t.startsWith("«")) {
    return { relation: "supports", confidence: 0.86, reason: "it opens with a quote" };
  }
  const dash = t.lastIndexOf(" — ");
  if (dash > 0 && sourceLikeTail(t.slice(dash + 3))) {
    return { relation: "supports", confidence: 0.82, reason: "it cites a source" };
  }

  // contrast
  for (const cue of ["but", "yet", "however", "vs", "not", "instead", "unlike"]) {
    if (startsWithWord(lower, cue)) return { relation: "contradicts", confidence: 0.8, reason: "it opens with a contrast cue" };
  }
  if (lower.includes(", not ") || lower.includes(" — it's ") || lower.includes(" — it’s ")) {
    return { relation: "contradicts", confidence: 0.76, reason: "it pushes against something" };
  }

  // example
  for (const cue of ["for example", "for instance", "e.g.", "such as", "example of"]) {
    if (lower.includes(cue)) return { relation: "example", confidence: 0.8, reason: "it gives an example" };
  }

  // implementation / consequence
  if (/^\s*(\d+[.)]|first|then|next|finally)(\s|$)/i.test(t)) {
    return { relation: "implements", confidence: 0.84, reason: "it is a step" };
  }
  for (const cue of ["therefore", "thus", "hence", "leads to", "results in", "implements", "builds on", "extends", "follows from"]) {
    if (lower.includes(cue)) return { relation: "implements", confidence: 0.72, reason: "it follows from that" };
  }

  // fleeting / aside — honest untyped link
  for (const cue of ["maybe", "perhaps", "possibly", "might"]) {
    if (startsWithWord(lower, cue)) return { relation: "link", confidence: 0.8, reason: "it is a half-formed thought" };
  }
  if (t.includes("~")) return { relation: "link", confidence: 0.72, reason: "it is a half-formed thought" };
  if (t.startsWith("(") && t.endsWith(")")) return { relation: "link", confidence: 0.86, reason: "it is an aside" };

  // expansion / continuation
  for (const cue of ["continues", "develops", "goes beyond", "refines", "narrows", "sharpens", "special case", "generalises", "generalizes", "expands"]) {
    if (lower.includes(cue)) return { relation: "expands", confidence: 0.78, reason: "it develops that thought" };
  }

  // claim vs fragment
  if (words > 5 && hasFiniteVerb(lower)) {
    return { relation: "expands", confidence: 0.65, reason: "it develops that thought" };
  }
  if (words <= 5 && terminal) {
    return { relation: "expands", confidence: 0.64, reason: "it develops that thought" };
  }
  return { relation: "link", confidence: 0.5, reason: "a short fragment — pick what it means" };
}

/** Extract the text a connector infers from, per card kind. */
export function cardInferText(card: {
  kind: string;
  payload: Record<string, unknown>;
  noteText?: string;
}): string {
  if (card.kind === "note") return (card.noteText ?? "").trim();
  const p = card.payload ?? {};
  if (card.kind === "text") return typeof p.text === "string" ? p.text : "";
  if (card.kind === "image") return typeof p.caption === "string" ? p.caption : "";
  if (card.kind === "link") return [p.title, p.url].filter((v): v is string => typeof v === "string").join(" ");
  if (card.kind === "swatch") return typeof p.label === "string" ? p.label : "";
  return "";
}
