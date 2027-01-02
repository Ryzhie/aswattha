// W64 — the Quote thought form: a borrowed passage, its source (with a
// locator chip that opens the source at that spot), and the writer's own
// synthesis underneath. The quote and the synthesis are two parts, never
// merged: the quote is the block's text, the synthesis is its own field.

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SourceRef } from "../lib/types";
import { useApp } from "../state/store";
import { Chip } from "../ui";
import { InlineText, type InlineCtx } from "./InlineText";
import type { ThoughtBlockView } from "./types";

export function mmss(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** The reader-facing locator on a source reference ("p. 14", "14:32", …). */
export function locatorLabel(ref: SourceRef): string {
  if (ref.label) return ref.label;
  // W108 — an essay's locator is its author (its title sits beside it).
  if (ref.essay_id) return ref.author?.trim() || "essay";
  if (ref.page != null) return `p. ${ref.page}`;
  if (ref.plate != null) return `plate ${ref.plate}`;
  if (ref.start_ms != null) return mmss(ref.start_ms);
  if (ref.spine_index != null) return `ch. ${ref.spine_index}`;
  return "passage";
}

export function sourceRefTitle(ref: SourceRef, titles: Record<string, { title: string }>): string | null {
  if (ref.book_id != null) return ref.label ?? null;
  return titles[ref.source_id]?.title ?? null;
}

/** Open the source a quote came from, at the passage the locator names. */
export function openQuoteRef(
  app: {
    openSource: (id: string, title?: string, focus?: { page?: number | null; startMs?: number | null; blockId?: string | null }) => void;
    openBookAt: (bookId: number, opts?: { highlightId?: number | null; location?: string | null }) => void;
    openYouTubeVideo?: (id: string, opts?: { startMs?: number | null; title?: string }) => void;
    openEssay?: (id: string, opts?: { title?: string }) => void;
  },
  ref: SourceRef,
  title?: string | null,
) {
  if (ref.video_id) {
    app.openYouTubeVideo?.(ref.video_id, { startMs: ref.start_ms ?? null, title: title ?? undefined });
    return;
  }
  if (ref.essay_id) {
    app.openEssay?.(ref.essay_id, { title: title ?? undefined });
    return;
  }
  if (ref.book_id != null) {
    app.openBookAt(ref.book_id, { highlightId: ref.highlight_id ?? null, location: ref.location ?? null });
    return;
  }
  if (ref.source_id) {
    app.openSource(ref.source_id, title ?? undefined, {
      page: ref.page ?? null,
      startMs: ref.start_ms ?? null,
      blockId: null,
    });
  }
}

/** The writer's own words on top of the quote — never part of the quote. */
export function QuoteSynthesis({
  noteId,
  block,
  onSaved,
  onEdited,
}: {
  noteId: string;
  block: ThoughtBlockView;
  onSaved: () => void;
  /** W95 — the panel edit is done; the note editor records how to undo it. */
  onEdited?: (blockId: string, before: string | null, after: string | null) => void;
}) {
  const app = useApp();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(block.synthesis ?? "");
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!editing) setDraft(block.synthesis ?? "");
  }, [block.synthesis, editing]);

  useEffect(() => {
    if (!editing) return;
    const el = ref.current;
    if (el) {
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
  }, [editing]);

  const commit = async () => {
    const value = draft.trim();
    setEditing(false);
    const before = block.synthesis ?? null;
    if (value === (block.synthesis ?? "").trim()) return;
    try {
      await app.backend.thought.setSynthesis(noteId, block.id, value || null);
      onEdited?.(block.id, before, value || null);
      onSaved();
    } catch (e) {
      app.toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  if (editing) {
    return (
      <div className="ts-synth editing" data-testid="quote-synthesis" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
        <span className="ts-synth-label">in my words</span>
        <textarea
          ref={ref}
          className="ts-synth-input"
          data-testid="quote-synth-input"
          value={draft}
          rows={Math.min(6, Math.max(2, Math.ceil((draft.length + 1) / 70)))}
          placeholder="What does this mean to you?"
          aria-label="Your synthesis"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              setDraft(block.synthesis ?? "");
              setEditing(false);
            }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              (e.currentTarget as HTMLTextAreaElement).blur();
            }
          }}
        />
      </div>
    );
  }

  if (block.synthesis) {
    return (
      <div className="ts-synth" data-testid="quote-synthesis" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
        <span className="ts-synth-label">in my words</span>
        <button
          type="button"
          className="ts-synth-value"
          data-testid="quote-synth-value"
          title="Edit your synthesis"
          onClick={(e) => {
            e.stopPropagation();
            setEditing(true);
          }}
        >
          {block.synthesis}
        </button>
      </div>
    );
  }

  return (
    <div className="ts-synth empty" data-testid="quote-synthesis" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="ts-synth-prompt"
        data-testid="quote-synth-prompt"
        title="Say what the quote means in your own words"
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
      >
        In your own words…
      </button>
    </div>
  );
}

export interface QuoteThoughtProps {
  noteId: string;
  block: ThoughtBlockView;
  body: string;
  marker: ReactNode;
  ctx: InlineCtx;
  sourceTitles: Record<string, string>;
  onSaved: () => void;
  onEdited?: (blockId: string, before: string | null, after: string | null) => void;
}

export function QuoteThought({ noteId, block, body, marker, ctx, sourceTitles, onSaved, onEdited }: QuoteThoughtProps) {
  const app = useApp();
  const refs = block.source_refs ?? [];
  return (
    <>
      {marker}
      <div className="ts-quoteform" data-testid="quote-block" data-quote-block={block.id}>
        <blockquote className="ts-quoteform-quote" data-testid="quote-passage">
          <InlineText text={body} ctx={ctx} />
        </blockquote>
        <div
          className="ts-quoteform-foot"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {refs.length === 0 ? (
            <span className="ts-quoteform-nosrc">No source attached</span>
          ) : (
            refs.map((r, i) => {
              const title = r.book_id != null ? null : r.title ?? sourceTitles[r.source_id] ?? null;
              return (
                <Chip
                  key={i}
                  className="ts-qchip"
                  hue="green"
                  glyph="❝"
                  data-testid="quote-locator"
                  data-locator={locatorLabel(r)}
                  title="Open the source at this passage"
                  onClick={(e) => {
                    e.stopPropagation();
                    openQuoteRef(app, r, title);
                  }}
                >
                  {title && <span className="ts-qchip-src">{title}</span>}
                  <span className="ts-qchip-loc">{locatorLabel(r)}</span>
                  <span className="ts-qchip-go" aria-hidden>
                    ↗
                  </span>
                </Chip>
              );
            })
          )}
        </div>
        <QuoteSynthesis noteId={noteId} block={block} onSaved={onSaved} onEdited={onEdited} />
      </div>
    </>
  );
}
