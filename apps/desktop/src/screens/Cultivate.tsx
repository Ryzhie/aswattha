import { useCallback, useEffect, useMemo, useState } from "react";
import { stripMarkdown } from "../lib/markdown";
import { STATE_HUE, STATE_LABEL, clockTime, noteState } from "../lib/format";
import type { NoteRead, NoteSummary, RelationInput } from "../lib/types";
import {
  RELATION_TYPES,
  STATES,
  STATE_MEANING,
  checkTransition,
  countEdits,
  extraString,
  hasRelations,
  relationsFromExtra,
  suggestState,
  type StateEvidence,
  type StateSuggestion,
} from "../zettel/states";
import { inferRelationKind, suggestSourceNotes } from "../zettel/infer";
import { NotePicker } from "../zettel/NotePicker";
import { StateSuggestionPill } from "../zettel/NoteStatePanel";
import { keyTerms } from "../zettel/practice";
import { resolveNote } from "../zettel/ways";
import { useAllReads } from "../zettel/useReads";
import { useApp } from "../state/store";
import { PageHead } from "../ui";
import "../styles/zettel.css";

const CHALLENGE_KINDS = ["contrasts", "contradicts", "questions"];
const CONNECT_KINDS = ["supports", "expands", "contrasts", "exemplifies", "refines", "used-by", "prerequisite-of", "causes"];

type MoveId = "advance" | "challenge" | "connect" | "question" | "source";

const MOVES: { id: MoveId; label: string; glyph: string; blurb: string }[] = [
  { id: "advance", label: "Advance", glyph: "↑", blurb: "Move its state, with the rule that allows it" },
  { id: "challenge", label: "Challenge", glyph: "≠", blurb: "Write your counterpoint before seeing the vault's" },
  { id: "connect", label: "Connect", glyph: "→", blurb: "Link near streams that are not joined yet" },
  { id: "question", label: "Question", glyph: "?", blurb: "Keep the question it leaves open" },
  { id: "source", label: "Source", glyph: "§", blurb: "Say where it came from" },
];

interface SessionMove {
  move: MoveId;
  text: string;
  at: number;
}

export function Cultivate({ noteId: seedNoteId }: { noteId?: string } = {}) {
  const app = useApp();
  const { notes, graph, backend, thoughts } = app;
  const { reads, reload: reloadReads } = useAllReads(notes);
  const [noteId, setNoteId] = useState<string>(seedNoteId ?? "");
  const [move, setMove] = useState<MoveId>("advance");
  const [log, setLog] = useState<SessionMove[]>([]);
  const [evidence, setEvidence] = useState<StateEvidence>({ returnsPassed: false, contexts: 0 });
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (seedNoteId) setNoteId(seedNoteId);
  }, [seedNoteId]);

  useEffect(() => {
    setMove("advance");
    setLog([]);
  }, [noteId]);

  const note = notes.find((n) => n.id === noteId) ?? null;
  const read = note ? reads.get(note.id) : undefined;
  const extra = read?.note.extra ?? {};
  const body = read?.markdown ?? "";
  const state = note ? noteState(note) : "permanent";
  const relations = relationsFromExtra(extra);
  const edits = read ? countEdits(read.note.blocks, extra) : countEdits(undefined, extra);
  const suggestion =
    note && read
      ? suggestState({ current: state, body, extra, tags: note.tags, links: evidence.contexts, edits, returnsPassed: evidence.returnsPassed })
      : null;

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
        <PageHead
          eyebrow="Develop"
          title="Develop an idea"
          sub="A guided session on one stream with five moves: advance, challenge, connect, question, source. Friction first — you write your reading before the vault reveals its own. No AI required."
        />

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
          <div className="zt-section-title">Or search any note</div>
          <div className="zt-cultivate-search">
            <NotePicker
              notes={notes}
              value={query}
              onChange={(v) => setQuery(v)}
              onPick={(n) => setNoteId(n.id)}
              placeholder="Search streams by title, tag or word…"
              ariaLabel="Choose a stream to cultivate"
              testId="cultivate-note-search"
            />
          </div>
          <p className="zt-form-hint">Type a few letters — the session opens on the note you pick.</p>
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
        <button className="ui-btn ui-btn-secondary" onClick={() => app.setNoteMode(note.id, "stream")}>
          Open stream →
        </button>
      </div>

      <div className="zt-cultivate-idea">
        <p>{stripMarkdown(body).slice(0, 260) || "This stream has no body yet."}</p>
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

      <div className="zt-moves" role="tablist" aria-label="Develop moves">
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
          {move === "advance" && suggestion && (
            <AdvanceMove
              note={note}
              extra={extra}
              body={body}
              state={state}
              evidence={evidence}
              suggestion={suggestion}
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
                  addLog("challenge", "Counterpoint kept as a thought about this stream");
                  app.toast("Kept in Think · about this stream", "ok");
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
                  addLog("question", "Open question kept as a thought about this stream");
                  app.toast("Question kept in Think · about this stream", "ok");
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
  suggestion,
  onAdvance,
}: {
  note: NoteSummary;
  extra: Record<string, unknown>;
  body: string;
  state: ReturnType<typeof noteState>;
  evidence: StateEvidence;
  suggestion: StateSuggestion;
  onAdvance: (to: string, reason: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  return (
    <div className="zt-card zt-move-card">
      <div className="zt-section-title">Advance the state</div>
      <p className="zt-panel-sub">
        The evidence picks the state — one tap moves it. Promotion follows the rule shown; demotion is always allowed; archived is not
        deletion. Every move is recorded in History.
      </p>
      <div className="zt-advance-suggest">
        <StateSuggestionPill
          suggestion={suggestion}
          current={state}
          busy={busy}
          onApply={async (to, reason) => {
            setBusy(true);
            await onAdvance(to, reason);
            setBusy(false);
          }}
        />
        {suggestion.state === state && <span className="zt-form-hint">The evidence already fits the current state.</span>}
      </div>
      <button type="button" className="zt-text-btn zt-advance-more" onClick={() => setShowAll((v) => !v)}>
        {showAll ? "Hide other states" : "Or pick another state…"}
      </button>
      {showAll && (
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
                  await onAdvance(s, s === suggestion.state ? suggestion.reason : "");
                  setBusy(false);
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
      )}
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
  const [kindOverride, setKindOverride] = useState<string | null>(null);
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
            out.push({ note: n, reason: `${n.title} ${r.kind} this stream` });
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
  const suggested = inferRelationKind(`${mine} ${active?.note.title ?? ""}`, { allowed: CHALLENGE_KINDS, defaultKind: "contrasts" });
  const kind = kindOverride && CHALLENGE_KINDS.includes(kindOverride) ? kindOverride : suggested.kind;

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
          <button className="ui-btn ui-btn-primary" disabled={!mine.trim()} onClick={() => setRevealed(true)}>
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
              <button
                key={c.note.id}
                className={`zt-proposal-item ${choice === i ? "on" : ""}`}
                onClick={() => {
                  setChoice(i);
                  setKindOverride(null);
                }}
              >
                <b>{c.note.title}</b>
                <span>{c.reason}</span>
              </button>
            ))}
          </div>
          {active && (
            <>
              <div className="zt-proposal-head">
                <span className="zt-eyebrow zt-eyebrow-amber">Proposal</span>
                <span className="zt-meta-chip">found by: {active.reason}</span>
              </div>
              <div className="zt-bridge-row">
                <label>Record it as</label>
                <div className="zt-rel-chips" role="group" aria-label="Relation type">
                  {RELATION_TYPES.filter((r) => CHALLENGE_KINDS.includes(r.id)).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={`zt-chip zt-rel-kind ${kind === r.id ? "on" : ""}`}
                      title={r.hint}
                      aria-pressed={kind === r.id}
                      data-testid={`challenge-kind-${r.id}`}
                      onClick={() => setKindOverride(r.id)}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                <span className="zt-bridge-target">→ {active.note.title}</span>
              </div>
              <div className="zt-rel-preview" data-testid="challenge-preview">
                Will record: <b>{kind}</b> → <b>“{active.note.title}”</b>
                {kindOverride ? "" : ` · suggested because ${suggested.reason}`}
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
                    setKindOverride(null);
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
          className="ui-btn ui-btn-secondary"
          onClick={async () => {
            await onKeepThought(mine.trim());
            setRevealed(false);
            setMine("");
          }}
        >
          Keep my counterpoint as a thought about this stream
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
          const inferred = inferRelationKind(`${p.evidence} ${p.note.title} ${reads.get(p.note.id)?.markdown?.slice(0, 220) ?? ""}`, {
            allowed: CONNECT_KINDS,
            defaultKind: p.kind,
          });
          const kind = kinds[p.note.id] ?? inferred.kind;
          return (
            <div className="zt-connect-item" key={p.note.id}>
              <div className="zt-connect-main">
                <b>{p.note.title}</b>
                <span>{p.evidence}</span>
              </div>
              <div className="zt-connect-actions">
                <button
                  className="ui-btn ui-btn-primary zt-mini"
                  data-testid={`connect-accept-${p.note.id}`}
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
                  className="ui-btn ui-btn-secondary zt-mini"
                  onClick={async () => {
                    await onNotNow(p.note.title);
                    setHidden((h) => new Set(h).add(p.note.id));
                  }}
                >
                  Not now
                </button>
                <button
                  className="ui-btn ui-btn-secondary zt-mini"
                  onClick={async () => {
                    await onReject(p.note.title);
                    setHidden((h) => new Set(h).add(p.note.id));
                  }}
                >
                  Reject
                </button>
              </div>
              <div className="zt-connect-pick">
                <div className="zt-rel-chips" role="group" aria-label={`Relation type for ${p.note.title}`}>
                  {RELATION_TYPES.filter((r) => CONNECT_KINDS.includes(r.id)).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={`zt-chip zt-rel-kind ${kind === r.id ? "on" : ""}`}
                      title={r.hint}
                      aria-pressed={kind === r.id}
                      data-testid={`connect-kind-${r.id}`}
                      onClick={() => setKinds((k) => ({ ...k, [p.note.id]: r.id }))}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                <div className="zt-rel-preview" data-testid="connect-preview">
                  Will add: <b>{kind}</b> → <b>“{p.note.title}”</b>
                  {kinds[p.note.id] ? "" : ` · suggested because ${inferred.reason}`}
                </div>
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
        placeholder="What does this stream leave unresolved?"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="zt-inline-actions">
        <span className="zt-spacer" />
        <button
          className="ui-btn ui-btn-primary"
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
  const suggestions = useMemo(
    () => suggestSourceNotes(source, notes, note.id).map((s) => ({ title: s.note.title, why: s.why })),
    [source, notes, note.id],
  );
  return (
    <div className="zt-card zt-move-card">
      <div className="zt-section-title">Where did it come from?</div>
      <p className="zt-panel-sub">
        A literature stream needs a source and a gloss in your own words. Recording the source here unlocks that promotion.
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
        <label htmlFor="source-cites">Cite a stream in the vault (optional)</label>
        <NotePicker
          notes={notes.filter((n) => n.id !== note.id)}
          value={cites}
          onChange={(v) => setCites(v)}
          placeholder="Search a stream to cite…"
          ariaLabel="Cite a stream in the vault"
          suggestions={suggestions}
          testId="source-cites-picker"
        />
      </div>
      {cites.trim() && (
        <div className="zt-rel-preview" data-testid="source-cites-preview">
          Will record the source and add <b>cites</b> → <b>“{cites.trim()}”</b>
        </div>
      )}
      <div className="zt-inline-actions">
        <span className="zt-spacer" />
        <button
          className="ui-btn ui-btn-primary"
          data-testid="source-accept"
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
