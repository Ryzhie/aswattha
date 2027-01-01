// W68 — concept presentation helpers shared by the Canopy, the concept view,
// the local tree and the note rail.

import type { ConceptScore } from "./types";

export interface ConceptColour {
  id: string;
  label: string;
  /** Theme token so the branch follows night and day. */
  css: string;
  /** Night hex for canvas renderers. */
  hex: string;
}

export const CONCEPT_PALETTE: ConceptColour[] = [
  { id: "indigo", label: "Indigo", css: "var(--accent-mark)", hex: "#9197d3" },
  { id: "sky", label: "Sky", css: "var(--sky-mark)", hex: "#87b1c5" },
  { id: "jade", label: "Jade", css: "var(--green-mark)", hex: "#91bd9c" },
  { id: "amber", label: "Amber", css: "var(--amber-mark)", hex: "#ceb478" },
  { id: "rose", label: "Rose", css: "var(--rose-mark)", hex: "#cd96a8" },
  { id: "violet", label: "Violet", css: "var(--violet-mark)", hex: "#af9fce" },
  { id: "clay", label: "Clay", css: "var(--charm-coral-mark)", hex: "#cb9a8b" },
  { id: "teal", label: "Teal", css: "var(--teal-mark)", hex: "#87bfb9" },
];

export function conceptColour(id: string): ConceptColour {
  return CONCEPT_PALETTE.find((c) => c.id === id) ?? CONCEPT_PALETTE[0];
}

export function conceptCss(id: string): string {
  return conceptColour(id).css;
}

export function conceptHex(id: string): string {
  return conceptColour(id).hex;
}

/** A hex colour for a node given a concept palette id or hex value. */
export function branchHex(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  return conceptHex(color);
}

export function integrationLabel(score: ConceptScore): string {
  if (score.integration >= 0.8) return "Very tightly integrated";
  if (score.integration >= 0.62) return "Closely integrated";
  if (score.integration >= 0.5) return "Well integrated";
  return "Loosely linked";
}

export function integrationWords(score: ConceptScore): string {
  const label = integrationLabel(score);
  const pct = Math.round(score.density * 100);
  if (score.coherence > 0) {
    return `${label} — on average each pair of notes shares ${pct}% of the full tie weight, and their meanings sit at ${Math.round(
      score.coherence * 100,
    )}% similarity.`;
  }
  if (score.integration >= 0.8) {
    return `${label} — nearly every pair of notes inside is joined directly; each pair carries ${pct}% of the full tie weight.`;
  }
  return `${label} — most notes are joined directly to the others; each pair carries ${pct}% of the full tie weight.`;
}

export function distinctnessLabel(score: ConceptScore): string {
  if (score.distinctness >= 0.85) return "Stands on its own";
  if (score.distinctness >= 0.68) return "Distinct";
  return "Leans on the rest";
}

export function distinctnessWords(score: ConceptScore): string {
  const pct = Math.round(score.distinctness * 100);
  if (score.distinctness >= 0.85) return `${pct}% of this branch's ties stay inside it — it is a world of its own.`;
  if (score.distinctness >= 0.68) return `${pct}% of this branch's ties stay inside it; a few threads reach the rest of the tree.`;
  return `${pct}% of this branch's ties stay inside it; it shares a lot with the notes around it.`;
}
