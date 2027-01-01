// W65 — how your writing reads (TypeScript mirror of
// `crates/aswattha-core/src/voice.rs`). Used by the browser demo/preview and
// unit-tested here; the desktop app calls the Rust core, which runs the same
// maths over the indexed stream. Pure functions only — nothing leaves the
// device.

import { splitSentences } from "../editor/sentences";
import { analyseFlow } from "../editor/flowInfer";
import { rankOf } from "../library/frequency";
import { inferPos, isStopword, tokenize } from "../library/morphology";
import type {
  BandBucket,
  ConnectiveUse,
  ConnectivesRead,
  Density,
  FrequencyProfile,
  HeatBar,
  HeatPhrase,
  HedgingRead,
  LengthBin,
  LongestSentence,
  NextStep,
  Opening,
  Openings,
  RepetitionMap,
  ShapeMatch,
  StructureRead,
  WordFreq,
  GrammarMix,
  KindCount,
  LexicalDiversity,
  PunctuationMix,
  Readout,
  Repeat,
  SentenceRhythm,
  Specificity,
  ThoughtMix,
  VaultVoice,
  Verdict,
  VoiceReport,
  VoiceStreamSummary,
} from "./types";

export const BUCKET_LABELS: [string, string][] = [
  ["Everyday", "top 300"],
  ["Common", "301–1,000"],
  ["Middle", "1,001–3,000"],
  ["Uncommon", "3,001–10,000"],
  ["Rare", "outside the top 10,000"],
];

export const AVERAGE_CURVE = [0.16, 0.18, 0.30, 0.22, 0.14];
export const EVEN_TAIL = 0.08;
export const DISTINCTIVE_TAIL = 0.16;
const MTLD_THRESHOLD = 0.72;

const FILLERS = new Set([
  "very", "really", "just", "actually", "basically", "literally", "simply", "quite", "pretty",
  "truly", "totally", "completely", "absolutely", "definitely", "obviously", "essentially",
  "thing", "things", "stuff", "maybe", "perhaps",
]);

const HEDGES = new Set([
  "might", "may", "maybe", "perhaps", "possibly", "probably", "arguably", "likely", "roughly",
  "somewhat", "partly", "usually", "often", "seems", "seem", "seemed", "appears", "appear",
  "appeared", "tends", "tend",
]);
const HEDGE_PHRASES = ["kind of", "sort of", "i think", "i guess"];
const INTENSIFIERS = new Set([
  "very", "really", "extremely", "utterly", "totally", "absolutely", "completely", "incredibly",
  "truly", "definitely", "obviously", "literally", "actually", "just", "simply", "quite",
]);
export const LENGTH_BINS: [string, number, number][] = [
  ["1–5", 0, 5],
  ["6–10", 6, 10],
  ["11–15", 11, 15],
  ["16–20", 16, 20],
  ["21–25", 21, 25],
  ["26–30", 26, 30],
  ["31–40", 31, 40],
  ["41+", 41, 999],
];

const CONNECTIVES: [string, string][] = [
  ["on the other hand", "contrast"],
  ["on the one hand", "contrast"],
  ["all things considered", "summary"],
  ["for the reason that", "cause"],
  ["on condition that", "condition"],
  ["it follows that", "result"],
  ["in spite of", "concession"],
  ["as a result", "result"],
  ["as long as", "condition"],
  ["after that", "sequence"],
  ["in addition", "addition"],
  ["in conclusion", "summary"],
  ["in contrast", "contrast"],
  ["for example", "example"],
  ["for instance", "example"],
  ["in summary", "summary"],
  ["to conclude", "summary"],
  ["to illustrate", "example"],
  ["a case in point", "example"],
  ["on the whole", "summary"],
  ["on balance", "summary"],
  ["all the same", "contrast"],
  ["by contrast", "contrast"],
  ["for this reason", "result"],
  ["it is true that", "concession"],
  ["while it is true", "concession"],
  ["even though", "concession"],
  ["apart from", "contrast"],
  ["in short", "summary"],
  ["to sum up", "summary"],
  ["all in all", "summary"],
  ["the upshot", "summary"],
  ["that said", "contrast"],
  ["even so", "contrast"],
  ["on the flip side", "contrast"],
  ["as an example", "example"],
  ["to be sure", "concession"],
  ["to begin with", "sequence"],
  ["given that", "cause"],
  ["now that", "cause"],
  ["seeing that", "cause"],
  ["due to", "cause"],
  ["owing to", "cause"],
  ["thanks to", "cause"],
  ["caused by", "cause"],
  ["stems from", "cause"],
  ["comes from", "cause"],
  ["arises from", "cause"],
  ["results from", "cause"],
  ["follows from", "cause"],
  ["on account of", "cause"],
  ["in that", "cause"],
  ["leads to", "cause"],
  ["lead to", "cause"],
  ["led to", "cause"],
  ["leading to", "cause"],
  ["results in", "result"],
  ["result in", "result"],
  ["causes", "cause"],
  ["caused", "cause"],
  ["gives rise to", "cause"],
  ["give rise to", "cause"],
  ["brings about", "cause"],
  ["bring about", "cause"],
  ["triggers", "cause"],
  ["ends up", "cause"],
  ["ends in", "cause"],
  ["therefore", "result"],
  ["thus", "result"],
  ["hence", "result"],
  ["consequently", "result"],
  ["accordingly", "result"],
  ["that means", "result"],
  ["this means", "result"],
  ["we can conclude", "result"],
  ["in turn", "result"],
  ["so that", "result"],
  ["which means", "result"],
  ["however", "contrast"],
  ["nevertheless", "contrast"],
  ["nonetheless", "contrast"],
  ["conversely", "contrast"],
  ["whereas", "contrast"],
  ["but", "contrast"],
  ["yet", "contrast"],
  ["instead", "contrast"],
  ["rather than", "contrast"],
  ["although", "concession"],
  ["though", "concession"],
  ["despite", "concession"],
  ["granted", "concession"],
  ["admittedly", "concession"],
  ["albeit", "concession"],
  ["unless", "condition"],
  ["provided that", "condition"],
  ["provided", "condition"],
  ["whenever", "condition"],
  ["assuming", "condition"],
  ["in case", "condition"],
  ["only if", "condition"],
  ["if", "condition"],
  ["such as", "example"],
  ["including", "example"],
  ["namely", "example"],
  ["e.g.", "example"],
  ["firstly", "sequence"],
  ["secondly", "sequence"],
  ["thirdly", "sequence"],
  ["first", "sequence"],
  ["second", "sequence"],
  ["third", "sequence"],
  ["finally", "sequence"],
  ["lastly", "sequence"],
  ["subsequently", "sequence"],
  ["then", "sequence"],
  ["next", "sequence"],
  ["since", "cause"],
  ["because", "cause"],
  ["also", "addition"],
  ["moreover", "addition"],
  ["furthermore", "addition"],
  ["besides", "addition"],
  ["as well as", "addition"]
];

const BE_VERBS = new Set(["is", "are", "was", "were", "be", "been", "being", "am"]);
const IRREGULAR_PARTICIPLES = new Set([
  "done", "made", "given", "taken", "known", "seen", "shown", "found", "held", "kept", "built",
  "written", "said", "told", "put", "set", "let", "left", "led", "brought", "bought", "thought",
  "caught", "taught", "sent", "spent", "lost", "meant", "heard", "felt", "cut", "hit", "run",
  "begun", "broken", "chosen", "driven", "eaten", "fallen", "forgotten", "frozen", "gotten",
  "hidden", "laid", "paid", "risen", "spoken", "stolen", "struck", "sworn", "thrown", "understood",
  "worn", "won",
]);
const IMPERATIVE_VERBS = new Set([
  "try", "look", "take", "keep", "write", "read", "think", "use", "see", "check", "note",
  "consider", "build", "add", "make", "start", "ask", "tell", "find", "show", "set", "let",
  "remember", "stop", "go", "give", "put", "do", "avoid", "compare", "imagine", "suppose", "pick",
  "choose", "open", "close", "turn", "follow", "say", "call", "run", "move", "test", "draw",
  "name", "list", "count", "measure", "notice", "watch", "listen", "cut", "leave", "bring",
  "hold", "begin", "answer", "ignore", "forget", "decide", "focus", "explain", "describe", "state",
  "define", "aim", "stick",
]);

function proseOnly(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!?\[\[[^\]]*\]\]/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, " ");
}

export interface VoiceBlockInput {
  id: string;
  kind?: string;
  text: string;
}

function bucketOfRank(rank: number | null): number {
  if (rank === null) return 4;
  if (rank <= 300) return 0;
  if (rank <= 1000) return 1;
  if (rank <= 3000) return 2;
  if (rank <= 10000) return 3;
  return 4;
}

export function wordRank(word: string): number | null {
  const exact = rankOf(word);
  if (exact !== null) return exact;
  const w = word.toLowerCase();
  const stems: string[] = [];
  for (const suffix of ["s", "es", "ed", "d", "ing", "ly", "er", "est", "ness", "ment"]) {
    if (w.endsWith(suffix)) {
      const stem = w.slice(0, -suffix.length);
      if (stem.length >= 3) {
        stems.push(stem);
        stems.push(`${stem}e`);
      }
    }
  }
  if (w.endsWith("ies") || w.endsWith("ied")) {
    const stem = w.slice(0, -3);
    if (stem.length >= 2) stems.push(`${stem}y`);
  }
  let best: number | null = null;
  for (const s of stems) {
    const r = rankOf(s);
    if (r !== null && (best === null || r < best)) best = r;
  }
  return best;
}

export function mtld(words: string[], threshold = MTLD_THRESHOLD): number {
  if (!words.length) return 0;
  let factors = 0;
  let types = new Map<string, number>();
  let tokens = 0;
  for (const w of words) {
    types.set(w, (types.get(w) ?? 0) + 1);
    tokens += 1;
    if (types.size / tokens <= threshold) {
      factors += 1;
      types = new Map();
      tokens = 0;
    }
  }
  if (tokens > 0) {
    const ttr = types.size / tokens;
    factors += (1 - ttr) / Math.max(1e-6, 1 - threshold);
  }
  if (factors <= 0) return words.length;
  return words.length / factors;
}

export function mtldBidirectional(words: string[]): number {
  if (!words.length) return 0;
  return (mtld(words) + mtld([...words].reverse())) / 2;
}

function entropy(shares: number[]): number {
  let h = 0;
  for (const p of shares) {
    if (p > 1e-9) h -= p * Math.log2(p);
  }
  return h;
}

function quotedWords(text: string): number {
  let count = 0;
  let inQuote = false;
  let wordLen = 0;
  const flush = () => {
    if (wordLen > 0) {
      count += 1;
      wordLen = 0;
    }
  };
  for (const c of text) {
    if (c === '"') {
      if (inQuote) {
        flush();
        inQuote = false;
      } else inQuote = true;
    } else if (c === "“") {
      inQuote = true;
      wordLen = 0;
    } else if (c === "”") {
      if (inQuote) flush();
      inQuote = false;
    } else if (/[\p{L}\p{N}']/u.test(c)) {
      if (inQuote) wordLen += 1;
    } else if (inQuote) {
      flush();
    }
  }
  if (inQuote) flush();
  return count;
}

function excerpt(text: string): string {
  const flat = text.replace(/[*=_~`#]/g, " ").split(/\s+/).filter(Boolean).join(" ");
  const chars = Array.from(flat);
  if (chars.length <= 96) return flat;
  return `${chars.slice(0, 93).join("").trimEnd()}…`;
}

function looksPassive(words: string[]): boolean {
  for (let i = 0; i < words.length; i++) {
    if (!BE_VERBS.has(words[i])) continue;
    const end = Math.min(words.length, i + 4);
    for (let j = i + 1; j < end; j++) {
      const w = words[j];
      if (w.length > 3 && (w.endsWith("ed") || IRREGULAR_PARTICIPLES.has(w))) return true;
      if (BE_VERBS.has(w)) break;
    }
  }
  return false;
}

function looksImperative(words: string[]): boolean {
  return words.length >= 2 && IMPERATIVE_VERBS.has(words[0]);
}

function punctuationOf(text: string): PunctuationMix {
  const p: PunctuationMix = { dashes: 0, semicolons: 0, questions: 0, exclamations: 0, colons: 0, ellipses: 0, parentheses: 0, kinds: 0 };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "—" || c === "–") p.dashes += 1;
    else if (c === "-" && text[i - 1] === " " && text[i + 1] === " ") p.dashes += 1;
    else if (c === ";") p.semicolons += 1;
    else if (c === "?") p.questions += 1;
    else if (c === "!") p.exclamations += 1;
    else if (c === ":") {
      const before = text.slice(0, i);
      const after = text.slice(i + 1);
      const inUrl = before.endsWith(":") || after.startsWith("/");
      const inColour = (before.split("{").pop() ?? "").indexOf("}") === -1 && after.includes("}");
      if (!inUrl && !inColour) p.colons += 1;
    } else if (c === "…") p.ellipses += 1;
    else if (c === "." && text.startsWith("...", i)) p.ellipses += 1;
    else if (c === "(" || c === ")") p.parentheses += 1;
  }
  p.kinds = [p.dashes, p.semicolons, p.questions, p.exclamations, p.colons, p.ellipses, p.parentheses].filter((n) => n > 0).length;
  return p;
}

function verdictOf(total: number, tail: number): Verdict {
  if (total === 0) return "flat";
  if (tail >= DISTINCTIVE_TAIL) return "distinctive";
  if (tail >= EVEN_TAIL) return "even";
  return "flat";
}

function verdictNote(v: Verdict): string {
  if (v === "distinctive") return "Specific, rare words pull the profile out of the common middle.";
  if (v === "even") return "Everyday words carry it, with enough specific words to pull it off the middle.";
  return "Mostly common words: the shape is the flat, average curve.";
}

export function profileFromCounts(counts: number[]): FrequencyProfile {
  const total = counts.reduce((a, b) => a + b, 0);
  const denom = Math.max(1, total);
  const shares = counts.map((c) => c / denom);
  const buckets: BandBucket[] = counts.map((count, i) => ({
    label: BUCKET_LABELS[i][0],
    range: BUCKET_LABELS[i][1],
    count,
    share: shares[i],
    baseline: AVERAGE_CURVE[i],
  }));
  const tail = shares[3] + shares[4];
  const verdict = verdictOf(total, tail);
  return {
    buckets,
    rare_share: shares[4],
    tail_share: tail,
    entropy_bits: entropy(shares),
    baseline_entropy_bits: entropy(AVERAGE_CURVE),
    verdict,
    note: verdictNote(verdict),
  };
}

function normaliseText(text: string): string {
  const s = text.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

function isWordChar(c: string): boolean {
  return /[\p{L}\p{N}]/u.test(c);
}

function countOccurrences(text: string, phrase: string): number {
  if (!phrase || !text) return 0;
  const chars = Array.from(text);
  const needle = Array.from(phrase);
  let count = 0;
  let i = 0;
  while (i + needle.length <= chars.length) {
    let match = true;
    for (let k = 0; k < needle.length; k++) {
      if (chars[i + k] !== needle[k]) { match = false; break; }
    }
    if (match) {
      const beforeOk = i === 0 || !isWordChar(chars[i - 1]);
      const after = i + needle.length;
      const afterOk = after >= chars.length || !isWordChar(chars[after]);
      if (beforeOk && afterOk) {
        count += 1;
        i += needle.length;
        continue;
      }
    }
    i += 1;
  }
  return count;
}

function quoteText(text: string): string {
  const flat = text.replace(/[*=_~`#]/g, " ").split(/\s+/).filter(Boolean).join(" ");
  const chars = Array.from(flat);
  if (chars.length <= 240) return flat;
  return `${chars.slice(0, 237).join("").trimEnd()}…`;
}

/** Every connective from the discourse engine's cue table, counted. */
export function connectivesUsed(text: string): ConnectiveUse[] {
  if (!text.trim()) return [];
  const working = Array.from(normaliseText(text).replace(/\u0000/g, " "));
  const phrases = [...CONNECTIVES].sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
  const out: ConnectiveUse[] = [];
  for (const [phrase, relation] of phrases) {
    const needle = Array.from(phrase);
    let count = 0;
    let i = 0;
    while (i + needle.length <= working.length) {
      let match = true;
      for (let k = 0; k < needle.length; k++) {
        if (working[i + k] !== needle[k]) { match = false; break; }
      }
      if (match) {
        const beforeOk = i === 0 || !isWordChar(working[i - 1]);
        const after = i + needle.length;
        const afterOk = after >= working.length || !isWordChar(working[after]);
        if (beforeOk && afterOk) {
          for (let k = 0; k < needle.length; k++) working[i + k] = "\u0000";
          count += 1;
          i += needle.length;
          continue;
        }
      }
      i += 1;
    }
    if (count > 0) out.push({ text: phrase, relation, count });
  }
  out.sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
  return out;
}

interface TokRec {
  norm: string;
  block: number;
  sentence: number;
  number: boolean;
  bucket: number;
}

interface SentenceRec {
  block: number;
  index: number;
  words: number;
  text: string;
  passive: boolean;
  imperative: boolean;
  hedged: boolean;
  question: boolean;
}

export function analyzeVoiceBlocks(noteId: string, blocks: VoiceBlockInput[]): VoiceReport {
  const tokens: TokRec[] = [];
  const sentences: SentenceRec[] = [];
  const kindCounts = new Map<string, { count: number; words: number }>();
  const punct: PunctuationMix = { dashes: 0, semicolons: 0, questions: 0, exclamations: 0, colons: 0, ellipses: 0, parentheses: 0, kinds: 0 };
  let quoted = 0;
  const wordsForMtld: string[] = [];

  blocks.forEach((b, bi) => {
    if (!b.text.trim()) return;
    const kindKey = (b.kind || "plain").trim().toLowerCase();
    const p = punctuationOf(b.text);
    punct.dashes += p.dashes;
    punct.semicolons += p.semicolons;
    punct.questions += p.questions;
    punct.exclamations += p.exclamations;
    punct.colons += p.colons;
    punct.ellipses += p.ellipses;
    punct.parentheses += p.parentheses;
    quoted += quotedWords(b.text);

    const sents = splitSentences(b.text);
    const words = proseOnly(b.text).match(/[A-Za-z][A-Za-z'’]*/g) ?? [];
    const kindEntry = kindCounts.get(kindKey) ?? { count: 0, words: 0 };
    kindEntry.count += 1;
    kindEntry.words += words.length;
    kindCounts.set(kindKey, kindEntry);
    const norms = words.map((w) => w.toLowerCase().replace(/’/g, "'"));
    let cursor = 0;
    for (let si = 0; si < sents.length; si++) {
      const count = (sents[si].match(/[A-Za-z0-9][A-Za-z0-9'’]*/g) ?? []).length;
      const slice = norms.slice(cursor, cursor + count);
      cursor += count;
      const lowerSent = sents[si].replace(/[’‘]/g, "'").toLowerCase();
      sentences.push({
        block: bi,
        index: si,
        words: count,
        text: sents[si],
        passive: looksPassive(slice),
        imperative: looksImperative(slice),
        hedged: slice.some((w) => HEDGES.has(w)) || HEDGE_PHRASES.some((p) => countOccurrences(lowerSent, p) > 0),
        question: /\?\s*$/.test(sents[si]),
      });
    }
    let wi = 0;
    for (const s of sentences) {
      if (s.block !== bi) continue;
      for (let k = 0; k < s.words; k++) {
        const norm = norms[wi] ?? "";
        wi += 1;
        if (!norm) continue;
        const isNumber = /^\d/.test(words[wi - 1] ?? "");
        wordsForMtld.push(norm);
        tokens.push({ norm, block: bi, sentence: s.index, number: isNumber, bucket: isNumber ? 5 : bucketOfRank(wordRank(norm)) });
      }
    }
  });

  punct.kinds = [punct.dashes, punct.semicolons, punct.questions, punct.exclamations, punct.colons, punct.ellipses, punct.parentheses].filter((n) => n > 0).length;

  const wordsTotal = wordsForMtld.length;
  const unique = new Set(wordsForMtld).size;
  const lexical: LexicalDiversity = {
    unique,
    ttr: wordsTotal ? unique / wordsTotal : 0,
    mtld: mtldBidirectional(wordsForMtld),
  };

  const lengths = sentences.map((s) => s.words);
  const n = lengths.length;
  let rhythm: SentenceRhythm = { mean: 0, stdev: 0, shortest: 0, longest: 0, same_run: 0 };
  if (n) {
    const mean = lengths.reduce((a, b) => a + b, 0) / n;
    const variance = lengths.reduce((a, l) => a + (l - mean) * (l - mean), 0) / n;
    let run = 1;
    let best = 1;
    for (let i = 1; i < n; i++) {
      if (Math.abs(lengths[i] - lengths[i - 1]) <= 3) {
        run += 1;
        best = Math.max(best, run);
      } else run = 1;
    }
    rhythm = {
      mean,
      stdev: Math.sqrt(variance),
      shortest: Math.min(...lengths),
      longest: Math.max(...lengths),
      same_run: best,
    };
  }

  const counts = [0, 0, 0, 0, 0];
  for (const t of tokens) if (t.bucket < 5) counts[t.bucket] += 1;
  const profile = profileFromCounts(counts);

  let nouns = 0;
  let proper = 0;
  let content = 0;
  for (const t of tokens) {
    if (t.number) continue;
    const pos = inferPos(t.norm);
    if (pos === "noun") {
      nouns += 1;
      content += 1;
    } else if (pos === "verb" || pos === "adjective" || pos === "adverb") content += 1;
  }
  const specificity: Specificity = {
    nouns,
    proper_nouns: proper,
    content_words: content,
    share: content ? (nouns + proper) / content : 0,
  };

  const passiveSentences = sentences.filter((s) => s.passive).length;
  const imperativeSentences = sentences.filter((s) => s.imperative).length;
  const grammar: GrammarMix = {
    passive_sentences: passiveSentences,
    passive_share: passiveSentences / Math.max(1, n),
    imperative_sentences: imperativeSentences,
    imperative_share: imperativeSentences / Math.max(1, n),
  };

  const blockExcerpt = (bi: number) => (blocks[bi] ? excerpt(blocks[bi].text) : "");
  const blockId = (bi: number) => (blocks[bi] ? blocks[bi].id : null);

  // repeats
  const repeats: Repeat[] = [];
  const wordCounts = new Map<string, { count: number; block: number }>();
  for (const t of tokens) {
    if (t.number) continue;
    if (t.norm.length < 3) continue;
    const cur = wordCounts.get(t.norm);
    if (cur) cur.count += 1;
    else wordCounts.set(t.norm, { count: 1, block: t.block });
  }
  const wordsSorted = [...wordCounts.entries()]
    .filter(([w, v]) => {
      const isFiller = FILLERS.has(w);
      const isContent = !isStopword(w) && !isFiller && v.count >= 3;
      return (isFiller && v.count >= 2) || isContent;
    })
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]));

  const phraseCounts = new Map<string, { count: number; block: number }>();
  for (const s of sentences) {
    const sw = tokens.filter((t) => t.block === s.block && t.sentence === s.index && !t.number).map((t) => t.norm);
    for (const size of [2, 3]) {
      if (sw.length < size) continue;
      for (let i = 0; i <= sw.length - size; i++) {
        const window = sw.slice(i, i + size);
        if (window.some((w) => w.length < 2) || window.every((w) => isStopword(w))) continue;
        const key = window.join(" ");
        const cur = phraseCounts.get(key);
        if (cur) cur.count += 1;
        else phraseCounts.set(key, { count: 1, block: s.block });
      }
    }
  }
  const phrases = [...phraseCounts.entries()]
    .filter(([, v]) => v.count >= 3)
    .sort((a, b) => b[1].count - a[1].count || b[0].split(" ").length - a[0].split(" ").length || a[0].localeCompare(b[0]))
    .slice(0, 3);
  for (const [phrase, v] of phrases) {
    repeats.push({ kind: "phrase", text: phrase, count: v.count, block_id: blockId(v.block), excerpt: blockExcerpt(v.block) });
  }
  for (const [w, v] of wordsSorted.slice(0, 6)) {
    repeats.push({ kind: FILLERS.has(w) ? "filler" : "word", text: w, count: v.count, block_id: blockId(v.block), excerpt: blockExcerpt(v.block) });
  }
  repeats.splice(8);

  const kinds: KindCount[] = [...kindCounts.entries()].map(([kind, v]) => ({ kind, count: v.count, words: v.words })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const quotedShare = wordsTotal ? quoted / wordsTotal : 0;
  const thoughts: ThoughtMix = { kinds, quoted_words: quoted, quoted_share: quotedShare, voice_share: Math.max(0, 1 - quotedShare) };

  // ----- rhythm distribution + the longest sentence -----
  const length_bins: LengthBin[] = LENGTH_BINS.map(([label, lo, hi]) => ({
    label,
    lo,
    hi,
    count: lengths.filter((l) => l >= lo && l <= hi).length,
  }));
  let longestIdx = -1;
  sentences.forEach((s, i) => {
    if (longestIdx < 0 || s.words > sentences[longestIdx].words) longestIdx = i;
  });
  const longest_sentence: LongestSentence | null =
    longestIdx >= 0
      ? {
          words: sentences[longestIdx].words,
          block_id: blockId(sentences[longestIdx].block),
          excerpt: excerpt(sentences[longestIdx].text),
          text: quoteText(sentences[longestIdx].text),
        }
      : null;

  // ----- openings -----
  const sentenceTokens = (s: SentenceRec) => tokens.filter((t) => t.block === s.block && t.sentence === s.index && !t.number).map((t) => t.norm);
  const firstCounts = new Map<string, { count: number; block: number }>();
  const pairCounts = new Map<string, { count: number; block: number }>();
  for (const s of sentences) {
    const ws = sentenceTokens(s);
    if (!ws.length) continue;
    const first = ws[0];
    const cur = firstCounts.get(first);
    if (cur) cur.count += 1;
    else firstCounts.set(first, { count: 1, block: s.block });
    if (ws.length >= 2) {
      const pair = `${ws[0]} ${ws[1]}`;
      const pc = pairCounts.get(pair);
      if (pc) pc.count += 1;
      else pairCounts.set(pair, { count: 1, block: s.block });
    }
  }
  const openingTotal = sentences.filter((s) => sentenceTokens(s).length > 0).length;
  const repeatedRaw = [...firstCounts.values()].filter((v) => v.count >= 2).reduce((a, v) => a + v.count, 0);
  const repeated = Math.min(repeatedRaw, openingTotal);
  const openingCandidates: { text: string; count: number; block: number; pair: boolean }[] = [];
  for (const [pair, v] of pairCounts) if (v.count >= 3) openingCandidates.push({ text: pair, count: v.count, block: v.block, pair: true });
  for (const [word, v] of firstCounts) if (v.count >= 2) openingCandidates.push({ text: word, count: v.count, block: v.block, pair: false });
  openingCandidates.sort((a, b) => b.count - a.count || (b.pair ? 1 : 0) - (a.pair ? 1 : 0) || a.text.localeCompare(b.text));
  const openingsTop: Opening[] = [];
  for (const c of openingCandidates) {
    if (openingsTop.length >= 3) break;
    if (!c.pair && openingsTop.some((o) => o.text.includes(" ") && o.text.split(" ")[0] === c.text)) continue;
    openingsTop.push({ text: c.text, count: c.count, block_id: blockId(c.block), excerpt: blockExcerpt(c.block) });
  }
  const openings: Openings = {
    total: openingTotal,
    repeated,
    repeated_share: openingTotal ? repeated / openingTotal : 0,
    top: openingsTop,
  };

  // ----- repetition map -----
  const bars: HeatBar[] = [];
  blocks.forEach((b, bi) => {
    if (!b.text.trim()) return;
    const lower = normaliseText(b.text);
    let hits = 0;
    const here: HeatPhrase[] = [];
    for (const r of repeats) {
      const c = countOccurrences(lower, r.text);
      if (c > 0) {
        hits += c;
        here.push({ text: r.text, count: c });
      }
    }
    here.sort((a, c) => c.count - a.count || a.text.localeCompare(c.text));
    here.splice(3);
    bars.push({ block_id: b.id ?? "", index: bars.length, excerpt: blockExcerpt(bi), hits, phrases: here });
  });
  const max_hits = bars.reduce((m, b) => Math.max(m, b.hits), 0);
  const hottest = max_hits > 0 ? bars.findIndex((b) => b.hits === max_hits) : null;
  const repetition_map: RepetitionMap = { bars, max_hits, hottest };

  // ----- hedging vs assertion -----
  const hedgeWords = new Map<string, number>();
  const intensWords = new Map<string, number>();
  for (const t of tokens) {
    if (t.number) continue;
    if (HEDGES.has(t.norm)) hedgeWords.set(t.norm, (hedgeWords.get(t.norm) ?? 0) + 1);
    if (INTENSIFIERS.has(t.norm)) intensWords.set(t.norm, (intensWords.get(t.norm) ?? 0) + 1);
  }
  for (const b of blocks) {
    if (!b.text.trim()) continue;
    const lower = normaliseText(b.text);
    for (const ph of HEDGE_PHRASES) {
      const c = countOccurrences(lower, ph);
      if (c > 0) hedgeWords.set(ph, (hedgeWords.get(ph) ?? 0) + c);
    }
  }
  const toFreq = (m: Map<string, number>): WordFreq[] =>
    [...m.entries()].map(([word, count]) => ({ word, count })).sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
  const hedgesTotal = [...hedgeWords.values()].reduce((a, b) => a + b, 0);
  const top_hedges = toFreq(hedgeWords).slice(0, 4);
  const intensifiersTotal = [...intensWords.values()].reduce((a, b) => a + b, 0);
  const top_intensifiers = toFreq(intensWords).slice(0, 4);
  const hedgeSentences = sentences.filter((s) => s.hedged).length;
  const questionSentences = sentences.filter((s) => s.question).length;
  const assertiveSentences = Math.max(0, n - hedgeSentences - questionSentences);
  const hedging: HedgingRead = {
    hedges: hedgesTotal,
    hedge_sentences: hedgeSentences,
    hedge_share: hedgeSentences / Math.max(1, n),
    question_sentences: questionSentences,
    assertive_sentences: assertiveSentences,
    assertive_share: assertiveSentences / Math.max(1, n),
    top_hedges,
    intensifiers: intensifiersTotal,
    top_intensifiers,
  };

  // ----- connectives + structure -----
  const streamText = blocks.filter((b) => b.text.trim()).map((b) => b.text).join("\n\n");
  const usedConnectives = connectivesUsed(streamText);
  const connectives: ConnectivesRead = {
    total: usedConnectives.reduce((a, c) => a + c.count, 0),
    kinds: usedConnectives.length,
    used: usedConnectives,
  };
  const flow = analyseFlow(sentences.map((s) => s.text));
  const dominant = flow.skeleton.structure || "plain";
  const shapes: ShapeMatch[] = dominant !== "plain" ? [{ kind: dominant, confidence: flow.skeleton.confidence }] : [];
  const structure: StructureRead = {
    dominant,
    confidence: flow.skeleton.confidence,
    shapes,
  };

  // ----- claim density -----
  const noteCount = blocks.filter((b) => b.text.trim()).length;
  const density: Density = {
    notes: noteCount,
    avg_words_per_note: noteCount ? wordsTotal / noteCount : 0,
    sentences_per_100_words: wordsTotal ? (n / wordsTotal) * 100 : 0,
  };

  // ----- what to try next -----
  let next_step: NextStep | null = null;
  const topOpening = openings.top[0];
  if (topOpening && topOpening.count >= 3) {
    next_step = {
      text: `“${topOpening.text}” opens ${topOpening.count} sentences — try a different start on one.`,
      block_id: topOpening.block_id ?? null,
      excerpt: topOpening.excerpt,
    };
  }
  if (!next_step && rhythm.longest >= 28 && sentences.length >= 2) {
    const sorted = [...lengths].sort((a, b) => b - a);
    const topLens = sorted.slice(0, Math.min(3, sorted.length));
    const listed = topLens.length === 1 ? `${topLens[0]}` : topLens.length === 2 ? `${topLens[0]} and ${topLens[1]}` : `${topLens[0]}, ${topLens[1]} and ${topLens[2]}`;
    const lead = topLens.length === 1 ? "Your longest sentence runs" : topLens.length === 2 ? "Your two longest sentences run" : "Your three longest sentences run";
    const tail = topLens.length === 1 ? "try splitting it." : "try splitting the longest.";
    next_step = {
      text: `${lead} ${listed} words — ${tail}`,
      block_id: longest_sentence?.block_id ?? null,
      excerpt: longest_sentence?.excerpt ?? "",
    };
  }
  if (!next_step && hottest !== null && hottest >= 0) {
    const bar = bars[hottest];
    if (bar && bar.hits >= 4 && bar.phrases[0]) {
      next_step = {
        text: `“${bar.phrases[0].text}” lands ${bar.phrases[0].count} times in one paragraph — try trimming it there.`,
        block_id: bar.block_id || null,
        excerpt: bar.excerpt,
      };
    }
  }
  if (!next_step && hedgeSentences >= 3 && hedging.hedge_share >= 0.4) {
    const which = hedging.top_hedges[0] ? ` (mostly “${hedging.top_hedges[0].word}”)` : "";
    const hedgedSent = sentences.find((s) => s.hedged);
    next_step = {
      text: `${hedgeSentences} of ${n} sentences hedge${which} — try asserting one outright.`,
      block_id: hedgedSent ? blockId(hedgedSent.block) : null,
      excerpt: hedgedSent ? blockExcerpt(hedgedSent.block) : "",
    };
  }
  if (!next_step && profile.verdict === "flat" && wordsTotal >= 40) {
    const bi = blocks.findIndex((b) => b.text.trim().length > 0);
    next_step = {
      text: "Words stay in the common middle — try naming one concrete thing.",
      block_id: blockId(bi),
      excerpt: blockExcerpt(bi),
    };
  }

  const firstKindBlock = (kind: string) => blocks.findIndex((b) => (b.kind || "").toLowerCase() === kind && b.text.trim().length > 0);
  const countKind = (kind: string) => blocks.filter((b) => (b.kind || "").toLowerCase() === kind && b.text.trim().length > 0).length;

  const works: Readout[] = [];
  const drags: Readout[] = [];

  const evidenceN = countKind("evidence");
  if (evidenceN > 0) {
    const bi = firstKindBlock("evidence");
    works.push({
      title: "Evidence carries the thinking",
      detail: `${evidenceN} evidence block${evidenceN === 1 ? "" : "s"} back what you claim.`,
      note_id: noteId,
      block_id: blockId(bi),
      excerpt: blockExcerpt(bi),
    });
  }
  const questionN = countKind("question");
  if (questionN > 0) {
    const bi = firstKindBlock("question");
    works.push({
      title: "Questions stay open",
      detail: `${questionN} question${questionN === 1 ? "" : "s"} open the thread instead of closing it early.`,
      note_id: noteId,
      block_id: blockId(bi),
      excerpt: blockExcerpt(bi),
    });
  }
  if (sentences.length >= 4 && rhythm.stdev >= 4.5) {
    const bi = sentences.reduce((best, s) => (s.words > best.words ? s : best), sentences[0]).block;
    works.push({
      title: "The rhythm varies",
      detail: `Sentences run from ${rhythm.shortest} to ${rhythm.longest} words — the reader is not slogging through one beat.`,
      note_id: noteId,
      block_id: blockId(bi),
      excerpt: blockExcerpt(bi),
    });
  }
  if (profile.verdict !== "flat") {
    const t = tokens.find((t) => t.bucket >= 3 && !isStopword(t.norm) && t.norm.length >= 4);
    if (t) {
      works.push({
        title: "Specific words earn their place",
        detail: `Words like “${t.norm}” pull the profile off the common middle.`,
        note_id: noteId,
        block_id: blockId(t.block),
        excerpt: blockExcerpt(t.block),
      });
    }
  }
  if (punct.kinds >= 3) {
    let bi = blocks.findIndex((b) => {
      const p = punctuationOf(b.text);
      return p.dashes + p.semicolons + p.colons > 0;
    });
    if (bi < 0) bi = blocks.findIndex((b) => b.text.trim().length > 0);
    if (bi >= 0) {
      works.push({
        title: "Punctuation does some of the work",
        detail: `${punct.kinds} kinds of mark — dashes and semicolons change the pace, not only full stops.`,
        note_id: noteId,
        block_id: blockId(bi),
        excerpt: blockExcerpt(bi),
      });
    }
  }
  works.splice(3);

  if (rhythm.longest >= 24) {
    const s = sentences.reduce((best, cur) => (cur.words > best.words ? cur : best), sentences[0]);
    drags.push({
      title: `A ${s.words}‑word sentence`,
      detail: "The longest sentence here. Splitting it would let the point land sooner.",
      note_id: noteId,
      block_id: blockId(s.block),
      excerpt: excerpt(s.text),
    });
  }
  for (const r of repeats) {
    if (drags.length >= 3) break;
    if (r.kind === "phrase") {
      drags.push({ title: `“${r.text}” repeats ${r.count} times`, detail: "A phrase repeating this often starts to read as a tic.", note_id: noteId, block_id: r.block_id, excerpt: r.excerpt });
    }
  }
  if (drags.length < 3) {
    const r = repeats.find((x) => x.kind === "filler" && x.count >= 2);
    if (r) drags.push({ title: `“${r.text}” shows up ${r.count} times`, detail: "Filler like this thins the sentence — try cutting it each time.", note_id: noteId, block_id: r.block_id, excerpt: r.excerpt });
  }
  if (drags.length < 3) {
    const r = repeats.find((x) => x.kind === "word" && x.count >= 4);
    if (r) drags.push({ title: `“${r.text}” appears ${r.count} times`, detail: "A word this frequent starts to sound like the only one you have.", note_id: noteId, block_id: r.block_id, excerpt: r.excerpt });
  }
  if (drags.length < 3 && rhythm.same_run >= 4) {
    const bi = sentences[0]?.block ?? 0;
    drags.push({
      title: `${rhythm.same_run} sentences in a row the same length`,
      detail: `About ${Math.round(rhythm.mean)} words each — the rhythm flattens over that stretch.`,
      note_id: noteId,
      block_id: blockId(bi),
      excerpt: blockExcerpt(bi),
    });
  }
  if (drags.length < 3 && n >= 4 && grammar.passive_share >= 0.25) {
    const s = sentences.find((x) => x.passive);
    if (s) drags.push({ title: "Passive turns slow it down", detail: `${Math.round(grammar.passive_share * 100)}% of sentences turn on “was/were …” — naming the actor reads faster.`, note_id: noteId, block_id: blockId(s.block), excerpt: excerpt(s.text) });
  }
  if (drags.length < 3 && profile.verdict === "flat" && wordsTotal >= 40) {
    const bi = blocks.findIndex((b) => b.text.trim().length > 0);
    drags.push({ title: "Words stay in the common middle", detail: "Few rare or specific words: the shape is the flat, average curve.", note_id: noteId, block_id: blockId(bi), excerpt: blockExcerpt(bi) });
  }
  drags.splice(3);

  return {
    note_id: noteId,
    words: wordsTotal,
    sentences: n,
    reading_seconds: Math.round((wordsTotal / 220) * 60),
    lexical,
    sentence_lengths: lengths,
    rhythm,
    length_bins,
    longest_sentence,
    openings,
    repetition_map,
    hedging,
    connectives,
    structure,
    density,
    next_step,
    repeats,
    grammar,
    punctuation: punct,
    profile,
    specificity,
    thoughts,
    works,
    drags,
  };
}

export function analyzeVoiceText(noteId: string, text: string): VoiceReport {
  const blocks: VoiceBlockInput[] = text
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p, i) => ({ id: `b${String(i).padStart(6, "0")}`, kind: "plain", text: p.trim() }));
  return analyzeVoiceBlocks(noteId, blocks);
}

/** Roll per-stream reports up into the vault Voice page. */
export function rollupVaultVoice(entries: { noteId: string; title: string; updatedMs: number; report: VoiceReport }[]): VaultVoice {
  const counts = [0, 0, 0, 0, 0];
  let words = 0;
  let sentences = 0;
  let passive = 0;
  let imperative = 0;
  let quoted = 0;
  const punct: PunctuationMix = { dashes: 0, semicolons: 0, questions: 0, exclamations: 0, colons: 0, ellipses: 0, parentheses: 0, kinds: 0 };
  const kindCounts = new Map<string, { count: number; words: number }>();
  const repeatMap = new Map<string, { kind: string; text: string; count: number; note_id: string; block_id?: string | null; excerpt: string }>();
  let mtldNum = 0;
  let stdevNum = 0;
  let meanSentenceNum = 0;
  let weightSum = 0;
  const binTotals = [0, 0, 0, 0, 0, 0, 0, 0];
  const openingTotals = new Map<string, { count: number; block_id?: string | null; excerpt: string }>();
  let openingTotal = 0;
  let openingRepeated = 0;
  let hedgesTotal = 0;
  let hedgeSentencesTotal = 0;
  let questionSentencesTotal = 0;
  let assertiveSentencesTotal = 0;
  let intensifiersTotal = 0;
  const hedgeWords = new Map<string, number>();
  const intensWords = new Map<string, number>();
  const connectiveTotals = new Map<string, { count: number; relation: string }>();
  const structureCounts = new Map<string, number>();
  const list: VoiceStreamSummary[] = [];

  for (const e of entries) {
    const r = e.report;
    if (!r.words) continue;
    r.profile.buckets.forEach((b, i) => (counts[i] += b.count));
    words += r.words;
    sentences += r.sentences;
    passive += r.grammar.passive_sentences;
    imperative += r.grammar.imperative_sentences;
    punct.dashes += r.punctuation.dashes;
    punct.semicolons += r.punctuation.semicolons;
    punct.questions += r.punctuation.questions;
    punct.exclamations += r.punctuation.exclamations;
    punct.colons += r.punctuation.colons;
    punct.ellipses += r.punctuation.ellipses;
    punct.parentheses += r.punctuation.parentheses;
    quoted += r.thoughts.quoted_words;
    for (const k of r.thoughts.kinds) {
      const cur = kindCounts.get(k.kind) ?? { count: 0, words: 0 };
      cur.count += k.count;
      cur.words += k.words ?? 0;
      kindCounts.set(k.kind, cur);
    }
    for (const rep of r.repeats) {
      const key = `${rep.kind}:${rep.text}`;
      const cur = repeatMap.get(key);
      if (cur) cur.count += rep.count;
      else repeatMap.set(key, { kind: rep.kind, text: rep.text, count: rep.count, note_id: e.noteId, block_id: rep.block_id, excerpt: rep.excerpt });
    }
    r.length_bins.forEach((b, i) => {
      if (i < binTotals.length) binTotals[i] += b.count;
    });
    openingTotal += r.openings.total;
    openingRepeated += r.openings.repeated;
    for (const o of r.openings.top) {
      const cur = openingTotals.get(o.text);
      if (cur) cur.count += o.count;
      else openingTotals.set(o.text, { count: o.count, block_id: o.block_id, excerpt: o.excerpt });
    }
    hedgesTotal += r.hedging.hedges;
    hedgeSentencesTotal += r.hedging.hedge_sentences;
    questionSentencesTotal += r.hedging.question_sentences;
    assertiveSentencesTotal += r.hedging.assertive_sentences;
    intensifiersTotal += r.hedging.intensifiers;
    for (const w of r.hedging.top_hedges) hedgeWords.set(w.word, (hedgeWords.get(w.word) ?? 0) + w.count);
    for (const w of r.hedging.top_intensifiers) intensWords.set(w.word, (intensWords.get(w.word) ?? 0) + w.count);
    for (const c of r.connectives.used) {
      const cur = connectiveTotals.get(c.text);
      if (cur) cur.count += c.count;
      else connectiveTotals.set(c.text, { count: c.count, relation: c.relation });
    }
    structureCounts.set(r.structure.dominant, (structureCounts.get(r.structure.dominant) ?? 0) + 1);
    mtldNum += r.lexical.mtld * r.sentences;
    stdevNum += r.rhythm.stdev * r.sentences;
    meanSentenceNum += r.rhythm.mean * r.sentences;
    weightSum += r.sentences;
    list.push({
      note_id: e.noteId,
      title: e.title,
      words: r.words,
      sentences: r.sentences,
      mtld: r.lexical.mtld,
      rare_share: r.profile.rare_share,
      mean_sentence: r.rhythm.mean,
      stdev: r.rhythm.stdev,
      verdict: r.profile.verdict,
      updated_ms: e.updatedMs,
      sentence_lengths: r.sentence_lengths,
    });
  }
  punct.kinds = [punct.dashes, punct.semicolons, punct.questions, punct.exclamations, punct.colons, punct.ellipses, punct.parentheses].filter((n) => n > 0).length;
  const profile = profileFromCounts(counts);
  const divisor = Math.max(1, weightSum);
  const repeats: Repeat[] = [...repeatMap.values()]
    .map((r) => ({ kind: r.kind, text: r.text, count: r.count, block_id: r.block_id, excerpt: r.excerpt }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
  const kinds: KindCount[] = [...kindCounts.entries()].map(([kind, v]) => ({ kind, count: v.count, words: v.words })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const quotedShare = words ? quoted / words : 0;
  const length_bins: LengthBin[] = LENGTH_BINS.map(([label, lo, hi], i) => ({ label, lo, hi, count: binTotals[i] }));
  const openingsTop: Opening[] = [...openingTotals.entries()]
    .map(([text, v]) => ({ text, count: v.count, block_id: v.block_id ?? null, excerpt: v.excerpt }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text))
    .slice(0, 3);
  const openings: Openings = {
    total: openingTotal,
    repeated: openingRepeated,
    repeated_share: openingTotal ? openingRepeated / openingTotal : 0,
    top: openingsTop,
  };
  const freqOf = (m: Map<string, number>): WordFreq[] =>
    [...m.entries()].map(([word, count]) => ({ word, count })).sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
  const hedging: HedgingRead = {
    hedges: hedgesTotal,
    hedge_sentences: hedgeSentencesTotal,
    hedge_share: hedgeSentencesTotal / Math.max(1, sentences),
    question_sentences: questionSentencesTotal,
    assertive_sentences: assertiveSentencesTotal,
    assertive_share: assertiveSentencesTotal / Math.max(1, sentences),
    top_hedges: freqOf(hedgeWords).slice(0, 4),
    intensifiers: intensifiersTotal,
    top_intensifiers: freqOf(intensWords).slice(0, 4),
  };
  const connectiveUsed: ConnectiveUse[] = [...connectiveTotals.entries()]
    .map(([text, v]) => ({ text, relation: v.relation, count: v.count }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
  const connectives: ConnectivesRead = {
    total: connectiveUsed.reduce((a, c) => a + c.count, 0),
    kinds: connectiveUsed.length,
    used: connectiveUsed,
  };
  const structures: KindCount[] = [...structureCounts.entries()]
    .map(([kind, count]) => ({ kind, count, words: 0 }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const density: Density = {
    notes: list.length,
    avg_words_per_note: list.length ? words / list.length : 0,
    sentences_per_100_words: words ? (sentences / words) * 100 : 0,
  };
  const grammar: GrammarMix = {
    passive_sentences: passive,
    passive_share: passive / Math.max(1, sentences),
    imperative_sentences: imperative,
    imperative_share: imperative / Math.max(1, sentences),
  };
  const works: Readout[] = [];
  const drags: Readout[] = [];
  if (profile.verdict !== "flat") {
    works.push({ title: "Specific words earn their place", detail: `${Math.round(profile.tail_share * 100)}% of your words sit outside the common middle — the profile leans distinctive.`, excerpt: "" });
  }
  const meanStdev = stdevNum / divisor;
  if (meanStdev >= 4.5) {
    works.push({ title: "The rhythm varies", detail: `Sentences average ${Math.round(meanSentenceNum / divisor)} words but swing around it — the pace changes as you think.`, excerpt: "" });
  }
  const claims = kindCounts.get("claim")?.count ?? 0;
  const questions = kindCounts.get("question")?.count ?? 0;
  const evidence = kindCounts.get("evidence")?.count ?? 0;
  if (claims || questions || evidence) {
    const forms: [string, number][] = [
      ["claims", claims],
      ["questions", questions],
      ["evidence", evidence],
    ];
    const shown = forms.filter(([, n]) => n > 0).map(([label]) => label);
    const title =
      shown.length === 3
        ? "Claims, questions and evidence all appear"
        : `${shown.join(shown.length === 2 ? " and " : "")} ${shown.length === 1 && shown[0] === "evidence" ? "appears" : "appear"} in your streams`;
    works.push({
      title: title.charAt(0).toUpperCase() + title.slice(1),
      detail: `${claims} ${claims === 1 ? "claim" : "claims"} · ${questions} ${questions === 1 ? "question" : "questions"} · ${evidence} ${evidence === 1 ? "evidence block" : "evidence blocks"} across your streams.`,
      excerpt: "",
    });
  }
  works.splice(3);
  const filler = repeats.find((r) => r.kind === "filler" && r.count >= 3);
  const meta = filler ? repeatMap.get(`filler:${filler.text}`) : null;
  if (filler) {
    drags.push({ title: `“${filler.text}” is everywhere — ${filler.count} times`, detail: "The filler that shows up most across your streams. Cut it and the sentence gets sharper.", note_id: meta?.note_id ?? null, block_id: meta?.block_id ?? null, excerpt: meta?.excerpt ?? "" });
  }
  const phrase = repeats.find((r) => r.kind === "phrase" && r.count >= 3);
  const pm = phrase ? repeatMap.get(`phrase:${phrase.text}`) : null;
  if (phrase) {
    drags.push({ title: `“${phrase.text}” keeps coming back — ${phrase.count} times`, detail: "A phrase that recurs across streams. Vary how you say it.", note_id: pm?.note_id ?? null, block_id: pm?.block_id ?? null, excerpt: pm?.excerpt ?? "" });
  }
  if (grammar.passive_share >= 0.2 && sentences >= 10) {
    drags.push({ title: "Passive turns slow it down", detail: `${Math.round(grammar.passive_share * 100)}% of your sentences turn on “was/were …”. Naming the actor reads faster.`, excerpt: "" });
  }
  if (profile.verdict === "flat" && words >= 80) {
    drags.push({ title: "Words stay in the common middle", detail: "Few rare or specific words across the vault: the shape is the flat, average curve.", excerpt: "" });
  }
  drags.splice(3);
  list.sort((a, b) => b.words - a.words || a.title.localeCompare(b.title));

  return {
    streams: list.length,
    words,
    sentences,
    reading_seconds: Math.round((words / 220) * 60),
    mean_sentence: meanSentenceNum / divisor,
    mean_stdev: meanStdev,
    mean_mtld: mtldNum / divisor,
    rare_share: profile.rare_share,
    profile,
    punctuation: punct,
    grammar,
    length_bins,
    openings,
    hedging,
    connectives,
    structures,
    density,
    repeats,
    thoughts: { kinds, quoted_words: quoted, quoted_share: quotedShare, voice_share: Math.max(0, 1 - quotedShare) },
    works,
    drags,
    list,
  };
}

export const VERDICT_LABEL: Record<Verdict, string> = { flat: "Flat", even: "Even", distinctive: "Distinctive" };

export const VERDICT_HUE: Record<Verdict, string> = { flat: "var(--amber)", even: "var(--sky)", distinctive: "var(--green)" };

export function fmtReadingTime(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

export function wordListOf(text: string): string[] {
  return tokenize(proseOnly(text));
}
