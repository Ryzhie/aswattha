// W110 — the Life capture line: the deterministic local parser and the small
// formatters the surface reads (week, money, days).

import { describe, expect, it } from "vitest";
import {
  asKind,
  countOn,
  fmtDay,
  fmtMoney,
  parseCapture,
  spentThisWeek,
  weekDays,
  weekStart,
} from "../life";
import type { MoneyEntry } from "../types";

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
