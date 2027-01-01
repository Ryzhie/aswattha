import { describe, expect, it } from "vitest";
import { CARD_KINDS, DEFAULT_SIZE, createBoardDoc, deserializeBoard, isCard, itemIdPrefix, serializeBoard, type BoardFile } from "../model";

describe("thought cards — a board can hold a thought and open it at its place (W63)", () => {
  it("is a card kind with an id prefix and a default size", () => {
    expect(CARD_KINDS).toContain("thought");
    expect(itemIdPrefix("thought")).toBe("thc");
    expect(DEFAULT_SIZE.thought).toEqual({ w: 280, h: 128 });
  });

  it("round-trips a thought card through serialize / deserialize", () => {
    const doc = createBoardDoc("brd_1", "Argument map");
    doc.items["thc_1"] = {
      id: "thc_1",
      kind: "thought",
      x: 40,
      y: 80,
      w: 280,
      h: 128,
      z: "B",
      payload: { noteId: "nte_1", blockId: "blk_1", text: "Entropy sets the arrow of time.", streamTitle: "Night sky" },
    };
    const back = deserializeBoard(serializeBoard(doc));
    const item = back.items["thc_1"];
    expect(item).toMatchObject({
      kind: "thought",
      payload: { noteId: "nte_1", blockId: "blk_1", text: "Entropy sets the arrow of time.", streamTitle: "Night sky" },
    });
    expect(isCard(item)).toBe(true);
  });

  it("drops a thought card with no block target on read", () => {
    const file: BoardFile = {
      schema: 1,
      id: "brd_1",
      title: "Board",
      items: {
        thc_bad: { id: "thc_bad", kind: "thought", x: 0, y: 0, w: 280, h: 128, z: "B", payload: { noteId: "nte_1" } },
      },
    };
    const back = deserializeBoard(file);
    expect(back.items["thc_bad"]).toBeUndefined();
  });
});
