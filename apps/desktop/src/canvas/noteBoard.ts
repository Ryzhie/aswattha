// Per-note Edgeless (W24): open a note as a card on the edgeless Board.
// The note's own board is the one that already holds its card (W53: no
// arbitrary pick — a note that lives on a board always reopens that board,
// otherwise the last board used, otherwise a new one), adds a note card when
// the note is not already on that board, persists through the backend, opens
// the board tab and asks the Board to select and centre it.

import type { Backend } from "../lib/types";
import { deserializeBoard, ensureNoteCard, findNoteCard, serializeBoard } from "./model";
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
    let boardId: string | undefined;
    let boardTitle: string | undefined;
    let file: Awaited<ReturnType<NoteBoardHost["backend"]["readBoard"]>> | undefined;
    // A note that already sits on a board always reopens that board.
    for (const b of boards) {
      try {
        const candidate = await host.backend.readBoard(b.id);
        if (findNoteCard(deserializeBoard(candidate).items, noteId)) {
          boardId = b.id;
          boardTitle = b.title;
          file = candidate;
          break;
        }
      } catch {
        /* unreadable board — try the next one */
      }
    }
    if (!boardId) {
      let last: string | null = null;
      try {
        last = localStorage.getItem(LAST_BOARD_KEY);
      } catch {
        /* storage unavailable */
      }
      const pick = boards.find((b) => b.id === last) ?? boards[0];
      if (pick) {
        boardId = pick.id;
        boardTitle = pick.title;
      } else {
        const created = await host.backend.createBoard("Argument map");
        boardId = created.id;
        boardTitle = created.title;
      }
    }
    if (!boardId || !boardTitle) throw new Error("no board available");
    if (!file) file = await host.backend.readBoard(boardId);
    const doc = deserializeBoard(file);
    const placed = ensureNoteCard(doc, noteId);
    if (placed.created) {
      await host.backend.saveBoard(serializeBoard(placed.doc));
    }
    requestBoardFocus(boardId, placed.itemId);
    await host.openBoard(boardId, boardTitle);
    if (placed.created) {
      const title = host.notes.find((n) => n.id === noteId)?.title;
      host.toast(title ? `Placed “${title}” on ${boardTitle}` : "Placed the stream on the board", "ok");
    }
    return { boardId, boardTitle, itemId: placed.itemId, created: placed.created };
  } catch (e) {
    host.toast(`Could not open the stream on a board: ${String(e)}`, "error");
    return null;
  }
}
