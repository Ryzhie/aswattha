// Render one block's canonical Markdown text as inline marks: delimiters are
// hidden, bold/italic/code/highlight/colour apply as styles, wiki-links and
// Markdown links become clickable, and embeds delegate to `onEmbed`.

import type { ReactNode } from "react";
import { byteToUtf16 } from "./bytes";
import { decoratePlain, type LexiconMatcher } from "./lexiconDeco";
import { parseMarks } from "./marks";
import type { MarkKind, ReferenceStatus } from "./types";

export interface InlineCtx {
  /** Resolution status keyed by raw wiki-link target (e.g. `Alpha#Heading`). */
  resolved: Record<string, ReferenceStatus>;
  onWikiClick: (target: string) => void;
  onLinkClick: (url: string) => void;
  /** Optional embed renderer; receives the raw `![[…]]` syntax. */
  onEmbed?: (raw: string) => ReactNode;
  /** Optional lexicon matcher for subtle word highlighting in plain prose. */
  lexicon?: LexiconMatcher | null;
  onLexiconWord?: (id: string) => void;
  compact?: boolean;
}

interface StyleSpan {
  kind: MarkKind;
  start: number;
  end: number;
  color: string | null;
  target: string | null;
  size: number;
}

const KIND_ORDER: Record<string, number> = {
  bold: 0,
  italic: 1,
  strikethrough: 2,
  underline: 3,
  highlight: 4,
  color: 5,
  link: 6,
  wikilink: 7,
  code: 8,
};

function styleElement(s: StyleSpan, inner: ReactNode, key: string, ctx: InlineCtx): ReactNode {
  switch (s.kind) {
    case "bold":
      return (
        <strong className="ts-strong" key={key}>
          {inner}
        </strong>
      );
    case "italic":
      return (
        <em className="ts-em" key={key}>
          {inner}
        </em>
      );
    case "strikethrough":
      return (
        <s className="ts-strike" key={key}>
          {inner}
        </s>
      );
    case "underline":
      return (
        <u className="ts-underline" key={key}>
          {inner}
        </u>
      );
    case "code":
      return (
        <code className="ts-code-inline" key={key}>
          {inner}
        </code>
      );
    case "highlight":
      return (
        <mark className={`ts-hl ts-hl-${s.color ?? "default"}`} key={key}>
          {inner}
        </mark>
      );
    case "color":
      return (
        <span className={`ts-fg ts-fg-${s.color ?? "gray"}`} key={key}>
          {inner}
        </span>
      );
    case "link": {
      const url = s.target ?? "";
      return (
        <a
          className="ts-link"
          key={key}
          href={url}
          title={url}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            ctx.onLinkClick(url);
          }}
        >
          {inner}
        </a>
      );
    }
    case "wikilink": {
      const target = s.target ?? "";
      const status = ctx.resolved[target];
      const cls = status === undefined || status === "resolved" ? "ts-wl" : "ts-wl ts-wl-missing";
      // A block anchor is a coordinate, not a name: show the note's title.
      const anchorAt = target.indexOf("#");
      const blockAnchor = anchorAt >= 0 && target.slice(anchorAt).startsWith("#^");
      const titleOnly = blockAnchor ? target.slice(0, anchorAt) : target;
      const shown = blockAnchor && inner === target ? titleOnly : inner;
      const title =
        status === "note_not_found"
          ? `Create “${titleOnly}”`
          : status === "block_not_found" || status === "heading_not_found"
            ? `That note no longer exists: ${titleOnly}`
            : `Open “${titleOnly}”`;
      return (
        <a
          className={cls}
          key={key}
          data-target={target}
          data-status={status ?? "resolved"}
          href={`#${target}`}
          title={title}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            ctx.onWikiClick(target);
          }}
        >
          {shown}
        </a>
      );
    }
    default:
      return inner;
  }
}

function decorateInline(seg: string, ctx: InlineCtx): ReactNode {
  const matcher = ctx.lexicon;
  const onWord = ctx.onLexiconWord;
  if (!matcher || !onWord) return seg;
  const pieces = decoratePlain(seg, matcher);
  if (pieces.every((p) => !p.term)) return seg;
  return (
    <>
      {pieces.map((p, i) =>
        p.term ? (
          <span
            key={i}
            className="lx-word"
            data-tip={matcher.tip(p.term)}
            data-lx={p.term.id}
            onClick={(e) => {
              e.stopPropagation();
              onWord(p.term!.id);
            }}
          >
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

function buildInline(text: string, ctx: InlineCtx): ReactNode[] {
  const marks = parseMarks(text);
  const embeds: Array<{ start: number; end: number; raw: string }> = [];
  const hidden: Array<[number, number]> = [];
  const styles: StyleSpan[] = [];

  for (const m of marks) {
    const rs = byteToUtf16(text, m.raw_start);
    const re = byteToUtf16(text, m.raw_end);
    const cs = byteToUtf16(text, m.start);
    const ce = byteToUtf16(text, m.end);
    if (m.kind === "embed") {
      embeds.push({ start: rs, end: re, raw: text.slice(rs, re) });
      continue;
    }
    if (m.kind === "wikilink") {
      const inner = text.slice(rs + 2, re - 2);
      const pipe = inner.indexOf("|");
      let visStart = pipe === -1 ? rs + 2 : rs + 2 + pipe + 1;
      let visEnd = re - 2;
      if (pipe !== -1) {
        while (visStart < visEnd && text[visStart] === " ") visStart++;
        while (visEnd > visStart && text[visEnd - 1] === " ") visEnd--;
      }
      if (visStart > rs) hidden.push([rs, visStart]);
      if (visEnd < re) hidden.push([visEnd, re]);
      styles.push({
        kind: "wikilink",
        start: visStart,
        end: visEnd,
        color: null,
        target: m.target ?? inner,
        size: re - rs,
      });
      continue;
    }
    if (rs < cs) hidden.push([rs, cs]);
    if (ce < re) hidden.push([ce, re]);
    styles.push({
      kind: m.kind,
      start: cs,
      end: ce,
      color: m.color ?? null,
      target: m.target ?? null,
      size: re - rs,
    });
  }

  hidden.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const h of hidden) {
    if (h[1] <= h[0]) continue;
    const last = merged[merged.length - 1];
    if (last && h[0] <= last[1]) last[1] = Math.max(last[1], h[1]);
    else merged.push([h[0], h[1]]);
  }
  embeds.sort((a, b) => a.start - b.start);

  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < text.length) {
    const emb = embeds.find((e) => e.start === i);
    if (emb) {
      out.push(
        <span className="ts-embed-slot" key={`e${key++}`}>
          {ctx.onEmbed ? ctx.onEmbed(emb.raw) : <span className="ts-embed-raw">{emb.raw}</span>}
        </span>,
      );
      i = emb.end;
      continue;
    }
    const h = merged.find(([a, b]) => a <= i && i < b);
    if (h) {
      i = h[1];
      continue;
    }
    let next = text.length;
    for (const [a] of merged) if (a > i && a < next) next = a;
    for (const e of embeds) if (e.start > i && e.start < next) next = e.start;
    if (next <= i) {
      next = i + 1;
    }
    const seg = text.slice(i, next);
    if (seg) {
      const active = styles
        .filter((s) => s.start <= i && s.end >= next && s.end > s.start)
        .sort((a, b) => b.size - a.size || (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9));
      let node: ReactNode;
      if (active.length === 0) {
        node = decorateInline(seg, ctx);
      } else {
        node = seg;
        for (let idx = active.length - 1; idx >= 0; idx--) {
          node = styleElement(active[idx], node, `s${key++}`, ctx);
        }
      }
      out.push(<span key={`t${key++}`}>{node}</span>);
    }
    i = next;
  }
  return out;
}

export function InlineText({ text, ctx }: { text: string; ctx: InlineCtx }) {
  return <>{buildInline(text, ctx)}</>;
}
