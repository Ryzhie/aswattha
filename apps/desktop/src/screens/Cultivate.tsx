import { useCallback, useEffect, useMemo, useState } from "react";
import { STATE_HUE, STATE_LABEL, clockTime, noteState } from "../lib/format";
import type { NoteRead, NoteSummary, RelationInput } from "../lib/types";
import {
  RELATION_TYPES,
  STATES,
  STATE_MEANING,
  checkTransition,
  extraString,
  hasRelations,
  relationsFromExtra,
  type StateEvidence,
} from "../zettel/states";
import { keyTerms } from "../zettel/practice";
import { resolveNote } from "../zettel/ways";
import { useAllReads } from "../zettel/useReads";
import { useApp } from "../state/store";

type MoveId = "advance" | "challenge" | "connect" | "question" | "source";

const MOVES: { id: MoveId; label: string; glyph: string; blurb: string }[] = [
  { id: "advance", label: "Advance", glyph: "↑", blurb: "Move its state, with the rule that allows it" },
  { id: "challenge", label: "Challenge", glyph: "≠", blurb: "Write your counterpoint before seeing the vault's" },
  { id: "connect", label: "Connect", glyph: "→", blurb: "Link near notes that are not joined yet" },
  { id: "question", label: "Question", glyph: "?", blurb: "Keep the question it leaves open" },
  { id: "source", label: "Source", glyph: "§", blurb: "Say where it came from" },
];

interface SessionMove {
  move: MoveId;
  text: string;
  at: number;
}

export function Cultivate() {
  const app = useApp();
  const { notes, graph, backend, thoughts, cultivatePrefill } = app;
  const { reads, reload: reloadReads } = useAllReads(notes);
  const [noteId, setNoteId] = useState<string>("");
  const [move, setMove] = useState<MoveId>("advance");
  const [log, setLog] = useState<SessionMove[]>([]);
  const [evidence, setEvidence] = useState<StateEvidence>({ returnsPassed: false, contexts: 0 });

  useEffect(() => {
    if (cultivatePrefill) {
      setNoteId(cultivatePrefill);
      app.clearCultivatePrefill();
    }
  }, [cultivatePrefill, app]);

  const note = notes.find((n) => n.id === noteId) ?? null;
  const read = note ? reads.get(note.id) : undefined;
  const extra = read?.note.extra ?? {};
  const body = read?.markdown ?? "";
  const state = note ? noteState(note) : "permanent";
  const relations = relationsFromExtra(extra);

  const loadEvidence = useCallback(async () => {
    if (!note) return;
    const contexts = graph?.edges.filter((e) => e.from === note.id || e.to === note.id).length ?? 0;
    let returnsPassed = false;
    try {
      const store = await backend.practiceState();
      returnsPassed = store.attempts.some(
        (a) =>
          a.note_id === note.id &&
          (((a.kind === "claim_return" || a.kind === "wager_return") && (a.grade === "confirmed" || a.grade === "modified")) ||
            (a.kind === "blind_recall" && a.grade === "unchanged")),
      );
    } catch {
      /* ignore */
    }
    setEvidence({ returnsPassed, contexts });
  }, [backend, graph, note]);

  useEffect(() => {
    void loadEvidence();
  }, [loadEvidence]);

  const addLog = (m: MoveId, text: string) => {
    setLog((prev) => [{ move: m, text, at: Date.now() }, ...prev]);
  };

  const recordJudgement = async (kind: string, proposal: string, verdict: string, target?: string, noteText?: string) => {
    try {
      await backend.practiceRecordJudgement({ kind, target: target ?? null, proposal, verdict, note: noteText ?? null });
    } catch {
      /* judgements are best-effort records */
    }
  };

  const refreshAfterChange = async () => {
    reloadReads();
    await loadEvidence();
    void app.refreshGraph();
    void app.refreshHome();
  };

  const setRelations = async (next: RelationInput[], toast: string) => {
    if (!note) return false;
    try {
      const updated = await backend.setNoteRelations(note.id, next);
      app.upsertNote(updated);
      await refreshAfterChange();
      app.toast(toast, "ok");
      return true;
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
      return false;
    }
  };

  if (!note) {
    const tends = app.home?.tends ?? [];
    return (
      <div className="zt-screen cultivate">
        <div className="zt-eyebrow zt-eyebrow-amber">
          <i />
          CULTIVATE
        </div>
        <h1 className="zt-h1">Cultivate an idea</h1>
        <p className="zt-sub">
          A guided session on one note with five moves: advance, challenge, connect, question, source. Friction first — you write your
          reading before the vault reveals its own. No AI required.
        </p>

        {tends.length > 0 && (
          <section className="zt-section">
            <div className="zt-section-title">One idea to tend</div>
            <div className="zt-tend-grid">
              {tends.map((t) => (
                <button key={t.id} className="zt-tend-card" onClick={() => setNoteId(t.id)}>
                  <span className="state-chip" data-s={STATE_HUE[t.state]}>
                    <i />
                    <span>{STATE_LABEL[t.state]}</span>
                  </span>
                  <b>{t.title}</b>
                  <em>{t.links} link{t.links === 1 ? "" : "s"}</em>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="zt-section">
          <div className="zt-section-title">Or pick any note</div>
          <div className="zt-pick-row">
            <select value={noteId} onChange={(e) => setNoteId(e.target.value)} aria-label="Choose a note to cultivate">
              <option value="">Choose a note…</option>
              {notes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
          </div>
          <p className="zt-form-hint">Pick a note and the session opens on it straight away.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="zt-screen cultivate zt-cultivate-active">
      <div className="zt-cultivate-top">
        <button
          className="zt-back"
          onClick={() => {
            setNoteId("");
            setLog([]);
            app.clearCultivatePrefill();
          }}
        >
          ← All ideas
        </button>
        <div className="zt-cultivate-title">
          <span className="state-chip" data-s={STATE_HUE[state]}>
            <i />
            <span>{STATE_LABEL[state]}</span>
          </span>
          <h1>{note.title}</h1>
        </div>
        <button className="pill-ghost" onClick={() => app.openNote(note.id)}>
          Open note →
        </button>
      </div>

      <div className="zt-cultivate-idea">
        <p>{body.trim().split(/\n+/).slice(0, 2).join(" ").slice(0, 260) || "This note has no body yet."}</p>
        <div className="zt-cultivate-facts">
          <span>
            <b>{relations.length}</b> typed relation{relations.length === 1 ? "" : "s"}
          </span>
          <span>
            <b>{evidence.contexts}</b> context{evidence.contexts === 1 ? "" : "s"} (links in + out)
          </span>
          <span>
            <b>{evidence.returnsPassed ? "yes" : "no"}</b> Return passed
          </span>
          {extraString(extra, "claim") && <span className="zt-claim-line">claim: “{extraString(extra, "claim")}”</span>}
        </div>
      </div>

      <div className="zt-moves" role="tablist" aria-label="Cultivate moves">
        {MOVES.map((m) => (
          <button
            key={m.id}
            role="tab"
            aria-selected={move === m.id}
            className={`zt-move ${move === m.id ? "on" : ""}`}
            onClick={() => setMove(m.id)}
          >
            <span className="zt-move-glyph">{m.glyph}</span>
            <span className="zt-move-body">
              <b>{m.label}</b>
              <em>{m.blurb}</em>
            </span>
          </button>
        ))}
      </div>

      <div className="zt-cultivate-grid">
        <div className="zt-cultivate-main">
          {move === "advance" && (
            <AdvanceMove
              note={note}
              extra={extra}
              body={body}
              state={state}
              evidence={evidence}
              onAdvance={async (to, reason) => {
                try {
                  const updated = await backend.setNoteState(note.id, to, reason || undefined);
                  app.upsertNote(updated);
                  await refreshAfterChange();
                  addLog("advance", `Was ${STATE_LABEL[state]}, now ${STATE_LABEL[noteState(updated)]}${reason ? ` — ${reason}` : ""}`);
                  await recordJudgement("advance", `Advance “${note.title}” from ${state} to ${to}`, "accepted", note.id, reason || undefined);
                  app.toast(`Was ${STATE_LABEL[state]}, now ${STATE_LABEL[noteState(updated)]}`, "ok");
                } catch (e) {
                  app.toast(String(e instanceof Error ? e.message : e).replace(/^invalid argument: /, ""), "error");
                }
              }}
            />
          )}
          {move === "challenge" && (
            <ChallengeMove
              note={note}
              notes={notes}
              reads={reads}
              relations={relations}
              onAddRelation={async (target, kind, mine) => {
                const ok = await setRelations([...relations, { kind, target }], `Relation added: ${kind} → ${target}`);
                if (!ok) return;
                await recordJudgement("challenge", `Add ${kind} relation from “${note.title}” to “${target}”`, "accepted", note.id, mine || undefined);
                addLog("challenge", `Accepted counterpoint: ${kind} → “${target}”`);
              }}
              onNotNow={async (target) => {
                await recordJudgement("challenge", `Add contrasts relation from “${note.title}” to “${target}”`, "not_now", note.id);
                addLog("challenge", `Counterpoint from “${target}” left for later`);
              }}
              onReject={async (target) => {
                await recordJudgement("challenge", `Add contrasts relation from “${note.title}” to “${target}”`, "rejected", note.id);
                addLog("challenge", `Rejected counterpoint “${target}”`);
              }}
              onKeepThought={async (text) => {
                const thought = await app.keepThought(text);
                if (thought) {
                  await app.updateThought(thought.id, { about: note.title });
                  await recordJudgement("challenge", `Keep counterpoint as a thought about “${note.title}”`, "accepted", note.id, text);
                  addLog("challenge", "Counterpoint kept as a thought about this note");
                  app.toast("Kept in Think · about this note", "ok");
                }
              }}
            />
          )}
          {move === "connect" && (
            <ConnectMove
              note={note}
              notes={notes}
              reads={reads}
              relations={relations}
              onAccept={async (target, kind) => {
                const ok = await setRelations([...relations, { kind, target }], `Relation added: ${kind} → ${target}`);
                if (!ok) return;
                await recordJudgement("connect", `Connect “${note.title}” to “${target}” (${kind})`, "accepted", note.id);
                addLog("connect", `Connected ${kind} → “${target}”`);
              }}
              onNotNow={async (target) => {
                await recordJudgement("connect", `Connect “${note.title}” to “${target}”`, "not_now", note.id);
              }}
              onReject={async (target) => {
                await recordJudgement("connect", `Connect “${note.title}” to “${target}”`, "rejected", note.id);
              }}
            />
          )}
          {move === "question" && (
            <QuestionMove
              note={note}
              existing={thoughts.filter((t) => t.about === note.title && (t.text.endsWith("?") || /question/i.test(t.text)))}
              onKeep={async (text) => {
                const thought = await app.keepThought(text);
                if (thought) {
                  await app.updateThought(thought.id, { about: note.title });
                  await recordJudgement("question", `Keep the open question as a thought about “${note.title}”`, "accepted", note.id, text);
                  addLog("question", "Open question kept as a thought about this note");
                  app.toast("Question kept in Think · about this note", "ok");
                }
              }}
            />
          )}
          {move === "source" && (
            <SourceMove
              note={note}
              notes={notes}
              extra={extra}
              onSave={async (source, citesTarget) => {
                try {
                  const updated = await backend.setNoteExtra(note.id, "source", source);
                  app.upsertNote(updated);
                  if (citesTarget) {
                    const target = resolveNote(citesTarget, notes);
                    if (target) {
                      const next = [...relations, { kind: "cites", target: target.title }];
                      await backend.setNoteRelations(note.id, next);
                    }
                  }
                  await refreshAfterChange();
                  await recordJudgement("source", `Record source for “${note.title}”: ${source}`, "accepted", note.id);
                  addLog("source", `Source recorded: ${source}${citesTarget ? ` · cites “${citesTarget}”` : ""}`);
                  app.toast("Source recorded in frontmatter", "ok");
                } catch (e) {
                  app.toast(String(e instanceof Error ? e.message : e), "error");
                }
              }}
            />
          )}
        </div>

        <aside className="zt-cultivate-side">
          <div className="zt-side-card">
            <div className="zt-side-label">Session</div>
            {log.length === 0 ? (
              <p className="zt-preview-empty">No moves yet. Every move is a proposal → verdict → record.</p>
            ) : (
              <div className="zt-session-log">
                {log.map((l, i) => (
                  <div className="zt-session-item" key={i}>
                    <span className="zt-move-tag">{MOVES.find((m) => m.id === l.move)?.label ?? l.move}</span>
                    <div>
                      {l.text}
                      <div className="zt-record-meta">{clockTime(l.at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="zt-side-card">
            <div className="zt-side-label">Where it stands</div>
            <div className="zt-fact-list">
              <div>
                <span>State</span>
                <b>{STATE_LABEL[state]}</b>
              </div>
              <div>
                <span>Kernel / claim</span>
                <b>{extraString(extra, "claim") || extraString(extra, "kernel") || "—"}</b>
              </div>
              <div>
                <span>Source</span>
                <b>{extraString(extra, "source") || "—"}</b>
              </div>
              <div>
                <span>Relations</span>
                <b>{relations.length ? relations.map((r) => `${r.kind} → ${r.target}`).join("; ") : "—"}</b>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function AdvanceMove({
  note,
  extra,
  body,
  state,
  evidence,
  onAdvance,
}: {
  note: NoteSummary;
  extra: Record<string, unknown>;
  body: string;
  state: ReturnType<typeof noteState>;
  evidence: StateEvidence;
  onAdvance: (to: string, reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="zt-card zt-move-card">
      <div className="zt-section-title">Advance the state</div>
      <p className="zt-panel-sub">
        Promotion is deliberate and follows the rule shown; demotion is always allowed; archived is not deletion. Each transition is
        recorded as a moment in History (“Was X, now Y”).
      </p>
      <div className="zt-form-row">
        <label htmlFor="advance-reason">Reason (optional — recorded in History)</label>
        <input
          id="advance-reason"
          type="text"
          placeholder="cold test passed, source added, evidence withdrawn…"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div className="zt-state-grid">
        {STATES.map((s) => {
          const check = checkTransition({ from: state, to: s, extra, tags: note.tags, body, evidence });
          const current = s === state;
          return (
            <button
              key={s}
              className={`zt-state-card ${current ? "current" : ""} ${check.allowed ? "" : "blocked"}`}
              disabled={current || !check.allowed || busy}
              onClick={async () => {
                setBusy(true);
                await onAdvance(s, reason.trim());
                setBusy(false);
                setReason("");
              }}
              title={check.rule}
            >
              <span className="zt-state-opt-top">
                <span className="state-chip" data-s={STATE_HUE[s]}>
                  <i />
                  <span>{STATE_LABEL[s]}</span>
                </span>
                {current && <em>current</em>}
              </span>
              <span className="zt-state-opt-meaning">{STATE_MEANING[s]}</span>
              <span className={`zt-state-opt-rule ${check.allowed ? "" : "blocked"}`}>{check.rule}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ChallengeMove({
  note,
  notes,
  reads,
  relations,
  onAddRelation,
  onNotNow,
  onReject,
  onKeepThought,
}: {
  note: NoteSummary;
  notes: NoteSummary[];
  reads: Map<string, NoteRead>;
  relations: { kind: string; target: string }[];
  onAddRelation: (target: string, kind: string, mine: string) => Promise<void>;
  onNotNow: (target: string) => Promise<void>;
  onReject: (target: string) => Promise<void>;
  onKeepThought: (text: string) => Promise<void>;
}) {
  const [mine, setMine] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [choice, setChoice] = useState(0);
  const [kind, setKind] = useState("contrasts");
  const [busy, setBusy] = useState(false);

  const candidates = useMemo(() => {
    const out: { note: NoteSummary; reason: string }[] = [];
    const seen = new Set<string>([note.id]);
    const already = new Set(relations.map((r) => r.target.toLowerCase()));
    for (const [id, read] of reads) {
      if (id === note.id) continue;
      const rels = relationsFromExtra(read.note.extra);
      for (const r of rels) {
        if (["contrasts", "contradicts", "questions"].includes(r.kind) && resolveNote(r.target, notes)?.id === note.id) {
          const n = notes.find((x) => x.id === id);
          if (n && !seen.has(n.id)) {
            seen.add(n.id);
            out.push({ note: n, reason: `${n.title} ${r.kind} this note` });
          }
        }
      }
    }
    // Notes already in the vault that contrast this note (via relation or folder neighbours with "contrast" text)
    for (const r of relations) {
      if (["contrasts", "contradicts", "questions"].includes(r.kind)) {
        const n = resolveNote(r.target, notes);
        if (n && !seen.has(n.id)) {
          seen.add(n.id);
          out.push({ note: n, reason: `already linked: ${r.kind}` });
        }
      }
    }
    return out.filter((c) => !already.has(c.note.title.toLowerCase()));
  }, [note.id, notes, reads, relations]);

  const active = candidates[Math.min(choice, Math.max(0, candidates.length - 1))];

  if (!revealed) {
    return (
      <div className="zt-card zt-move-card">
        <div className="zt-friction">
          <span className="zt-friction-dot" />
          <div>
            <b>Before you look: what is the strongest argument against this idea?</b>
            <p>Deliberate friction — write your counterpoint first, then the vault shows what it already holds.</p>
          </div>
        </div>
        <textarea
          className="zt-answer"
          rows={4}
          placeholder="The strongest case against it is…"
          value={mine}
          onChange={(e) => setMine(e.target.value)}
        />
        <div className="zt-inline-actions">
          <span className="zt-spacer" />
          <button className="pill-ink" disabled={!mine.trim()} onClick={() => setRevealed(true)}>
            I've written mine — show me the vault's
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="zt-card zt-move-card">
      <div className="zt-section-title">The vault's counterpoints</div>
      <div className="zt-reveal-card">
        <div className="zt-reveal-label">Your counterpoint</div>
        <p className="zt-reveal-text">{mine}</p>
      </div>
      {candidates.length === 0 ? (
        <div className="zt-empty">No counterpoint in the vault yet — yours is the first.</div>
      ) : (
        <>
          <div className="zt-proposal-list">
            {candidates.map((c, i) => (
              <button key={c.note.id} className={`zt-proposal-item ${choice === i ? "on" : ""}`} onClick={() => setChoice(i)}>
                <b>{c.note.title}</b>
                <span>{c.reason}</span>
              </button>
            ))}
          </div>
          {active && (
            <>
              <div className="zt-proposal-head">
                <span className="zt-eyebrow zt-eyebrow-amber">PROPOSAL</span>
                <span className="zt-meta-chip">found by: {active.reason}</span>
              </div>
              <div className="zt-bridge-row">
                <label htmlFor="challenge-kind">Record it as</label>
                <select id="challenge-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                  {RELATION_TYPES.filter((r) => ["contrasts", "contradicts", "questions"].includes(r.id)).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label} — {r.hint}
                    </option>
                  ))}
                </select>
                <span className="zt-bridge-target">→ {active.note.title}</span>
              </div>
              <div className="zt-verdict-row">
                <button
                  className="zt-verdict ok"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await onAddRelation(active.note.title, kind, mine);
                    setBusy(false);
                    setRevealed(false);
                    setMine("");
                  }}
                >
                  Accept
                </button>
                <button
                  className="zt-verdict warn"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await onNotNow(active.note.title);
                    setBusy(false);
                  }}
                >
                  Not now
                </button>
                <button
                  className="zt-verdict bad"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await onReject(active.note.title);
                    setBusy(false);
                  }}
                >
                  Reject
                </button>
              </div>
            </>
          )}
        </>
      )}
      <div className="zt-inline-actions">
        <button
          className="pill-ghost"
          onClick={async () => {
            await onKeepThought(mine.trim());
            setRevealed(false);
            setMine("");
          }}
        >
          Keep my counterpoint as a thought about this note
        </button>
      </div>
    </div>
  );
}

function ConnectMove({
  note,
  notes,
  reads,
  relations,
  onAccept,
  onNotNow,
  onReject,
}: {
  note: NoteSummary;
  notes: NoteSummary[];
  reads: Map<string, NoteRead>;
  relations: { kind: string; target: string }[];
  onAccept: (target: string, kind: string) => Promise<void>;
  onNotNow: (target: string) => Promise<void>;
  onReject: (target: string) => Promise<void>;
}) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [kinds, setKinds] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const proposals = useMemo(() => {
    const already = new Set(relations.map((r) => r.target.toLowerCase()));
    const linked = new Set<string>();
    for (const r of relations) {
      const n = resolveNote(r.target, notes);
      if (n) linked.add(n.id);
    }
    // also exclude wikilink neighbours
    for (const l of reads.get(note.id)?.links ?? []) {
      if (l.to_id) linked.add(l.to_id);
    }
    const myTerms = new Set(keyTerms(reads.get(note.id)?.markdown ?? ""));
    const out: { note: NoteSummary; evidence: string; kind: string }[] = [];
    for (const other of notes) {
      if (other.id === note.id || linked.has(other.id)) continue;
      if (already.has(other.title.toLowerCase())) continue;
      const tags = note.tags.filter((t) => other.tags.includes(t));
      const terms = keyTerms(reads.get(other.id)?.markdown ?? "").filter((t) => myTerms.has(t));
      if (tags.length === 0 && terms.length < 2) continue;
      const parts: string[] = [];
      if (tags.length) parts.push(`shares ${tags.map((t) => `#${t}`).join(" ")}`);
      if (terms.length) parts.push(`${terms.length} shared term${terms.length === 1 ? "" : "s"}: ${terms.slice(0, 4).join(", ")}`);
      const kind = tags.length ? "supports" : "extends";
      out.push({ note: other, evidence: parts.join(" · "), kind });
    }
    return out.slice(0, 6);
  }, [note, notes, reads, relations]);

  const visible = proposals.filter((p) => !hidden.has(p.note.id));

  if (visible.length === 0) {
    return (
      <div className="zt-card zt-move-card">
        <div className="zt-section-title">Connect</div>
        <div className="zt-empty">Nothing near and unlinked — every neighbour is already connected.</div>
      </div>
    );
  }

  return (
    <div className="zt-card zt-move-card">
      <div className="zt-section-title">Near, not linked</div>
      <p className="zt-panel-sub">Notes that share tags or terms with this one but are not joined yet. Each is a proposal with its evidence.</p>
      <div className="zt-connect-list">
        {visible.map((p) => {
          const kind = kinds[p.note.id] ?? p.kind;
          return (
            <div className="zt-connect-item" key={p.note.id}>
              <div className="zt-connect-main">
                <b>{p.note.title}</b>
                <span>{p.evidence}</span>
              </div>
              <select aria-label="Relation type" value={kind} onChange={(e) => setKinds((k) => ({ ...k, [p.note.id]: e.target.value }))}>
                {RELATION_TYPES.filter((r) => ["supports", "extends", "contrasts", "exemplifies", "refines", "prerequisite-of", "causes"].includes(r.id)).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
              <div className="zt-connect-actions">
                <button
                  className="pill-ink zt-mini"
                  disabled={busy === p.note.id}
                  onClick={async () => {
                    setBusy(p.note.id);
                    await onAccept(p.note.title, kind);
                    setBusy(null);
                    setHidden((h) => new Set(h).add(p.note.id));
                  }}
                >
                  Accept
                </button>
                <button
                  className="pill-ghost zt-mini"
                  onClick={async () => {
                    await onNotNow(p.note.title);
                    setHidden((h) => new Set(h).add(p.note.id));
                  }}
                >
                  Not now
                </button>
                <button
                  className="pill-ghost zt-mini"
                  onClick={async () => {
                    await onReject(p.note.title);
                    setHidden((h) => new Set(h).add(p.note.id));
                  }}
                >
                  Reject
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function QuestionMove({
  note,
  existing,
  onKeep,
}: {
  note: NoteSummary;
  existing: { id: string; text: string; at: number }[];
  onKeep: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="zt-card zt-move-card">
      <div className="zt-section-title">The question it leaves open</div>
      <p className="zt-panel-sub">A question is a thought with a job. It stays in Think, about this note — never counted as debt.</p>
      <textarea
        className="zt-answer"
        rows={3}
        placeholder="What does this note leave unresolved?"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="zt-inline-actions">
        <span className="zt-spacer" />
        <button
          className="pill-ink"
          disabled={!text.trim() || busy}
          onClick={async () => {
            setBusy(true);
            await onKeep(text.trim());
            setBusy(false);
            setText("");
          }}
        >
          Keep as a thought about “{note.title}”
        </button>
      </div>
      {existing.length > 0 && (
        <div className="zt-existing-thoughts">
          <div className="zt-side-label">Already kept about this note</div>
          {existing.map((t) => (
            <div className="zt-existing-thought" key={t.id}>
              <span className="zt-spine">about {note.title}</span>
              <p>{t.text}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SourceMove({
  note,
  notes,
  extra,
  onSave,
}: {
  note: NoteSummary;
  notes: NoteSummary[];
  extra: Record<string, unknown>;
  onSave: (source: string, citesTarget: string) => Promise<void>;
}) {
  const [source, setSource] = useState(extraString(extra, "source"));
  const [cites, setCites] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="zt-card zt-move-card">
      <div className="zt-section-title">Where did it come from?</div>
      <p className="zt-panel-sub">
        A literature note requires a source anchor and a gloss in your own words. Recording the source here unlocks that promotion.
      </p>
      <div className="zt-form-row">
        <label htmlFor="source-text">Source</label>
        <input
          id="source-text"
          type="text"
          placeholder="Author, title, chapter, page or URL"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
      </div>
      <div className="zt-form-row">
        <label htmlFor="source-cites">Cite a note in the vault (optional)</label>
        <select id="source-cites" value={cites} onChange={(e) => setCites(e.target.value)}>
          <option value="">No note to cite</option>
          {notes.filter((n) => n.id !== note.id).map((n) => (
            <option key={n.id} value={n.title}>
              {n.title}
            </option>
          ))}
        </select>
      </div>
      <div className="zt-inline-actions">
        <span className="zt-spacer" />
        <button
          className="pill-ink"
          disabled={!source.trim() || busy}
          onClick={async () => {
            setBusy(true);
            await onSave(source.trim(), cites);
            setBusy(false);
          }}
        >
          Accept — record source
        </button>
      </div>
      {extraString(extra, "source") && (
        <div className="zt-ok">
          Currently recorded: {extraString(extra, "source")}
          {!hasRelations(extra) && " · no typed relations yet"}
        </div>
      )}
    </div>
  );
}
