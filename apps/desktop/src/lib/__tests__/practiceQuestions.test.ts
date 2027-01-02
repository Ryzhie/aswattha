// W109 — pure helpers over the Practice question store.

import { describe, expect, it } from "vitest";
import {
  attemptCount,
  dayStreak,
  dueLabel,
  dueQuestions,
  generatedFromLabel,
  upcomingQuestions,
} from "../practiceQuestions";
import type { Question, QuestionStore } from "../types";

const DAY = 86_400_000;

function q(id: string, next_due: number, attempts: Question["attempts"] = [], streak = 0): Question {
  return {
    id,
    prompt: `Question ${id}`,
    answer: null,
    topic: null,
    tags: [],
    source: "manual",
    difficulty: 3,
    created_at: 0,
    streak,
    next_due,
    attempts,
  };
}

function store(questions: Question[]): QuestionStore {
  return { schema: 1, questions, dismissed: [] };
}

describe("practice questions", () => {
  const now = 100 * DAY;

  it("splits questions into due now and upcoming, soonest first", () => {
    const s = store([
      q("a", now - 5000),
      q("b", now + 3 * DAY),
      q("c", now - 1000),
      q("d", now + DAY),
    ]);
    expect(dueQuestions(s, now).map((x) => x.id)).toEqual(["a", "c"]);
    expect(upcomingQuestions(s, now).map((x) => x.id)).toEqual(["d", "b"]);
    expect(dueQuestions(null, now)).toEqual([]);
  });

  it("counts consecutive practised days, counting today or yesterday", () => {
    const s = store([
      q("a", now, [
        { at: now - 2 * DAY, grade: "pass", seconds: 4 },
        { at: now - DAY, grade: "pass", seconds: 4 },
        { at: now, grade: "part", seconds: 4 },
      ]),
    ]);
    expect(dayStreak(s, now)).toBe(3);
    expect(dayStreak(store([q("b", now, [{ at: now - DAY, grade: "pass", seconds: 1 }])]), now)).toBe(1);
    expect(dayStreak(store([q("c", now, [{ at: now - 5 * DAY, grade: "pass", seconds: 1 }])]), now)).toBe(0);
    expect(dayStreak(store([]), now)).toBe(0);
  });

  it("labels when a question returns in plain words", () => {
    expect(dueLabel(now - 1, now)).toBe("due now");
    expect(dueLabel(now + 30 * 60_000, now)).toBe("due in 30 min");
    expect(dueLabel(now + 2 * 3_600_000, now)).toBe("due in 2 hours");
    expect(dueLabel(now + DAY, now)).toBe("due in 1 day");
    expect(dueLabel(now + 3 * DAY, now)).toBe("due in 3 days");
  });

  it("counts attempts and names where generated questions came from", () => {
    const s = store([q("a", now, [{ at: now, grade: "pass", seconds: 5 }]), q("b", now, [])]);
    expect(attemptCount(s)).toBe(1);
    expect(attemptCount(null)).toBe(0);
    expect(generatedFromLabel("definition")).toBe("from a definition");
    expect(generatedFromLabel("claim")).toBe("from a claim");
    expect(generatedFromLabel("question")).toBe("from a question");
  });
});
