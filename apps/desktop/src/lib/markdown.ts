// Markdown helpers that mirror aswattha-core's segmentation rules:
// blocks split on blank lines; blank lines inside fenced code do not split;
// ATX headings are always their own block; blocks join with a blank line.

export interface BlockSpan {
  index: number;
  text: string;
  /** 1-based first line in the document. */
  startLine: number;
  /** 1-based last line in the document. */
  endLine: number;
}

function fenceInfo(line: string): { ch: string; len: number } | null {
  const trimmed = line.trimStart();
  const first = trimmed[0];
  if (first !== "`" && first !== "~") return null;
  let len = 0;
  while (trimmed[len] === first) len++;
  if (len < 3) return null;
  if (first === "`" && trimmed.slice(len).includes("`")) return null;
  return { ch: first, len };
}

function isClosingFence(line: string, ch: string, minLen: number): boolean {
  const trimmed = line.trim();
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

export function parseBlockSpans(body: string): BlockSpan[] {
  const normalized = body.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const spans: BlockSpan[] = [];
  let current: { line: string; lineNo: number }[] = [];
  let fence: { ch: string; len: number } | null = null;

  const flush = () => {
    while (current.length && current[0].line.trim() === "") current.shift();
    while (current.length && current[current.length - 1].line.trim() === "") current.pop();
    if (current.length) {
      spans.push({
        index: spans.length,
        text: current.map((l) => l.line).join("\n"),
        startLine: current[0].lineNo,
        endLine: current[current.length - 1].lineNo,
      });
    }
    current = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    if (fence) {
      current.push({ line, lineNo });
      if (isClosingFence(line, fence.ch, fence.len)) fence = null;
      continue;
    }
    const open = fenceInfo(line);
    if (open) {
      current.push({ line, lineNo });
      fence = open;
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (isAtxHeading(line)) {
      flush();
      current.push({ line, lineNo });
      flush();
      continue;
    }
    current.push({ line, lineNo });
  }
  flush();
  return spans;
}

export function parseBlocks(body: string): string[] {
  return parseBlockSpans(body).map((s) => s.text);
}

export function renderBlocks(blocks: string[]): string {
  if (!blocks.length) return "";
  return blocks.join("\n\n") + "\n";
}

export interface WikiLinkToken {
  embed: boolean;
  target: string;
  label: string | null;
  heading: string | null;
  start: number;
  end: number;
}

/** Find `[[target]]`, `[[target|label]]`, `[[target#heading]]`, `![[embed]]`,
 * skipping fenced code blocks and inline code spans. */
export function extractWikilinks(body: string): WikiLinkToken[] {
  const out: WikiLinkToken[] = [];
  const lines = body.split("\n");
  let offset = 0;
  let fence: { ch: string; len: number } | null = null;
  for (const line of lines) {
    const lineStart = offset;
    offset += line.length + 1;
    if (fence) {
      if (isClosingFence(line, fence.ch, fence.len)) fence = null;
      continue;
    }
    const open = fenceInfo(line);
    if (open) {
      fence = open;
      continue;
    }
    // strip inline code spans by masking them with spaces (same length)
    const masked = line.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
    const re = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked))) {
      const embed = m[1] === "!";
      const inner = m[2];
      const [beforeHash, headingPart] = splitOnce(inner, "#");
      const [targetPart, labelPart] = splitOnce(beforeHash, "|");
      const target = targetPart.trim();
      if (!target) continue;
      out.push({
        embed,
        target,
        label: labelPart ? labelPart.trim() : null,
        heading: headingPart ? headingPart.trim() : null,
        start: lineStart + m.index,
        end: lineStart + m.index + m[0].length,
      });
    }
  }
  return out;
}

function splitOnce(s: string, sep: string): [string, string | null] {
  const i = s.indexOf(sep);
  if (i === -1) return [s, null];
  return [s.slice(0, i), s.slice(i + 1)];
}

export function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[\[([^\[\]|#]+)(?:#[^\[\]|]+)?(?:\|([^\[\]]+))?\]\]/g, (_, t, l) => (l || t).trim())
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

export function titleFromText(text: string, maxWords = 7): string {
  const clean = stripMarkdown(text);
  const words = clean.split(/\s+/).filter(Boolean).slice(0, maxWords);
  let title = words.join(" ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (!title) title = "Untitled thought";
  if (title.length > 56) title = title.slice(0, 53).trimEnd() + "…";
  return title;
}
