// The living relations strip on a note: outgoing chips (colour + icon + verb +
// target), incoming counts you can open to see who, a quiet "Relate this note"
// affordance when empty, the one-motion relate flow (type a note, Enter
// accepts the suggested relation, or tap another verb), hover previews, and
// the rail section that groups relations by kind with counts.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { STATE_HUE, STATE_LABEL, noteState, timeAgo, wordsIn } from "../lib/format";
import { Icon } from "../lib/icons";
import { stripMarkdown } from "../lib/markdown";
import type { NoteRead, NoteSummary, RelationInput } from "../lib/types";
import { useApp } from "../state/store";
import { RelationKindPicker } from "./RelationKindPicker";
import {
  extractInlineRelations,
  incomingGroups,
  mergeInlineRelations,
  outgoingGroups,
  relationInfo,
  relationSentence,
  searchNotes,
  suggestRelation,
  type IncomingGroup,
  type RelationMeta,
} from "./relationModel";
import { relationsFromExtra, type Relation } from "./states";
import { resolveNote } from "./ways";

interface PreviewRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface PreviewState {
  targetId: string;
  title: string;
  rect: PreviewRect;
  data: NoteRead | null;
}

function rectOf(el: Element): PreviewRect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

function excerptOf(markdown: string): string {
  const plain = stripMarkdown(markdown).replace(/\s+/g, " ").trim();
  return plain.length > 220 ? `${plain.slice(0, 218).trimEnd()}…` : plain;
}

function WhoPopover({ group, onPick }: { group: IncomingGroup; onPick: (id: string) => void }) {
  return (
    <div
      className="rel-who"
      role="dialog"
      aria-label={`Streams that ${group.meta.verb} this one`}
      data-testid="rel-who"
      style={{ ["--c" as string]: group.meta.hue }}
    >
      <div className="rel-who-head">
        <Icon name={group.meta.icon} size={12} />
        <span>
          {group.count} {group.count === 1 ? "note" : "notes"} · {group.meta.inverse}
        </span>
      </div>
      {group.sources.map((s) => (
        <button key={s.noteId} className="rel-who-row" data-testid="rel-who-row" onClick={() => onPick(s.noteId)}>
          <span className="rel-who-ic">
            <Icon name={group.meta.icon} size={12} />
          </span>
          <span className="rel-who-title">{s.title}</span>
          <span className="rel-who-verb">{group.meta.verb}</span>
        </button>
      ))}
    </div>
  );
}

function PreviewCard({
  preview,
  onEnter,
  onLeave,
}: {
  preview: PreviewState;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const W = 318;
  const H = 186;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  const left = Math.min(Math.max(12, preview.rect.left), Math.max(12, vw - W - 12));
  let top = preview.rect.bottom + 8;
  if (top + H > vh - 12) top = Math.max(12, preview.rect.top - 8 - H);
  const note = preview.data?.note ?? null;
  const state = note ? noteState(note) : null;
  return (
    <div
      className="rel-preview"
      data-testid="rel-preview"
      role="tooltip"
      style={{ left, top }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      {state && (
        <div className="rel-preview-head">
          <span className="state-chip" data-s={STATE_HUE[state]}>
            <i />
            <span>{STATE_LABEL[state]}</span>
          </span>
          {note && <span className="rel-preview-path">{note.path.replace(/\.md$/, "")}</span>}
        </div>
      )}
      <div className="rel-preview-title">{preview.title}</div>
      {preview.data ? (
        <>
          <div className="rel-preview-excerpt">{excerptOf(preview.data.markdown) || "Empty note."}</div>
          <div className="rel-preview-meta">
            {wordsIn(stripMarkdown(preview.data.markdown))} words · updated {timeAgo(preview.data.note.updated_ms)}
          </div>
        </>
      ) : (
        <div className="rel-preview-excerpt rel-loading">Opening…</div>
      )}
      <div className="rel-preview-foot">Click to open</div>
    </div>
  );
}

export function Relations({
  note,
  extra,
  body = "",
  dirty = false,
  onChanged,
}: {
  note: NoteSummary;
  extra?: Record<string, unknown>;
  body?: string;
  dirty?: boolean;
  onChanged?: (summary: NoteSummary) => void;
}) {
  const app = useApp();
  const relations = useMemo(() => relationsFromExtra(extra), [extra]);
  const incoming = useMemo(
    () => incomingGroups(app.graph?.edges ?? [], note.id, (id) => app.notes.find((n) => n.id === id)?.title),
    [app.graph, app.notes, note.id],
  );

  const [adding, setAdding] = useState(false);
  const [editingKind, setEditingKind] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [lockedId, setLockedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const busyRef = useRef(false);
  const syncingRef = useRef(false);
  const cacheRef = useRef<Map<string, NoteRead>>(new Map());
  const previewTimer = useRef<number | null>(null);
  const previewHide = useRef<number | null>(null);
  const appRef = useRef(app);
  appRef.current = app;
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const relationsRef = useRef(relations);
  relationsRef.current = relations;
  const noteRef = useRef(note);
  noteRef.current = note;

  const closeAdd = useCallback(() => {
    setAdding(false);
    setQuery("");
    setLockedId(null);
    setHighlight(0);
    setError(null);
  }, []);

  const save = useCallback(async (next: RelationInput[]): Promise<NoteSummary | null> => {
    if (busyRef.current) return null;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const updated = await appRef.current.backend.setNoteRelations(noteRef.current.id, next);
      appRef.current.upsertNote(updated);
      onChangedRef.current?.(updated);
      void appRef.current.refreshGraph();
      return updated;
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e).replace(/^invalid argument: /, ""));
      return null;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  // Inline shorthand in the note body ("contradicts [[X]]") becomes a real
  // relation once the note is saved (not while keystrokes are still unsaved).
  const inline = useMemo(() => extractInlineRelations(body), [body]);
  useEffect(() => {
    if (dirty || !inline.length || syncingRef.current) return;
    let cancelled = false;
    const run = async () => {
      syncingRef.current = true;
      try {
        const merged = mergeInlineRelations(
          relationsRef.current,
          inline,
          (t) => resolveNote(t, appRef.current.notes),
          noteRef.current.id,
        );
        if (merged.added.length === 0 || cancelled) return;
        const updated = await save(merged.all);
        if (updated && !cancelled) {
          const r = merged.added[0];
          appRef.current.toast(
            merged.added.length === 1
              ? `Linked · ${relationInfo(r.kind).verb} ${r.target}`
              : `${merged.added.length} relations linked`,
            "ok",
          );
        }
      } finally {
        syncingRef.current = false;
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [dirty, inline, save, note.id]);

  const openAdd = useCallback(() => {
    setAdding(true);
    setQuery("");
    setLockedId(null);
    setHighlight(0);
    setError(null);
    setWho(null);
  }, []);

  const matches = useMemo(() => searchNotes(app.notes, query, note.id, 7), [app.notes, query, note.id]);
  const lockedNote = useMemo(
    () => (lockedId ? app.notes.find((n) => n.id === lockedId) ?? null : null),
    [app.notes, lockedId],
  );
  const highlightIdx = Math.min(highlight, Math.max(0, matches.length - 1));
  const candidate = lockedNote ?? (query.trim() ? matches[highlightIdx] ?? null : null);
  const suggested = useMemo(() => suggestRelation(body, candidate?.title ?? ""), [body, candidate?.title]);

  const commit = useCallback(
    async (kind: string, target: NoteSummary) => {
      const merged = mergeInlineRelations(
        relationsRef.current,
        [{ kind, target: target.title }],
        (t) => resolveNote(t, appRef.current.notes),
        noteRef.current.id,
      );
      if (merged.added.length === 0) {
        appRef.current.toast("Already related that way");
        closeAdd();
        return;
      }
      const updated = await save(merged.all);
      if (updated) {
        appRef.current.toast(`${relationInfo(kind).verb} ${target.title}`, "ok");
        closeAdd();
      }
    },
    [closeAdd, save],
  );

  const changeKind = useCallback(
    async (r: Relation, kind: string) => {
      setEditingKind(null);
      const next = relationsRef.current.map((x) => (x.kind === r.kind && x.target === r.target ? { kind, target: r.target } : x));
      const merged = mergeInlineRelations(
        next,
        [],
        (t) => resolveNote(t, appRef.current.notes),
        noteRef.current.id,
      );
      const cleaned = merged.all;
      const updated = await save(cleaned);
      if (updated) appRef.current.toast(`${relationInfo(kind).verb} ${r.target}`, "ok");
    },
    [save],
  );

  const removeRelation = useCallback(
    async (r: Relation) => {
      let removed = false;
      const next = relationsRef.current.filter((x) => {
        if (removed) return true;
        if (x.kind === r.kind && x.target === r.target) {
          removed = true;
          return false;
        }
        return true;
      });
      const ok = await save(next);
      if (ok) appRef.current.toast(`Removed · ${relationInfo(r.kind).verb} ${r.target}`);
    },
    [save],
  );

  const cancelHidePreview = useCallback(() => {
    if (previewHide.current) {
      window.clearTimeout(previewHide.current);
      previewHide.current = null;
    }
  }, []);
  const hidePreview = useCallback(() => {
    if (previewTimer.current) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
    cancelHidePreview();
    setPreview(null);
  }, [cancelHidePreview]);
  const scheduleHidePreview = useCallback(() => {
    cancelHidePreview();
    previewHide.current = window.setTimeout(() => {
      previewHide.current = null;
      setPreview(null);
    }, 170);
  }, [cancelHidePreview]);
  const showPreview = useCallback(
    (target: NoteSummary, el: Element, immediate = false) => {
      if (previewTimer.current) {
        window.clearTimeout(previewTimer.current);
        previewTimer.current = null;
      }
      cancelHidePreview();
      const chip = rectOf(el);
      const stripRect = rootRef.current?.getBoundingClientRect();
      const rect: PreviewRect = stripRect
        ? { left: chip.left, top: chip.top, right: chip.right, bottom: stripRect.bottom }
        : chip;
      const open = () => {
        const cached = cacheRef.current.get(target.id);
        const fresh = cached && cached.note.updated_ms === target.updated_ms ? cached : null;
        setPreview({ targetId: target.id, title: target.title, rect, data: fresh });
        if (!fresh) {
          appRef.current.backend
            .readNote(target.id)
            .then((read) => {
              cacheRef.current.set(target.id, read);
              setPreview((p) => (p && p.targetId === target.id ? { ...p, data: read } : p));
            })
            .catch(() => {
              /* preview is best-effort */
            });
        }
      };
      if (immediate) open();
      else
        previewTimer.current = window.setTimeout(() => {
          previewTimer.current = null;
          open();
        }, 140);
    },
    [cancelHidePreview],
  );

  useEffect(
    () => () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
      if (previewHide.current) window.clearTimeout(previewHide.current);
    },
    [],
  );

  useEffect(() => {
    if (!adding && !who) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (adding && rootRef.current && !rootRef.current.contains(t)) closeAdd();
      const el = t as Element;
      if (who && !(typeof el.closest === "function" && el.closest(".rel-in-wrap"))) setWho(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (adding) {
        e.preventDefault();
        e.stopPropagation();
        closeAdd();
      } else if (who) {
        setWho(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [adding, who, closeAdd]);

  useEffect(() => {
    if (!adding) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [adding]);

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!lockedId) setHighlight((h) => Math.min(Math.max(0, matches.length - 1), h + 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!lockedId) setHighlight((h) => Math.max(0, h - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (lockedId && lockedNote) {
        void commit(suggested.kind, lockedNote);
        return;
      }
      if (!matches.length) return;
      const picked = matches[highlightIdx];
      if (!picked) return;
      setLockedId(picked.id);
      setQuery(picked.title);
      setHighlight(0);
    }
  };

  const hasAny = relations.length > 0 || incoming.length > 0;

  return (
    <div
      className={`rel-strip ${hasAny ? "" : "rel-strip-empty"}`}
      ref={rootRef}
      data-testid="relations-strip"
      aria-label="Relations"
    >
      {relations.length > 0 ? (
        <div className="rel-out" data-testid="rel-outgoing">
          {relations.map((r, i) => {
            const meta = relationInfo(r.kind);
            const resolved = resolveNote(r.target, app.notes);
            return (
              <span
                key={`${r.kind}-${r.target}-${i}`}
                className="rel-chip"
                style={{ ["--c" as string]: meta.hue }}
                data-kind={meta.id}
                data-testid="rel-chip"
                data-rel-kind={meta.id}
                data-rel-target={resolved?.title ?? r.target}
              >
                <button
                  className="rel-chip-kind"
                  data-testid="rel-chip-kind"
                  aria-label={`Change type of relation to ${resolved?.title ?? r.target}`}
                  title={`Change type — now ${meta.verb}`}
                  style={{ ["--c" as string]: meta.hue }}
                  onClick={() => setEditingKind((k) => (k === `${r.kind}|${r.target}` ? null : `${r.kind}|${r.target}`))}
                >
                  <span className="rel-chip-glyph" aria-hidden="true">
                    {meta.glyph}
                  </span>
                  <span className="rel-chip-verb">{meta.verb}</span>
                </button>
                <button
                  className="rel-chip-main"
                  onClick={() => {
                    hidePreview();
                    if (resolved) app.openNote(resolved.id);
                    else void app.newNote({ title: r.target });
                  }}
                  onMouseEnter={(e) => {
                    if (resolved) showPreview(resolved, e.currentTarget);
                  }}
                  onMouseLeave={scheduleHidePreview}
                  onFocus={(e) => {
                    if (resolved) showPreview(resolved, e.currentTarget, true);
                  }}
                  onBlur={scheduleHidePreview}
                  title={
                    resolved
                      ? `${relationSentence(meta, note.title, resolved.title, false)} — open`
                      : `${r.target} doesn't exist yet — click to create it`
                  }
                >
                  <Icon name={meta.icon} size={12} className="rel-chip-ic" />
                  <span className="rel-chip-title">{resolved ? resolved.title : r.target}</span>
                </button>
                <button
                  className="rel-chip-x"
                  data-testid="rel-chip-remove"
                  aria-label={`Remove relation: ${meta.verb} ${r.target}`}
                  title="Remove relation"
                  onClick={() => void removeRelation(r)}
                >
                  <Icon name="close" size={12} />
                </button>
                {editingKind === `${r.kind}|${r.target}` && (
                  <div className="rel-chip-picker">
                    <RelationKindPicker
                      suggested={meta.id}
                      current={meta.id}
                      autoFocus
                      testId="rel-chip-kind-picker"
                      onPick={(m: RelationMeta) => void changeKind(r, m.id)}
                      onClose={() => setEditingKind(null)}
                    />
                  </div>
                )}
              </span>
            );
          })}
          <button className="rel-add-chip" data-testid="relate-add" onClick={openAdd} aria-label="Relate this stream">
            <Icon name="plus" size={12} />
            <span>Relate</span>
          </button>
        </div>
      ) : (
        <>
          <button className="rel-quiet" data-testid="relate-empty" onClick={openAdd}>
            <Icon name="plus" size={12} />
            <span>Relate this stream</span>
          </button>
          {!hasAny && (
            <span className="rel-quiet-hint">
              or write “<em>contradicts [[Note]]</em>”
            </span>
          )}
        </>
      )}

      {incoming.length > 0 && (
        <div className="rel-in" data-testid="rel-incoming" aria-label="Incoming relations">
          <span className="rel-in-mark" aria-hidden="true">
            <Icon name="arrowLeft" size={12} />
          </span>
          {incoming.map((g) => (
            <span className="rel-in-wrap" key={g.id}>
              <button
                className={`rel-in-chip ${who === g.id ? "on" : ""}`}
                data-kind={g.id}
                data-testid="rel-in-chip"
                style={{ ["--c" as string]: g.meta.hue }}
                aria-expanded={who === g.id}
                title={`${g.count} ${g.count === 1 ? "stream" : "streams"} ${g.meta.inverse} this one`}
                onClick={() => setWho((w) => (w === g.id ? null : g.id))}
              >
                <span className="rel-in-glyph" aria-hidden="true">
                  {g.meta.glyph}
                </span>
                <Icon name={g.meta.icon} size={12} />
                <span>
                  {g.meta.inverse} {g.count}
                </span>
              </button>
              {who === g.id && (
                <WhoPopover
                  group={g}
                  onPick={(id) => {
                    setWho(null);
                    app.openNote(id);
                  }}
                />
              )}
            </span>
          ))}
        </div>
      )}

      {adding && (
        <div className="rel-add" data-testid="relate-popover" role="dialog" aria-label="Relate this stream">
          <div className="rel-add-head">
            <Icon name="search" size={16} />
            <input
              ref={inputRef}
              className="rel-add-input"
              data-testid="relate-input"
              type="text"
              autoFocus
              placeholder="Which stream?"
              aria-label="Which stream?"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLockedId(null);
                setHighlight(0);
              }}
              onKeyDown={onInputKey}
            />
            {candidate && <span className="rel-add-target">→ {candidate.title}</span>}
            <kbd className="rel-kbd">esc</kbd>
          </div>

          {candidate && lockedId && (
            <div className="rel-add-kinds" role="group" aria-label={`How does this stream relate to ${candidate.title}?`}>
              <div className="rel-add-how">
                How does this stream relate to <b>{candidate.title}</b>?
                {suggested.cue && (
                  <span className="rel-add-cue">
                    suggested · your stream says “{suggested.cue}”
                  </span>
                )}
              </div>
              <RelationKindPicker
                suggested={suggested.kind}
                autoFocus
                testId="relate-kind-picker"
                onPick={(m) => void commit(m.id, candidate)}
                onClose={closeAdd}
              />
            </div>
          )}
          {candidate && !lockedId && (
            <div className="rel-add-hint">Pick a stream, then how it relates — or press Enter.</div>
          )}
          {!candidate && query.trim() !== "" && (
            <div className="rel-add-empty">No stream called “{query.trim()}”. Try another name.</div>
          )}
          {!lockedId && matches.length > 0 && (
            <div className="rel-matches" role="listbox" aria-label="Streams">
              {matches.map((n, i) => (
                <button
                  key={n.id}
                  role="option"
                  aria-selected={i === highlightIdx}
                  className={`rel-match ${i === highlightIdx ? "on" : ""}`}
                  data-testid="relate-match"
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHighlight(i)}
                  onClick={() => {
                    setLockedId(n.id);
                    setQuery(n.title);
                    setHighlight(0);
                  }}
                >
                  <span className="rel-match-dot" data-s={STATE_HUE[noteState(n)]} />
                  <span className="rel-match-title">{n.title}</span>
                  <span className="rel-match-path">{n.path.replace(/\.md$/, "")}</span>
                </button>
              ))}
            </div>
          )}
          {error && <div className="rel-error">{error}</div>}
        </div>
      )}

      {preview &&
        createPortal(
          <PreviewCard preview={preview} onEnter={cancelHidePreview} onLeave={scheduleHidePreview} />,
          document.body,
        )}
      {busy ? <span className="sr-only" role="status">Saving relation…</span> : null}
    </div>
  );
}

/** Rail section: relations grouped by kind with counts, outgoing and incoming. */
export function RelationsRailSection({
  note,
  extra,
}: {
  note: NoteSummary;
  extra?: Record<string, unknown>;
}) {
  const app = useApp();
  const relations = useMemo(() => relationsFromExtra(extra), [extra]);
  const outgoing = useMemo(
    () => outgoingGroups(relations, (t) => resolveNote(t, app.notes)),
    [relations, app.notes],
  );
  const incoming = useMemo(
    () => incomingGroups(app.graph?.edges ?? [], note.id, (id) => app.notes.find((n) => n.id === id)?.title),
    [app.graph, app.notes, note.id],
  );
  const total = relations.length + incoming.reduce((n, g) => n + g.count, 0);

  return (
    <div className="rail-section rel-rail" data-testid="rail-relations">
      <h4>
        Relations {total > 0 && <span className="rel-rail-total">{total}</span>}
      </h4>
      {total === 0 && <div className="rail-empty">Nothing relates here yet.</div>}
      {outgoing.map((g) => (
        <div className="rel-rail-group" key={`out-${g.id}`} data-kind={g.id} data-testid="rail-rel-group">
          <div className="rel-rail-head" style={{ ["--c" as string]: g.meta.hue }}>
            <Icon name={g.meta.icon} size={12} />
            <b>{g.meta.verb}</b>
            <em>{g.count}</em>
          </div>
          {g.targets.map((t, i) =>
            t.resolved ? (
              <button
                key={`${t.target}-${i}`}
                className="rail-link rel-rail-link"
                onClick={() => app.openNote(t.resolved!.id)}
              >
                <i style={{ ["--c" as string]: g.meta.hue }} />
                {t.resolved.title}
              </button>
            ) : (
              <button
                key={`${t.target}-${i}`}
                className="rail-link rel-rail-link"
                onClick={() => void app.newNote({ title: t.target })}
                title={`Create “${t.target}”`}
              >
                <i style={{ ["--c" as string]: g.meta.hue }} />
                {t.target}
                <span className="rel-rail-create">create</span>
              </button>
            ),
          )}
        </div>
      ))}
      {incoming.map((g) => (
        <div className="rel-rail-group" key={`in-${g.id}`} data-kind={g.id} data-testid="rail-rel-group">
          <div className="rel-rail-head in" style={{ ["--c" as string]: g.meta.hue }}>
            <Icon name={g.meta.icon} size={12} />
            <b>{g.meta.inverse}</b>
            <em>{g.count}</em>
          </div>
          {g.sources.map((s) => (
            <button key={s.noteId} className="rail-link rel-rail-link" onClick={() => app.openNote(s.noteId)}>
              <i style={{ ["--c" as string]: g.meta.hue }} />
              {s.title}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
