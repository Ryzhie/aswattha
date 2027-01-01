// Small read-only Markdown renderer for the reader and previews: headings,
// blockquotes, lists, fenced code, and inline bold / italic / code / links.
// Escaping is handled by React (no dangerouslySetInnerHTML).
//
// Links stay live: `[[note]]`, `[[note|label]]`, `[[note#heading]]`, `![[note]]`,
// `[label](url)` and bare URLs are all clickable when the surface passes
// handlers — the reader navigates notes inside Read mode instead of leaving it.

import type { ReactNode } from "react";

export interface MarkdownLinkHandlers {
  /** Follow an internal `[[target]]` link. */
  onWikiLink?: (target: string) => void;
  /** Follow an external URL. */
  onUrl?: (url: string) => void;
}

type Handlers = MarkdownLinkHandlers | undefined;

const TOKEN_RE =
  /(!?\[\[[^\]\n]+\]\]|\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?)\]])/g;

function external(href: string, label: ReactNode, key: string, handlers: Handlers): ReactNode {
  return (
    <a
      key={key}
      className="zt-mlink"
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      title={href}
      onClick={(e) => {
        if (!handlers?.onUrl) return;
        e.preventDefault();
        e.stopPropagation();
        handlers.onUrl(href);
      }}
    >
      {label}
    </a>
  );
}

function wiki(target: string, label: string, key: string, handlers: Handlers, embed: boolean): ReactNode {
  const shown = label || target.replace(/#\^.*$/, "");
  if (!handlers?.onWikiLink) {
    return (
      <span key={key} className={`zt-wikilink${embed ? " zt-embed-link" : ""}`} data-target={target}>
        {embed ? "↳ " : ""}
        {shown}
      </span>
    );
  }
  return (
    <a
      key={key}
      className={`zt-wikilink${embed ? " zt-embed-link" : ""}`}
      href={`#${target}`}
      data-target={target}
      title={`Open “${target}” in Read mode`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        handlers.onWikiLink!(target);
      }}
    >
      {embed && <span aria-hidden>↳ </span>}
      {shown}
    </a>
  );
}

function inline(text: string, keyPrefix: string, handlers: Handlers): ReactNode[] {
  const out: ReactNode[] = [];
  const re = new RegExp(TOKEN_RE.source, "g");
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyPrefix}-${i++}`;
    if (tok.startsWith("[[" ) || tok.startsWith("![[")) {
      const embed = tok.startsWith("!");
      const inner = tok.slice(embed ? 3 : 2, -2);
      const pipe = inner.indexOf("|");
      const targetRaw = pipe === -1 ? inner : inner.slice(0, pipe);
      const label = pipe === -1 ? "" : inner.slice(pipe + 1).trim();
      out.push(wiki(targetRaw.trim(), label, key, handlers, embed));
    } else if (tok.startsWith("**")) out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) out.push(<code key={key}>{tok.slice(1, -1)}</code>);
    else if (tok.startsWith("[")) {
      const close = tok.indexOf("](");
      const label = tok.slice(1, close);
      const href = tok.slice(close + 2, -1);
      out.push(external(href, label, key, handlers));
    } else if (tok.startsWith("http")) out.push(external(tok, tok.replace(/^https?:\/\//, ""), key, handlers));
    else out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderBlock(block: string, key: string, handlers: Handlers): ReactNode {
  const lines = block.split("\n");
  if (block.startsWith("```")) {
    const lang = lines[0].slice(3).trim();
    const body = lines.slice(1, lines[lines.length - 1]?.trim() === "```" ? -1 : undefined).join("\n");
    return (
      <pre className="zt-md-code" key={key} data-lang={lang || undefined}>
        <code>{body}</code>
      </pre>
    );
  }
  if (/^#{1,6} /.test(block)) {
    const level = block.match(/^#+/)![0].length;
    const text = block.replace(/^#{1,6} /, "");
    const Tag = (`h${Math.min(level + 2, 6)}`) as "h3" | "h4" | "h5" | "h6";
    return <Tag key={key} className="zt-md-h">{inline(text, key, handlers)}</Tag>;
  }
  if (block.startsWith(">")) {
    return (
      <blockquote className="zt-md-q" key={key}>
        {lines.map((l, i) => (
          <p key={i}>{inline(l.replace(/^>\s?/, ""), `${key}-${i}`, handlers)}</p>
        ))}
      </blockquote>
    );
  }
  if (/^(\d+\.|[-*]) /.test(block)) {
    const ordered = /^\d+\./.test(block);
    return (
      <ul className={ordered ? "zt-md-ol" : "zt-md-ul"} key={key}>
        {lines.map((l, i) => (
          <li key={i}>{inline(l.replace(/^(\d+\.|[-*])\s+/, ""), `${key}-${i}`, handlers)}</li>
        ))}
      </ul>
    );
  }
  return (
    <p key={key} className="zt-md-p">
      {lines.map((l, i) => (
        <span key={i}>
          {i > 0 && <br />}
          {inline(l, `${key}-${i}`, handlers)}
        </span>
      ))}
    </p>
  );
}

export function MarkdownView({ markdown, ...handlers }: { markdown: string } & MarkdownLinkHandlers) {
  const blocks = markdown
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 0) return <p className="zt-preview-empty">This note has no body yet.</p>;
  const live = handlers.onWikiLink || handlers.onUrl ? handlers : undefined;
  return <div className="zt-md">{blocks.map((b, i) => renderBlock(b, `b${i}`, live))}</div>;
}
