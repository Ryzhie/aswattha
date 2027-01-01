// Lifecycle states, transition rules (L1–L5), and typed relations.
// Mirrors crates/aswattha-core/src/state.rs so the editor and practice screens
// can explain every rule before the backend enforces it.

import { STATE_LABEL } from "../lib/format";
import type { NoteState } from "../lib/types";

export const STATES: NoteState[] = ["fleeting", "literature", "developing", "permanent", "evergreen", "archived"];

export const STATE_MEANING: Record<NoteState, string> = {
  fleeting: "Raw, rough, or just captured",
  literature: "A stream about a source, in your own words",
  developing: "An idea being built",
  permanent: "You would defend its kernel and can rebuild it from blank",
  evergreen: "Retained across a return and reused in two contexts",
  archived: "Withdrawn or superseded — still searchable",
};

const RANK: Record<NoteState, number> = {
  fleeting: 0,
  literature: 1,
  developing: 2,
  permanent: 3,
  evergreen: 4,
  archived: -1,
};

export interface StateEvidence {
  returnsPassed: boolean;
  contexts: number;
}

export interface Relation {
  kind: string;
  target: string;
}

export interface RelationType {
  id: string;
  label: string;
  group: string;
  hint: string;
}

export const RELATION_TYPES: RelationType[] = [
  { id: "supports", label: "supports", group: "evidential", hint: "A is evidence for B" },
  { id: "grounds", label: "grounds", group: "logical", hint: "A is the reason B rests on" },
  { id: "derives", label: "derives", group: "logical", hint: "B follows from A" },
  { id: "contrasts", label: "contrasts", group: "dialectical", hint: "A is a counterpoint to B" },
  { id: "contradicts", label: "contradicts", group: "dialectical", hint: "A and B cannot both be true" },
  { id: "questions", label: "questions", group: "dialectical", hint: "A raises a doubt about B" },
  { id: "answers", label: "answers", group: "dialectical", hint: "A answers the question B" },
  { id: "exemplifies", label: "exemplifies", group: "conceptual", hint: "A is an example of B" },
  { id: "causes", label: "causes", group: "conceptual", hint: "A brings B about" },
  { id: "prerequisite-of", label: "prerequisite-of", group: "learning", hint: "B needs A first" },
  { id: "used-by", label: "used-by", group: "learning", hint: "B depends on A" },
  { id: "generalises", label: "generalises", group: "learning", hint: "A is the general form of B" },
  { id: "special-case-of", label: "special-case-of", group: "learning", hint: "A is a special case of B" },
  { id: "refines", label: "refines", group: "associative", hint: "A sharpens or narrows B" },
  { id: "extends", label: "extends", group: "associative", hint: "A continues or develops B" },
  { id: "same", label: "same", group: "associative", hint: "The same idea in another context" },
  { id: "cites", label: "cites", group: "provenance", hint: "A derives from source B" },
];

export const RELATION_GROUPS = ["evidential", "logical", "dialectical", "conceptual", "learning", "associative", "provenance"];

export function relationHint(kind: string): string {
  return RELATION_TYPES.find((r) => r.id === kind)?.hint ?? "custom relation";
}

export function relationsFromExtra(extra: Record<string, unknown> | null | undefined): Relation[] {
  const out: Relation[] = [];
  const rel = extra?.relations;
  if (!rel || typeof rel !== "object" || Array.isArray(rel)) return out;
  for (const [kind, value] of Object.entries(rel as Record<string, unknown>)) {
    const k = kind.trim();
    if (!k) continue;
    if (typeof value === "string" && value.trim()) out.push({ kind: k, target: value.trim() });
    else if (Array.isArray(value)) {
      for (const v of value) {
        if (typeof v === "string" && v.trim()) out.push({ kind: k, target: v.trim() });
      }
    }
  }
  return out;
}

export function relationsMapJson(relations: Relation[]): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const r of relations) {
    const k = r.kind.trim();
    const t = r.target.trim();
    if (!k || !t) continue;
    const list = (map[k] ??= []);
    if (!list.includes(t)) list.push(t);
  }
  return map;
}

function extraStr(extra: Record<string, unknown> | null | undefined, key: string): string | null {
  const v = extra?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function extraNonempty(extra: Record<string, unknown> | null | undefined, key: string): boolean {
  const v = extra?.[key];
  if (typeof v === "string") return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "boolean") return v;
  if (v && typeof v === "object") return Object.keys(v as object).length > 0;
  return typeof v === "number";
}

export function hasKernel(extra: Record<string, unknown> | null | undefined): boolean {
  return !!extraStr(extra, "kernel") || !!extraStr(extra, "claim");
}

export function hasSource(extra: Record<string, unknown> | null | undefined, tags: string[] = []): boolean {
  return (
    !!extraStr(extra, "source") ||
    extraNonempty(extra, "sources") ||
    !!extraStr(extra, "source_url") ||
    tags.some((t) => t.toLowerCase() === "source")
  );
}

export function hasRelations(extra: Record<string, unknown> | null | undefined): boolean {
  return relationsFromExtra(extra).length > 0 || extraNonempty(extra, "related");
}

export function hasWikilink(body: string): boolean {
  return body.includes("[[") && body.includes("]]");
}

function words(body: string): number {
  return body.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export interface TransitionCheck {
  allowed: boolean;
  /** The rule that applies, or the reason it is blocked. */
  rule: string;
}

/** Check the rules for moving a note to `to` (L1–L5, mirroring core). */
export function checkTransition(opts: {
  from: NoteState;
  to: NoteState;
  extra?: Record<string, unknown> | null;
  tags?: string[];
  body?: string;
  evidence?: StateEvidence;
}): TransitionCheck {
  const { from, to } = opts;
  const extra = opts.extra ?? {};
  const body = opts.body ?? "";
  const evidence = opts.evidence ?? { returnsPassed: false, contexts: 0 };
  if (from === to) return { allowed: true, rule: "Already there." };
  if (to === "archived") return { allowed: true, rule: "Archiving is not deletion — the stream stays searchable and linked." };
  if (RANK[from] >= 0 && RANK[to] >= 0 && RANK[to] < RANK[from]) {
    return { allowed: true, rule: "Demotion is always allowed; the stream keeps its history." };
  }
  switch (to) {
    case "fleeting":
      return { allowed: true, rule: "Fleeting accepts anything — raw, rough, or just captured." };
    case "literature": {
      if (!hasSource(extra, opts.tags)) {
        return { allowed: false, rule: "Literature needs a source and a gloss in your own words — add a source first." };
      }
      if (words(body) < 4) {
        return { allowed: false, rule: "Literature needs a gloss in your own words — a quote alone is not a note." };
      }
      return { allowed: true, rule: "Source + own-words gloss present." };
    }
    case "developing": {
      if (hasKernel(extra) || hasRelations(extra) || hasWikilink(body) || evidence.contexts > 0) {
        return { allowed: true, rule: "Kernel or bond present." };
      }
      return { allowed: false, rule: "Developing needs a kernel or a bond — write a one-sentence kernel or add a relation first." };
    }
    case "permanent": {
      if (!hasKernel(extra)) {
        return { allowed: false, rule: "Permanent needs a claim you would defend — write the one sentence first." };
      }
      if (!(hasRelations(extra) || hasWikilink(body) || evidence.contexts > 0)) {
        return { allowed: false, rule: "Permanent needs at least one relation to the web — add a typed relation first." };
      }
      return { allowed: true, rule: "Claim + relation present." };
    }
    case "evergreen": {
      if (!evidence.returnsPassed) {
        return { allowed: false, rule: "Evergreen needs one spaced Return pass — run a claim return in Practice first." };
      }
      if (!(evidence.contexts >= 2 || extraNonempty(extra, "reuse"))) {
        return { allowed: false, rule: "Evergreen needs reuse in two contexts — link it from another stream first." };
      }
      return { allowed: true, rule: "Return passed + reused in two contexts." };
    }
    default:
      return { allowed: false, rule: "Unknown state." };
  }
}

export function extraString(extra: Record<string, unknown> | null | undefined, key: string): string {
  return extraStr(extra, key) ?? "";
}

// ----- state suggestion ----------------------------------------------------
// The evidence a note already carries implies the state it has earned. The
// UI shows this as one pill with its reason and a one-tap apply — never a
// form. The suggested state is always reachable through checkTransition.

export interface StateSuggestionInput {
  current?: NoteState;
  body: string;
  extra?: Record<string, unknown> | null;
  tags?: string[];
  links?: number;
  edits?: number;
  returnsPassed?: boolean;
}

export interface StateSuggestion {
  state: NoteState;
  /** "Developing — 6 links, edited 4 times" */
  label: string;
  reason: string;
  allowed: boolean;
  rule: string;
  evidence: {
    words: number;
    links: number;
    edits: number;
    relations: number;
    hasSource: boolean;
    hasKernel: boolean;
    returnsPassed: boolean;
  };
}

const STATE_LADDER: NoteState[] = ["evergreen", "permanent", "developing", "literature", "fleeting"];

/** Edits from block moments beyond the initial write plus state history. */
export function countEdits(blocks: { moment_count?: number }[] | undefined, extra?: Record<string, unknown> | null): number {
  const fromBlocks = (blocks ?? []).reduce((acc, b) => acc + Math.max(0, (b.moment_count ?? 1) - 1), 0);
  const history = Array.isArray(extra?.state_history) ? extra!.state_history.length : 0;
  return fromBlocks + history;
}

function plural(n: number, one: string): string {
  return `${n} ${n === 1 ? one : one + "s"}`;
}

function stateReason(state: NoteState, e: StateSuggestion["evidence"]): string {
  const linkPart = e.links > 0 ? plural(e.links, "link") : "";
  const editPart = e.edits > 0 ? `edited ${plural(e.edits, "time")}` : "";
  const wordPart = plural(e.words, "word");
  switch (state) {
    case "evergreen":
      return ["Return passed", linkPart || plural(e.relations, "typed relation")].filter(Boolean).join(", ");
    case "permanent":
      return (
        [e.hasKernel ? "claim written" : "", linkPart || (e.relations ? plural(e.relations, "typed relation") : ""), editPart]
          .filter(Boolean)
          .slice(0, 3)
          .join(", ") || wordPart
      );
    case "developing": {
      const parts = [linkPart, editPart];
      if (!parts[0]) parts.unshift(e.hasKernel ? "claim written" : wordPart);
      return parts.filter(Boolean).join(", ");
    }
    case "literature":
      return ["source recorded", wordPart, editPart].filter(Boolean).join(", ");
    case "fleeting":
      return [wordPart, e.links === 0 ? "no links yet" : ""].filter(Boolean).join(", ");
    case "archived":
      return "withdrawn or superseded";
  }
}

export function suggestState(input: StateSuggestionInput): StateSuggestion {
  const body = input.body ?? "";
  const extra = input.extra ?? {};
  const tags = input.tags ?? [];
  const current = input.current;
  const wordTotal = words(body);
  const links = Math.max(0, input.links ?? 0);
  const edits = Math.max(0, input.edits ?? 0);
  const rels = relationsFromExtra(extra).length;
  const hasSrc = hasSource(extra, tags) || /^\s*(source|reading)\s*:/im.test(body);
  const kernel = hasKernel(extra) || /^\s*(claim|kernel)\s*:/im.test(body);
  const wiki = hasWikilink(body);
  const returnsPassed = !!input.returnsPassed;
  const evidence: StateSuggestion["evidence"] = {
    words: wordTotal,
    links,
    edits,
    relations: rels,
    hasSource: hasSrc,
    hasKernel: kernel,
    returnsPassed,
  };

  let earned: NoteState;
  if (returnsPassed && links >= 2) earned = "evergreen";
  else if (kernel && (rels > 0 || wiki || links > 0) && wordTotal >= 20) earned = "permanent";
  else if (hasSrc && wordTotal >= 4) earned = "literature";
  else if (kernel || rels > 0 || wiki || links > 0 || wordTotal >= 40) earned = "developing";
  else earned = "fleeting";

  const check = (to: NoteState) =>
    checkTransition({
      from: current ?? to,
      to,
      extra,
      tags,
      body,
      evidence: { returnsPassed, contexts: links },
    });

  let chosen: NoteState = earned;
  let verdict = check(earned);
  if (!verdict.allowed) {
    const start = Math.max(0, STATE_LADDER.indexOf(earned));
    for (let i = start; i < STATE_LADDER.length; i++) {
      const cand = STATE_LADDER[i];
      const v = check(cand);
      if (v.allowed) {
        chosen = cand;
        verdict = v;
        break;
      }
    }
  }
  if (current === "archived" && chosen !== "archived") {
    chosen = "archived";
    verdict = { allowed: true, rule: "Archived — withdrawn or superseded, still searchable." };
  }
  const reason = stateReason(chosen, evidence);
  return { state: chosen, label: `${STATE_LABEL[chosen]} — ${reason}`, reason, allowed: verdict.allowed, rule: verdict.rule, evidence };
}
