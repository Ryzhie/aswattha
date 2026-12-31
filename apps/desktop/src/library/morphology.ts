// English morphology heuristics for the demo lexicon — a direct TypeScript
// port of `crates/aswattha-core/src/morphology.rs`: stopwords, a curated
// irregular family table (generated in `irregular.ts`), suffix rules for
// lemma + family root + part of speech, and regular inflection generation.

import type { Pos } from "../lib/types";
import { irregularOf } from "./irregular";

export const STOPWORDS = new Set<string>(
  `a about above after again against all almost along already also although always am among an and another any anyone anything are aren around as at away back be became because become becomes been before being below between both but by can cannot could couldn did didn do does doesn doing don done down during each either else enough even ever every everyone everything few for from further get gets getting give given go goes going got had hadn has hasn have haven having he her here hers herself him himself his how however i if in into is isn it its itself just keep kept know last least less let like likely long look made make makes making many may me might mine more most much must my myself near need needs neither never new next no nor not nothing now of off often on once one ones only onto or other others our ours ourselves out over own part per perhaps put quite rather really right said same say says see seem seemed seems seen several shall she should shouldn show shows since so some someone something sometimes still such take taken than that the their theirs them themselves then there therefore these they thing things think this those though through thus to together too toward towards under until up upon us use used uses using very via want was wasn way we well were weren what whatever when where whether which while who whom whose why will with within without won would wouldn yet you your yours yourself yourselves`.split(/\s+/),
);

export function isStopword(w: string): boolean {
  return STOPWORDS.has(w.trim().toLowerCase());
}

function isVowel(c: string): boolean {
  return c === "a" || c === "e" || c === "i" || c === "o" || c === "u";
}

function vowelGroups(s: string): number {
  let groups = 0;
  let prev = false;
  for (const c of s) {
    const v = isVowel(c);
    if (v && !prev) groups++;
    prev = v;
  }
  return groups;
}

function doublesFinalConsonant(w: string): boolean {
  if (w.length < 3) return false;
  const b = w[w.length - 1];
  const prev = w[w.length - 2];
  const prev2 = w[w.length - 3];
  if (!/[bcdfghjklmnpqrstvwxyz]/.test(b) || b !== prev) return false;
  return isVowel(prev2) || (prev2 === "l" && w.length > 3);
}

const IRREGULAR_PLURALS: Record<string, string> = {
  analysis: "analyses",
  hypothesis: "hypotheses",
  thesis: "theses",
  crisis: "crises",
  basis: "bases",
  synthesis: "syntheses",
  emphasis: "emphases",
  phenomenon: "phenomena",
  criterion: "criteria",
  datum: "data",
  medium: "media",
  index: "indices",
  matrix: "matrices",
  vertex: "vertices",
  axis: "axes",
  radius: "radii",
  stimulus: "stimuli",
  syllabus: "syllabi",
  formula: "formulas",
  appendix: "appendices",
  nucleus: "nuclei",
  focus: "foci",
  locus: "loci",
  genus: "genera",
  corpus: "corpora",
};

export function inferPos(word: string): Pos {
  const w = word.trim().toLowerCase();
  if (!w) return "other";
  const irr = irregularOf(w);
  if (irr) return irr.pos;
  const notAdverb = new Set(
    "family supply apply reply rely ally only early daily weekly monthly likely friendly lovely lonely costly deadly elderly assembly anomaly monopoly italy july belly jelly rally tally valley".split(" "),
  );
  if (w.endsWith("ically") || w.endsWith("ally") || (w.endsWith("ly") && w.length > 4 && !notAdverb.has(w))) return "adverb";
  const adj = ["ical", "etic", "atic", "ive", "ous", "ful", "less", "able", "ible", "ary", "ory", "ish", "ant", "ent", "esque", "like", "al", "ic", "ial"];
  if (adj.some((s) => w.length > s.length + 2 && w.endsWith(s))) return "adjective";
  const noun = ["tion", "sion", "ment", "ness", "ity", "ance", "ence", "ship", "hood", "ism", "ist", "ology", "graphy", "metry", "sis", "tude", "dom", "age", "ure", "ee", "er", "or"];
  if (noun.some((s) => w.length > s.length + 2 && w.endsWith(s))) {
    if (w.endsWith("er") || w.endsWith("or")) {
      const notNoun = new Set(
        "paper number chapter letter water matter other under over member remember consider offer suffer differ refer prefer transfer infer confer deliver discover cover order border corner dinner summer winter answer power tower flower lower upper inner outer former latter whether either neither never ever after better bitter butter counter enter render tender gender silver finger hunger anger danger eager tiger river liver fever lever clever several author vector factor editor sensor error mirror major minor color humour humor prior senior junior interior exterior sector spectrum moment student parent present different important significant relevant".split(" "),
      );
      if (notNoun.has(w)) return "other";
    }
    return "noun";
  }
  if (w.endsWith("ise") || w.endsWith("ize") || w.endsWith("ify") || w.endsWith("ate") || (w.endsWith("en") && w.length > 5)) return "verb";
  return "other";
}

/** Map an inflected word to its lemma (base form). `vocab` breaks ties in favour of a candidate that exists in the vault. */
export function lemmaOf(word: string, vocab?: Set<string>): string {
  const w = word.trim().toLowerCase();
  if (!w) return w;
  const irr = irregularOf(w);
  if (irr) return irr.lemma;
  const pick = (candidates: string[]): string | null => {
    if (vocab) {
      for (const c of candidates) if (vocab.has(c)) return c;
    }
    return null;
  };
  if (w.length > 4 && w.endsWith("ies") && !w.endsWith("eies")) {
    const stem = w.slice(0, -3) + "y";
    const hit = pick([stem, w.slice(0, -1) + "e"]);
    return hit ?? stem;
  }
  if (w.length > 4 && w.endsWith("ves")) {
    const leaf = w.slice(0, -3) + "f";
    const life = w.slice(0, -3) + "fe";
    const hit = pick([leaf, life]);
    if (hit) return hit;
  }
  if (w.length > 4 && w.endsWith("sses")) {
    const stem = w.slice(0, -2);
    return pick([stem]) ?? stem;
  }
  if (w.length > 3 && w.endsWith("ses") && !w.endsWith("sses")) {
    const stem = w.slice(0, -1);
    return pick([stem]) ?? stem;
  }
  if (w.length > 3 && (w.endsWith("xes") || w.endsWith("zes") || w.endsWith("ches") || w.endsWith("shes"))) {
    const stem = w.slice(0, -2);
    return pick([stem]) ?? stem;
  }
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is")) {
    const stem = w.slice(0, -1);
    return pick([stem]) ?? stem;
  }
  if (w.length > 4 && w.endsWith("ied")) {
    const stem = w.slice(0, -3) + "y";
    return pick([stem]) ?? stem;
  }
  if (w.length > 3 && w.endsWith("ed")) {
    const base = w.slice(0, -2);
    const cands: string[] = [];
    if (base.length >= 2 && base[base.length - 1] === base[base.length - 2] && !"lsz".includes(base[base.length - 1])) {
      cands.push(base.slice(0, -1));
    }
    if (w.endsWith("lled")) cands.push(base.slice(0, -1));
    cands.push(base, base + "e");
    const hit = pick(cands);
    if (hit) return hit;
    if (w.endsWith("ised") || w.endsWith("ized")) return w.slice(0, -1);
    if (/(ated|uted|ited|oted)$/.test(w)) return w.slice(0, -1);
    if (/(ived|osed|ured|ired|ored|ved|iled)$/.test(w)) return w.slice(0, -1);
    if (/(ced|ged|ded)$/.test(w)) {
      if (w.endsWith("dded")) return base;
      return w.slice(0, -1);
    }
    if (w.endsWith("used")) {
      if (w.endsWith("cused") || w.endsWith("gused")) return base;
      return w.slice(0, -1);
    }
    if (w.endsWith("sed") && !w.endsWith("ssed")) return w.slice(0, -1);
    if (/(bled|pled|tled|dled|gled)$/.test(w)) return w.slice(0, -1);
    if (/(lled|pped|tted|nned|rred|gged|mmed)$/.test(w)) {
      const b = w.slice(0, -2);
      return b.slice(0, -1);
    }
    return base;
  }
  if (w.length > 4 && w.endsWith("ing")) {
    const base = w.slice(0, -3);
    const cands: string[] = [];
    if (base.length >= 2 && base[base.length - 1] === base[base.length - 2] && !"lsz".includes(base[base.length - 1])) {
      cands.push(base.slice(0, -1));
    }
    cands.push(base, base + "e");
    const hit = pick(cands);
    if (hit) return hit;
    if (w.endsWith("ising") || w.endsWith("izing")) return base + "e";
    if (/(ating|uting|iting|oting)$/.test(w)) return base + "e";
    if (/(iving|osing|uring|iring|oring|ving)$/.test(w)) return base + "e";
    if (/(cing|ging|bing|ding|ting|ning)$/.test(w)) return base + "e";
    if (w.endsWith("sing") && !w.endsWith("ssing")) return base + "e";
    if (w.endsWith("ssing")) return base;
    if (/(lling|pping|tting|nning|rring|gging|mming)$/.test(w)) return base.slice(0, -1);
    return base;
  }
  return w;
}

/** Strip possessives, keep alphabetic words of 3+ letters that are not stopwords. */
export function cleanSurface(raw: string): string | null {
  let w = raw.trim().toLowerCase();
  for (const suffix of ["'s", "\u2019s", "'", "\u2019"]) {
    if (w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  if (w.length < 3 || !/^[a-z]+$/.test(w)) return null;
  if (isStopword(w)) return null;
  return w;
}

const ROOT_SUFFIXES = [
  "atically", "etically", "ically", "ification", "isation", "ization", "ability", "ibility",
  "ational", "etical", "ology", "ality", "ivity", "ously", "fully", "lessly", "ally", "ible",
  "able", "ion", "ment", "ness", "ship", "hood", "ance", "ence", "ian", "ist", "ism", "ity", "ive",
  "ous", "ful", "less", "ical", "ics", "ary", "ish", "ant", "ent", "ate", "ise", "ize",
  "ify", "age", "ure", "ety", "edy", "ial", "al", "ic", "ly", "is", "ite", "er", "or", "y",
];

const NOT_ADVERB_ROOT = new Set(
  "family supply apply reply rely ally bully only holy ugly silly early daily weekly monthly likely friendly lovely lonely costly deadly elderly assembly anomaly monopoly italy july simply multiply imply comply fly belly jelly rally tally valley trolley".split(" "),
);

/** The family root: irregular families share one; regular words peel suffixes. */
export function familyRoot(word: string): string {
  const w = word.trim().toLowerCase();
  if (!w) return w;
  const irr = irregularOf(w);
  if (irr) return irr.root;
  let s = w;
  for (let round = 0; round < 2; round++) {
    let stripped = false;
    for (const suf of ROOT_SUFFIXES) {
      if (s.length > suf.length + 3 && s.endsWith(suf)) {
        const stemLen = s.length - suf.length;
        if (["y", "ly", "al", "ic", "is", "ite", "ety", "edy"].includes(suf) && stemLen < 4) continue;
        if (["ure", "age"].includes(suf) && stemLen < 5) continue;
        if (["ist", "or", "er"].includes(suf)) {
          const minStem = suf === "or" ? 5 : 4;
          if (round > 0 || stemLen < minStem) continue;
        }
        if (suf === "ly" && NOT_ADVERB_ROOT.has(w)) continue;
        s = s.slice(0, stemLen);
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }
  let root = s;
  if (root.endsWith("yt") && root.length > 4) root = root.slice(0, -1) + "s";
  if (root.endsWith("abil") || root.endsWith("ibil")) root = root.slice(0, -2);
  if ((root.endsWith("ab") || root.endsWith("ib")) && root.length > 4) root = root.slice(0, -2);
  if (root.endsWith("at") && root.length > 5) root = root.slice(0, -2);
  if (root.endsWith("it") && root.length > 5) root = root.slice(0, -2);
  if ((root.endsWith("is") || root.endsWith("iz")) && root.length > 5) root = root.slice(0, -2);
  if (root.endsWith("e") && root.length > 3) root = root.slice(0, -1);
  return root || w;
}

/** Regular inflections of a lemma, lemma first. */
export function inflectionsOf(lemma: string, pos: Pos = inferPos(lemma)): string[] {
  const w = lemma.trim().toLowerCase();
  const out: string[] = [];
  const push = (form: string) => {
    if (form && !out.includes(form)) out.push(form);
  };
  push(w);
  const endsE = w.endsWith("e");
  const endsY = w.endsWith("y") && w.length > 2 && !"aeiou".includes(w[w.length - 2]);
  const sibilant = w.endsWith("s") || w.endsWith("x") || w.endsWith("z") || w.endsWith("ch") || w.endsWith("sh");
  if (pos === "verb" || pos === "other") {
    if (endsY) push(w.slice(0, -1) + "ies");
    else if (sibilant || w.endsWith("o")) push(w + "es");
    else push(w + "s");
    if (endsY) push(w.slice(0, -1) + "ied");
    else if (endsE) push(w + "d");
    else if (doublesFinalConsonant(w)) push(w + w[w.length - 1] + "ed");
    else push(w + "ed");
    if (w.endsWith("ie")) push(w.slice(0, -2) + "ying");
    else if (endsE && !w.endsWith("ee") && !w.endsWith("ye") && !w.endsWith("oe")) push(w.slice(0, -1) + "ing");
    else if (doublesFinalConsonant(w)) push(w + w[w.length - 1] + "ing");
    else push(w + "ing");
  } else if (pos === "noun") {
    const plural = IRREGULAR_PLURALS[w];
    if (plural) push(plural);
    else if (endsY) push(w.slice(0, -1) + "ies");
    else if (sibilant) push(w + "es");
    else push(w + "s");
  } else if (pos === "adjective") {
    const comparative = w.length <= 7 && vowelGroups(w) <= 2;
    if (endsY) {
      if (comparative) {
        push(w.slice(0, -1) + "ier");
        push(w.slice(0, -1) + "iest");
      }
      push(w.slice(0, -1) + "ily");
    } else {
      if (comparative) {
        if (endsE) {
          push(w + "r");
          push(w + "st");
        } else if (doublesFinalConsonant(w)) {
          const c = w[w.length - 1];
          push(w + c + "er");
          push(w + c + "est");
        } else {
          push(w + "er");
          push(w + "est");
        }
      }
      if (w.endsWith("ic")) push(w + "ally");
      else if (w.endsWith("ll")) push(w + "y");
      else if (endsE) push(w.slice(0, -1) + "ly");
      else push(w + "ly");
    }
  }
  return out;
}

/** Strip fenced code, inline code, wiki-links and Markdown links so tokenising
 * only sees prose words (matching the Rust tokenizer's word tokens). */
function proseOnly(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!?\[\[[^\]]*\]\]/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, " ");
}

export function tokenize(text: string): string[] {
  const out: string[] = [];
  const re = /[A-Za-z][A-Za-z'\u2019]*/g;
  const prose = proseOnly(text);
  let m: RegExpExecArray | null;
  while ((m = re.exec(prose))) {
    const w = m[0].toLowerCase().replace(/[\u2019]/g, "'").replace(/^'+|'+$/g, "");
    if (w) out.push(w);
  }
  return out;
}
