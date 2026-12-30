// Sentence segmentation — a TypeScript mirror of `aswattha-core/src/sentences.rs`.
// Keeps inline marks, wiki-links, Markdown links, and code spans intact.

const ABBREVIATIONS = new Set([
  "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "fig", "no",
  "vol", "ch", "pp", "p", "approx", "dept", "est", "inc", "ltd", "eg", "ie", "cf", "al",
]);

function isTerminator(c: string): boolean {
  return c === "." || c === "!" || c === "?" || c === "…" || c === "。" || c === "！" || c === "？";
}

function isCloser(c: string): boolean {
  return ['"', "'", "”", "’", ")", "]", "}", "*", "_", "=", "»"].includes(c);
}

function isStarter(c: string): boolean {
  return (
    /\p{Lu}/u.test(c) ||
    /[0-9]/.test(c) ||
    ['"', "'", "“", "‘", "(", "[", "{", "*", "_", "=", "`", "#", ">", "↳"].includes(c)
  );
}

function scanMdLink(chars: string[], start: number): [number, number] | null {
  let i = start + 1;
  let depth = 0;
  while (i < chars.length) {
    const c = chars[i];
    if (c === "\\") {
      i += 2;
    } else if (c === "[") {
      depth++;
      i++;
    } else if (c === "]") {
      if (depth === 0) {
        const labelEnd = i + 1;
        if (chars[i + 1] === "(") {
          let j = i + 2;
          let parens = 0;
          while (j < chars.length) {
            const d = chars[j];
            if (d === "\\") {
              j += 2;
            } else if (d === "(") {
              parens++;
              j++;
            } else if (d === ")") {
              if (parens === 0) return [labelEnd, j + 1];
              parens--;
              j++;
            } else if (d === "\n") {
              return null;
            } else {
              j++;
            }
          }
          return null;
        }
        return null;
      }
      depth--;
      i++;
    } else {
      i++;
    }
  }
  return null;
}

function isAbbreviation(chars: string[], dot: number): boolean {
  let start = dot;
  while (start > 0) {
    const c = chars[start - 1];
    if (/[\p{L}\p{N}]/u.test(c) || c === ".") start--;
    else break;
  }
  if (start === dot) return false;
  const word = chars.slice(start, dot).join("").replace(/^\.+|\.+$/g, "").toLowerCase();
  if (!word) return false;
  return ABBREVIATIONS.has(word);
}

export function splitSentences(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const chars = Array.from(text);
  const boundaries: number[] = [];
  let i = 0;
  let codeRun: number | null = null;
  while (i < chars.length) {
    const c = chars[i];
    if (codeRun !== null) {
      if (c === "`") {
        let n = 0;
        while (i + n < chars.length && chars[i + n] === "`") n++;
        if (n === codeRun) codeRun = null;
        i += n;
      } else {
        i++;
      }
      continue;
    }
    if (c === "`") {
      let n = 0;
      while (i + n < chars.length && chars[i + n] === "`") n++;
      let j = i + n;
      let closes = false;
      while (j < chars.length) {
        if (chars[j] === "`") {
          let m = 0;
          while (j + m < chars.length && chars[j + m] === "`") m++;
          if (m === n) {
            closes = true;
            break;
          }
          j += m;
        } else {
          j++;
        }
      }
      if (closes) {
        codeRun = n;
        i += n;
        continue;
      }
      i += n;
      continue;
    }
    if (c === "[" && chars[i + 1] === "[") {
      let j = i + 2;
      let found: number | null = null;
      while (j + 1 < chars.length) {
        if (chars[j] === "]" && chars[j + 1] === "]") {
          found = j + 2;
          break;
        }
        if (chars[j] === "\n" && chars[j + 1] === "\n") break;
        j++;
      }
      if (found !== null) {
        i = found;
        continue;
      }
      i += 2;
      continue;
    }
    if (c === "[") {
      const link = scanMdLink(chars, i);
      if (link) {
        i = Math.max(link[0], link[1]);
        continue;
      }
    }
    if (isTerminator(c)) {
      const prev = i > 0 ? chars[i - 1] : null;
      const next = i + 1 < chars.length ? chars[i + 1] : null;
      const dotted = c === "." || c === "…";
      if (dotted && (next === "." || prev === ".")) {
        i++;
        continue;
      }
      if (c === "." && prev !== null && /[0-9]/.test(prev) && next !== null && /[0-9]/.test(next)) {
        i++;
        continue;
      }
      let end = i + 1;
      while (end < chars.length && isCloser(chars[end])) end++;
      if (end < chars.length && !/\s/.test(chars[end])) {
        i++;
        continue;
      }
      if (c === "." && isAbbreviation(chars, i)) {
        i++;
        continue;
      }
      let k = end;
      while (k < chars.length && /\s/.test(chars[k])) k++;
      if (k >= chars.length) {
        i++;
        continue;
      }
      if (isStarter(chars[k])) boundaries.push(end);
      i = end;
      continue;
    }
    i++;
  }
  const out: string[] = [];
  let start = 0;
  for (const b of boundaries) {
    if (b > start) {
      const s = chars.slice(start, b).join("").trim();
      if (s) out.push(s);
    }
    start = b;
  }
  if (start < chars.length) {
    const s = chars.slice(start).join("").trim();
    if (s) out.push(s);
  }
  return out;
}
