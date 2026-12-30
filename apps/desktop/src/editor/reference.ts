// Shared link / embed reference model — mirrors `aswattha-core/src/reference.rs`
// and the heading helpers in markdown.rs.

import type { Anchor, Reference } from "./types";

export function slugify(title: string): string {
  let out = "";
  let prevDash = false;
  for (const c of title) {
    if (/[\p{L}\p{N}]/u.test(c)) {
      out += c.toLowerCase();
      prevDash = false;
    } else if (!prevDash && out.length > 0) {
      out += "-";
      prevDash = true;
    }
  }
  out = out.replace(/^-+|-+$/g, "");
  out = Array.from(out).slice(0, 80).join("").replace(/^-+|-+$/g, "");
  return out || "note";
}

export function anchorSuffix(anchor: Anchor): string {
  return anchor.kind === "heading" ? `#${anchor.value}` : `#^${anchor.value}`;
}

export function anchorKey(anchor: Anchor): string {
  return anchor.kind === "heading" ? `heading:${anchor.value.trim()}` : `block:${anchor.value.trim()}`;
}

export function parseReference(inner: string, embed: boolean): Reference | null {
  const raw = inner.trim();
  if (!raw) return null;
  const pipe = raw.indexOf("|");
  let targetPart: string;
  let label: string | null;
  if (pipe !== -1) {
    targetPart = raw.slice(0, pipe).trim();
    const l = raw.slice(pipe + 1).trim();
    label = l ? l : null;
  } else {
    targetPart = raw;
    label = null;
  }
  const hash = targetPart.indexOf("#");
  let target: string;
  let anchorPart: string | null;
  if (hash !== -1) {
    target = targetPart.slice(0, hash).trim();
    anchorPart = targetPart.slice(hash + 1).trim();
  } else {
    target = targetPart.trim();
    anchorPart = null;
  }
  let anchor: Anchor | null = null;
  if (anchorPart) {
    if (anchorPart.startsWith("^")) {
      const rest = anchorPart.slice(1).trim();
      if (rest) anchor = { kind: "block", value: rest };
    } else if (anchorPart.startsWith("blk_")) {
      anchor = { kind: "block", value: anchorPart };
    } else {
      const heading = anchorPart.replace(/#+$/, "").trim();
      if (heading) anchor = { kind: "heading", value: heading };
    }
  }
  if (!anchor && target.startsWith("blk_")) {
    anchor = { kind: "block", value: target };
    target = "";
  }
  if (!target && !anchor) return null;
  return { raw, target, anchor, label, embed };
}

/** Parse either full syntax (`![[...]]` / `[[...]]`) or inner text. */
export function parseSyntax(input: string): Reference | null {
  const s = input.trim();
  if (s.startsWith("![[") && s.endsWith("]]")) {
    return parseReference(s.slice(3, -2), true);
  }
  if (s.startsWith("[[") && s.endsWith("]]")) {
    return parseReference(s.slice(2, -2), false);
  }
  return parseReference(s, false);
}

/** Canonical wiki-link/embed syntax for a reference. */
export function referenceSyntax(ref: Reference): string {
  let inner = ref.target;
  if (ref.anchor) inner += anchorSuffix(ref.anchor);
  if (ref.label) inner += `|${ref.label}`;
  return `${ref.embed ? "!" : ""}[[${inner}]]`;
}

export function linkKind(ref: Reference): "link" | "embed" | "transclude" {
  if (ref.embed) {
    return ref.anchor?.kind === "block" ? "transclude" : "embed";
  }
  return "link";
}

/** If a block starts with an ATX heading, return its heading text. */
export function blockHeading(text: string): string | null {
  const first = text.split("\n")[0]?.trimStart() ?? "";
  let hashes = 0;
  while (first[hashes] === "#") hashes++;
  if (hashes < 1 || hashes > 6) return null;
  const rest = first.slice(hashes);
  if (!(rest === "" || rest.startsWith(" ") || rest.startsWith("\t"))) return null;
  const title = rest.trim().replace(/#+$/, "").trim();
  return title || null;
}

export function normalizeHeading(s: string): string {
  return s.trim().split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}

export function headingMatches(blockText: string, query: string): boolean {
  const h = blockHeading(blockText);
  if (!h) return false;
  return normalizeHeading(h) === normalizeHeading(query) || slugify(h) === slugify(query);
}

/** Extract every `[[...]]` / `![[...]]` reference in a text, in order. */
export function extractReferences(text: string): Reference[] {
  const out: Reference[] = [];
  const re = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const ref = parseReference(m[2], m[1] === "!");
    if (ref) out.push(ref);
  }
  return out;
}
