// Logical-flow mirror (W59) of crates/aswattha-core/src/flow.rs.
//
// The browser demo has no Rust core, so this reads the same cues to produce
// the same roles, flow edges and note skeleton for the blocks it renders.
// Keep the cue tables in step with flow.rs: the two layers must agree on what
// the writing is doing.

export type FlowRole =
  | "claim"
  | "premise"
  | "result"
  | "conclusion"
  | "contrast"
  | "concession"
  | "condition"
  | "definition"
  | "example"
  | "step"
  | "question"
  | "answer"
  | "problem"
  | "solution"
  | "attribution"
  | "plain";

export type FlowRel =
  | "causes"
  | "contrasts"
  | "defines"
  | "illustrates"
  | "supports"
  | "answers"
  | "questions"
  | "sequences";

export interface FlowEdge {
  from: number;
  to: number;
  rel: FlowRel;
  cue: string;
  confidence: number;
}

export interface FlowUnit {
  role: FlowRole;
  cue: string | null;
}

export interface FlowSkeleton {
  structure: string;
  confidence: number;
  roles: FlowRole[];
  summary: string;
}

export interface FlowResult {
  units: FlowUnit[];
  flows: FlowEdge[];
  skeleton: FlowSkeleton;
}

const TWO_SIDED_A = ["on the one hand", "on one hand", "for one thing"];
const TWO_SIDED_B = ["on the other hand", "on the other", "for another"];
const START_CONTRAST = [
  "however",
  "nevertheless",
  "nonetheless",
  "in contrast",
  "by contrast",
  "conversely",
  "that said",
  "on the flip side",
  "even so",
  "all the same",
  "whereas",
  "yet",
  "but",
  "instead",
  "rather",
  "still",
];
const START_CONCESSION = ["although", "though", "even though", "despite", "in spite of", "granted", "admittedly", "while it is true", "it is true that", "to be sure"];
const START_SIGNPOST = ["in conclusion", "to conclude", "in summary", "to sum up", "in short", "all in all", "all things considered", "overall", "on balance", "on the whole", "the upshot"];
const START_RESULT = ["therefore", "thus", "hence", "consequently", "as a result", "accordingly", "for this reason", "it follows that", "that means", "this means", "we can conclude", "so,", "so "];
const START_REASON = ["because", "since", "given that", "given", "due to", "owing to", "for the reason that", "seeing that", "now that", "in that"];
const START_CONDITION = ["if", "unless", "provided that", "provided", "whenever", "assuming", "on condition that", "in case", "only if", "as long as"];
const START_ATTRIBUTION = ["according to", "as noted by", "as argued by", "as put by", "in the words of"];
const START_PROBLEM = ["the problem", "a problem", "the issue", "the trouble", "the challenge", "the difficulty", "the catch", "the drawback", "the downside", "the risk", "the weakness", "the flaw", "the failure"];
const START_SOLUTION = ["the solution", "a solution", "the answer", "the fix", "to solve", "to fix", "to address", "one solution", "the way to", "one way", "a better approach", "the remedy", "the key is", "we should", "we can solve", "we can fix"];
const START_EXAMPLE = ["for example", "for instance", "e.g.", "e.g.,", "as an example", "to illustrate", "a case in point", "such as", "consider", "take the case", "as in"];
const START_SEQUENCE = ["first", "firstly", "second", "secondly", "third", "thirdly", "fourth", "then", "next", "after that", "subsequently", "finally", "lastly", "at last", "to begin with", "to start", "step"];

const MID_CAUSAL = ["leads to", "lead to", "led to", "leading to", "results in", "result in", "resulted in", "causes", "caused", "cause", "produces", "produced", "gives rise to", "give rise to", "gave rise to", "brings about", "bring about", "triggers", "drives", "driving", "ends up", "ends in", "leads us to", "leads directly to"];
const MID_CONCLUSION = ["therefore", "thus", "hence", "consequently", "as a result", "so that", "which means", "means that", "it follows that", "we can conclude", "this means", "in turn", "for this reason", "accordingly"];
const MID_CAUSE = ["because", "since", "due to", "owing to", "thanks to", "caused by", "driven by", "stems from", "comes from", "arises from", "results from", "follows from", "on account of", "in response to"];
const MID_CONTRAST = ["however", "but", "yet", "whereas", "in contrast", "conversely", "nevertheless", "nonetheless", "on the other hand", "instead", "rather than", "not"];
const MID_CONCESSION = ["although", "even though", "despite", "in spite of", "allegedly", "granted that", "albeit"];
const MID_EXAMPLE = ["for example", "for instance", "such as", "e.g.", "including", "namely", "a case in point", "to illustrate", "as in", "like"];
const MID_ATTRIBUTION = ["according to", "argues that", "argued that", "claims that", "states that", "notes that", "suggests that", "contends that", "asserts that", "maintains that", "reports that", "writes that", "says that", "observes that"];
const PROBLEM_WORDS = ["problem", "problems", "issue", "issues", "challenge", "challenges", "difficulty", "difficulties", "trouble", "drawback", "drawbacks", "downside", "limitation", "limitations", "risk", "risks", "weakness", "weaknesses", "shortcoming", "shortcomings", "obstacle", "obstacles", "fails", "failing", "broken", "bottleneck", "inefficient"];
const SOLUTION_WORDS = ["solution", "solutions", "solve", "solves", "solved", "fix", "fixes", "fixed", "resolve", "resolves", "remedy", "address", "addresses", "mitigate", "mitigates", "overcome", "overcomes", "improve", "improves", "countermeasure", "workaround"];
const FINITE_VERBS = new Set(["is", "are", "was", "were", "am", "be", "been", "being", "has", "have", "had", "do", "does", "did", "can", "could", "will", "would", "should", "may", "might", "must", "shall", "means", "gives", "needs", "becomes", "says", "shows", "proves", "requires", "depends", "creates", "produces", "leads", "follows", "holds", "keeps", "turns", "grows", "works", "fails", "wins", "loses", "opens", "closes", "moves", "stands", "runs", "walks", "thinks", "knows", "sees", "finds", "takes", "brings", "builds", "breaks", "changes", "connects", "links", "forms", "serves", "uses", "calls", "asks", "answers", "argues", "claims", "supports", "opposes", "questions", "defines", "makes", "seems", "looks", "feels", "wants", "tries", "starts", "ends", "stays", "remains", "appears", "matters", "counts", "causes", "results", "increases", "reduces", "improves", "hurts", "helps", "prevents", "allows", "enables", "protects", "damages", "raises", "lowers"]);

function normalise(text: string): string {
  let s = text.trim();
  for (let i = 0; i < 4; i++) {
    const next = s.replace(/^[\s\-*•#>'"(\[—]+/, "");
    if (next === s) break;
    s = next;
  }
  const num = /^(\d{1,2})([.)])\s+(.*)$/.exec(s);
  if (num) s = num[3];
  return s
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[—–]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function startsPhrase(s: string, phrase: string): boolean {
  if (!s.startsWith(phrase)) return false;
  const next = s[phrase.length];
  return next === undefined || !/[a-z0-9]/.test(next);
}

function firstStart(s: string, phrases: string[]): string | null {
  let best: string | null = null;
  for (const p of phrases) {
    if (startsPhrase(s, p) && (best === null || p.length > best.length)) best = p;
  }
  return best;
}

function containsPhrase(haystack: string, needle: string): boolean {
  if (!needle) return false;
  let start = 0;
  for (;;) {
    const pos = haystack.indexOf(needle, start);
    if (pos < 0) return false;
    const before = pos === 0 ? "" : haystack[pos - 1];
    const after = haystack[pos + needle.length] ?? "";
    if (!/[a-z0-9]/.test(before || " ") && !/[a-z0-9]/.test(after || " ")) return true;
    start = pos + Math.max(1, needle.length);
  }
}

function firstContaining(s: string, phrases: string[]): string | null {
  let best: string | null = null;
  for (const p of phrases) {
    if (containsPhrase(s, p) && (best === null || p.length > best.length)) best = p;
  }
  return best;
}

function hasFiniteVerb(lower: string): boolean {
  for (const token of lower.split(/[^a-z0-9']+/)) {
    if (!token) continue;
    if (FINITE_VERBS.has(token)) return true;
    if (token.length > 3 && token.endsWith("s") && !/(ss|us|is)$/.test(token)) return true;
    if (token.length > 4 && token.endsWith("ed")) return true;
  }
  return false;
}

function hasCommaClause(lower: string): boolean {
  const idx = lower.indexOf(",");
  if (idx < 0) return false;
  return lower.slice(idx + 1).trim().split(/\s+/).length >= 2;
}

function definitionStrong(lower: string): string | null {
  for (const phrase of [" is defined as ", " is defined by ", " refers to ", " is called ", " is known as ", " means ", " denotes ", " stands for ", " is when ", " are when ", " is what "]) {
    if (lower.includes(phrase)) return phrase;
  }
  for (const sep of [" is a ", " is an ", " is the "]) {
    const idx = lower.indexOf(sep);
    if (idx > 0) {
      const left = lower.slice(0, idx).trim();
      if (left && left.split(/\s+/).length <= 4 && !hasFiniteVerb(left)) return sep;
    }
  }
  const areIdx = lower.indexOf(" are ");
  if (areIdx > 0) {
    const left = lower.slice(0, areIdx).trim();
    if (left && left.split(/\s+/).length <= 3 && !hasFiniteVerb(left)) return " are ";
  }
  return null;
}

function definedTerm(lower: string): string | null {
  for (const sep of [" is defined as ", " refers to ", " is called ", " means ", " denotes ", " stands for ", " is a ", " is an ", " is the ", " are ", " : ", " = "]) {
    const idx = lower.indexOf(sep);
    if (idx > 0) {
      const left = lower.slice(0, idx).trim();
      if (left && left.split(/\s+/).length <= 5) return left;
    }
  }
  return null;
}

interface Cues {
  twoA: boolean;
  twoB: boolean;
  contrast: string | null;
  concession: string | null;
  signpost: string | null;
  result: string | null;
  reason: string | null;
  condition: string | null;
  attribution: string | null;
  problem: boolean;
  solution: boolean;
  example: string | null;
  step: string | null;
  midCausal: string | null;
  midConclusion: string | null;
  midCause: string | null;
  midContrast: string | null;
  midConcession: string | null;
  midExample: string | null;
  midAttribution: string | null;
  definition: string | null;
  weakDefinition: boolean;
  question: boolean;
  numbered: boolean;
}

function numberedStep(raw: string): boolean {
  return /^\d{1,2}[.)]\s+\S/.test(raw.trimStart());
}

function gatherCues(lower: string, rawTrimmed: string): Cues {
  const definition = definitionStrong(lower);
  const problemStart = firstStart(lower, START_PROBLEM) !== null;
  const solutionStart = firstStart(lower, START_SOLUTION) !== null;
  const problemWord = firstContaining(lower, PROBLEM_WORDS);
  const solutionWord = firstContaining(lower, SOLUTION_WORDS);
  const midAttribution = firstContaining(lower, MID_ATTRIBUTION);
  return {
    twoA: firstStart(lower, TWO_SIDED_A) !== null,
    twoB: firstStart(lower, TWO_SIDED_B) !== null,
    contrast: firstStart(lower, START_CONTRAST),
    concession: firstStart(lower, START_CONCESSION),
    signpost: firstStart(lower, START_SIGNPOST),
    result: firstStart(lower, START_RESULT),
    reason: firstStart(lower, START_REASON),
    condition: firstStart(lower, START_CONDITION),
    attribution: firstStart(lower, START_ATTRIBUTION) ?? midAttribution,
    problem: problemStart || (problemWord !== null && problemWord !== "slow"),
    solution: solutionStart || solutionWord !== null,
    example: firstStart(lower, START_EXAMPLE) ?? firstContaining(lower, MID_EXAMPLE),
    step: firstStart(lower, START_SEQUENCE),
    midCausal: firstContaining(lower, MID_CAUSAL),
    midConclusion: firstContaining(lower, MID_CONCLUSION),
    midCause: firstContaining(lower, MID_CAUSE),
    midContrast: firstContaining(lower, MID_CONTRAST),
    midConcession: firstContaining(lower, MID_CONCESSION),
    midExample: firstContaining(lower, MID_EXAMPLE),
    midAttribution,
    definition,
    weakDefinition: definition === null && (containsPhrase(lower, " is a ") || containsPhrase(lower, " is an ")),
    question: rawTrimmed.trimEnd().endsWith("?"),
    numbered: numberedStep(rawTrimmed),
  };
}

function classify(lower: string, cues: Cues, prevRole: FlowRole | null, prevQuestion: boolean): { role: FlowRole; cue: string | null } {
  // W98 — a sentence that opens with a contrastive connective shifts the
  // tone, even when it is a question ("but, is it even useful?"): it opposes
  // what came before and asks at the same time.
  if (cues.twoA) return { role: "contrast", cue: "on the one hand" };
  if (cues.twoB) return { role: "contrast", cue: "on the other hand" };
  if (cues.contrast) return { role: "contrast", cue: cues.contrast };
  if (cues.concession) return { role: "concession", cue: cues.concession };
  if (cues.question) return { role: "question", cue: "?" };
  if (cues.signpost) return { role: "conclusion", cue: cues.signpost };
  if (cues.result) return { role: "result", cue: cues.result };
  if (cues.midConclusion) return { role: "result", cue: cues.midConclusion };
  if (cues.midCausal) return { role: "result", cue: cues.midCausal };
  if (prevQuestion) return { role: "answer", cue: null };
  if (cues.reason) return { role: "premise", cue: cues.reason };
  if (cues.midCause) return { role: "premise", cue: cues.midCause };
  if (cues.condition) return { role: "condition", cue: cues.condition };
  if (cues.attribution) return { role: "attribution", cue: cues.attribution };
  if (cues.problem) return { role: "problem", cue: "problem" };
  if (cues.solution) return { role: "solution", cue: "solution" };
  if (cues.definition) return { role: "definition", cue: cues.definition };
  if (cues.midContrast && prevRole !== null) return { role: "contrast", cue: cues.midContrast };
  if (cues.midConcession) return { role: "concession", cue: cues.midConcession };
  if (cues.midExample) return { role: "example", cue: cues.midExample };
  if (cues.step) return { role: "step", cue: cues.step };
  if (cues.numbered) return { role: "step", cue: "numbered step" };
  if (hasFiniteVerb(lower)) return { role: "claim", cue: null };
  return { role: "plain", cue: null };
}

const SUBSTANTIVE = new Set<FlowRole>(["claim", "premise", "result", "contrast", "concession", "definition", "example"]);

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function analyseFlow(unitTexts: string[]): FlowResult {
  const units: FlowUnit[] = [];
  const cuesList: Cues[] = [];
  const lowers: string[] = [];
  let prevRole: FlowRole | null = null;
  let prevQuestion = false;
  for (const text of unitTexts) {
    const trimmed = text.trim();
    const lower = normalise(trimmed);
    lowers.push(lower);
    const cues = gatherCues(lower, trimmed);
    const c = classify(lower, cues, prevRole, prevQuestion);
    units.push({ role: c.role, cue: c.cue });
    cuesList.push(cues);
    // A contrastive question ("but, is it useful?") still asks.
    prevQuestion = cues.question;
    prevRole = c.role;
  }

  const flows: FlowEdge[] = [];
  const seen = new Set<string>();
  const push = (from: number, to: number, rel: FlowRel, cue: string, confidence: number) => {
    if (from === to || from < 0 || to < 0 || from >= units.length || to >= units.length) return;
    const key = `${from}:${to}:${rel}`;
    if (seen.has(key)) return;
    seen.add(key);
    flows.push({ from, to, rel, cue, confidence: round2(confidence) });
  };

  let lastSubstantive: number | null = null;
  let oneHand: number | null = null;
  let lastQuestion: number | null = null;
  let lastProblem: number | null = null;
  let lastStep: number | null = null;
  let lastConcession: number | null = null;
  const substantive: number[] = [];

  units.forEach((unit, i) => {
    const cue = cuesList[i];
    const lower = lowers[i];
    switch (unit.role) {
      case "contrast": {
        if (cue.twoA) oneHand = i;
        if (cue.twoB) {
          if (oneHand !== null) push(i, oneHand, "contrasts", "on the other hand", 0.9);
          else if (lastSubstantive !== null) push(i, lastSubstantive, "contrasts", "on the other hand", 0.82);
        } else if (cue.contrast ?? cue.midContrast) {
          if (lastSubstantive !== null) {
            push(i, lastSubstantive, "contrasts", (cue.contrast ?? cue.midContrast)!, lastConcession === lastSubstantive ? 0.86 : 0.82);
          }
        } else if (lastSubstantive !== null) push(i, lastSubstantive, "contrasts", "contrast", 0.7);
        if (cue.question) lastQuestion = i;
        break;
      }
      case "concession": {
        lastConcession = i;
        if (lastSubstantive !== null) push(i, lastSubstantive, "contrasts", cue.concession ?? "though", 0.8);
        break;
      }
      case "result": {
        const c = cue.result ?? cue.midConclusion ?? cue.midCausal ?? "therefore";
        if (lastSubstantive !== null) push(lastSubstantive, i, "causes", c, 0.85);
        break;
      }
      case "premise": {
        const c = cue.reason ?? cue.midCause ?? "because";
        if (!hasCommaClause(lower) && i + 1 < units.length) push(i, i + 1, "causes", c, 0.82);
        break;
      }
      case "conclusion": {
        const c = cue.signpost ?? "overall";
        const sources: number[] = [];
        if (oneHand !== null) sources.push(oneHand);
        if (lastSubstantive !== null && !sources.includes(lastSubstantive)) sources.push(lastSubstantive);
        const use = sources.length ? sources : substantive.slice(-2);
        for (const s of use) push(s, i, "causes", c, 0.84);
        break;
      }
      case "example": {
        const c = cue.midExample ?? cue.example ?? "for example";
        if (lastSubstantive !== null) push(i, lastSubstantive, "illustrates", c, 0.8);
        break;
      }
      case "definition": {
        const term = definedTerm(lower);
        if (term) {
          const tokens = term.split(/\s+/).filter((w) => w.length > 3);
          for (let k = substantive.length - 1; k >= 0; k--) {
            const prev = substantive[k];
            if (tokens.some((t) => containsPhrase(lowers[prev], t))) {
              push(i, prev, "defines", "means", 0.82);
              break;
            }
          }
        }
        break;
      }
      case "question":
        lastQuestion = i;
        break;
      case "answer":
        if (lastQuestion !== null) {
          push(i, lastQuestion, "answers", "answers", 0.92);
          lastQuestion = null;
        } else if (lastSubstantive !== null) push(lastSubstantive, i, "supports", "answers", 0.66);
        break;
      case "step":
        if (lastStep !== null) push(lastStep, i, "sequences", cue.step ?? "then", 0.78);
        lastStep = i;
        break;
      case "problem":
        lastProblem = i;
        break;
      case "solution":
        if (lastProblem !== null) {
          push(lastProblem, i, "causes", "solution", 0.78);
          lastProblem = null;
        }
        break;
      case "condition":
        if (!hasCommaClause(lower) && i + 1 < units.length) push(i, i + 1, "supports", cue.condition ?? "if", 0.76);
        break;
      case "attribution":
        if (i + 1 < units.length) push(i, i + 1, "supports", cue.attribution ?? "according to", 0.66);
        break;
      default:
        break;
    }
    if (SUBSTANTIVE.has(unit.role)) {
      lastSubstantive = i;
      substantive.push(i);
    }
    if (unit.role === "contrast") lastConcession = null;
  });

  flows.sort((a, b) => a.from - b.from || a.to - b.to);
  const skeleton = detectSkeleton(units, cuesList, unitTexts);
  return { units, flows, skeleton };
}

function detectSkeleton(units: FlowUnit[], cues: Cues[], rawTexts: string[]): FlowSkeleton {
  const count = (f: (c: Cues) => boolean) => cues.filter(f).length;
  const twoA = cues.filter((c) => c.twoA).length;
  const twoB = cues.filter((c) => c.twoB).length;
  const contrast = count((c) => c.contrast !== null || c.midContrast !== null || c.twoB);
  const concession = count((c) => c.concession !== null || c.midConcession !== null);
  const causeReason = count((c) => c.reason !== null || c.midCause !== null);
  const result = count((c) => c.result !== null || c.midConclusion !== null);
  const midCausal = count((c) => c.midCausal !== null);
  const definition = cues.filter((c) => c.definition !== null || c.weakDefinition).length;
  const example = count((c) => c.example !== null);
  const sequence = cues.filter((c) => c.step !== null || c.numbered).length;
  const signpost = count((c) => c.signpost !== null);
  const question = count((c) => c.question);
  const problem = cues.filter((c) => c.problem).length;
  const solution = cues.filter((c) => c.solution).length;
  const answerUnits = units.filter((u) => u.role === "answer").length;
  const resultUnits = units.filter((u) => u.role === "result").length;
  const firstResult = units.findIndex((u) => u.role === "result");
  const substantiveBefore = firstResult < 0 ? 0 : units.slice(0, firstResult).filter((u) => SUBSTANTIVE.has(u.role) || u.role === "problem" || u.role === "step").length;

  const candidates: { structure: string; confidence: number }[] = [];
  const add = (structure: string, confidence: number) => candidates.push({ structure, confidence: round2(Math.max(0, Math.min(0.99, confidence))) });

  if (midCausal > 0 && causeReason + result > 0) {
    add("causal_chain", 0.62 + 0.08 * Math.min(4, causeReason + result + midCausal - 1) + (causeReason > 0 && result > 0 ? 0.06 : 0));
  } else if (resultUnits > 0 && causeReason > 0) {
    add("premise_conclusion", 0.6 + 0.08 * Math.min(3, causeReason + resultUnits - 1));
  } else if (resultUnits > 0 && substantiveBefore >= 1) {
    add("premise_conclusion", 0.56 + 0.06 * Math.min(3, resultUnits + substantiveBefore - 1));
  }
  if (twoA > 0 && twoB > 0) {
    add("two_sided", 0.86 + (signpost > 0 ? 0.08 : 0));
  } else if (twoB > 0 && (contrast >= 2 || signpost > 0)) {
    add("two_sided", signpost > 0 ? 0.7 : 0.56);
  }
  const inlineConcessions = units.filter((_u, i) => {
    const l = normalise(rawTexts[i] ?? "");
    return ["although", "though", "even though", "despite", "in spite of"].some((p) => startsPhrase(l, p)) && hasCommaClause(l);
  }).length;
  if (concession > 0 && (contrast > 0 || inlineConcessions > 0)) {
    add("concession_rebuttal", 0.62 + 0.06 * Math.min(2, contrast) + (signpost > 0 ? 0.04 : 0) + (inlineConcessions > 0 && contrast === 0 ? 0.02 : 0));
  }
  if (problem > 0 && solution > 0) add("problem_solution", 0.68 + 0.06 * Math.min(2, problem + solution - 1));
  if (definition > 0 && example > 0) add("definition_example_claim", 0.62);
  if (question > 0 && answerUnits > 0) add("question_answer", 0.68 + 0.08 * Math.min(2, answerUnits));
  if (sequence >= 2) add("sequence", 0.6 + 0.07 * (Math.min(4, sequence) - 2));
  const bulletLines = (rawTexts.join("\n").match(/^\s*[-*•] /gm) ?? []).length;
  if (bulletLines >= 2) add("list", 0.66 + 0.05 * Math.min(3, bulletLines - 2));
  else if ((rawTexts.join("\n").match(/:\s*(?:[^,]+,\s*){2,}/g) ?? []).length > 0) add("list", 0.56);

  candidates.sort((a, b) => b.confidence - a.confidence);
  const top = candidates[0];
  const structure = top && top.confidence >= 0.5 ? top.structure : "plain";
  const confidence = structure === "plain" ? 0.8 : top.confidence;
  const roles = units.map((u) => u.role);
  return { structure, confidence: round2(confidence), roles, summary: roles.join(" → ") };
}

export function flowSkeleton(units: string[]): FlowSkeleton {
  return analyseFlow(units).skeleton;
}
