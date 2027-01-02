// W110 — Life: the capture line's deterministic local parser. Plain rules,
// no AI: what you typed is read into a kind (event / todo / money / water /
// pages / goal), a title, a date, a time, an amount or a count. The same
// draft the preview shows is the draft the store files.

import type { Habit, LifeDraft, LifeKind, LifeState, MoneyEntry, Workout } from "./types";

const DAY = 86_400_000;

export const LIFE_KINDS: LifeKind[] = ["event", "todo", "money", "water", "pages", "goal", "workout", "habit"];

export const LIFE_KIND_LABEL: Record<LifeKind, string> = {
  event: "Calendar",
  todo: "Todo",
  money: "Money",
  water: "Water",
  pages: "Pages",
  goal: "Goal",
  workout: "Workout",
  habit: "Habit",
};

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Local YYYY-MM-DD. */
export function isoDay(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

const WEEKDAY_ALIAS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3, weds: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

function cleanWord(w: string): string {
  return w.replace(/^[^a-z0-9$£€]+|[^a-z0-9$£€]+$/gi, "").toLowerCase();
}

function capFirst(s: string): string {
  const t = s.trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

/** Pull a day word ("friday", "tomorrow", "next monday") out of the words. */
function takeDay(words: string[], now: Date): { date: string | null; rest: string[] } {
  const rest: string[] = [];
  let date: string | null = null;
  const today = startOfDay(now);
  for (let i = 0; i < words.length; i++) {
    const w = cleanWord(words[i]);
    const next = i + 1 < words.length ? cleanWord(words[i + 1]) : "";
    if (date === null && w === "today") {
      date = isoDay(today);
      continue;
    }
    if (date === null && w === "tonight") {
      date = isoDay(today);
      continue;
    }
    if (date === null && (w === "tomorrow" || w === "tmrw")) {
      date = isoDay(addDays(today, 1));
      continue;
    }
    if (date === null && w === "next" && next in WEEKDAY_ALIAS) {
      const target = WEEKDAY_ALIAS[next];
      let ahead = (target - today.getDay() + 7) % 7;
      if (ahead === 0) ahead = 7;
      date = isoDay(addDays(today, ahead));
      i++;
      continue;
    }
    if (date === null && w in WEEKDAY_ALIAS) {
      const target = WEEKDAY_ALIAS[w];
      const ahead = (target - today.getDay() + 7) % 7;
      date = isoDay(addDays(today, ahead));
      continue;
    }
    rest.push(words[i]);
  }
  return { date, rest };
}

const TIME_AMPM = /^(\d{1,2})(?::(\d{2}))?(am|pm)$/i;
const TIME_24 = /^(\d{1,2}):(\d{2})$/;

/** Pull a time ("3pm", "7:30am", "15:00") out of the words as HH:MM. */
function takeTime(words: string[]): { time: string | null; rest: string[] } {
  const rest: string[] = [];
  let time: string | null = null;
  for (const w of words) {
    const bare = cleanWord(w);
    if (time === null) {
      const m = TIME_AMPM.exec(bare);
      if (m) {
        let h = parseInt(m[1], 10);
        const mm = m[2] ? parseInt(m[2], 10) : 0;
        const pm = m[3].toLowerCase() === "pm";
        if (pm && h < 12) h += 12;
        if (!pm && h === 12) h = 0;
        time = `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
        continue;
      }
      const m24 = TIME_24.exec(bare);
      if (m24) {
        const h = parseInt(m24[1], 10);
        const mm = parseInt(m24[2], 10);
        if (h < 24 && mm < 60) {
          time = `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
          continue;
        }
      }
    }
    rest.push(w);
  }
  // a leading "at" belongs to the time it introduced
  if (time !== null) {
    const first = rest.findIndex((w) => cleanWord(w) !== "");
    if (first >= 0 && cleanWord(rest[first]) === "at") rest.splice(first, 1);
  }
  return { time, rest };
}

function firstNumber(words: string[]): number | null {
  for (const w of words) {
    const m = /\b(\d+)\b/.exec(w);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

/** "read 20min" → name "read", target "20min". A target is the soft daily line. */
const TARGET_TOKEN = /^(\d+(?:\.\d+)?\s*(?:min|mins|minutes|h|hr|hrs|hours?|glasses?|pages?|times|steps?|km|reps?|sets?))$/i;

function splitTarget(body: string): { name: string; target: string | null } {
  const words = body.trim().split(/\s+/);
  if (words.length >= 2) {
    const last = words[words.length - 1];
    const prev = words[words.length - 2];
    // "20 min" is one token, split across two words
    const joined = /^\d+$/.test(prev) && /^(min|mins|minutes|h|hr|hrs|hours?|glasses?|pages?|times|steps?|km|reps?|sets?)$/i.test(last)
      ? `${prev}${last}`
      : last;
    if (TARGET_TOKEN.test(joined)) {
      const name = joined === last ? words.slice(0, -1).join(" ") : words.slice(0, -2).join(" ");
      if (name) return { name, target: joined.replace(/\s+/g, " ") };
    }
  }
  return { name: body.trim(), target: null };
}

const MINUTES_TOKEN = /\b(\d+)\s*(?:min|mins|minutes)\b/i;

function minutesOf(line: string): number | null {
  const m = MINUTES_TOKEN.exec(line);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n > 0 ? n : null;
}

const MONEY_BEFORE = /([$£€])\s?(\d+(?:[.,]\d{1,2})?)/;
const MONEY_AFTER = /(\d+(?:[.,]\d{1,2})?)\s?([$£€])/;

function moneyOf(line: string): { cents: number; rest: string } | null {
  let m = MONEY_BEFORE.exec(line);
  let amount = "";
  let at = -1;
  let len = 0;
  if (m) {
    amount = m[2];
    at = m.index;
    len = m[0].length;
  } else {
    m = MONEY_AFTER.exec(line);
    if (!m) return null;
    amount = m[1];
    at = m.index;
    len = m[0].length;
  }
  const value = parseFloat(amount.replace(",", "."));
  if (!Number.isFinite(value) || value <= 0) return null;
  const rest = (line.slice(0, at) + " " + line.slice(at + len)).replace(/\s+/g, " ").trim();
  return { cents: Math.round(value * 100), rest };
}

function cleanMoneyLabel(s: string): string {
  let t = s.replace(/\s+/g, " ").trim();
  t = t.replace(/^(i\s+)?(spent|paid|bought|cost)\b\s*/i, "");
  t = t.replace(/^(on|for)\b\s*/i, "");
  t = t.replace(/\s+(on|for)$/i, "");
  return t.trim();
}

/**
 * Read one capture line. Returns the draft to file, or null when the line is
 * empty. Deterministic: the same line and the same day give the same draft.
 */
export function parseCapture(raw: string, now: Date = new Date()): LifeDraft | null {
  const line = raw.trim().replace(/\s+/g, " ");
  if (!line) return null;
  const lower = line.toLowerCase();

  // 1. An explicit word at the front decides the list.
  const pref = /^(todo|task|to-do|goal)\s*:\s*(.+)$/i.exec(line);
  if (pref) {
    const kind: LifeKind = pref[1].toLowerCase() === "goal" ? "goal" : "todo";
    const body = pref[2].trim();
    if (kind === "goal") {
      return { kind, title: capFirst(body), date: null, time: null, amount_cents: null, count: null };
    }
    const { date, rest } = takeDay(body.split(" "), now);
    return { kind, title: capFirst(rest.join(" ")), date, time: null, amount_cents: null, count: null };
  }

  // 1b. A habit line — "habit: read 20min" marks today's habit.
  const habitLine = /^habit\s*:\s*(.+)$/i.exec(line);
  if (habitLine) {
    const { name, target } = splitTarget(habitLine[1]);
    return {
      kind: "habit",
      title: capFirst(name),
      date: isoDay(now),
      time: null,
      amount_cents: null,
      count: null,
      minutes: null,
      note: target,
    };
  }

  // 2. Money — a currency amount anywhere in the line.
  const money = moneyOf(line);
  if (money) {
    const label = cleanMoneyLabel(money.rest);
    return { kind: "money", title: capFirst(label || "Spent"), date: isoDay(now), time: null, amount_cents: money.cents, count: null };
  }

  // 3. Water and pages — a count of glasses or pages.
  if (/\bwater\b|\bglasses?\b/.test(lower)) {
    const words = line.split(" ");
    const n = firstNumber(words);
    return { kind: "water", title: "Water", date: isoDay(now), time: null, amount_cents: null, count: n ?? 1 };
  }
  if (/\bpages?\b/.test(lower)) {
    const words = line.split(" ");
    const n = firstNumber(words);
    return { kind: "pages", title: "Reading", date: isoDay(now), time: null, amount_cents: null, count: n ?? 1 };
  }

  // 4. A day or a time makes it a calendar entry; "gym 45min" is a workout.
  const words = line.split(" ");
  const { date, rest } = takeDay(words, now);
  const { time, rest: restT } = takeTime(rest);
  const mins = minutesOf(line);
  if (mins !== null && !date && !time) {
    const what = line
      .replace(MINUTES_TOKEN, " ")
      .replace(/\s+/g, " ")
      .trim();
    return {
      kind: "workout",
      title: capFirst(what) || "Workout",
      date: isoDay(now),
      time: null,
      amount_cents: null,
      count: null,
      minutes: mins,
      note: null,
    };
  }
  if (date || time) {
    return {
      kind: "event",
      title: capFirst(restT.join(" ")) || "Event",
      date: date ?? isoDay(now),
      time,
      amount_cents: null,
      count: null,
    };
  }

  // 5. Anything else is a todo.
  return { kind: "todo", title: capFirst(line), date: null, time: null, amount_cents: null, count: null };
}

/** Re-read a parsed draft as another kind — the preview's one-tap fix. */
export function asKind(draft: LifeDraft, kind: LifeKind, line: string, now: Date = new Date()): LifeDraft {
  if (draft.kind === kind) return draft;
  const words = line.trim().replace(/\s+/g, " ").split(" ");
  const base = parseCapture(line, now);
  const title = base?.title || draft.title;
  switch (kind) {
    case "event": {
      const { date, rest } = takeDay(words, now);
      const { time, rest: restT } = takeTime(rest);
      return { ...draft, kind, title: capFirst(restT.join(" ")) || title, date: date ?? draft.date ?? isoDay(now), time };
    }
    case "todo": {
      const { date, rest } = takeDay(words, now);
      const { rest: restT } = takeTime(rest);
      return { ...draft, kind, title: capFirst(restT.join(" ")) || title, date, time: null };
    }
    case "money":
      return { ...draft, kind, amount_cents: draft.amount_cents, date: draft.date ?? isoDay(now) };
    case "water":
      return { ...draft, kind, title: "Water", count: draft.count ?? 1, date: isoDay(now) };
    case "pages":
      return { ...draft, kind, title: "Reading", count: draft.count ?? 1, date: isoDay(now) };
    case "goal":
      return { ...draft, kind, title: title || base?.title || line, date: null, time: null };
    case "workout": {
      const mins = minutesOf(line);
      const what = line
        .replace(MINUTES_TOKEN, " ")
        .replace(/\s+/g, " ")
        .trim();
      return {
        ...draft,
        kind,
        title: capFirst(what) || title,
        date: draft.date ?? isoDay(now),
        time: null,
        minutes: draft.minutes ?? mins ?? 30,
        note: null,
      };
    }
    case "habit": {
      const body = /^habit\s*:\s*(.+)$/i.exec(line)?.[1] ?? line;
      const { name, target } = splitTarget(body);
      return {
        ...draft,
        kind,
        title: capFirst(name) || title,
        date: isoDay(now),
        time: null,
        minutes: null,
        note: draft.note ?? target,
      };
    }
  }
}

// ----- formatting helpers the surface reads --------------------------------

export function fmtMoney(cents: number): string {
  const v = Math.abs(cents) / 100;
  return `$${Number.isInteger(v) ? v.toFixed(0) : v.toFixed(2)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parseIso(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
}

/** "Today", "Tomorrow" or "Fri 2 Jan". */
export function fmtDay(iso: string, now: Date = new Date()): string {
  const d = parseIso(iso);
  if (!d) return iso;
  const today = startOfDay(now);
  const diff = Math.round((d.getTime() - today.getTime()) / DAY);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return `${WEEKDAYS_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** The coming week: seven ISO days starting today. */
export function weekDays(now: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = 0; i < 7; i++) out.push(isoDay(addDays(now, i)));
  return out;
}

/** Monday of the current week, as YYYY-MM-DD. */
export function weekStart(now: Date = new Date()): string {
  const today = startOfDay(now);
  const back = (today.getDay() + 6) % 7;
  return isoDay(addDays(today, -back));
}

/** Total spent from Monday through today (and any later-dated entries this week). */
export function spentThisWeek(money: MoneyEntry[], now: Date = new Date()): number {
  const today = startOfDay(now);
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  const start = isoDay(monday);
  const end = isoDay(addDays(monday, 6));
  let total = 0;
  for (const e of money) if (e.date >= start && e.date <= end) total += e.amount_cents;
  return total;
}

export function countOn(days: { date: string; count: number }[], iso: string): number {
  const d = days.find((x) => x.date === iso);
  return d ? d.count : 0;
}

/** W113 — the weekly close's title, the same name the vault's own reviews carry. */
export function reviewTitleFor(day: Date): string {
  return `Weekly review — ${day.getDate()} ${MONTHS[day.getMonth()]}`;
}

/** W113 — how many of the three reset steps were written, not skipped. */
export function resetAnswered(answers: { went_well: string; can_wait: string; next: string }): number {
  return [answers.went_well, answers.can_wait, answers.next].filter((v) => v.trim().length > 0).length;
}

// ----- W114: habits, the saved-day mechanic, gym ---------------------------

/** The seven days ending today, oldest first. */
export function lastSevenDays(now: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = 6; i >= 0; i--) out.push(isoDay(addDays(now, -i)));
  return out;
}

export interface HabitSaved {
  /** days shown in the row. */
  shown: number;
  /** every seven days shown earns one day off. */
  earned: number;
  /** missed days in the row that a saved day covers — shown as a quiet “off” dot. */
  off: string[];
  /** saved days still in hand. */
  saved: number;
}

/**
 * The saved-day mechanic, exactly as the north star says: every seven days
 * shown earns one day off, so a single miss never turns anything red. Missed
 * days before the habit existed are not misses at all.
 */
export function habitSaved(
  habit: Pick<Habit, "days" | "created_at">,
  row: string[],
  todayIso: string,
): HabitSaved {
  const set = new Set(habit.days);
  const earned = Math.floor(habit.days.length / 7);
  let bank = earned;
  const createdIso = isoDay(new Date(habit.created_at));
  const off: string[] = [];
  for (const iso of row) {
    if (iso >= todayIso) continue;
    if (iso < createdIso) continue;
    if (set.has(iso)) continue;
    if (bank > 0) {
      off.push(iso);
      bank--;
    }
  }
  const shown = row.filter((iso) => set.has(iso)).length;
  return { shown, earned, off, saved: bank };
}

export interface WorkoutBar {
  iso: string;
  /** Mon Tue … */
  label: string;
  minutes: number;
}

/** This week's (Mon–Sun) workout minutes, one bar per day. */
export function weekWorkoutBars(workouts: Workout[], now: Date = new Date()): WorkoutBar[] {
  const monday = weekStart(now);
  const start = parseIso(monday) ?? startOfDay(now);
  const bars: WorkoutBar[] = [];
  for (let i = 0; i < 7; i++) {
    const iso = isoDay(addDays(start, i));
    const label = WEEKDAYS_SHORT[(start.getDay() + i) % 7];
    let minutes = 0;
    for (const w of workouts) if (w.date === iso) minutes += w.minutes;
    bars.push({ iso, label, minutes });
  }
  return bars;
}

export interface TreeBranch {
  key: "calendar" | "todos" | "money" | "water" | "pages" | "habits" | "workouts" | "goals";
  label: string;
  /** This week's simple line of truth — no scores, no red. */
  line: string;
}

/** The Tree of life — each area one branch, each branch one plain line. */
export function treeOfLife(state: LifeState, now: Date = new Date()): TreeBranch[] {
  const todayIso = isoDay(now);
  const todayEvents = state.events.filter((e) => e.date === todayIso).length;
  const week = lastSevenDays(now);
  const weekEvents = state.events.filter((e) => week.includes(e.date)).length;
  const openTodos = state.todos.filter((t) => !t.done).length;
  const doneTodos = state.todos.filter((t) => t.done).length;
  const water = countOn(state.water, todayIso);
  const pages = countOn(state.pages, todayIso);
  const habitsToday = state.habits.filter((h) => h.days.includes(todayIso)).length;
  const weekBars = weekWorkoutBars(state.workouts, now);
  const weekMinutes = weekBars.reduce((n, b) => n + b.minutes, 0);
  const sessions = state.workouts.filter((w) => week.includes(w.date)).length;
  const goalWithStep = state.goals.find((g) => g.next_step && g.next_step.trim());
  return [
    {
      key: "calendar",
      label: "Calendar",
      line:
        todayEvents === 0
          ? weekEvents === 0
            ? "open this week"
            : `${weekEvents} this week, none today`
          : `${todayEvents} today${weekEvents > todayEvents ? ` · ${weekEvents} this week` : ""}`,
    },
    {
      key: "todos",
      label: "Todos",
      line: openTodos === 0 ? (doneTodos ? "all clear" : "nothing on the list") : `${openTodos} open${doneTodos ? ` · ${doneTodos} done` : ""}`,
    },
    { key: "money", label: "Money", line: `${fmtMoney(spentThisWeek(state.money, now))} this week` },
    { key: "water", label: "Water", line: water === 0 ? "none yet today" : `${water} glass${water === 1 ? "" : "es"} today` },
    { key: "pages", label: "Pages", line: pages === 0 ? "none yet today" : `${pages} page${pages === 1 ? "" : "s"} today` },
    {
      key: "habits",
      label: "Habits",
      line:
        state.habits.length === 0
          ? "none yet"
          : `${habitsToday} of ${state.habits.length} shown today`,
    },
    {
      key: "workouts",
      label: "Workouts",
      line: weekMinutes === 0 ? "no minutes yet this week" : `${weekMinutes} min · ${sessions} session${sessions === 1 ? "" : "s"}`,
    },
    {
      key: "goals",
      label: "Goals",
      line:
        state.goals.length === 0
          ? "no goal written yet"
          : goalWithStep
            ? `${state.goals.length} goal${state.goals.length === 1 ? "" : "s"} · next: ${goalWithStep.next_step}`
            : `${state.goals.length} goal${state.goals.length === 1 ? "" : "s"} · no next step yet`,
    },
  ];}
