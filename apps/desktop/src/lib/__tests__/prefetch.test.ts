import { describe, expect, it } from "vitest";
import { peekNote, prefetchNote } from "../prefetch";
import { bootStageLine } from "../../components/BootScreen";
import type { Backend } from "../types";

function fakeBackend(read: (id: string) => Promise<unknown>) {
  const calls: string[] = [];
  const backend = {
    readNote: (id: string) => {
      calls.push(id);
      return read(id);
    },
    history: () => Promise.resolve({}),
  } as unknown as Backend;
  return { backend, calls };
}

describe("note prefetch cache", () => {
  it("warms a note once and serves the cached read while it is fresh", async () => {
    const { backend, calls } = fakeBackend(async (id) => ({ note: { id, title: "A", path: "a.md" }, markdown: "hi", backlinks: [], links: [] }));
    const [a, b] = await Promise.all([prefetchNote(backend, "n1"), prefetchNote(backend, "n1")]);
    expect(calls).toEqual(["n1"]);
    expect(a?.read.markdown).toBe("hi");
    expect(b).toBe(a);
    expect(peekNote("n1")).toBe(a);
    const again = await prefetchNote(backend, "n1");
    expect(calls).toEqual(["n1"]);
    expect(again).toBe(a);
  });

  it("does not cache a failed read", async () => {
    const { backend, calls } = fakeBackend(async () => {
      throw new Error("gone");
    });
    const res = await prefetchNote(backend, "missing");
    expect(res).toBeNull();
    expect(peekNote("missing")).toBeNull();
    await prefetchNote(backend, "missing");
    expect(calls).toEqual(["missing", "missing"]);
  });
});

describe("boot stage line", () => {
  it("names the rebuild with its count", () => {
    expect(bootStageLine({ stage: "indexing", done: 420, total: 1240 })).toBe("Rebuilding the index · 420 of 1,240 notes");
    expect(bootStageLine({ stage: "indexing", done: 0, total: 0 })).toBe("Rebuilding the index");
    expect(bootStageLine({ stage: "checking", done: 0, total: 0 })).toBe("Opening your vault");
    expect(bootStageLine(null)).toBe("Opening your vault");
  });
});
