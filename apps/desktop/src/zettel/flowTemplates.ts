// Guided flow templates: the note types the wizard can build.
// A template declares its prompts, the lifecycle state it produces, and how
// answers become blocks, frontmatter extras and typed relations. The wizard
// previews the result live; nothing is written until the final Confirm.

import type { FlowCommitInput, NoteState, NoteSummary, RelationInput } from "../lib/types";
import { RELATION_TYPES } from "./states";

export type FlowStepKind = "text" | "textarea" | "select" | "note" | "relation" | "date";

export interface FlowStep {
  id: string;
  kind: FlowStepKind;
  label: string;
  prompt: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  hint?: string;
  required?: boolean;
  relationKinds?: string[];
}

export interface FlowBuilt {
  blocks: string[];
  extra: Record<string, unknown>;
  relations: RelationInput[];
  tags: string[];
}

export interface FlowTemplate {
  id: string;
  name: string;
  blurb: string;
  phase: string;
  state: NoteState;
  tags: string[];
  steps: FlowStep[];
  build: (title: string, answers: Record<string, string>, notes: NoteSummary[]) => FlowBuilt;
}

function relationFrom(stepId: string, answers: Record<string, string>): RelationInput | null {
  const kind = (answers[`${stepId}:kind`] ?? "").trim();
  const target = (answers[`${stepId}:target`] ?? "").trim();
  if (!kind || !target) return null;
  return { kind, target };
}

export const FLOW_TEMPLATES: FlowTemplate[] = [
  {
    id: "fleeting",
    name: "Fleeting thought",
    blurb: "A half-formed thing worth keeping, without a claim yet.",
    phase: "Capture",
    state: "fleeting",
    tags: [],
    steps: [
      {
        id: "spark",
        kind: "textarea",
        label: "The half-formed thing",
        prompt: "Write it as it came — no title needed yet.",
        placeholder: "I don't know what I'm thinking yet…",
        required: true,
      },
      {
        id: "why",
        kind: "textarea",
        label: "Why it caught you",
        prompt: "One line is enough — the trigger is part of the thought.",
        placeholder: "It came up while reading about…",
      },
    ],
    build: (_title, answers) => {
      const blocks = [answers.spark?.trim(), answers.why?.trim() ? `Why it caught me: ${answers.why.trim()}` : ""].filter(Boolean) as string[];
      return { blocks, extra: {}, relations: [], tags: ["fleeting"] };
    },
  },
  {
    id: "literature",
    name: "Literature stream",
    blurb: "A source read closely, restated in your own words, joined to the web.",
    phase: "Process",
    state: "literature",
    tags: ["literature"],
    steps: [
      {
        id: "source",
        kind: "text",
        label: "Source",
        prompt: "Author, title, chapter or page — whatever lets you find the passage again.",
        placeholder: "NCERT Calculus, Ch. 7",
        required: true,
      },
      {
        id: "gloss",
        kind: "textarea",
        label: "In your own words",
        prompt: "Never just copy — one or two sentences in your own hand.",
        placeholder: "An integral is a running total of tiny contributions…",
        required: true,
      },
      {
        id: "quote",
        kind: "textarea",
        label: "Passage to keep (optional)",
        prompt: "Paste the exact words if they matter; they stay quoted under your gloss.",
        placeholder: "“An integral is…”",
      },
      {
        id: "relation",
        kind: "relation",
        label: "Connection",
        prompt: "How does it connect to a stream you already have?",
        hint: "Literature streams earn their place by joining the web.",
        relationKinds: ["supports", "contrasts", "extends", "questions", "prerequisite-of", "exemplifies"],
      },
    ],
    build: (_title, answers) => {
      const source = answers.source?.trim() ?? "";
      const gloss = answers.gloss?.trim() ?? "";
      const quote = answers.quote?.trim() ?? "";
      const blocks: string[] = [];
      if (source) blocks.push(`Source: ${source}`);
      if (gloss) blocks.push(gloss);
      if (quote) blocks.push(quote.split(/\n+/).map((line) => `> ${line}`).join("\n"));
      const rel = relationFrom("relation", answers);
      return {
        blocks,
        extra: source ? { source } : {},
        relations: rel ? [rel] : [],
        tags: ["literature"],
      };
    },
  },
  {
    id: "permanent",
    name: "Concept stream",
    blurb: "A kernel you would defend, defined one level down, anchored and linked.",
    phase: "Develop",
    state: "permanent",
    tags: ["concept"],
    steps: [
      {
        id: "kernel",
        kind: "text",
        label: "The kernel",
        prompt: "One sentence you would defend.",
        placeholder: "A derivative is the limit of a chord's gradient…",
        required: true,
      },
      {
        id: "definition",
        kind: "textarea",
        label: "Definition",
        prompt: "One level down: what does it mean, stated plainly?",
        placeholder: "Write the difference quotient, expand, cancel, then let h go to zero.",
        required: true,
      },
      {
        id: "anchor",
        kind: "textarea",
        label: "Concrete example",
        prompt: "An example, a number or a picture that makes it concrete.",
        placeholder: "The tangent is the chord you get when the second point stops moving.",
      },
      {
        id: "origin",
        kind: "textarea",
        label: "Origin (optional)",
        prompt: "What problem forced this idea to exist?",
        placeholder: "How fast is a curve changing at one point?",
      },
      {
        id: "relation",
        kind: "relation",
        label: "Relation",
        prompt: "Link it to the web — a permanent stream needs at least one typed relation.",
        required: true,
        relationKinds: ["supports", "prerequisite-of", "used-by", "generalises", "special-case-of", "contrasts", "extends", "exemplifies"],
      },
    ],
    build: (_title, answers) => {
      const kernel = answers.kernel?.trim() ?? "";
      const definition = answers.definition?.trim() ?? "";
      const anchor = answers.anchor?.trim() ?? "";
      const origin = answers.origin?.trim() ?? "";
      const blocks: string[] = [];
      if (kernel) blocks.push(`> ${kernel}`);
      if (definition) blocks.push(definition);
      if (anchor) blocks.push(`Example: ${anchor}`);
      if (origin) blocks.push(`Origin: ${origin}`);
      const rel = relationFrom("relation", answers);
      const extra: Record<string, unknown> = {};
      if (kernel) {
        extra.claim = kernel;
        extra.kernel = kernel;
      }
      return { blocks, extra, relations: rel ? [rel] : [], tags: ["concept"] };
    },
  },
  {
    id: "claim",
    name: "Claim + wager",
    blurb: "A sentence you would defend, its evidence, its counterpoint, and a dated expectation.",
    phase: "Classify",
    state: "developing",
    tags: ["claim"],
    steps: [
      {
        id: "claim",
        kind: "text",
        label: "The claim",
        prompt: "One sentence you would defend.",
        placeholder: "A specification is a claim about the future written in the present tense.",
        required: true,
      },
      {
        id: "evidence",
        kind: "textarea",
        label: "What grounds it",
        prompt: "Evidence, an example, a derivation — whatever makes it more than an opinion.",
        placeholder: "A spec that cannot be checked against the build is a wish.",
      },
      {
        id: "counterpoint",
        kind: "textarea",
        label: "Strongest counterpoint",
        prompt: "Argue against yourself before someone else does.",
        placeholder: "Some specs are deliberately unfalsifiable — they set direction.",
      },
      {
        id: "expect",
        kind: "text",
        label: "Wager — what do you expect?",
        prompt: "A prediction that can be checked on a date.",
        placeholder: "The planner will keep its order past 20 tasks.",
      },
      {
        id: "by",
        kind: "date",
        label: "By when?",
        prompt: "The date the wager comes due.",
      },
      {
        id: "relation",
        kind: "relation",
        label: "Relation",
        prompt: "Connect it to an existing note.",
        relationKinds: ["supports", "contrasts", "contradicts", "questions", "extends", "exemplifies"],
      },
    ],
    build: (_title, answers) => {
      const claim = answers.claim?.trim() ?? "";
      const evidence = answers.evidence?.trim() ?? "";
      const counterpoint = answers.counterpoint?.trim() ?? "";
      const expect = answers.expect?.trim() ?? "";
      const by = answers.by?.trim() ?? "";
      const blocks: string[] = [];
      if (claim) blocks.push(claim);
      if (evidence) blocks.push(`Evidence: ${evidence}`);
      if (counterpoint) blocks.push(`Counterpoint: ${counterpoint}`);
      if (expect) blocks.push(`Wager: by ${by || "…"} I expect ${expect}`);
      const rel = relationFrom("relation", answers);
      const extra: Record<string, unknown> = {};
      if (claim) extra.claim = claim;
      if (expect) extra.expect = expect;
      if (by) extra.by = by;
      return { blocks, extra, relations: rel ? [rel] : [], tags: ["claim"] };
    },
  },
  {
    id: "question",
    name: "Open question",
    blurb: "A question worth circling, why it matters, and what would count as an answer.",
    phase: "Capture",
    state: "fleeting",
    tags: ["question"],
    steps: [
      {
        id: "question",
        kind: "textarea",
        label: "The question",
        prompt: "Ask it plainly.",
        placeholder: "What would make me notice that a stream has gone stale?",
        required: true,
      },
      {
        id: "matters",
        kind: "textarea",
        label: "Why it matters",
        prompt: "What changes if you answer it?",
        placeholder: "I keep re-reading streams I have already absorbed.",
      },
      {
        id: "answer",
        kind: "textarea",
        label: "What would count as an answer?",
        prompt: "A test, an observation, a definition — how would you know?",
        placeholder: "A note whose links all point to archived notes.",
      },
      {
        id: "relation",
        kind: "relation",
        label: "Relation",
        prompt: "Which stream does it question?",
        relationKinds: ["questions", "contrasts", "extends"],
      },
    ],
    build: (_title, answers) => {
      const question = answers.question?.trim() ?? "";
      const matters = answers.matters?.trim() ?? "";
      const answer = answers.answer?.trim() ?? "";
      const blocks: string[] = [];
      if (question) blocks.push(question);
      if (matters) blocks.push(`Why it matters: ${matters}`);
      if (answer) blocks.push(`What would answer it: ${answer}`);
      const rel = relationFrom("relation", answers);
      const extra: Record<string, unknown> = {};
      if (question) extra.question = question;
      return { blocks, extra, relations: rel ? [rel] : [], tags: ["question"] };
    },
  },
];

export function templateById(id: string): FlowTemplate | undefined {
  return FLOW_TEMPLATES.find((t) => t.id === id);
}

export function slugifyTitle(title: string): string {
  const s = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "untitled";
}

export function relationKindsFor(step: FlowStep): { id: string; label: string; hint: string }[] {
  const allowed = step.relationKinds;
  return allowed?.length
    ? RELATION_TYPES.filter((r) => allowed.includes(r.id))
    : RELATION_TYPES;
}

export function isStepAnswered(step: FlowStep, answers: Record<string, string>): boolean {
  if (step.kind === "relation") {
    return !!(answers[`${step.id}:kind`]?.trim() && answers[`${step.id}:target`]?.trim());
  }
  return !!answers[step.id]?.trim();
}

export interface FlowPreview {
  template: FlowTemplate;
  title: string;
  state: NoteState;
  pathHint: string;
  blocks: string[];
  tags: string[];
  extra: Record<string, unknown>;
  relations: RelationInput[];
  resolvedRelations: { kind: string; targetTitle: string; targetId?: string }[];
  whatChanges: string[];
  missing: string[];
  warnings: string[];
  answered: number;
  total: number;
}

export function buildFlowPreview(
  template: FlowTemplate,
  title: string,
  answers: Record<string, string>,
  notes: NoteSummary[],
): FlowPreview {
  const cleanTitle = title.trim();
  const built = template.build(cleanTitle, answers, notes);
  const resolvedRelations = built.relations.map((r) => {
    const match = notes.find(
      (n) => n.title.toLowerCase() === r.target.toLowerCase() || n.id === r.target || n.aliases.some((a) => a.toLowerCase() === r.target.toLowerCase()),
    );
    return { kind: r.kind, targetTitle: match?.title ?? r.target, targetId: match?.id };
  });
  const missing = template.steps
    .filter((s) => s.required && !isStepAnswered(s, answers))
    .map((s) => s.label);
  const warnings: string[] = [];
  if (!cleanTitle) warnings.push("Add a title before creating the stream.");
  if (cleanTitle && notes.some((n) => n.title.toLowerCase() === cleanTitle.toLowerCase())) {
    warnings.push(`A stream titled “${cleanTitle}” already exists — a new stream will be created alongside it.`);
  }
  const slug = slugifyTitle(cleanTitle || "untitled");
  let pathHint = `notes/${slug}.md`;
  for (let n = 2; notes.some((note) => note.path === pathHint); n++) {
    pathHint = `notes/${slug}-${n}.md`;
  }
  const whatChanges: string[] = [];
  whatChanges.push(cleanTitle ? `Creates stream “${cleanTitle}” at ${pathHint}` : "No stream will be created until it has a title.");
  whatChanges.push(`State: ${template.state}`);
  whatChanges.push(
    built.blocks.length === 0
      ? "No body notes yet."
      : `Writes ${built.blocks.length} note${built.blocks.length === 1 ? "" : "s"} to the body`,
  );
  if (built.tags.length) whatChanges.push(`Adds tags: ${built.tags.map((t) => `#${t}`).join(" ")}`);
  for (const r of resolvedRelations) {
    whatChanges.push(`Adds relation: ${r.kind} → “${r.targetTitle}”${r.targetId ? "" : " (no matching stream yet)"}`);
  }
  const extraKeys = Object.keys(built.extra);
  if (extraKeys.length) whatChanges.push(`Sets frontmatter: ${extraKeys.join(", ")}`);
  const answered = template.steps.filter((s) => isStepAnswered(s, answers)).length;
  return {
    template,
    title: cleanTitle,
    state: template.state,
    pathHint,
    blocks: built.blocks,
    tags: built.tags,
    extra: built.extra,
    relations: built.relations,
    resolvedRelations,
    whatChanges,
    missing,
    warnings,
    answered,
    total: template.steps.length,
  };
}

export function toCommitInput(preview: FlowPreview, draftId?: string | null): FlowCommitInput {
  return {
    title: preview.title,
    state: preview.state,
    tags: preview.tags,
    blocks: preview.blocks,
    relations: preview.relations,
    extra: preview.extra,
    draft_id: draftId ?? null,
  };
}
