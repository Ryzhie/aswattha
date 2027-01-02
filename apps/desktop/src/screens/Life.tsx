// W110 — Life: the rest of a life beside the thinking. One capture line at
// the top ("dentist friday 3pm", "groceries $42", "drank 2 glasses of water")
// is read by the local parser (lib/life.ts) and filed into the right list:
// Today, the coming week, todos, money, water & pages, goals.
// W113 — the Sunday reset (a three-step weekly close that writes one
// "Weekly review — <date>" stream note) and the vision board (cards with a
// photo from the vault and one editable next step).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";
import { useW12Optional } from "../sync/SyncProvider";
import { Button, PageHead } from "../ui";
import {
  asKind,
  countOn,
  fmtDay,
  fmtMoney,
  isoDay,
  LIFE_KIND_LABEL,
  LIFE_KINDS,
  parseCapture,
  resetAnswered,
  spentThisWeek,
  weekDays,
} from "../lib/life";
import type {
  LifeDraft,
  LifeKind,
  LifeResetSaved,
  LifeReviewRecord,
  LifeState,
  LifeTodo,
  ResetAnswers,
  VisionCard,
  VisionState,
} from "../lib/types";
import "../styles/life.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function fmtLongDay(d: Date): string {
  return `${WEEKDAY_LONG[d.getDay()]} ${d.getDate()} ${MONTH_LONG[d.getMonth()]}`;
}

function describeDraft(d: LifeDraft, now: Date): string {
  switch (d.kind) {
    case "event":
      return [d.title, d.date ? fmtDay(d.date, now) : null, d.time].filter(Boolean).join(" · ");
    case "todo":
      return [d.title, d.date ? `due ${fmtDay(d.date, now)}` : null].filter(Boolean).join(" · ");
    case "money":
      return [d.title, d.amount_cents != null ? fmtMoney(d.amount_cents) : null].filter(Boolean).join(" · ");
    case "water":
      return `${d.count ?? 1} glass${(d.count ?? 1) === 1 ? "" : "es"} · today`;
    case "pages":
      return `${d.count ?? 1} page${(d.count ?? 1) === 1 ? "" : "s"} · today`;
    case "goal":
      return d.title;
  }
}

// ----- the capture line ----------------------------------------------------

function CaptureLine({ onFiled }: { onFiled: (state: LifeState) => void }) {
  const app = useApp();
  const [line, setLine] = useState("");
  const [fix, setFix] = useState<LifeKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const now = new Date();
  const auto = useMemo(() => parseCapture(line, new Date()), [line]);
  const draft = useMemo(() => (auto && fix ? asKind(auto, fix, line, new Date()) : auto), [auto, fix, line]);

  const submit = useCallback(async () => {
    if (!draft || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await app.backend.lifeCapture(draft);
      onFiled(res.state);
      setLine("");
      setFix(null);
      app.toast(`Filed to ${LIFE_KIND_LABEL[draft.kind]} — ${describeDraft(draft, now)}`, "ok");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [app, busy, draft, now, onFiled]);

  return (
    <section className="life-capture" data-testid="life-capture">
      <form
        className="life-capture-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Icon name="spark" size={16} />
        <input
          className="life-capture-input"
          type="text"
          value={line}
          spellCheck={false}
          aria-label="Capture a line"
          data-testid="life-capture-input"
          placeholder="Type it the way you'd say it — dentist friday 3pm · groceries $42 · drank 2 glasses of water"
          onChange={(e) => {
            setLine(e.target.value);
            setFix(null);
            setError(null);
          }}
        />
      </form>
      {draft && (
        <div className="life-parse" data-testid="life-parse">
          <span className="life-parse-result">
            <span className="life-parse-kind">{LIFE_KIND_LABEL[draft.kind]}</span>
            <span className="life-parse-text">{describeDraft(draft, now)}</span>
          </span>
          <span className="life-fix" role="group" aria-label="File it as">
            <span className="life-fix-label">not this?</span>
            {LIFE_KINDS.map((k) => (
              <button
                key={k}
                type="button"
                className={`life-fix-chip${draft.kind === k ? " on" : ""}`}
                aria-pressed={draft.kind === k}
                onClick={() => setFix(k)}
              >
                {LIFE_KIND_LABEL[k]}
              </button>
            ))}
          </span>
        </div>
      )}
      {error && (
        <p className="life-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

// ----- small pieces ---------------------------------------------------------

function Counter({
  label,
  unit,
  value,
  onDelta,
}: {
  label: string;
  unit: string;
  value: number;
  onDelta: (delta: number) => void;
}) {
  return (
    <div className="life-counter" data-testid={`life-counter-${unit}`}>
      <span className="life-counter-label">{label}</span>
      <div className="life-counter-row">
        <button
          type="button"
          className="life-counter-step"
          aria-label={`One ${unit} fewer`}
          onClick={() => onDelta(-1)}
        >
          −
        </button>
        <b className="life-counter-value">{value}</b>
        <button
          type="button"
          className="life-counter-step"
          aria-label={`One ${unit} more`}
          onClick={() => onDelta(1)}
        >
          +
        </button>
        <span className="life-counter-unit">{unit}</span>
      </div>
    </div>
  );
}

function GoalRow({
  title,
  nextStep,
  onNext,
}: {
  title: string;
  nextStep: string | null;
  onNext: (next: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(nextStep ?? "");

  const commit = () => {
    setEditing(false);
    const v = draft.trim();
    if ((v || null) !== (nextStep || null)) onNext(v || null);
  };

  if (editing) {
    return (
      <li className="life-goal">
        <div className="life-goal-title">{title}</div>
        <input
          className="life-input life-goal-input"
          autoFocus
          value={draft}
          aria-label={`Next step for ${title}`}
          placeholder="The next step"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setDraft(nextStep ?? "");
              setEditing(false);
            }
          }}
        />
      </li>
    );
  }
  return (
    <li className="life-goal">
      <div className="life-goal-title">{title}</div>
      <button
        type="button"
        className={`life-goal-next${nextStep ? "" : " unset"}`}
        onClick={() => {
          setDraft(nextStep ?? "");
          setEditing(true);
        }}
      >
        {nextStep ? (
          <>
            <Icon name="arrowRight" size={12} />
            {nextStep}
          </>
        ) : (
          "Set a next step"
        )}
      </button>
    </li>
  );
}

function TodoRow({
  todo,
  onToggle,
  now,
}: {
  todo: LifeTodo;
  onToggle: (todo: LifeTodo) => void;
  now: Date;
}) {
  return (
    <li className={`life-todo${todo.done ? " done" : ""}`} data-testid={`life-todo-${todo.id}`}>
      <button
        type="button"
        className="life-tick"
        role="checkbox"
        aria-checked={todo.done}
        aria-label={todo.done ? `Mark ${todo.text} as not done` : `Mark ${todo.text} as done`}
        onClick={() => onToggle(todo)}
      >
        {todo.done && <Icon name="check" size={12} />}
      </button>
      <span className="life-todo-text">{todo.text}</span>
      {todo.due && !todo.done && <span className="life-todo-due">{fmtDay(todo.due, now)}</span>}
    </li>
  );
}

// ----- W113: the Sunday reset ----------------------------------------------

const RESET_STEPS: { key: keyof ResetAnswers; question: string; hint: string; placeholder: string }[] = [
  { key: "went_well", question: "What went well?", hint: "The things that moved, big or small.", placeholder: "One line is enough." },
  { key: "can_wait", question: "What can wait?", hint: "What doesn't need you this week.", placeholder: "The reading queue, the tidy-up, saying yes." },
  { key: "next", question: "What's next?", hint: "One thing for the week ahead.", placeholder: "One thing." },
];

function ResetSheet({ onClose, onSaved }: { onClose: () => void; onSaved: (saved: LifeResetSaved) => void }) {
  const app = useApp();
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<ResetAnswers>({ went_well: "", can_wait: "", next: "" });
  const [saved, setSaved] = useState<LifeResetSaved | null>(null);
  const [written, setWritten] = useState<ResetAnswers | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const advance = useCallback(
    async (nextAnswers: ResetAnswers) => {
      if (step < RESET_STEPS.length - 1) {
        setStep(step + 1);
        return;
      }
      if (resetAnswered(nextAnswers) === 0) {
        app.toast("Nothing written — the week can wait.", "ok");
        onClose();
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const out = await app.backend.lifeResetSave(nextAnswers);
        setWritten(nextAnswers);
        setSaved(out);
        onSaved(out);
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
    [app, onClose, onSaved, step],
  );

  const current = RESET_STEPS[step];
  const isLast = step === RESET_STEPS.length - 1;

  return (
    <div
      className="life-reset-veil"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="life-reset-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Sunday reset"
        data-testid="life-reset-sheet"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) onClose();
        }}
      >
        {saved && written ? (
          <div className="life-reset-summary" data-testid="life-reset-summary">
            <header className="life-reset-top">
              <span className="t-eyebrow">Sunday reset</span>
              <span className="life-reset-topright">
                <button type="button" className="life-reset-close" aria-label="Close the reset" onClick={onClose}>
                  <Icon name="close" size={14} />
                </button>
              </span>
            </header>
            <h2 className="life-reset-q" data-testid="life-reset-note-title">
              {saved.note.title}
            </h2>
            <p className="life-reset-hint">Written into the stream.</p>
            <ul className="life-reset-answers">
              {RESET_STEPS.filter((s) => written[s.key].trim().length > 0).map((s) => (
                <li key={s.key} className="life-reset-answer">
                  <span className="life-reset-answer-q">{s.question}</span>
                  <span className="life-reset-answer-text">{written[s.key].trim()}</span>
                </li>
              ))}
            </ul>
            <footer className="life-reset-foot">
              <button type="button" className="life-reset-skip" onClick={onClose} data-testid="life-reset-done">
                Done
              </button>
              <Button
                variant="primary"
                size="sm"
                iconRight="arrowRight"
                data-testid="life-reset-open-note"
                onClick={() => {
                  app.openNote(saved.note.id, saved.note.title);
                  onClose();
                }}
              >
                Open the note
              </Button>
            </footer>
          </div>
        ) : (
          <>
            <header className="life-reset-top">
              <span className="t-eyebrow">Sunday reset</span>
              <span className="life-reset-topright">
                <span className="life-reset-count">{step + 1} of {RESET_STEPS.length}</span>
                <button
                  type="button"
                  className="life-reset-close"
                  aria-label="Close the reset"
                  data-testid="life-reset-close"
                  onClick={onClose}
                >
                  <Icon name="close" size={14} />
                </button>
              </span>
            </header>
            <h2 className="life-reset-q">{current.question}</h2>
            <p className="life-reset-hint">{current.hint}</p>
            <textarea
              key={current.key}
              className="life-reset-input"
              autoFocus
              aria-label={current.question}
              data-testid="life-reset-input"
              placeholder={current.placeholder}
              value={answers[current.key]}
              onChange={(e) => setAnswers((a) => ({ ...a, [current.key]: e.target.value }))}
            />
            {error && (
              <p className="life-error" role="alert">
                {error}
              </p>
            )}
            <footer className="life-reset-foot">
              <button
                type="button"
                className="life-reset-skip"
                data-testid="life-reset-skip"
                disabled={busy}
                onClick={() => void advance({ ...answers, [current.key]: "" })}
              >
                Skip
              </button>
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                data-testid="life-reset-next"
                onClick={() => void advance(answers)}
              >
                {isLast ? "Finish" : "Next"}
              </Button>
            </footer>
            <p className="life-reset-quiet">No timer, no score, no streak — miss a week and nothing breaks.</p>
          </>
        )}
      </div>
    </div>
  );
}

// ----- W113: the vision board -----------------------------------------------

function VisionCardView({
  card,
  photoUrl,
  onNextStep,
  onPhoto,
  onRemove,
}: {
  card: VisionCard;
  photoUrl: string | null;
  onNextStep: (next: string | null) => void;
  onPhoto: (dataUrl: string) => void;
  onRemove: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(card.next_step ?? "");
  const [error, setError] = useState<string | null>(null);

  const commit = () => {
    setEditing(false);
    const v = draft.trim();
    if ((v || null) !== (card.next_step || null)) onNextStep(v || null);
  };

  const pick = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") onPhoto(reader.result);
      else setError("That photo could not be read — try again.");
    };
    reader.onerror = () => setError("That photo could not be read — try again.");
    reader.readAsDataURL(file);
  };

  return (
    <article className="life-vision-card" data-testid={`vision-card-${card.id}`}>
      <div className="life-vision-photo">
        {photoUrl ? (
          <img src={photoUrl} alt="" data-testid={`vision-photo-${card.id}`} />
        ) : (
          <span className="life-vision-placeholder" aria-hidden="true">
            <Icon name="sprout" size={22} />
          </span>
        )}
        <button
          type="button"
          className="life-vision-photobtn"
          data-testid={`vision-photo-btn-${card.id}`}
          onClick={() => fileRef.current?.click()}
        >
          {photoUrl ? "Change photo" : "Add photo"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="life-vision-file"
          tabIndex={-1}
          aria-label={photoUrl ? `Change the photo for ${card.title}` : `Add a photo for ${card.title}`}
          data-testid={`vision-file-${card.id}`}
          onChange={(e) => {
            pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      <div className="life-vision-body">
        <h3 className="life-vision-title">{card.title}</h3>
        {editing ? (
          <input
            className="life-input life-vision-input"
            autoFocus
            value={draft}
            aria-label={`Next step for ${card.title}`}
            placeholder="The next step"
            data-testid={`vision-next-input-${card.id}`}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") {
                setDraft(card.next_step ?? "");
                setEditing(false);
              }
            }}
          />
        ) : (
          <button
            type="button"
            className={`life-vision-next${card.next_step ? "" : " unset"}`}
            data-testid={`vision-next-${card.id}`}
            onClick={() => {
              setDraft(card.next_step ?? "");
              setEditing(true);
            }}
          >
            {card.next_step ? (
              <>
                <Icon name="arrowRight" size={12} />
                {card.next_step}
              </>
            ) : (
              "Set a next step"
            )}
          </button>
        )}
        {error && (
          <p className="life-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <button
        type="button"
        className="life-vision-remove"
        aria-label={`Remove ${card.title}`}
        data-testid={`vision-remove-${card.id}`}
        onClick={onRemove}
      >
        <Icon name="close" size={12} />
      </button>
    </article>
  );
}

// ----- the surface ----------------------------------------------------------

export function Life() {
  const app = useApp();
  const w12 = useW12Optional();
  const [state, setState] = useState<LifeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [todoText, setTodoText] = useState("");
  const [goalTitle, setGoalTitle] = useState("");
  const [goalNext, setGoalNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [vision, setVision] = useState<VisionState | null>(null);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [addingCard, setAddingCard] = useState(false);
  const [cardTitle, setCardTitle] = useState("");
  const [cardNext, setCardNext] = useState("");

  useEffect(() => {
    let alive = true;
    app.backend
      .lifeState()
      .then((s) => {
        if (alive) setState(s);
      })
      .catch((e) => {
        if (alive) setError(errText(e));
      });
    return () => {
      alive = false;
    };
  }, [app.backend]);

  useEffect(() => {
    let alive = true;
    app.backend
      .visionState()
      .then((v) => {
        if (alive) setVision(v);
      })
      .catch(() => {
        /* a missing board reads as an empty one */
      });
    return () => {
      alive = false;
    };
  }, [app.backend]);

  // Pull each card's photo back out of the vault once — keyed by the photo's
  // own file name so a replaced photo is fetched again.
  useEffect(() => {
    if (!vision) return;
    let alive = true;
    for (const c of vision.cards) {
      const name = c.photo;
      if (!name || photos[name]) continue;
      app.backend
        .visionPhoto(c.id)
        .then((url) => {
          if (alive && url) setPhotos((p) => ({ ...p, [name]: url }));
        })
        .catch(() => {
          /* a missing photo shows the placeholder tile */
        });
    }
    return () => {
      alive = false;
    };
  }, [app.backend, vision, photos]);

  const now = new Date();
  const todayIso = isoDay(now);

  const run = useCallback(
    async (fn: () => Promise<LifeState>) => {
      try {
        setState(await fn());
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  const addTodo = useCallback(async () => {
    const text = todoText.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const next = await app.backend.lifeTodoAdd(text);
      setState(next);
      setTodoText("");
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  }, [app, busy, todoText]);

  const addGoal = useCallback(async () => {
    const title = goalTitle.trim();
    if (!title || busy) return;
    setBusy(true);
    try {
      const next = await app.backend.lifeGoalAdd(title, goalNext.trim() || null);
      setState(next);
      setGoalTitle("");
      setGoalNext("");
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  }, [app, busy, goalNext, goalTitle]);

  const onResetSaved = useCallback(
    (saved: LifeResetSaved) => {
      setState(saved.state);
      void app.refreshHome().catch(() => {});
    },
    [app],
  );

  const addCard = useCallback(async () => {
    const title = cardTitle.trim();
    if (!title || busy) return;
    setBusy(true);
    try {
      setVision(await app.backend.visionAdd(title, cardNext.trim() || null));
      setCardTitle("");
      setCardNext("");
      setAddingCard(false);
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  }, [app, busy, cardNext, cardTitle]);

  const updateCard = useCallback(
    async (card: VisionCard, nextStep: string | null) => {
      try {
        setVision(await app.backend.visionUpdate(card.id, card.title, nextStep));
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  const removeCard = useCallback(
    async (card: VisionCard) => {
      try {
        setVision(await app.backend.visionRemove(card.id));
        setPhotos((p) => {
          const rest = { ...p };
          if (card.photo) delete rest[card.photo];
          return rest;
        });
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  const setCardPhoto = useCallback(
    async (card: VisionCard, dataUrl: string) => {
      try {
        const next = await app.backend.visionSetPhoto(card.id, dataUrl);
        setVision(next);
        const name = next.cards.find((c) => c.id === card.id)?.photo;
        if (name) {
          const url = await app.backend.visionPhoto(card.id);
          if (url) setPhotos((p) => ({ ...p, [name]: url }));
        }
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  const head = (
    <PageHead
      eyebrow={<span className="t-eyebrow">Life</span>}
      title="Life"
      sub="One line in — it files itself. Calendar, todos, money, water, pages, goals."
      actions={
        w12 ? (
          <Button variant="ghost" size="sm" icon="settings" onClick={() => w12.openSettings("modules")}>
            Modules
          </Button>
        ) : undefined
      }
    />
  );

  if (error) {
    return (
      <div className="life-screen" data-testid="life-surface">
        <div className="life-wrap">
          {head}
          <p className="life-error" role="alert">
            {error}
          </p>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="life-screen" data-testid="life-surface" aria-busy="true">
        <div className="life-wrap">
          {head}
          <div className="life-skel" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="life-skel-row" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  const eventsToday = state.events
    .filter((e) => e.date === todayIso)
    .sort((a, b) => (a.time ?? "99:99").localeCompare(b.time ?? "99:99"));
  const todosDue = state.todos.filter((t) => !t.done && t.due != null && t.due <= todayIso);
  const waterToday = countOn(state.water, todayIso);
  const pagesToday = countOn(state.pages, todayIso);

  const days = weekDays(now);
  const todos = [...state.todos].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return a.created_at - b.created_at;
  });
  const money = [...state.money].sort((a, b) => (a.date === b.date ? b.created_at - a.created_at : b.date.localeCompare(a.date)));
  const spent = spentThisWeek(state.money, now);
  const lastReview: LifeReviewRecord | null = state.reviews.length > 0 ? state.reviews[state.reviews.length - 1] : null;
  const visionCards = vision?.cards ?? [];

  return (
    <div className="life-screen" data-testid="life-surface">
      <div className="life-wrap">
        {head}
        <CaptureLine onFiled={(s) => setState(s)} />

        <section className="life-reset" aria-label="Sunday reset" data-testid="life-reset">
          <div className="life-reset-row">
            <div className="life-reset-copy">
              <span className="t-eyebrow">Sunday reset</span>
              <p className="life-reset-line">Ten quiet minutes: what went well, what can wait, what's next.</p>
            </div>
            <Button variant="secondary" size="sm" data-testid="life-reset-start" onClick={() => setResetOpen(true)}>
              Start the reset
            </Button>
          </div>
          <div className="life-reset-meta">
            {lastReview ? (
              <button
                type="button"
                className="life-reset-last"
                data-testid="life-reset-last"
                onClick={() => app.openNote(lastReview.note_id, lastReview.title)}
              >
                <Icon name="arrowRight" size={12} />
                Last — {lastReview.title}
              </button>
            ) : (
              <span className="life-reset-nostreak">No streak to keep — miss a week and nothing breaks.</span>
            )}
          </div>
        </section>

        <section className="life-today" aria-label="Today">
          <div className="life-sec-head">
            <span className="t-eyebrow">Today</span>
            <span className="life-sec-meta">{fmtLongDay(now)}</span>
          </div>
          <div className="life-today-body">
            <div className="life-today-list">
              {eventsToday.length === 0 && todosDue.length === 0 ? (
                <p className="life-quiet">Nothing due today.</p>
              ) : (
                <>
                  {eventsToday.map((e) => (
                    <div key={e.id} className="life-event-row">
                      <span className="life-event-time">{e.time ?? "All day"}</span>
                      <span className="life-event-title">{e.title}</span>
                    </div>
                  ))}
                  {todosDue.map((t) => (
                    <TodoRow key={t.id} todo={t} onToggle={(todo) => void run(() => app.backend.lifeTodoSet(todo.id, !todo.done))} now={now} />
                  ))}
                </>
              )}
            </div>
            <div className="life-counters">
              <Counter
                label="Water"
                unit="glasses"
                value={waterToday}
                onDelta={(d) => void run(() => app.backend.lifeCountAdd("water", d, todayIso))}
              />
              <Counter
                label="Pages"
                unit="pages"
                value={pagesToday}
                onDelta={(d) => void run(() => app.backend.lifeCountAdd("pages", d, todayIso))}
              />
            </div>
          </div>
        </section>

        <div className="life-grid">
          <div className="life-col">
            <section className="life-sec" aria-label="This week">
              <div className="life-sec-head">
                <span className="t-eyebrow">This week</span>
              </div>
              <ul className="life-week">
                {days.map((iso) => {
                  const evs = state.events.filter((e) => e.date === iso);
                  return (
                    <li key={iso} className={`life-day${iso === todayIso ? " today" : ""}`}>
                      <span className="life-day-name">{fmtDay(iso, now)}</span>
                      <span className="life-day-events">
                        {evs.length === 0 ? (
                          <span className="life-day-empty">—</span>
                        ) : (
                          evs.map((e) => (
                            <span key={e.id} className="life-day-event">
                              {e.time && <b>{e.time}</b>}
                              {e.title}
                            </span>
                          ))
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="life-sec" aria-label="Todos">
              <div className="life-sec-head">
                <span className="t-eyebrow">Todos</span>
                <span className="life-sec-meta">
                  {state.todos.filter((t) => !t.done).length} open
                </span>
              </div>
              <form
                className="life-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addTodo();
                }}
              >
                <input
                  className="life-input"
                  type="text"
                  value={todoText}
                  data-testid="life-todo-input"
                  aria-label="Add a todo"
                  placeholder="Add a todo — renew passport"
                  onChange={(e) => setTodoText(e.target.value)}
                />
              </form>
              {todos.length === 0 ? (
                <p className="life-quiet">Nothing on the list yet.</p>
              ) : (
                <ul className="life-todos" data-testid="life-todos">
                  {todos.map((t) => (
                    <TodoRow
                      key={t.id}
                      todo={t}
                      now={now}
                      onToggle={(todo) => void run(() => app.backend.lifeTodoSet(todo.id, !todo.done))}
                    />
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="life-col">
            <section className="life-sec" aria-label="Money">
              <div className="life-sec-head">
                <span className="t-eyebrow">Money</span>
                <span className="life-sec-meta">this week</span>
              </div>
              <div className="life-money-total" data-testid="life-money-total">
                <b>{fmtMoney(spent)}</b>
                <span>spent this week</span>
              </div>
              {money.length === 0 ? (
                <p className="life-quiet">Nothing logged yet.</p>
              ) : (
                <ul className="life-money" data-testid="life-money">
                  {money.map((m) => (
                    <li key={m.id} className="life-money-row">
                      <span className="life-money-label">{m.label}</span>
                      <span className="life-money-date">{fmtDay(m.date, now)}</span>
                      <span className="life-money-amount">{fmtMoney(m.amount_cents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="life-sec" aria-label="Goals">
              <div className="life-sec-head">
                <span className="t-eyebrow">Goals</span>
              </div>
              {state.goals.length === 0 ? (
                <p className="life-quiet">No goals yet — write one and its next step.</p>
              ) : (
                <ul className="life-goals" data-testid="life-goals">
                  {state.goals.map((g) => (
                    <GoalRow
                      key={g.id}
                      title={g.title}
                      nextStep={g.next_step ?? null}
                      onNext={(v) => void run(() => app.backend.lifeGoalNext(g.id, v))}
                    />
                  ))}
                </ul>
              )}
              <form
                className="life-goalform"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addGoal();
                }}
              >
                <input
                  className="life-input"
                  type="text"
                  value={goalTitle}
                  data-testid="life-goal-title"
                  aria-label="A goal"
                  placeholder="A goal — run a 10k"
                  onChange={(e) => setGoalTitle(e.target.value)}
                />
                <input
                  className="life-input"
                  type="text"
                  value={goalNext}
                  data-testid="life-goal-next"
                  aria-label="Its next step"
                  placeholder="Next step — book a track session"
                  onChange={(e) => setGoalNext(e.target.value)}
                />
                <Button type="submit" variant="secondary" size="sm" disabled={busy || !goalTitle.trim()}>
                  Add goal
                </Button>
              </form>
            </section>
          </div>
        </div>

        <section className="life-vision" aria-label="Vision board" data-testid="life-vision">
          <div className="life-sec-head">
            <span className="t-eyebrow">Vision board</span>
            <span className="life-sec-meta">
              {visionCards.length === 0
                ? "what you're working toward"
                : `${visionCards.length} card${visionCards.length === 1 ? "" : "s"}`}
            </span>
          </div>
          <div className="life-vision-grid">
            {visionCards.map((c) => (
              <VisionCardView
                key={c.id}
                card={c}
                photoUrl={c.photo ? photos[c.photo] ?? null : null}
                onNextStep={(v) => void updateCard(c, v)}
                onPhoto={(dataUrl) => void setCardPhoto(c, dataUrl)}
                onRemove={() => void removeCard(c)}
              />
            ))}
            {addingCard ? (
              <form
                className="life-vision-addform"
                data-testid="vision-add-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addCard();
                }}
              >
                <input
                  className="life-input"
                  autoFocus
                  value={cardTitle}
                  aria-label="What do you want?"
                  data-testid="vision-add-title"
                  placeholder="What do you want?"
                  onChange={(e) => setCardTitle(e.target.value)}
                />
                <input
                  className="life-input"
                  value={cardNext}
                  aria-label="Its next step"
                  data-testid="vision-add-next"
                  placeholder="Next step (optional)"
                  onChange={(e) => setCardNext(e.target.value)}
                />
                <div className="life-vision-addactions">
                  <button
                    type="button"
                    className="life-vision-cancel"
                    onClick={() => {
                      setAddingCard(false);
                      setCardTitle("");
                      setCardNext("");
                    }}
                  >
                    Cancel
                  </button>
                  <Button type="submit" variant="primary" size="sm" disabled={busy || !cardTitle.trim()}>
                    Add card
                  </Button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                className="life-vision-add"
                data-testid="vision-add"
                onClick={() => setAddingCard(true)}
              >
                <Icon name="plus" size={16} />
                <span>Add a card</span>
              </button>
            )}
          </div>
        </section>
      </div>

      {resetOpen && <ResetSheet onClose={() => setResetOpen(false)} onSaved={onResetSaved} />}
    </div>
  );
}
