import { useEffect, useMemo, useRef, useState } from "react";
import { noteState, STATE_HUE, STATE_LABEL } from "../lib/format";
import type { NoteSummary } from "../lib/types";
import "../styles/zettel.css";

export interface NoteSuggestion {
  title: string;
  why?: string;
}

export function matchNotes(notes: NoteSummary[], query: string, excludeId?: string, limit = 7): NoteSummary[] {
  const q = query.trim().toLowerCase();
  const pool = notes.filter((n) => n.id !== excludeId);
  if (!q) return pool.slice(0, limit);
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: { note: NoteSummary; score: number }[] = [];
  for (const n of pool) {
    const title = n.title.toLowerCase();
    const hay = `${title} ${n.tags.join(" ")} ${n.aliases.join(" ")} ${n.path}`.toLowerCase();
    let score = 0;
    if (title === q) score += 12;
    else if (title.startsWith(q)) score += 8;
    else if (title.includes(q)) score += 6;
    for (const t of tokens) {
      if (title.includes(t)) score += 3;
      else if (hay.includes(t)) score += 1;
    }
    if (score > 0) scored.push({ note: n, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || b.note.updated_ms - a.note.updated_ms)
    .slice(0, limit)
    .map((s) => s.note);
}

export interface NotePickerProps {
  notes: NoteSummary[];
  value: string;
  onChange: (value: string) => void;
  onPick?: (note: NoteSummary) => void;
  placeholder?: string;
  ariaLabel?: string;
  excludeId?: string;
  autoFocus?: boolean;
  suggestions?: NoteSuggestion[];
  compact?: boolean;
  className?: string;
  allowClear?: boolean;
  testId?: string;
  maxResults?: number;
}

export function NotePicker({
  notes,
  value,
  onChange,
  onPick,
  placeholder = "Search streams…",
  ariaLabel = "Search streams",
  excludeId,
  autoFocus,
  suggestions,
  compact,
  className,
  allowClear = true,
  testId,
  maxResults = 7,
}: NotePickerProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const matches = useMemo(() => matchNotes(notes, value, excludeId, maxResults), [notes, value, excludeId, maxResults]);

  useEffect(() => {
    setActive(0);
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pick = (note: NoteSummary) => {
    onChange(note.title);
    onPick?.(note);
    setOpen(false);
  };

  const showList = open && matches.length > 0;

  return (
    <div className={`zt-picker ${compact ? "compact" : ""} ${className ?? ""}`} ref={wrapRef}>
      {suggestions && suggestions.length > 0 && (
        <div className="zt-suggest-chips" role="group" aria-label="Suggested notes">
          {suggestions.map((s) => {
            const found = notes.find((n) => n.title === s.title);
            return (
              <button
                key={s.title}
                type="button"
                className={`zt-chip zt-suggest-note ${value === s.title ? "on" : ""}`}
                data-testid="note-suggestion-chip"
                onClick={() => {
                  onChange(s.title);
                  if (found) onPick?.(found);
                  setOpen(false);
                }}
              >
                <span>{s.title}</span>
                {s.why && <em>{s.why}</em>}
              </button>
            );
          })}
        </div>
      )}
      <div className="zt-picker-input-wrap">
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={showList}
          aria-autocomplete="list"
          aria-label={ariaLabel}
          data-testid={testId}
          placeholder={placeholder}
          value={value}
          autoFocus={autoFocus}
          spellCheck={false}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              setActive((i) => Math.min(i + 1, Math.max(0, matches.length - 1)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter") {
              if (showList && matches[active]) {
                e.preventDefault();
                pick(matches[active]);
              } else {
                setOpen(false);
              }
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
        />
        {allowClear && value && (
          <button
            type="button"
            className="zt-picker-clear"
            aria-label="Clear stream"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange("");
              setOpen(false);
              inputRef.current?.focus();
            }}
          >
            ×
          </button>
        )}
      </div>
      {showList && (
        <div className="zt-picker-list" role="listbox" aria-label={ariaLabel}>
          {matches.map((n, i) => {
            const st = noteState(n);
            return (
              <button
                key={n.id}
                type="button"
                role="option"
                aria-selected={i === active}
                className={`zt-picker-opt ${i === active ? "on" : ""} ${value === n.title ? "selected" : ""}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(n);
                }}
              >
                <span className="state-chip" data-s={STATE_HUE[st]}>
                  <i />
                  <span>{STATE_LABEL[st]}</span>
                </span>
                <b>{n.title}</b>
                {n.tags.length > 0 && <em>{n.tags.slice(0, 2).map((t) => `#${t}`).join(" ")}</em>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
