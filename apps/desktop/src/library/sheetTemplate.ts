// Field Sheet template and text-sheet parser — the browser-side twin of
// `crates/aswattha-core/src/fields.rs` so the demo backend and the capture
// preview can render and parse without a vault on disk.

import type { ParsedSheet, SheetBlock, SheetLine, SheetPaper } from "../lib/types";

export const PAPER: Record<SheetPaper, { w: number; h: number; label: string }> = {
  a6: { w: 105, h: 148, label: "A6 · card" },
  a5: { w: 148, h: 210, label: "A5 · half letter" },
  a4: { w: 210, h: 297, label: "A4 · full page" },
};

export const SHEET_MARGIN_MM = 8;
export const SHEET_GUTTER_MM = 12;
export const SHEET_INDENT_MM = 6;
export const SHEET_LINE_MM = 8;
export const SHEET_LINES_PER_BLOCK = 3;
export const LOW_CONFIDENCE_THRESHOLD = 62;

export interface SigilInfo {
  sigil: string;
  kind: string;
  label: string;
  meaning: string;
  hue: string;
}

export const SIGILS: SigilInfo[] = [
  { sigil: ">", kind: "branch", label: "Branch", meaning: "child chain off the previous note", hue: "sky" },
  { sigil: "?", kind: "question", label: "Question", meaning: "open question", hue: "amber" },
  { sigil: "!", kind: "claim", label: "Claim", meaning: "assertion to defend", hue: "rose" },
  { sigil: "=", kind: "definition", label: "Definition", meaning: "definition or equivalence", hue: "violet" },
  { sigil: "+", kind: "evidence", label: "Evidence", meaning: "supporting evidence or example", hue: "green" },
  { sigil: "/", kind: "contrast", label: "Contrast", meaning: "counterpoint or contradiction", hue: "rose" },
  { sigil: "~", kind: "fleeting", label: "Quick note", meaning: "tentative, half-formed", hue: "dim" },
  { sigil: "\\", kind: "aside", label: "Aside", meaning: "tangent, parked thread", hue: "dim" },
  { sigil: "1–9", kind: "step", label: "Step", meaning: "ordered step in a chain", hue: "sky" },
];

export function blockKindLabel(kind: string): string {
  switch (kind) {
    case "branch":
      return "Branch";
    case "branch_span":
      return "Branch span";
    case "question":
      return "Question";
    case "claim":
      return "Claim";
    case "definition":
      return "Definition";
    case "evidence":
      return "Evidence";
    case "contrast":
      return "Contrast";
    case "fleeting":
      return "Quick note";
    case "aside":
      return "Aside";
    case "step":
      return "Step";
    case "heading":
      return "Heading";
    default:
      return "Plain";
  }
}

export function blockKindHue(kind: string): string {
  const hit = SIGILS.find((s) => s.kind === kind);
  if (hit) return hit.hue;
  if (kind === "branch_span") return "sky";
  return "dim";
}

export function blockKindSigil(kind: string, step?: number | null): string {
  switch (kind) {
    case "branch":
      return ">";
    case "branch_span":
      return ">>";
    case "question":
      return "?";
    case "claim":
      return "!";
    case "definition":
      return "=";
    case "evidence":
      return "+";
    case "contrast":
      return "/";
    case "fleeting":
      return "~";
    case "aside":
      return "\\";
    case "step":
      return `${step ?? 1}.`;
    default:
      return "";
  }
}

/** Render the printable Field Sheet template as a standalone SVG (mm units). */
export function renderTemplateSvg(paper: SheetPaper): string {
  const { w, h } = PAPER[paper] ?? PAPER.a5;
  const m = SHEET_MARGIN_MM;
  const gutter = SHEET_GUTTER_MM;
  const headerH = 19;
  const headerTop = m;
  const headerBottom = m + headerH;
  const footerH = 14;
  const footerTop = h - m - footerH;
  const mainX = m + gutter + 4;
  const mainRight = w - m;
  const boxW = Math.min(44, (w - 2 * m - 12) / 2);
  const boxH = 12;
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">`);
  parts.push(`  <rect x="0" y="0" width="${w}" height="${h}" fill="#fffdf8"/>`);
  parts.push(`  <g fill="none" stroke="#1a1712" stroke-width="0.35" font-family="Archivo, Helvetica, Arial, sans-serif">`);
  parts.push(`    <rect x="${m}" y="${m}" width="${(w - 2 * m).toFixed(2)}" height="${(h - 2 * m).toFixed(2)}" rx="1.2"/>`);
  parts.push(`    <rect x="${m}" y="${headerTop}" width="${boxW.toFixed(2)}" height="${boxH}" rx="1.2"/>`);
  parts.push(`    <rect x="${(w - m - boxW).toFixed(2)}" y="${headerTop}" width="${boxW.toFixed(2)}" height="${boxH}" rx="1.2"/>`);
  parts.push(`    <text x="${m + 2.4}" y="${headerTop + 3.2}" font-size="2.3" fill="#6b6357" stroke="none" letter-spacing=".4">ID / ADDRESS</text>`);
  parts.push(`    <text x="${(w - m - boxW + 2.4).toFixed(2)}" y="${headerTop + 3.2}" font-size="2.3" fill="#6b6357" stroke="none" letter-spacing=".4">DATE</text>`);
  parts.push(`    <text x="${(w / 2).toFixed(2)}" y="${headerTop}" text-anchor="middle" font-size="2.6" fill="#1a1712" stroke="none" letter-spacing=".9" font-weight="600">ASWATTHA · FIELD SHEET</text>`);
  const legend = "> branch   ? question   ! claim   = definition   + evidence   / contrast   ~ quick note   \\ aside   1–9 step";
  parts.push(`    <text x="${m}" y="${(headerBottom + 3.4).toFixed(2)}" font-size="2.15" fill="#7e7466" stroke="none">${legend.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`);
  const bodyTop = headerBottom + 6;
  const bodyBottom = footerTop - 2;
  parts.push(`    <line x1="${m}" y1="${bodyTop}" x2="${m}" y2="${bodyBottom}"/>`);
  parts.push(`    <line x1="${m + gutter}" y1="${bodyTop}" x2="${m + gutter}" y2="${bodyBottom}"/>`);
  parts.push(`    <line x1="${mainRight}" y1="${bodyTop}" x2="${mainRight}" y2="${bodyBottom}"/>`);
  for (let i = 0; i < 3; i++) {
    const x = m + 3 + i * 3;
    parts.push(`    <line x1="${x}" y1="${bodyTop}" x2="${x}" y2="${bodyBottom}" stroke="#c9bfae" stroke-width="0.18" stroke-dasharray="1.1 1.6"/>`);
  }
  parts.push(`    <text x="${m + 2.2}" y="${bodyTop + 3}" font-size="1.8" fill="#8a7f6f" stroke="none" letter-spacing=".3">1 2 3</text>`);
  let y = bodyTop + 4;
  let lineIdx = 0;
  while (y <= bodyBottom - 1) {
    const boundary = lineIdx % SHEET_LINES_PER_BLOCK === 0;
    parts.push(
      `    <line x1="${mainX}" y1="${y.toFixed(2)}" x2="${mainRight}" y2="${y.toFixed(2)}" stroke="${boundary ? "#a89d8a" : "#e4dccd"}" stroke-width="${boundary ? "0.22" : "0.16"}"/>`,
    );
    y += SHEET_LINE_MM;
    lineIdx++;
  }
  for (let level = 1; level <= 3; level++) {
    const gx = mainX + SHEET_INDENT_MM * level;
    if (gx < mainRight - 6) {
      parts.push(`    <line x1="${gx.toFixed(2)}" y1="${bodyTop}" x2="${gx.toFixed(2)}" y2="${bodyBottom}" stroke="#ede6d9" stroke-width="0.14" stroke-dasharray="0.5 1.8"/>`);
    }
  }
  const footerMid = m + (w - 2 * m) * 0.62;
  parts.push(`    <rect x="${m}" y="${footerTop}" width="${(w - 2 * m).toFixed(2)}" height="${footerH}" rx="1.2"/>`);
  parts.push(`    <line x1="${footerMid.toFixed(2)}" y1="${footerTop}" x2="${footerMid.toFixed(2)}" y2="${footerTop + footerH}"/>`);
  parts.push(`    <text x="${m + 2.4}" y="${footerTop + 3.4}" font-size="2.3" fill="#6b6357" stroke="none" letter-spacing=".4">SOURCE · book / page / URL</text>`);
  parts.push(`    <text x="${(footerMid + 2.4).toFixed(2)}" y="${footerTop + 3.4}" font-size="2.3" fill="#6b6357" stroke="none" letter-spacing=".4">THREAD →</text>`);
  parts.push(`    <line x1="${m + 2.4}" y1="${footerTop + 10.2}" x2="${(footerMid - 2.4).toFixed(2)}" y2="${footerTop + 10.2}" stroke="#c9bfae" stroke-width="0.18"/>`);
  parts.push(`    <line x1="${(footerMid + 2.4).toFixed(2)}" y1="${footerTop + 10.2}" x2="${(w - m - 2.4).toFixed(2)}" y2="${footerTop + 10.2}" stroke="#c9bfae" stroke-width="0.18"/>`);
  parts.push(`  </g>`);
  parts.push(`</svg>`);
  return parts.join("\n") + "\n";
}

// ----- sheet text parsing ---------------------------------------------------

function parseSigilText(raw: string): { kind: string; step: number | null; content: string } | null {
  const t = raw.trim();
  if (t.startsWith(">> ")) return { kind: "branch_span", step: null, content: t.slice(3).trim() };
  if (t.startsWith("> ")) return { kind: "branch", step: null, content: t.slice(2).trim() };
  const pairs: Array<[string, string]> = [
    ["? ", "question"],
    ["! ", "claim"],
    ["= ", "definition"],
    ["+ ", "evidence"],
    ["/ ", "contrast"],
    ["~ ", "fleeting"],
    ["\\ ", "aside"],
  ];
  for (const [pat, kind] of pairs) {
    if (t.startsWith(pat)) return { kind, step: null, content: t.slice(pat.length).trim() };
  }
  const m = /^([1-9])[.)] (.*)$/.exec(t);
  if (m) return { kind: "step", step: Number(m[1]), content: m[2].trim() };
  return null;
}

function endsSentence(s: string): boolean {
  const t = s.trimEnd();
  if (!t) return true;
  const c = t[t.length - 1];
  return c === "." || c === "!" || c === "?" || c === ":" || c === ";";
}

/** Parse a plain-text transcription of a Field Sheet into blocks. */
export function parseSheetText(text: string): ParsedSheet {
  const raw = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines: SheetLine[] = [];
  const blocks: SheetBlock[] = [];
  let sourceRef: string | null = null;
  let sheetCode: string | null = null;
  let dateText: string | null = null;
  let current: SheetBlock | null = null;
  let prevBlank = true;
  let prevEnded = true;

  const flush = () => {
    if (current) {
      current.text = current.text.split(/\s+/).filter(Boolean).join(" ");
      if (current.text.trim()) blocks.push(current);
      current = null;
    }
  };

  raw.split("\n").forEach((rawLine, idx) => {
    const trimmedEnd = rawLine.replace(/\s+$/, "");
    const trimmed = trimmedEnd.trim();
    if (!trimmed) {
      flush();
      prevBlank = true;
      prevEnded = true;
      return;
    }
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("source:") || lower.startsWith("source ·") || lower.startsWith("src:")) {
      const idxColon = trimmed.indexOf(":");
      const after = (idxColon >= 0 ? trimmed.slice(idxColon + 1) : trimmed.replace(/^source/i, "")).trim();
      if (after && !sourceRef) sourceRef = after;
      prevBlank = false;
      return;
    }
    if (lower.startsWith("id:") || lower.startsWith("id / address:")) {
      const idxColon = trimmed.indexOf(":");
      if (idxColon >= 0) {
        const r = trimmed.slice(idxColon + 1).trim();
        if (r && !sheetCode) sheetCode = r;
      }
      prevBlank = false;
      return;
    }
    if (lower.startsWith("date:")) {
      const idxColon = trimmed.indexOf(":");
      if (idxColon >= 0) {
        const r = trimmed.slice(idxColon + 1).trim();
        if (r && !dateText) dateText = r;
      }
      prevBlank = false;
      return;
    }
    let spaces = 0;
    while (spaces < trimmedEnd.length && trimmedEnd[spaces] === " ") spaces++;
    const depth = Math.min(6, Math.floor(spaces / 2));

    if (depth > 0 && current) {
      const sig = parseSigilText(trimmed);
      if (sig) {
        const parentDepth = current.depth;
        const effDepth = sig.kind === "branch" || sig.kind === "branch_span" ? (depth > 0 ? depth : parentDepth + 1) : depth;
        flush();
        current = {
          kind: sig.kind,
          step: sig.step,
          depth: Math.min(6, effDepth),
          text: sig.content,
          sigil: trimmed.split(/\s+/)[0] ?? "",
          confidence: 100,
          low_confidence: false,
          facsimile: false,
          line_start: idx,
          line_end: idx,
        };
        lines.push({
          text: sig.content,
          y: idx,
          x: spaces * 8,
          width: 0,
          confidence: 100,
          sigil: current.sigil,
          depth: Math.min(6, effDepth),
        });
        prevBlank = false;
        prevEnded = endsSentence(sig.content);
        return;
      }
      if (current) {
        current.text += " " + trimmed;
        current.line_end = idx;
      }
      prevBlank = false;
      prevEnded = endsSentence(trimmed);
      return;
    }

    const sig = parseSigilText(trimmed);
    if (sig) {
      flush();
      const prevDepth = blocks.length ? blocks[blocks.length - 1].depth : 0;
      const effDepth = sig.kind === "branch" || sig.kind === "branch_span" ? (depth > 0 ? depth : Math.min(6, prevDepth + 1)) : depth;
      current = {
        kind: sig.kind,
        step: sig.step,
        depth: Math.min(6, effDepth),
        text: sig.content,
        sigil: trimmed.split(/\s+/)[0] ?? "",
        confidence: 100,
        low_confidence: false,
        facsimile: false,
        line_start: idx,
        line_end: idx,
      };
      lines.push({
        text: sig.content,
        y: idx,
        x: spaces * 8,
        width: 0,
        confidence: 100,
        sigil: current.sigil,
        depth: Math.min(6, effDepth),
      });
      prevBlank = false;
      prevEnded = endsSentence(sig.content);
      return;
    }

    const startsNew = !current || prevBlank || prevEnded;
    if (startsNew) {
      flush();
      current = {
        kind: "plain",
        step: null,
        depth: 0,
        text: trimmed,
        sigil: null,
        confidence: 100,
        low_confidence: false,
        facsimile: false,
        line_start: idx,
        line_end: idx,
      };
    } else if (current) {
      current.text += " " + trimmed;
      current.line_end = idx;
    }
    lines.push({ text: trimmed, y: idx, x: spaces * 8, width: 0, confidence: 100, sigil: null, depth });
    prevBlank = false;
    prevEnded = endsSentence(trimmed);
  });
  flush();

  const warnings: string[] = [];
  if (!blocks.length) warnings.push("No notes were recognised in the text.");
  const low = blocks.filter((b) => b.low_confidence).length;
  return {
    blocks,
    lines,
    raw_text: raw,
    source_ref: sourceRef,
    sheet_code: sheetCode,
    date_text: dateText,
    confidence: blocks.length ? 100 : 0,
    low_confidence_blocks: low,
    warnings,
  };
}

/** Render parsed blocks as thought-stream Markdown (sigil + 2-space depth). */
export function renderSheetOutline(blocks: SheetBlock[]): string {
  if (!blocks.length) return "";
  let prevDepth = 0;
  const rendered = blocks.map((b) => {
    let depth = b.depth;
    if ((b.kind === "branch" || b.kind === "branch_span") && depth === 0) {
      depth = Math.min(6, prevDepth + 1);
    }
    if ((b.kind === "branch" || b.kind === "branch_span") && depth === 0) depth = 1;
    prevDepth = depth;
    const indent = "  ".repeat(depth);
    const sigil = blockKindSigil(b.kind, b.step);
    const prefix = sigil ? `${sigil} ` : "";
    return `${indent}${prefix}${b.text}`;
  });
  return rendered.join("\n\n") + "\n";
}

export const SAMPLE_SHEET_TEXT = `ID: FS-0412
DATE: 30 Dec 2026

? Why does the planner only feel trustworthy after a rewrite?

> The list is a claim about what matters next.
  ~ Rewriting is the test, not the output.

! A weekly review is a measurement, not a tidy-up.
  + It shows which claims survived the week.
  / Tidying without a measurement just moves the pile.

= Invariant: the thing that must survive every edit.
> The invariant is easier to name after you have broken it.

SOURCE: The Beginning of Infinity p.42

? What would make me notice that a note has gone stale?
~ A note with no incoming links is a note nobody is thinking with.
`;
