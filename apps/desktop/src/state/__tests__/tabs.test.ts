import { describe, expect, it } from "vitest";
import { BASE_TABS, type Tab } from "../store";
import {
  TABS_STORAGE_KEY,
  applyOrder,
  createGroup,
  cycleGroupColor,
  loadOpenTabs,
  loadStripLayout,
  moveTab,
  moveTabBy,
  packGroup,
  reconcileGroups,
  renameGroup,
  saveOpenTabs,
  saveStripLayout,
  stripRuns,
  toggleGroupCollapsed,
  ungroupGroup,
  ungroupTab,
  type TabGroup,
} from "../tabs";

function tab(key: string, kind: Tab["kind"] = "note"): Tab {
  return { key, kind, title: key, closable: true };
}

const strip = () => [tab("home", "home"), tab("a"), tab("b"), tab("c"), tab("d")];

class MemStorage {
  private data = new Map<string, string>();
  getItem(k: string) {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

describe("tab order", () => {
  it("moves a tab right and left by insertion index", () => {
    const tabs = strip();
    expect(moveTab(tabs, "a", 4).map((t) => t.key)).toEqual(["home", "b", "c", "a", "d"]);
    expect(moveTab(tabs, "d", 1).map((t) => t.key)).toEqual(["home", "d", "a", "b", "c"]);
    expect(moveTab(tabs, "b", 2).map((t) => t.key)).toEqual(["home", "a", "b", "c", "d"]);
  });

  it("nudges a tab one slot with the keyboard helper", () => {
    const tabs = strip();
    expect(moveTabBy(tabs, "a", 1).map((t) => t.key)).toEqual(["home", "b", "a", "c", "d"]);
    expect(moveTabBy(tabs, "a", -1).map((t) => t.key)).toEqual(["a", "home", "b", "c", "d"]);
    expect(moveTabBy(tabs, "home", -1).map((t) => t.key)).toEqual(["home", "a", "b", "c", "d"]);
  });

  it("restores a stored order and appends new tabs at the end", () => {
    const tabs = strip();
    const ordered = applyOrder(tabs, ["d", "home", "b"]);
    expect(ordered.map((t) => t.key)).toEqual(["d", "home", "b", "a", "c"]);
  });
});

describe("tab groups", () => {
  it("creates a group from selected tabs with the next name and hue", () => {
    const tabs = strip();
    const groups = createGroup(tabs, [], ["c", "a"], "g1");
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: "g1", name: "Group 1", color: "sky", collapsed: false });
    expect(groups[0].keys).toEqual(["a", "c"]);
    const next = createGroup(tabs, groups, ["b", "d"], "g2");
    expect(next[1]).toMatchObject({ name: "Group 2", color: "violet" });
  });

  it("refuses a single-tab group", () => {
    expect(createGroup(strip(), [], ["a"], "g1")).toEqual([]);
  });

  it("renames, recolours, collapses and ungroups", () => {
    const tabs = strip();
    let groups: TabGroup[] = createGroup(tabs, [], ["a", "b"], "g1");
    groups = renameGroup(groups, "g1", "  Research  ");
    expect(groups[0].name).toBe("Research");
    groups = cycleGroupColor(groups, "g1");
    expect(groups[0].color).toBe("violet");
    groups = toggleGroupCollapsed(groups, "g1");
    expect(groups[0].collapsed).toBe(true);
    expect(ungroupGroup(groups, "g1")).toEqual([]);
    expect(ungroupTab(groups, "a")[0].keys).toEqual(["b"]);
    expect(ungroupTab(ungroupTab(groups, "a"), "b")).toEqual([]);
  });

  it("keeps only the longest contiguous run when a tab is dragged out", () => {
    const tabs = strip();
    const groups: TabGroup[] = [{ id: "g1", name: "Group 1", color: "sky", collapsed: false, keys: ["a", "b"] }];
    const moved = moveTab(tabs, "a", 5); // a leaves the run, past d
    expect(moved.map((t) => t.key)).toEqual(["home", "b", "c", "d", "a"]);
    const reconciled = reconcileGroups(moved, groups);
    expect(reconciled[0].keys).toEqual(["b"]);
  });

  it("drops a group whose tabs have all closed", () => {
    const groups: TabGroup[] = [{ id: "g1", name: "Group 1", color: "sky", collapsed: false, keys: ["a", "b"] }];
    expect(reconcileGroups([tab("home", "home")], groups)).toEqual([]);
  });

  it("packs a group together so it reads as one run", () => {
    const tabs = strip();
    const groups = createGroup(tabs, [], ["a", "d"], "g1");
    const packed = packGroup(tabs, groups[0].keys);
    expect(packed.map((t) => t.key)).toEqual(["home", "a", "d", "b", "c"]);
    expect(stripRuns(packed, groups).filter((r) => r.group).length).toBe(1);
  });

  it("renders one run per group and plain runs elsewhere", () => {
    const tabs = strip();
    const groups = createGroup(tabs, [], ["b", "c"], "g1");
    const runs = stripRuns(tabs, groups);
    expect(runs.map((r) => [r.group?.id ?? null, r.tabs.map((t) => t.key)])).toEqual([
      [null, ["home"]],
      [null, ["a"]],
      ["g1", ["b", "c"]],
      [null, ["d"]],
    ]);
  });
});

describe("strip persistence", () => {
  it("round-trips order and groups", () => {
    const store = new MemStorage();
    const tabs = moveTab(strip(), "d", 1);
    const groups = createGroup(tabs, [], ["a", "b"], "g1");
    saveStripLayout(tabs, groups, store as unknown as Storage);
    expect(store.getItem(TABS_STORAGE_KEY)).toContain("g1");
    const loaded = loadStripLayout(store as unknown as Storage);
    expect(loaded?.order).toEqual(tabs.map((t) => t.key));
    expect(loaded?.groups).toEqual(groups);
  });

  it("ignores junk and keeps valid groups", () => {
    const store = new MemStorage();
    store.setItem(TABS_STORAGE_KEY, JSON.stringify({ order: ["b", "a"], groups: [{ id: "x", keys: "nope" }, { id: "g", keys: ["a"], color: "teal", name: "" }] }));
    const loaded = loadStripLayout(store as unknown as Storage);
    expect(loaded?.groups).toHaveLength(1);
    expect(loaded?.groups[0]).toEqual({ id: "g", name: "Group", color: "sky", collapsed: false, keys: ["a"] });
  });
});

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

describe("open tabs across a reload", () => {
  it("stores the content tabs and the active key, not the pinned surfaces", () => {
    const store = new MemStorage();
    const tabs = [...BASE_TABS, { ...tab("note:1"), noteId: "1", title: "A thought stream" }];
    saveOpenTabs(tabs as Tab[], "note:1", store as unknown as Storage);
    const loaded = loadOpenTabs(store as unknown as Storage);
    expect(loaded?.tabs.map((t) => t.key)).toEqual(["note:1"]);
    expect(loaded?.tabs[0]).toMatchObject({ kind: "note", noteId: "1", title: "A thought stream", closable: true });
    expect(loaded?.activeKey).toBe("note:1");
  });

  it("keeps the note mode a tab was left in", () => {
    const store = new MemStorage();
    saveOpenTabs([{ ...tab("note:7"), noteId: "7", noteMode: "reader" } as Tab], "note:7", store as unknown as Storage);
    expect(loadOpenTabs(store as unknown as Storage)?.tabs[0].noteMode).toBe("reader");
  });

  it("groups still attach after a reload because tab keys are stable", () => {
    const store = new MemStorage();
    const tabs = [tab("note:1"), tab("note:2")];
    saveOpenTabs(tabs, "note:1", store as unknown as Storage);
    saveStripLayout(tabs, renameGroup(createGroup(tabs, [], ["note:1", "note:2"]), "g1", "Research"), store as unknown as Storage);
    const opened = loadOpenTabs(store as unknown as Storage)!;
    const layout = loadStripLayout(store as unknown as Storage)!;
    const groups = reconcileGroups(opened.tabs, layout.groups);
    expect(groups).toHaveLength(1);
    expect(groups[0].keys).toEqual(["note:1", "note:2"]);
  });

  it("ignores malformed stored tabs instead of throwing", () => {
    const store = new MemStorage();
    store.setItem("aswattha.opentabs.v1", JSON.stringify({ tabs: [{ key: "", kind: "note" }, { key: "x", kind: "nonsense" }, null], activeKey: 4 }));
    const loaded = loadOpenTabs(store as unknown as Storage);
    expect(loaded?.tabs).toEqual([]);
    expect(loaded?.activeKey).toBe("");
  });
});
