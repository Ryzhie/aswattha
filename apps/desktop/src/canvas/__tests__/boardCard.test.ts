import { describe, expect, it } from "vitest";
import { CARD_KINDS, DEFAULT_SIZE, createBoardDoc, deserializeBoard, itemIdPrefix, serializeBoard, type BoardFile } from "../model";

describe("board cards — a board can link another board (W53)", () => {
  it("is a card kind with an id prefix and a default size", () => {
    expect(CARD_KINDS).toContain("board");
    expect(itemIdPrefix("board")).toBe("bdc");
    expect(DEFAULT_SIZE.board).toEqual({ w: 260, h: 96 });
  });

  it("round-trips a board card through serialize / deserialize", () => {
    const doc = createBoardDoc("brd_1", "Argument map");
    doc.items["bdc_1"] = { id: "bdc_1", kind: "board", x: 48, y: 96, w: 260, h: 96, z: "B", payload: { boardId: "brd_2" } };
    const back = deserializeBoard(serializeBoard(doc));
    expect(back.items["bdc_1"]).toMatchObject({ kind: "board", payload: { boardId: "brd_2" } });
  });

  it("drops a board card with no target board on read — never opens a random board", () => {
    const file: BoardFile = {
      schema: 1,
      id: "brd_1",
      title: "Argument map",
      items: {
        bdc_1: { id: "bdc_1", kind: "board", x: 0, y: 0, w: 260, h: 96, z: "A", payload: {} },
        bdc_2: { id: "bdc_2", kind: "board", x: 0, y: 0, w: 260, h: 96, z: "B", payload: { boardId: "" } },
        bdc_3: { id: "bdc_3", kind: "board", x: 0, y: 0, w: 260, h: 96, z: "C", payload: { boardId: "brd_2" } },
      },
    };
    const doc = deserializeBoard(file);
    expect(doc.items["bdc_1"]).toBeUndefined();
    expect(doc.items["bdc_2"]).toBeUndefined();
    expect(doc.items["bdc_3"]).toBeDefined();
  });
});
