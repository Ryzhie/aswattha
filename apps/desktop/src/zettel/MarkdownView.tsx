// Small read-only Markdown renderer for the reader and previews: headings,
// blockquotes, lists, fenced code, and inline bold / italic / code / links.
// Escaping is handled by React (no dangerouslySetInnerHTML).

import type { ReactNode } from "react";

function inline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[\[[^\]\n]+\]\])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyPrefix}-${i++}`;
    if (tok.startsWith("**")) out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) out.push(<code key={key}>{tok.slice(1, -1)}</code>);
    else if (tok.startsWith("[[")) out.push(<span key={key} className="zt-wikilink">{tok.slice(2, -2).split("|")[0]}</span>);
    else out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderBlock(block: string, key: string): ReactNode {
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
    return <Tag key={key} className="zt-md-h">{inline(text, key)}</Tag>;
  }
  if (block.startsWith(">")) {
    return (
      <blockquote className="zt-md-q" key={key}>
        {lines.map((l, i) => (
          <p key={i}>{inline(l.replace(/^>\s?/, ""), `${key}-${i}`)}</p>
        ))}
      </blockquote>
    );
  }
  if (/^(\d+\.|[-*]) /.test(block)) {
    const ordered = /^\d+\./.test(block);
    return (
      <ul className={ordered ? "zt-md-ol" : "zt-md-ul"} key={key}>
        {lines.map((l, i) => (
          <li key={i}>{inline(l.replace(/^(\d+\.|[-*])\s+/, ""), `${key}-${i}`)}</li>
        ))}
      </ul>
    );
  }
  return (
    <p key={key} className="zt-md-p">
      {lines.map((l, i) => (
        <span key={i}>
          {i > 0 && <br />}
          {inline(l, `${key}-${i}`)}
        </span>
      ))}
    </p>
  );
}

export function MarkdownView({ markdown }: { markdown: string }) {
  const blocks = markdown
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 0) return <p className="zt-preview-empty">This note has no body yet.</p>;
  return <div className="zt-md">{blocks.map((b, i) => renderBlock(b, `b${i}`))}</div>;
}
