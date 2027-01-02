// W110 — the Life capture line: the deterministic local parser and the small
// formatters the surface reads (week, money, days).

import { describe, expect, it } from "vitest";
import {
  asKind,
  countOn,
  fmtDay,
  fmtMoney,
  habitSaved,
  lastSevenDays,
  parseCapture,
  resetAnswered,
  reviewTitleFor,
  spentThisWeek,
  treeOfLife,
  weekDays,
  weekStart,
  weekWorkoutBars,
} from "../life";
import { createDemoLife } from "../lifeDemo";
import type { LifeState, MoneyEntry } from "../types";

// Saturday 2 January 2027, local.
const NOW = new Date(2027, 0, 2, 10, 0, 0);

describe("the Life capture line parser", () => {
  it("files “dentist friday 3pm” as a calendar event on the coming Friday at 15:00", () => {
    const d = parseCapture("dentist friday 3pm", NOW)!;
    expect(d.kind).toBe("event");
    expect(d.title).toBe("Dentist");
    expect(d.date).toBe("2027-01-08");
    expect(d.time).toBe("15:00");
  });

  it("files “groceries $42” as money on today's date", () => {
    const d = parseCapture("groceries $42", NOW)!;
    expect(d.kind).toBe("money");
    expect(d.title).toBe("Groceries");
    expect(d.amount_cents).toBe(4200);
    expect(d.date).toBe("2027-01-02");
  });

  it("files “drank 2 glasses of water” as a water count of 2", () => {
    const d = parseCapture("drank 2 glasses of water", NOW)!;
    expect(d.kind).toBe("water");
    expect(d.count).toBe(2);
    expect(d.date).toBe("2027-01-02");
  });

  it("files “read 10 pages” as a reading count of 10", () => {
    const d = parseCapture("read 10 pages", NOW)!;
    expect(d.kind).toBe("pages");
    expect(d.count).toBe(10);
    expect(d.date).toBe("2027-01-02");
  });

  it("files “gym tomorrow 7am” as an event tomorrow at 07:00", () => {
    const d = parseCapture("gym tomorrow 7am", NOW)!;
    expect(d.kind).toBe("event");
    expect(d.title).toBe("Gym");
    expect(d.date).toBe("2027-01-03");
    expect(d.time).toBe("07:00");
  });

  it("files “todo: renew passport” as a todo", () => {
    const d = parseCapture("todo: renew passport", NOW)!;
    expect(d.kind).toBe("todo");
    expect(d.title).toBe("Renew passport");
    expect(d.date).toBeNull();
  });

  it("keeps a bare line as a todo", () => {
    const d = parseCapture("call the plumber", NOW)!;
    expect(d.kind).toBe("todo");
    expect(d.title).toBe("Call the plumber");
  });

  it("reads “goal:” as a goal and money with a £ sign", () => {
    expect(parseCapture("goal: run a 10k", NOW)!.kind).toBe("goal");
    const m = parseCapture("spent £3.50 on coffee", NOW)!;
    expect(m.kind).toBe("money");
    expect(m.title).toBe("Coffee");
    expect(m.amount_cents).toBe(350);
  });

  it("leaves an empty line alone", () => {
    expect(parseCapture("   ", NOW)).toBeNull();
  });

  it("a one-tap fix re-reads the line as the other kind", () => {
    const d = parseCapture("dentist friday 3pm", NOW)!;
    const asTodo = asKind(d, "todo", "dentist friday 3pm", NOW);
    expect(asTodo.kind).toBe("todo");
    expect(asTodo.title).toBe("Dentist");
    expect(asTodo.date).toBe("2027-01-08");
    const asEvent = asKind(asTodo, "event", "dentist friday 3pm", NOW);
    expect(asEvent.kind).toBe("event");
    expect(asEvent.time).toBe("15:00");
  });
});

describe("the Life helpers", () => {
  it("formats money compactly", () => {
    expect(fmtMoney(4200)).toBe("$42");
    expect(fmtMoney(350)).toBe("$3.50");
  });

  it("names the days relative to today", () => {
    expect(fmtDay("2027-01-02", NOW)).toBe("Today");
    expect(fmtDay("2027-01-03", NOW)).toBe("Tomorrow");
    expect(fmtDay("2027-01-08", NOW)).toBe("Fri 8 Jan");
  });

  it("lists the coming week from today", () => {
    expect(weekDays(NOW)).toEqual([
      "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08",
    ]);
  });

  it("starts the week on Monday and totals what was spent since", () => {
    expect(weekStart(NOW)).toBe("2026-12-28");
    const entries: MoneyEntry[] = [
      { id: "a", label: "Before the week", amount_cents: 999, date: "2026-12-27", created_at: 1 },
      { id: "b", label: "Groceries", amount_cents: 4200, date: "2027-01-02", created_at: 2 },
      { id: "c", label: "Coffee", amount_cents: 380, date: "2027-01-01", created_at: 3 },
      { id: "d", label: "Next week", amount_cents: 100, date: "2027-01-04", created_at: 4 },
    ];
    expect(spentThisWeek(entries, NOW)).toBe(4200 + 380);
  });

  it("reads a day's count and treats a missing day as zero", () => {
    expect(countOn([{ date: "2027-01-02", count: 2 }], "2027-01-02")).toBe(2);
    expect(countOn([{ date: "2027-01-02", count: 2 }], "2027-01-03")).toBe(0);
  });
});

// W113 — the Sunday reset and the vision board.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("the Sunday reset", () => {
  it("names the review the way the vault's own reviews are named", () => {
    expect(reviewTitleFor(new Date(2026, 11, 29))).toBe("Weekly review — 29 Dec");
    expect(reviewTitleFor(new Date(2027, 0, 2))).toBe("Weekly review — 2 Jan");
  });

  it("counts only the steps that were written, not the skipped ones", () => {
    expect(resetAnswered({ went_well: "", can_wait: "  ", next: "" })).toBe(0);
    expect(resetAnswered({ went_well: "The essay moved.", can_wait: "", next: "One page." })).toBe(2);
  });

  it("writes one review note tagged review and refuses an empty close", async () => {
    const life = createDemoLife();
    await expect(life.lifeResetSave({ went_well: "", can_wait: "", next: "" })).rejects.toThrow();
    const saved = await life.lifeResetSave({
      went_well: "The stream filled out.",
      can_wait: "",
      next: "Draft the vision board.",
    });
    expect(saved.note.title).toBe(reviewTitleFor(new Date()));
    expect(saved.note.tags).toEqual(["review"]);
    expect(saved.note.note_type).toBe("permanent");
    expect(saved.state.reviews[saved.state.reviews.length - 1].note_id).toBe(saved.note.id);
  });
});

describe("the vision board (demo vault)", () => {
  it("adds, edits, photos and removes cards", async () => {
    const life = createDemoLife();
    const start = await life.visionState();
    expect(start.cards.length).toBe(2);
    await expect(life.visionAdd("  ", null)).rejects.toThrow();

    const added = await life.visionAdd("A quiet study", "Clear the desk on Friday");
    const card = added.cards[added.cards.length - 1];
    expect(card.title).toBe("A quiet study");
    expect(card.next_step).toBe("Clear the desk on Friday");
    expect(card.photo).toBeNull();

    const edited = await life.visionUpdate(card.id, card.title, "Clear the desk");
    expect(edited.cards.find((c) => c.id === card.id)!.next_step).toBe("Clear the desk");

    await expect(life.visionSetPhoto(card.id, "not an image")).rejects.toThrow();
    const shot = await life.visionSetPhoto(card.id, PNG);
    expect(shot.cards.find((c) => c.id === card.id)!.photo).toBe(`${card.id}.png`);
    expect(await life.visionPhoto(card.id)).toBe(PNG);

    const removed = await life.visionRemove(card.id);
    expect(removed.cards.some((c) => c.id === card.id)).toBe(false);
    expect(await life.visionPhoto(card.id)).toBeNull();
  });
});

describe("W114 — workouts and habits on the capture line", () => {
  it("files “gym 45min” as a 45-minute workout today", () => {
    const d = parseCapture("gym 45min", NOW)!;
    expect(d.kind).toBe("workout");
    expect(d.title).toBe("Gym");
    expect(d.minutes).toBe(45);
    expect(d.date).toBe("2027-01-02");
  });

  it("reads “morning run 30 minutes” as a workout and leaves “gym tomorrow 7am” a calendar event", () => {
    const run = parseCapture("morning run 30 minutes", NOW)!;
    expect(run.kind).toBe("workout");
    expect(run.title).toBe("Morning run");
    expect(run.minutes).toBe(30);
    const planned = parseCapture("gym tomorrow 7am", NOW)!;
    expect(planned.kind).toBe("event");
    expect(planned.time).toBe("07:00");
  });

  it("files “habit: read 20min” as today's habit with its soft target", () => {
    const d = parseCapture("habit: read 20min", NOW)!;
    expect(d.kind).toBe("habit");
    expect(d.title).toBe("Read");
    expect(d.note).toBe("20min");
    expect(d.date).toBe("2027-01-02");
  });

  it("files a bare “habit: stretch” as a just-done habit with no target", () => {
    const d = parseCapture("habit: stretch", NOW)!;
    expect(d.kind).toBe("habit");
    expect(d.title).toBe("Stretch");
    expect(d.note).toBeNull();
  });

  it("a one-tap fix re-reads a gym line as a workout, and a workout as another kind", () => {
    const d = parseCapture("dentist friday 3pm", NOW)!;
    const asWorkout = asKind(d, "workout", "gym 45min", NOW);
    expect(asWorkout.kind).toBe("workout");
    expect(asWorkout.minutes).toBe(45);
    const asHabit = asKind(d, "habit", "habit: read 20min", NOW);
    expect(asHabit.kind).toBe("habit");
    expect(asHabit.title).toBe("Read");
    expect(asHabit.note).toBe("20min");
  });
});

describe("W114 — the saved-day mechanic (every seven shown earns one off)", () => {
  const day = (iso: string) => iso;
  const row = ["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"];
  const created = new Date(2026, 11, 1).getTime();

  it("seven days shown earn one day off, and a single miss is covered quietly", () => {
    const days = ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"];
    const shown = [...days, "2027-01-01", "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"];
    const m = habitSaved({ days: shown, created_at: created }, row, "2027-01-07");
    expect(m.earned).toBe(2);
    // 2 Jan was missed; one saved day covers it, one is still in hand.
    expect(m.off).toEqual([day("2027-01-02")]);
    expect(m.saved).toBe(1);
    expect(m.shown).toBe(6);
  });

  it("less than seven days means no saved day yet — and the miss is just empty, never a loss", () => {
    const m = habitSaved({ days: ["2027-01-01", "2027-01-03"], created_at: created }, row, "2027-01-07");
    expect(m.earned).toBe(0);
    expect(m.off).toEqual([]);
    expect(m.saved).toBe(0);
  });

  it("today is never an off day — it is still open", () => {
    const shown = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2027-01-01"];
    const m = habitSaved({ days: shown, created_at: created }, row, "2027-01-07");
    expect(m.off).not.toContain("2027-01-07");
  });

  it("missed days before the habit existed are not misses at all", () => {
    const m = habitSaved(
      { days: ["2027-01-06"], created_at: new Date(2027, 0, 5).getTime() },
      row,
      "2027-01-07",
    );
    // only 5, 6 and 7 Jan were inside the habit's life; the saved bank is empty, so nothing is off
    expect(m.off).toEqual([]);
    expect(m.shown).toBe(1);
  });

  it("lists the last seven days ending today, oldest first", () => {
    expect(lastSevenDays(NOW)).toEqual([
      "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02",
    ]);
  });
});

function emptyState(over: Partial<LifeState> = {}): LifeState {
  return {
    schema: 1, events: [], todos: [], money: [], water: [], pages: [], goals: [], reviews: [],
    habits: [], workouts: [], weights: [], ...over,
  };
}

describe("W114 — the week's workout bars and the Tree of life lines", () => {
  it("totals workout minutes per day across this week (Monday first)", () => {
    const bars = weekWorkoutBars(
      [
        { id: "w1", name: "Gym", minutes: 45, date: "2026-12-28", created_at: 1 },
        { id: "w2", name: "Run", minutes: 30, date: "2027-01-02", created_at: 2 },
        { id: "w3", name: "Walk", minutes: 15, date: "2027-01-02", created_at: 3 },
        { id: "w4", name: "Old", minutes: 90, date: "2026-12-20", created_at: 4 },
      ],
      NOW,
    );
    expect(bars.map((b) => b.label)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(bars.map((b) => b.minutes)).toEqual([45, 0, 0, 0, 0, 45, 0]);
  });

  it("gives each area of life one plain line of truth — no scores, no red", () => {
    const state = emptyState({
      events: [{ id: "e", title: "Dentist", date: "2027-01-02", time: "15:00", created_at: 1 }],
      todos: [
        { id: "t1", text: "A", done: false, due: null, created_at: 1, done_at: null },
        { id: "t2", text: "B", done: true, due: null, created_at: 2, done_at: 3 },
      ],
      money: [{ id: "m", label: "Coffee", amount_cents: 380, date: "2027-01-02", created_at: 1 }],
      water: [{ date: "2027-01-02", count: 2 }],
      pages: [],
      habits: [{ id: "h", name: "Read", days: ["2027-01-02"], created_at: 1 }],
      workouts: [{ id: "w", name: "Gym", minutes: 45, date: "2027-01-02", created_at: 1 }],
      goals: [{ id: "g", title: "Run a 10k", next_step: "Book a track session", created_at: 1 }],
    });
    const branches = treeOfLife(state, NOW);
    expect(branches.map((b) => b.key)).toEqual([
      "calendar", "todos", "money", "water", "pages", "habits", "workouts", "goals",
    ]);
    const line = Object.fromEntries(branches.map((b) => [b.key, b.line]));
    expect(line.calendar).toBe("1 today");
    expect(line.todos).toBe("1 open · 1 done");
    expect(line.money).toBe("$3.80 this week");
    expect(line.water).toBe("2 glasses today");
    expect(line.pages).toBe("none yet today");
    expect(line.habits).toBe("1 of 1 shown today");
    expect(line.workouts).toBe("45 min · 1 session");
    expect(line.goals).toBe("1 goal · next: Book a track session");
  });

  it("an empty life reads as quiet, never as a failing", () => {
    const line = Object.fromEntries(treeOfLife(emptyState(), NOW).map((b) => [b.key, b.line]));
    expect(line.todos).toBe("nothing on the list");
    expect(line.habits).toBe("none yet");
    expect(line.workouts).toBe("no minutes yet this week");
    expect(line.money).toBe("$0 this week");  });
});
