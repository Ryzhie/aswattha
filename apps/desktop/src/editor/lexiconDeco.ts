// Subtle in-text lexicon highlighting: match prose words against the lexicon
// index (lemma + forms, case-insensitive, possessives stripped) so the editor
// and source reader can wrap them with a tooltip and click-to-open word card.
// Pure helpers live here; React/CodeMirror wiring imports from this module.

import { useEffect, useMemo, useState } from "react";
import type { FrequencyBand, LexiconIndexEntry } from "../lib/types";
import { useApp } from "../state/store";
import { useW12 } from "../sync/SyncProvider";
import type { LexiconHighlightBand } from "../sync/types";

export interface LexiconTerm {
  id: string;
  lemma: string;
  forms: string[];
  gloss?: string | null;
  origin_hint?: string | null;
}

export function stripWord(raw: string): string {
  let w = raw.trim().toLowerCase();
  for (const suffix of ["'s", "\u2019s", "'", "\u2019"]) {
    if (w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  return w;
}

export class LexiconMatcher {
  private map = new Map<string, LexiconTerm>();

  constructor(terms: LexiconTerm[]) {
    for (const term of terms) {
      for (const raw of [term.lemma, ...term.forms]) {
        const key = stripWord(raw);
        if (key.length >= 3 && /^[a-z]+$/.test(key) && !this.map.has(key)) this.map.set(key, term);
      }
    }
  }

  get size(): number {
    return this.map.size;
  }

  match(raw: string): LexiconTerm | null {
    return this.map.get(stripWord(raw)) ?? null;
  }

  tip(term: LexiconTerm): string {
    const gloss = term.gloss?.trim();
    if (gloss) return `${term.lemma} \u2014 ${gloss}`;
    const hint = term.origin_hint?.trim();
    if (hint) return `${term.lemma} \u2014 ${hint}`;
    return term.lemma;
  }
}

export interface HighlightRange {
  start: number;
  end: number;
  term: LexiconTerm;
}

export interface PlainPiece {
  text: string;
  term: LexiconTerm | null;
}

const WORD_RE = /[A-Za-z][A-Za-z'\u2019]*/g;

/** Word ranges in `text` that match a lexicon term. Offsets are UTF-16 indices. */
export function highlightRanges(text: string, matcher: LexiconMatcher | null): HighlightRange[] {
  if (!matcher) return [];
  const out: HighlightRange[] = [];
  const re = new RegExp(WORD_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const term = matcher.match(m[0]);
    if (!term) continue;
    let end = m.index + m[0].length;
    while (end > m.index && (text[end - 1] === "'" || text[end - 1] === "\u2019")) end--;
    if (end - 2 >= m.index && (text[end - 2] === "'" || text[end - 2] === "\u2019") && (text[end - 1] === "s" || text[end - 1] === "S")) end -= 2;
    if (end <= m.index) continue;
    out.push({ start: m.index, end, term });
  }
  return out;
}

/** Split `text` into plain and matched pieces for React rendering. */
export function decoratePlain(text: string, matcher: LexiconMatcher | null): PlainPiece[] {
  const ranges = highlightRanges(text, matcher);
  if (!ranges.length) return [{ text, term: null }];
  const out: PlainPiece[] = [];
  let pos = 0;
  for (const r of ranges) {
    if (r.start > pos) out.push({ text: text.slice(pos, r.start), term: null });
    out.push({ text: text.slice(r.start, r.end), term: r.term });
    pos = r.end;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), term: null });
  return out;
}

/**
 * W57 — which bands get underlined: Rare only · Uncommon + Rare (default) ·
 * All. Core words ("link", "state") are never underlined unless the person
 * explicitly asks for All.
 */
export function bandAllowed(band: FrequencyBand | undefined, threshold: LexiconHighlightBand): boolean {
  const b = band ?? "rare";
  if (threshold === "all") return true;
  if (threshold === "uncommon") return b === "uncommon" || b === "rare";
  return b === "rare";
}

/** Loads the lexicon index for in-text highlighting and respects the setting. */
export function useLexiconHighlight(active: boolean): {
  enabled: boolean;
  matcher: LexiconMatcher | null;
  openWord: (id: string) => void;
} {
  const app = useApp();
  const { settings } = useW12();
  const enabled = settings.lexicon_highlight;
  const threshold = settings.lexicon_highlight_band ?? "rare";
  const [entries, setEntries] = useState<LexiconIndexEntry[]>([]);
  const vaultPath = app.vault?.path ?? "";

  useEffect(() => {
    if (!enabled || !active) return;
    let cancelled = false;
    app.backend
      .lexiconIndex()
      .then((rows) => {
        // Mastered words stop being underlined too: a word you own is not one
        // to teach you.
        if (!cancelled) setEntries(rows.filter((r) => r.mastery !== "owned" && bandAllowed(r.band, threshold)));
      })
      .catch(() => {
        /* highlighting is optional; a missing index simply renders plain text */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, active, app.backend, vaultPath, threshold]);

  const matcher = useMemo(() => (enabled && entries.length ? new LexiconMatcher(entries) : null), [enabled, entries]);
  return { enabled, matcher, openWord: app.openLexiconWord };
}
