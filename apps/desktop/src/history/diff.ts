// View-time word-level diff. Mirrors aswattha-core's `diff.rs` contract:
// tokens are word runs, whitespace runs, and single other characters;
// Myers' shortest edit script bounded by a token-edit budget (past it, one
// coarse change); plain spaces between two changes absorb, paragraph breaks
// never absorb. Nothing is stored.

import type { DiffChange, DiffResult, DiffRun } from "../lib/types";

export const DEFAULT_EDIT_BUDGET = 1000;
const MAX_TOKENS = 4000;

const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;

export function tokenizeWords(text: string): string[] {
  const chars = Array.from(text);
  const out: string[] = [];
  let i = 0;
  while (i < chars.length) {
    const c = chars[i];
    if (WORD.test(c)) {
      const start = i;
      i++;
      while (i < chars.length) {
        const d = chars[i];
        const internalApostrophe =
          (d === "'" || d === "\u2019") && i + 1 < chars.length && WORD.test(chars[i + 1]);
        if (WORD.test(d) || internalApostrophe) i++;
        else break;
      }
      out.push(chars.slice(start, i).join(""));
    } else if (SPACE.test(c)) {
      const start = i;
      while (i < chars.length && SPACE.test(chars[i])) i++;
      out.push(chars.slice(start, i).join(""));
    } else {
      out.push(c);
      i++;
    }
  }
  return out;
}

type Op = "equal" | "delete" | "insert";

function myersOps(a: string[], b: string[], budget: number): Op[] | null {
  const n = a.length;
  const m = b.length;
  if (n + m > MAX_TOKENS) return null;
  const max = Math.min(n + m, budget);
  const trace: Map<number, number>[] = [];
  let v = new Map<number, number>();
  v.set(1, 0);
  let foundD = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(new Map(v));
    const next = new Map(v);
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v.get(k - 1) ?? 0) < (v.get(k + 1) ?? 0))) {
        x = v.get(k + 1) ?? 0;
      } else {
        x = (v.get(k - 1) ?? 0) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      next.set(k, x);
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    v = next;
    if (foundD >= 0) break;
  }
  if (foundD < 0) return null;
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d >= 0; d--) {
    const prev = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && (prev.get(k - 1) ?? 0) < (prev.get(k + 1) ?? 0))) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prev.get(prevK) ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push("equal");
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) {
        ops.push("insert");
        y--;
      } else {
        ops.push("delete");
        x--;
      }
    }
  }
  return ops.reverse();
}

function pushRun(runs: DiffRun[], kind: DiffRun["kind"], text: string) {
  if (!text) return;
  const last = runs[runs.length - 1];
  if (last && last.kind === kind) last.text += text;
  else runs.push({ kind, text });
}

function isPlainSpace(s: string): boolean {
  return s.length > 0 && !s.includes("\n") && s.trim() === "";
}

type RawSeg = { kind: "equal" | "delete" | "insert"; text: string };
type Item = { kind: "equal"; text: string } | { kind: "change"; old: string; new: string };

export function wordDiff(
  oldText: string,
  newText: string,
  budget: number = DEFAULT_EDIT_BUDGET,
): DiffResult {
  if (oldText === newText) {
    const runs: DiffRun[] = oldText ? [{ kind: "equal", text: oldText }] : [];
    return {
      change_count: 0,
      changes: [],
      old_runs: runs.map((r) => ({ ...r })),
      new_runs: runs.map((r) => ({ ...r })),
      unified_runs: runs.map((r) => ({ ...r })),
    };
  }
  const a = tokenizeWords(oldText);
  const b = tokenizeWords(newText);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const raw: RawSeg[] = [];
  if (prefix > 0) raw.push({ kind: "equal", text: a.slice(0, prefix).join("") });
  if (aMid.length === 0 && bMid.length === 0) {
    // no middle
  } else {
    const ops = myersOps(aMid, bMid, budget);
    if (ops) {
      let i = 0;
      let j = 0;
      for (const op of ops) {
        if (op === "equal") {
          raw.push({ kind: "equal", text: aMid[i] });
          i++;
          j++;
        } else if (op === "delete") {
          raw.push({ kind: "delete", text: aMid[i] });
          i++;
        } else {
          raw.push({ kind: "insert", text: bMid[j] });
          j++;
        }
      }
    } else {
      for (const tok of aMid) raw.push({ kind: "delete", text: tok });
      for (const tok of bMid) raw.push({ kind: "insert", text: tok });
    }
  }
  if (suffix > 0) raw.push({ kind: "equal", text: a.slice(a.length - suffix).join("") });

  // Fold raw runs into Equal / Change items.
  const items: Item[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    if (seg.kind === "equal") {
      const last = items[items.length - 1];
      if (last && last.kind === "equal") last.text += seg.text;
      else items.push({ kind: "equal", text: seg.text });
    } else if (seg.kind === "delete") {
      const last = items[items.length - 1];
      if (last && last.kind === "change") last.old += seg.text;
      else items.push({ kind: "change", old: seg.text, new: "" });
    } else {
      const last = items[items.length - 1];
      if (last && last.kind === "change") last.new += seg.text;
      else items.push({ kind: "change", old: "", new: seg.text });
    }
  }

  // Reader cleanup: plain spaces between two changes join them.
  let merged = true;
  while (merged) {
    merged = false;
    let i = 0;
    while (i + 2 < items.length) {
      const left = items[i];
      const sep = items[i + 1];
      const right = items[i + 2];
      if (
        left.kind === "change" &&
        sep.kind === "equal" &&
        right.kind === "change" &&
        isPlainSpace(sep.text)
      ) {
        left.old += sep.text + right.old;
        left.new += sep.text + right.new;
        items.splice(i + 1, 2);
        merged = true;
      } else {
        i++;
      }
    }
  }

  const changes: DiffChange[] = [];
  const oldRuns: DiffRun[] = [];
  const newRuns: DiffRun[] = [];
  const unified: DiffRun[] = [];
  for (const item of items) {
    if (item.kind === "equal") {
      pushRun(oldRuns, "equal", item.text);
      pushRun(newRuns, "equal", item.text);
      pushRun(unified, "equal", item.text);
    } else {
      if (item.old) {
        pushRun(oldRuns, "delete", item.old);
        pushRun(unified, "delete", item.old);
      }
      if (item.new) {
        pushRun(newRuns, "insert", item.new);
        pushRun(unified, "insert", item.new);
      }
      changes.push({ old: item.old, new: item.new });
    }
  }
  return {
    change_count: changes.length,
    changes,
    old_runs: oldRuns,
    new_runs: newRuns,
    unified_runs: unified,
  };
}

/** Sum of change counts for a list of per-block diffs. */
export function countChanges(diffs: DiffResult[]): number {
  return diffs.reduce((n, d) => n + d.change_count, 0);
}
