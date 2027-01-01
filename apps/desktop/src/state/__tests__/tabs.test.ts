import { describe, expect, it } from "vitest";
import { BASE_TABS } from "../store";

describe("BASE_TABS", () => {
  it("keeps the four pinned surfaces and puts Board after Lexicon", () => {
    expect(BASE_TABS.map((t) => t.key)).toEqual(["home", "explore", "library", "lexicon", "voice", "board"]);
    expect(BASE_TABS.map((t) => t.kind)).toEqual(["home", "explore", "library", "lexicon", "voice", "board"]);
  });

  it("pins the Board tab as a non-closable top-level tab labelled Board", () => {
    const board = BASE_TABS.find((t) => t.kind === "board");
    expect(board).toMatchObject({ key: "board", kind: "board", title: "Board", closable: false });
    expect(board?.boardId).toBeUndefined();
  });

  it("never lets a base tab be closed", () => {
    expect(BASE_TABS.every((t) => t.closable === false)).toBe(true);
  });
});
