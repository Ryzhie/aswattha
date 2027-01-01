// Thought-stream sigils — framework §11. A block's kind is metadata on the
// block (mirrors `aswattha_core::model::BlockKind`); the sigil is only parsed
// from typed text (drafts, edits) and rendered for the markdown projection.

export type BlockKind =
  | "plain"
  | "branch"
  | "branch_span"
  | "question"
  | "claim"
  | "definition"
  | "evidence"
  | "quote"
  | "contrast"
  | "fleeting"
  | "aside"
  | "step"
  | "heading";

export interface SigilDef {
  kind: BlockKind;
  sigil: string;
  label: string;
  /** One-line meaning shown in the sigil menu. */
  meaning: string;
  /** Key hint in the sigil menu (1–9). */
  hotkey?: string;
  hue: string;
}

export const SIGILS: SigilDef[] = [
  { kind: "branch", sigil: ">", label: "Branch", meaning: "child chain off the previous note", hotkey: "1", hue: "sky" },
  { kind: "question", sigil: "?", label: "Question", meaning: "open question", hotkey: "2", hue: "violet" },
  { kind: "claim", sigil: "!", label: "Claim", meaning: "assertion to defend", hotkey: "3", hue: "accent" },
  { kind: "definition", sigil: "=", label: "Definition", meaning: "X = Y; definition or equivalence", hotkey: "4", hue: "sky" },
  { kind: "evidence", sigil: "+", label: "Evidence", meaning: "supporting evidence or example", hotkey: "5", hue: "green" },
  { kind: "contrast", sigil: "/", label: "Contrast", meaning: "counterpoint or contradiction", hotkey: "6", hue: "rose" },
  { kind: "fleeting", sigil: "~", label: "Fleeting", meaning: "tentative or half-formed", hotkey: "7", hue: "amber" },
  { kind: "aside", sigil: "\\", label: "Aside", meaning: "tangent, parked thread", hotkey: "8", hue: "faint" },
  { kind: "step", sigil: "1.", label: "Step", meaning: "ordered step in a chain", hotkey: "9", hue: "teal" },
];

const BRANCH_SPAN: SigilDef = {
  kind: "branch_span",
  sigil: ">>",
  label: "Branch span",
  meaning: "branch off a specific grain or shoot",
  hue: "sky",
};

const HEADING: SigilDef = { kind: "heading", sigil: "#", label: "Heading", meaning: "section heading", hue: "sky" };
const QUOTE: SigilDef = { kind: "quote", sigil: "“", label: "Quote", meaning: "a passage borrowed from a source", hue: "amber" };
const PLAIN: SigilDef = { kind: "plain", sigil: "", label: "Plain", meaning: "ordinary note", hue: "faint" };

const SIGIL_BY_KIND = new Map<BlockKind, SigilDef>(
  [...SIGILS, BRANCH_SPAN, HEADING, QUOTE, PLAIN].map((s) => [s.kind, s]),
);

export function sigilDef(kind: BlockKind): SigilDef | null {
  return SIGIL_BY_KIND.get(kind) ?? null;
}

const KIND_ALIASES: Record<string, BlockKind> = {
  plain: "plain",
  text: "plain",
  branch: "branch",
  branch_span: "branch_span",
  "branch-span": "branch_span",
  branchspan: "branch_span",
  span: "branch_span",
  question: "question",
  claim: "claim",
  definition: "definition",
  define: "definition",
  def: "definition",
  evidence: "evidence",
  example: "evidence",
  quote: "quote",
  quotation: "quote",
  quoted: "quote",
  contrast: "contrast",
  counter: "contrast",
  fleeting: "fleeting",
  aside: "aside",
  step: "step",
  heading: "heading",
  head: "heading",
};

export function parseBlockKind(raw: string | null | undefined): BlockKind | null {
  if (!raw) return null;
  return KIND_ALIASES[raw.trim().toLowerCase()] ?? null;
}

/** Sigil string for a kind (without the trailing space). */
export function sigilOf(kind: BlockKind, step?: number | null): string {
  if (kind === "plain") return "";
  if (kind === "heading") return "#";
  if (kind === "step") return `${Math.max(1, Math.min(9, step ?? 1))}.`;
  return sigilDef(kind)?.sigil ?? "";
}

export interface ParsedSigil {
  kind: BlockKind;
  sigil: string;
  label: string;
  body: string;
  step: number | null;
  /** UTF-16 length of the sigil + space prefix in the raw text. */
  prefixLength: number;
}

const EMPTY: ParsedSigil = { kind: "plain", sigil: "", label: "Plain", body: "", step: null, prefixLength: 0 };

function matchPrefix(text: string, prefix: string): string | null {
  if (!text.startsWith(prefix)) return null;
  const rest = text.slice(prefix.length);
  if (rest === "" || /^\s/.test(rest)) return rest.replace(/^[ \t]/, "");
  return null;
}

/** Read the leading sigil off a block's Markdown text (typed drafts/edits). */
export function parseSigil(text: string): ParsedSigil {
  const heading = /^(#{1,6})(?:[ \t]+|$)/.exec(text);
  if (heading) {
    const prefixLength = heading[0].length;
    return {
      kind: "heading",
      sigil: heading[1],
      label: "Heading",
      body: text.slice(prefixLength),
      step: null,
      prefixLength,
    };
  }
  // Longest sigils first so `>>` beats `>`.
  const candidates: Array<[BlockKind, string]> = [
    ["branch_span", ">>"],
    ["branch", ">"],
    ["question", "?"],
    ["claim", "!"],
    ["definition", "="],
    ["evidence", "+"],
    ["quote", "“"],
    ["contrast", "/"],
    ["fleeting", "~"],
    ["aside", "\\"],
  ];
  for (const [kind, sigil] of candidates) {
    const body = matchPrefix(text, sigil);
    if (body !== null) {
      const def = sigilDef(kind)!;
      return {
        kind,
        sigil,
        label: def.label,
        body,
        step: null,
        prefixLength: text.length - body.length,
      };
    }
  }
  const step = /^([1-9])\.(?:[ \t]+|$)/.exec(text);
  if (step) {
    const prefixLength = step[0].length;
    return {
      kind: "step",
      sigil: `${step[1]}.`,
      label: "Step",
      body: text.slice(prefixLength),
      step: Number(step[1]),
      prefixLength,
    };
  }
  return { ...EMPTY, body: text, prefixLength: 0 };
}

export interface BlockSigilSource {
  text: string;
  kind?: string | null;
  step?: number | null;
}

/** Effective kind of a block: core metadata first, then leading text. */
export function blockKind(block: BlockSigilSource): BlockKind {
  const meta = parseBlockKind(block.kind);
  if (meta) return meta;
  return parseSigil(block.text).kind;
}

export function blockStep(block: BlockSigilSource): number | null {
  if (block.step != null) return block.step;
  const kind = blockKind(block);
  if (kind === "step") return parseSigil(block.text).step ?? 1;
  return null;
}

/** Sigil text shown in the block's kind chip ("" for plain). */
export function blockSigil(block: BlockSigilSource): string {
  const kind = blockKind(block);
  if (kind === "heading") return parseSigil(block.text).sigil || "#";
  if (kind === "step") return sigilOf("step", blockStep(block));
  return sigilOf(kind, blockStep(block));
}

const PREFIX_KINDS: Array<[RegExp, BlockKind]> = [
  [/^claim\s*:/i, "claim"],
  [/^definition\s*:/i, "definition"],
  [/^def\s*:/i, "definition"],
  [/^evidence\s*:/i, "evidence"],
  [/^example\s*:/i, "evidence"],
  [/^contrast\s*:/i, "contrast"],
  [/^counter\s*:/i, "contrast"],
  [/^aside\s*:/i, "aside"],
  [/^question\s*:/i, "question"],
];

/**
 * Infer a block's kind from what was typed: an explicit leading sigil wins,
 * then content cues (a trailing `?` is a question, `claim:`/`=` prefixes, …).
 */
const CONTRAST_STARTS = [
  "but",
  "yet",
  "however",
  "vs",
  "not",
  "instead",
  "unlike",
  "on the one hand",
  "on one hand",
  "on the other hand",
  "in contrast",
  "by contrast",
  "conversely",
  "nevertheless",
  "nonetheless",
  "whereas",
  "although",
  "though",
  "even though",
  "despite",
  "that said",
  "still",
];

const FLEETING_STARTS = ["maybe", "perhaps", "possibly", "might"];
const STEP_STARTS = ["first", "second", "third", "then", "next", "finally", "lastly", "step"];

const STRUCTURE_VERBS = new Set([
  "is", "are", "was", "were", "am", "be", "been", "being", "has", "have", "had", "do", "does",
  "did", "can", "could", "will", "would", "should", "may", "might", "must", "shall", "means",
  "gives", "needs", "becomes", "says", "shows", "proves", "requires", "depends", "creates",
  "produces", "leads", "follows", "holds", "keeps", "turns", "grows", "works", "fails",
  "holds", "causes", "results", "increases", "reduces", "improves", "hurts", "helps",
  "prevents", "allows", "enables", "protects", "damages", "raises", "lowers",
]);

function startsWord(lower: string, cue: string): boolean {
  if (!lower.startsWith(cue)) return false;
  const next = lower[cue.length];
  return next === undefined || !/[a-z0-9]/.test(next);
}

function hasStructureVerb(lower: string): boolean {
  for (const token of lower.split(/[^a-z0-9']+/)) {
    if (!token) continue;
    if (STRUCTURE_VERBS.has(token)) return true;
    if (token.length > 3 && token.endsWith("s") && !/(ss|us|is)$/.test(token)) return true;
    if (token.length > 4 && token.endsWith("ed")) return true;
  }
  return false;
}

/** A single `~` marks a half-formed thought; `~~text~~` is a strikethrough mark. */
function hasLoneTilde(t: string): boolean {
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== "~") continue;
    if (t[i - 1] !== "~" && t[i + 1] !== "~") return true;
  }
  return false;
}

function looksLikeDefinition(lower: string): boolean {
  if (lower.includes(" means ") || lower.includes(" is defined as ") || lower.includes(" refers to ")) return true;
  for (const sep of [" is a ", " is an ", " is the "]) {
    const idx = lower.indexOf(sep);
    if (idx > 0) {
      const left = lower.slice(0, idx).trim();
      if (left && left.split(/\s+/).length <= 4 && !hasStructureVerb(left)) return true;
    }
  }
  const areIdx = lower.indexOf(" are ");
  if (areIdx > 0) {
    const left = lower.slice(0, areIdx).trim();
    if (left && left.split(/\s+/).length <= 3 && !hasStructureVerb(left)) return true;
  }
  return false;
}

/**
 * Infer a block's kind from what was typed: the same cue table as
 * `links::infer_kind` in the Rust core (W59 — one inference engine), so the
 * demo and the app give a sentence the same form.
 */
export function inferKind(text: string): BlockKind {
  const parsed = parseSigil(text);
  if (parsed.kind !== "plain") return parsed.kind;
  const trimmed = text.trim();
  if (!trimmed) return "plain";
  for (const [re, kind] of PREFIX_KINDS) {
    if (re.test(trimmed)) return kind;
  }
  if (trimmed.startsWith("=")) return "definition";
  const lower = trimmed.replace(/[’‘]/g, "'").replace(/[“”]/g, '"').toLowerCase();
  // W98 — a leading contrastive connective sets the tone even in a question
  // ("but, is it even useful in the end?"): it is a contrast, not just a question.
  if (/\?$/.test(trimmed)) {
    return CONTRAST_STARTS.some((c) => startsWord(lower, c)) ? "contrast" : "question";
  }
  if (trimmed.startsWith("# ")) return "heading";
  if (looksLikeDefinition(lower) && !lower.includes(", not ") && !FLEETING_STARTS.some((c) => startsWord(lower, c))) return "definition";
  if (trimmed.startsWith("“") || trimmed.startsWith('"') || trimmed.startsWith("«")) return "evidence";
  if (CONTRAST_STARTS.some((c) => startsWord(lower, c))) return "contrast";
  if (lower.includes(", not ") || lower.includes(" — it's ") || lower.includes(" — it’s ")) return "contrast";
  if (FLEETING_STARTS.some((c) => startsWord(lower, c)) || hasLoneTilde(trimmed)) return "fleeting";
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) return "aside";
  if (/^\d{1,2}[.)]\s+\S/.test(trimmed) || STEP_STARTS.some((c) => startsWord(lower, c))) return "step";
  if (/^\t|^>\s|^↳/.test(text)) return "branch";
  const words = trimmed.split(/\s+/).length;
  if (words >= 5 && hasStructureVerb(lower)) return "claim";
  return "plain";
}

/** Live kind while typing: an inferred cue wins over the stored kind. */
export function liveKindOf(text: string, stored: BlockKind = "plain"): BlockKind {
  const inferred = inferKind(text);
  return inferred !== "plain" ? inferred : stored;
}

/** Block text without its sigil prefix (headings keep hashes in `text`). */
export function blockBody(block: BlockSigilSource): string {
  const kind = blockKind(block);
  if (kind === "heading") return parseSigil(block.text).body;
  return block.text;
}

/** Strip any existing sigil, then prepend `kind`'s sigil (for draft text). */
export function applySigil(text: string, kind: BlockKind): string {
  const parsed = parseSigil(text);
  const body = parsed.kind === "plain" ? text : parsed.body;
  if (kind === "plain") return body;
  if (kind === "heading") return `# ${body}`;
  if (kind === "step") return `1. ${body}`;
  const def = sigilDef(kind);
  if (!def) return body;
  return `${def.sigil} ${body}`;
}

/** Sigil menu items (9, in the framework's order) for the empty-block menu. */
export const SIGIL_MENU = SIGILS;
