// Editor components for the lifecycle state chip and the typed-relations
// row. Both call the backend's rule-enforcing commands and explain the rule
// before anything is written.

import { useEffect, useMemo, useRef, useState } from "react";
import { STATE_HUE, STATE_LABEL, noteState } from "../lib/format";
import type { NoteSummary, RelationInput } from "../lib/types";
import { useApp } from "../state/store";
import {
  checkTransition,
  RELATION_GROUPS,
  RELATION_TYPES,
  STATES,
  STATE_MEANING,
  relationHint,
  relationsFromExtra,
  type StateEvidence,
} from "./states";
import { resolveNote } from "./ways";

export function StateChipEditor({
  note,
  extra,
  body,
  onChanged,
}: {
  note: NoteSummary;
  extra?: Record<string, unknown>;
  body?: string;
  onChanged?: (summary: NoteSummary) => void;
}) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [evidence, setEvidence] = useState<StateEvidence>({ returnsPassed: false, contexts: 0 });
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = noteState(note);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const contexts = app.graph?.edges.filter((e) => e.from === note.id || e.to === note.id).length ?? 0;
    setEvidence({ returnsPassed: false, contexts });
    app.backend
      .practiceState()
      .then((store) => {
        if (cancelled) return;
        const returnsPassed = store.attempts.some(
          (a) =>
            a.note_id === note.id &&
            (((a.kind === "claim_return" || a.kind === "wager_return") && (a.grade === "confirmed" || a.grade === "modified")) ||
              (a.kind === "blind_recall" && a.grade === "unchanged")),
        );
        setEvidence({ returnsPassed, contexts });
      })
      .catch(() => {
        /* keep the note-local evidence */
      });
    return () => {
      cancelled = true;
    };
  }, [open, app.backend, app.graph, note.id]);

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

  const transition = async (to: string) => {
    if (busy || to === current) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await app.backend.setNoteState(note.id, to, reason.trim() || undefined);
      app.upsertNote(updated);
      onChanged?.(updated);
      void app.refreshGraph();
      void app.refreshHome();
      app.toast(`Was ${STATE_LABEL[current]}, now ${STATE_LABEL[noteState(updated)]}`, "ok");
      setOpen(false);
      setReason("");
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e).replace(/^invalid argument: /, ""));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="zt-chip-wrap" ref={wrapRef}>
      <button
        className="state-chip zt-state-btn"
        data-s={STATE_HUE[current]}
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
      {open && (
        <div className="zt-pop zt-state-pop" role="menu" aria-label="Lifecycle states">
          <div className="zt-pop-head">
            <span className="zt-pop-title">Lifecycle</span>
            <span className="zt-pop-sub">Promotion is deliberate; demotion is always allowed; archived is not deletion.</span>
          </div>
          <div className="zt-state-list">
            {STATES.map((s) => {
              const check = checkTransition({
                from: current,
                to: s,
                extra,
                tags: note.tags,
                body: body ?? "",
                evidence,
              });
              const isCurrent = s === current;
              return (
                <button
                  key={s}
                  role="menuitem"
                  className={`zt-state-opt ${isCurrent ? "current" : ""} ${check.allowed ? "" : "blocked"}`}
                  disabled={isCurrent || busy}
                  onClick={() => void transition(s)}
                  title={check.rule}
                >
                  <span className="zt-state-opt-top">
                    <span className="state-chip" data-s={STATE_HUE[s]}>
                      <i />
                      <span>{STATE_LABEL[s]}</span>
                    </span>
                    {isCurrent && <em>current</em>}
                    {!isCurrent && !check.allowed && <em className="blocked-tag">needs more</em>}
                  </span>
                  <span className="zt-state-opt-meaning">{STATE_MEANING[s]}</span>
                  <span className={`zt-state-opt-rule ${check.allowed ? "" : "blocked"}`}>{check.rule}</span>
                </button>
              );
            })}
          </div>
          <div className="zt-pop-foot">
            <input
              type="text"
              placeholder="Reason (optional, recorded in History)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            {error && <div className="zt-error">{error}</div>}
          </div>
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
  const [kind, setKind] = useState("supports");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = useMemo(() => app.notes.filter((n) => n.id !== note.id), [app.notes, note.id]);
  useEffect(() => {
    if (!adding) return;
    if (!target && candidates.length) setTarget(candidates[0].title);
  }, [adding, candidates, target]);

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
    if (!target.trim()) return;
    const next = [...relations, { kind, target: target.trim() }];
    const ok = await save(next);
    if (ok) {
      app.toast(`Relation added: ${kind} → ${target.trim()}`, "ok");
      setAdding(false);
    }
  };

  const removeRelation = async (r: RelationInput) => {
    const next = relations.filter((x, i) => !(x.kind === r.kind && x.target === r.target && relations.findIndex((y) => y.kind === r.kind && y.target === r.target) === i));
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
        <span className="zt-rel-form">
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Relation type">
            {RELATION_GROUPS.map((g) => (
              <optgroup key={g} label={g}>
                {RELATION_TYPES.filter((r) => r.group === g).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label} — {r.hint}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Target note">
            {candidates.length === 0 && <option value="">No other notes yet</option>}
            {candidates.map((n) => (
              <option key={n.id} value={n.title}>
                {n.title}
              </option>
            ))}
          </select>
          <button className="pill-ink zt-mini" disabled={busy || !target} onClick={() => void addRelation()}>
            Add
          </button>
          <button className="pill-ghost zt-mini" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </span>
      ) : (
        <button className="zt-add-rel" onClick={() => setAdding(true)}>
          + Relation
        </button>
      )}
      {error && <span className="zt-error">{error}</span>}
    </div>
  );
}
