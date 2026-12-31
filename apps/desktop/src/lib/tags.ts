// Tag helpers: canonicalisation, Obsidian-style inline #hashtag extraction,
// in-text tag rewriting, and autocomplete ranking. Mirrors
// crates/aswattha-core/src/tags.rs so the demo backend behaves like Rust.

import type { TagCount } from "./types";

export const MAX_TAG_LEN = 64;

/** Canonical tag form: lower-case, leading # stripped, whitespace runs to `-`,
 *  only letters/numbers/`_`/`-`/`/` kept. Returns null when nothing is left. */
export function normalizeTag(raw: string): string | null {
  let s = raw.trim();
  if (s.startsWith("#")) s = s.slice(1).trimStart();
  let out = "";
  let lastSpace = false;
  for (const ch of s) {
    if (Array.from(out).length >= MAX_TAG_LEN) break;
    if (/\s/.test(ch)) {
      lastSpace = true;
      continue;
    }
    if (/[\p{L}\p{N}_\-/]/u.test(ch)) {
      if (lastSpace && out && !out.endsWith("-") && !out.endsWith("/")) out += "-";
      lastSpace = false;
      out += ch.toLowerCase();
    }
  }
  out = out.replace(/^[-/]+|[-/]+$/g, "");
  return out || null;
}

export function normalizeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const tag = normalizeTag(raw);
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

interface CodePointIndex {
  chars: string[];
  offsets: number[];
}

function indexCodePoints(s: string): CodePointIndex {
  const chars: string[] = [];
  const offsets: number[] = [];
  let i = 0;
  for (const ch of s) {
    chars.push(ch);
    offsets.push(i);
    i += ch.length;
  }
  offsets.push(i);
  return { chars, offsets };
}

function isTagBoundary(chars: string[], i: number): boolean {
  return i === 0 || /\s/.test(chars[i - 1]);
}

/** Length in code points (including `#`) of a valid tag starting at chars[i]. */
function tagLenAt(chars: string[], i: number): number | null {
  if (chars[i] !== "#") return null;
  let j = i + 1;
  const first = chars[j];
  if (!first || !/[\p{L}_]/u.test(first)) return null;
  j += 1;
  let body = 1;
  while (j < chars.length) {
    const c = chars[j];
    if (/[\p{L}\p{N}_\-/]/u.test(c)) {
      j += 1;
      body += 1;
      if (body >= MAX_TAG_LEN) break;
    } else {
      break;
    }
  }
  return j - i;
}

export interface InlineTagHit {
  start: number;
  end: number;
  tag: string;
}

function findBacktickClose(chars: string[], from: number, n: number): number | null {
  let j = from;
  while (j < chars.length) {
    if (chars[j] === "`") {
      let m = 0;
      while (j + m < chars.length && chars[j + m] === "`") m += 1;
      if (m === n) return j;
      j += m;
    } else {
      j += 1;
    }
  }
  return null;
}

function findPair(chars: string[], from: number, a: string, b: string): number | null {
  for (let j = from; j + 1 < chars.length; j += 1) {
    if (chars[j] === a && chars[j + 1] === b) return j;
  }
  return null;
}

function findChar(chars: string[], from: number, target: string): number | null {
  for (let j = from; j < chars.length; j += 1) {
    if (chars[j] === target) return j;
  }
  return null;
}

function scanLineTagHits(line: string, base: number, out: InlineTagHit[]) {
  const { chars, offsets } = indexCodePoints(line);
  let i = 0;
  while (i < chars.length) {
    const c = chars[i];
    if (c === "\\" && i + 1 < chars.length) {
      i += 2;
      continue;
    }
    if (c === "`") {
      let n = 0;
      while (i + n < chars.length && chars[i + n] === "`") n += 1;
      const close = findBacktickClose(chars, i + n, n);
      i = close === null ? i + n : close + n;
      continue;
    }
    if (c === "[" && chars[i + 1] === "[") {
      const close = findPair(chars, i + 2, "]", "]");
      if (close !== null) {
        i = close + 2;
        continue;
      }
    }
    if (c === "]" && chars[i + 1] === "(") {
      const close = findChar(chars, i + 2, ")");
      if (close !== null) {
        i = close + 1;
        continue;
      }
    }
    if (c === "#" && isTagBoundary(chars, i)) {
      const len = tagLenAt(chars, i);
      if (len !== null) {
        const raw = chars.slice(i, i + len).join("");
        const tag = normalizeTag(raw);
        if (tag) {
          out.push({ start: base + offsets[i], end: base + offsets[i + len], tag });
        }
        i += len;
        continue;
      }
    }
    i += 1;
  }
}

/** All inline tag occurrences with UTF-16 offsets, skipping code spans/fences,
 *  wiki-links and Markdown link destinations. */
export function inlineTagHits(text: string): InlineTagHit[] {
  const out: InlineTagHit[] = [];
  let inFence: { ch: string; n: number } | null = null;
  let base = 0;
  const lines = text.split(/(?<=\n)/);
  for (const line of lines) {
    const raw = line.replace(/\r?\n$/, "");
    const trimmed = raw.trimStart();
    if (inFence) {
      const t = trimmed.trimEnd();
      if (t.length >= inFence.n && Array.from(t).every((ch) => ch === inFence!.ch)) inFence = null;
      base += line.length;
      continue;
    }
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      const ch = trimmed[0];
      let n = 0;
      while (trimmed[n] === ch) n += 1;
      inFence = { ch, n };
      base += line.length;
      continue;
    }
    scanLineTagHits(raw, base, out);
    base += line.length;
  }
  return out;
}

/** Inline `#hashtags` in Markdown text, normalised, first-seen order. */
export function extractInlineTags(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const hit of inlineTagHits(text)) {
    if (!seen.has(hit.tag)) {
      seen.add(hit.tag);
      out.push(hit.tag);
    }
  }
  return out;
}

/** Rewrite every inline `#tag` equal to `tag`: replacement tag name (no `#`)
 *  or null to remove it (with one adjacent space cleaned up). */
export function rewriteTagInText(text: string, tag: string, replacement: string | null): string {
  const old = normalizeTag(tag);
  if (!old) return text;
  const hits = inlineTagHits(text).filter((h) => h.tag === old);
  if (!hits.length) return text;
  const next = replacement === null ? null : normalizeTag(replacement);
  let out = text;
  for (let k = hits.length - 1; k >= 0; k -= 1) {
    let { start: s, end: e } = hits[k];
    s = Math.min(s, out.length);
    e = Math.min(e, out.length);
    if (next !== null) {
      out = out.slice(0, s) + `#${next}` + out.slice(e);
    } else {
      const next = e < out.length ? out[e] : "";
      const nextBreaks = next === "" || /\s/.test(next) || ".!?,;:)]}".includes(next);
      if (s > 0 && out[s - 1] === " " && nextBreaks) s -= 1;
      else if (s === 0 && next === " ") e += 1;
      out = out.slice(0, s) + out.slice(e);
    }
  }
  return out;
}

export interface NoteTagSets {
  explicit: string[];
  derived: string[];
  all: string[];
}

/** Split a note's tags into explicit (frontmatter) and derived (inline-only). */
export function mergeNoteTags(frontmatter: readonly string[], inline: readonly string[]): NoteTagSets {
  const explicit = normalizeTags(frontmatter);
  const explicitSet = new Set(explicit);
  const derived = normalizeTags(inline).filter((t) => !explicitSet.has(t));
  return { explicit, derived, all: [...explicit, ...derived] };
}

/** Fuzzy subsequence score (higher is better), null when it does not match. */
export function fuzzyTagScore(query: string, candidate: string): number | null {
  const q = query.trim().replace(/^#/, "").toLowerCase();
  if (!q) return 0;
  const c = candidate.toLowerCase();
  if (c === q) return 1000;
  if (c.startsWith(q)) return 800 - (c.length - q.length);
  const idx = c.indexOf(q);
  if (idx >= 0) return 600 - idx - (c.length - q.length) * 0.5;
  let qi = 0;
  let gaps = 0;
  let last = -1;
  for (let ci = 0; ci < c.length && qi < q.length; ci += 1) {
    if (c[ci] === q[qi]) {
      if (last >= 0) gaps += ci - last - 1;
      last = ci;
      qi += 1;
    }
  }
  if (qi < q.length) return null;
  return 300 - gaps - c.length;
}

/** Rank vault tags for the tag input: fuzzy match, exclude tags already on
 *  the note, tie-break by usage count then name. */
export function suggestTags(
  query: string,
  vaultTags: readonly TagCount[],
  exclude: ReadonlySet<string>,
  limit = 8,
): TagCount[] {
  const scored: { t: TagCount; score: number }[] = [];
  for (const t of vaultTags) {
    if (exclude.has(t.tag)) continue;
    const score = fuzzyTagScore(query, t.tag);
    if (score === null) continue;
    scored.push({ t, score });
  }
  scored.sort((a, b) => b.score - a.score || b.t.count - a.t.count || a.t.tag.localeCompare(b.t.tag));
  return scored.slice(0, limit).map((s) => s.t);
}

/** Distinct note count for a tag from a list of notes with frontmatter +
 *  inline tags (used by the demo backend). */
export function collectTagCounts(
  notes: readonly { tags: readonly string[]; inlineTags: readonly string[] }[],
): TagCount[] {
  const map = new Map<string, { notes: Set<number>; frontmatter: number; inline: number }>();
  notes.forEach((n, idx) => {
    const fm = normalizeTags(n.tags);
    const inline = normalizeTags(n.inlineTags);
    for (const tag of fm) {
      const row = map.get(tag) ?? { notes: new Set<number>(), frontmatter: 0, inline: 0 };
      row.notes.add(idx);
      row.frontmatter += 1;
      map.set(tag, row);
    }
    for (const tag of inline) {
      const row = map.get(tag) ?? { notes: new Set<number>(), frontmatter: 0, inline: 0 };
      row.notes.add(idx);
      row.inline += 1;
      map.set(tag, row);
    }
  });
  const out: TagCount[] = [];
  for (const [tag, row] of map) {
    out.push({ tag, count: row.notes.size, frontmatter_count: row.frontmatter, inline_count: row.inline });
  }
  out.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  return out;
}
