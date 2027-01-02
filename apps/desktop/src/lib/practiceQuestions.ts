// W109 — pure helpers over the Practice question store: which questions are
// due, the day streak, and plain-word labels for when each one returns.

import type { Question, QuestionStore } from "./types";

const DAY_MS = 86_400_000;

export function dueQuestions(store: QuestionStore | null, now: number): Question[] {
  if (!store) return [];
  return store.questions
    .filter((q) => q.next_due <= now)
    .slice()
    .sort((a, b) => a.next_due - b.next_due || a.created_at - b.created_at);
}

export function upcomingQuestions(store: QuestionStore | null, now: number): Question[] {
  if (!store) return [];
  return store.questions
    .filter((q) => q.next_due > now)
    .slice()
    .sort((a, b) => a.next_due - b.next_due || a.created_at - b.created_at);
}

/** Consecutive days with at least one attempt, counting today or yesterday. */
export function dayStreak(store: QuestionStore | null, now: number): number {
  if (!store) return 0;
  const dayOf = (ms: number) => Math.floor(ms / DAY_MS);
  const days = new Set<number>();
  for (const q of store.questions) for (const a of q.attempts) days.add(dayOf(a.at));
  if (days.size === 0) return 0;
  const today = dayOf(now);
  let cursor = days.has(today) ? today : days.has(today - 1) ? today - 1 : null;
  if (cursor === null) return 0;
  let streak = 0;
  while (days.has(cursor)) {
    streak += 1;
    cursor -= 1;
  }
  return streak;
}

export function dueLabel(nextDue: number, now: number): string {
  if (nextDue <= now) return "due now";
  const diff = nextDue - now;
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `due in ${Math.max(1, mins)} min`;
  const hrs = Math.round(diff / 3_600_000);
  if (hrs < 24) return `due in ${hrs} ${hrs === 1 ? "hour" : "hours"}`;
  const days = Math.round(diff / DAY_MS);
  return `due in ${days} ${days === 1 ? "day" : "days"}`;
}

export function attemptCount(store: QuestionStore | null): number {
  if (!store) return 0;
  return store.questions.reduce((n, q) => n + q.attempts.length, 0);
}

/** Total recorded seconds spent answering questions. */
export function practiceSeconds(store: QuestionStore | null): number {
  if (!store) return 0;
  return store.questions.reduce(
    (n, q) => n + q.attempts.reduce((s, a) => s + a.seconds, 0),
    0,
  );
}

export function generatedFromLabel(from: string): string {
  switch (from) {
    case "definition":
      return "from a definition";
    case "claim":
      return "from a claim";
    case "question":
      return "from a question";
    case "statement":
      return "from a statement";
    default:
      return from;
  }
}
