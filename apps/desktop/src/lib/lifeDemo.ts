// W110 — the browser demo vault's Life module. A small fixed week so the Life
// surface can be exercised (and screenshot-tested) without a vault on disk;
// the desktop vault keeps the real `.aswattha/life.json` store.
// W113 — the Sunday reset and the vision board in the same demo vault.

import { addDays, isoDay, reviewTitleFor, startOfDay } from "./life";
import type {
  DayCount,
  Habit,
  LifeCapture,
  LifeDraft,
  LifeGoal,
  LifeResetSaved,
  LifeReviewRecord,
  LifeState,
  LifeTodo,
  MoneyEntry,
  ResetAnswers,
  VisionCard,
  VisionState,
  WeightEntry,
  Workout,
} from "./types";

export interface LifeBackendMethods {
  lifeState(): Promise<LifeState>;
  lifeCapture(draft: LifeDraft): Promise<LifeCapture>;
  lifeTodoAdd(text: string): Promise<LifeState>;
  lifeTodoSet(id: string, done: boolean): Promise<LifeState>;
  lifeGoalAdd(title: string, nextStep?: string | null): Promise<LifeState>;
  lifeGoalNext(id: string, nextStep: string | null): Promise<LifeState>;
  lifeCountAdd(kind: "water" | "pages", delta: number, date?: string | null): Promise<LifeState>;
  lifeResetSave(answers: ResetAnswers): Promise<LifeResetSaved>;
  visionState(): Promise<VisionState>;
  visionAdd(title: string, nextStep?: string | null): Promise<VisionState>;
  visionUpdate(id: string, title: string, nextStep: string | null): Promise<VisionState>;
  visionRemove(id: string): Promise<VisionState>;
  visionSetPhoto(id: string, dataUrl: string): Promise<VisionState>;
  visionPhoto(id: string): Promise<string | null>;
  lifeHabitAdd(name: string, target?: string | null): Promise<LifeState>;
  lifeHabitToggle(id: string, date?: string | null): Promise<LifeState>;
  lifeWorkoutAdd(name: string, minutes: number, note?: string | null, date?: string | null): Promise<LifeState>;
  lifeWeightAdd(kg: number, date?: string | null): Promise<LifeState>;
}

function demoState(now: Date = new Date()): LifeState {
  const today = isoDay(now);
  const tomorrow = isoDay(addDays(now, 1));
  const plus2 = isoDay(addDays(now, 2));
  const yesterday = isoDay(addDays(now, -1));
  const events = [
    { id: "evt_demo1", title: "Dentist", date: today, time: "15:00", created_at: 1 },
    { id: "evt_demo2", title: "Gym", date: tomorrow, time: "07:00", created_at: 2 },
    { id: "evt_demo3", title: "Call Sam", date: plus2, time: "11:30", created_at: 3 },
  ];
  const todos: LifeTodo[] = [
    { id: "td_demo1", text: "Renew passport", done: false, due: today, created_at: 1, done_at: null },
    { id: "td_demo2", text: "Send the form back to the council", done: false, due: null, created_at: 2, done_at: null },
    { id: "td_demo3", text: "Book train tickets", done: true, due: null, created_at: 3, done_at: 4 },
  ];
  const money: MoneyEntry[] = [
    { id: "mny_demo1", label: "Groceries", amount_cents: 4200, date: today, created_at: 2 },
    { id: "mny_demo2", label: "Coffee", amount_cents: 380, date: today, created_at: 1 },
    { id: "mny_demo3", label: "Train tickets", amount_cents: 1850, date: yesterday, created_at: 3 },
  ];
  const water: DayCount[] = [{ date: today, count: 2 }];
  const pages: DayCount[] = [{ date: today, count: 10 }];
  const goals: LifeGoal[] = [
    { id: "gol_demo1", title: "Run a 10k", next_step: "Book a track session", created_at: 1 },
    { id: "gol_demo2", title: "Read 24 books this year", next_step: "Finish the one on the desk", created_at: 2 },
  ];
  const reviews: LifeReviewRecord[] = [
    { note_id: "n_weekly_demo", title: "Weekly review — 27 Dec", date: isoDay(addDays(now, -6)), saved_at: 1 },
  ];
  const ago = (n: number) => isoDay(addDays(now, -n));
  // Read was shown 15 of the last 16 days (one quiet miss, covered by a saved day).
  const readDays: string[] = [today];
  for (let i = 1; i <= 15; i++) if (i !== 4) readDays.push(ago(i));
  const read: Habit = { id: "hbt_demo1", name: "Read", target: "20min", days: readDays, created_at: 1 };
  const walk: Habit = { id: "hbt_demo2", name: "Walk", target: "20min", days: [today, ago(1), ago(2)], created_at: 2 };
  const habits: Habit[] = [read, walk];
  const workouts: Workout[] = [
    { id: "wkt_demo1", name: "Gym", minutes: 45, note: "legs", date: today, created_at: 3 },
    { id: "wkt_demo2", name: "Run", minutes: 30, note: null, date: ago(1), created_at: 2 },
    { id: "wkt_demo3", name: "Gym", minutes: 40, note: null, date: ago(3), created_at: 1 },
  ];
  const weights: WeightEntry[] = [
    { id: "wgt_demo1", date: ago(8), kg: 72.9, created_at: 1 },
    { id: "wgt_demo2", date: ago(1), kg: 72.4, created_at: 2 },
  ];
  return { schema: 1, events, todos, money, water, pages, goals, reviews, habits, workouts, weights };
}

function demoVision(): VisionCard[] {
  return [
    { id: "vis_demo1", title: "A quiet room to write in", next_step: "Clear the desk on Friday", photo: null, created_at: 1 },
    { id: "vis_demo2", title: "Finish the first essay", next_step: "One page before Thursday", photo: null, created_at: 2 },
  ];
}

function clone<T>(s: T): T {
  return JSON.parse(JSON.stringify(s)) as T;
}

function dayCount(list: DayCount[], date: string, delta: number): DayCount[] {
  const hit = list.find((d) => d.date === date);
  if (hit) return list.map((d) => (d.date === date ? { ...d, count: Math.max(0, d.count + delta) } : d));
  return [...list, { date, count: Math.max(0, delta) }];
}

export function createDemoLife(): LifeBackendMethods {
  let state = demoState();
  let vision: VisionCard[] = demoVision();
  const photos = new Map<string, string>();
  const today = () => isoDay(startOfDay(new Date()));
  const visionState = (): VisionState => ({ schema: 1, cards: clone(vision) });
  return {
    async lifeState() {
      return clone(state);
    },
    async lifeCapture(draft: LifeDraft): Promise<LifeCapture> {
      const date = draft.date || today();
      switch (draft.kind) {
        case "event":
          state.events.push({ id: `evt_demo${state.events.length + 1}`, title: draft.title, date, time: draft.time ?? null, created_at: Date.now() });
          break;
        case "todo":
          state.todos.push({ id: `td_demo${state.todos.length + 1}`, text: draft.title, done: false, due: draft.date ?? null, created_at: Date.now(), done_at: null });
          break;
        case "money":
          state.money.push({ id: `mny_demo${state.money.length + 1}`, label: draft.title || "Spent", amount_cents: draft.amount_cents ?? 0, date, created_at: Date.now() });
          break;
        case "water":
          state.water = dayCount(state.water, date, draft.count ?? 1);
          break;
        case "pages":
          state.pages = dayCount(state.pages, date, draft.count ?? 1);
          break;
        case "goal":
          state.goals.push({ id: `gol_demo${state.goals.length + 1}`, title: draft.title, next_step: null, created_at: Date.now() });
          break;
        case "workout":
          state.workouts.push({
            id: `wkt_demo${state.workouts.length + 1}`,
            name: draft.title || "Workout",
            minutes: draft.minutes ?? 0,
            note: draft.note ?? null,
            date,
            created_at: Date.now(),
          });
          break;
        case "habit": {
          const existing = state.habits.find((h) => h.name.toLowerCase() === draft.title.toLowerCase());
          if (existing) {
            if (!existing.target && draft.note) existing.target = draft.note;
            if (!existing.days.includes(date)) existing.days = [...existing.days, date].sort();
          } else {
            state.habits.push({
              id: `hbt_demo${state.habits.length + 1}`,
              name: draft.title,
              target: draft.note ?? null,
              days: [date],
              created_at: Date.now(),
            });
          }
          break;
        }
      }
      return { state: clone(state), id: date };
    },
    async lifeTodoAdd(text: string) {
      state.todos.push({ id: `td_demo${state.todos.length + 1}`, text: text.trim(), done: false, due: null, created_at: Date.now(), done_at: null });
      return clone(state);
    },
    async lifeTodoSet(id: string, done: boolean) {
      state.todos = state.todos.map((t) => (t.id === id ? { ...t, done, done_at: done ? Date.now() : null } : t));
      return clone(state);
    },
    async lifeGoalAdd(title: string, nextStep?: string | null) {
      state.goals.push({ id: `gol_demo${state.goals.length + 1}`, title: title.trim(), next_step: nextStep?.trim() || null, created_at: Date.now() });
      return clone(state);
    },
    async lifeGoalNext(id: string, nextStep: string | null) {
      state.goals = state.goals.map((g) => (g.id === id ? { ...g, next_step: nextStep?.trim() || null } : g));
      return clone(state);
    },
    async lifeCountAdd(kind: "water" | "pages", delta: number, date?: string | null) {
      const day = date || today();
      state = {
        ...state,
        water: kind === "water" ? dayCount(state.water, day, delta) : state.water,
        pages: kind === "pages" ? dayCount(state.pages, day, delta) : state.pages,
      };
      return clone(state);
    },
    async lifeHabitAdd(name: string, target?: string | null) {
      const trimmed = name.trim();
      if (trimmed && !state.habits.some((h) => h.name.toLowerCase() === trimmed.toLowerCase())) {
        state.habits.push({
          id: `hbt_demo${state.habits.length + 1}`,
          name: trimmed,
          target: target?.trim() || null,
          days: [],
          created_at: Date.now(),
        });
      }
      return clone(state);
    },
    async lifeHabitToggle(id: string, date?: string | null) {
      const day = date || today();
      state.habits = state.habits.map((h) => {
        if (h.id !== id) return h;
        const has = h.days.includes(day);
        return { ...h, days: has ? h.days.filter((d) => d !== day) : [...h.days, day].sort() };
      });
      return clone(state);
    },
    async lifeWorkoutAdd(name: string, minutes: number, note?: string | null, date?: string | null) {
      state.workouts.push({
        id: `wkt_demo${state.workouts.length + 1}`,
        name: name.trim() || "Workout",
        minutes,
        note: note?.trim() || null,
        date: date || today(),
        created_at: Date.now(),
      });
      return clone(state);
    },
    async lifeWeightAdd(kg: number, date?: string | null) {
      const day = date || today();
      state.weights = [...state.weights.filter((w) => w.date !== day), { id: `wgt_demo${state.weights.length + 1}`, date: day, kg: Math.round(kg * 10) / 10, created_at: Date.now() }].sort((a, b) => a.date.localeCompare(b.date));
      return clone(state);
    },
    async lifeResetSave(answers: ResetAnswers): Promise<LifeResetSaved> {
      const blocks: string[] = [];
      const went = answers.went_well.trim();
      const wait = answers.can_wait.trim();
      const next = answers.next.trim();
      if (went) blocks.push(`What went well: ${went}`);
      if (wait) blocks.push(`What can wait: ${wait}`);
      if (next) blocks.push(`What's next: ${next}`);
      if (blocks.length === 0) throw new Error("Nothing to write yet — a line in any step is enough.");
      const now = new Date();
      const title = reviewTitleFor(now);
      const id = `n_weekly_${Date.now().toString(36)}`;
      const iso = now.toISOString();
      const note = {
        id,
        path: `notes/weekly-review-${isoDay(now)}.md`,
        title,
        note_type: "permanent",
        tags: ["review"],
        aliases: [],
        created: iso,
        updated: iso,
        updated_ms: now.getTime(),
        block_count: blocks.length,
      };
      state.reviews.push({ note_id: id, title, date: isoDay(now), saved_at: now.getTime() });
      return { note, state: clone(state) };
    },
    async visionState() {
      return visionState();
    },
    async visionAdd(title: string, nextStep?: string | null) {
      if (!title.trim()) throw new Error("A card needs a few words — what do you want?");
      vision.push({
        id: `vis_demo${vision.length + 1}_${Date.now().toString(36)}`,
        title: title.trim(),
        next_step: nextStep?.trim() || null,
        photo: null,
        created_at: Date.now(),
      });
      return visionState();
    },
    async visionUpdate(id: string, title: string, nextStep: string | null) {
      if (!title.trim()) throw new Error("A card needs a few words — what do you want?");
      vision = vision.map((c) => (c.id === id ? { ...c, title: title.trim(), next_step: nextStep?.trim() || null } : c));
      return visionState();
    },
    async visionRemove(id: string) {
      vision = vision.filter((c) => c.id !== id);
      photos.delete(id);
      return visionState();
    },
    async visionSetPhoto(id: string, dataUrl: string) {
      if (!/^data:image\/(png|jpe?g|webp|gif);base64,/.test(dataUrl)) {
        throw new Error("That file is not a photo we can read — jpeg, png, webp or gif.");
      }
      photos.set(id, dataUrl);
      vision = vision.map((c) => (c.id === id ? { ...c, photo: `${id}.png` } : c));
      return visionState();
    },
    async visionPhoto(id: string) {
      return photos.get(id) ?? null;
    },
  };
}

export function emptyLifeBackend(): LifeBackendMethods {
  const fail = (): never => {
    throw new Error("The Life module is not available in the synthetic vault.");
  };
  let state: LifeState = { schema: 1, events: [], todos: [], money: [], water: [], pages: [], goals: [], reviews: [], habits: [], workouts: [], weights: [] };
  return {
    lifeState: async () => clone(state),
    lifeCapture: async () => fail(),
    lifeTodoAdd: async () => fail(),
    lifeTodoSet: async () => fail(),
    lifeGoalAdd: async () => fail(),
    lifeGoalNext: async () => fail(),
    lifeCountAdd: async (_kind, _delta, _date) => fail(),
    lifeResetSave: async () => fail(),
    visionState: async () => ({ schema: 1, cards: [] }),
    visionAdd: async () => fail(),
    visionUpdate: async () => fail(),
    visionRemove: async () => fail(),
    visionSetPhoto: async () => fail(),
    visionPhoto: async () => null,
    lifeHabitAdd: async () => fail(),
    lifeHabitToggle: async () => fail(),
    lifeWorkoutAdd: async () => fail(),
    lifeWeightAdd: async () => fail(),
  };
}
