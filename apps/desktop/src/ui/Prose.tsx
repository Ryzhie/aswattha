// Shared prose renderer: one way to read a note body, used by the note
// stream, the reader, History's read view and the publish preview.
// Handles sigils, headings, quotes, lists, code, embeds and inline marks
// (==highlight==, {amber:word}, **bold**, *italic*, `code`, [[links]]).

import type { ReactNode } from "react";
import { parseBlockSpans } from "../lib/markdown";

const INLINE_RE =
  /(==[^=\n]+==|\{amber:[^}\n]+\}|\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|!\[\[[^\]\n]+\]\]|\[\[[^\]\n]+\]\]|\[[^\]\n]+\]\([^)\n]+\))/g;

export function InlineProse({ text }: { text: string }): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `ip-${i++}`;
    if (tok.startsWith("==")) {
      out.push(
        <mark className="pr-hl" key={key}>
          {tok.slice(2, -2)}
        </mark>,
      );
    } else if (tok.startsWith("{amber:")) {
      out.push(
        <span className="pr-amber" key={key}>
          {tok.slice(7, -1)}
        </span>,
      );
    } else if (tok.startsWith("**")) {
      out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`")) {
      out.push(
        <code className="pr-code-inline" key={key}>
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("![[")) {
      const inner = tok.slice(3, -2);
      const [target, label] = inner.split("|");
      out.push(
        <span className="pr-wikilink" key={key} title={target}>
          {label ?? target}
        </span>,
      );
    } else if (tok.startsWith("[[")) {
      const inner = tok.slice(2, -2);
      const [target, label] = inner.split("|");
      out.push(
        <span className="pr-wikilink" key={key} title={target}>
          {label ?? target}
        </span>,
      );
    } else if (tok.startsWith("[")) {
      const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      out.push(
        <span className="pr-link" key={key} title={mm?.[2]}>
          {mm ? mm[1] : tok}
        </span>,
      );
    } else {
      out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

const SIGIL_KIND: Record<string, string> = {
  "?": "question",
  "!": "claim",
  "=": "definition",
  "+": "evidence",
  "/": "contrast",
  "~": "fleeting",
  "\\": "aside",
  ">": "branch",
};

const SIGIL_LINE = /^(>>?|[!?=+/~\\]|\d+\.)\s+(.*)$/;

function stripSigil(text: string): { kind: string; body: string } {
  const first = text.split("\n")[0] ?? "";
  const m = SIGIL_LINE.exec(first);
  if (!m) return { kind: "plain", body: text };
  const kind = /^\d+\.$/.test(m[1]) ? "step" : SIGIL_KIND[m[1]] ?? "plain";
  const rest = text.slice(first.length).replace(/^\n/, "");
  return { kind, body: m[2] + (rest ? `\n${rest}` : "") };
}

export type ProseVariant = "note" | "reader" | "preview" | "compact";

export function Prose({
  markdown,
  variant = "note",
  className,
}: {
  markdown: string;
  variant?: ProseVariant;
  className?: string;
}) {
  const spans = parseBlockSpans(markdown ?? "");
  if (!spans.length) return null;
  return (
    <div className={`pr pr-${variant}${className ? ` ${className}` : ""}`}>
      {spans.map((span, idx) => (
        <ProseBlock key={idx} raw={span.text.trim()} />
      ))}
    </div>
  );
}

function ProseBlock({ raw }: { raw: string }) {
  const lines = raw.split("\n");
  if (raw.startsWith("```") || raw.startsWith("~~~")) {
    const fence = raw.match(/^(`{3,}|~{3,})/)?.[1] ?? "```";
    const lang = lines[0].slice(fence.length).trim();
    const closed = lines[lines.length - 1]?.trim().startsWith(fence.slice(0, 3));
    const body = lines.slice(1, closed ? -1 : undefined).join("\n");
    return (
      <pre className="pr-pre" data-lang={lang || undefined}>
        <code>{body}</code>
      </pre>
    );
  }
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(raw)) return <hr className="pr-hr" />;

  const embed = /^!\[\[([^\]\n]+)\]\]$/.exec(raw);
  if (embed) {
    const [target, label] = embed[1].split("|");
    return (
      <div className="pr-embed">
        <span className="pr-embed-label">From</span>
        <span className="pr-wikilink" title={target}>
          {label ?? target.replace(/#/g, " · ")}
        </span>
      </div>
    );
  }

  const heading = /^(#{1,6})\s+(.*)$/.exec(lines[0]);
  if (heading) {
    const level = heading[1].length;
    const Tag = (level <= 1 ? "h2" : level === 2 ? "h3" : "h4") as "h2" | "h3" | "h4";
    return (
      <Tag className="pr-h">
        <InlineProse text={heading[2]} />
      </Tag>
    );
  }

  if (lines.every((l) => /^\s*>\s?/.test(l))) {
    const inner = lines.map((l) => l.replace(/^\s*>\s?/, "")).join("\n");
    const stripped = stripSigil(inner);
    return (
      <blockquote className="pr-quote" data-kind={stripped.kind}>
        <InlineProse text={stripped.body} />
      </blockquote>
    );
  }

  if (lines.length > 1 && lines.every((l) => /^\s*([-*+]|\d+\.)\s+/.test(l))) {
    const ordered = /^\s*\d+\./.test(lines[0]);
    const items = lines.map((l, j) => (
      <li key={j}>
        <InlineProse text={l.replace(/^\s*([-*+]|\d+\.)\s+/, "")} />
      </li>
    ));
    return ordered ? <ol className="pr-list">{items}</ol> : <ul className="pr-list">{items}</ul>;
  }

  const stripped = stripSigil(raw);
  return (
    <p className="pr-p" data-kind={stripped.kind}>
      {stripped.kind === "question" && (
        <span className="pr-qbadge" aria-hidden="true">
          ?
        </span>
      )}
      <InlineProse text={stripped.body} />
    </p>
  );
}
