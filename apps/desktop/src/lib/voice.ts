// W65 — how your writing reads (TypeScript mirror of
// `crates/aswattha-core/src/voice.rs`). Used by the browser demo/preview and
// unit-tested here; the desktop app calls the Rust core, which runs the same
// maths over the indexed stream. Pure functions only — nothing leaves the
// device.

import { splitSentences } from "../editor/sentences";
import { rankOf } from "../library/frequency";
import { inferPos, isStopword, tokenize } from "../library/morphology";
import type {
  BandBucket,
  FrequencyProfile,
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
}

export function analyzeVoiceBlocks(noteId: string, blocks: VoiceBlockInput[]): VoiceReport {
  const tokens: TokRec[] = [];
  const sentences: SentenceRec[] = [];
  const kindCounts = new Map<string, number>();
  const punct: PunctuationMix = { dashes: 0, semicolons: 0, questions: 0, exclamations: 0, colons: 0, ellipses: 0, parentheses: 0, kinds: 0 };
  let quoted = 0;
  const wordsForMtld: string[] = [];

  blocks.forEach((b, bi) => {
    if (!b.text.trim()) return;
    const kindKey = (b.kind || "plain").trim().toLowerCase();
    kindCounts.set(kindKey, (kindCounts.get(kindKey) ?? 0) + 1);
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
    const norms = words.map((w) => w.toLowerCase().replace(/’/g, "'"));
    let cursor = 0;
    for (let si = 0; si < sents.length; si++) {
      const count = (sents[si].match(/[A-Za-z0-9][A-Za-z0-9'’]*/g) ?? []).length;
      const slice = norms.slice(cursor, cursor + count);
      cursor += count;
      sentences.push({
        block: bi,
        index: si,
        words: count,
        text: sents[si],
        passive: looksPassive(slice),
        imperative: looksImperative(slice),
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

  const kinds: KindCount[] = [...kindCounts.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const quotedShare = wordsTotal ? quoted / wordsTotal : 0;
  const thoughts: ThoughtMix = { kinds, quoted_words: quoted, quoted_share: quotedShare, voice_share: Math.max(0, 1 - quotedShare) };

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
  const kindCounts = new Map<string, number>();
  const repeatMap = new Map<string, { kind: string; text: string; count: number; note_id: string; block_id?: string | null; excerpt: string }>();
  let mtldNum = 0;
  let stdevNum = 0;
  let meanSentenceNum = 0;
  let weightSum = 0;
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
    for (const k of r.thoughts.kinds) kindCounts.set(k.kind, (kindCounts.get(k.kind) ?? 0) + k.count);
    for (const rep of r.repeats) {
      const key = `${rep.kind}:${rep.text}`;
      const cur = repeatMap.get(key);
      if (cur) cur.count += rep.count;
      else repeatMap.set(key, { kind: rep.kind, text: rep.text, count: rep.count, note_id: e.noteId, block_id: rep.block_id, excerpt: rep.excerpt });
    }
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
  const kinds: KindCount[] = [...kindCounts.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const quotedShare = words ? quoted / words : 0;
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
  const claims = kindCounts.get("claim") ?? 0;
  const questions = kindCounts.get("question") ?? 0;
  const evidence = kindCounts.get("evidence") ?? 0;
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
