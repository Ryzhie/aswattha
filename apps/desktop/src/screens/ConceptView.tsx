// W68 — the concept view: one branch of the tree opened. Its notes laid out
// by their exact relations, the integration score stated in plain words, the
// relations that hold it together, the members, and the tools to edit them.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../styles/concepts.css";
import { useApp } from "../state/store";
import { Icon } from "../lib/icons";
import { CONCEPT_PALETTE, conceptCss } from "../lib/concepts";
import { NotePicker } from "../zettel/NotePicker";
import { isRelationKind, relationInfo } from "../zettel/relationModel";
import type { ConceptDetail, ConceptHolding, ConceptMember, NoteSummary } from "../lib/types";

interface P {
  x: number;
  y: number;
}

/** Deterministic little force layout: springs along the holding ties. */
function layoutNotes(members: ConceptMember[], holding: ConceptHolding[]): { pos: P[]; bound: number } {
  const n = members.length;
  const pos: P[] = members.map((_, i) => {
    const a = (i / Math.max(1, n)) * Math.PI * 2;
    return { x: Math.cos(a) * 120, y: Math.sin(a) * 120 };
  });
  const idx = new Map(members.map((m, i) => [m.id, i]));
  for (let iter = 0; iter < 90; iter++) {
    const k = 1 - iter / 140;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = pos[i].x - pos[j].x;
        const dy = pos[i].y - pos[j].y;
        const d2 = Math.max(50, dx * dx + dy * dy);
        const d = Math.sqrt(d2);
        const f = (2200 / d2) * k;
        pos[i].x += (dx / d) * f;
        pos[i].y += (dy / d) * f;
        pos[j].x -= (dx / d) * f;
        pos[j].y -= (dy / d) * f;
      }
    }
    for (const h of holding) {
      const a = idx.get(h.from_id);
      const b = idx.get(h.to_id);
      if (a === undefined || b === undefined) continue;
      const dx = pos[b].x - pos[a].x;
      const dy = pos[b].y - pos[a].y;
      const d = Math.hypot(dx, dy) || 1;
      const rest = 155 - Math.min(60, h.weight * 55);
      const f = (d - rest) * 0.045 * k * (0.4 + h.weight);
      pos[a].x += (dx / d) * f;
      pos[a].y += (dy / d) * f;
      pos[b].x -= (dx / d) * f;
      pos[b].y -= (dy / d) * f;
    }
    for (const p of pos) {
      p.x *= 0.985;
      p.y *= 0.985;
    }
  }
  const bound = Math.max(118, ...pos.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)))) + 48;
  return { pos, bound };
}

function tieColour(h: ConceptHolding): string {
  if (h.basis === "relation" && isRelationKind(h.kind)) return relationInfo(h.kind).hex;
  if (h.basis === "echo") return "var(--accent)";
  if (h.basis === "link") return "var(--dim)";
  return "var(--amber)";
}

function tieVerb(h: ConceptHolding): string {
  if (h.basis === "relation") return isRelationKind(h.kind) ? relationInfo(h.kind).verb : h.kind;
  if (h.basis === "echo") return "close echo";
  if (h.basis === "link") return "links to";
  return h.kind;
}

export function ConceptView({ conceptId, active }: { conceptId: string; active: boolean }) {
  const app = useApp();
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [name, setName] = useState("");
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState("");
  const [mergeWith, setMergeWith] = useState("");
  const [busy, setBusy] = useState(false);
  const loadedRef = useRef<string>("");

  const load = useCallback(async () => {
    try {
      const d = await app.backend.conceptDetail(conceptId);
      setDetail(d);
      setMissing(false);
      setName((cur) => (loadedRef.current === d.concept.id && cur === d.concept.name ? cur : d.concept.name));
      loadedRef.current = d.concept.id;
    } catch {
      setDetail(null);
      setMissing(true);
    }
  }, [app.backend, conceptId]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conceptId]);

  const after = useCallback(async () => {
    await app.refreshConcepts();
    void app.refreshGraph();
    await load();
  }, [app, load]);

  const commitName = useCallback(async () => {
    if (!detail) return;
    const next = name.trim();
    if (!next || next === detail.concept.name) return;
    try {
      await app.backend.conceptRename(detail.concept.id, next);
      app.setTabTitle(`concept:${detail.concept.id}`, next);
      await after();
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    }
  }, [after, app, detail, name]);

  const setColour = useCallback(
    async (colour: string) => {
      if (!detail) return;
      try {
        await app.backend.conceptSetColor(detail.concept.id, colour);
        await after();
      } catch (e) {
        app.toast(String(e instanceof Error ? e.message : e), "error");
      }
    },
    [after, app, detail],
  );

  const addNote = useCallback(
    async (note: NoteSummary) => {
      if (!detail) return;
      setBusy(true);
      try {
        await app.backend.conceptAddNote(detail.concept.id, note.id);
        setPick("");
        await after();
      } catch (e) {
        app.toast(String(e instanceof Error ? e.message : e), "error");
      }
      setBusy(false);
    },
    [after, app, detail],
  );

  const removeNote = useCallback(
    async (memberId: string) => {
      if (!detail) return;
      try {
        await app.backend.conceptRemoveNote(detail.concept.id, memberId);
        await after();
      } catch (e) {
        app.toast(String(e instanceof Error ? e.message : e), "error");
      }
    },
    [after, app, detail],
  );

  const merge = useCallback(async () => {
    if (!detail || !mergeWith) return;
    try {
      await app.backend.conceptMerge(detail.concept.id, mergeWith);
      setMergeWith("");
      await after();
      app.toast("Branches merged", "ok");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    }
  }, [after, app, detail, mergeWith]);

  const dissolve = useCallback(async () => {
    if (!detail) return;
    try {
      await app.backend.conceptDissolve(detail.concept.id);
      await app.refreshConcepts();
      void app.refreshGraph();
      app.toast("Branch dissolved — its notes are untouched", "ok");
      setMissing(true);
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    }
  }, [app, detail]);

  const diagram = useMemo(
    () => (detail ? layoutNotes(detail.members, detail.holding) : null),
    [detail],
  );
  const memberIndex = useMemo(() => {
    const map = new Map<string, number>();
    detail?.members.forEach((m, i) => map.set(m.id, i));
    return map;
  }, [detail]);

  const others = useMemo(
    () => app.concepts.filter((c) => c.id !== detail?.concept.id),
    [app.concepts, detail],
  );

  if (missing) {
    return (
      <div className="concept-view" data-testid="concept-view">
        <div className="cv-missing">
          <div className="cv-eyebrow">Branch</div>
          <h2>This branch has dissolved.</h2>
          <p>Its notes are still in the vault — dissolve never touches a note.</p>
          <button className="ui-btn ui-btn-primary" onClick={() => app.openSurface("explore")}>
            Back to the Canopy
          </button>
        </div>
      </div>
    );
  }
  if (!detail || !diagram) {
    return (
      <div className="concept-view" data-testid="concept-view">
        <div className="cv-missing">
          <div className="cv-eyebrow">Branch</div>
          <p>Opening the branch…</p>
        </div>
      </div>
    );
  }

  const c = detail.concept;
  const colour = conceptCss(c.color);
  const relationTies = detail.holding.filter((h) => h.basis === "relation").length;
  const echoTies = detail.holding.filter((h) => h.basis === "echo").length;

  return (
    <div className="concept-view" data-testid="concept-view" data-concept-id={c.id} data-active={active ? "1" : "0"} style={{ ["--cv-c" as string]: colour }}>
      <header className="cv-head">
        <div className="cv-eyebrow">
          <span className="cv-branch-dot" />
          <span>Branch of the tree</span>
        </div>
        <div className="cv-title-row">
          <input
            className="cv-name"
            data-testid="concept-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void commitName()}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") {
                setName(c.name);
                (e.target as HTMLInputElement).blur();
              }
            }}
            aria-label="Concept name"
            spellCheck={false}
          />
          <div className="cv-swatches" role="group" aria-label="Branch colour">
            {CONCEPT_PALETTE.map((p) => (
              <button
                key={p.id}
                className={`cv-swatch ${p.id === c.color ? "on" : ""}`}
                title={p.label}
                aria-label={p.label}
                style={{ ["--sw" as string]: p.css }}
                onClick={() => void setColour(p.id)}
              />
            ))}
          </div>
        </div>
        <p className="cv-summary" data-testid="concept-summary">
          {c.summary}
        </p>
        <div className="cv-counts">
          <span>
            <b>{detail.members.length}</b> notes
          </span>
          <span>
            <b>{relationTies}</b> {relationTies === 1 ? "relation" : "relations"}
          </span>
          <span>
            <b>{echoTies}</b> {echoTies === 1 ? "echo" : "echoes"}
          </span>
          <span>
            <b>{detail.outside_ties}</b> outside {detail.outside_ties === 1 ? "tie" : "ties"}
          </span>
        </div>
      </header>

      <section className="cv-scores" aria-label="How well this branch holds together">
        <div className="cv-score-card">
          <div className="cv-score-head">
            <span className="cv-score-label">Integration</span>
            <span className="cv-score-pill" data-testid="concept-integration-label">
              {detail.integration_label}
            </span>
          </div>
          <div className="cv-meter" aria-hidden="true">
            <i style={{ width: `${Math.round(Math.max(0, Math.min(1, c.score.integration)) * 100)}%` }} />
          </div>
          <p className="cv-score-words" data-testid="concept-integration-words">
            {detail.integration_words}
          </p>
        </div>
        <div className="cv-score-card">
          <div className="cv-score-head">
            <span className="cv-score-label">Distinctness</span>
            <span className="cv-score-pill" data-testid="concept-distinctness-label">
              {detail.distinctness_label}
            </span>
          </div>
          <div className="cv-meter" aria-hidden="true">
            <i style={{ width: `${Math.round(Math.max(0, Math.min(1, c.score.distinctness)) * 100)}%` }} />
          </div>
          <p className="cv-score-words" data-testid="concept-distinctness-words">
            {detail.distinctness_words}
          </p>
        </div>
      </section>

      <section className="cv-diagram-wrap" aria-label="Notes laid out by their relations">
        <div className="cv-section-eyebrow">Laid out by their relations</div>
        <svg
          className="cv-diagram"
          data-testid="concept-diagram"
          viewBox={`${-diagram.bound} ${-diagram.bound} ${diagram.bound * 2} ${diagram.bound * 2}`}
          role="img"
          aria-label={`${detail.members.length} notes and the ties holding them together`}
        >
          <g>
            {detail.holding.map((h, i) => {
              const a = memberIndex.get(h.from_id);
              const b = memberIndex.get(h.to_id);
              if (a === undefined || b === undefined) return null;
              const pa = diagram.pos[a];
              const pb = diagram.pos[b];
              return (
                <line
                  key={i}
                  x1={pa.x}
                  y1={pa.y}
                  x2={pb.x}
                  y2={pb.y}
                  stroke={tieColour(h)}
                  strokeWidth={1.1 + h.weight * 1.7}
                  strokeOpacity={0.25 + h.weight * 0.5}
                  strokeLinecap="round"
                />
              );
            })}
          </g>
          <g>
            {detail.members.map((m, i) => {
              const p = diagram.pos[i];
              return (
                <g
                  key={m.id}
                  className="cv-node"
                  transform={`translate(${p.x} ${p.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Open ${m.title}`}
                  onClick={() => app.openNote(m.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      app.openNote(m.id);
                    }
                  }}
                >
                  <circle r={17} fill="var(--cv-c)" opacity={0.16} />
                  <circle r={9} fill="var(--cv-c)" />
                  <rect
                    x={-Math.min(86, Math.max(24, m.title.length * 3.4))}
                    y={18}
                    width={Math.min(172, Math.max(48, m.title.length * 6.8))}
                    height={19}
                    rx={5}
                    fill="var(--cv-label-bg)"
                    opacity={0.82}
                  />
                  <text y={31.5} textAnchor="middle" className="cv-node-label">
                    {m.title.length > 26 ? `${m.title.slice(0, 25)}…` : m.title}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </section>

      <div className="cv-cols">
        <section className="cv-panel" aria-label="Relations that hold it together">
          <div className="cv-section-eyebrow">Holding it together</div>
          {detail.holding.length === 0 ? (
            <p className="cv-empty">
              No direct ties yet — this branch was made by hand. Add notes or link them and the ties will show here.
            </p>
          ) : (
            <ul className="cv-holds" data-testid="concept-holding">
              {detail.holding.slice(0, 24).map((h, i) => (
                <li key={i} className="cv-hold" data-basis={h.basis}>
                  <i className="cv-hold-dot" style={{ ["--c" as string]: tieColour(h) }} />
                  <span className="cv-hold-src">{h.from_title}</span>
                  <span className="cv-hold-verb">{tieVerb(h)}</span>
                  <span className="cv-hold-dst">{h.to_title}</span>
                  {typeof h.similarity === "number" && h.similarity > 0 && (
                    <span className="cv-hold-sim">{Math.round(h.similarity * 100)}% alike</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {detail.holding.length > 24 && (
            <p className="cv-more-note">
              +{detail.holding.length - 24} more ties inside the branch
            </p>
          )}
        </section>

        <section className="cv-panel" aria-label="Members of this branch">
          <div className="cv-section-eyebrow">Members</div>
          <ul className="cv-members" data-testid="concept-members">
            {detail.members.map((m) => (
              <li key={m.id} className="cv-member">
                <button className="cv-member-title" onClick={() => app.openNote(m.id)} title="Open note">
                  {m.title}
                </button>
                <span className="cv-member-tags">
                  {m.tags.slice(0, 2).map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </span>
                <button
                  className="cv-member-x"
                  title="Remove from this branch (the note stays)"
                  aria-label={`Remove ${m.title} from the branch`}
                  onClick={() => void removeNote(m.id)}
                >
                  <Icon name="close" size={12} />
                </button>
              </li>
            ))}
          </ul>
          {picking ? (
            <div className="cv-add">
              <NotePicker
                notes={app.notes.filter((n) => !c.members.includes(n.id))}
                value={pick}
                onChange={setPick}
                onPick={(n) => void addNote(n)}
                placeholder="Add a note to this branch…"
                ariaLabel="Add a note to this branch"
                autoFocus
                compact
              />
              <button className="ui-btn ui-btn-secondary" onClick={() => setPicking(false)}>
                Done
              </button>
            </div>
          ) : (
            <button className="cv-add-btn" data-testid="concept-add-note" onClick={() => setPicking(true)} disabled={busy}>
              <Icon name="plus" size={12} />
              Add a note
            </button>
          )}
        </section>
      </div>

      <footer className="cv-foot">
        {others.length > 0 && (
          <div className="cv-merge">
            <span>Merge into</span>
            <select
              className="cv-select"
              data-testid="concept-merge-select"
              value={mergeWith}
              onChange={(e) => setMergeWith(e.target.value)}
              aria-label="Merge with another branch"
            >
              <option value="">another branch…</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <button className="ui-btn ui-btn-secondary" disabled={!mergeWith} onClick={() => void merge()}>
              Merge
            </button>
          </div>
        )}
        <button className="cv-dissolve" data-testid="concept-dissolve" onClick={() => void dissolve()}>
          Dissolve branch — notes stay
        </button>
      </footer>
    </div>
  );
}
