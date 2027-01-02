import { useCallback, useEffect, useMemo, useState } from "react";
import { STATE_COLOR, STATE_LABEL, dayLabel, noteState, timeAgo } from "../lib/format";
import type {
  Attempt,
  Highlight,
  NoteRead,
  NoteSummary,
  PracticeStore,
} from "../lib/types";
import {
  ARROWS,
  arrowById,
  coverageOf,
  nextReturnHint,
  pickCollisionPair,
  pickRecallNote,
  practiceStats,
  wordDiff,
  type CollisionPair,
} from "../zettel/practice";
import { RELATION_TYPES, extraString } from "../zettel/states";
import { useAllReads } from "../zettel/useReads";
import { useApp } from "../state/store";
import { PageHead, Seg } from "../ui";
import { PracticeQuestions } from "../modules/PracticeQuestions";
import "../styles/zettel.css";

type PracticeTab = "questions" | "returns" | "recall" | "collisions" | "arrows" | "record";

const TABS: { id: PracticeTab; label: string; blurb: string }[] = [
  { id: "questions", label: "Questions", blurb: "Questions of your own, practised one at a time and brought back when due" },
  { id: "returns", label: "Returns", blurb: "Claims, wagers, highlights" },
  { id: "recall", label: "Blind recall", blurb: "Think before you look" },
  { id: "collisions", label: "Collisions", blurb: "Two unrelated streams" },
  { id: "arrows", label: "Which arrow?", blurb: "Diagnose a miss" },
  { id: "record", label: "Record", blurb: "Attempts & judgements" },
];

const GRADE_LABEL: Record<string, string> = {
  confirmed: "confirmed",
  modified: "modified",
  rejected: "rejected",
  unchanged: "recalled",
  partial: "partly",
  forgotten: "forgotten",
  wrong: "wrong",
  bridge: "bridge found",
  nothing_yet: "nothing yet",
  still_true: "still true",
  changed_mind: "changed my mind",
};

const KIND_LABEL: Record<string, string> = {
  claim_return: "Claim return",
  wager_return: "Wager return",
  highlight_return: "Highlight return",
  blind_recall: "Blind recall",
  collision: "Collision",
  which_arrow: "Which arrow?",
};

const VERDICT_LABEL: Record<string, string> = {
  accepted: "accepted",
  modified: "modified",
  rejected: "rejected",
  not_now: "not now",
};

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function Confidence({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="zt-confidence" role="group" aria-label="Confidence before reveal">
      <span>Confidence before reveal</span>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          className={`zt-conf-btn ${value === n ? "on" : ""}`}
          onClick={() => onChange(n)}
          aria-pressed={value === n}
          title={`${n} of 5`}
        >
          {n}
        </button>
      ))}
    </div>
  );
}

export function Practice() {
  const app = useApp();
  const { notes, graph, backend } = app;
  const [tab, setTab] = useState<PracticeTab>("questions");
  const [store, setStore] = useState<PracticeStore | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { reads, reload: reloadReads } = useAllReads(notes);

  const reloadStore = useCallback(async () => {
    try {
      setStore(await backend.practiceState());
      setLoadError(null);
    } catch (e) {
      setLoadError(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  useEffect(() => {
    void reloadStore();
  }, [reloadStore]);

  const recordJudgement = useCallback(
    async (kind: string, proposal: string, verdict: string, target?: string, note?: string) => {
      try {
        await backend.practiceRecordJudgement({ kind, target: target ?? null, proposal, verdict, note: note ?? null });
        await reloadStore();
      } catch (e) {
        app.toast(String(e instanceof Error ? e.message : e), "error");
      }
    },
    [app, backend, reloadStore],
  );

  const stats = practiceStats(store);

  return (
    <div className="zt-screen practice">
      <PageHead
        eyebrow="Practice"
        title="Practice"
        sub="First brain, not second brain. Questions you practise and get back on schedule, and recall loops — all offline, no AI."
      />

      <Seg
        className="zt-tabs"
        ariaLabel="Practice loops"
        value={tab}
        onChange={(t) => setTab(t as PracticeTab)}
        options={TABS.map((t) => ({ value: t.id, label: t.label }))}
      />
      <p className="zt-tab-blurb">{TABS.find((t) => t.id === tab)?.blurb}</p>

      {tab === "questions" && <PracticeQuestions />}

      {tab !== "questions" && (
        <>
          <div className="zt-stat-row">
            <div>
              <b>{stats.attempts}</b>
              <span>attempts recorded</span>
            </div>
            <div>
              <b>{stats.highlights}</b>
              <span>marked passages</span>
            </div>
            <div>
              <b>{stats.judgements}</b>
              <span>verdicts recorded</span>
            </div>
            <div>
              <b>
                {stats.accepted}/{stats.changed}/{stats.rejected}/{stats.notNow}
              </b>
              <span>accept / modify / reject / not now</span>
            </div>
          </div>

          {loadError && <div className="zt-error">{loadError}</div>}
        </>
      )}

      {tab === "returns" && (
        <ReturnsTab
          store={store}
          reads={reads}
          notes={notes}
          reloadStore={reloadStore}
          reloadReads={reloadReads}
          recordJudgement={recordJudgement}
        />
      )}
      {tab === "recall" && <RecallTab store={store} reads={reads} notes={notes} reloadStore={reloadStore} recordJudgement={recordJudgement} />}
      {tab === "collisions" && (
        <CollisionsTab
          store={store}
          reads={reads}
          notes={notes}
          graph={graph}
          reloadStore={reloadStore}
          reloadReads={reloadReads}
          recordJudgement={recordJudgement}
        />
      )}
      {tab === "arrows" && <ArrowsTab store={store} notes={notes} reloadStore={reloadStore} />}
      {tab === "record" && <RecordTab store={store} />}
    </div>
  );
}

// ----- Returns: claim / wager / highlight --------------------------------

interface ReturnItem {
  key: string;
  kind: "claim_return" | "wager_return" | "highlight_return";
  note: NoteSummary;
  claim: string;
  expect: string;
  by: string;
  highlight?: Highlight;
  last?: Attempt;
  due: boolean;
}

function ReturnsTab({
  store,
  reads,
  notes,
  reloadStore,
  reloadReads,
  recordJudgement,
}: {
  store: PracticeStore | null;
  reads: Map<string, NoteRead>;
  notes: NoteSummary[];
  reloadStore: () => Promise<void>;
  reloadReads: () => void;
  recordJudgement: (kind: string, proposal: string, verdict: string, target?: string, note?: string) => Promise<void>;
}) {
  const app = useApp();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [confidence, setConfidence] = useState(3);
  const [revealed, setRevealed] = useState(false);
  const [changedText, setChangedText] = useState("");
  const [moveToThink, setMoveToThink] = useState(true);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [showClaimForm, setShowClaimForm] = useState(false);
  const [showHighlightForm, setShowHighlightForm] = useState(false);
  const [claimNoteId, setClaimNoteId] = useState("");
  const [claimText, setClaimText] = useState("");
  const [claimExpect, setClaimExpect] = useState("");
  const [claimBy, setClaimBy] = useState("");
  const [hlNoteId, setHlNoteId] = useState("");
  const [hlQuote, setHlQuote] = useState("");
  const [busy, setBusy] = useState(false);

  const items = useMemo<ReturnItem[]>(() => {
    const out: ReturnItem[] = [];
    const attempts = store?.attempts ?? [];
    for (const note of notes) {
      const read = reads.get(note.id);
      const extra = read?.note.extra;
      const claim = extraString(extra, "claim");
      if (!claim) continue;
      const expect = extraString(extra, "expect");
      const by = extraString(extra, "by");
      const isWager = !!(expect || by);
      const kind: ReturnItem["kind"] = isWager ? "wager_return" : "claim_return";
      const last = [...attempts].reverse().find((a) => a.note_id === note.id && a.kind === kind);
      const due = isWager ? !by || by <= todayIso() : !last;
      out.push({ key: `${kind}:${note.id}`, kind, note, claim, expect, by, last, due });
    }
    for (const h of store?.highlights ?? []) {
      const note = notes.find((n) => n.id === h.note_id);
      if (!note) continue;
      const last = [...attempts].reverse().find((a) => a.highlight_id === h.id);
      out.push({
        key: `highlight:${h.id}`,
        kind: "highlight_return",
        note,
        claim: h.quote,
        expect: "",
        by: "",
        highlight: h,
        last,
        due: !h.verdict,
      });
    }
    return out.sort((a, b) => Number(b.due) - Number(a.due) || a.note.title.localeCompare(b.note.title));
  }, [notes, reads, store]);

  const visible = items.filter((i) => !dismissed.has(i.key));
  const dueCount = visible.filter((i) => i.due).length;

  const start = (item: ReturnItem) => {
    setOpenKey(item.key);
    setAnswer("");
    setConfidence(3);
    setRevealed(false);
    setChangedText("");
    setMoveToThink(true);
  };

  const notNow = async (item: ReturnItem) => {
    setDismissed((prev) => new Set(prev).add(item.key));
    if (openKey === item.key) setOpenKey(null);
    await recordJudgement("return", `Return ${item.kind === "highlight_return" ? "highlight" : item.kind === "wager_return" ? "wager" : "claim"} on “${item.note.title}”`, "not_now", item.note.id);
  };

  const submitVerdict = async (item: ReturnItem, grade: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await app.backend.practiceRecordAttempt({
        kind: item.kind,
        note_id: item.note.id,
        note_title: item.note.title,
        prompt: item.kind === "highlight_return" ? item.claim : `${item.kind === "wager_return" ? "Wager" : "Claim"}: ${item.claim}`,
        answer,
        grade,
        confidence,
        highlight_id: item.highlight?.id ?? null,
      });
      if (grade === "changed_mind") {
        const noteText = changedText.trim() || answer.trim();
        const thought = await app.keepThought(
          `Changed my mind about “${item.claim.slice(0, 80)}”${noteText ? ` — ${noteText}` : ""}`,
        );
        if (thought) await app.updateThought(thought.id, { about: item.note.title });
      }
      if (grade === "rejected" && moveToThink) {
        const thought = await app.keepThought(`Withdrew claim: “${item.claim}”${answer.trim() ? ` — ${answer.trim()}` : ""}`);
        if (thought) await app.updateThought(thought.id, { about: item.note.title });
      }
      const proposal = `Return ${item.kind === "highlight_return" ? "highlight" : item.kind === "wager_return" ? "wager" : "claim"} on “${item.note.title}”`;
      await recordJudgement("return", proposal, grade === "confirmed" || grade === "still_true" ? "accepted" : grade === "modified" || grade === "changed_mind" ? "modified" : "rejected", item.note.id, answer.trim() || undefined);
      await reloadStore();
      setOpenKey(null);
      app.toast(`Recorded · ${GRADE_LABEL[grade] ?? grade}`, "ok");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setBusy(false);
    }
  };

  const selectedClaimNote = notes.find((n) => n.id === claimNoteId);
  const claimRead = selectedClaimNote ? reads.get(selectedClaimNote.id) : undefined;
  const hlRead = hlNoteId ? reads.get(hlNoteId) : undefined;
  const hlBlocks = hlRead?.note.blocks ?? [];

  const saveClaim = async () => {
    if (!claimNoteId) {
      app.toast("Pick a stream for the claim", "error");
      return;
    }
    const claim = claimText.trim();
    if (!claim) {
      app.toast("A claim needs one sentence you would defend", "error");
      return;
    }
    try {
      const updated = await app.backend.setNoteExtra(claimNoteId, "claim", claim);
      app.upsertNote(updated);
      await app.backend.setNoteExtra(claimNoteId, "expect", claimExpect.trim() || null);
      const final = await app.backend.setNoteExtra(claimNoteId, "by", claimBy.trim() || null);
      app.upsertNote(final);
      reloadReads();
      await reloadStore();
      setShowClaimForm(false);
      setClaimText("");
      setClaimExpect("");
      setClaimBy("");
      app.toast("Claim saved — it will come back as a Return", "ok");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    }
  };

  const saveHighlight = async () => {
    if (!hlNoteId) {
      app.toast("Pick a stream to mark", "error");
      return;
    }
    const quote = hlQuote.trim();
    if (!quote) {
      app.toast("A highlight needs a passage", "error");
      return;
    }
    try {
      await app.backend.practiceAddHighlight(hlNoteId, quote);
      await reloadStore();
      setShowHighlightForm(false);
      setHlQuote("");
      app.toast("Marked — it will come back as a Return", "ok");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    }
  };

  const removeHighlight = async (h: Highlight) => {
    await app.backend.practiceRemoveHighlight(h.id);
    await reloadStore();
  };

  return (
    <div className="zt-panel">
      <div className="zt-panel-head">
        <div>
          <div className="zt-section-title">Returns</div>
          <p className="zt-panel-sub">
            {dueCount} due · claims come back blind: answer from what you think today, then look. A wager asks what happened before showing the prediction.
          </p>
        </div>
        <div className="zt-panel-actions">
          <button className="ui-btn ui-btn-secondary" onClick={() => setShowHighlightForm((v) => !v)}>
            + Highlight
          </button>
          <button className="ui-btn ui-btn-primary" onClick={() => setShowClaimForm((v) => !v)}>
            + Claim / wager
          </button>
        </div>
      </div>

      {showClaimForm && (
        <div className="zt-card zt-form-card">
          <div className="zt-form-grid">
            <div className="zt-form-row">
              <label htmlFor="claim-note">Stream</label>
              <select
                id="claim-note"
                value={claimNoteId}
                onChange={(e) => {
                  setClaimNoteId(e.target.value);
                  const n = notes.find((x) => x.id === e.target.value);
                  const extra = n ? reads.get(n.id)?.note.extra : undefined;
                  setClaimText(extraString(extra, "claim"));
                  setClaimExpect(extraString(extra, "expect"));
                  setClaimBy(extraString(extra, "by"));
                }}
              >
                <option value="">Choose a stream…</option>
                {notes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="zt-form-row">
              <label htmlFor="claim-by">Wager — by when? (optional)</label>
              <input id="claim-by" type="date" value={claimBy} onChange={(e) => setClaimBy(e.target.value)} />
            </div>
          </div>
          <div className="zt-form-row">
            <label htmlFor="claim-text">One sentence you would defend</label>
            <textarea
              id="claim-text"
              rows={2}
              placeholder="A specification is a claim about the future written in the present tense."
              value={claimText}
              onChange={(e) => setClaimText(e.target.value)}
            />
          </div>
          <div className="zt-form-row">
            <label htmlFor="claim-expect">Wager — what do you expect to happen? (optional)</label>
            <input
              id="claim-expect"
              type="text"
              placeholder="The planner will keep its order past 20 tasks."
              value={claimExpect}
              onChange={(e) => setClaimExpect(e.target.value)}
            />
          </div>
          {selectedClaimNote && claimRead && (
            <div className="zt-form-hint">
              Saving sets <code>claim</code>
              {claimExpect.trim() ? ", <code>expect</code>" : ""}
              {claimBy.trim() ? ", <code>by</code>" : ""} in the frontmatter of “{selectedClaimNote.title}”. Nothing else changes.
            </div>
          )}
          <div className="zt-inline-actions">
            <button className="ui-btn ui-btn-secondary" onClick={() => setShowClaimForm(false)}>
              Cancel
            </button>
            <button className="ui-btn ui-btn-primary" onClick={() => void saveClaim()}>
              Save claim
            </button>
          </div>
        </div>
      )}

      {showHighlightForm && (
        <div className="zt-card zt-form-card">
          <div className="zt-form-row">
            <label htmlFor="hl-note">Stream to mark</label>
            <select
              id="hl-note"
              value={hlNoteId}
              onChange={(e) => {
                setHlNoteId(e.target.value);
                setHlQuote("");
              }}
            >
              <option value="">Choose a stream…</option>
              {notes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
          </div>
          {hlBlocks.length > 0 && (
            <div className="zt-form-row">
              <label htmlFor="hl-block">Use a note from this stream</label>
              <select
                id="hl-block"
                value=""
                onChange={(e) => {
                  if (e.target.value) setHlQuote(e.target.value);
                }}
              >
                <option value="">Choose a note…</option>
                {hlBlocks.map((b) => (
                  <option key={b.id} value={b.text}>
                    {b.text.length > 90 ? b.text.slice(0, 90) + "…" : b.text}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="zt-form-row">
            <label htmlFor="hl-quote">Passage to come back to</label>
            <textarea
              id="hl-quote"
              rows={2}
              placeholder="Paste the passage you want to look at again."
              value={hlQuote}
              onChange={(e) => setHlQuote(e.target.value)}
            />
          </div>
          <div className="zt-inline-actions">
            <button className="ui-btn ui-btn-secondary" onClick={() => setShowHighlightForm(false)}>
              Cancel
            </button>
            <button className="ui-btn ui-btn-primary" onClick={() => void saveHighlight()}>
              Mark passage
            </button>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="zt-empty">
          Nothing due. Add a claim or a highlight, and it will come back here — the note stays shut until you answer.
        </div>
      ) : (
        <div className="zt-return-list">
          {visible.map((item) => {
            const isOpen = openKey === item.key;
            const isWager = item.kind === "wager_return";
            const isHighlight = item.kind === "highlight_return";
            const prompt = isHighlight
              ? "Do you still think so?"
              : isWager
                ? "What happened?"
                : "Answer from what you think today.";
            return (
              <div className={`zt-return-card ${isOpen ? "open" : ""} ${item.due ? "due" : ""}`} key={item.key}>
                <div className="zt-return-head">
                  <div className="zt-return-title">
                    <span className={`zt-kind-chip kind-${item.kind}`}>
                      {isHighlight ? "Highlight" : isWager ? "Wager" : "Claim"}
                    </span>
                    <b>{item.note.title}</b>
                    <span className="zt-state-dot" style={{ ["--c" as string]: STATE_COLOR[noteState(item.note)] }} />
                    <span className="zt-return-meta">
                      {item.due ? (isWager && item.by ? `due ${item.by}` : "return due") : item.last ? `last: ${GRADE_LABEL[item.last.grade ?? ""] ?? "recorded"} · ${timeAgo(item.last.created_at)}` : "looked at"}
                    </span>
                  </div>
                  <div className="zt-return-actions">
                    <button className="zt-text-btn" onClick={() => void notNow(item)} title="Not now — recorded as a verdict, no guilt">
                      Not now
                    </button>
                    {!isOpen && (
                      <button className="ui-btn ui-btn-primary" onClick={() => start(item)}>
                        {item.due ? "Answer" : "Again"}
                      </button>
                    )}
                  </div>
                </div>

                {isOpen && (
                  <div className="zt-return-body">
                    {!revealed ? (
                      <>
                        <div className="zt-friction">
                          <span className="zt-friction-dot" />
                          <div>
                            <b>{prompt}</b>
                            <p>
                              {isWager
                                ? "The prediction stays shut until you say what actually happened."
                                : isHighlight
                                  ? "Write what you think now before the passage is shown."
                                  : "The claim stays shut until you answer. Nothing is scored."}
                            </p>
                          </div>
                        </div>
                        <Confidence value={confidence} onChange={setConfidence} />
                        <textarea
                          className="zt-answer"
                          rows={3}
                          autoFocus
                          placeholder={isWager ? "What happened?" : isHighlight ? "What do you think now?" : "In your own words…"}
                          value={answer}
                          onChange={(e) => setAnswer(e.target.value)}
                        />
                        <div className="zt-inline-actions">
                          <button className="ui-btn ui-btn-secondary" onClick={() => setOpenKey(null)}>
                            Close
                          </button>
                          <button className="ui-btn ui-btn-primary" disabled={!answer.trim()} onClick={() => setRevealed(true)}>
                            Reveal
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="zt-reveal-grid">
                          <div className="zt-reveal-card">
                            <div className="zt-reveal-label">You said</div>
                            <p className="zt-reveal-text">{answer}</p>
                            <div className="zt-reveal-conf">confidence {confidence}/5</div>
                          </div>
                          <div className="zt-reveal-card zt-reveal-target">
                            <div className="zt-reveal-label">
                              {isHighlight ? "The passage" : isWager ? "The wager" : "The claim"}
                            </div>
                            {isHighlight ? (
                              <blockquote className="zt-quote">{item.claim}</blockquote>
                            ) : (
                              <p className="zt-reveal-text">{item.claim}</p>
                            )}
                            {isWager && (
                              <div className="zt-wager-line">
                                {item.expect && <span>expected: {item.expect}</span>}
                                {item.by && <span>by {item.by}</span>}
                              </div>
                            )}
                          </div>
                        </div>
                        {isHighlight && (
                          <div className="zt-form-row">
                            <label htmlFor={`changed-${item.key}`}>If you changed your mind, what do you think now? (saved as a thought)</label>
                            <textarea
                              id={`changed-${item.key}`}
                              rows={2}
                              placeholder="What changed?"
                              value={changedText}
                              onChange={(e) => setChangedText(e.target.value)}
                            />
                          </div>
                        )}
                        {!isHighlight && (
                          <label className="zt-check">
                            <input type="checkbox" checked={moveToThink} onChange={(e) => setMoveToThink(e.target.checked)} />
                            If I reject it, move the withdrawn claim to Think
                          </label>
                        )}
                        <div className="zt-verdict-row">
                          {isHighlight ? (
                            <>
                              <button className="zt-verdict ok" disabled={busy} onClick={() => void submitVerdict(item, "still_true")}>
                                Still true
                              </button>
                              <button className="zt-verdict warn" disabled={busy} onClick={() => void submitVerdict(item, "changed_mind")}>
                                Changed my mind
                              </button>
                            </>
                          ) : (
                            <>
                              <button className="zt-verdict ok" disabled={busy} onClick={() => void submitVerdict(item, "confirmed")}>
                                Confirmed
                              </button>
                              <button className="zt-verdict warn" disabled={busy} onClick={() => void submitVerdict(item, "modified")}>
                                Modified
                              </button>
                              <button className="zt-verdict bad" disabled={busy} onClick={() => void submitVerdict(item, "rejected")}>
                                Rejected
                              </button>
                            </>
                          )}
                          <button className="zt-text-btn" onClick={() => setRevealed(false)}>
                            Back to answer
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {(store?.highlights ?? []).length > 0 && (
        <div className="zt-marked">
          <div className="zt-section-title">Marked passages</div>
          <div className="zt-marked-list">
            {store!.highlights.map((h) => (
              <div className="zt-marked-item" key={h.id}>
                <span className="zt-state-dot" style={{ ["--c" as string]: "var(--sky)" }} />
                <span className="zt-marked-quote">“{h.quote.length > 90 ? h.quote.slice(0, 90) + "…" : h.quote}”</span>
                <span className="zt-marked-note">{h.note_title}</span>
                {h.verdict && <span className="zt-meta-chip">{GRADE_LABEL[h.verdict] ?? h.verdict}</span>}
                <button className="zt-x" aria-label="Remove highlight" onClick={() => void removeHighlight(h)}>
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ----- Blind recall -------------------------------------------------------

function RecallTab({
  store,
  reads,
  notes,
  reloadStore,
  recordJudgement,
}: {
  store: PracticeStore | null;
  reads: Map<string, NoteRead>;
  notes: NoteSummary[];
  reloadStore: () => Promise<void>;
  recordJudgement: (kind: string, proposal: string, verdict: string, target?: string, note?: string) => Promise<void>;
}) {
  const app = useApp();
  const attempts = store?.attempts ?? [];
  const suggested = useMemo(() => pickRecallNote(notes, attempts), [notes, attempts]);
  const [noteId, setNoteId] = useState<string>("");
  const [hidden, setHidden] = useState(false);
  const [answer, setAnswer] = useState("");
  const [confidence, setConfidence] = useState(3);
  const [revealed, setRevealed] = useState(false);
  const [result, setResult] = useState<{ grade: string; hint: string; coverage: number } | null>(null);
  const [arrow, setArrow] = useState<string | null>(null);
  const [arrowNote, setArrowNote] = useState("");
  const [suggestionSkipped, setSuggestionSkipped] = useState(false);
  const [busy, setBusy] = useState(false);

  const note = notes.find((n) => n.id === noteId) ?? null;
  const read = note ? reads.get(note.id) : undefined;
  const original = read?.markdown ?? "";

  useEffect(() => {
    if (!noteId && suggested) setNoteId(suggested.id);
  }, [noteId, suggested]);

  const begin = async () => {
    if (!note) return;
    setHidden(true);
    setAnswer("");
    setConfidence(3);
    setRevealed(false);
    setResult(null);
    setArrow(null);
    setArrowNote("");
    await recordJudgement("blind_recall", `Blind recall “${note.title}”`, "accepted", note.id);
  };

  const analysis = useMemo(() => {
    if (!revealed || !original) return null;
    return { diff: wordDiff(original, answer), ...coverageOf(original, answer) };
  }, [revealed, original, answer]);

  const grade = async (g: string) => {
    if (!note || busy) return;
    setBusy(true);
    try {
      const cov = coverageOf(original, answer).coverage;
      await app.backend.practiceRecordAttempt({
        kind: "blind_recall",
        note_id: note.id,
        note_title: note.title,
        prompt: `Blind recall: ${note.title}`,
        answer,
        grade: g,
        coverage: cov,
        confidence,
      });
      await reloadStore();
      setResult({ grade: g, hint: nextReturnHint(note.id, attempts, g), coverage: cov });
      app.toast(`Recorded · ${GRADE_LABEL[g] ?? g}`, "ok");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setBusy(false);
    }
  };

  const recordArrow = async () => {
    if (!note || !arrow) return;
    await app.backend.practiceRecordAttempt({
      kind: "which_arrow",
      note_id: note.id,
      note_title: note.title,
      arrow,
      answer: arrowNote.trim() || null,
      prompt: `Which arrow did I not have? (${note.title})`,
    });
    await reloadStore();
    setArrow(null);
    setArrowNote("");
    app.toast("Mistake recorded in the notebook", "ok");
  };

  const reset = () => {
    setHidden(false);
    setAnswer("");
    setRevealed(false);
    setResult(null);
    setArrow(null);
    setArrowNote("");
  };

  return (
    <div className="zt-panel">
      <div className="zt-panel-head">
        <div>
          <div className="zt-section-title">Blind recall</div>
          <p className="zt-panel-sub">
            Think before you look. Put the note away, write what you remember, then compare — nothing is scored.
          </p>
        </div>
      </div>

      {!hidden && suggested && !suggestionSkipped && (
        <div className="zt-proposal">
          <div className="zt-proposal-head">
            <span className="zt-eyebrow zt-eyebrow-green">Proposal</span>
            <span className="zt-meta-chip">found by: state &amp; last recall</span>
          </div>
          <div className="zt-proposal-title">Recall “{suggested.title}” from memory</div>
          <div className="zt-proposal-sub">
            {STATE_LABEL[noteState(suggested)]} · {suggested.block_count} blocks · {suggested.tags.map((t) => `#${t}`).join(" ") || "no tags"}
          </div>
          <div className="zt-inline-actions">
            <button
              className="ui-btn ui-btn-secondary"
              onClick={async () => {
                setSuggestionSkipped(true);
                await recordJudgement("blind_recall", `Blind recall “${suggested.title}”`, "not_now", suggested.id);
              }}
            >
              Not now
            </button>
            <button
              className="ui-btn ui-btn-primary"
              onClick={() => {
                setNoteId(suggested.id);
                setHidden(true);
                setAnswer("");
                setConfidence(3);
                setRevealed(false);
                setResult(null);
                void recordJudgement("blind_recall", `Blind recall “${suggested.title}”`, "accepted", suggested.id);
              }}
            >
              Accept — hide it and recall
            </button>
          </div>
        </div>
      )}

      {!hidden && (
        <div className="zt-recall-pick">
          <div className="zt-form-row">
            <label htmlFor="recall-note">Or pick a stream</label>
            <select id="recall-note" value={noteId} onChange={(e) => setNoteId(e.target.value)}>
              <option value="">Choose a stream…</option>
              {notes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
          </div>
          <button className="ui-btn ui-btn-primary" disabled={!note} onClick={() => void begin()}>
            Hide it &amp; start recall
          </button>
        </div>
      )}

      {hidden && note && (
        <div className="zt-card zt-recall-card">
          <div className="zt-recall-head">
            <div>
              <div className="zt-eyebrow zt-eyebrow-green">Blind recall</div>
              <div className="zt-recall-title">{note.title}</div>
            </div>
            <span className="zt-veil">stream hidden</span>
          </div>
          {!revealed ? (
            <>
              <div className="zt-friction">
                <span className="zt-friction-dot" />
                <div>
                  <b>Think before you look.</b>
                  <p>The stream stays shut until you write what you remember. Nothing is graded while you type.</p>
                </div>
              </div>
              <Confidence value={confidence} onChange={setConfidence} />
              <textarea
                className="zt-answer"
                rows={6}
                autoFocus
                placeholder="Write what you remember about this stream…"
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
              <div className="zt-inline-actions">
                <button className="ui-btn ui-btn-secondary" onClick={() => setHidden(false)}>
                  Put it back
                </button>
                <button className="ui-btn ui-btn-primary" disabled={!answer.trim()} onClick={() => setRevealed(true)}>
                  Reveal &amp; compare
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="zt-recall-compare">
                <div className="zt-reveal-card">
                  <div className="zt-reveal-label">You remembered</div>
                  <p className="zt-reveal-text">{answer}</p>
                  <div className="zt-reveal-conf">confidence {confidence}/5</div>
                </div>
                <div className="zt-reveal-card">
                  <div className="zt-reveal-label">The stream</div>
                  <p className="zt-reveal-text zt-original">{original.trim()}</p>
                </div>
              </div>

              {analysis && (
                <div className="zt-diff-card">
                  <div className="zt-diff-head">
                    <span>
                      Coverage <b>{Math.round(analysis.coverage * 100)}%</b> of key terms
                    </span>
                    <span className="zt-diff-legend">
                      <i className="same" /> matched <i className="del" /> in the stream, missing <i className="add" /> added
                    </span>
                  </div>
                  <p className="zt-diff">
                    {analysis.diff.map((part, i) => (
                      <span key={i} className={`zt-diff-${part.type}`}>
                        {part.text}
                      </span>
                    ))}
                  </p>
                  {analysis.missed.length > 0 && (
                    <div className="zt-missed">
                      <span>Key terms missed:</span>
                      {analysis.missed.map((t) => (
                        <span className="zt-term" key={t}>
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {!result ? (
                <div className="zt-verdict-row">
                  <span className="zt-verdict-label">Self-grade:</span>
                  <button className="zt-verdict ok" disabled={busy} onClick={() => void grade("unchanged")}>
                    I had it
                  </button>
                  <button className="zt-verdict warn" disabled={busy} onClick={() => void grade("partial")}>
                    Partly
                  </button>
                  <button className="zt-verdict bad" disabled={busy} onClick={() => void grade("forgotten")}>
                    Forgotten
                  </button>
                  <button className="zt-verdict bad" disabled={busy} onClick={() => void grade("wrong")}>
                    Wrong
                  </button>
                </div>
              ) : (
                <div className="zt-recall-result">
                  <div className="zt-ok">
                    Recorded · {GRADE_LABEL[result.grade] ?? result.grade} · coverage {Math.round(result.coverage * 100)}%
                  </div>
                  <div className="zt-return-hint">{result.hint}</div>
                  {result.grade !== "unchanged" && (
                    <div className="zt-arrow-inline">
                      <div className="zt-section-title">Which arrow did I not have?</div>
                      <p className="zt-panel-sub">Name the missing arrow — it goes in the mistake notebook, not a red queue.</p>
                      <div className="zt-arrow-chips">
                        {ARROWS.map((a) => (
                          <button
                            key={a.id}
                            className={`zt-arrow-chip ${arrow === a.id ? "on" : ""}`}
                            onClick={() => setArrow(arrow === a.id ? null : a.id)}
                            title={a.question}
                          >
                            {a.label}
                          </button>
                        ))}
                      </div>
                      {arrow && (
                        <>
                          <div className="zt-arrow-question">{arrowById(arrow)?.question}</div>
                          <textarea
                            className="zt-answer"
                            rows={2}
                            placeholder="What was missing? (optional)"
                            value={arrowNote}
                            onChange={(e) => setArrowNote(e.target.value)}
                          />
                          <button className="ui-btn ui-btn-primary" onClick={() => void recordArrow()}>
                            Record arrow
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  <div className="zt-inline-actions">
                    <button className="ui-btn ui-btn-secondary" onClick={reset}>
                      Recall another
                    </button>
                    <button className="ui-btn ui-btn-primary" onClick={reset}>
                      Done
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ----- Collisions ---------------------------------------------------------

function CollisionsTab({
  store,
  reads,
  notes,
  graph,
  reloadStore,
  reloadReads,
  recordJudgement,
}: {
  store: PracticeStore | null;
  reads: Map<string, NoteRead>;
  notes: NoteSummary[];
  graph: ReturnType<typeof useApp>["graph"];
  reloadStore: () => Promise<void>;
  reloadReads: () => void;
  recordJudgement: (kind: string, proposal: string, verdict: string, target?: string, note?: string) => Promise<void>;
}) {
  const app = useApp();
  const [rotation, setRotation] = useState(0);
  const [answer, setAnswer] = useState("");
  const [relationKind, setRelationKind] = useState("same");
  const [recorded, setRecorded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const bodies = useMemo(() => {
    const map: Record<string, string> = {};
    for (const [id, read] of reads) map[id] = read.markdown;
    return map;
  }, [reads]);

  const pair: CollisionPair | null = useMemo(
    () => pickCollisionPair(notes, graph, store?.dismissed_collisions ?? [], rotation, bodies),
    [notes, graph, store, rotation, bodies],
  );

  useEffect(() => {
    setAnswer("");
    setRecorded(null);
  }, [pair?.a.id, pair?.b.id, rotation]);

  if (!pair) {
    return (
      <div className="zt-panel">
        <div className="zt-panel-head">
          <div>
            <div className="zt-section-title">Collisions</div>
            <p className="zt-panel-sub">Two streams with nothing between them, side by side. The answer is yours — nothing here will offer one.</p>
          </div>
        </div>
        <div className="zt-empty">No unrelated pair left — dismiss fewer pairs or add more streams.</div>
      </div>
    );
  }

  const snippet = (n: NoteSummary) => {
    const body = (bodies[n.id] ?? "").replace(/\s+/g, " ").trim();
    return body.length > 220 ? body.slice(0, 220) + "…" : body || "Empty stream.";
  };

  const nextPair = () => setRotation((r) => r + 1);

  const dismissForever = async () => {
    await app.backend.practiceDismissCollision(pair.a.id, pair.b.id);
    await recordJudgement("collision", `Collision: “${pair.a.title}” × “${pair.b.title}”`, "rejected", pair.a.id);
    await reloadStore();
    nextPair();
  };

  const nothingYet = async () => {
    await app.backend.practiceRecordAttempt({
      kind: "collision",
      note_id: pair.a.id,
      note_title: pair.a.title,
      target_id: pair.b.id,
      answer: answer.trim() || null,
      grade: "nothing_yet",
      prompt: `Collision: ${pair.a.title} × ${pair.b.title}`,
    });
    await recordJudgement("collision", `Collision: “${pair.a.title}” × “${pair.b.title}”`, "not_now", pair.a.id);
    await reloadStore();
    nextPair();
  };

  const recordBridge = async () => {
    if (busy || !answer.trim()) return;
    setBusy(true);
    try {
      await app.backend.practiceRecordAttempt({
        kind: "collision",
        note_id: pair.a.id,
        note_title: pair.a.title,
        target_id: pair.b.id,
        answer: answer.trim(),
        grade: "bridge",
        prompt: `Collision: ${pair.a.title} × ${pair.b.title}`,
      });
      await recordJudgement("collision", `Collision: “${pair.a.title}” × “${pair.b.title}”`, "accepted", pair.a.id, answer.trim());
      const read = reads.get(pair.a.id);
      const existing = read ? (read.note.extra?.relations as Record<string, string[]> | undefined) ?? {} : {};
      const current: { kind: string; target: string }[] = [];
      for (const [k, v] of Object.entries(existing)) {
        for (const t of Array.isArray(v) ? v : [v]) if (typeof t === "string") current.push({ kind: k, target: t });
      }
      current.push({ kind: relationKind, target: pair.b.title });
      const updated = await app.backend.setNoteRelations(pair.a.id, current);
      app.upsertNote(updated);
      reloadReads();
      void app.refreshGraph();
      await reloadStore();
      setRecorded(`Bridge recorded · relation ${relationKind} → “${pair.b.title}” written to “${pair.a.title}”`);
      app.toast("Bridge recorded — the pair is now linked", "ok");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="zt-panel">
      <div className="zt-panel-head">
        <div>
          <div className="zt-section-title">Collisions</div>
          <p className="zt-panel-sub">
            Two notes that seem unrelated, side by side. What could these two have in common? The answer is yours — nothing here will offer one.
          </p>
        </div>
        <div className="zt-panel-actions">
          <button className="ui-btn ui-btn-secondary" onClick={nextPair}>
            Another pair
          </button>
        </div>
      </div>

      <div className="zt-proposal-head">
        <span className="zt-eyebrow zt-eyebrow-green">Proposal</span>
        <span className="zt-meta-chip">found by: {pair.reason.toLowerCase()}</span>
      </div>

      <div className="zt-collision-grid">
        {[pair.a, pair.b].map((n) => (
          <button key={n.id} className="zt-collision-note" onClick={() => app.openNote(n.id)} title="Open the stream">
            <div className="zt-collision-top">
              <span className="state-chip" data-s={noteState(n) === "evergreen" ? "accent" : noteState(n) === "permanent" ? "green" : noteState(n) === "developing" ? "violet" : noteState(n) === "literature" ? "sky" : "amber"}>
                <i />
                <span>{STATE_LABEL[noteState(n)]}</span>
              </span>
              <span className="zt-collision-folder">{n.path.replace(/^notes\//, "").split("/").slice(0, -1).join("/") || "notes"}</span>
            </div>
            <div className="zt-collision-title">{n.title}</div>
            <p className="zt-collision-snippet">{snippet(n)}</p>
          </button>
        ))}
      </div>
      <div className="zt-collision-vs">×</div>

      <div className="zt-card zt-form-card">
        <div className="zt-form-row">
          <label htmlFor="bridge">What could these two have in common?</label>
          <textarea
            id="bridge"
            rows={3}
            placeholder="Write the bridge in your own words — or say there is none yet."
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
        </div>
        {recorded ? (
          <>
            <div className="zt-ok">{recorded}</div>
            <div className="zt-inline-actions">
              <button className="ui-btn ui-btn-secondary" onClick={nextPair}>
                Another pair
              </button>
              <button className="ui-btn ui-btn-primary" onClick={nextPair}>
                Done with this pair
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="zt-bridge-row">
              <label htmlFor="bridge-kind">Link “{pair.a.title}” to “{pair.b.title}” as</label>
              <select id="bridge-kind" value={relationKind} onChange={(e) => setRelationKind(e.target.value)}>
                {RELATION_TYPES.filter((r) => ["same", "supports", "contrasts", "expands", "refines", "exemplifies", "causes"].includes(r.id)).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label} — {r.hint}
                  </option>
                ))}
              </select>
            </div>
            <div className="zt-inline-actions">
              <button className="zt-text-btn danger" onClick={() => void dismissForever()}>
                Dismiss this pair forever
              </button>
              <span className="zt-spacer" />
              <button className="ui-btn ui-btn-secondary" onClick={() => void nothingYet()}>
                Nothing yet
              </button>
              <button className="ui-btn ui-btn-primary" disabled={busy || !answer.trim()} onClick={() => void recordBridge()}>
                Record bridge &amp; link
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ----- Which arrow did I not have? ---------------------------------------

function ArrowsTab({
  store,
  notes,
  reloadStore,
}: {
  store: PracticeStore | null;
  notes: NoteSummary[];
  reloadStore: () => Promise<void>;
}) {
  const app = useApp();
  const [arrow, setArrow] = useState<string | null>(null);
  const [noteId, setNoteId] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const attempts = store?.attempts ?? [];
  const mistakes = attempts.filter((a) => a.kind === "which_arrow").slice().reverse();
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of mistakes) if (m.arrow) map.set(m.arrow, (map.get(m.arrow) ?? 0) + 1);
    return map;
  }, [mistakes]);

  const record = async () => {
    if (!arrow || busy) return;
    setBusy(true);
    try {
      const note = notes.find((n) => n.id === noteId);
      await app.backend.practiceRecordAttempt({
        kind: "which_arrow",
        note_id: note?.id ?? null,
        note_title: note?.title ?? null,
        arrow,
        answer: text.trim() || null,
        prompt: "Which arrow did I not have?",
      });
      await reloadStore();
      setArrow(null);
      setText("");
      app.toast("Mistake recorded in the notebook", "ok");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="zt-panel">
      <div className="zt-panel-head">
        <div>
          <div className="zt-section-title">Which arrow did I not have?</div>
          <p className="zt-panel-sub">
            After a wrong or partial answer, name the arrow that was missing and reopen only that arrow. It is stored as a mistake type, never a grade.
          </p>
        </div>
      </div>

      <div className="zt-arrow-grid">
        {ARROWS.map((a) => (
          <button key={a.id} className={`zt-arrow-card ${arrow === a.id ? "on" : ""}`} onClick={() => setArrow(arrow === a.id ? null : a.id)}>
            <div className="zt-arrow-card-top">
              <b>{a.label}</b>
              {counts.get(a.id) ? <span className="zt-count">{counts.get(a.id)}</span> : null}
            </div>
            <p>{a.question}</p>
          </button>
        ))}
      </div>

      <div className="zt-card zt-form-card">
        <div className="zt-form-row">
          <label htmlFor="arrow-note">Which stream was the miss on? (optional)</label>
          <select id="arrow-note" value={noteId} onChange={(e) => setNoteId(e.target.value)}>
            <option value="">No particular stream</option>
            {notes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </select>
        </div>
        <div className="zt-form-row">
          <label htmlFor="arrow-text">What was missing? (optional)</label>
          <textarea
            id="arrow-text"
            rows={2}
            placeholder="I could not picture the area under the curve."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <div className="zt-inline-actions">
          <span className="zt-spacer" />
          <button className="ui-btn ui-btn-primary" disabled={!arrow || busy} onClick={() => void record()}>
            Record mistake
          </button>
        </div>
      </div>

      <div className="zt-section">
        <div className="zt-section-title">
          Mistake notebook <span className="zt-count">{mistakes.length}</span>
        </div>
        {mistakes.length === 0 ? (
          <div className="zt-empty">No misses recorded yet. When one happens, name the arrow — the gap becomes a target, not a shame.</div>
        ) : (
          <div className="zt-mistake-list">
            {mistakes.map((m) => (
              <div className="zt-mistake" key={m.id}>
                <span className="zt-arrow-tag">{arrowById(m.arrow ?? "")?.label ?? m.arrow ?? "arrow"}</span>
                <div className="zt-mistake-body">
                  <div>{m.answer || "—"}</div>
                  <div className="zt-mistake-meta">
                    {m.note_title ? `${m.note_title} · ` : ""}
                    {timeAgo(m.created_at)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ----- Record -------------------------------------------------------------

function RecordTab({ store }: { store: PracticeStore | null }) {
  const attempts = (store?.attempts ?? []).slice().reverse();
  const judgements = (store?.judgements ?? []).slice().reverse();
  return (
    <div className="zt-panel">
      <div className="zt-panel-head">
        <div>
          <div className="zt-section-title">Record</div>
          <p className="zt-panel-sub">
            Every suggestion is a proposal; every verdict is recorded either way. Local only — no AI, no network.
          </p>
        </div>
      </div>
      <div className="zt-record-grid">
        <div>
          <div className="zt-section-title">
            Attempts <span className="zt-count">{attempts.length}</span>
          </div>
          {attempts.length === 0 ? (
            <div className="zt-empty">No attempts yet.</div>
          ) : (
            <div className="zt-record-list">
              {attempts.map((a) => (
                <div className="zt-record-item" key={a.id}>
                  <span className={`zt-kind-chip kind-${a.kind}`}>{KIND_LABEL[a.kind] ?? a.kind}</span>
                  <div className="zt-record-body">
                    <div>
                      {a.note_title ?? "—"}
                      {a.arrow ? ` · arrow: ${arrowById(a.arrow)?.label ?? a.arrow}` : ""}
                      {a.grade ? ` · ${GRADE_LABEL[a.grade] ?? a.grade}` : ""}
                      {a.coverage != null ? ` · coverage ${Math.round(a.coverage * 100)}%` : ""}
                      {a.confidence != null ? ` · confidence ${a.confidence}/5` : ""}
                    </div>
                    {a.answer && <div className="zt-record-answer">{a.answer}</div>}
                    <div className="zt-record-meta">{dayLabel(a.created_at)} · {timeAgo(a.created_at)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className="zt-section-title">
            Judgements <span className="zt-count">{judgements.length}</span>
          </div>
          {judgements.length === 0 ? (
            <div className="zt-empty">No verdicts yet.</div>
          ) : (
            <div className="zt-record-list">
              {judgements.map((j) => (
                <div className="zt-record-item" key={j.id}>
                  <span className={`zt-verdict-pill verdict-${j.verdict}`}>{VERDICT_LABEL[j.verdict] ?? j.verdict}</span>
                  <div className="zt-record-body">
                    <div>{j.proposal}</div>
                    {j.note && <div className="zt-record-answer">{j.note}</div>}
                    <div className="zt-record-meta">
                      {j.kind} · {timeAgo(j.created_at)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
