// Live embedded block card — renders `![[note#block]]`, `![[note#heading]]`
// and `![[note]]` transclusions from the core's live-expanded EmbedView.

import type { EmbedView } from "./types";
import { EmbedGlyph } from "./glyphs";
import { InlineText } from "./InlineText";
import { parseSigil } from "./sigils";
import { Chip } from "../ui";

export function shortBlockId(id: string): string {
  const core = id.startsWith("blk_") ? id.slice(4) : id;
  return core.length > 6 ? `…${core.slice(-6)}` : core;
}

const STATUS_LABEL: Record<string, string> = {
  note_not_found: "That stream no longer exists",
  block_not_found: "That note no longer exists",
  heading_not_found: "That section no longer exists",
};

function embedAnchorLabel(embed: EmbedView): string {
  const a = embed.reference.anchor;
  if (!a) return "whole stream";
  if (a.kind === "heading") return `→ ${a.value}`;
  return "→ one note";
}

const EMBED_CTX = {
  resolved: {},
  onWikiClick: () => {},
  onLinkClick: () => {},
  onEmbed: (raw: string) => <span className="ts-embed-inline-chip">{raw}</span>,
  compact: true,
};

function EmbeddedBlock({ text }: { text: string }) {
  const trimmed = text.trim();
  const fence = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n?\1\s*$/.exec(trimmed);
  if (fence) {
    return (
      <pre className="ts-fence">
        <code>{fence[2]}</code>
      </pre>
    );
  }
  const heading = parseSigil(trimmed);
  if (heading.kind === "heading") {
    const level = Math.min(6, Math.max(1, heading.sigil.length || 1));
    return (
      <div className={`ts-embed-h ts-h${level}`}>
        <InlineText text={heading.body} ctx={EMBED_CTX} />
      </div>
    );
  }
  if (/^>(\s|$)/.test(trimmed)) {
    const quote = trimmed
      .split("\n")
      .map((line) => line.replace(/^>\s?/, ""))
      .join("\n")
      .trim();
    return (
      <blockquote className="ts-embed-quote">
        {quote ? <InlineText text={quote} ctx={EMBED_CTX} /> : <span className="ts-embed-quote-gap" aria-hidden />}
      </blockquote>
    );
  }
  return (
    <div className="ts-embed-block-text">
      <InlineText text={text} ctx={EMBED_CTX} />
    </div>
  );
}

export interface EmbedCardProps {
  embed: EmbedView;
  onOpen: (noteId: string, blockId?: string | null) => void;
  onWikiClick?: (target: string, fromNoteId: string) => void;
  onLinkClick?: (url: string) => void;
  depth?: number;
}

export function EmbedCard({ embed, onOpen, onWikiClick, onLinkClick, depth = 0 }: EmbedCardProps) {
  if (embed.cycle) {
    return (
      <span className="ts-embed ts-embed-cycle" data-status="cycle" title={embed.raw}>
        <span className="ts-embed-cycle-glyph">↻</span>
        cycle · {embed.source_note_title ?? embed.reference.target ?? "embed"}
      </span>
    );
  }
  if (embed.status !== "resolved") {
    const label = STATUS_LABEL[embed.status] ?? "Unresolved";
    return (
      <div className="ts-embed ts-embed-missing" data-status={embed.status} data-raw={embed.raw}>
        <div className="ts-embed-head">
          <Chip as="span" className="ts-embed-chip" hue="sky" glyph={<EmbedGlyph />}>
            <span className="ts-embed-title">{embed.reference.target || "this stream"}</span>
            {embed.reference.anchor && <span className="ts-embed-anchor">{embedAnchorLabel(embed)}</span>}
          </Chip>
          <span className="ts-embed-badge">{label}</span>
        </div>
        <div className="ts-embed-missing-raw">{embed.raw}</div>
      </div>
    );
  }
  const sourceId = embed.source_note_id!;
  const primaryBlock =
    embed.reference.anchor && embed.blocks.length ? embed.blocks[0].block_id : null;
  const open = (e?: { stopPropagation?: () => void }) => {
    e?.stopPropagation?.();
    onOpen(sourceId, primaryBlock);
  };
  return (
    <div
      className={`ts-embed ts-embed-card ${depth > 0 ? "nested" : ""}`}
      data-status="resolved"
      data-source-note={sourceId}
      data-source-title={embed.source_note_title ?? ""}
      data-raw={embed.raw}
      role="group"
      aria-label={`Embedded from ${embed.source_note_title ?? "stream"}`}
    >
      <div className="ts-embed-head">
        <Chip
          className="ts-embed-chip"
          hue="sky"
          glyph={<EmbedGlyph />}
          data-embed-open
          title={`Open ${embed.source_note_title ?? "source"}`}
          onClick={open}
        >
          <span className="ts-embed-title">{embed.source_note_title ?? "note"}</span>
          <span className="ts-embed-anchor">{embedAnchorLabel(embed)}</span>
        </Chip>
        <span className="ts-embed-live" title="Live transclusion — updates when the source changes">
          <i />
          Live
        </span>
      </div>
      <div
        className="ts-embed-body"
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("a")) return;
          open(e);
        }}
      >
        {embed.blocks.length === 0 ? (
          <div className="ts-embed-empty">Source block is empty.</div>
        ) : (
          embed.blocks.map((b) => (
            <div className="ts-embed-block" key={b.block_id} data-source-block={b.block_id}>
              <EmbeddedBlock text={b.text} />
            </div>
          ))
        )}
      </div>
      {depth < 2 &&
        embed.children
          .filter((c) => !c.cycle && c.status === "resolved")
          .slice(0, 4)
          .map((child, i) => (
            <EmbedCard
              key={`${child.host_block_id}-${i}`}
              embed={child}
              onOpen={onOpen}
              onWikiClick={onWikiClick}
              onLinkClick={onLinkClick}
              depth={depth + 1}
            />
          ))}
      {embed.children.some((c) => c.cycle) && (
        <div className="ts-embed-nested-cycle">↻ nested embed cycle stopped</div>
      )}
    </div>
  );
}
