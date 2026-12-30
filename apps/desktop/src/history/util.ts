// Shared helpers for the Variorum history surfaces: labels, dates, moment
// lookup, and the quiet-run folding rule.

import type { HistoryView, Moment, NoteMoment } from "../lib/types";

/** An AI act's before/after pair (and restore insurance saves) rides an
 * indigo wash and never folds. */
export function isBracketMoment(m: Moment): boolean {
  const l = (m.label ?? "").trim().toLowerCase();
  if (!l) return false;
  return (
    l === "before restore" ||
    l.startsWith("before ") ||
    l.startsWith("after ") ||
    l === "branched" ||
    l === "new blank take"
  );
}

export function isFoldableAuto(m: Moment): boolean {
  return m.kind === "auto" && !isBracketMoment(m);
}

export function momentKindLabel(m: Moment): string {
  if (m.kind === "manual") return m.label ? `Manual · “${m.label}”` : "Manual save";
  if (isBracketMoment(m)) {
    const l = m.label ?? "";
    return l ? l.charAt(0).toUpperCase() + l.slice(1) : "Bracket save";
  }
  if (m.label) return `Quiet save · ${m.label}`;
  return "Quiet save";
}

export function noteMomentTitle(nm: NoteMoment): string {
  if (nm.label === "initial") return "First version";
  if (nm.label) return nm.label;
  return nm.kind === "manual" ? "Saved version" : "Quiet save";
}

export function noteMomentSub(nm: NoteMoment): string {
  if (nm.kind === "manual") return "Version";
  return "Quiet save";
}

export function shortDate(ms: number, now: number = Date.now()): string {
  const d = new Date(ms);
  const n = new Date(now);
  if (d.toDateString() === n.toDateString()) {
    return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function shortDateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} · ${d.toLocaleTimeString(
    "en-GB",
    { hour: "2-digit", minute: "2-digit", hour12: false },
  )}`;
}

export function clockOf(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function takeName(index: number, label?: string | null): string {
  if (label && label.trim()) return label.trim();
  return `Take ${String.fromCharCode(65 + (index % 26))}`;
}

export function takeLetter(index: number): string {
  return String.fromCharCode(65 + (index % 26));
}

export interface MomentRef {
  blockId: string;
  blockPosition: number;
  takeId: string;
  takeLabel?: string | null;
  takeIndex: number;
  moment: Moment;
}

export function findMoment(history: HistoryView | null, momentId: string): MomentRef | null {
  if (!history) return null;
  for (const b of history.blocks) {
    for (let ti = 0; ti < b.takes.length; ti++) {
      const t = b.takes[ti];
      const m = t.moments.find((x) => x.id === momentId);
      if (m) {
        return {
          blockId: b.block_id,
          blockPosition: b.position,
          takeId: t.take_id,
          takeLabel: t.label,
          takeIndex: ti,
          moment: m,
        };
      }
    }
  }
  return null;
}

/** Earliest moment timestamp for a block across all of its takes. */
export function blockFirstMomentAt(history: HistoryView | null, blockId: string): number | null {
  if (!history) return null;
  let min: number | null = null;
  for (const b of history.blocks) {
    if (b.block_id !== blockId) continue;
    for (const t of b.takes) {
      for (const m of t.moments) {
        if (min === null || m.created_at < min) min = m.created_at;
      }
    }
  }
  return min;
}

/** All moments of a block (active takes newest first, archived takes at the
 * foot), used for stepping ↑/↓ through a block's history. */
export function blockMomentList(history: HistoryView | null, blockId: string): Moment[] {
  if (!history) return [];
  const b = history.blocks.find((x) => x.block_id === blockId);
  if (!b) return [];
  const all: Moment[] = [];
  for (const t of b.takes) all.push(...t.moments);
  return all.sort((a, b2) => b2.created_at - a.created_at || b2.id.localeCompare(a.id));
}

/** Fold consecutive quiet (auto) runs of length >= 2 into one entry. */
export interface FoldRun {
  kind: "fold";
  moments: Moment[];
}
export interface SingleRun {
  kind: "manual" | "auto" | "bracket" | "deleted";
  moments: Moment[];
}

export function foldMoments(moments: Moment[]): Array<FoldRun | SingleRun> {
  const out: Array<FoldRun | SingleRun> = [];
  let i = 0;
  while (i < moments.length) {
    const m = moments[i];
    if (isFoldableAuto(m)) {
      let j = i;
      while (j < moments.length && isFoldableAuto(moments[j])) j++;
      const run = moments.slice(i, j);
      if (run.length >= 2) out.push({ kind: "fold", moments: run });
      else out.push({ kind: "auto", moments: run });
      i = j;
    } else if (m.kind === "manual") {
      out.push({ kind: "manual", moments: [m] });
      i++;
    } else {
      out.push({ kind: "bracket", moments: [m] });
      i++;
    }
  }
  return out;
}
