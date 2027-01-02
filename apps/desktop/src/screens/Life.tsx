// W110 — Life: the rest of a life beside the thinking. One capture line at
// the top ("dentist friday 3pm", "groceries $42", "drank 2 glasses of water")
// is read by the local parser (lib/life.ts) and filed into the right list:
// Today, the coming week, todos, money, water & pages, goals.

import { useCallback, useEffect, useMemo, useState } from "react";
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
  spentThisWeek,
  weekDays,
} from "../lib/life";
import type { LifeDraft, LifeKind, LifeState, LifeTodo } from "../lib/types";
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

  return (
    <div className="life-screen" data-testid="life-surface">
      <div className="life-wrap">
        {head}
        <CaptureLine onFiled={(s) => setState(s)} />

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
      </div>
    </div>
  );
}
