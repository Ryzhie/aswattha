import { afterEach, describe, expect, it } from "vitest";
import {
  createBoardDoc,
  deserializeBoard,
  ensureNoteCard,
  findNoteCard,
  nextNoteCardPlacement,
  serializeBoard,
  type BoardDoc,
  type BoardFile,
  type BoardSummary,
} from "../model";
import { clearBoardFocus, getBoardFocus, requestBoardFocus } from "../boardFocus";
import { LAST_BOARD_KEY, openNoteOnBoard, type NoteBoardHost } from "../noteBoard";

afterEach(() => {
  const f = getBoardFocus();
  if (f) clearBoardFocus(f.boardId);
});

function makeBackend(seed: BoardDoc[] = []) {
  const boards: Record<string, BoardFile> = {};
  for (const doc of seed) boards[doc.id] = serializeBoard(doc);
  const saves: BoardFile[] = [];
  const summary = (file: BoardFile): BoardSummary => {
    const d = deserializeBoard(file);
    return {
      id: d.id,
      title: d.title,
      mode: d.mode,
      created_at_ms: d.created_at_ms,
      updated_at_ms: d.updated_at_ms,
      item_count: Object.values(d.items).filter((it) => it.kind !== "meta").length,
    };
  };
  const backend = {
    async listBoards(): Promise<BoardSummary[]> {
      return Object.values(boards).map(summary);
    },
    async readBoard(id: string): Promise<BoardFile> {
      const file = boards[id];
      if (!file) throw new Error(`board not found: ${id}`);
      return file;
    },
    async saveBoard(file: BoardFile): Promise<BoardSummary> {
      saves.push(file);
      boards[file.id] = { ...file };
      return summary(file);
    },
    async createBoard(title?: string): Promise<BoardFile> {
      const doc = createBoardDoc(`brd_new_${Object.keys(boards).length + 1}`, title?.trim() || "Untitled board");
      const file = serializeBoard(doc);
      boards[doc.id] = file;
      return file;
    },
  };
  return { backend, boards, saves };
}

function makeHost(backend: ReturnType<typeof makeBackend>["backend"]) {
  const opened: Array<[string | undefined, string | undefined]> = [];
  const toasts: Array<[string, string | undefined]> = [];
  const host: NoteBoardHost = {
    backend,
    notes: [{ id: "n_spec", title: "spec.ma" }],
    openBoard: async (boardId, title) => {
      opened.push([boardId, title]);
    },
    toast: (text, kind) => {
      toasts.push([text, kind]);
    },
  };
  return { host, opened, toasts };
}

describe("note cards on the board", () => {
  it("adds a note card to an empty board and is idempotent", () => {
    const doc = createBoardDoc("brd_1", "Argument map");
    const first = ensureNoteCard(doc, "n_spec");
    expect(first.created).toBe(true);
    expect(first.doc).not.toBe(doc);
    const card = first.doc.items[first.itemId];
    expect(card).toMatchObject({
      id: first.itemId,
      kind: "note",
      x: 96,
      y: 96,
      w: 284,
      h: 160,
      payload: { noteId: "n_spec" },
    });
    expect(findNoteCard(first.doc.items, "n_spec")?.id).toBe(first.itemId);

    const second = ensureNoteCard(first.doc, "n_spec");
    expect(second.created).toBe(false);
    expect(second.itemId).toBe(first.itemId);
    expect(second.doc).toBe(first.doc);
    expect(Object.keys(second.doc.items)).toHaveLength(1);
  });

  it("places a new card to the right of existing content with the top z", () => {
    const doc = createBoardDoc("brd_1", "Argument map");
    doc.items["frm_1"] = { id: "frm_1", kind: "frame", x: 96, y: 70, w: 792, h: 498, z: "A", payload: { label: "Map" } };
    doc.items["crd_1"] = { id: "crd_1", kind: "note", x: 150, y: 132, w: 290, h: 158, z: "B", payload: { noteId: "n_other" } };
    const placement = nextNoteCardPlacement(doc.items);
    expect(placement).toEqual({ x: 96 + 792 + 48, y: 70 });

    const placed = ensureNoteCard(doc, "n_spec");
    expect(placed.created).toBe(true);
    const card = placed.doc.items[placed.itemId];
    expect(card).toMatchObject({ x: 936, y: 70 });
    expect(card.z > "B").toBe(true);

    const round = deserializeBoard(serializeBoard(placed.doc));
    expect(findNoteCard(round.items, "n_spec")?.payload.noteId).toBe("n_spec");
  });
});

describe("openNoteOnBoard", () => {
  it("reuses the last board, persists a new card, opens the board and focuses the card", async () => {
    const seedA = createBoardDoc("brd_a", "Argument map");
    const seedB = createBoardDoc("brd_b", "Field notes");
    const { backend, boards, saves } = makeBackend([seedA, seedB]);
    const { host, opened, toasts } = makeHost(backend);
    Object.defineProperty(globalThis, "localStorage", {
      value: { getItem: (k: string) => (k === LAST_BOARD_KEY ? "brd_b" : null), setItem: () => {} },
      configurable: true,
    });

    const res = await openNoteOnBoard(host, "n_spec");
    expect(res).toMatchObject({ boardId: "brd_b", boardTitle: "Field notes", created: true });
    expect(saves).toHaveLength(1);
    const saved = deserializeBoard(boards["brd_b"]);
    const card = findNoteCard(saved.items, "n_spec");
    expect(card?.id).toBe(res?.itemId);
    expect(opened).toEqual([["brd_b", "Field notes"]]);
    expect(toasts).toEqual([["Placed “spec.ma” on Field notes", "ok"]]);
    expect(getBoardFocus()).toMatchObject({ boardId: "brd_b", itemId: res?.itemId });

    // Second click: the card is already there — no duplicate, no save, same card focused.
    clearBoardFocus("brd_b");
    const again = await openNoteOnBoard(host, "n_spec");
    expect(again).toMatchObject({ boardId: "brd_b", itemId: res?.itemId, created: false });
    expect(saves).toHaveLength(1);
    expect(getBoardFocus()).toMatchObject({ boardId: "brd_b", itemId: res?.itemId });
    const savedAgain = deserializeBoard(boards["brd_b"]);
    expect(Object.values(savedAgain.items).filter((it) => it.kind === "note")).toHaveLength(1);
  });

  it("reopens the board that already holds the note, even when another board was used last", async () => {
    const seedA = ensureNoteCard(createBoardDoc("brd_a", "Argument map"), "n_spec").doc;
    const seedB = createBoardDoc("brd_b", "Field notes");
    const { backend, saves } = makeBackend([seedA, seedB]);
    const { host, opened } = makeHost(backend);
    Object.defineProperty(globalThis, "localStorage", {
      value: { getItem: (k: string) => (k === LAST_BOARD_KEY ? "brd_b" : null), setItem: () => {} },
      configurable: true,
    });

    const res = await openNoteOnBoard(host, "n_spec");
    expect(res).toMatchObject({ boardId: "brd_a", boardTitle: "Argument map", created: false });
    expect(opened).toEqual([["brd_a", "Argument map"]]);
    expect(saves).toHaveLength(0);
  });

  it("creates a board when the vault has none", async () => {
    const { backend, saves } = makeBackend([]);
    const { host, opened } = makeHost(backend);
    const res = await openNoteOnBoard(host, "n_spec");
    expect(res).toMatchObject({ boardTitle: "Argument map", created: true });
    expect(res?.boardId).toMatch(/^brd_/);
    expect(saves).toHaveLength(1);
    expect(opened[0][0]).toBe(res?.boardId);
    expect(getBoardFocus()).toMatchObject({ boardId: res?.boardId, itemId: res?.itemId });
  });

  it("reports an error and leaves focus untouched when the backend fails", async () => {
    const { backend } = makeBackend([]);
    backend.readBoard = async () => {
      throw new Error("disk offline");
    };
    const { host, toasts, opened } = makeHost(backend);
    const res = await openNoteOnBoard(host, "n_spec");
    expect(res).toBeNull();
    expect(opened).toEqual([]);
    expect(toasts[0]?.[0]).toContain("Could not open the stream on a board");
    expect(getBoardFocus()).toBeNull();
  });
});

describe("board focus store", () => {
  it("requests, clears by board/item, and ignores stale clears", () => {
    requestBoardFocus("brd_1", "crd_1");
    expect(getBoardFocus()?.itemId).toBe("crd_1");
    clearBoardFocus("brd_2");
    expect(getBoardFocus()?.itemId).toBe("crd_1");
    clearBoardFocus("brd_1", "crd_2");
    expect(getBoardFocus()?.itemId).toBe("crd_1");
    clearBoardFocus("brd_1", "crd_1");
    expect(getBoardFocus()).toBeNull();
  });
});
