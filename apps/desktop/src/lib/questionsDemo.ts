// W109 — the browser demo vault's Practice questions: an in-memory question
// store with the same spaced-repetition rules and a local deterministic
// generator as the desktop vault, so the Practice surface can be exercised
// without a Tauri backend.

import type {
  GeneratedQuestion,
  NewQuestionInput,
  Question,
  QuestionGeneration,
  QuestionGrade,
  QuestionScope,
  QuestionStore,
} from "./types";

const DAY_MS = 86_400_000;
const HALF_DAY_MS = DAY_MS / 2;
const INTERVALS = [1, 3, 7, 16, 35, 75];
const MAX_PER_NOTE = 5;

function intervalDays(streak: number): number {
  if (streak <= 0) return 0;
  return INTERVALS[Math.min(streak - 1, INTERVALS.length - 1)];
}

export function demoSchedule(streak: number, grade: QuestionGrade, now: number): { streak: number; due: number } {
  if (grade === "pass") {
    const next = streak + 1;
    return { streak: next, due: now + intervalDays(next) * DAY_MS };
  }
  if (grade === "part") {
    const base = intervalDays(Math.max(streak, 1)) * DAY_MS;
    return { streak, due: now + Math.max(base / 2, HALF_DAY_MS) };
  }
  return { streak: 0, due: now };
}

// ----- the local generator (mirrors aswattha-core::practice) ---------------

interface Block {
  id: string;
  kind: string;
  text: string;
}

function clean(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ");
}

function stripSigil(text: string): string {
  return text.trim().replace(/^(?:\?\s|!\s|=\s|\+\s|\/\s|>>?\s|~\s|\\\s)/, "").trim();
}

function stripEnd(text: string): string {
  return text.trim().replace(/[.?!:;]+$/, "").trim();
}

function lowerFirst(text: string): string {
  return text ? text[0].toLowerCase() + text.slice(1) : text;
}

function naturalSubject(subject: string): string {
  const first = subject.split(/\s+/)[0] ?? "";
  const acronym = first.length > 1 && /^[A-Z0-9-]+$/.test(first);
  return acronym ? stripEnd(subject) : lowerFirst(stripEnd(subject));
}

function splitDefinition(text: string): { subject: string } | null {
  const t = stripEnd(text);
  for (const cue of [" is ", " are ", " means ", " refers to ", " is defined as ", ": "]) {
    const pos = t.indexOf(cue);
    if (pos > 0) {
      const subject = t.slice(0, pos).trim().replace(/^["“]|["”]$/g, "");
      const body = t.slice(pos + cue.length).trim();
      const words = subject.split(/\s+/).length;
      if (words >= 1 && words <= 10 && body.split(/\s+/).length >= 2) return { subject };
    }
  }
  return null;
}

function looksLikeClaim(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    [" because ", " therefore ", " thus ", " leads to ", " causes ", " must ", " always ", " never ", " cannot ", " proves ", " shows that ", " implies ", " depends on "].some((c) =>
      lower.includes(c),
    ) || /^(because|if|every|all) /.test(lower)
  );
}

function ensureQuestion(text: string): string {
  const t = text.trim();
  return t.endsWith("?") ? t : `${t}?`;
}

function promptsFor(block: Block): { prompt: string; answer: string | null; difficulty: number; from: string }[] {
  const text = clean(stripSigil(block.text));
  if (!text) return [];
  const words = text.split(/\s+/).length;
  if (["heading", "quote", "branch", "branch_span", "aside", "fleeting", "step"].includes(block.kind)) return [];
  if (block.kind === "definition") return definitionPrompts(text);
  if (block.kind === "claim") return claimPrompts(text);
  if (block.kind === "question") {
    return words < 3 ? [] : [{ prompt: ensureQuestion(text), answer: null, difficulty: 3, from: "question" }];
  }
  if (text.endsWith("?") && words >= 3) return [{ prompt: ensureQuestion(text), answer: null, difficulty: 3, from: "question" }];
  if (words < 4) return [];
  const def = splitDefinition(text);
  if (def) return definitionPrompts(text);
  if (looksLikeClaim(text)) return claimPrompts(text);
  return [{ prompt: `Explain in your own words: ${stripEnd(text)}`, answer: text, difficulty: 3, from: "statement" }];
}

function definitionPrompts(text: string): { prompt: string; answer: string | null; difficulty: number; from: string }[] {
  const def = splitDefinition(text);
  if (!def) {
    return [{ prompt: `Explain the meaning of this: ${stripEnd(text)}`, answer: text, difficulty: 2, from: "definition" }];
  }
  return [
    { prompt: `What is ${naturalSubject(def.subject)}?`, answer: text, difficulty: 2, from: "definition" },
    { prompt: `Give an example of ${lowerFirst(stripEnd(def.subject))}, or explain how it works.`, answer: text, difficulty: 3, from: "definition" },
  ];
}

function claimPrompts(text: string): { prompt: string; answer: string | null; difficulty: number; from: string }[] {
  const core = stripEnd(text);
  return [
    { prompt: ensureQuestion(`Why is this true: ${lowerFirst(core)}`), answer: text, difficulty: 3, from: "claim" },
    { prompt: `Explain in your own words: ${core}`, answer: text, difficulty: 3, from: "claim" },
  ];
}

export function generateFromBlocks(noteId: string, noteTitle: string, blocks: Block[]): GeneratedQuestion[] {
  const out: GeneratedQuestion[] = [];
  for (const block of blocks) {
    for (const p of promptsFor(block)) {
      if (out.length >= MAX_PER_NOTE) return out;
      out.push({
        key: `${noteId}|${block.id}|${p.prompt.trim()}`,
        prompt: p.prompt,
        answer: p.answer,
        topic: noteTitle,
        note_id: noteId,
        note_title: noteTitle,
        block_id: block.id,
        difficulty: p.difficulty,
        from: p.from,
      });
    }
  }
  return out;
}

// ----- demo backend --------------------------------------------------------

export interface DemoQuestionNote {
  id: string;
  title: string;
  path: string;
  blocks: Block[];
}

export interface DemoQuestionDeps {
  notes: () => DemoQuestionNote[];
  concepts: () => { id: string; name: string; members: string[] }[];
}

export interface QuestionBackendMethods {
  questionState(): Promise<QuestionStore>;
  questionAdd(input: NewQuestionInput): Promise<Question>;
  questionDelete(id: string): Promise<boolean>;
  questionRecordAttempt(id: string, grade: QuestionGrade, seconds: number): Promise<Question>;
  questionDismiss(key: string): Promise<QuestionStore>;
  questionGenerate(scope: QuestionScope): Promise<QuestionGeneration>;
}

function seeded(): QuestionStore {
  const now = Date.now();
  const questions: Question[] = [
    {
      id: "q_demo_1",
      prompt: "Why does an integral give the area under a curve?",
      answer: "It sums infinitely thin rectangles; as their width tends to zero the sum becomes the exact area.",
      topic: "Calculus",
      tags: [],
      source: "manual",
      difficulty: 3,
      created_at: now - 2 * DAY_MS,
      streak: 1,
      next_due: now - 3600_000,
      attempts: [{ at: now - DAY_MS, grade: "pass", seconds: 22 }],
    },
    {
      id: "q_demo_2",
      prompt: "What is a derivative?",
      answer: "The instantaneous rate of change of a function — the slope of its tangent.",
      topic: "Calculus",
      tags: [],
      source: "manual",
      difficulty: 2,
      created_at: now - 3 * DAY_MS,
      streak: 0,
      next_due: now - 60_000,
      attempts: [],
    },
    {
      id: "q_demo_3",
      prompt: "Why do eigenvectors stay on their own line under a transformation?",
      answer: "Because the matrix only stretches them by a scalar, the eigenvalue.",
      topic: "Linear algebra",
      tags: [],
      source: "generated",
      difficulty: 3,
      created_at: now - DAY_MS,
      streak: 2,
      next_due: now + 2 * DAY_MS,
      attempts: [{ at: now - DAY_MS, grade: "pass", seconds: 18 }],
    },
  ];
  return { schema: 1, questions, dismissed: [] };
}

export function createDemoQuestions(deps: DemoQuestionDeps): QuestionBackendMethods {
  let store: QuestionStore = seeded();
  let seq = 0;
  const copy = (): QuestionStore => ({
    schema: store.schema,
    questions: store.questions.map((q) => ({ ...q, attempts: q.attempts.map((a) => ({ ...a })) })),
    dismissed: store.dismissed.slice(),
  });

  function add(input: NewQuestionInput): Question {
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("a question needs a prompt");
    seq += 1;
    const q: Question = {
      id: `q_demo_${Date.now().toString(36)}${seq}`,
      prompt,
      answer: input.answer?.trim() || null,
      mark_scheme: input.mark_scheme?.trim() || null,
      topic: input.topic?.trim() || null,
      tags: input.tags ?? [],
      source: input.source ?? "manual",
      difficulty: Math.min(5, Math.max(1, input.difficulty ?? 3)),
      note_id: input.note_id ?? null,
      note_title: input.note_title ?? null,
      block_id: input.block_id ?? null,
      created_at: Date.now(),
      streak: 0,
      next_due: Date.now(),
      attempts: [],
    };
    store = { ...store, questions: [...store.questions, q] };
    return { ...q };
  }

  return {
    async questionState() {
      return copy();
    },
    async questionAdd(input: NewQuestionInput) {
      return add(input);
    },
    async questionDelete(id: string) {
      const before = store.questions.length;
      store = { ...store, questions: store.questions.filter((q) => q.id !== id) };
      return store.questions.length !== before;
    },
    async questionRecordAttempt(id: string, grade: QuestionGrade, seconds: number) {
      const now = Date.now();
      const questions: Question[] = [];
      let found: Question | undefined;
      for (const q of store.questions) {
        if (q.id !== id) {
          questions.push(q);
          continue;
        }
        const next = demoSchedule(q.streak, grade, now);
        found = {
          ...q,
          streak: next.streak,
          next_due: next.due,
          attempts: [...q.attempts, { at: now, grade, seconds }],
        };
        questions.push(found);
      }
      if (!found) throw new Error(`question not found: ${id}`);
      store = { ...store, questions };
      return { ...found, attempts: found.attempts.map((a) => ({ ...a })) };
    },
    async questionDismiss(key: string) {
      const k = key.trim();
      if (k && !store.dismissed.includes(k)) store = { ...store, dismissed: [...store.dismissed, k] };
      return copy();
    },
    async questionGenerate(scope: QuestionScope) {
      const notes = deps.notes();
      let targets: DemoQuestionNote[] = [];
      if (scope.kind === "note") {
        targets = notes.filter((n) => n.id === scope.value || n.title.toLowerCase() === scope.value.toLowerCase());
      } else if (scope.kind === "folder") {
        const folder = scope.value.replace(/^\/+|\/+$/g, "");
        targets = notes.filter((n) => {
          const rel = n.path.replace(/^notes\//, "");
          return !folder || rel.startsWith(`${folder}/`) || rel === folder;
        });
      } else {
        const concept = deps.concepts().find((c) => c.id === scope.value || c.name.toLowerCase() === scope.value.toLowerCase());
        if (!concept) throw new Error(`concept not found: ${scope.value}`);
        const ids = new Set(concept.members);
        targets = notes.filter((n) => ids.has(n.id));
      }
      const candidates: GeneratedQuestion[] = [];
      for (const n of targets) {
        for (const c of generateFromBlocks(n.id, n.title, n.blocks)) {
          if (candidates.length >= 60) break;
          if (store.dismissed.includes(c.key)) continue;
          if (store.questions.some((q) => q.note_id === c.note_id && q.prompt.trim() === c.prompt.trim())) continue;
          candidates.push(c);
        }
      }
      return { scope, note_count: targets.length, candidates };
    },
  };
}

export function emptyQuestionsBackend(): QuestionBackendMethods {
  const fail = (): never => {
    throw new Error("Practice questions are not available in the synthetic vault.");
  };
  const empty: QuestionStore = { schema: 1, questions: [], dismissed: [] };
  return {
    questionState: async () => empty,
    questionAdd: async () => fail(),
    questionDelete: async () => fail(),
    questionRecordAttempt: async () => fail(),
    questionDismiss: async () => fail(),
    questionGenerate: async () => ({ scope: { kind: "note", value: "" }, note_count: 0, candidates: [] }),
  };
}
