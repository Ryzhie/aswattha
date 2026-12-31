// Per-note Edgeless (W24): open a note as a card on the edgeless Board.
// Reuses the last board (or creates one when the vault has none), adds a note
// card when the note is not already on that board, persists through the
// backend, opens the board tab and asks the Board to select and centre it.

import type { Backend } from "../lib/types";
import { deserializeBoard, ensureNoteCard, serializeBoard } from "./model";
import { requestBoardFocus } from "./boardFocus";

export const LAST_BOARD_KEY = "aswattha.board.last";

export interface NoteBoardHost {
  backend: Pick<Backend, "listBoards" | "readBoard" | "saveBoard" | "createBoard">;
  openBoard(boardId?: string, title?: string): Promise<void>;
  toast(text: string, kind?: "info" | "ok" | "error" | "violet"): void;
  notes: Array<{ id: string; title: string }>;
}

export interface NoteBoardResult {
  boardId: string;
  boardTitle: string;
  itemId: string;
  created: boolean;
}

export async function openNoteOnBoard(host: NoteBoardHost, noteId: string): Promise<NoteBoardResult | null> {
  try {
    const boards = await host.backend.listBoards();
    let last: string | null = null;
    try {
      last = localStorage.getItem(LAST_BOARD_KEY);
    } catch {
      /* storage unavailable */
    }
    const pick = boards.find((b) => b.id === last) ?? boards[0];
    let boardId: string;
    let boardTitle: string;
    if (pick) {
      boardId = pick.id;
      boardTitle = pick.title;
    } else {
      const created = await host.backend.createBoard("Argument map");
      boardId = created.id;
      boardTitle = created.title;
    }
    const file = await host.backend.readBoard(boardId);
    const doc = deserializeBoard(file);
    const placed = ensureNoteCard(doc, noteId);
    if (placed.created) {
      await host.backend.saveBoard(serializeBoard(placed.doc));
    }
    requestBoardFocus(boardId, placed.itemId);
    await host.openBoard(boardId, boardTitle);
    if (placed.created) {
      const title = host.notes.find((n) => n.id === noteId)?.title;
      host.toast(title ? `Placed “${title}” on ${boardTitle}` : "Placed the note on the board", "ok");
    }
    return { boardId, boardTitle, itemId: placed.itemId, created: placed.created };
  } catch (e) {
    host.toast(`Could not open the note on a board: ${String(e)}`, "error");
    return null;
  }
}
