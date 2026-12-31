// Pending focus request for the Board (W24 per-note Edgeless). A surface asks
// for a card to be selected and centred on a board; the mounted Board consumes
// the request once the card is present in its document.

import { useSyncExternalStore } from "react";

export interface BoardFocus {
  boardId: string;
  itemId: string;
  nonce: number;
}

let focus: BoardFocus | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function requestBoardFocus(boardId: string, itemId: string): void {
  focus = { boardId, itemId, nonce: Date.now() };
  emit();
}

export function clearBoardFocus(boardId: string, itemId?: string): void {
  if (!focus || focus.boardId !== boardId) return;
  if (itemId && focus.itemId !== itemId) return;
  focus = null;
  emit();
}

export function getBoardFocus(): BoardFocus | null {
  return focus;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useBoardFocus(): BoardFocus | null {
  return useSyncExternalStore(subscribe, getBoardFocus, getBoardFocus);
}
