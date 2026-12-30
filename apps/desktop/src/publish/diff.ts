// Paragraph-level and word-level diff for the publish dialog. Paragraphs come
// from the same block segmentation the editor uses, so fenced code blocks
// stay intact.

import { parseBlockSpans } from "../lib/markdown";

export type DiffRow =
  | { type: "new"; cur: string }
  | { type: "changed"; old: string; cur: string }
  | { type: "unchanged"; cur: string }
  | { type: "removed"; old: string };

export interface WordPart {
  kind: "same" | "del" | "ins";
  text: string;
}

export function splitParagraphs(markdown: string): string[] {
  const spans = parseBlockSpans(markdown ?? "");
  return spans.map((s) => s.text.trim()).filter(Boolean);
}

function tokensOf(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/i)
      .filter((w) => w.length > 2),
  );
}

function similarity(a: string, b: string): number {
  if (a === b) return 2;
  const A = tokensOf(a);
  const B = tokensOf(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / Math.max(A.size, B.size);
}

export function paraDiff(baseText: string | null | undefined, curText: string): DiffRow[] {
  const cur = splitParagraphs(curText);
  const base = splitParagraphs(baseText ?? "");
  const used = new Set<number>();
  const rows: DiffRow[] = [];
  for (const p of cur) {
    let best = -1;
    let bestScore = 0;
    for (let i = 0; i < base.length; i++) {
      if (used.has(i)) continue;
      const score = similarity(base[i], p);
      if (score === 2) {
        best = i;
        bestScore = 2;
        break;
      }
      if (score > bestScore && score >= 0.3) {
        best = i;
        bestScore = score;
      }
    }
    if (best >= 0 && bestScore === 2) {
      used.add(best);
      rows.push({ type: "unchanged", cur: p });
    } else if (best >= 0) {
      used.add(best);
      rows.push({ type: "changed", old: base[best], cur: p });
    } else {
      rows.push({ type: "new", cur: p });
    }
  }
  for (let i = 0; i < base.length; i++) {
    if (!used.has(i)) rows.push({ type: "removed", old: base[i] });
  }
  return rows;
}

export function rowCounts(rows: DiffRow[]) {
  let n = 0;
  let c = 0;
  let u = 0;
  let r = 0;
  for (const row of rows) {
    if (row.type === "new") n++;
    else if (row.type === "changed") c++;
    else if (row.type === "unchanged") u++;
    else r++;
  }
  return { new: n, changed: c, unchanged: u, removed: r };
}

function wordTokens(text: string): string[] {
  return text.split(/(\s+)/).filter((t) => t.length > 0);
}

/** Word-level diff (LCS over whitespace-separated tokens). */
export function wordDiff(oldText: string, newText: string): WordPart[] {
  const a = wordTokens(oldText);
  const b = wordTokens(newText);
  // Trim common prefix/suffix to keep the DP table small.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const parts: WordPart[] = [];
  const push = (kind: WordPart["kind"], text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  push("same", a.slice(0, start).join(""));
  if (midA.length * midB.length > 250_000) {
    // Too large for the DP table: mark the middle as a block replacement.
    push("del", midA.join(""));
    push("ins", midB.join(""));
  } else {
    const n = midA.length;
    const m = midB.length;
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        push("same", midA[i]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        push("del", midA[i]);
        i++;
      } else {
        push("ins", midB[j]);
        j++;
      }
    }
    while (i < n) push("del", midA[i++]);
    while (j < m) push("ins", midB[j++]);
  }
  push("same", a.slice(endA).join(""));
  return parts;
}
