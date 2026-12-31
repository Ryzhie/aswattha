// Offline etymology for the demo lexicon — a direct TypeScript mirror of
// `crates/aswattha-core/src/etymology.rs`, reading the same bundled dataset.

import type { Etymology, EtymologyPart } from "../lib/types";
import { isStopword, lemmaOf } from "./morphology";
import dataset from "../../../../data/etymology.json";

interface RawAffix {
  form: string;
  variants: string[];
  kind: string;
  language: string;
  meaning: string;
  examples: string[];
}

interface RawRoot {
  key: string;
  variants: string[];
  form: string;
  language: string;
  meaning: string;
  examples: string[];
}

interface RawWord {
  origin: string[];
  literal: string;
  parts: EtymologyPart[];
  path: string;
  root: string;
  cognates: string[];
}

const AFFIXES = (dataset as { affixes: RawAffix[] }).affixes;
const ROOTS = (dataset as { roots: RawRoot[] }).roots;
const WORDS = (dataset as { words: Record<string, RawWord> }).words;
const ROOT_BY_KEY = new Map(ROOTS.map((r) => [r.key, r]));

function cleanWord(word: string): string | null {
  let w = word.trim().toLowerCase();
  for (const suffix of ["'s", "\u2019s", "'", "\u2019"]) {
    if (w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  if (w.length < 2 || !/^[a-z]+$/.test(w)) return null;
  if (isStopword(w)) return null;
  return w;
}

const SPELLING_PAIRS: Array<[string, string]> = [
  ["isation", "ization"],
  ["isations", "izations"],
  ["ise", "ize"],
  ["ised", "ized"],
  ["ises", "izes"],
  ["ising", "izing"],
  ["iser", "izer"],
  ["isers", "izers"],
  ["yse", "yze"],
  ["ysed", "yzed"],
  ["yses", "yzes"],
  ["ysing", "yzing"],
];

function spellingVariants(w: string): string[] {
  const out: string[] = [];
  for (const [a, b] of SPELLING_PAIRS) {
    if (w.endsWith(a)) out.push(w.slice(0, -a.length) + b);
    if (w.endsWith(b)) out.push(w.slice(0, -b.length) + a);
  }
  return out;
}

function curated(w: string): Etymology | null {
  const raw = WORDS[w];
  if (!raw) return null;
  const root = ROOT_BY_KEY.get(raw.root);
  return {
    origin_languages: raw.origin.slice(),
    parts: raw.parts.map((p) => ({ ...p })),
    literal: raw.literal,
    path: raw.path,
    root_key: raw.root,
    root_form: root?.form ?? null,
    root_meaning: root?.meaning ?? null,
    cognates: raw.cognates.slice(),
    confidence: "curated",
    hint: `${raw.origin.join(" \u2192 ")} \u00b7 ${raw.literal}`,
    source: "Aswattha etymology (curated)",
  };
}

interface AffixMatch {
  affix: RawAffix;
  surface: string;
}

function matchPrefix(w: string): AffixMatch | null {
  let best: AffixMatch | null = null;
  for (const affix of AFFIXES) {
    if (affix.kind !== "prefix") continue;
    const cands = [affix.form.replace(/-+$/, "").toLowerCase(), ...affix.variants.map((v) => v.replace(/-+$/, "").toLowerCase())];
    for (const cand of cands) {
      if (cand.length < 2 || !w.startsWith(cand)) continue;
      if (w.length <= cand.length + 2) continue;
      if (!best || cand.length > best.surface.length - 1) best = { affix, surface: `${cand}-` };
    }
  }
  return best;
}

function matchSuffix(w: string): AffixMatch | null {
  let best: AffixMatch | null = null;
  for (const affix of AFFIXES) {
    if (affix.kind !== "suffix") continue;
    const cands = [affix.form.replace(/^-+/, "").toLowerCase(), ...affix.variants.map((v) => v.replace(/^-+/, "").toLowerCase())];
    for (const cand of cands) {
      if (cand.length < 2 || !w.endsWith(cand)) continue;
      if (w.length <= cand.length + 2) continue;
      if (!best || cand.length > best.surface.length - 1) best = { affix, surface: `-${cand}` };
    }
  }
  return best;
}

function matchRoot(stem: string): RawRoot | null {
  let best: { root: RawRoot; len: number } | null = null;
  for (const root of ROOTS) {
    const cands = [root.key.toLowerCase(), root.form.toLowerCase(), ...root.variants.map((v) => v.toLowerCase())];
    for (const cand of cands) {
      if (cand.length < 3 || !stem.startsWith(cand)) continue;
      const rest = stem.length - cand.length;
      if (rest > 4) continue;
      if (!best || cand.length > best.len) best = { root, len: cand.length };
    }
  }
  return best?.root ?? null;
}

function rootPart(root: RawRoot): EtymologyPart {
  return { form: root.form, gloss: root.meaning, language: root.language, kind: "root" };
}

function decompose(w: string): Etymology | null {
  const prefix = matchPrefix(w);
  const suffix = matchSuffix(w);
  const afterPrefix = prefix ? w.slice(prefix.surface.length - 1) : w;
  let stem = afterPrefix;
  if (suffix) {
    const cut = afterPrefix.length - (suffix.surface.length - 1);
    if (cut <= 0) return null;
    stem = afterPrefix.slice(0, cut);
  }
  if (stem.length < 2) return null;
  const root = matchRoot(stem) ?? (prefix || suffix ? matchRoot(w) : null);
  if (!root) return null;

  const parts: EtymologyPart[] = [];
  const pathBits: string[] = [];
  if (prefix) {
    parts.push({ form: prefix.surface, gloss: prefix.affix.meaning, language: prefix.affix.language, kind: "prefix" });
    pathBits.push(`${prefix.surface} '${prefix.affix.meaning}'`);
  }
  parts.push(rootPart(root));
  pathBits.push(`${root.form} '${root.meaning}'`);
  if (suffix) {
    parts.push({ form: suffix.surface, gloss: suffix.affix.meaning, language: suffix.affix.language, kind: "suffix" });
    pathBits.push(`${suffix.surface} '${suffix.affix.meaning}'`);
  }
  const originLanguages: string[] = [];
  for (const p of parts) if (!originLanguages.includes(p.language)) originLanguages.push(p.language);
  const hasAffix = Boolean(prefix || suffix);
  const exactRoot = stem === root.key || stem === root.form || root.variants.includes(stem);
  const confidence = hasAffix || exactRoot ? "likely" : "uncertain";
  const path = pathBits.join(" + ");
  const hint = hasAffix ? `likely from ${path}` : `root ${root.form} '${root.meaning}'`;
  const cognates = root.examples.filter((e) => e !== w).slice(0, 6);
  return {
    origin_languages: originLanguages,
    parts,
    literal: null,
    path,
    root_key: root.key,
    root_form: root.form,
    root_meaning: root.meaning,
    cognates,
    confidence,
    hint,
    source: "Aswattha etymology (root decomposition)",
  };
}

export function etymologyOf(word: string): Etymology | null {
  const w = cleanWord(word);
  if (!w) return null;
  const direct = curated(w);
  if (direct) return direct;
  const lemma = lemmaOf(w);
  if (lemma !== w) {
    const fromLemma = curated(lemma);
    if (fromLemma) return fromLemma;
  }
  for (const alt of spellingVariants(w)) {
    const hit = curated(alt);
    if (hit) return hit;
  }
  if (lemma !== w) {
    for (const alt of spellingVariants(lemma)) {
      const hit = curated(alt);
      if (hit) return hit;
    }
  }
  return decompose(w) ?? (lemma !== w ? decompose(lemma) : null);
}
