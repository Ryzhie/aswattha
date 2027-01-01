// `[[` / `![[` autocomplete popup over all notes, headings and block ids.

import { useLayoutEffect, useRef, useState } from "react";
import { placeFloating } from "../lib/place";
import type { LinkSuggestion } from "./types";

export interface LinkSuggestProps {
  mode: "link" | "embed";
  query: string;
  items: LinkSuggestion[];
  index: number;
  rect: { left: number; top: number; bottom: number; right?: number };
  onPick: (item: LinkSuggestion | null) => void;
  onHover: (index: number) => void;
}

function kindGlyph(kind: string): string {
  if (kind === "heading") return "§";
  if (kind === "block") return "^";
  return "▤";
}

function kindLabel(kind: string): string {
  if (kind === "heading") return "heading";
  if (kind === "block") return "block";
  return "note";
}

export function LinkSuggest({ mode, query, items, index, rect, onPick, onHover }: LinkSuggestProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: rect.left, top: rect.bottom + 6 });
  const trimmed = query.trim();
  const canCreate =
    mode === "link" &&
    trimmed.length > 0 &&
    !trimmed.includes("#") &&
    !items.some((i) => i.kind === "note" && i.target.toLowerCase() === trimmed.toLowerCase());
  const total = items.length + (canCreate ? 1 : 0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const anchor = { left: rect.left, top: rect.top, right: rect.right ?? rect.left, bottom: rect.bottom };
    const p = placeFloating(anchor, { width: el.offsetWidth || 344, height: el.offsetHeight || 220 }, {
      prefer: ["bottom", "top"],
      gap: 6,
      align: "start",
    });
    setPos((prev) => (prev.left === p.left && prev.top === p.top ? prev : { left: p.left, top: p.top }));
  }, [rect.left, rect.top, rect.bottom, rect.right, items.length, canCreate]);

  if (total === 0) return null;

  return (
    <div
      ref={ref}
      className="ts-suggest"
      role="listbox"
      aria-label={mode === "embed" ? "Embed a stream, heading or note" : "Link a stream, heading or note"}
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="ts-suggest-head">
        <span className="ts-suggest-mode">{mode === "embed" ? "![[ embed" : "[[ link"}</span>
        <span className="ts-suggest-query">{query || "…"}</span>
        <span className="ts-suggest-keys">↑↓ · Enter · Esc</span>
      </div>
      <div className="ts-suggest-list">
        {items.map((item, i) => (
          <button
            key={`${item.kind}-${item.target}-${i}`}
            type="button"
            role="option"
            aria-selected={i === index}
            className={`ts-suggest-row ${i === index ? "on" : ""}`}
            data-suggest-index={i}
            data-suggest-kind={item.kind}
            data-suggest-target={item.target}
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(item)}
          >
            <span className={`ts-suggest-glyph k-${item.kind}`}>{kindGlyph(item.kind)}</span>
            <span className="ts-suggest-main">
              <span className="ts-suggest-title">{item.kind === "note" ? item.note_title : item.target}</span>
              <span className="ts-suggest-sub">
                {item.kind === "note"
                  ? `${kindLabel(item.kind)} · ${item.preview.replace(/^notes\//, "").replace(/\.md$/, "")}`
                  : `${kindLabel(item.kind)} · ${item.preview}`}
              </span>
            </span>
          </button>
        ))}
        {canCreate && (
          <button
            type="button"
            role="option"
            aria-selected={index === items.length}
            className={`ts-suggest-row ts-suggest-create ${index === items.length ? "on" : ""}`}
            data-suggest-index={items.length}
            data-suggest-kind="create"
            onMouseEnter={() => onHover(items.length)}
            onClick={() => onPick(null)}
          >
            <span className="ts-suggest-glyph k-create">+</span>
            <span className="ts-suggest-main">
              <span className="ts-suggest-title">Create “{trimmed}”</span>
              <span className="ts-suggest-sub">new note · clicking the link will create it</span>
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
