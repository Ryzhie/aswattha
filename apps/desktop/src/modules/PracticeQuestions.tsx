// W109 — the Practice surface's Questions view: what is due today, a practice
// run one question at a time (prompt → reveal → grade → next due), a one-line
// way to add a question, and a local generator that turns what you are
// learning into questions you accept or dismiss.

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  GeneratedQuestion,
  Question,
  QuestionGrade,
  QuestionScope,
  QuestionStore,
} from "../lib/types";
import {
  attemptCount,
  dayStreak,
  dueLabel,
  dueQuestions,
  generatedFromLabel,
  upcomingQuestions,
} from "../lib/practiceQuestions";
import { useApp } from "../state/store";
import { Button, Chip, IconButton, Seg, SectionHead } from "../ui";
import "../styles/practice-questions.css";

type ScopeKind = QuestionScope["kind"];

function formatDue(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function PracticeQuestions() {
  const app = useApp();
  const backend = app.backend;
  const [store, setStore] = useState<QuestionStore | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(async () => {
    if (!backend.questionState) return;
    try {
      const next = await backend.questionState();
      setStore(next);
      setNow(Date.now());
      setLoadError(null);
    } catch (e) {
      setLoadError(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // ----- practice run ------------------------------------------------------
  const [queue, setQueue] = useState<Question[] | null>(null);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [shownAt, setShownAt] = useState<number>(() => Date.now());
  const [lastGrade, setLastGrade] = useState<QuestionGrade | null>(null);
  const [runGrades, setRunGrades] = useState<QuestionGrade[]>([]);
  const [runDone, setRunDone] = useState<QuestionGrade[] | null>(null);

  const startRun = useCallback((questions: Question[]) => {
    setQueue(questions);
    setIndex(0);
    setRevealed(false);
    setShownAt(Date.now());
    setLastGrade(null);
    setRunGrades([]);
    setRunDone(null);
  }, []);

  const current = queue && queue[index] ? queue[index] : null;

  const grade = useCallback(
    async (g: QuestionGrade) => {
      if (!current || !backend.questionRecordAttempt) return;
      const seconds = Math.max(0, Math.round((Date.now() - shownAt) / 1000));
      try {
        await backend.questionRecordAttempt(current.id, g, seconds);
        setLastGrade(g);
        const all = [...runGrades, g];
        setRunGrades(all);
        const nextIndex = index + 1;
        if (queue && nextIndex < queue.length) {
          setIndex(nextIndex);
          setRevealed(false);
          setShownAt(Date.now());
        } else {
          setRunDone(all);
          setQueue(null);
          setIndex(0);
          setRevealed(false);
        }
        await reload();
      } catch (e) {
        app.toast(String(e instanceof Error ? e.message : e), "error");
      }
    },
    [app, backend, current, index, queue, reload, runGrades, shownAt],
  );

  // Keyboard: space reveals; 1 / 2 / 3 grade after reveal.
  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (!revealed && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        setRevealed(true);
        return;
      }
      if (revealed && ["1", "2", "3"].includes(e.key)) {
        e.preventDefault();
        void grade(e.key === "1" ? "pass" : e.key === "2" ? "part" : "fail");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, grade, revealed]);

  // ----- add a question ----------------------------------------------------
  const [prompt, setPrompt] = useState("");
  const [answer, setAnswer] = useState("");
  const [topic, setTopic] = useState("");
  const [adding, setAdding] = useState(false);

  const addQuestion = useCallback(async () => {
    if (!prompt.trim() || !backend.questionAdd) return;
    setAdding(true);
    try {
      await backend.questionAdd({
        prompt: prompt.trim(),
        answer: answer.trim() || null,
        topic: topic.trim() || null,
        source: "manual",
      });
      setPrompt("");
      setAnswer("");
      setTopic("");
      await reload();
      app.toast("Question added", "info");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setAdding(false);
    }
  }, [answer, app, backend, prompt, reload, topic]);

  const removeQuestion = useCallback(
    async (id: string) => {
      if (!backend.questionDelete) return;
      try {
        await backend.questionDelete(id);
        await reload();
      } catch (e) {
        app.toast(String(e instanceof Error ? e.message : e), "error");
      }
    },
    [app, backend, reload],
  );

  // ----- generator ---------------------------------------------------------
  const [scopeKind, setScopeKind] = useState<ScopeKind>("note");
  const [scopeValue, setScopeValue] = useState("");
  const [generating, setGenerating] = useState(false);
  const [candidates, setCandidates] = useState<GeneratedQuestion[] | null>(null);
  const [genNote, setGenNote] = useState<string | null>(null);

  const scopeOptions = useMemo(() => {
    if (scopeKind === "note")
      return app.notes.slice().sort((a, b) => a.title.localeCompare(b.title)).map((n) => ({
        value: n.id,
        label: n.title,
      }));
    if (scopeKind === "folder")
      return app.folders.slice().sort((a, b) => a.localeCompare(b)).map((f) => ({
        value: f,
        label: f || "All streams",
      }));
    return app.concepts.map((c) => ({ value: c.id, label: c.name }));
  }, [app.concepts, app.folders, app.notes, scopeKind]);

  useEffect(() => {
    if (scopeOptions.length && !scopeOptions.some((o) => o.value === scopeValue)) {
      setScopeValue(scopeOptions[0].value);
    }
    if (!scopeOptions.length) setScopeValue("");
  }, [scopeOptions, scopeValue]);

  const generate = useCallback(async () => {
    if (!backend.questionGenerate || !scopeValue) return;
    setGenerating(true);
    try {
      const res = await backend.questionGenerate({ kind: scopeKind, value: scopeValue });
      setCandidates(res.candidates);
      const chosen = scopeOptions.find((o) => o.value === scopeValue)?.label ?? "";
      setGenNote(
        res.candidates.length
          ? `${res.candidates.length} question${res.candidates.length === 1 ? "" : "s"} from ${res.note_count} stream${res.note_count === 1 ? "" : "s"} of ${chosen}`
          : res.note_count
            ? `Nothing new to ask from ${chosen} — every prompt is already in your questions.`
            : `Nothing to make questions from in ${chosen || "that choice"}.`,
      );
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setGenerating(false);
    }
  }, [app, backend, scopeKind, scopeOptions, scopeValue]);

  const acceptCandidate = useCallback(
    async (c: GeneratedQuestion) => {
      if (!backend.questionAdd) return;
      try {
        await backend.questionAdd({
          prompt: c.prompt,
          answer: c.answer ?? null,
          topic: c.topic,
          source: "generated",
          difficulty: c.difficulty,
          note_id: c.note_id,
          note_title: c.note_title,
          block_id: c.block_id ?? null,
        });
        setCandidates((list) => (list ? list.filter((x) => x.key !== c.key) : list));
        await reload();
        app.toast("Added to your questions", "info");
      } catch (e) {
        app.toast(String(e instanceof Error ? e.message : e), "error");
      }
    },
    [app, backend, reload],
  );

  const dismissCandidate = useCallback(
    async (c: GeneratedQuestion) => {
      if (!backend.questionDismiss) return;
      try {
        await backend.questionDismiss(c.key);
        setCandidates((list) => (list ? list.filter((x) => x.key !== c.key) : list));
      } catch (e) {
        app.toast(String(e instanceof Error ? e.message : e), "error");
      }
    },
    [app, backend],
  );

  const acceptAll = useCallback(async () => {
    if (!candidates || !backend.questionAdd) return;
    for (const c of candidates) {
      await backend.questionAdd({
        prompt: c.prompt,
        answer: c.answer ?? null,
        topic: c.topic,
        source: "generated",
        difficulty: c.difficulty,
        note_id: c.note_id,
        note_title: c.note_title,
        block_id: c.block_id ?? null,
      });
    }
    setCandidates([]);
    await reload();
    app.toast(`Added ${candidates.length} question${candidates.length === 1 ? "" : "s"}`, "info");
  }, [app, backend, candidates, reload]);

  // ----- run view ----------------------------------------------------------
  if (current) {
    const total = queue?.length ?? 1;
    return (
      <div className="pq-run">
        <div className="pq-run-top">
          <button className="pq-back" onClick={() => setQueue(null)} type="button">
            ← Today
          </button>
          <span className="pq-run-count">
            Question {index + 1} of {total}
          </span>
        </div>
        <div className="pq-run-progress" aria-hidden="true">
          <i style={{ width: `${(index / total) * 100}%` }} />
        </div>
        <article className="pq-card pq-run-card">
          <div className="pq-run-meta">
            {current.topic && <Chip as="span" hue="accent" glyph="•">{current.topic}</Chip>}
            {lastGrade && (
              <span className={`pq-last-grade pq-last-${lastGrade}`}>
                {lastGrade === "pass" ? "Got it" : lastGrade === "part" ? "Partly" : "Missed"} · previous
              </span>
            )}
          </div>
          <h2 className="pq-prompt">{current.prompt}</h2>
          {!revealed ? (
            <div className="pq-reveal-row">
              <Button variant="primary" onClick={() => setRevealed(true)}>
                Show answer
              </Button>
              <span className="pq-hint">Space</span>
            </div>
          ) : (
            <div className="pq-answer-block">
              {current.answer ? (
                <p className="pq-answer">{current.answer}</p>
              ) : (
                <p className="pq-answer pq-answer-none">No answer saved — say it out loud, then mark yourself.</p>
              )}
              {current.mark_scheme && <p className="pq-mark-scheme">{current.mark_scheme}</p>}
              <div className="pq-grades" role="group" aria-label="Grade your answer">
                <button className="pq-grade pq-grade-pass" onClick={() => void grade("pass")} type="button">
                  <b>Got it</b>
                  <span>1</span>
                </button>
                <button className="pq-grade pq-grade-part" onClick={() => void grade("part")} type="button">
                  <b>Partly</b>
                  <span>2</span>
                </button>
                <button className="pq-grade pq-grade-fail" onClick={() => void grade("fail")} type="button">
                  <b>Missed</b>
                  <span>3</span>
                </button>
              </div>
            </div>
          )}
        </article>
      </div>
    );
  }

  if (runDone) {
    const pass = runDone.filter((g) => g === "pass").length;
    const part = runDone.filter((g) => g === "part").length;
    const fail = runDone.filter((g) => g === "fail").length;
    return (
      <div className="pq-run">
        <article className="pq-card pq-done-card">
          <h2 className="pq-done-title">That’s the run.</h2>
          <p className="pq-done-line">
            {pass} got it · {part} partly · {fail} missed. The ones you missed come back today; the rest return on their
            own schedule.
          </p>
          <div className="pq-done-actions">
            <Button variant="primary" onClick={() => setRunDone(null)}>
              Back to today
            </Button>
          </div>
        </article>
      </div>
    );
  }

  // ----- today view --------------------------------------------------------
  const due = dueQuestions(store, now);
  const upcoming = upcomingQuestions(store, now);
  const streak = dayStreak(store, now);
  const attempts = attemptCount(store);
  const nextUp = upcoming[0];

  return (
    <div className="pq-wrap">
      <div className="pq-stats">
        <div className="pq-stat pq-stat-due">
          <b>{store ? due.length : "—"}</b>
          <span>due now</span>
        </div>
        <div className="pq-stat">
          <b>{store ? (store.questions?.length ?? 0) : "—"}</b>
          <span>questions</span>
        </div>
        <div className="pq-stat">
          <b>{streak}</b>
          <span>day streak</span>
        </div>
        <div className="pq-stat">
          <b>{attempts}</b>
          <span>attempts made</span>
        </div>
      </div>

      {loadError && <div className="zt-error">{loadError}</div>}

      <section className="pq-today">
        {store && store.questions.length === 0 ? (
          <p className="pq-empty-line">
            No questions yet. Write one below, or make a few from what you are learning.
          </p>
        ) : due.length > 0 ? (
          <div className="pq-today-row">
            <div>
              <h2 className="pq-today-title">
                {due.length} question{due.length === 1 ? "" : "s"} ready for you
              </h2>
              <p className="pq-today-sub">
                One at a time: read it, say the answer, then mark yourself honestly.
              </p>
            </div>
            <Button variant="primary" icon="play" onClick={() => startRun(due)}>
              Practise {due.length === 1 ? "it" : `${due.length} due`}
            </Button>
          </div>
        ) : (
          <div className="pq-today-row">
            <div>
              <h2 className="pq-today-title">Nothing is due right now.</h2>
              <p className="pq-today-sub">
                {nextUp
                  ? `“${nextUp.prompt}” comes back ${dueLabel(nextUp.next_due, now)} (${formatDue(nextUp.next_due)}).`
                  : "Your questions are waiting until they are due."}
              </p>
            </div>
          </div>
        )}
      </section>

      <section className="pq-section">
        <SectionHead title="Add a question" />
        <form
          className="pq-add-form"
          onSubmit={(e) => {
            e.preventDefault();
            void addQuestion();
          }}
        >
          <input
            className="pq-input pq-input-prompt"
            type="text"
            placeholder="Question — what should you be able to answer?"
            aria-label="Question prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <input
            className="pq-input"
            type="text"
            placeholder="Answer (optional)"
            aria-label="Answer"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <input
            className="pq-input pq-input-topic"
            type="text"
            placeholder="Topic (optional)"
            aria-label="Topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
          <Button variant="primary" type="submit" disabled={!prompt.trim() || adding}>
            Add
          </Button>
        </form>
      </section>

      <section className="pq-section">
        <SectionHead title="Make questions from what you are learning" />
        <div className="pq-gen-controls">
          <Seg
            ariaLabel="Make questions from"
            value={scopeKind}
            onChange={(v) => setScopeKind(v as ScopeKind)}
            options={[
              { value: "note", label: "Stream" },
              { value: "folder", label: "Folder" },
              { value: "concept", label: "Concept" },
            ]}
          />
          <select
            className="pq-select"
            aria-label="What to make questions from"
            value={scopeValue}
            onChange={(e) => setScopeValue(e.target.value)}
          >
            {scopeOptions.length === 0 && <option value="">Nothing here yet</option>}
            {scopeOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <Button variant="secondary" onClick={() => void generate()} disabled={!scopeValue || generating}>
            {generating ? "Making…" : "Make questions"}
          </Button>
        </div>
        {genNote && <p className="pq-gen-note">{genNote}</p>}
        {candidates && candidates.length > 0 && (
          <div className="pq-candidates">
            <div className="pq-candidate-actions">
              <Button variant="ghost" onClick={() => void acceptAll()}>
                Accept all {candidates.length}
              </Button>
            </div>
            {candidates.map((c) => (
              <article className="pq-candidate" key={c.key}>
                <div className="pq-candidate-main">
                  <p className="pq-candidate-prompt">{c.prompt}</p>
                  {c.answer && <p className="pq-candidate-answer">{c.answer}</p>}
                  <div className="pq-candidate-meta">
                    <Chip as="span" hue="violet" glyph="✦">
                      {generatedFromLabel(c.from)}
                    </Chip>
                    {c.note_title && (
                      <button
                        className="pq-note-link"
                        type="button"
                        onClick={() => app.openNote(c.note_id, c.note_title)}
                      >
                        {c.note_title}
                      </button>
                    )}
                  </div>
                </div>
                <div className="pq-candidate-buttons">
                  <Button variant="primary" size="sm" onClick={() => void acceptCandidate(c)}>
                    Accept
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => void dismissCandidate(c)}>
                    Dismiss
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {store && store.questions.length > 0 && (
        <section className="pq-section">
          <SectionHead title="All questions" count={store.questions.length} />
          <ul className="pq-list">
            {store.questions
              .slice()
              .sort((a, b) => a.next_due - b.next_due || a.created_at - b.created_at)
              .map((q) => (
                <li key={q.id} className={`pq-row ${q.next_due <= now ? "pq-row-due" : ""}`}>
                  <button
                    type="button"
                    className="pq-row-main"
                    onClick={() => startRun([q])}
                    title="Practise this one"
                  >
                    <span className={`pq-dot ${q.next_due <= now ? "pq-dot-due" : ""}`} aria-hidden="true" />
                    <span className="pq-row-text">
                      <span className="pq-row-prompt">{q.prompt}</span>
                      <span className="pq-row-meta">
                        {q.topic && <span>{q.topic}</span>}
                        <span className={`pq-row-due ${q.next_due <= now ? "due" : ""}`}>{dueLabel(q.next_due, now)}</span>
                        {q.streak > 0 && <span>{q.streak} in a row</span>}
                        {q.source === "generated" && q.note_title && <span>from {q.note_title}</span>}
                      </span>
                    </span>
                  </button>
                  <IconButton
                    icon="close"
                    label="Delete question"
                    tooltip="Delete question"
                    size="sm"
                    onClick={() => void removeQuestion(q.id)}
                  />
                </li>
              ))}
          </ul>
        </section>
      )}

      {store && store.questions.length > 0 && upcoming.length > 0 && due.length === 0 && (
        <p className="pq-next-line">
          Next up {dueLabel(upcoming[0].next_due, now)} — {formatDue(upcoming[0].next_due)}: “{upcoming[0].prompt}”
        </p>
      )}
    </div>
  );
}
