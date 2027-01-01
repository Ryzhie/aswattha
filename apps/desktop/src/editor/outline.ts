// Markdown outline projection — mirrors `aswattha-core/src/markdown.rs`
// (`parse_outline`, `render_outline`, `render_blocks`). Blocks carry framework
// §11 sigils and 2-space indentation per depth; plain blocks whose text starts
// with a sigil pattern are escaped with a leading backslash.

import { parseBlockKind, sigilOf, type BlockKind } from "./sigils";

export interface OutlineBlock {
  text: string;
  depth: number;
  kind: BlockKind;
  step?: number | null;
  branch_marker?: BlockKind | null;
}

interface ParsedPrefix {
  depth: number;
  kind: BlockKind;
  step: number | null;
  branch_marker: BlockKind | null;
  content: string;
}

function fenceInfo(line: string): { ch: string; len: number } | null {
  const trimmed = line.trimStart();
  const first = trimmed[0];
  if (first !== "`" && first !== "~") return null;
  let len = 1;
  while (trimmed[len] === first) len++;
  if (len < 3) return null;
  if (first === "`" && trimmed.slice(len).includes("`")) return null;
  return { ch: first, len };
}

function isClosingFence(line: string, ch: string, minLen: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < minLen) return false;
  let len = 0;
  while (trimmed[len] === ch) len++;
  return len >= minLen && trimmed.slice(len).trim() === "";
}

export function isAtxHeading(line: string): boolean {
  const trimmed = line.trimStart();
  let hashes = 0;
  while (trimmed[hashes] === "#") hashes++;
  if (hashes === 0 || hashes > 6) return false;
  const rest = trimmed.slice(hashes);
  return rest === "" || rest.startsWith(" ") || rest.startsWith("\t");
}

/** Title of an ATX heading block (`# Title` → `Title`), else null. */
export function headingText(text: string): string | null {
  const line = (text.split("\n")[0] ?? "").trimStart();
  let hashes = 0;
  while (line[hashes] === "#") hashes++;
  if (hashes < 1 || hashes > 6) return null;
  const rest = line.slice(hashes);
  if (!(rest === "" || rest.startsWith(" ") || rest.startsWith("\t"))) return null;
  const title = rest.trim().replace(/#+$/, "").trim();
  return title ? title : null;
}

function stripIndent(line: string): { depth: number; rest: string } {
  let spaces = 0;
  while (line[spaces] === " ") spaces++;
  const depth = Math.floor(spaces / 2);
  return { depth, rest: line.slice(depth * 2) };
}

function stripExactIndent(line: string, depth: number): string {
  const want = depth * 2;
  let spaces = 0;
  while (line[spaces] === " ") spaces++;
  return line.slice(Math.min(spaces, want));
}

function digitStepPrefix(s: string): { n: number; rest: string } | null {
  const d = s[0];
  if (!(d >= "1" && d <= "9")) return null;
  if (!s.startsWith(". ", 1)) return null;
  return { n: Number(d), rest: s.slice(3) };
}

function parseKindSigil(s: string): { kind: BlockKind; step: number | null; content: string } | null {
  const patterns: Array<[string, BlockKind]> = [
    ["? ", "question"],
    ["! ", "claim"],
    ["= ", "definition"],
    ["+ ", "evidence"],
    ["/ ", "contrast"],
    ["~ ", "fleeting"],
    ["\\ ", "aside"],
    ["“ ", "quote"],
  ];
  for (const [pat, kind] of patterns) {
    if (s.startsWith(pat)) return { kind, step: null, content: s.slice(pat.length) };
  }
  const step = digitStepPrefix(s);
  if (step) return { kind: "step", step: step.n, content: step.rest };
  return null;
}

function startsWithSigilPattern(s: string): boolean {
  return (
    s.startsWith(">> ") ||
    s.startsWith("> ") ||
    s.startsWith("? ") ||
    s.startsWith("! ") ||
    s.startsWith("= ") ||
    s.startsWith("+ ") ||
    s.startsWith("/ ") ||
    s.startsWith("~ ") ||
    s.startsWith("\\ ") ||
    s.startsWith("“ ") ||
    digitStepPrefix(s) !== null
  );
}

function parseLinePrefix(line: string): ParsedPrefix {
  const { depth, rest } = stripIndent(line);
  if (rest.startsWith("\\")) {
    const after = rest.slice(1);
    if (startsWithSigilPattern(after) || isAtxHeading(after) || after.startsWith("\\")) {
      return { depth, kind: "plain", step: null, branch_marker: null, content: after };
    }
  }
  let branchMarker: BlockKind | null = null;
  let rem = rest;
  if (rem.startsWith(">> ")) {
    branchMarker = "branch_span";
    rem = rem.slice(3);
  } else if (rem.startsWith("> ")) {
    branchMarker = "branch";
    rem = rem.slice(2);
  }
  if (branchMarker) {
    if (isAtxHeading(rem)) {
      return { depth, kind: "heading", step: null, branch_marker: branchMarker, content: rem };
    }
    const kindSigil = parseKindSigil(rem);
    if (kindSigil) {
      return { depth, kind: kindSigil.kind, step: kindSigil.step, branch_marker: branchMarker, content: kindSigil.content };
    }
    return { depth, kind: branchMarker, step: null, branch_marker: branchMarker, content: rem };
  }
  if (isAtxHeading(rest)) {
    return { depth, kind: "heading", step: null, branch_marker: null, content: rest };
  }
  const kindSigil = parseKindSigil(rest);
  if (kindSigil) {
    return { depth, kind: kindSigil.kind, step: kindSigil.step, branch_marker: null, content: kindSigil.content };
  }
  return { depth, kind: "plain", step: null, branch_marker: null, content: rest };
}

function resolveDepth(parsed: ParsedPrefix, prevDepth: number, seenAny: boolean): number {
  if (parsed.depth > 0) return parsed.depth;
  if (parsed.branch_marker && seenAny) return prevDepth + 1;
  return 0;
}

export function parseOutline(body: string): OutlineBlock[] {
  const normalized = body.replace(/\r\n/g, "\n");
  const blocks: OutlineBlock[] = [];
  let currentLines: string[] = [];
  let currentMeta: ParsedPrefix | null = null;
  let currentDepth = 0;
  let fence: { ch: string; len: number } | null = null;
  let prevDepth = 0;
  let seenAny = false;

  const flush = () => {
    while (currentLines.length && currentLines[currentLines.length - 1].trim() === "") currentLines.pop();
    while (currentLines.length && currentLines[0].trim() === "") currentLines.shift();
    const meta = currentMeta;
    currentMeta = null;
    if (meta && currentLines.length) {
      const text = currentLines.join("\n");
      if (text.trim()) {
        blocks.push({
          text,
          depth: meta.depth,
          kind: meta.kind,
          step: meta.step,
          branch_marker: meta.branch_marker,
        });
        prevDepth = meta.depth;
        seenAny = true;
      }
    }
    currentLines = [];
  };

  for (const line of normalized.split("\n")) {
    if (fence) {
      const stripped = stripExactIndent(line, currentDepth);
      currentLines.push(stripped);
      if (isClosingFence(stripped, fence.ch, fence.len)) fence = null;
      continue;
    }
    const parsed = parseLinePrefix(line);
    if (parsed.content.trim() === "" && !parsed.branch_marker) {
      flush();
      continue;
    }
    if (parsed.branch_marker && parsed.content.trim() === "") {
      flush();
      continue;
    }
    if (parsed.kind !== "plain" || parsed.branch_marker) flush();
    const open = fenceInfo(parsed.content);
    if (open) {
      if (!currentMeta) {
        const d = resolveDepth(parsed, prevDepth, seenAny);
        currentDepth = d;
        currentMeta = { ...parsed, depth: d };
      }
      currentLines.push(parsed.content);
      fence = open;
      continue;
    }
    if (parsed.kind === "heading") {
      flush();
      const d = resolveDepth(parsed, prevDepth, seenAny);
      blocks.push({
        text: parsed.content,
        depth: d,
        kind: "heading",
        step: null,
        branch_marker: parsed.branch_marker,
      });
      prevDepth = d;
      seenAny = true;
      continue;
    }
    if (!currentMeta) {
      const d = resolveDepth(parsed, prevDepth, seenAny);
      currentDepth = d;
      currentMeta = { ...parsed, depth: d };
      currentLines.push(parsed.content);
    } else {
      currentLines.push(stripExactIndent(line, currentDepth));
    }
  }
  flush();
  return blocks;
}

function plainNeedsEscape(firstLine: string): boolean {
  return (
    isAtxHeading(firstLine) ||
    startsWithSigilPattern(firstLine) ||
    (firstLine.startsWith("\\") && (startsWithSigilPattern(firstLine.slice(1)) || firstLine.slice(1).startsWith("\\")))
  );
}

export function sigilForOutlineBlock(block: { text: string; kind: BlockKind; step?: number | null }): string {
  if (block.kind === "plain") {
    const first = block.text.split("\n")[0] ?? "";
    return plainNeedsEscape(first) ? "\\" : "";
  }
  if (block.kind === "heading") return "";
  const sigil = sigilOf(block.kind, block.step);
  return sigil ? `${sigil} ` : "";
}

export function renderOutline(blocks: Array<{ text: string; depth: number; kind?: string | null; step?: number | null }>): string {
  if (!blocks.length) return "";
  const items: OutlineBlock[] = blocks.map((b) => {
    const kind = parseBlockKind(b.kind) ?? (headingText(b.text) ? "heading" : "plain");
    return { text: b.text, depth: Math.max(0, b.depth), kind, step: b.step ?? null };
  });
  const rendered = items.map((b) => {
    const indent = "  ".repeat(b.depth);
    const sigil = sigilForOutlineBlock(b);
    const lines = b.text.split("\n");
    const first = lines[0] ?? "";
    let out = `${indent}${sigil}${first}`;
    for (let i = 1; i < lines.length; i++) {
      out += "\n";
      if (lines[i] !== "") out += indent + lines[i];
    }
    return out;
  });
  return `${rendered.join("\n\n")}\n`;
}

export function renderBlocks(texts: string[]): string {
  return renderOutline(texts.map((text) => ({ text, depth: 0 })));
}

/**
 * Derive parent links from outline depths using an outline stack. A depth
 * that skips a level clamps to the previous block as parent.
 */
export function parentsFromDepths(depths: number[]): Array<number | null> {
  const parents: Array<number | null> = [];
  const stack: number[] = [];
  for (let i = 0; i < depths.length; i++) {
    const d = Math.max(0, depths[i]);
    while (stack.length > d) stack.pop();
    if (d === 0) {
      parents.push(null);
    } else {
      parents.push(stack.length ? stack[stack.length - 1] : null);
    }
    if (stack.length === d) stack.push(i);
    else if (stack.length > d) {
      stack.length = d;
      stack.push(i);
    } else {
      stack.push(i);
    }
  }
  return parents;
}
