// Block forms (W34 §3, W52) — a block's kind carried by its SHAPE, not a
// sigil prefix. Same BlockKind enum as aswattha-core; the form is only the
// projection. Threads (W34 §4) speak the five block-link verbs.

import type { BlockLinkKind } from "../lib/types";
import type { BlockKind } from "./sigils";

export interface FormDef {
  kind: BlockKind;
  label: string;
  /** Marker glyph — the always-visible shape handle on the block. */
  glyph: string;
  /** Plain words: what the form means. */
  hint: string;
  /** When the sentence itself implies this form (picker cue). */
  cue: string;
}

export const FORMS: FormDef[] = [
  { kind: "claim", label: "Claim", glyph: "■", hint: "something you're willing to defend", cue: "a declarative sentence" },
  { kind: "question", label: "Question", glyph: "?", hint: "open, waiting on an answer", cue: "ends with “?”" },
  { kind: "definition", label: "Definition", glyph: "≡", hint: "term : what it means", cue: "term : definition" },
  { kind: "evidence", label: "Evidence", glyph: "❝", hint: "a quote that backs something", cue: "“quote” — source" },
  { kind: "quote", label: "Quote", glyph: "“", hint: "someone else's words, kept as borrowed", cue: "a passage from a source" },
  { kind: "contrast", label: "Contrast", glyph: "◆", hint: "pushes against another note", cue: "on the other hand · but · yet · not · instead" },
  { kind: "fleeting", label: "Fleeting", glyph: "~", hint: "half-formed, maybe", cue: "maybe · perhaps · ~" },
  { kind: "aside", label: "Aside", glyph: "↳", hint: "a parked tangent", cue: "(parenthetical)" },
  { kind: "step", label: "Step", glyph: "1", hint: "one step in an ordered chain", cue: "1. · first · then" },
  { kind: "branch", label: "Branch", glyph: "⑂", hint: "a child off the note above", cue: "indented · Tab" },
  { kind: "heading", label: "Heading", glyph: "#", hint: "a section title", cue: "# · a section title" },
  { kind: "plain", label: "Plain", glyph: "·", hint: "just a sentence", cue: "everything else" },
];

const FORM_BY_KIND = new Map<BlockKind, FormDef>(FORMS.map((f) => [f.kind, f]));

export function formOf(kind: BlockKind): FormDef {
  return FORM_BY_KIND.get(kind) ?? FORM_BY_KIND.get("plain")!;
}

/** The five block-link verbs (W34 §4.1): active, passive, glyph, hue token. */
export interface LinkDef {
  verb: string;
  passive: string;
  glyph: string;
  hue: string;
}

export const BLOCK_LINKS: Record<BlockLinkKind, LinkDef> = {
  opposes: { verb: "opposes", passive: "opposed by", glyph: "◆", hue: "--rose" },
  questions: { verb: "questions", passive: "questioned by", glyph: "?", hue: "--violet" },
  supports: { verb: "supports", passive: "supported by", glyph: "✚", hue: "--green" },
  defines: { verb: "defines", passive: "defined by", glyph: "≡", hue: "--sky" },
  answers: { verb: "answers", passive: "answered by", glyph: "✓", hue: "--violet" },
  leads_to: { verb: "led to", passive: "because of", glyph: "→", hue: "--amber" },
  illustrates: { verb: "illustrates", passive: "illustrated by", glyph: "◇", hue: "--teal" },
};

export function linkDef(kind: BlockLinkKind): LinkDef {
  return BLOCK_LINKS[kind] ?? BLOCK_LINKS.supports;
}

/** `term : what it means` → the two halves, or null when it is a plain sentence. */
export function parseDefinition(text: string): { term: string; body: string } | null {
  const t = text.trim();
  const m = /^(.{1,48}?)\s+[:=]\s+(.+)$/.exec(t);
  if (!m) return null;
  const term = m[1].trim();
  if (!term || term.split(/\s+/).length > 4) return null;
  return { term, body: m[2].trim() };
}

/** `“quote” — source, p. 14` → quote + cite, or a bare `— source` tail. */
export function parseEvidence(text: string): { quote: string; cite: string } {
  const t = text.trim();
  const citeSplit = t.split(/\n?\s*—\s+/);
  if (citeSplit.length > 1) {
    const cite = citeSplit.slice(1).join(" — ").trim();
    let quote = citeSplit[0].trim();
    const pair = /^[“"«]([\s\S]*)[”"»]$/.exec(quote);
    if (pair) quote = pair[1];
    if (cite && /^[A-Z]/.test(cite)) return { quote, cite };
  }
  const pair = /^[“"«]([\s\S]*)[”"»]$/.exec(t);
  if (pair && pair[1].trim()) return { quote: pair[1].trim(), cite: "" };
  return { quote: t, cite: "" };
}
