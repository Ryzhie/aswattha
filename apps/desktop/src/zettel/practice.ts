// Deterministic helpers for the practice loops: key-term coverage, word
// diff, collision pair selection, and the "which arrow did I not have?"
// diagnosis table. No AI, no network — everything works offline.

import { folderOf, hashString } from "../lib/format";
import type { Attempt, Graph, NoteSummary, PracticeStore } from "../lib/types";

const STOPWORDS = new Set(
  "a an the and or but if then than that this these those of to in on at by for with from as is are was were be been being it its it's you your we our they their he she his her not no so do does did done have has had can could should would will may might must about into over under again more most some any each every other such only own same too very just also there here when where which who whom what why how all both few many much".split(
    " ",
  ),
);

export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).filter((w) => w.length > 1);
}

/** Distinct content words of a text, most frequent first (ties alphabetical). */
export function keyTerms(text: string, limit = 24): string[] {
  const counts = new Map<string, number>();
  for (const w of tokens(text)) {
    if (STOPWORDS.has(w)) continue;
    const stem = w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
    counts.set(stem, (counts.get(stem) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([w]) => w);
}

export interface CoverageResult {
  coverage: number;
  hit: string[];
  missed: string[];
}

/** Fraction of the original's key terms reproduced in the answer. */
export function coverageOf(original: string, answer: string): CoverageResult {
  const terms = keyTerms(original);
  if (terms.length === 0) return { coverage: 1, hit: [], missed: [] };
  const answerTerms = new Set(tokens(answer).map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)));
  const hit = terms.filter((t) => answerTerms.has(t));
  const missed = terms.filter((t) => !answerTerms.has(t));
  return { coverage: hit.length / terms.length, hit, missed };
}

export interface DiffPart {
  type: "same" | "add" | "del";
  text: string;
}

/** Word-level LCS diff between the original note and the recall answer. */
export function wordDiff(original: string, answer: string): DiffPart[] {
  const a = original.split(/(\s+)/).filter((s) => s.length > 0);
  const b = answer.split(/(\s+)/).filter((s) => s.length > 0);
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const m = a.length;
  const n = b.length;
  // Cap the table for very long notes: fall back to a coarse comparison.
  if (m * n > 250_000) {
    const parts: DiffPart[] = [];
    if (answer.trim()) parts.push({ type: "add", text: answer.trim() });
    parts.push({ type: "del", text: original.trim() });
    return parts;
  }
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const same = norm(a[i]) !== "" && norm(a[i]) === norm(b[j]);
      dp[i][j] = same ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffPart[] = [];
  const push = (type: DiffPart["type"], text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text;
    else out.push({ type, text });
  };
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const same = norm(a[i]) !== "" && norm(a[i]) === norm(b[j]);
    if (same) {
      push("same", a[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push("del", a[i]);
      i++;
    } else {
      push("add", b[j]);
      j++;
    }
  }
  while (i < m) push("del", a[i++]);
  while (j < n) push("add", b[j++]);
  return out;
}

export interface Arrow {
  id: string;
  label: string;
  question: string;
}

/** The diagnosis table for "which arrow did I not have?" (framework §4.2, §5.6). */
export const ARROWS: Arrow[] = [
  {
    id: "chain",
    label: "Chain / kernel",
    question: "Could you say the one sentence that carries it, and the arrows from definition to claim?",
  },
  {
    id: "anchor",
    label: "Something concrete",
    question: "Was there a picture, an example or a number you could rebuild it from?",
  },
  {
    id: "above",
    label: "Above-edges",
    question: "Did you know what depends on it — where it is used next?",
  },
  {
    id: "definition",
    label: "Definition",
    question: "Could you expand it one level down without looking?",
  },
  {
    id: "symbol",
    label: "Symbol",
    question: "Was there a term or symbol you could not expand?",
  },
];

export function arrowById(id: string): Arrow | undefined {
  return ARROWS.find((a) => a.id === id);
}

export interface CollisionPair {
  a: NoteSummary;
  b: NoteSummary;
  reason: string;
}

function pairKey(a: string, b: string): string {
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

function sharedTerms(a: string, b: string): number {
  const ta = new Set(keyTerms(a, 40));
  const tb = new Set(keyTerms(b, 40));
  let n = 0;
  for (const t of ta) if (tb.has(t)) n++;
  return n;
}

/**
 * Pick two notes that seem unrelated: no direct edge between them, ideally in
 * different folders and sharing few terms. Dismissed pairs are skipped.
 * `rotation` picks among the least-related pairs deterministically.
 */
export function pickCollisionPair(
  notes: NoteSummary[],
  graph: Graph | null,
  dismissed: { a: string; b: string }[],
  rotation = 0,
  bodies: Record<string, string> = {},
): CollisionPair | null {
  const pool = notes.filter((n) => (n.note_type ?? "") !== "archived");
  if (pool.length < 2) return null;
  const linked = new Set<string>();
  for (const e of graph?.edges ?? []) linked.add(pairKey(e.from, e.to));
  const dismissedSet = new Set(dismissed.map((d) => pairKey(d.a, d.b)));
  interface Candidate {
    a: NoteSummary;
    b: NoteSummary;
    score: number;
    tie: number;
  }
  const candidates: Candidate[] = [];
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i];
      const b = pool[j];
      const key = pairKey(a.id, b.id);
      if (linked.has(key) || dismissedSet.has(key)) continue;
      const sameFolder = folderOf(a.path) === folderOf(b.path) ? 1 : 0;
      const tags = a.tags.filter((t) => b.tags.includes(t)).length;
      const terms = sharedTerms(bodies[a.id] ?? "", bodies[b.id] ?? "");
      const score = sameFolder * 4 + tags * 6 + terms * 2;
      candidates.push({ a, b, score, tie: hashString(`${key}:${rotation}`) });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((x, y) => x.score - y.score || x.tie - y.tie);
  const best = candidates[0];
  const sameFolder = folderOf(best.a.path) === folderOf(best.b.path);
  const tags = best.a.tags.filter((t) => best.b.tags.includes(t));
  const reason =
    best.score <= 4
      ? sameFolder
        ? "Same folder, nothing between them yet"
        : "Different regions, no link between them"
      : tags.length
        ? `They share ${tags.map((t) => `#${t}`).join(" ")} but nothing connects them`
        : "No direct link between them";
  return { a: best.a, b: best.b, reason };
}

/** Suggest a note to recall blind: a substantive note not recently recalled. */
export function pickRecallNote(notes: NoteSummary[], attempts: Attempt[]): NoteSummary | null {
  const pool = notes.filter((n) => (n.note_type ?? "") !== "archived" && n.block_count > 0);
  if (pool.length === 0) return null;
  const lastRecall = new Map<string, number>();
  for (const a of attempts) {
    if (a.kind === "blind_recall" && a.note_id) {
      lastRecall.set(a.note_id, Math.max(lastRecall.get(a.note_id) ?? 0, a.created_at));
    }
  }
  const rank = (n: NoteSummary): number => {
    const st = n.note_type ?? "permanent";
    const stateWeight = st === "permanent" ? 0 : st === "developing" ? 1 : st === "literature" ? 2 : 3;
    const recalled = lastRecall.get(n.id) ?? 0;
    return stateWeight * 10 + (recalled ? 1 : 0) + (recalled ? -Math.min(recalled / 1e15, 0.9) : 0);
  };
  return [...pool].sort((a, b) => rank(a) - rank(b) || b.updated_ms - a.updated_ms)[0];
}

const INTERVALS = [1, 3, 7, 16, 35, 75];

export function streakFor(noteId: string, attempts: Attempt[]): number {
  const recalls = attempts
    .filter((a) => a.kind === "blind_recall" && a.note_id === noteId)
    .sort((a, b) => a.created_at - b.created_at);
  let streak = 0;
  for (const r of recalls) {
    if (r.grade === "unchanged") streak += 1;
    else if (r.grade === "partial") streak = Math.max(0, Math.floor(streak / 2));
    else streak = 0;
  }
  return streak;
}

/** Next return hint after a recall grade, using the 1/3/7/16/35/75 ladder. */
export function nextReturnHint(noteId: string, attempts: Attempt[], grade: string): string {
  const streak = streakFor(noteId, attempts);
  if (grade === "unchanged") {
    const days = INTERVALS[Math.min(streak, INTERVALS.length - 1)];
    return `Next return in ${days} day${days === 1 ? "" : "s"} · streak ${streak + 1}`;
  }
  if (grade === "partial") {
    const days = INTERVALS[Math.min(Math.max(0, Math.floor(streak / 2)), INTERVALS.length - 1)];
    return `Partial recall halves the interval · next return in ${days} day${days === 1 ? "" : "s"}`;
  }
  return "Due now — a miss resets the streak and opens a gap, nothing more";
}

export function practiceStats(store: PracticeStore | null) {
  if (!store) return { attempts: 0, highlights: 0, judgements: 0, accepted: 0, changed: 0, rejected: 0, notNow: 0 };
  const count = (v: string) => store.judgements.filter((j) => j.verdict === v).length;
  return {
    attempts: store.attempts.length,
    highlights: store.highlights.length,
    judgements: store.judgements.length,
    accepted: count("accepted"),
    changed: count("modified"),
    rejected: count("rejected"),
    notNow: count("not_now"),
  };
}
