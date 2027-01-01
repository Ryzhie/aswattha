import { describe, expect, it } from "vitest";
import { createUndoHistory, resolveAlias, type UndoEntry } from "../undoHistory";

function recorder(log: string[]) {
  const entry = (label: string): UndoEntry => ({
    label,
    undo: () => {
      log.push(`undo:${label}`);
    },
    redo: () => {
      log.push(`redo:${label}`);
    },
  });
  return entry;
}

describe("note undo history", () => {
  it("steps back through the entries in reverse and forward again", async () => {
    const log: string[] = [];
    const make = recorder(log);
    const history = createUndoHistory();
    history.push(make("edit"));
    history.push(make("form"));
    history.push(make("relation"));

    await history.undo();
    await history.undo();
    expect(log).toEqual(["undo:relation", "undo:form"]);
    expect(history.peekUndo()?.label).toBe("edit");
    expect(history.peekRedo()?.label).toBe("form");

    await history.redo();
    expect(log).toEqual(["undo:relation", "undo:form", "redo:form"]);
  });

  it("a new step clears the redo branch and reports nothing when empty", async () => {
    const log: string[] = [];
    const make = recorder(log);
    const history = createUndoHistory();
    expect(await history.undo()).toBeNull();
    expect(await history.redo()).toBeNull();

    history.push(make("delete"));
    await history.undo();
    expect(history.peekRedo()?.label).toBe("delete");
    history.push(make("edit"));
    expect(history.peekRedo()).toBeNull();
    expect(await history.redo()).toBeNull();
  });

  it("keeps a step on the stack when its undo fails, so it can be retried", async () => {
    const history = createUndoHistory();
    history.push({
      label: "delete",
      undo: () => {
        throw new Error("core refused");
      },
      redo: () => {},
    });
    await expect(history.undo()).rejects.toThrow("core refused");
    expect(history.peekUndo()?.label).toBe("delete");
    expect(history.peekRedo()).toBeNull();
  });

  it("drops the oldest steps past the limit", async () => {
    const history = createUndoHistory(2);
    for (const label of ["one", "two", "three"]) {
      history.push({ label, undo: () => {}, redo: () => {} });
    }
    expect((await history.undo())?.label).toBe("three");
    expect((await history.undo())?.label).toBe("two");
    expect(await history.undo()).toBeNull();
  });

  it("follows a redone creation through its alias chain", () => {
    const aliases = new Map<string, string>([["blk_a", "blk_b"]]);
    expect(resolveAlias(aliases, "blk_a")).toBe("blk_b");
    expect(resolveAlias(aliases, "blk_untouched")).toBe("blk_untouched");
    aliases.set("blk_b", "blk_c");
    expect(resolveAlias(aliases, "blk_a")).toBe("blk_c");
    aliases.set("blk_c", "blk_c");
    expect(resolveAlias(aliases, "blk_c")).toBe("blk_c");
  });
});
