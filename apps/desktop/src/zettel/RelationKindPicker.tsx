// W67 — the typed relation list: search-as-you-type over the one canonical
// vocabulary. Used wherever a relation's kind is chosen or changed: the
// "Relate this note" flow, the Connections panel, the note strip and the
// Canopy hover card.

import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import { orderedKinds, searchKinds, type RelationMeta } from "./relationModel";

export function RelationKindPicker({
  suggested,
  current,
  excludeNeutral = false,
  autoFocus = false,
  testId = "rel-kind-picker",
  onPick,
  onClose,
}: {
  suggested?: string;
  current?: string;
  excludeNeutral?: boolean;
  autoFocus?: boolean;
  testId?: string;
  onPick: (meta: RelationMeta) => void;
  onClose?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const visible = useMemo(() => {
    if (query.trim()) return searchKinds(query, excludeNeutral);
    return orderedKinds(suggested ?? "").filter((m) => !(excludeNeutral && m.id === "related"));
  }, [query, suggested, excludeNeutral]);

  useEffect(() => {
    if (!autoFocus) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [autoFocus]);

  useEffect(() => setCursor(0), [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${cursor}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [cursor]);

  const pick = (m: RelationMeta | undefined) => {
    if (!m) return;
    onPick(m);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(Math.max(0, visible.length - 1), c + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(visible[cursor] ?? visible[0]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose?.();
    }
  };

  return (
    <div className="rel-kinds" data-testid={testId}>
      <div className="rel-kinds-search">
        <Icon name="search" size={12} />
        <input
          ref={inputRef}
          className="rel-kinds-input"
          data-testid={`${testId}-input`}
          type="text"
          value={query}
          placeholder="Type a relation — supports, example, causes…"
          aria-label="Relation type"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
        />
        {query && (
          <button
            className="rel-kinds-clear"
            type="button"
            aria-label="Clear relation search"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setQuery("")}
          >
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
      <div className="rel-kinds-list" role="listbox" aria-label="Relation types" ref={listRef}>
        {visible.length === 0 && <div className="rel-kinds-empty">No relation called “{query.trim()}”.</div>}
        {visible.map((m, i) => (
          <button
            key={m.id}
            type="button"
            role="option"
            aria-selected={i === cursor}
            className={`rel-kind-row${i === cursor ? " on" : ""}${m.id === current ? " current" : ""}`}
            data-idx={i}
            data-kind={m.id}
            data-testid={`${testId}-${m.id}`}
            style={{ ["--c" as string]: m.hue }}
            onMouseEnter={() => setCursor(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(m)}
            title={m.hint}
          >
            <span className="rel-kind-glyph" aria-hidden="true">
              {m.glyph}
            </span>
            <span className="rel-kind-text">
              <span className="rel-kind-verb">{m.verb}</span>
              <span className="rel-kind-hint">{m.hint}</span>
            </span>
            {m.id === suggested && !query.trim() && <kbd className="rel-kbd">↵</kbd>}
          </button>
        ))}
      </div>
    </div>
  );
}
