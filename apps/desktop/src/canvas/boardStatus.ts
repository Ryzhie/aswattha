// Tiny external store the Board publishes its document counts to, so the
// shell status bar can show `Board · 5 cards · 1 frame · 3 connectors`
// without threading board state through the app store.

import { useSyncExternalStore } from "react";

export interface BoardStatus {
  boardId: string | null;
  cards: number;
  frames: number;
  connectors: number;
  strokes: number;
}

const EMPTY: BoardStatus = { boardId: null, cards: 0, frames: 0, connectors: 0, strokes: 0 };

let status: BoardStatus = EMPTY;
const listeners = new Set<() => void>();

export function setBoardStatus(next: BoardStatus): void {
  if (
    status.boardId === next.boardId &&
    status.cards === next.cards &&
    status.frames === next.frames &&
    status.connectors === next.connectors &&
    status.strokes === next.strokes
  ) {
    return;
  }
  status = next;
  for (const fn of listeners) fn();
}

export function clearBoardStatus(boardId: string): void {
  if (status.boardId !== boardId) return;
  setBoardStatus(EMPTY);
}

export function getBoardStatus(): BoardStatus {
  return status;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useBoardStatus(): BoardStatus {
  return useSyncExternalStore(subscribe, getBoardStatus, getBoardStatus);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function boardStatusText(s: BoardStatus): string {
  if (!s.boardId) return "Board";
  const parts = ["Board", plural(s.cards, "card", "cards"), plural(s.frames, "frame", "frames"), plural(s.connectors, "connector", "connectors")];
  if (s.strokes > 0) parts.push(plural(s.strokes, "stroke", "strokes"));
  return parts.join(" · ");
}
