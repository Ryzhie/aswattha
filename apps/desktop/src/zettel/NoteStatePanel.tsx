// Editor components for the lifecycle state chip and the typed-relations
// row. The state the evidence implies is shown as one pill with its reason
// and a one-tap apply; relations infer their kind and search notes by
// type-ahead. Both call the backend's rule-enforcing commands.

import { useEffect, useMemo, useRef, useState } from "react";
import { STATE_HUE, STATE_LABEL, noteState } from "../lib/format";
import type { NoteState, NoteSummary, RelationInput } from "../lib/types";
import { useApp } from "../state/store";
import { inferRelationKind } from "./infer";
import { NotePicker } from "./NotePicker";
import {
  checkTransition,
  countEdits,
  RELATION_TYPES,
  STATES,
  STATE_MEANING,
  relationHint,
  relationsFromExtra,
  suggestState,
  type StateSuggestion,
} from "./states";
import { resolveNote } from "./ways";

type NoteWithBlocks = NoteSummary & { blocks?: { moment_count?: number }[] };

export function StateSuggestionPill({
  suggestion,
  current,
  onApply,
  busy,
}: {
  suggestion: StateSuggestion;
  current?: NoteState;
  onApply?: (to: NoteState, reason: string) => void;
  busy?: boolean;
}) {
  const isCurrent = suggestion.state === current;
  return (
    <span className={`zt-suggest-pill ${isCurrent ? "is-current" : ""}`} data-testid="state-suggestion" title={suggestion.rule}>
      <i className="zt-suggest-dot" />
      <span className="zt-suggest-body">
        <b>{STATE_LABEL[suggestion.state]}</b> — {suggestion.reason}
      </span>
      {isCurrent ? (
        <em className="zt-suggest-tag">fits</em>
      ) : (
        <button
          type="button"
          className="zt-suggest-apply"
          data-testid="state-suggestion-use"
          disabled={busy || !suggestion.allowed}
          title={suggestion.rule}
          onClick={() => onApply?.(suggestion.state, suggestion.reason)}
        >
          {suggestion.allowed ? "Use" : "Needs more"}
        </button>
      )}
    </span>
  );
}

export function StateChipEditor({
  note,
  extra,
  body,
  onChanged,
}: {
  note: NoteWithBlocks;
  extra?: Record<string, unknown>;
  body?: string;
  onChanged?: (summary: NoteSummary) => void;
}) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [links, setLinks] = useState(0);
  const [returnsPassed, setReturnsPassed] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = noteState(note);

  useEffect(() => {
    let cancelled = false;
    const contexts = app.graph?.edges.filter((e) => e.from === note.id || e.to === note.id).length ?? 0;
    setLinks(contexts);
    app.backend
      .practiceState()
      .then((store) => {
        if (cancelled) return;
        const passed = store.attempts.some(
          (a) =>
            a.note_id === note.id &&
            (((a.kind === "claim_return" || a.kind === "wager_return") && (a.grade === "confirmed" || a.grade === "modified")) ||
              (a.kind === "blind_recall" && a.grade === "unchanged")),
        );
        setReturnsPassed(passed);
      })
      .catch(() => {
        /* keep the note-local evidence */
      });
    return () => {
      cancelled = true;
    };
  }, [app.backend, app.graph, note.id, note.updated_ms]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const edits = useMemo(() => countEdits(note.blocks, extra), [note.blocks, extra]);
  const suggestion = useMemo(
    () =>
      suggestState({
        current,
        body: body ?? "",
        extra,
        tags: note.tags,
        links,
        edits,
        returnsPassed,
      }),
    [current, body, extra, note.tags, links, edits, returnsPassed],
  );

  const transition = async (to: string, reason?: string) => {
    if (busy || to === current) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await app.backend.setNoteState(note.id, to, reason?.trim() || undefined);
      app.upsertNote(updated);
      onChanged?.(updated);
      void app.refreshGraph();
      void app.refreshHome();
      app.toast(`Was ${STATE_LABEL[current]}, now ${STATE_LABEL[noteState(updated)]}`, "ok");
      setOpen(false);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e).replace(/^invalid argument: /, ""));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="zt-chip-wrap" ref={wrapRef}>
      <div className="zt-state-row">
        <button
          className="state-chip zt-state-btn"
          data-s={STATE_HUE[current]}
          data-testid="state-chip-btn"
          onClick={() => {
            setOpen((v) => !v);
            setError(null);
          }}
          aria-haspopup="menu"
          aria-expanded={open}
          title="Change lifecycle state"
        >
          <i />
          <span>{STATE_LABEL[current]}</span>
          <em>▾</em>
        </button>
        {suggestion.state !== current && (
          <StateSuggestionPill suggestion={suggestion} current={current} busy={busy} onApply={(to, reason) => void transition(to, reason)} />
        )}
      </div>
      {open && (
        <div className="zt-pop zt-state-pop" role="menu" aria-label="Lifecycle states">
          <div className="zt-pop-head">
            <span className="zt-pop-title">Lifecycle</span>
            <span className="zt-pop-sub">One tap moves it. Promotion is deliberate; demotion is always allowed; archived is not deletion.</span>
          </div>
          <div className="zt-state-list">
            {STATES.map((s) => {
              const check = checkTransition({
                from: current,
                to: s,
                extra,
                tags: note.tags,
                body: body ?? "",
                evidence: { returnsPassed, contexts: links },
              });
              const isCurrent = s === current;
              return (
                <button
                  key={s}
                  role="menuitem"
                  className={`zt-state-opt ${isCurrent ? "current" : ""} ${check.allowed ? "" : "blocked"}`}
                  disabled={isCurrent || busy}
                  onClick={() => void transition(s, s === suggestion.state ? suggestion.reason : undefined)}
                  title={check.rule}
                >
                  <span className="zt-state-opt-top">
                    <span className="state-chip" data-s={STATE_HUE[s]}>
                      <i />
                      <span>{STATE_LABEL[s]}</span>
                    </span>
                    {isCurrent && <em>current</em>}
                    {!isCurrent && !check.allowed && <em className="blocked-tag">needs more</em>}
                    {!isCurrent && check.allowed && s === suggestion.state && <em className="suggested-tag">suggested</em>}
                  </span>
                  <span className="zt-state-opt-meaning">{STATE_MEANING[s]}</span>
                  <span className={`zt-state-opt-rule ${check.allowed ? "" : "blocked"}`}>{check.rule}</span>
                </button>
              );
            })}
          </div>
          {error && (
            <div className="zt-pop-foot">
              <div className="zt-error">{error}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function RelationsEditor({
  note,
  extra,
  onChanged,
}: {
  note: NoteSummary;
  extra?: Record<string, unknown>;
  onChanged?: (summary: NoteSummary) => void;
}) {
  const app = useApp();
  const relations = useMemo(() => relationsFromExtra(extra), [extra]);
  const [adding, setAdding] = useState(false);
  const [kindOverride, setKindOverride] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = useMemo(() => app.notes.filter((n) => n.id !== note.id), [app.notes, note.id]);
  const inferred = useMemo(() => inferRelationKind(`${note.title} ${target}`, { defaultKind: "supports" }), [note.title, target]);
  const kind = kindOverride ?? inferred.kind;
  const orderedKinds = useMemo(() => {
    const rest = RELATION_TYPES.filter((r) => r.id !== kind);
    const first = RELATION_TYPES.find((r) => r.id === kind);
    return first ? [first, ...rest] : rest;
  }, [kind]);

  const save = async (next: RelationInput[]) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await app.backend.setNoteRelations(note.id, next);
      app.upsertNote(updated);
      onChanged?.(updated);
      void app.refreshGraph();
      return true;
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e).replace(/^invalid argument: /, ""));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addRelation = async () => {
    const trimmed = target.trim();
    if (!trimmed) return;
    const next = [...relations, { kind, target: trimmed }];
    const ok = await save(next);
    if (ok) {
      app.toast(`Relation added: ${kind} → ${trimmed}`, "ok");
      setAdding(false);
      setTarget("");
      setKindOverride(null);
    }
  };

  const removeRelation = async (r: RelationInput) => {
    const next = relations.filter(
      (x, i) => !(x.kind === r.kind && x.target === r.target && relations.findIndex((y) => y.kind === r.kind && y.target === r.target) === i),
    );
    const ok = await save(next);
    if (ok) app.toast(`Relation removed: ${r.kind} → ${r.target}`);
  };

  return (
    <div className="zt-relations">
      <span className="zt-relations-label">Relations</span>
      {relations.length === 0 && !adding && <span className="zt-relations-empty">No typed relations yet — link this note into the web.</span>}
      {relations.map((r, i) => {
        const resolved = resolveNote(r.target, app.notes);
        return (
          <span className="zt-rel-chip" key={`${r.kind}-${r.target}-${i}`} title={relationHint(r.kind)}>
            <b>{r.kind}</b>
            <span className="zt-rel-arrow">→</span>
            {resolved ? (
              <button className="zt-rel-target" onClick={() => app.openNote(resolved.id)}>
                {resolved.title}
              </button>
            ) : (
              <span className="zt-rel-target unresolved">{r.target}</span>
            )}
            <button className="zt-rel-x" aria-label={`Remove relation ${r.kind} ${r.target}`} onClick={() => void removeRelation(r)}>
              ×
            </button>
          </span>
        );
      })}
      {adding ? (
        <div className="zt-rel-composer">
          <NotePicker
            notes={candidates}
            value={target}
            onChange={(v) => setTarget(v)}
            placeholder="Search a stream to link…"
            ariaLabel="Target stream"
            testId="rel-target-picker"
            autoFocus
          />
          <div className="zt-rel-chips" role="group" aria-label="Relation type">
            {orderedKinds.map((r) => (
              <button
                key={r.id}
                type="button"
                className={`zt-chip zt-rel-kind ${kind === r.id ? "on" : ""}`}
                title={r.hint}
                aria-pressed={kind === r.id}
                onClick={() => setKindOverride(r.id)}
              >
                {r.label}
              </button>
            ))}
          </div>
          <div className="zt-rel-preview" data-testid="rel-preview">
            {target.trim() ? (
              <>
                Will record: <b>{kind}</b> → <b>“{target.trim()}”</b>
              </>
            ) : (
              <>
                Suggested: <b>{kind}</b> — pick a note and the relation is inferred, tap a chip to change it
              </>
            )}
          </div>
          <div className="zt-inline-actions">
            <button
              className="pill-ghost zt-mini"
              onClick={() => {
                setAdding(false);
                setTarget("");
                setKindOverride(null);
                setError(null);
              }}
            >
              Cancel
            </button>
            <button className="pill-ink zt-mini" data-testid="rel-add-btn" disabled={busy || !target.trim()} onClick={() => void addRelation()}>
              Add relation
            </button>
          </div>
          {error && <span className="zt-error">{error}</span>}
        </div>
      ) : (
        <button className="zt-add-rel" onClick={() => setAdding(true)}>
          + Relation
        </button>
      )}
      {error && !adding && <span className="zt-error">{error}</span>}
    </div>
  );
}
