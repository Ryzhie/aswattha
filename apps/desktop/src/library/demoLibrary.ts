// In-memory W15 backend for the demo vault: sources + DNA + linguistic mirror,
// lexicon with families/mastery/review, and Field Sheet capture. It mirrors the
// algorithms in `crates/aswattha-core/src/{sources,lexicon,fields}.rs` closely
// enough that the browser demo exercises the same UI states as the desktop app.

import type {
  SourceRef,
  Annotation,
  AnnotationRef,
  Backend,
  CaptureCommitInput,
  CaptureCommitResult,
  CaptureOcrInput,
  CaptureSheet,
  CaptureUpdateInput,
  Encounter,
  Etymology,
  FamilyView,
  GrowthPoint,
  ImportSourceInput,
  KeyPhrase,
  FrequencyBand,
  LexiconAddInput,
  LexiconGlossInput,
  LexiconGraph,
  LexiconGraphEdge,
  LexiconGraphNode,
  LexiconIgnoreInput,
  LexiconIndexEntry,
  LexiconLookupInput,
  LexiconOverview,
  LexiconReviewInput,
  RelatedWord,
  LibraryView,
  Mastery,
  MirrorContext,
  MirrorSection,
  MirrorTerm,
  MirrorView,
  NewAnnotation,
  NewSource,
  NoteSummary,
  PageImage,
  PdfPageLayout,
  PdfWordBox,
  QuoteMatch,
  QuoteToNoteInput,
  ReadingState,
  ReviewState,
  Shelf,
  SheetBlock,
  Source,
  SourceBlock,
  SourceChunk,
  SourceCluster,
  SourceChain,
  SourceDNA,
  SourceDetail,
  SourceKind,
  SourcePatch,
  SourceReadingInput,
  SourceSection,
  SpineChapter,
  Transcript,
  UpdateAnnotationInput,
  VocabularyFingerprint,
  WordCard,
  WordForm,
  WordLinks,
  WordOccurrence,
  WordSummary,
} from "../lib/types";
import { etymologyOf } from "./etymology";
import { bandFor, bandIndex } from "./frequency";
import { cleanSurface, familyRoot, inflectionsOf, inferPos, isStopword, lemmaOf, tokenize } from "./morphology";
import { parseSheetText, renderSheetOutline, renderTemplateSvg, SAMPLE_SHEET_TEXT } from "./sheetTemplate";

const DAY = 86_400_000;
const HOUR = 3_600_000;

export interface DemoNoteLike {
  id: string;
  path: string;
  title: string;
  note_type: string | null;
  tags: string[];
  created_ms: number;
  updated_ms: number;
  blocks: { id: string; text: string }[];
}

export interface DemoLibraryCtx {
  notes: () => DemoNoteLike[];
  nextId: (prefix: string) => string;
  now: () => number;
  createNote: (input: { title: string; body?: string; note_type?: string | null; tags?: string[]; folder?: string | null; source_refs?: SourceRef[] }) => NoteSummary;
  findNote: (query: string) => DemoNoteLike;
  writeNote: (id: string, body: string) => { note: NoteSummary };
  removeNote: (id: string) => void;
  keepThought: (text: string) => { id: string; text: string; at: number };
}

type LibraryMethods = Pick<
  Backend,
  | "libraryOverview"
  | "sourceCreate"
  | "sourceImportFile"
  | "sourceGet"
  | "sourceUpdate"
  | "sourceSetReading"
  | "sourceDelete"
  | "sourceAnnotate"
  | "sourceUpdateAnnotation"
  | "sourceResolveAnnotation"
  | "sourceDeleteAnnotation"
  | "sourcePdfLayout"
  | "sourceImage"
  | "sourcePdfRects"
  | "sourceTranscript"
  | "sourceSaveTranscript"
  | "sourceQuoteToNote"
  | "quoteMatch"
  | "sourceMirror"
  | "sourceDna"
  | "sourceRebuildDna"
  | "shelfCreate"
  | "shelfDelete"
  | "vocabularyGrowth"
  | "lexiconOverview"
  | "lexiconWord"
  | "lexiconLookup"
  | "lexiconAdd"
  | "lexiconSetGloss"
  | "lexiconReview"
  | "lexiconSetIgnored"
  | "lexiconGraph"
  | "lexiconIndex"
  | "sheetTemplate"
  | "captureOcr"
  | "captureCommit"
  | "captureDiscard"
  | "captureList"
  | "captureGet"
  | "captureUpdateBlocks"
>;

/** Stubs for the synthetic scale-test vault so it satisfies the Backend contract. */
export function emptyLibraryBackend(): LibraryMethods {
  const empty: LibraryView = { sources: [], shelves: [], counts: { total: 0, unread: 0, reading: 0, finished: 0, abandoned: 0, by_kind: {} } };
  const emptyOverview: LexiconOverview = {
    words: [],
    families: [],
    stats: {
      total_words: 0,
      total_families: 0,
      due_count: 0,
      source_words: 0,
      own_words: 0,
      by_mastery: {},
      auto_words: 0,
      new_this_week: 0,
      ignored_count: 0,
      with_etymology: 0,
      etymology_coverage: 0,
      by_band: {},
    },
    due: [],
    ignored: [],
    growth: [],
    updated_at: 0,
  };
  const fail = (): never => {
    throw new Error("Library, lexicon and field sheets are not available in the synthetic vault.");
  };
  return {
    libraryOverview: async () => empty,
    sourceCreate: async () => fail(),
    sourceImportFile: async () => fail(),
    sourceGet: async () => fail(),
    sourceUpdate: async () => fail(),
    sourceSetReading: async () => fail(),
    sourceDelete: async () => false,
    sourceAnnotate: async () => fail(),
    sourceUpdateAnnotation: async () => fail(),
    sourceResolveAnnotation: async () => fail(),
    sourceDeleteAnnotation: async () => false,
    sourcePdfLayout: async () => [],
    sourceImage: async () => null,
    sourcePdfRects: async () => [],
    sourceTranscript: async () => null,
    sourceSaveTranscript: async () => fail(),
    sourceQuoteToNote: async () => fail(),
    quoteMatch: async () => null,
    sourceMirror: async () => fail(),
    sourceDna: async () => fail(),
    sourceRebuildDna: async () => fail(),
    shelfCreate: async () => fail(),
    shelfDelete: async () => false,
    vocabularyGrowth: async () => [],
    lexiconOverview: async () => emptyOverview,
    lexiconWord: async () => fail(),
    lexiconLookup: async () => fail(),
    lexiconAdd: async () => fail(),
    lexiconSetGloss: async () => fail(),
    lexiconReview: async () => fail(),
    lexiconSetIgnored: async () => fail(),
    lexiconGraph: async () => ({ nodes: [], edges: [] }),
    lexiconIndex: async () => [],
    sheetTemplate: async () => renderTemplateSvg("a5"),
    captureOcr: async () => fail(),
    captureCommit: async () => fail(),
    captureDiscard: async () => false,
    captureList: async () => [],
    captureGet: async () => null,
    captureUpdateBlocks: async () => fail(),
  };
}

// ----- small helpers --------------------------------------------------------

function hashHex(s: string, len: number): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 + c, 0x85ebca6b) ^ (h2 >>> 13)) >>> 0;
  }
  let out = "";
  let a = h1;
  let b = h2;
  while (out.length < len) {
    out += a.toString(16).padStart(8, "0");
    a = (Math.imul(b, 0x27d4eb2d) + 0x165667b1) >>> 0;
    b = (b ^ (a >>> 15)) >>> 0;
  }
  return out.slice(0, len);
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function snippetAround(text: string, needle: string): string {
  const clean = collapse(text);
  if (clean.length <= 190) return clean;
  const lower = clean.toLowerCase();
  const idx = lower.indexOf(needle.toLowerCase());
  const at = idx < 0 ? 0 : idx;
  const start = Math.max(0, at - 64);
  const end = Math.min(clean.length, at + needle.length + 110);
  return (start > 0 ? "…" : "") + clean.slice(start, end).trim() + (end < clean.length ? "…" : "");
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function countSubsequence(seq: string[], needle: string[]): number {
  if (!needle.length || needle.length > seq.length) return 0;
  let count = 0;
  let i = 0;
  while (i + needle.length <= seq.length) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (seq[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      count++;
      i += needle.length;
    } else {
      i++;
    }
  }
  return count;
}

function containsSubsequence(seq: string[], needle: string[]): boolean {
  return countSubsequence(seq, needle) > 0;
}

function isQuoteText(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith('"') || t.startsWith("“") || t.startsWith("«") || t.startsWith("„") || t.startsWith(">");
}

function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "." || c === "!" || c === "?") {
      let j = i + 1;
      while (j < text.length && (text[j] === "." || text[j] === "!" || text[j] === "?" || text[j] === '"' || text[j] === "'" || text[j] === ")")) j++;
      if (j >= text.length || /\s/.test(text[j])) {
        const s = text.slice(start, j).trim();
        if (s) out.push(s);
        start = j;
        i = j - 1;
      }
    }
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function isHeadingParagraph(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (t.startsWith("#")) return true;
  const words = t.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 10) return false;
  if (/[.!?,;:]$/.test(t)) return false;
  const first = t[0];
  if (!(first === first.toUpperCase() || /[0-9]/.test(first))) return false;
  const cap = words.filter((w) => {
    const c = w[0];
    return c && (c === c.toUpperCase() || /[0-9]/.test(c));
  }).length;
  return cap * 5 >= words.length * 3;
}

function sectionSpecs(blocks: { text: string }[]): SourceSection[] {
  const n = blocks.length;
  if (!n) return [];
  const headings = blocks.map((b) => isHeadingParagraph(b.text));
  const any = headings.some(Boolean);
  const sections: SourceSection[] = [];
  if (any) {
    let name: string | null = null;
    let paras: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = i + 1;
      if (headings[i]) {
        if (name && paras.length) sections.push({ name, paragraphs: paras });
        const clean = blocks[i].text.trim().replace(/^#+/, "").trim();
        name = clean || `Section ${sections.length + 1}`;
        paras = [p];
      } else if (!name) {
        name = "Opening";
        paras = [p];
      } else {
        paras.push(p);
      }
    }
    if (name && paras.length) sections.push({ name, paragraphs: paras });
  } else if (n <= 8) {
    sections.push({ name: "Whole source", paragraphs: Array.from({ length: n }, (_, i) => i + 1) });
  } else {
    let start = 1;
    let idx = 1;
    while (start <= n) {
      const end = Math.min(n, start + 3);
      sections.push({ name: `Part ${idx}`, paragraphs: Array.from({ length: end - start + 1 }, (_, i) => start + i) });
      start = end + 1;
      idx++;
    }
  }
  return sections;
}

function classifyRole(sentence: string, isFirst: boolean): string | null {
  const lower = sentence.toLowerCase();
  const has = (cues: string[]): boolean =>
    cues.some((c) => {
      if (c.includes(" ")) return lower.includes(c);
      return lower.split(/[^a-z0-9]+/).some((w) => w === c);
    });
  if (has(["therefore", "thus", "hence", "consequently", "in conclusion", "as a result", "this shows", "it follows", "so we can", "which means"])) return "conclusion";
  if (has(["however", "although", "though", "even though", "whereas", "nevertheless", "nonetheless", "despite", "in spite of", "on the other hand", "yet ", "but "])) return "concession";
  if (has(["for example", "for instance", "such as", "e.g.", "consider the", "evidence", "data show", "research shows", "suppose that", "take the case"])) return "evidence";
  if (has(["because", "since", "due to", "given that", "owing to", "as a consequence of", "reason"])) return "reason";
  if (isFirst) return "claim";
  return null;
}

const CONNECTIVES_SINGLE = [
  "because", "therefore", "however", "although", "though", "but", "so", "thus", "hence", "since", "whereas", "yet",
  "moreover", "furthermore", "nevertheless", "nonetheless", "while", "despite", "indeed", "instead", "otherwise",
  "consequently", "accordingly", "meanwhile", "namely",
];
const CONNECTIVES_MULTI = [
  "for example", "for instance", "in contrast", "in fact", "as a result", "on the other hand", "in other words",
  "that is", "such as", "due to", "in addition", "of course",
];

// ----- DNA ------------------------------------------------------------------

function computeDna(sourceId: string, blocks: { id: string; text: string }[], ownTexts: string[], now: number): SourceDNA {
  const chunks: SourceChunk[] = [];
  for (let pi = 0; pi < blocks.length; pi++) {
    const { id: blockId, text } = blocks[pi];
    const paragraph = pi + 1;
    const sents = splitSentences(text);
    let cursor = 0;
    let sIdx = 0;
    for (const s of sents) {
      const trimmed = s.trim();
      if (!trimmed) continue;
      let start = text.indexOf(trimmed, cursor);
      if (start < 0) start = cursor;
      const end = Math.min(text.length, start + trimmed.length);
      cursor = end;
      sIdx++;
      chunks.push({ id: `src:p${paragraph}:s${sIdx}`, block_id: blockId, paragraph, sentence: sIdx, text: trimmed, start, end });
    }
  }
  const sections = sectionSpecs(blocks);
  const headingParas = new Set<number>();
  blocks.forEach((b, i) => {
    if (isHeadingParagraph(b.text)) headingParas.add(i + 1);
  });

  interface ChunkWords {
    norms: string[];
    starts: number[];
    ends: number[];
  }
  const chunkWords: ChunkWords[] = [];
  const allNorms: string[] = [];
  const re = /[A-Za-z][A-Za-z'’-]*/g;
  for (const ch of chunks) {
    const norms: string[] = [];
    const starts: number[] = [];
    const ends: number[] = [];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(ch.text))) {
      const w = m[0].toLowerCase().replace(/[’']/g, "'").replace(/^'+|'+$/g, "");
      if (!w) continue;
      norms.push(w);
      starts.push(ch.start + m.index);
      ends.push(ch.start + m.index + m[0].length);
      allNorms.push(w);
    }
    chunkWords.push({ norms, starts, ends });
  }
  const totalWords = allNorms.length;
  const freq = new Map<string, number>();
  for (const n of allNorms) freq.set(n, (freq.get(n) ?? 0) + 1);
  const uniqueWords = freq.size;

  interface Cand {
    words: string[];
    count: number;
    positions: KeyPhrase["positions"];
  }
  const cands = new Map<string, Cand>();
  for (let ci = 0; ci < chunkWords.length; ci++) {
    const cw = chunkWords[ci];
    const ch = chunks[ci];
    let i = 0;
    while (i < cw.norms.length) {
      if (isStopword(cw.norms[i])) {
        i++;
        continue;
      }
      const runStart = i;
      while (i < cw.norms.length && !isStopword(cw.norms[i])) i++;
      const run = cw.norms.slice(runStart, i);
      const windows: Array<[number, number]> = [];
      if (run.length <= 5) windows.push([0, run.length]);
      else for (let s = 0; s <= run.length - 4; s++) windows.push([s, s + 4]);
      for (const [s, e] of windows) {
        const words = run.slice(s, e);
        const term = words.join(" ");
        const start = cw.starts[runStart + s];
        const end = cw.ends[runStart + e - 1];
        let entry = cands.get(term);
        if (!entry) {
          entry = { words: words.slice(), count: 0, positions: [] };
          cands.set(term, entry);
        }
        entry.count++;
        if (entry.positions.length < 60) {
          entry.positions.push({ block_id: ch.block_id, paragraph: ch.paragraph, sentence: ch.sentence, chunk_id: ch.id, start, end });
        }
      }
      for (let j = runStart; j < i; j++) {
        const w = cw.norms[j];
        if (w.length < 3) continue;
        let entry = cands.get(w);
        if (!entry) {
          entry = { words: [w], count: 0, positions: [] };
          cands.set(w, entry);
        }
        entry.count++;
        if (entry.positions.length < 80) {
          entry.positions.push({ block_id: ch.block_id, paragraph: ch.paragraph, sentence: ch.sentence, chunk_id: ch.id, start: cw.starts[j], end: cw.ends[j] });
        }
      }
    }
  }

  const ownSeqs = ownTexts.map((t) => tokenize(t));
  const ownCount = ownSeqs.length;
  const scored: KeyPhrase[] = [];
  for (const [term, cand] of cands) {
    const len = cand.words.length;
    const freqC = cand.count;
    if (len === 1) {
      const w = cand.words[0];
      if (freqC < 2 && w.length < 8) continue;
    }
    if (freqC === 0) continue;
    const df = ownSeqs.filter((s) => containsSubsequence(s, cand.words)).length;
    const idf = Math.log((ownCount + 1) / (df + 1)) + 1;
    const avgLen = cand.words.reduce((a, w) => a + w.length, 0) / len;
    const score = (1 + Math.log(freqC)) * len ** 1.15 * idf * Math.max(avgLen / 5, 0.7);
    const tfidf = (freqC / Math.max(1, totalWords)) * idf * 1000;
    scored.push({
      term,
      words: cand.words.slice(),
      score: round(score, 2),
      tfidf: round(tfidf, 2),
      count: freqC,
      positions: cand.positions,
    });
  }
  scored.sort((a, b) => b.score - a.score || b.words.length - a.words.length || a.term.localeCompare(b.term));
  const keyPhrases: KeyPhrase[] = [];
  for (const kp of scored) {
    if (keyPhrases.length >= 24) break;
    const redundant = keyPhrases.some(
      (sel) => sel.words.length > kp.words.length && sel.count >= kp.count && sel.words.some((_, i) => i + kp.words.length <= sel.words.length && kp.words.every((w, j) => sel.words[i + j] === w)),
    );
    if (redundant) continue;
    keyPhrases.push(kp);
  }

  const sentenceCount = Math.max(1, chunks.length);
  const avgSentenceLength = totalWords / sentenceCount;
  const avgWordLength = totalWords ? allNorms.reduce((a, w) => a + w.length, 0) / totalWords : 0;
  const nonStop = [...freq.entries()].filter(([w]) => !isStopword(w) && !/^\d+$/.test(w)).sort((a, b) => a[0].localeCompare(b[0]));
  const hapaxCount = nonStop.filter(([, c]) => c === 1).length;
  const rareCount = nonStop.filter(([, c]) => c >= 2 && c <= 3).length;
  const commonCount = nonStop.filter(([, c]) => c >= 4).length;
  const rareWords = nonStop
    .filter(([w]) => w.length >= 6)
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => a.count - b.count || b.word.length - a.word.length || a.word.localeCompare(b.word))
    .slice(0, 18);

  const connectives: Array<{ term: string; count: number }> = [];
  for (const c of CONNECTIVES_SINGLE) {
    const count = freq.get(c) ?? 0;
    if (count > 0) connectives.push({ term: c, count });
  }
  for (const c of CONNECTIVES_MULTI) {
    const count = countSubsequence(allNorms, c.split(" "));
    if (count > 0) connectives.push({ term: c, count });
  }
  connectives.sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
  const sum = (set: string[]) => set.reduce((a, w) => a + (freq.get(w) ?? 0), 0);
  const person = {
    first: sum(["i", "me", "my", "mine", "myself", "we", "us", "our", "ours", "ourselves"]),
    second: sum(["you", "your", "yours", "yourself", "yourselves"]),
    third: sum(["he", "him", "his", "she", "her", "hers", "it", "its", "they", "them", "their", "theirs"]),
  };
  const pastEd = allNorms.filter((w) => w.length > 4 && w.endsWith("ed") && !isStopword(w)).length;
  const presentIng = allNorms.filter((w) => w.length > 4 && w.endsWith("ing") && !isStopword(w)).length;
  const tense = {
    past: sum(["was", "were", "had", "did"]) + pastEd,
    present: sum(["is", "are", "am", "has", "have", "do", "does", "being"]) + presentIng,
    future: sum(["will", "would", "shall", "should", "can", "could", "may", "might"]),
  };
  const rawText = blocks.map((b) => b.text).join("\n");
  const countChar = (ch: string) => rawText.split(ch).length - 1;
  const punctuation = {
    exclamation: countChar("!"),
    question: countChar("?"),
    semicolon: countChar(";"),
    colon: countChar(":"),
    em_dash: countChar("—") + rawText.split("--").length - 1,
    parenthesis: countChar("("),
    comma: countChar(","),
  };
  const fingerprint: VocabularyFingerprint = {
    total_words: totalWords,
    unique_words: uniqueWords,
    type_token_ratio: totalWords ? round(uniqueWords / totalWords, 2) : 0,
    avg_sentence_length: round(avgSentenceLength, 1),
    avg_word_length: round(avgWordLength, 2),
    hapax_count: hapaxCount,
    rare_count: rareCount,
    common_count: commonCount,
    rare_words: rareWords,
    connectives,
    person,
    tense,
    punctuation,
  };

  // Semantic clusters: paragraphs sharing key phrases / rare words.
  const rareSet = new Set(rareWords.map((r) => r.word));
  const paraWords = blocks.map((b) => tokenize(b.text));
  const paraTerms = paraWords.map((words) => {
    const terms: string[] = [];
    for (const kp of keyPhrases) if (containsSubsequence(words, kp.words)) terms.push(kp.term);
    for (const r of rareSet) if (words.includes(r)) terms.push(r);
    if (!terms.length) {
      const longs = [...new Set(words.filter((w) => w.length >= 6 && !isStopword(w) && (freq.get(w) ?? 0) <= 3))]
        .map((w) => ({ w, c: freq.get(w) ?? 0 }))
        .sort((a, b) => a.c - b.c || a.w.localeCompare(b.w))
        .slice(0, 4)
        .map((x) => x.w);
      terms.push(...longs);
    }
    return [...new Set(terms)].sort();
  });
  const nParas = blocks.length;
  const parent = Array.from({ length: nParas }, (_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) {
      const next = parent[x];
      parent[x] = r;
      x = next;
    }
    return r;
  };
  const sharedPairs = new Map<string, number>();
  const phrasePairs = new Set<string>();
  const termParas = new Map<string, number[]>();
  paraTerms.forEach((terms, pi) => {
    for (const t of terms) {
      const list = termParas.get(t) ?? [];
      list.push(pi);
      termParas.set(t, list);
    }
  });
  const multiTerms = new Set(keyPhrases.filter((k) => k.words.length > 1).map((k) => k.term));
  for (const [term, paras] of termParas) {
    if (paras.length < 2 || paras.length > 80) continue;
    for (let a = 0; a < paras.length; a++) {
      for (let b = a + 1; b < paras.length; b++) {
        const key = `${paras[a]}|${paras[b]}`;
        sharedPairs.set(key, (sharedPairs.get(key) ?? 0) + 1);
        if (multiTerms.has(term)) phrasePairs.add(key);
      }
    }
  }
  for (const [key, count] of sharedPairs) {
    if (count >= 2 || phrasePairs.has(key)) {
      const [a, b] = key.split("|").map(Number);
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < nParas; i++) {
    const r = find(i);
    const list = groups.get(r) ?? [];
    list.push(i + 1);
    groups.set(r, list);
  }
  const clusters: SourceCluster[] = [];
  for (const paras of groups.values()) {
    const termScores = new Map<string, number>();
    for (const p of paras) {
      for (const t of paraTerms[p - 1] ?? []) termScores.set(t, (termScores.get(t) ?? 0) + 1);
    }
    const ranked = [...termScores.entries()].sort((a, b) => b[1] - a[1] || Number(b[0].includes(" ")) - Number(a[0].includes(" ")) || a[0].localeCompare(b[0]));
    const topTerms = ranked.slice(0, 5).map(([t]) => t);
    if (!topTerms.length && paras.length < 2) continue;
    const label = topTerms.length ? topTerms.slice(0, 2).join(" · ") : `Paragraphs ${paras[0] ?? 1}`;
    const paraSet = new Set(paras);
    const chunkIds = chunks.filter((c) => paraSet.has(c.paragraph)).map((c) => c.id).slice(0, 40);
    clusters.push({ id: "", label, terms: topTerms, paragraphs: paras, chunks: chunkIds, size: paras.length });
  }
  clusters.sort((a, b) => b.size - a.size || a.terms.length - b.terms.length || a.label.localeCompare(b.label));
  clusters.splice(8);
  clusters.forEach((c, i) => (c.id = `cl_${i + 1}`));

  // Reasoning chains per section.
  const chains: SourceChain[] = [];
  for (const sec of sections) {
    const secSet = new Set(sec.paragraphs);
    const steps: SourceChain["steps"] = [];
    let first = true;
    for (const ch of chunks) {
      if (!secSet.has(ch.paragraph) || headingParas.has(ch.paragraph)) continue;
      const role = classifyRole(ch.text, first);
      first = false;
      if (!role) continue;
      steps.push({ role, sentence_id: ch.id, chunk_id: ch.id, text: ch.text, paragraph: ch.paragraph, sentence: ch.sentence });
      if (steps.length >= 8) break;
    }
    if (steps.length) {
      if (steps[0].role !== "claim" && !steps.some((s) => s.role === "claim")) steps[0].role = "claim";
      chains.push({ section: sec.name, steps });
    }
  }

  return {
    schema: 1,
    source_id: sourceId,
    computed_at: now,
    stats: {
      paragraphs: blocks.length,
      sentences: chunks.length,
      words: totalWords,
      unique_words: uniqueWords,
      key_phrases: keyPhrases.length,
      clusters: clusters.length,
      chains: chains.length,
    },
    chunks,
    sections,
    key_phrases: keyPhrases,
    fingerprint,
    clusters,
    chains,
  };
}

// ----- seed sources ---------------------------------------------------------

interface SeedSource {
  key: string;
  title: string;
  author: string;
  kind: SourceKind;
  year: number;
  url?: string;
  shelf: string | null;
  state: ReadingState;
  progress: number;
  daysAgo: number;
  tags: string[];
  admittedBy?: string;
  paragraphs: string[];
  /** W64 — an audio/video source's transcript segments (saved as per W43). */
  transcript?: { startMs: number; endMs: number; text: string }[];
}

const SEED_SHELVES: Array<{ id: string; name: string; daysAgo: number }> = [
  { id: "shl_reading", name: "Reading now", daysAgo: 21 },
  { id: "shl_method", name: "Method & systems", daysAgo: 20 },
  { id: "shl_science", name: "Physics & maths", daysAgo: 19 },
];

const SEED_SOURCES: SeedSource[] = [
  {
    key: "src_0001",
    title: "The Beginning of Infinity",
    author: "David Deutsch",
    kind: "book",
    year: 2011,
    shelf: "shl_method",
    state: "reading",
    progress: 0.42,
    daysAgo: 18,
    tags: ["explanation", "epistemology"],
    admittedBy: "reading list",
    paragraphs: [
      "Good explanations are hard to vary. Every detail does work: change one part and the explanation stops reaching the thing it was meant to explain. A bad explanation can be swapped around without changing the story, which is why it tells you so little.",
      "Problems are inevitable. Problems are soluble. Neither claim is obvious from everyday experience, yet together they are the engine of knowledge: when a theory fails, the failure is information about what to change next.",
      "Knowledge grows by conjecture and criticism. We guess a theory, look for the consequences that could make it wrong, and keep the theory only while it survives the test. There is no authority above criticism, not even experiment.",
      "The reach of an explanation is what makes it powerful. A good explanation of one small thing often turns out to cover a whole landscape of cases that nobody was thinking about when it was invented.",
      "People are universal explainers. We are not built with a fixed set of ideas; we are built to invent new ones, and to transform the world so that those ideas can survive and multiply.",
      "The transformation of the world is not a side effect of knowledge. It is what knowledge looks like from the outside: new explanations become new instruments, new institutions and new problems worth solving.",
    ],
  },
  {
    key: "src_0002",
    title: "On specifications that survive",
    author: "M. Hollis",
    kind: "essay",
    year: 2024,
    shelf: "shl_method",
    state: "finished",
    progress: 1,
    daysAgo: 12,
    tags: ["specs", "writing"],
    admittedBy: "newsletter",
    paragraphs: [
      "A specification is a claim about the future written in the present tense. It only earns its keep if it can be wrong: a reader should be able to check it against the thing that gets built and say that it held, or that it did not.",
      "Every specification has to name three things, in order: the invariant that must survive every edit, the measurement that proves it, and the version where the claim changed. Skip any of the three and the document becomes a wish.",
      "A specification is a promise with a diff attached. The diff is what turns a promise into something a reader can audit, because it shows exactly which part of the promise moved and when.",
      "The same rule applies to streams. A permanent stream should be able to say where it came from and what it argues with. Without a source it is an opinion with good formatting.",
      "Write the invariant first and the wording second. Wording can always be repaired; an invariant discovered late usually means the thing being specified has already gone wrong.",
    ],
  },
  {
    key: "src_0003",
    title: "Calculus as a story of rates",
    author: "E. Marlowe",
    kind: "lecture",
    year: 2023,
    shelf: "shl_science",
    state: "reading",
    progress: 0.35,
    daysAgo: 6,
    tags: ["calculus", "teaching"],
    admittedBy: "course reader",
    paragraphs: [
      "A derivative is the limit of a chord's gradient as the two points collapse into one. Write the difference quotient, expand, cancel, then let h go to zero. The geometric picture is what sticks: a tangent is the chord you get when the second point stops being somewhere else.",
      "If y changes three times as fast as u, and u changes twice as fast as x, then y changes six times as fast as x. The chain rule is just rates multiplying, and the proof is bookkeeping on top of that sentence.",
      "An integral is a running total of tiny contributions. The area under a curve is one instance; distance from velocity is another; probability mass is a third. Accumulation is the same idea each time.",
      "Integration by parts is the product rule read backwards. Pick u so that differentiating it makes things simpler, then let the other factor be the one you accumulate.",
      "A stationary point is where the gradient vanishes. Classify it with the second derivative or a sign table, and say what the point means in the problem's units.",
      "Definitions are claims that can be tested. A derivative is not a symbol to memorise but a question about how fast something changes when the input is nudged.",
    ],
  },
  {
    key: "src_0004",
    title: "The garden and the tree",
    author: "K. Adeyemi",
    kind: "essay",
    year: 2025,
    shelf: "shl_reading",
    state: "unread",
    progress: 0,
    daysAgo: 3,
    tags: ["notes", "pkm"],
    admittedBy: "reading list",
    paragraphs: [
      "A folder is a decision made once. A link is a decision made every time you reread. Streams filed once and never linked are streams that were never really thought about.",
      "In the Gita the ashvattha tree is rooted above and branches below. Knowledge grows by pruning what you take in, the roots, not by adding more leaves.",
      "A permanent stream should be able to say where it came from and what it argues with. A stream that never earns a link is a draft that has not yet met its question.",
      "A stream should only earn a place in the graph once it argues with something. Until then it is an opinion with good formatting, waiting for a reader who disagrees.",
      "Prune inputs before they reach the trunk. The garden is not a pile of seeds; it is the small number of plants you keep watering.",
    ],
  },
  {
    key: "src_0005",
    title: "Waves, fields and the quiet electron",
    author: "R. Sen",
    kind: "paper",
    year: 2022,
    shelf: "shl_science",
    state: "reading",
    progress: 0.55,
    daysAgo: 9,
    tags: ["physics", "waves"],
    admittedBy: "course reader",
    paragraphs: [
      "A progressive wave transfers energy without transferring matter. Amplitude, wavelength, frequency and phase each need a definition that fits a two-mark question.",
      "Phase difference is the fraction of a cycle one wave is ahead of another, measured in radians. Path difference turns into phase difference through two pi over lambda.",
      "Two identical waves travelling in opposite directions superpose. The result looks still, but energy is sloshing between the nodes. Adjacent nodes are half a wavelength apart.",
      "Current is charge per second. Drift velocity is tiny and the signal is fast because the field travels, not the electrons.",
      "Resistance grows with length and shrinks with cross-sectional area. Resistivity is the material's own stubbornness, and the potential difference across a component is shared in the ratio of the resistances.",
    ],
  },
  {
    key: "src_0006",
    title: "Why explanations stick — lecture",
    author: "David Deutsch",
    kind: "video",
    year: 2024,
    url: "https://www.youtube.com/watch?v=example",
    shelf: "shl_method",
    state: "reading",
    progress: 0.3,
    daysAgo: 4,
    tags: ["explanation", "video"],
    admittedBy: "youtube",
    paragraphs: [
      "A good explanation is hard to vary. Every part of it is doing a job, so you cannot swap one detail for another without the explanation collapsing.",
      "When people say they understand but cannot say it back in their own words, they have memorised a story rather than grasped the idea behind it.",
    ],
    transcript: [
      { startMs: 61_000, endMs: 74_000, text: "If you can retype a passage word for word you have not yet thought about it. Quote it, then say what it means for you." },
      { startMs: 872_000, endMs: 890_000, text: "A good explanation is hard to vary because every single detail in it does real work." },
      { startMs: 890_000, endMs: 912_000, text: "When a detail can be swapped out and the story still stands, the story was never explaining anything." },
    ],
  },

];

// ----- lexicon helpers ------------------------------------------------------

interface LexState {
  lemma?: string;
  gloss: string | null;
  lookedUp: boolean;
  recalled: boolean;
  addedManually: boolean;
  ignored?: boolean;
  review: ReviewState;
  encounters?: Encounter[];
}

const MASTERY_INDEX: Record<Mastery, number> = { seen: 0, looked_up: 1, recognised: 2, used: 3, owned: 4 };
const MASTERY_LABEL: Record<Mastery, string> = { seen: "Seen", looked_up: "Looked up", recognised: "Recognised", used: "Used", owned: "Owned" };
export function masteryLabel(m: Mastery): string {
  return MASTERY_LABEL[m];
}

function defaultReview(): ReviewState {
  return { enabled: false, due_at: 0, interval_days: 0, ease: 2.5, reps: 0, lapses: 0, last_reviewed_at: null, last_grade: null };
}

function deriveMastery(useCount: number, useBlocks: number, lookedUp: boolean, recalled: boolean): Mastery {
  if (useCount > 0) return useBlocks >= 2 || recalled ? "owned" : "used";
  if (recalled) return "recognised";
  if (lookedUp) return "looked_up";
  return "seen";
}

function weekKey(ms: number): { year: number; week: number; start: number } {
  const d = new Date(ms);
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = date.getUTCDay() || 7;
  const monday = new Date(date.getTime() - (day - 1) * DAY);
  const yearStart = new Date(Date.UTC(monday.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((monday.getTime() - yearStart.getTime()) / DAY + yearStart.getUTCDay() + 1) / 7);
  return { year: monday.getUTCFullYear(), week, start: monday.getTime() };
}

function weekLabel(year: number, week: number): string {
  return `${String(year).padStart(4, "0")}-W${String(week).padStart(2, "0")}`;
}

interface SourceRecord {
  source: Source;
  blocks: SourceBlock[];
  dna: SourceDNA;
}

interface LexWordInternal {
  id: string;
  lemma: string;
  familyId: string;
  familyRoot: string;
  gloss: string | null;
  forms: WordForm[];
  mastery: Mastery;
  band: FrequencyBand;
  useCount: number;
  sourceCount: number;
  useNotes: number;
  useBlocks: number;
  firstSeenAt: number;
  lastUsedAt: number | null;
  lookedUp: boolean;
  recalled: boolean;
  addedManually: boolean;
  ignored: boolean;
  review: ReviewState;
}

interface LexBuild {
  words: LexWordInternal[];
  families: FamilyView[];
  encounters: Encounter[];
}

function sourceCandidates(norms: Map<string, number>, phraseWords: Set<string>): string[] {
  const scored: Array<{ score: number; word: string }> = [];
  for (const [norm, count] of norms) {
    if (isStopword(norm) || norm.length < 4 || /^\d+$/.test(norm)) continue;
    const len = norm.length;
    let score = count * 3 + len * 0.6;
    if (phraseWords.has(norm)) score += 12;
    if (count === 1 && len < 6) score -= 2;
    scored.push({ score, word: norm });
  }
  scored.sort((a, b) => b.score - a.score || a.word.localeCompare(b.word));
  return scored.map((s) => s.word);
}

function noteKindOf(note: DemoNoteLike): "own" | "literature" | "source" {
  if (note.note_type === "source" || note.path.startsWith("notes/sources/")) return "source";
  if (note.note_type === "literature") return "literature";
  return "own";
}

// W52 — demo mirror of the Rust pdf word-box extractor: a typeset page
// geometry (612×792 pt letter, 72 pt margins) laid out from the extracted
// blocks, so the reader can show real page geometry without a PDF file.
function layoutFor(rec: SourceRecord): PdfPageLayout[] {
  const PW = 612;
  const PH = 792;
  const MX = 72;
  const MY = 78;
  const LINE = 19;
  const pages: PdfPageLayout[] = [];
  let words: PdfWordBox[] = [];
  let x = MX;
  let y = MY;
  let page = 1;
  const flush = () => {
    pages.push({ page, width: PW, height: PH, words });
    words = [];
    x = MX;
    y = MY;
    page += 1;
  };
  for (const b of rec.blocks) {
    for (const raw of b.text.split(/\s+/).filter(Boolean)) {
      const wpx = Math.max(8, raw.length * 5.35 + 4);
      if (x + wpx > PW - MX) {
        x = MX;
        y += LINE;
      }
      if (y + 12 > PH - MY) flush();
      words.push({ text: raw, rect: [x, y, wpx, 12] });
      x += wpx + 3.2;
    }
    y += LINE;
    x = MX;
    if (y + 12 > PH - MY) flush();
  }
  if (words.length) pages.push({ page, width: PW, height: PH, words });
  return pages;
}

function pageOfPassage(rec: SourceRecord, passage: string): number | null {
  const tokens = passage.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (!tokens.length) return null;
  for (const pg of layoutFor(rec)) {
    const words = pg.words.map((w) => (w.text.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(""));
    for (let i = 0; i + tokens.length <= words.length; i++) {
      let ok = true;
      for (let k = 0; k < tokens.length; k++) {
        if (words[i + k] !== tokens[k]) {
          ok = false;
          break;
        }
      }
      if (ok) return pg.page;
    }
  }
  return null;
}

// ----- W64 word-for-word guard (mirrors aswattha-core/src/quote.rs) ---------

function matchTokens(text: string): { lc: string; start: number; end: number }[] {
  const out: { lc: string; start: number; end: number }[] = [];
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const isWord = /[\p{L}\p{N}]/u.test(ch);
    if (isWord) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      out.push({ lc: text.slice(start, i).toLowerCase(), start, end: i });
      start = -1;
    }
  }
  if (start >= 0) out.push({ lc: text.slice(start).toLowerCase(), start, end: text.length });
  return out;
}

function qtoksKey(toks: { lc: string }[], at: number, n: number): string {
  const parts: string[] = [];
  for (let i = 0; i < n; i++) parts.push(toks[at + i].lc);
  return parts.join("\u0001");
}

// ----- the demo library -----------------------------------------------------

export function createDemoLibrary(ctx: DemoLibraryCtx): LibraryMethods {
  const records = new Map<string, SourceRecord>();
  const annotations = new Map<string, Annotation[]>();
  const transcripts = new Map<string, Transcript>();
  let shelves: Shelf[] = [];
  const lexState = new Map<string, LexState>();
  const captures: CaptureSheet[] = [
    {
      id: "cap-demo-spec",
      image_path: null,
      ocr_json: null,
      confidence: 92,
      status: "preview",
      target_kind: null,
      target_note_id: null,
      target_thought_id: null,
      source_ref: "On specifications that survive",
      created_at: ctx.now() - 26 * 60 * 60 * 1000,
      committed_at: null,
      blocks_added: 0,
      facsimile: false,
      parsed: {
        blocks: [
          {
            kind: "claim",
            depth: 0,
            text: "A specification is a promise with a diff attached.",
            sigil: "!",
            confidence: 94,
            low_confidence: false,
            facsimile: false,
            line_start: 0,
            line_end: 1,
          },
        ],
        lines: [
          { text: "! A specification is a promise with a diff attached.", y: 0.2, x: 0.1, width: 0.8, confidence: 94, sigil: "!", depth: 0 },
        ],
        raw_text: "! A specification is a promise with a diff attached.",
        source_ref: "On specifications that survive",
        confidence: 92,
        low_confidence_blocks: 0,
        warnings: [],
      },
    },
  ];
  let seeded = false;

  function ownBlocks(): { note: DemoNoteLike; block: { id: string; text: string }; words: string[] }[] {
    const out: { note: DemoNoteLike; block: { id: string; text: string }; words: string[] }[] = [];
    for (const note of ctx.notes()) {
      if (noteKindOf(note) === "source") continue;
      for (const block of note.blocks) {
        if (!block.text.trim()) continue;
        out.push({ note, block, words: tokenize(block.text) });
      }
    }
    return out;
  }

  function ownTexts(): string[] {
    return ownBlocks()
      .filter((b) => noteKindOf(b.note) === "own" && !isQuoteText(b.block.text))
      .map((b) => b.block.text);
  }

  function ensureSeeded() {
    if (seeded) return;
    seeded = true;
    const now = ctx.now();
    shelves = SEED_SHELVES.map((s) => ({ id: s.id, name: s.name, created_at: now - s.daysAgo * DAY }));
    for (const seed of SEED_SOURCES) {
      const addedAt = now - seed.daysAgo * DAY;
      const body = seed.paragraphs.join("\n\n");
      const summary = ctx.createNote({
        title: seed.title,
        body,
        note_type: "source",
        tags: ["source", seed.kind, ...seed.tags],
        folder: "sources",
      });
      const note = ctx.findNote(summary.id);
      note.created_ms = addedAt;
      note.updated_ms = addedAt + HOUR;
      const blocks: SourceBlock[] = note.blocks.map((b, i) => ({ id: b.id, position: i, text: b.text, kind: "plain", depth: 0 }));
      const dna = computeDna(seed.key, blocks.map((b) => ({ id: b.id, text: b.text })), ownTexts(), now);
      const source: Source = {
        id: seed.key,
        note_id: note.id,
        title: seed.title,
        author: seed.author,
        kind: seed.kind,
        url: seed.url ?? null,
        year: seed.year,
        hash: hashHex(body, 16),
        added_at: addedAt,
        updated_at: addedAt + HOUR,
        chunks: dna.stats.sentences,
        words: dna.stats.words,
        reading_state: seed.state,
        progress: seed.progress,
        shelf_id: seed.shelf,
        admitted_by: seed.admittedBy ?? null,
        cut_reason: null,
        tags: seed.tags,
        path: note.path,
        coverage: 0,
      };
      records.set(source.id, { source, blocks, dna });
      annotations.set(source.id, []);
      if (seed.transcript?.length) {
        transcripts.set(source.id, {
          source_id: source.id,
          segments: seed.transcript.map((t) => ({ start_ms: t.startMs, end_ms: t.endMs, text: t.text })),
        });
      }
    }
    // A couple of seeded annotations so the reader and quote-to-note flow has texture.
    const specRec = records.get("src_0002");
    if (specRec) {
      const b0 = specRec.blocks[0];
      const quote = "A specification is a claim about the future written in the present tense.";
      const start = b0.text.indexOf(quote);
      if (start >= 0) {
        const t = now - 5 * DAY;
        annotations.get("src_0002")!.push(
          { id: "ann_0001", source_id: "src_0002", block_id: b0.id, start, end: start + quote.length, quote, kind: "highlight", note: null, color: "amber", created_at: t, updated_at: t },
          {
            id: "ann_0002",
            source_id: "src_0002",
            block_id: b0.id,
            start: start + quote.length + 1,
            end: b0.text.length,
            quote: b0.text.slice(start + quote.length + 1),
            kind: "note",
            note: "This is the same claim as the opening of [[spec.ma]]. Keep the wording.",
            color: null,
            created_at: t + HOUR,
            updated_at: t + HOUR,
          },
        );
      }
    }
    const treeRec = records.get("src_0004");
    if (treeRec) {
      const b1 = treeRec.blocks[1];
      const phrase = "rooted above and branches below";
      const start = b1.text.indexOf(phrase);
      if (start >= 0) {
        const t = now - 2 * DAY;
        annotations.get("src_0004")!.push({
          id: "ann_0003",
          source_id: "src_0004",
          block_id: b1.id,
          start,
          end: start + phrase.length,
          quote: phrase,
          kind: "highlight",
          note: null,
          color: "violet",
          created_at: t,
          updated_at: t,
        });
      }
    }
  }

  function findRecord(id: string): SourceRecord {
    ensureSeeded();
    const rec = records.get(id);
    if (!rec) throw new Error(`source not found: ${id}`);
    return rec;
  }

  function detailOf(rec: SourceRecord): SourceDetail {
    // W52 — demo mirror of an EPUB spine: a book with several blocks gets a
    // chapter strip (even thirds of the text) so the reader shows chapters.
    const spine: SpineChapter[] | undefined =
      rec.source.kind === "book" && rec.blocks.length >= 3
        ? Array.from({ length: Math.min(4, rec.blocks.length) }, (_, i) => ({
            index: i,
            href: `ch${String(i + 1).padStart(2, "0")}.xhtml`,
            title: `Chapter ${i + 1}`,
            idref: `c${i + 1}`,
          }))
        : undefined;
    return {
      source: { ...rec.source },
      blocks: rec.blocks.map((b) => ({ ...b })),
      annotations: (annotations.get(rec.source.id) ?? []).slice(),
      dna: rec.dna,
      shelves: shelves.slice(),
      ...(spine ? { spine } : {}),
    };
  }

  function createSourceInternal(input: NewSource): SourceDetail {
    ensureSeeded();
    const title = input.title.trim();
    const text = input.text.trim();
    if (!title) throw new Error("a source needs a title");
    if (!text) throw new Error("a source needs some text");
    const now = ctx.now();
    const kind: SourceKind = input.kind ?? "other";
    const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
    const summary = ctx.createNote({
      title,
      body: text,
      note_type: "source",
      tags: ["source", kind, ...tags],
      folder: "sources",
    });
    const note = ctx.findNote(summary.id);
    const blocks: SourceBlock[] = note.blocks.map((b, i) => ({ id: b.id, position: i, text: b.text, kind: "plain", depth: 0 }));
    const id = ctx.nextId("src");
    const dna = computeDna(id, blocks.map((b) => ({ id: b.id, text: b.text })), ownTexts(), now);
    const state: ReadingState = input.reading_state ?? "unread";
    const source: Source = {
      id,
      note_id: note.id,
      title,
      author: input.author?.trim() || null,
      kind,
      url: input.url?.trim() || null,
      year: input.year ?? null,
      hash: hashHex(text, 16),
      added_at: now,
      updated_at: now,
      chunks: dna.stats.sentences,
      words: dna.stats.words,
      reading_state: state,
      progress: state === "finished" ? 1 : 0,
      shelf_id: input.shelf_id ?? null,
      admitted_by: input.admitted_by ?? null,
      cut_reason: null,
      tags,
      path: note.path,
      coverage: 0,
    };
    const rec: SourceRecord = { source, blocks, dna };
    records.set(id, rec);
    annotations.set(id, []);
    return detailOf(rec);
  }

  function stripHtml(html: string): string {
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<\/(p|div|h[1-6]|li|section|article|blockquote|tr)>/gi, "\n\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function decodeBase64Text(data: string): string {
    const clean = data.includes(",") ? data.slice(data.indexOf(",") + 1) : data;
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  // ----- lexicon build ------------------------------------------------------

  function buildLexicon(now: number): LexBuild {
    ensureSeeded();
    const notes = ctx.notes();
    const ownNorms = new Map<string, number>();
    const ownNormNotes = new Map<string, Set<string>>();
    const sourceNorms = new Map<string, number>();
    const vocab = new Set<string>();
    const noteNorms = new Map<string, Map<string, number>>();
    const noteBlockNorms = new Map<string, Map<string, Set<string>>>();
    const noteTexts = new Map<string, Map<string, string>>();
    const sourceCandsByNote = new Map<string, string[]>();

    for (const note of notes) {
      const norms = new Map<string, number>();
      const blockNorms = new Map<string, Set<string>>();
      const texts = new Map<string, string>();
      for (const block of note.blocks) {
        texts.set(block.id, block.text);
        const set = new Set<string>();
        for (const raw of tokenize(block.text)) {
          const w = cleanSurface(raw);
          if (!w) continue;
          norms.set(w, (norms.get(w) ?? 0) + 1);
          set.add(w);
          vocab.add(w);
        }
        blockNorms.set(block.id, set);
      }
      noteNorms.set(note.id, norms);
      noteBlockNorms.set(note.id, blockNorms);
      noteTexts.set(note.id, texts);
    }

    for (const note of notes) {
      const norms = noteNorms.get(note.id)!;
      const kind = noteKindOf(note);
      if (kind === "source") {
        const rec = [...records.values()].find((r) => r.source.note_id === note.id);
        const phraseWords = new Set<string>();
        if (rec) for (const kp of rec.dna.key_phrases) for (const w of kp.words) phraseWords.add(w.toLowerCase());
        const cands = sourceCandidates(norms, phraseWords);
        sourceCandsByNote.set(note.id, cands);
        for (const [n, c] of norms) sourceNorms.set(n, (sourceNorms.get(n) ?? 0) + c);
      } else if (kind === "literature") {
        // Literature notes feed the lexicon as source encounters, never as own usage.
        for (const [n, c] of norms) sourceNorms.set(n, (sourceNorms.get(n) ?? 0) + c);
      } else if (kind === "own") {
        for (const [n, c] of norms) {
          ownNorms.set(n, (ownNorms.get(n) ?? 0) + c);
          const set = ownNormNotes.get(n) ?? new Set<string>();
          set.add(note.id);
          ownNormNotes.set(n, set);
        }
      }
    }

    // Every content word in the vault is auto-discovered; manual/looked-up words stay too.
    const candidateSurfaces = new Set<string>();
    for (const w of ownNorms.keys()) candidateSurfaces.add(w);
    for (const w of sourceNorms.keys()) candidateSurfaces.add(w);

    const surfaceCounts = new Map<string, number>();
    for (const [n, c] of ownNorms) surfaceCounts.set(n, (surfaceCounts.get(n) ?? 0) + c);
    for (const [n, c] of sourceNorms) surfaceCounts.set(n, (surfaceCounts.get(n) ?? 0) + c);

    const lemmaSurfaces = new Map<string, string[]>();
    for (const surface of candidateSurfaces) {
      if (isStopword(surface) || surface.length < 3 || !/^[a-z]+$/.test(surface)) continue;
      const lemma = lemmaOf(surface, vocab);
      const list = lemmaSurfaces.get(lemma) ?? [];
      list.push(surface);
      lemmaSurfaces.set(lemma, list);
    }

    // Words added manually or looked up that aren't in the vault text.
    for (const w of lexState.values()) {
      if (!w.addedManually && !w.lookedUp) continue;
      const lemma = lemmaOf(w.lemma ?? "");
      if (lemma && !lemmaSurfaces.has(lemma)) lemmaSurfaces.set(lemma, [lemma]);
    }

    const words: LexWordInternal[] = [];
    const wordIdByLemma = new Map<string, string>();
    for (const [lemma, rawSurfaces] of lemmaSurfaces) {
      const surfaces = [...new Set(rawSurfaces)].sort();
      const id = `wrd_${hashHex(lemma, 12)}`;
      const observedForms = surfaces.map((f) => ({ form: f, count: surfaceCounts.get(f) ?? 0 }));
      const forms: WordForm[] = observedForms.map((f) => ({ form: f.form, pos: inferPos(f.form), count: f.count, observed: true }));
      const seenForms = new Set(forms.map((f) => f.form));
      for (const infl of inflectionsOf(lemma)) {
        if (!seenForms.has(infl) && !isStopword(infl)) {
          forms.push({ form: infl, pos: inferPos(infl), count: 0, observed: false });
          seenForms.add(infl);
        }
      }
      const formNames = forms.map((f) => f.form);
      let useCount = 0;
      let sourceCount = 0;
      const useNoteIds = new Set<string>();
      const useBlockKeys = new Set<string>();
      let firstSeen = Number.MAX_SAFE_INTEGER;
      let lastUsed: number | null = null;
      for (const form of formNames) {
        useCount += ownNorms.get(form) ?? 0;
        sourceCount += sourceNorms.get(form) ?? 0;
        for (const nid of ownNormNotes.get(form) ?? []) {
          useNoteIds.add(nid);
          const info = notes.find((n) => n.id === nid);
          if (info) {
            firstSeen = Math.min(firstSeen, info.created_ms);
            lastUsed = lastUsed === null ? info.updated_ms : Math.max(lastUsed, info.updated_ms);
          }
        }
      }
      for (const note of notes) {
        const kind = noteKindOf(note);
        if (kind !== "own" && kind !== "source" && kind !== "literature") continue;
        const bn = noteBlockNorms.get(note.id)!;
        for (const [blockId, set] of bn) {
          let hit = false;
          for (const f of formNames) {
            if (set.has(f)) {
              hit = true;
              break;
            }
          }
          if (!hit) continue;
          if (kind === "own") useBlockKeys.add(`${note.id}|${blockId}`);
          firstSeen = Math.min(firstSeen, note.created_ms);
        }
      }
      if (firstSeen === Number.MAX_SAFE_INTEGER) firstSeen = now;

      const st = lexState.get(lemma);
      const lookedUp = st?.lookedUp ?? false;
      const recalled = st?.recalled ?? false;
      const addedManually = st?.addedManually ?? false;
      const ignored = st?.ignored ?? false;
      const gloss = st?.gloss ?? null;
      const useBlocks = useBlockKeys.size;
      const mastery = deriveMastery(useCount, useBlocks, lookedUp, recalled);
      const review: ReviewState = st ? { ...st.review } : defaultReview();
      if (review.last_reviewed_at === null && review.reps === 0) {
        const needsReview = (sourceCount > 0 || addedManually) && mastery !== "owned";
        review.enabled = needsReview;
        if (needsReview && review.due_at === 0) review.due_at = Math.min(firstSeen, now);
        if (!needsReview) review.enabled = false;
      } else if (mastery === "owned") {
        review.enabled = false;
      }
      if (review.ease <= 0) review.ease = 2.5;
      const root = familyRoot(lemma);
      const internal: LexWordInternal = {
        id,
        lemma,
        familyId: `fam_${hashHex(root, 10)}`,
        familyRoot: root,
        gloss,
        forms,
        mastery,
        band: bandFor(lemma, formNames),
        useCount,
        sourceCount,
        useNotes: useNoteIds.size,
        useBlocks,
        firstSeenAt: firstSeen,
        lastUsedAt: lastUsed,
        lookedUp,
        recalled,
        addedManually,
        ignored,
        review,
      };
      words.push(internal);
      wordIdByLemma.set(lemma, id);
    }

    // Families.
    const byRoot = new Map<string, string[]>();
    for (const w of words) {
      const list = byRoot.get(w.familyRoot) ?? [];
      list.push(w.id);
      byRoot.set(w.familyRoot, list);
    }
    const byId = new Map(words.map((w) => [w.id, w]));
    const families: FamilyView[] = [];
    for (const [root, ids] of byRoot) {
      const sorted = [...new Set(ids)].sort((a, b) => {
        const wa = byId.get(a)!;
        const wb = byId.get(b)!;
        return wa.lemma.localeCompare(wb.lemma);
      });
      families.push({
        id: `fam_${hashHex(root, 10)}`,
        root,
        members: sorted.map((id) => byId.get(id)!.lemma),
        member_ids: sorted,
        size: sorted.length,
      });
    }
    families.sort((a, b) => b.size - a.size || a.root.localeCompare(b.root));

    // Encounters: auto source encounters + manual lookups.
    const encounters: Encounter[] = [];
    const seenEnc = new Set<string>();
    for (const note of notes) {
      if (noteKindOf(note) !== "source") continue;
      const rec = [...records.values()].find((r) => r.source.note_id === note.id);
      if (!rec) continue;
      const cands = sourceCandsByNote.get(note.id) ?? [];
      let added = 0;
      for (const surface of cands) {
        if (added >= 60) break;
        const lemma = lemmaOf(surface, vocab);
        const wid = wordIdByLemma.get(lemma);
        if (!wid) continue;
        const key = `${wid}|source|${rec.source.id}`;
        if (seenEnc.has(key)) continue;
        const bn = noteBlockNorms.get(note.id)!;
        let blockId: string | null = null;
        for (const [bid, set] of bn) {
          if (set.has(surface)) {
            blockId = bid;
            break;
          }
        }
        const text = blockId ? noteTexts.get(note.id)?.get(blockId) ?? surface : surface;
        encounters.push({
          id: `enc_${hashHex(key, 10)}`,
          word_id: wid,
          ref_kind: "source",
          ref_id: rec.source.id,
          snippet: snippetAround(text, surface),
          at: note.updated_ms,
        });
        seenEnc.add(key);
        added++;
      }
    }
    for (const st of lexState.values()) {
      for (const e of st.encounters ?? []) encounters.push(e);
    }
    return { words, families, encounters };
  }

  // State is keyed by lemma so lookup, add, gloss and review all agree.
  const stateOf = (lemma: string): LexState => {
    let st = lexState.get(lemma);
    if (!st) {
      st = { lemma, gloss: null, lookedUp: false, recalled: false, addedManually: false, review: defaultReview() };
      lexState.set(lemma, st);
    }
    st.lemma = lemma;
    return st;
  };

  function summaryOf(w: LexWordInternal, now: number): WordSummary {
    const due = w.review.enabled && w.mastery !== "owned" && w.review.due_at <= now;
    const etymology = etymologyOf(w.lemma);
    return {
      id: w.id,
      lemma: w.lemma,
      family_id: w.familyId,
      family_root: w.familyRoot,
      gloss: w.gloss,
      mastery: w.mastery,
      mastery_index: MASTERY_INDEX[w.mastery],
      band: w.band,
      use_count: w.useCount,
      source_count: w.sourceCount,
      use_notes: w.useNotes,
      use_blocks: w.useBlocks,
      forms: w.forms,
      due,
      due_at: w.review.due_at,
      review_enabled: w.review.enabled,
      looked_up: w.lookedUp,
      recalled: w.recalled,
      added_manually: w.addedManually,
      ignored: w.ignored,
      auto_discovered: !w.addedManually && !w.lookedUp,
      origin_hint: etymology?.hint ?? null,
      etymology_confidence: etymology?.confidence ?? null,
      first_seen_at: w.firstSeenAt,
      last_used_at: w.lastUsedAt,
    };
  }

  function blockSetsFor(lex: LexBuild): Map<string, { blocks: Set<string>; notes: Set<string> }> {
    const surfaceToId = new Map<string, string>();
    for (const w of lex.words) {
      if (w.ignored) continue;
      surfaceToId.set(w.lemma, w.id);
      for (const f of w.forms) if (!surfaceToId.has(f.form)) surfaceToId.set(f.form, w.id);
    }
    const out = new Map<string, { blocks: Set<string>; notes: Set<string> }>();
    for (const note of ctx.notes()) {
      for (const block of note.blocks) {
        for (const raw of tokenize(block.text)) {
          const norm = cleanSurface(raw);
          if (!norm) continue;
          const wid = surfaceToId.get(norm);
          if (!wid) continue;
          let entry = out.get(wid);
          if (!entry) {
            entry = { blocks: new Set(), notes: new Set() };
            out.set(wid, entry);
          }
          entry.blocks.add(`${note.id}|${block.id}`);
          entry.notes.add(note.id);
        }
      }
    }
    return out;
  }

  function relatedWords(
    targetId: string,
    sets: Map<string, { blocks: Set<string>; notes: Set<string> }>,
    summaries: Map<string, WordSummary>,
  ): { cooccurring: RelatedWord[]; nearest: RelatedWord[] } {
    const target = sets.get(targetId);
    if (!target) return { cooccurring: [], nearest: [] };
    const dfA = Math.max(1, target.blocks.size);
    const all: RelatedWord[] = [];
    for (const [wid, entry] of sets) {
      if (wid === targetId) continue;
      let sharedBlocks = 0;
      for (const b of entry.blocks) if (target.blocks.has(b)) sharedBlocks++;
      if (sharedBlocks === 0) continue;
      const summary = summaries.get(wid);
      if (!summary) continue;
      let sharedNotes = 0;
      for (const n of entry.notes) if (target.notes.has(n)) sharedNotes++;
      const dfB = Math.max(1, entry.blocks.size);
      all.push({ word: summary, shared_blocks: sharedBlocks, shared_notes: sharedNotes, score: sharedBlocks / Math.sqrt(dfA * dfB) });
    }
    const cooccurring = [...all]
      .sort((a, b) => b.shared_blocks - a.shared_blocks || b.shared_notes - a.shared_notes || b.score - a.score || a.word.lemma.localeCompare(b.word.lemma))
      .slice(0, 8);
    const nearest = [...all]
      .sort((a, b) => b.score - a.score || b.shared_blocks - a.shared_blocks || a.word.lemma.localeCompare(b.word.lemma))
      .slice(0, 8);
    return { cooccurring, nearest };
  }

  function linksFor(lex: LexBuild, w: LexWordInternal, etymology: Etymology | null, occurrences: WordOccurrence[]): WordLinks {
    const now = ctx.now();
    const visible = lex.words.filter((x) => !x.ignored);
    const summaries = new Map<string, WordSummary>();
    for (const x of visible) summaries.set(x.id, summaryOf(x, now));
    const rootKey = etymology?.root_key ?? null;
    let rootSiblings: WordSummary[] = [];
    if (rootKey) {
      rootSiblings = visible
        .filter((x) => x.id !== w.id && etymologyOf(x.lemma)?.root_key === rootKey)
        .map((x) => summaries.get(x.id)!)
        .sort((a, b) => b.source_count + b.use_count - (a.source_count + a.use_count) || a.lemma.localeCompare(b.lemma))
        .slice(0, 12);
    }
    const sets = blockSetsFor(lex);
    const { cooccurring, nearest } = relatedWords(w.id, sets, summaries);
    const notes = occurrences.filter((o) => o.note_kind === "own").slice(0, 12);
    return {
      root_key: rootKey,
      root_form: etymology?.root_form ?? null,
      root_meaning: etymology?.root_meaning ?? null,
      root_siblings: rootSiblings,
      cooccurring,
      nearest,
      notes,
    };
  }

  function cardOf(lex: LexBuild, w: LexWordInternal, now: number): WordCard {
    const family = lex.families.find((f) => f.id === w.familyId) ?? { id: w.familyId, root: w.familyRoot, members: [w.lemma], member_ids: [w.id], size: 1 };
    const memberIds = new Set(family.member_ids);
    const familyMembers = lex.words.filter((x) => memberIds.has(x.id)).map((x) => summaryOf(x, now));
    const forms = w.forms.map((f) => f.form);
    const occurrences: WordOccurrence[] = [];
    for (const note of ctx.notes()) {
      const kind = noteKindOf(note);
      for (const block of note.blocks) {
        const words = tokenize(block.text);
        let count = 0;
        for (const tok of words) if (forms.includes(tok)) count++;
        if (count > 0) {
          const surface = words.find((t) => forms.includes(t)) ?? w.lemma;
          occurrences.push({
            note_id: note.id,
            note_title: note.title,
            note_path: note.path,
            note_kind: kind,
            block_id: block.id,
            count,
            snippet: snippetAround(block.text, surface),
            at: note.updated_ms,
          });
        }
      }
    }
    const kindRank: Record<string, number> = { own: 0, literature: 1, source: 2 };
    occurrences.sort((a, b) => kindRank[a.note_kind] - kindRank[b.note_kind] || b.at - a.at);
    const encounters = lex.encounters.filter((e) => e.word_id === w.id).slice(0, 40);
    const etymology = etymologyOf(w.lemma);
    return {
      word: summaryOf(w, now),
      family,
      family_members: familyMembers,
      occurrences,
      encounters,
      review: { ...w.review },
      etymology,
      links: linksFor(lex, w, etymology, occurrences),
    };
  }

  function vocabularyGrowth(): GrowthPoint[] {
    ensureSeeded();
    const ownFirst = new Map<string, number>();
    const sourceFirst = new Map<string, number>();
    for (const note of ctx.notes()) {
      const kind = noteKindOf(note);
      if (kind === "literature") continue;
      const seen = new Set<string>();
      for (const block of note.blocks) {
        for (const raw of tokenize(block.text)) {
          const w = cleanSurface(raw);
          if (!w) continue;
          if (kind === "own" && w.length >= 3) seen.add(w);
          if (kind === "source" && w.length >= 4) seen.add(w);
        }
      }
      for (const w of seen) {
        if (kind === "own") ownFirst.set(w, Math.min(ownFirst.get(w) ?? Infinity, note.created_ms));
        else sourceFirst.set(w, Math.min(sourceFirst.get(w) ?? Infinity, note.created_ms));
      }
    }
    if (!ownFirst.size && !sourceFirst.size) return [];
    const buckets = new Map<string, { year: number; week: number; start: number; newWords: number; sourceWords: number }>();
    const add = (ms: number, isSource: boolean) => {
      const { year, week, start } = weekKey(ms);
      const key = `${year}-${week}`;
      let b = buckets.get(key);
      if (!b) {
        b = { year, week, start, newWords: 0, sourceWords: 0 };
        buckets.set(key, b);
      }
      if (isSource) b.sourceWords++;
      else b.newWords++;
    };
    for (const ms of ownFirst.values()) add(ms, false);
    for (const ms of sourceFirst.values()) add(ms, true);
    const sorted = [...buckets.values()].sort((a, b) => a.start - b.start);
    let total = 0;
    let sourceTotal = 0;
    const points: GrowthPoint[] = sorted.map((b) => {
      total += b.newWords;
      sourceTotal += b.sourceWords;
      return { week: weekLabel(b.year, b.week), start_ms: b.start, new_words: b.newWords, total_words: total, source_words: sourceTotal };
    });
    return points.length > 26 ? points.slice(points.length - 26) : points;
  }

  // ----- mirror -------------------------------------------------------------

  function mirrorFor(rec: SourceRecord): MirrorView {
    const dna = rec.dna;
    const blocks = ownBlocks();
    const own = blocks.filter((b) => noteKindOf(b.note) === "own" && !isQuoteText(b.block.text));
    const enc = blocks.filter((b) => noteKindOf(b.note) === "literature" || (noteKindOf(b.note) === "own" && isQuoteText(b.block.text)));

    interface Spec {
      term: string;
      kind: "phrase" | "word";
      words: string[];
      sourceCount: number;
    }
    const specs: Spec[] = [];
    const seenTerms = new Set<string>();
    for (const kp of dna.key_phrases) {
      const key = kp.term.toLowerCase();
      if (seenTerms.has(key)) continue;
      seenTerms.add(key);
      specs.push({ term: kp.term, kind: "phrase", words: kp.words, sourceCount: kp.count });
    }
    for (const rw of dna.fingerprint.rare_words) {
      const term = rw.word.toLowerCase();
      if (seenTerms.has(term) || isStopword(term)) continue;
      seenTerms.add(term);
      specs.push({ term, kind: "word", words: [term], sourceCount: rw.count });
    }

    const terms: MirrorTerm[] = specs.map((spec) => {
      let ownCount = 0;
      const ownMatches: Array<{ b: (typeof own)[number]; count: number }> = [];
      for (const b of own) {
        const c = countSubsequence(b.words, spec.words);
        if (c > 0) {
          ownCount += c;
          ownMatches.push({ b, count: c });
        }
      }
      ownMatches.sort((a, b) => a.b.note.created_ms - b.b.note.created_ms || a.b.note.id.localeCompare(b.b.note.id) || a.b.block.id.localeCompare(b.b.block.id));
      let encCount = 0;
      const encMatches: Array<(typeof enc)[number]> = [];
      for (const b of enc) {
        const c = countSubsequence(b.words, spec.words);
        if (c > 0) {
          encCount += c;
          encMatches.push(b);
        }
      }
      const status: MirrorTerm["status"] = ownCount > 0 ? "metabolised" : encCount > 0 ? "encountered" : "unmetabolised";
      const contexts: MirrorContext[] = [];
      for (const { b } of ownMatches.slice(0, 3)) {
        contexts.push({ note_id: b.note.id, note_title: b.note.title, block_id: b.block.id, snippet: snippetAround(b.block.text, spec.term), kind: "own" });
      }
      for (const b of encMatches.slice(0, 2)) {
        const kind = noteKindOf(b.note) === "literature" ? "literature" : "quote";
        contexts.push({ note_id: b.note.id, note_title: b.note.title, block_id: b.block.id, snippet: snippetAround(b.block.text, spec.term), kind });
      }
      const first = ownMatches[0]?.b;
      return {
        term: spec.term,
        kind: spec.kind,
        status,
        source_count: spec.sourceCount,
        own_count: ownCount,
        encountered_count: encCount,
        words: spec.words,
        first_own_note_id: first?.note.id ?? null,
        first_own_note_title: first?.note.title ?? null,
        first_own_block_id: first?.block.id ?? null,
        first_own_at: first?.note.created_ms ?? null,
        contexts,
      };
    });

    const phraseTerms = terms.filter((t) => t.kind === "phrase");
    const wordTerms = terms.filter((t) => t.kind === "word");
    const phraseMet = phraseTerms.filter((t) => t.status === "metabolised").length;
    const wordMet = wordTerms.filter((t) => t.status === "metabolised").length;
    const coverage = phraseTerms.length ? phraseMet / phraseTerms.length : 0;
    const wordCoverage = wordTerms.length ? wordMet / wordTerms.length : 0;
    const overall = terms.length ? terms.filter((t) => t.status === "metabolised").length / terms.length : 0;

    const sections: MirrorSection[] = dna.sections.map((sec) => {
      const set = new Set(sec.paragraphs);
      let total = 0;
      let met = 0;
      dna.key_phrases.forEach((kp, i) => {
        if (kp.positions.some((p) => set.has(p.paragraph))) {
          total++;
          if (terms[i]?.status === "metabolised") met++;
        }
      });
      return { section: sec.name, phrase_total: total, phrase_metabolised: met, coverage: total ? met / total : 0 };
    });

    const nudge = terms
      .filter((t) => t.status === "unmetabolised")
      .sort((a, b) => (a.kind === "phrase" ? 0 : 1) - (b.kind === "phrase" ? 0 : 1) || b.source_count - a.source_count || a.term.localeCompare(b.term))
      .slice(0, 8);

    rec.source.coverage = round(coverage, 2);
    return {
      source_id: rec.source.id,
      source_title: rec.source.title,
      coverage,
      word_coverage: wordCoverage,
      overall_coverage: overall,
      phrase_total: phraseTerms.length,
      phrase_metabolised: phraseMet,
      word_total: wordTerms.length,
      word_metabolised: wordMet,
      terms,
      sections,
      nudge,
      vocabulary_growth: vocabularyGrowth(),
    };
  }

  // ----- capture ------------------------------------------------------------

  function findCapture(id: string): CaptureSheet {
    const cap = captures.find((c) => c.id === id);
    if (!cap) throw new Error(`capture not found: ${id}`);
    return cap;
  }

  function recomputeCaptureConfidence(cap: CaptureSheet) {
    const blocks = cap.parsed?.blocks ?? [];
    const low = blocks.filter((b) => b.low_confidence || b.facsimile).length;
    const avg = blocks.length ? blocks.reduce((a, b) => a + b.confidence, 0) / blocks.length : 0;
    cap.confidence = round(avg, 1);
    if (cap.parsed) {
      cap.parsed.confidence = cap.confidence;
      cap.parsed.low_confidence_blocks = low;
    }
    cap.facsimile = low > 0;
  }

  // ----- public methods -----------------------------------------------------

  const api: LibraryMethods = {
    async libraryOverview(): Promise<LibraryView> {
      ensureSeeded();
      for (const rec of records.values()) mirrorFor(rec);
      const sources = [...records.values()].map((r) => ({ ...r.source })).sort((a, b) => b.added_at - a.added_at);
      const counts: LibraryView["counts"] = { total: sources.length, unread: 0, reading: 0, finished: 0, abandoned: 0, by_kind: {} };
      for (const s of sources) {
        counts[s.reading_state]++;
        counts.by_kind[s.kind] = (counts.by_kind[s.kind] ?? 0) + 1;
      }
      return { sources, shelves: shelves.slice(), counts };
    },

    async sourceCreate(input: NewSource): Promise<SourceDetail> {
      return createSourceInternal(input);
    },

    async sourceImportFile(input: ImportSourceInput): Promise<SourceDetail> {
      const name = input.filename || "source.txt";
      const ext = name.toLowerCase().split(".").pop() ?? "";
      const baseTitle = name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Untitled source";
      let text = input.text ?? "";
      let title = input.title?.trim() || baseTitle;
      let kind: SourceKind = input.kind ?? "other";
      if (!text) {
        if (!input.data_base64) throw new Error("the file was empty");
        if (ext === "pdf" || ext === "epub") {
          throw new Error(`Importing ${ext.toUpperCase()} files runs in the desktop app (it uses pdftotext locally). Paste the text here in the browser demo.`);
        }
        if (ext === "html" || ext === "htm") {
          text = stripHtml(decodeBase64Text(input.data_base64));
          if (!input.kind) kind = "url";
        } else {
          text = decodeBase64Text(input.data_base64);
          if (!input.kind && ext === "md") kind = "article";
        }
      } else if (ext === "html" || ext === "htm") {
        text = stripHtml(text);
      }
      if (!input.title) {
        const heading = /^#\s+(.+)$/m.exec(text);
        if (heading) {
          title = heading[1].trim();
          text = text.replace(/^#\s+.+\n?/, "").trim();
        }
      }
      if (!text.trim()) throw new Error("no text could be extracted from that file");
      return createSourceInternal({
        title,
        author: input.author ?? null,
        kind,
        url: input.url ?? null,
        year: input.year ?? null,
        text,
        shelf_id: input.shelf_id ?? null,
        tags: input.tags ?? [],
        admitted_by: input.admitted_by ?? null,
      });
    },

    async sourceGet(id: string): Promise<SourceDetail> {
      return detailOf(findRecord(id));
    },

    async sourceUpdate(id: string, patch: SourcePatch): Promise<SourceDetail> {
      const rec = findRecord(id);
      const s = rec.source;
      if (patch.title !== undefined && patch.title !== null) {
        const title = patch.title.trim();
        if (title) {
          s.title = title;
          const note = ctx.notes().find((n) => n.id === s.note_id);
          if (note) note.title = title;
        }
      }
      if (patch.author !== undefined) s.author = patch.author?.trim() || null;
      if (patch.kind !== undefined && patch.kind !== null) s.kind = patch.kind;
      if (patch.url !== undefined) s.url = patch.url?.trim() || null;
      if (patch.year !== undefined) s.year = patch.year;
      if (patch.clear_shelf) s.shelf_id = null;
      else if (patch.shelf_id !== undefined) s.shelf_id = patch.shelf_id;
      if (patch.reading_state !== undefined && patch.reading_state !== null) {
        s.reading_state = patch.reading_state;
        if (s.reading_state === "finished") s.progress = 1;
        if (s.reading_state === "unread") s.progress = 0;
      }
      if (patch.progress !== undefined && patch.progress !== null) s.progress = Math.max(0, Math.min(1, patch.progress));
      if (patch.tags !== undefined && patch.tags !== null) s.tags = patch.tags.map((t) => t.trim()).filter(Boolean);
      if (patch.cut_reason !== undefined) s.cut_reason = patch.cut_reason;
      s.updated_at = ctx.now();
      return detailOf(rec);
    },

    async sourceSetReading(input: SourceReadingInput): Promise<SourceDetail> {
      const rec = findRecord(input.id);
      if (input.reading_state) {
        rec.source.reading_state = input.reading_state;
        if (input.reading_state === "finished") rec.source.progress = 1;
        if (input.reading_state === "unread") rec.source.progress = 0;
      }
      if (input.progress !== undefined && input.progress !== null) {
        rec.source.progress = Math.max(0, Math.min(1, input.progress));
      }
      rec.source.updated_at = ctx.now();
      return detailOf(rec);
    },

    async sourceDelete(id: string): Promise<boolean> {
      ensureSeeded();
      const rec = records.get(id);
      if (!rec) return false;
      records.delete(id);
      annotations.delete(id);
      ctx.removeNote(rec.source.note_id);
      return true;
    },

    async sourceAnnotate(input: NewAnnotation): Promise<Annotation> {
      const rec = findRecord(input.source_id);
      const block = rec.blocks.find((b) => b.id === input.block_id);
      if (!block) throw new Error("block not found");
      if (input.start >= input.end || input.end > block.text.length) throw new Error("annotation range is outside the block");
      const quote = input.quote?.trim() || block.text.slice(input.start, input.end);
      const kind = input.kind === "note" ? "note" : "highlight";
      const note = input.note?.trim() || null;
      if (kind === "note" && !note) throw new Error("a note annotation needs a note");
      const now = ctx.now();
      const ann: Annotation = {
        id: ctx.nextId("ann"),
        source_id: rec.source.id,
        block_id: input.block_id,
        start: input.start,
        end: input.end,
        quote,
        kind,
        note,
        color: input.color?.trim() || null,
        created_at: now,
        updated_at: now,
        schema: 2,
        relation: input.relation ?? null,
        target_block_id: input.target_block_id ?? null,
        locator: input.locator ?? null,
        parent_id: input.parent_id ?? null,
        resolved: false,
      };
      const list = annotations.get(rec.source.id) ?? [];
      list.push(ann);
      annotations.set(rec.source.id, list);
      return ann;
    },

    async sourceUpdateAnnotation(input: UpdateAnnotationInput): Promise<Annotation> {
      const list = annotations.get(input.source_id) ?? [];
      const ann = list.find((a) => a.id === input.annotation_id);
      if (!ann) throw new Error("annotation not found");
      if (input.note !== undefined) {
        const n = input.note?.trim() ?? "";
        ann.note = n || null;
        if (ann.note) ann.kind = "note";
      }
      if (input.color !== undefined) ann.color = input.color?.trim() || null;
      if (input.relation !== undefined) ann.relation = input.relation;
      if (input.target_block_id !== undefined) ann.target_block_id = input.target_block_id?.trim() || null;
      if (input.locator !== undefined) ann.locator = input.locator;
      if (input.resolved !== undefined && input.resolved !== null) ann.resolved = input.resolved;
      ann.schema = 2;
      ann.updated_at = ctx.now();
      return ann;
    },

    async sourceResolveAnnotation(input) {
      const list = annotations.get(input.source_id) ?? [];
      const ann = list.find((a) => a.id === input.annotation_id);
      if (!ann) throw new Error("annotation not found");
      ann.resolved = input.resolved;
      ann.schema = 2;
      ann.updated_at = ctx.now();
      return ann;
    },

    async sourceDeleteAnnotation(input: AnnotationRef): Promise<boolean> {
      const list = annotations.get(input.source_id) ?? [];
      const removeIds = new Set<string>([input.annotation_id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const a of list) {
          if (a.parent_id && removeIds.has(a.parent_id) && !removeIds.has(a.id)) {
            removeIds.add(a.id);
            grew = true;
          }
        }
      }
      const next = list.filter((a) => !removeIds.has(a.id));
      annotations.set(input.source_id, next);
      return next.length !== list.length;
    },

    async sourcePdfLayout(id: string): Promise<PdfPageLayout[]> {
      return layoutFor(findRecord(id));
    },

    async sourceImage(id: string): Promise<PageImage | null> {
      const rec = findRecord(id);
      if (rec.source.kind !== "paper") return null;
      // W52 — demo plate: the real app serves the stored image bytes; here a
      // drawn figure stands in so the plate surface is verifiable headless.
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><rect width="640" height="400" fill="#f3eee2"/><g stroke="#1a1712" fill="none" stroke-width="2"><circle cx="320" cy="220" r="120"/><circle cx="320" cy="220" r="70"/><path d="M40 220 H600"/><path d="M320 40 V360"/></g><text x="320" y="380" text-anchor="middle" font-family="Georgia, serif" font-size="16" fill="#1a1712">FIGURE 3 — a wave crossing the medium</text></svg>`;
      const bytes = new TextEncoder().encode(svg);
      let bin = "";
      for (const b of bytes) bin += String.fromCharCode(b);
      return { mime: "image/svg+xml", data_base64: btoa(bin) };
    },

    async sourcePdfRects() {
      return [];
    },

    async sourceTranscript(id: string) {
      if (id) findRecord(id);
      // W64 — a seeded transcript (a video's timed passages) wins.
      const t = id ? transcripts.get(id) : undefined;
      if (t) return { source_id: t.source_id, segments: t.segments.map((s) => ({ ...s })) };
      // W52 — otherwise an audio source reads as an aligned transcript: one
      // timed segment per sentence-block (8 s per segment, monotonic).
      if (!id) return null;
      const rec = findRecord(id);
      if (rec.source.kind !== "lecture") return null;
      const segs = rec.blocks.map((b, i) => ({
        start_ms: i * 8000,
        end_ms: i * 8000 + Math.max(2000, Math.min(7000, b.text.length * 60)),
        text: b.text,
      }));
      return { source_id: id, segments: segs };
    },

    async sourceSaveTranscript(input) {
      findRecord(input.source_id);
      const next: Transcript = {
        source_id: input.source_id,
        segments: input.segments.map((s) => ({ start_ms: s.start_ms, end_ms: s.end_ms, text: s.text })),
      };
      transcripts.set(input.source_id, next);
      return { source_id: next.source_id, segments: next.segments.map((s) => ({ ...s })) };
    },

    async quoteMatch(text: string, minWords?: number): Promise<QuoteMatch | null> {
      ensureSeeded();
      const need = Math.max(3, Math.min(64, minWords ?? 8));
      const qtoks = matchTokens(text).map((t) => t.lc);
      if (qtoks.length < need) return null;
      let best: { words: number; rec: SourceRecord; blockId: string; passage: string; cs: number; ce: number; startMs: number | null; endMs: number | null } | null = null;
      const scan = (
        rec: SourceRecord,
        blockId: string,
        docText: string,
        startMs: number | null,
        endMs: number | null,
      ) => {
        const toks = matchTokens(docText);
        if (toks.length < need) return;
        const grams = new Map<string, number[]>();
        for (let i = 0; i + need <= toks.length; i++) {
          const key = qtoksKey(toks, i, need);
          const list = grams.get(key) ?? [];
          list.push(i);
          grams.set(key, list);
        }
        for (let qi = 0; qi + need <= qtoks.length; qi++) {
          const key = qtoksKey(qtoks.map((lc) => ({ lc })), qi, need);
          const positions = grams.get(key);
          if (!positions) continue;
          for (const dp of positions) {
            let ql = qi;
            let dl = dp;
            let qr = qi + need;
            let dr = dp + need;
            while (ql > 0 && dl > 0 && qtoks[ql - 1] === toks[dl - 1].lc) { ql--; dl--; }
            while (qr < qtoks.length && dr < toks.length && qtoks[qr] === toks[dr].lc) { qr++; dr++; }
            const words = dr - dl;
            if (!best || words > best.words) {
              best = {
                words,
                rec,
                blockId,
                passage: docText.slice(toks[dl].start, toks[dr - 1].end),
                cs: toks[dl].start,
                ce: toks[dr - 1].end,
                startMs,
                endMs,
              };
            }
          }
        }
      };
      for (const rec of records.values()) {
        for (const b of rec.blocks) scan(rec, b.id, b.text, null, null);
        const tr = transcripts.get(rec.source.id);
        if (tr) {
          tr.segments.forEach((seg, i) => scan(rec, `transcript:${i}`, seg.text, seg.start_ms, seg.end_ms));
        }
      }
      if (!best) return null;
      const b = best as { words: number; rec: SourceRecord; blockId: string; passage: string; cs: number; ce: number; startMs: number | null; endMs: number | null };
      if (b.words < need) return null;
      const mmss = (ms: number) => {
        const total = Math.floor(ms / 1000);
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
      };
      const page = b.startMs == null ? pageOfPassage(b.rec, b.passage) : null;
      const label = b.startMs != null ? mmss(b.startMs) : page ? `p. ${page}` : "";
      return {
        source_id: b.rec.source.id,
        source_title: b.rec.source.title,
        source_author: b.rec.source.author ?? null,
        source_kind: b.rec.source.kind,
        block_id: b.blockId,
        matched_words: b.words,
        passage: b.passage,
        char_start: b.cs,
        char_end: b.ce,
        start_ms: b.startMs,
        end_ms: b.endMs,
        page,
        locator_label: label,
      };
    },

    async sourceQuoteToNote(input: QuoteToNoteInput): Promise<NoteSummary> {
      const rec = findRecord(input.source_id);
      const block = rec.blocks.find((b) => b.id === input.block_id);
      if (!block) throw new Error("block not found");
      if (input.start >= input.end || input.end > block.text.length) throw new Error("quote range is outside the block");
      const quote = collapse(block.text.slice(input.start, input.end));
      if (!quote) throw new Error("quote is empty");
      const words = quote.split(/\s+/).slice(0, 6).join(" ").replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
      const title = words || `Quote — ${rec.source.title}`;
      const attribution = `— [[${rec.source.title}]]`;
      const bodyParts = [quote, attribution];
      if (input.note?.trim()) bodyParts.push(input.note.trim());
      const note = ctx.createNote({ title, body: bodyParts.join("\n\n"), note_type: "literature", tags: ["literature", "quote"], folder: null, source_refs: [{ source_id: rec.source.id }] });
      const list = annotations.get(rec.source.id) ?? [];
      const marker = `Quoted in [[${note.title}]]`;
      const dup = list.some((a) => a.block_id === input.block_id && a.start === input.start && a.end === input.end && a.note === marker);
      if (!dup) {
        const now = ctx.now();
        list.push({
          id: ctx.nextId("ann"),
          source_id: rec.source.id,
          block_id: input.block_id,
          start: input.start,
          end: input.end,
          quote,
          kind: "note",
          note: marker,
          color: null,
          created_at: now,
          updated_at: now,
          schema: 2,
          relation: input.relation ?? null,
          target_block_id: null,
          locator: input.locator ?? null,
          parent_id: null,
          resolved: false,
        });
        annotations.set(rec.source.id, list);
      }
      return note;
    },

    async sourceMirror(id: string): Promise<MirrorView> {
      return mirrorFor(findRecord(id));
    },

    async sourceDna(id: string): Promise<SourceDNA> {
      return findRecord(id).dna;
    },

    async sourceRebuildDna(id: string): Promise<SourceDetail> {
      const rec = findRecord(id);
      rec.dna = computeDna(rec.source.id, rec.blocks.map((b) => ({ id: b.id, text: b.text })), ownTexts(), ctx.now());
      rec.source.chunks = rec.dna.stats.sentences;
      rec.source.words = rec.dna.stats.words;
      return detailOf(rec);
    },

    async shelfCreate(name: string): Promise<Shelf> {
      ensureSeeded();
      const clean = name.trim();
      if (!clean) throw new Error("a shelf needs a name");
      const shelf: Shelf = { id: ctx.nextId("shl"), name: clean, created_at: ctx.now() };
      shelves.push(shelf);
      return shelf;
    },

    async shelfDelete(id: string): Promise<boolean> {
      ensureSeeded();
      const before = shelves.length;
      shelves = shelves.filter((s) => s.id !== id);
      for (const rec of records.values()) {
        if (rec.source.shelf_id === id) rec.source.shelf_id = null;
      }
      return shelves.length !== before;
    },

    async vocabularyGrowth(): Promise<GrowthPoint[]> {
      return vocabularyGrowth();
    },

    async lexiconOverview(): Promise<LexiconOverview> {
      const now = ctx.now();
      const lex = buildLexicon(now);
      const words = lex.words
        .filter((w) => !w.ignored)
        .map((w) => summaryOf(w, now))
        .sort(
          (a, b) =>
            bandIndex(b.band) - bandIndex(a.band) ||
            b.source_count + b.use_count - (a.source_count + a.use_count) ||
            a.lemma.localeCompare(b.lemma),
        );
      const visibleIds = new Set(words.map((w) => w.id));
      const families: FamilyView[] = lex.families
        .map((f) => {
          const memberIds = f.member_ids.filter((id) => visibleIds.has(id));
          const members = f.members.filter((_, i) => visibleIds.has(f.member_ids[i]));
          return { id: f.id, root: f.root, members, member_ids: memberIds, size: memberIds.length };
        })
        .filter((f) => f.size > 0)
        .sort((a, b) => b.size - a.size || a.root.localeCompare(b.root));
      const byMastery: Record<string, number> = {};
      for (const w of words) byMastery[w.mastery] = (byMastery[w.mastery] ?? 0) + 1;
      const byBand: Record<string, number> = { core: 0, common: 0, uncommon: 0, rare: 0 };
      for (const w of words) byBand[w.band] = (byBand[w.band] ?? 0) + 1;
      const due = words.filter((w) => w.due).sort((a, b) => a.due_at - b.due_at || a.lemma.localeCompare(b.lemma));
      const weekStart = weekKey(now).start;
      const withEtymology = words.filter((w) => w.origin_hint != null).length;
      return {
        words,
        families,
        stats: {
          total_words: words.length,
          total_families: families.length,
          due_count: due.length,
          source_words: words.filter((w) => w.source_count > 0).length,
          own_words: words.filter((w) => w.use_count > 0).length,
          by_mastery: byMastery,
          auto_words: words.filter((w) => w.auto_discovered).length,
          new_this_week: words.filter((w) => w.first_seen_at >= weekStart).length,
          ignored_count: lex.words.filter((w) => w.ignored).length,
          with_etymology: withEtymology,
          etymology_coverage: words.length ? withEtymology / words.length : 0,
          by_band: byBand,
        },
        due,
        ignored: lex.words
          .filter((w) => w.ignored)
          .map((w) => summaryOf(w, now))
          .sort((a, b) => a.lemma.localeCompare(b.lemma)),
        growth: vocabularyGrowth(),
        updated_at: now,
      };
    },

    async lexiconWord(query: string): Promise<WordCard> {
      const now = ctx.now();
      const lex = buildLexicon(now);
      const q = query.trim().toLowerCase();
      const w =
        lex.words.find((x) => x.id === query) ??
        lex.words.find((x) => x.lemma === q) ??
        lex.words.find((x) => x.forms.some((f) => f.form === q));
      if (!w) throw new Error(`word not found: ${query}`);
      return cardOf(lex, w, now);
    },

    async lexiconLookup(input: LexiconLookupInput): Promise<WordCard> {
      const now = ctx.now();
      const clean = input.word.trim().toLowerCase();
      if (!clean) throw new Error("lookup needs a word");
      const lemma = lemmaOf(clean);
      const st = stateOf(lemma);
      st.lookedUp = true;
      st.addedManually = true;
      if (input.snippet) {
        const list = st.encounters ?? [];
        list.push({
          id: ctx.nextId("enc"),
          word_id: `wrd_${hashHex(lemma, 12)}`,
          ref_kind: input.source_id ? "source" : "lookup",
          ref_id: input.source_id ?? input.block_id ?? "lookup",
          snippet: input.snippet,
          at: now,
        });
        st.encounters = list;
      }
      const lex = buildLexicon(now);
      const w = lex.words.find((x) => x.lemma === lemma || x.forms.some((f) => f.form === clean));
      if (!w) throw new Error(`word not found: ${input.word}`);
      return cardOf(lex, w, now);
    },

    async lexiconAdd(input: LexiconAddInput): Promise<WordCard> {
      const now = ctx.now();
      const clean = input.word.trim().toLowerCase();
      if (!clean) throw new Error("a word is needed");
      const lemma = lemmaOf(clean);
      const st = stateOf(lemma);
      st.addedManually = true;
      st.lookedUp = true;
      if (input.gloss !== undefined && input.gloss !== null) st.gloss = input.gloss.trim() || null;
      const lex = buildLexicon(now);
      const w = lex.words.find((x) => x.lemma === lemma) ?? lex.words.find((x) => x.forms.some((f) => f.form === clean));
      if (!w) throw new Error(`word not found: ${input.word}`);
      return cardOf(lex, w, now);
    },

    async lexiconSetGloss(input: LexiconGlossInput): Promise<WordCard> {
      const now = ctx.now();
      const lexBefore = buildLexicon(now);
      const target = lexBefore.words.find((x) => x.id === input.word_id || x.lemma === input.word_id.toLowerCase());
      if (!target) throw new Error(`word not found: ${input.word_id}`);
      const st = stateOf(target.lemma);
      st.gloss = input.gloss?.trim() || null;
      const lex = buildLexicon(now);
      const w = lex.words.find((x) => x.id === target.id)!;
      return cardOf(lex, w, now);
    },

    async lexiconReview(input: LexiconReviewInput): Promise<WordCard> {
      const now = input.now_ms ?? ctx.now();
      const gradeRaw = input.grade.trim().toLowerCase();
      const grade = gradeRaw === "again" || gradeRaw === "hard" || gradeRaw === "good" || gradeRaw === "easy" ? gradeRaw : null;
      if (!grade) throw new Error(`unknown review grade: ${input.grade}`);
      const lexBefore = buildLexicon(now);
      const target = lexBefore.words.find((x) => x.id === input.word_id || x.lemma === input.word_id.toLowerCase());
      if (!target) throw new Error(`word not found: ${input.word_id}`);
      const st = stateOf(target.lemma);
      const r: ReviewState = st.review;
      r.enabled = true;
      r.last_reviewed_at = now;
      r.last_grade = grade;
      if (grade === "again") {
        r.lapses += 1;
        r.reps = 0;
        r.interval_days = 10 / 1440;
        r.ease = Math.max(1.3, r.ease - 0.2);
        st.recalled = false;
      } else if (grade === "hard") {
        r.reps += 1;
        r.interval_days = r.reps <= 1 ? 1 : Math.max(1, r.interval_days * 1.2);
        r.ease = Math.max(1.3, r.ease - 0.15);
        st.recalled = true;
      } else if (grade === "good") {
        r.reps += 1;
        r.interval_days = r.reps === 1 ? 1 : r.reps === 2 ? 3 : Math.max(1, r.interval_days * r.ease);
        st.recalled = true;
      } else {
        r.reps += 1;
        r.interval_days = r.reps === 1 ? 3 : Math.max(1, r.interval_days * r.ease * 1.3);
        r.ease = Math.min(3.5, r.ease + 0.15);
        st.recalled = true;
      }
      r.due_at = now + Math.round(r.interval_days * DAY);
      const lex = buildLexicon(now);
      const w = lex.words.find((x) => x.id === target.id)!;
      return cardOf(lex, w, now);
    },

    async lexiconSetIgnored(input: LexiconIgnoreInput): Promise<WordCard> {
      const now = ctx.now();
      const lexBefore = buildLexicon(now);
      const target = lexBefore.words.find((x) => x.id === input.word_id || x.lemma === input.word_id.toLowerCase());
      if (!target) throw new Error(`word not found: ${input.word_id}`);
      stateOf(target.lemma).ignored = input.ignored;
      const lex = buildLexicon(now);
      const w = lex.words.find((x) => x.id === target.id)!;
      return cardOf(lex, w, now);
    },

    async lexiconIndex(): Promise<LexiconIndexEntry[]> {
      const lex = buildLexicon(ctx.now());
      return lex.words
        .filter((w) => !w.ignored)
        .map((w) => ({
          id: w.id,
          lemma: w.lemma,
          forms: w.forms.map((f) => f.form),
          gloss: w.gloss,
          family_root: w.familyRoot,
          origin_hint: etymologyOf(w.lemma)?.hint ?? null,
          band: w.band,
          mastery: w.mastery,
        }));
    },

    async lexiconGraph(): Promise<LexiconGraph> {
      const now = ctx.now();
      const lex = buildLexicon(now);
      const visible = lex.words
        .filter((w) => !w.ignored)
        .sort((a, b) => b.useCount + b.sourceCount - (a.useCount + a.sourceCount) || a.lemma.localeCompare(b.lemma))
        .slice(0, 140);
      const summaries = new Map<string, WordSummary>();
      for (const w of visible) summaries.set(w.id, summaryOf(w, now));
      const selected = new Set(visible.map((w) => w.id));
      const nodes: LexiconGraphNode[] = [];
      const edges: LexiconGraphEdge[] = [];
      const familyCounts = new Map<string, { root: string; count: number }>();
      const rootCounts = new Map<string, { form: string; meaning: string | null; count: number }>();
      const wordRoots = new Map<string, string>();
      for (const w of visible) {
        nodes.push({
          id: `w:${w.id}`,
          label: w.lemma,
          kind: "word",
          mastery: w.mastery,
          family_id: w.familyId,
          size: 1,
          hint: summaries.get(w.id)?.origin_hint ?? null,
        });
        const fam = familyCounts.get(w.familyId) ?? { root: w.familyRoot, count: 0 };
        fam.count++;
        familyCounts.set(w.familyId, fam);
        const e = etymologyOf(w.lemma);
        if (e?.root_key) {
          const rk = e.root_key;
          const entry = rootCounts.get(rk) ?? { form: e.root_form ?? rk, meaning: e.root_meaning ?? null, count: 0 };
          entry.count++;
          rootCounts.set(rk, entry);
          wordRoots.set(w.id, rk);
        }
      }
      for (const [fid, info] of familyCounts) {
        if (info.count < 2) continue;
        nodes.push({ id: `f:${fid}`, label: info.root, kind: "family", mastery: null, family_id: fid, size: info.count, hint: `${info.count} words in this family` });
        for (const w of visible) if (w.familyId === fid) edges.push({ source: `w:${w.id}`, target: `f:${fid}`, kind: "family", weight: 1 });
      }
      for (const [rk, info] of rootCounts) {
        if (info.count < 2) continue;
        nodes.push({ id: `r:${rk}`, label: info.form, kind: "root", mastery: null, family_id: null, size: info.count, hint: info.meaning });
        for (const w of visible) if (wordRoots.get(w.id) === rk) edges.push({ source: `w:${w.id}`, target: `r:${rk}`, kind: "root", weight: 1 });
      }
      const sets = blockSetsFor(lex);
      const seenPairs = new Set<string>();
      for (const w of visible) {
        const { nearest } = relatedWords(w.id, sets, summaries);
        for (const rel of nearest.slice(0, 3)) {
          if (!selected.has(rel.word.id) || rel.word.id === w.id) continue;
          const [a, b] = w.id < rel.word.id ? [w.id, rel.word.id] : [rel.word.id, w.id];
          const key = `${a}|${b}`;
          if (seenPairs.has(key)) continue;
          seenPairs.add(key);
          edges.push({ source: `w:${a}`, target: `w:${b}`, kind: "cooccur", weight: rel.score });
        }
      }
      return { nodes, edges };
    },

    async sheetTemplate(paper): Promise<string> {
      return renderTemplateSvg(paper ?? "a5");
    },

    async captureOcr(input: CaptureOcrInput): Promise<CaptureSheet> {
      const now = ctx.now();
      let parsed;
      let imagePath: string | null = null;
      if (input.text && input.text.trim()) {
        parsed = parseSheetText(input.text);
      } else if (input.image_base64) {
        parsed = parseSheetText(SAMPLE_SHEET_TEXT);
        imagePath = input.filename ?? "sheet-upload.png";
        parsed.warnings.push("Browser demo: OCR runs locally in the desktop app. This preview was parsed from the bundled sample sheet; edit any note before committing.");
        const last = parsed.blocks[parsed.blocks.length - 1];
        if (last) {
          last.confidence = 48;
          last.low_confidence = true;
          last.facsimile = true;
        }
        const avg = parsed.blocks.length ? parsed.blocks.reduce((a, b) => a + b.confidence, 0) / parsed.blocks.length : 0;
        parsed.confidence = round(avg, 1);
        parsed.low_confidence_blocks = parsed.blocks.filter((b) => b.low_confidence).length;
      } else {
        throw new Error("provide a sheet image or pasted text");
      }
      if (input.source_ref) parsed.source_ref = input.source_ref;
      const cap: CaptureSheet = {
        id: ctx.nextId("cap"),
        image_path: imagePath,
        ocr_json: null,
        confidence: parsed.confidence,
        status: "preview",
        target_kind: null,
        target_note_id: null,
        target_thought_id: null,
        source_ref: parsed.source_ref ?? null,
        created_at: now,
        committed_at: null,
        blocks_added: 0,
        facsimile: parsed.low_confidence_blocks > 0,
        parsed,
      };
      captures.unshift(cap);
      return cap;
    },

    async captureCommit(input: CaptureCommitInput): Promise<CaptureCommitResult> {
      const cap = findCapture(input.capture_id);
      if (cap.status !== "preview") throw new Error("this capture has already been settled");
      const blocks: SheetBlock[] = input.blocks?.length ? input.blocks : cap.parsed?.blocks ?? [];
      if (!blocks.length) throw new Error("there are no blocks to commit");
      const outline = renderSheetOutline(blocks);
      let noteId: string | null = null;
      let noteTitle: string | null = null;
      let thoughtId: string | null = null;
      if (input.target === "new_note") {
        const title = input.title?.trim() || cap.source_ref?.trim() || "Field sheet";
        const note = ctx.createNote({ title, body: outline, note_type: "fleeting", tags: ["field-sheet"], folder: null });
        noteId = note.id;
        noteTitle = note.title;
      } else if (input.target === "note") {
        if (!input.note_id) throw new Error("pick a note to append to");
        const note = ctx.findNote(input.note_id);
        const existing = note.blocks.map((b) => b.text).join("\n\n");
        const body = existing ? `${existing}\n\n${outline}` : outline;
        const res = ctx.writeNote(note.id, body);
        noteId = note.id;
        noteTitle = res.note.title;
      } else if (input.target === "think") {
        const thought = ctx.keepThought(outline.trim());
        thoughtId = thought.id;
      } else {
        throw new Error("unknown capture target");
      }
      cap.status = "committed";
      cap.target_kind = input.target;
      cap.target_note_id = noteId;
      cap.target_thought_id = thoughtId;
      cap.committed_at = ctx.now();
      cap.blocks_added = blocks.length;
      if (cap.parsed) cap.parsed.blocks = blocks;
      recomputeCaptureConfidence(cap);
      return {
        capture_id: cap.id,
        target_kind: input.target,
        note_id: noteId,
        note_title: noteTitle,
        thought_id: thoughtId,
        blocks_added: blocks.length,
      };
    },

    async captureDiscard(id: string): Promise<boolean> {
      const cap = captures.find((c) => c.id === id);
      if (!cap) return false;
      cap.status = "discarded";
      return true;
    },

    async captureList(): Promise<CaptureSheet[]> {
      return captures.slice();
    },

    async captureGet(id: string): Promise<CaptureSheet | null> {
      return captures.find((c) => c.id === id) ?? null;
    },

    async captureUpdateBlocks(input: CaptureUpdateInput): Promise<CaptureSheet> {
      const cap = findCapture(input.id);
      if (cap.parsed) {
        cap.parsed.blocks = input.blocks.map((b) => ({ ...b }));
      }
      recomputeCaptureConfidence(cap);
      return cap;
    },
  };

  return api;
}
