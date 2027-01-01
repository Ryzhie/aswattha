// Inference for the formless workflow: read the person's free text and
// derive the flow type, title, prefilled prompts, relation kind and target
// instead of asking them to choose from dropdowns. Pure functions, tested.

import type { NoteState, NoteSummary } from "../lib/types";
import { type FlowTemplate, templateById } from "./flowTemplates";

export type FlowTemplateId = "fleeting" | "literature" | "permanent" | "claim" | "question";

const FLOW_LABELS: Record<FlowTemplateId, string> = {
  question: "Question flow",
  claim: "Claim flow",
  permanent: "Concept flow",
  literature: "Literature flow",
  fleeting: "Idea flow",
};

export function flowLabel(templateId: string): string {
  return (FLOW_LABELS as Record<string, string>)[templateId] ?? templateById(templateId)?.name ?? templateId;
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

interface Cue {
  w: number;
  why: string;
}

const RULES: Record<FlowTemplateId, { re: RegExp; w: number; why: string }[]> = {
  question: [
    { re: /\?\s*$/, w: 4, why: "it ends with a question mark" },
    { re: /\?/, w: 1.6, why: "it asks a question" },
    {
      re: /^(what|why|how|when|where|who|which|whose|whom|is|are|was|were|do|does|did|can|could|should|would|will|have|has|might)\b/i,
      w: 3.2,
      why: "it opens with a question",
    },
    { re: /\b(i wonder|wondering|whether|how might|how do|why do|what would|what makes|is it|does it|can a|could a)\b/i, w: 2, why: "it wonders aloud" },
  ],
  claim: [
    { re: /^(claim|argument|thesis|take|assertion)\s*[:\-—]/i, w: 4.5, why: "it is marked as a claim" },
    {
      re: /\b(should|must|ought|always|never|cannot|can't|isn't|aren't|doesn't|don't|is not|are not|will not|won't|only earns|the point is|in fact|proves|therefore|because|i think|i believe|i argue|better than|worse than|fails?|works?|needs?|requires?)\b/i,
      w: 1.6,
      why: "it takes a position",
    },
    {
      re: /\b(evidence|counterpoint|counter-?claim|argue|argument|claim|wager|expect|predict|premise|conclusion)\b/i,
      w: 1.8,
      why: "it argues a case",
    },
    { re: /\b(but|however|yet|although|though|despite|whereas)\b/i, w: 1, why: "it pushes against something" },
  ],
  permanent: [
    { re: /^(concept|definition|define|term)\s*[:\-—]/i, w: 4.5, why: "it is marked as a definition" },
    { re: /^[^.!?\n]{1,60}:\s+\S/, w: 2.5, why: "it defines a term" },
    { re: /^(a|an|the)\s+[^.!?\n]{1,60}?\s+(is|are)\s+(a|an|the)\s+/i, w: 2.4, why: "it defines what something is" },
    {
      re: /\b(is defined as|can be defined as|refers to|means that|is the (limit|process|study|idea|state|difference|sum|rate|ratio|measure|condition|backbone))\b/i,
      w: 2.2,
      why: "it defines what something is",
    },
    { re: /\b(is|are)\s+(a|an|the)\b/i, w: 1.2, why: "it says what something is" },
  ],
  literature: [
    { re: /^(source|quote|reading|excerpt|passage|citation)\s*[:\-—]/i, w: 4.5, why: "it is marked as a source" },
    { re: /^\s*>\s?/m, w: 3.5, why: "it quotes a passage" },
    { re: /[“"][^”"]{12,}[”"]/, w: 3, why: "it quotes a passage" },
    {
      re: /\b(according to|quoted in|as cited|et al\.?|p\.\s*\d+|pp\.\s*\d+|ch\.\s*\d+|chapter\s+\d+|isbn|doi|https?:\/\/)\b/i,
      w: 2.6,
      why: "it cites a source",
    },
    { re: /[—–-]\s*[A-Z][\p{L}.\s]{2,40}(,\s*|\s*$|\s*\(\d{4}\))/u, w: 2, why: "it credits an author" },
    { re: /\b(says|writes|argues|claims that|notes that|shows that|the book|the paper)\b/i, w: 1.4, why: "it reports what a source says" },
  ],
  fleeting: [
    {
      re: /^(idea|seed|maybe|hmm+|idk|thinking|not sure|what if|note to self|half|something about|random|fragment|fleeting|thought)\b/i,
      w: 2.6,
      why: "it is a half-formed thought",
    },
    { re: /\.\.\.|…\s*$/, w: 1.6, why: "it trails off" },
  ],
};

export interface FlowInference {
  templateId: FlowTemplateId;
  label: string;
  confidence: number;
  reason: string;
  scores: Record<FlowTemplateId, number>;
}

const FLOW_ORDER: FlowTemplateId[] = ["question", "literature", "claim", "permanent", "fleeting"];

export function inferFlowType(text: string): FlowInference | null {
  const raw = text.trim();
  if (raw.replace(/[^\p{L}\p{N}]/gu, "").length < 2) return null;
  const wc = wordCount(raw);
  const cues: Record<FlowTemplateId, Cue[]> = { question: [], claim: [], permanent: [], literature: [], fleeting: [] };
  for (const id of FLOW_ORDER) {
    for (const rule of RULES[id]) {
      if (rule.re.test(raw)) cues[id].push({ w: rule.w, why: rule.why });
    }
  }
  if (wc <= 8) cues.fleeting.push({ w: 1.5, why: "it is short" });
  if (wc <= 3) cues.fleeting.push({ w: 1.4, why: "it is just a fragment" });
  if (!/[.!?…]["”')]?$/.test(raw)) cues.fleeting.push({ w: 0.8, why: "it trails off without a full stop" });
  if (/^[a-z]/.test(raw)) cues.fleeting.push({ w: 0.8, why: "it is written as it came" });
  if (wc >= 5 && !/\?\s*$/.test(raw)) cues.claim.push({ w: 1.4, why: "it reads as a statement" });
  if (
    wc >= 4 &&
    /\b(is|are|was|were|be|been|has|have|had|do|does|did|will|would|can|could|should|must|seems?|feels?|makes?|means?|becomes?|works?|fails?|needs?|requires?|gives?|takes?|shows?)\b/i.test(
      raw,
    )
  ) {
    cues.claim.push({ w: 0.9, why: "it makes an assertion" });
  }
  if (wc >= 1 && wc <= 4 && !/[?!]$/.test(raw) && !/\b(is|are|was|were|be|should|must|will|would|can|could)\b/i.test(raw)) {
    cues.permanent.push({ w: 1.4, why: "it names a concept" });
  }

  const scores = {} as Record<FlowTemplateId, number>;
  let best: FlowTemplateId = "fleeting";
  let bestScore = -1;
  for (const id of FLOW_ORDER) {
    const score = cues[id].reduce((a, c) => a + c.w, 0);
    scores[id] = Math.round(score * 100) / 100;
    if (score > bestScore + 1e-9) {
      best = id;
      bestScore = score;
    }
  }
  if (bestScore <= 0.01) {
    const id: FlowTemplateId = wc >= 4 ? "claim" : "fleeting";
    return {
      templateId: id,
      label: flowLabel(id),
      confidence: 0.35,
      reason: wc >= 4 ? "it reads as a plain statement" : "a quick thought to keep",
      scores,
    };
  }
  const top = [...cues[best]].sort((a, b) => b.w - a.w)[0];
  const confidence = Math.max(0.35, Math.min(0.98, 0.35 + bestScore / 12));
  return {
    templateId: best,
    label: flowLabel(best),
    confidence: Math.round(confidence * 100) / 100,
    reason: top?.why ?? "",
    scores,
  };
}

/** A short, editable title derived from what was written (the question for a
 * question flow, the source/quote for literature, the first sentence otherwise). */
export function inferTitle(text: string, templateId?: string): string {
  let raw = text.trim();
  if (templateId === "question") {
    const sentences = splitSentences(raw);
    raw = sentences.find((s) => s.endsWith("?")) ?? sentences[0] ?? raw;
  } else if (templateId === "literature") {
    const reading = raw.match(/^(?:source|reading|from|citation)\s*[:\-—]\s*(.+)$/im);
    if (reading) raw = reading[1].trim();
    else {
      const parts = extractQuote(raw);
      if (parts) raw = parts.quote;
    }
  }
  const line = raw.split(/\n/).map((l) => l.trim()).find(Boolean) ?? "";
  let s = line
    .replace(/^(claim|argument|thesis|take|concept|definition|define|source|quote|reading|excerpt|passage|idea|seed|question|fleeting|note to self)\s*[:\-—]\s*/i, "")
    .replace(/^>\s?/, "")
    .replace(/^["“”']+|["“”']+$/g, "")
    .replace(/[[\]]/g, "")
    .trim();
  s = s.split(/\s+[—–-]\s+/)[0].replace(/[“”"]/g, "").trim();
  const firstSentence = s.split(/(?<=[.!?])\s+/)[0] ?? s;
  let words = firstSentence.split(/\s+/).filter(Boolean);
  if (words.length > 9) words = words.slice(0, 9);
  let title = words.join(" ").replace(/[\s,;:.!?…-]+$/u, "").trim();
  if ([...title].length > 64) title = [...title].slice(0, 61).join("").trimEnd() + "…";
  return title || "Untitled";
}

export interface QuoteParts {
  quote: string;
  attribution: string;
  rest: string;
}

export function extractQuote(text: string): QuoteParts | null {
  const curly = text.match(/[“"]([^”"]{8,})[”"]/);
  if (curly && curly.index !== undefined) {
    const passage = curly[1].trim();
    let after = text.slice(curly.index + curly[0].length);
    const attr = after.match(/^\s*(?:[—–-]\s*|\()\s*([^)\n]{2,80})/);
    let attribution = "";
    if (attr) {
      attribution = attr[1].trim().replace(/[).]+$/, "");
      after = after.slice(attr[0].length);
    }
    const before = text.slice(0, curly.index);
    const rest = `${before} ${after}`.replace(/\s+/g, " ").trim();
    return { quote: passage, attribution, rest };
  }
  const line = text.match(/^\s*>\s?(.+)$/m);
  if (line) {
    const rest = text.replace(line[0], "").replace(/\s+/g, " ").trim();
    return { quote: line[1].trim(), attribution: "", rest };
  }
  return null;
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function prefillLiterature(text: string): Record<string, string> {
  const answers: Record<string, string> = {};
  const reading = text.match(/^(?:source|reading|from|citation)\s*[:\-—]\s*(.+)$/im);
  const parts = extractQuote(text);
  if (parts) {
    answers.quote = parts.quote;
    if (parts.attribution) answers.source = parts.attribution;
    if (parts.rest && wordCount(parts.rest) >= 3) answers.gloss = parts.rest;
    if (!answers.source && reading) answers.source = reading[1].trim();
  } else if (reading) {
    answers.source = reading[1].trim();
    const rest = text.replace(reading[0], "").trim();
    if (rest) answers.gloss = rest;
  } else {
    answers.gloss = text;
  }
  return answers;
}

/** Prefill the template's prompts from the person's seed text. */
export function prefillAnswers(template: FlowTemplate, text: string): Record<string, string> {
  const raw = text.trim();
  if (!raw) return {};
  if (template.id === "literature") return prefillLiterature(raw);
  if (template.id === "fleeting") return { spark: raw };
  const sentences = splitSentences(raw);
  const steps = template.steps.filter((s) => s.kind !== "relation");
  const answers: Record<string, string> = {};
  if (template.id === "question") {
    const qIdx = sentences.findIndex((s) => s.endsWith("?"));
    const question = qIdx >= 0 ? sentences[qIdx] : sentences[0];
    const rest = sentences.filter((_, i) => i !== (qIdx >= 0 ? qIdx : 0));
    const restSteps = steps.slice(1);
    if (question) answers.question = question;
    restSteps.forEach((s, i) => {
      if (rest[i]) answers[s.id] = rest[i];
    });
    return answers;
  }
  steps.forEach((s, i) => {
    if (sentences[i] && (s.kind === "textarea" || s.kind === "text")) answers[s.id] = sentences[i];
  });
  return answers;
}

// ----- relations ----------------------------------------------------------

const REL_CUES: { kind: string; re: RegExp; w: number; why: string }[] = [
  { kind: "questions", re: /\?\s*$/, w: 3.2, why: "it asks a question" },
  { kind: "questions", re: /\b(raises? the question|wonders?|asks? whether|question whether|questions?|doubt|challenges?)\b/i, w: 2.2, why: "it raises a doubt" },
  { kind: "contradicts", re: /\b(contradicts?|contradiction|cannot both|can't both|impossible|refut\w*|disagree\w*|opposite|not true|false|wrong|incorrect|no evidence|denies|deny|never)\b/i, w: 2.6, why: "it denies the claim" },
  { kind: "contradicts", re: /\b(isn't|is not|aren't|are not|doesn't|does not|don't|do not|won't|will not)\b/i, w: 1.8, why: "it negates the claim" },
  { kind: "contrasts", re: /\b(contrasts?|counter-?claim|by contrast|in contrast|however|whereas|unlike|on the other hand|different from|differs|versus|vs\.?|tension|trade-?off|but )\b/i, w: 2.2, why: "it sets up a contrast" },
  { kind: "exemplifies", re: /\b(examples?|for example|for instance|e\.g\.|such as|case in point|illustrat\w*|concrete instance|instance)\b/i, w: 2.6, why: "it gives an example" },
  { kind: "extends", re: /\b(extends?|expands?|builds? on|adds? to|goes? beyond|further|moreover|continues?|develops?|deepens?|beyond|as well as|and also)\b/i, w: 2.4, why: "it develops the idea further" },
  { kind: "cites", re: /\b(according to|quoted in|cites?|citation|reference|inspired|based on|derives from|from the (book|paper)|source:|reading:|chapter|p\.\s*\d+|page \d+|https?:\/\/)\b/i, w: 2.6, why: "it comes from a source" },
  { kind: "cites", re: /\b(from|read|reading|book|paper|author|essay|article)\b/i, w: 1, why: "it points at a source" },
  { kind: "used-by", re: /\b(implements?|implementation|built (with|on)|uses?|using|relies on|depends on|via|powers?|runs on|applies|applied)\b/i, w: 2.4, why: "it implements or uses the idea" },
  { kind: "prerequisite-of", re: /\b(prerequisit\w*|requires?|foundation|foundational|before (you|this|that)|needs? .{0,20}first|background)\b/i, w: 2.2, why: "it comes first" },
  { kind: "supports", re: /\b(supports?|evidence|confirms?|proves?|demonstrates?|consistent with|agrees?|backed by|grounds?|grounded|holds? up|validates?|shows? that)\b/i, w: 2.4, why: "it backs the claim with evidence" },
  { kind: "supports", re: /\b(because|therefore|since|so that|which means)\b/i, w: 1.6, why: "it gives a reason" },
  { kind: "refines", re: /\b(refines?|sharpens?|narrows?|clarifies|precise|specifies)\b/i, w: 2.2, why: "it sharpens the idea" },
  { kind: "causes", re: /\b(causes?|leads? to|results? in|produces?|triggers?)\b/i, w: 2.2, why: "it causes it" },
  { kind: "derives", re: /\b(follows from|derives?|derived from|implies)\b/i, w: 2.2, why: "it follows from it" },
  { kind: "generalises", re: /\b(generalis\w*|generaliz\w*|general form)\b/i, w: 2.4, why: "it generalises the idea" },
  { kind: "special-case-of", re: /\b(special case)\b/i, w: 2.4, why: "it is a special case" },
  { kind: "same", re: /\b(same (idea|thing|as)|equivalent|identical)\b/i, w: 2.2, why: "it is the same idea" },
  { kind: "answers", re: /\b(answers?|the answer)\b/i, w: 2.2, why: "it answers the question" },
  { kind: "supports", re: /\bshares?\b/i, w: 1.6, why: "they share tags" },
  { kind: "extends", re: /\bshared terms?\b/i, w: 1.4, why: "they share terms" },
];

export interface RelationSuggestion {
  kind: string;
  confidence: number;
  reason: string;
}

export function inferRelationKind(text: string, opts: { allowed?: string[]; defaultKind?: string } = {}): RelationSuggestion {
  const allowed = opts.allowed?.length ? opts.allowed : null;
  const scores = new Map<string, { score: number; why: string; top: number }>();
  for (const cue of REL_CUES) {
    if (allowed && !allowed.includes(cue.kind)) continue;
    if (!cue.re.test(text)) continue;
    const cur = scores.get(cue.kind) ?? { score: 0, why: "", top: 0 };
    cur.score += cue.w;
    if (cue.w > cur.top) {
      cur.top = cue.w;
      cur.why = cue.why;
    }
    scores.set(cue.kind, cur);
  }
  let bestKind = "";
  let best = { score: 0, why: "", top: 0 };
  for (const [kind, s] of scores) {
    if (s.score > best.score + 1e-9) {
      bestKind = kind;
      best = s;
    }
  }
  if (!bestKind) {
    const fallback = opts.defaultKind && (!allowed || allowed.includes(opts.defaultKind)) ? opts.defaultKind : (allowed?.[0] ?? "supports");
    return { kind: fallback, confidence: 0.4, reason: "most likely connection" };
  }
  return {
    kind: bestKind,
    confidence: Math.round(Math.max(0.45, Math.min(0.95, 0.45 + best.score / 8)) * 100) / 100,
    reason: best.why,
  };
}

const STOP = new Set(
  "the a an and or but of to in on for with is are was were be been being it its this that these those as at by from into about how why what when where who which do does did can could should would will not no yes i my me we our you your they their there here than then so if because just more most some any all one two very also still yet over under after before between through up down out off again once only own same such too".split(
    " ",
  ),
);

function tokensOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter((t) => t.length >= 3 && !STOP.has(t)) ?? [];
}

export interface TargetSuggestion {
  target: string;
  confidence: number;
  reason: string;
}

export function suggestRelationTarget(text: string, notes: NoteSummary[], opts: { excludeIds?: string[]; minScore?: number } = {}): TargetSuggestion | null {
  const raw = text.trim();
  if (!raw || notes.length === 0) return null;
  const exclude = new Set(opts.excludeIds ?? []);
  const lower = raw.toLowerCase();
  const textTokens = new Set(tokensOf(raw));
  const wikilinks = [...raw.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g)].map((m) => m[1].trim().toLowerCase());
  let best: { note: NoteSummary; score: number; why: string } | null = null;
  for (const note of notes) {
    if (exclude.has(note.id)) continue;
    const title = note.title.toLowerCase();
    let score = 0;
    let why = "";
    if (wikilinks.includes(title) || note.aliases.some((a) => wikilinks.includes(a.toLowerCase()))) {
      score += 8;
      why = `you linked [[${note.title}]]`;
    }
    if (title.length >= 4 && lower.includes(title)) {
      score += 6;
      why = `it names “${note.title}”`;
    }
    const titleTokens = tokensOf(note.title);
    const overlap = titleTokens.filter((t) => textTokens.has(t));
    if (overlap.length > 0) {
      const s = overlap.length * 2.5 + (overlap.length === titleTokens.length && titleTokens.length > 1 ? 1 : 0);
      score += s;
      if (!why) why = `shares “${overlap.slice(0, 3).join("”, “")}”`;
    }
    for (const alias of note.aliases) {
      const at = tokensOf(alias).filter((t) => textTokens.has(t));
      if (at.length >= 2) {
        score += at.length * 1.5;
        if (!why) why = `matches alias “${alias}”`;
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { note, score, why };
  }
  const min = opts.minScore ?? 2.5;
  if (!best || best.score < min) return null;
  return { target: best.note.title, confidence: Math.min(0.95, 0.4 + best.score / 12), reason: best.why || "similar wording" };
}

export function suggestSourceNotes(source: string, notes: NoteSummary[], excludeId?: string): { note: NoteSummary; why: string }[] {
  const q = source.trim().toLowerCase();
  const textTokens = new Set(tokensOf(source));
  const scored: { note: NoteSummary; score: number; why: string }[] = [];
  for (const note of notes) {
    if (note.id === excludeId) continue;
    let score = 0;
    let why = "";
    const title = note.title.toLowerCase();
    if (q && title.includes(q)) {
      score += 6;
      why = "title matches the source";
    }
    const overlap = tokensOf(note.title).filter((t) => textTokens.has(t));
    if (overlap.length) {
      score += overlap.length * 2.5;
      why = why || `shares “${overlap.slice(0, 2).join("”, “")}”`;
    }
    for (const alias of note.aliases) {
      const al = alias.toLowerCase();
      if (q && (al.includes(q) || q.includes(al))) {
        score += 4;
        why = why || `alias “${alias}”`;
      }
    }
    if (!why && /^(reading|source)\b/i.test(note.title)) {
      score += 1;
      why = "a source stream";
    }
    if (!why && (note.tags.includes("reading") || note.tags.includes("literature"))) {
      score += 1;
      why = "tagged as reading";
    }
    if (score > 0) scored.push({ note, score, why });
  }
  return scored
    .sort((a, b) => b.score - a.score || b.note.updated_ms - a.note.updated_ms)
    .slice(0, 5)
    .map(({ note, why }) => ({ note, why }));
}

export function suggestStateForText(text: string): { state: NoteState; reason: string } {
  const inf = inferFlowType(text);
  switch (inf?.templateId) {
    case "question":
      return { state: "fleeting", reason: "an open question — keep it loose" };
    case "literature":
      return { state: "literature", reason: "a quote or source — literature" };
    case "claim":
      return { state: "developing", reason: "a claim being built" };
    case "permanent":
      return { state: "permanent", reason: "a definition with a kernel" };
    default:
      return { state: "fleeting", reason: "a half-formed thought" };
  }
}
