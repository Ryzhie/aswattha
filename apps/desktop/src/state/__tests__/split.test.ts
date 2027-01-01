import { describe, expect, it } from "vitest";
import {
  SPLIT_RATIO_DEFAULT,
  SPLIT_RATIO_KEY,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  SPLIT_STORAGE_KEY,
  activateTabNav,
  clampSplitRatio,
  clearSplitLayout,
  clearSplitNav,
  closeTabNav,
  cycleTabNav,
  dropMissingNoteTabs,
  dropTabOnPaneNav,
  focusPaneNav,
  loadSplitLayout,
  loadSplitRatio,
  moveToOtherPaneNav,
  paneOfTab,
  paneTab,
  restoreSplitNav,
  routeOpenNav,
  saveSplitLayout,
  saveSplitRatio,
  splitWithNav,
  toggleSplitNav,
  withTabNav,
  type NavState,
} from "../split";
import type { Tab } from "../store";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
}

const HOME: Tab = { key: "home", kind: "home", title: "Home", closable: false };
const EXPLORE: Tab = { key: "explore", kind: "explore", title: "Explore", closable: false };
const LIBRARY: Tab = { key: "library", kind: "library", title: "Library", closable: false };
const LEXICON: Tab = { key: "lexicon", kind: "lexicon", title: "Lexicon", closable: false };
const NOTE_A: Tab = { key: "note:a", kind: "note", noteId: "a", title: "Note A", closable: true };
const NOTE_B: Tab = { key: "note:b", kind: "note", noteId: "b", title: "Note B", closable: true };
const NOTE_C: Tab = { key: "note:c", kind: "note", noteId: "c", title: "Note C", closable: true };
const SOURCE: Tab = { key: "source:s1", kind: "source", sourceId: "s1", title: "Source 1", closable: true };
const BASE = [HOME, EXPLORE, LIBRARY, LEXICON];

function nav(overrides: Partial<NavState> = {}): NavState {
  return { tabs: [...BASE, NOTE_A, NOTE_B], activeKey: "note:a", splitKey: null, focusedPane: "left", ...overrides };
}

function openTab(state: NavState, tab: Tab): NavState {
  return withTabNav(state, tab);
}

describe("splitWithNav (open to the right)", () => {
  it("opens another tab in the right pane and focuses it", () => {
    const next = splitWithNav(nav(), "note:b");
    expect(next.activeKey).toBe("note:a");
    expect(next.splitKey).toBe("note:b");
    expect(next.focusedPane).toBe("right");
  });

  it("moves the active tab across and gives the left pane its previous neighbour", () => {
    const next = splitWithNav(nav(), "note:a");
    expect(next.splitKey).toBe("note:a");
    expect(next.activeKey).toBe("lexicon");
    expect(next.focusedPane).toBe("right");
  });

  it("swaps with the old right tab when the active tab is opened right while split", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    const next = splitWithNav(state, "note:a");
    expect(next.activeKey).toBe("note:b");
    expect(next.splitKey).toBe("note:a");
    expect(next.focusedPane).toBe("right");
  });

  it("is a no-op for an unknown tab", () => {
    const state = nav();
    expect(splitWithNav(state, "note:missing")).toBe(state);
  });

  it("never leaves the same tab on both sides", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    const next = routeOpenNav(state, "note:a");
    expect(next.activeKey).not.toBe(next.splitKey);
    expect([next.activeKey, next.splitKey].sort()).toEqual(["note:a", "note:b"]);
  });
});

describe("routeOpenNav (focused pane targeting)", () => {
  it("opens on the left when there is no split", () => {
    const next = routeOpenNav(nav(), "note:b");
    expect(next.activeKey).toBe("note:b");
    expect(next.splitKey).toBeNull();
    expect(next.focusedPane).toBe("left");
  });

  it("focus right then open a note → it goes to the right pane", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const withC = openTab(state, NOTE_C);
    const next = routeOpenNav(withC, "note:c");
    expect(next.splitKey).toBe("note:c");
    expect(next.activeKey).toBe("note:a");
    expect(next.focusedPane).toBe("right");
  });

  it("focus right then open a new note tab created on the fly goes right", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const withSource = withTabNav(state, SOURCE);
    const next = routeOpenNav(withSource, SOURCE.key);
    expect(next.splitKey).toBe(SOURCE.key);
    expect(next.activeKey).toBe("note:a");
  });

  it("focus left then open a note → left pane", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    const withC = openTab(state, NOTE_C);
    const next = routeOpenNav(withC, "note:c");
    expect(next.activeKey).toBe("note:c");
    expect(next.splitKey).toBe("note:b");
  });

  it("opening the right pane's tab from the left pane swaps instead of duplicating", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    const next = routeOpenNav(state, "note:b");
    expect(next.activeKey).toBe("note:b");
    expect(next.splitKey).toBe("note:a");
  });

  it("opening the left pane's tab from the right pane swaps instead of duplicating", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = routeOpenNav(state, "note:a");
    expect(next.activeKey).toBe("note:b");
    expect(next.splitKey).toBe("note:a");
    expect(next.focusedPane).toBe("right");
  });

  it("opening the already focused tab keeps the layout", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    expect(routeOpenNav(state, "note:b")).toBe(state);
    const left = nav({ splitKey: "note:b", focusedPane: "left" });
    expect(routeOpenNav(left, "note:a")).toBe(left);
  });
});

describe("clearSplit / focusPane / toggleSplit", () => {
  it("closes the split and returns focus to the left pane", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = clearSplitNav(state);
    expect(next.splitKey).toBeNull();
    expect(next.focusedPane).toBe("left");
    expect(next.activeKey).toBe("note:a");
    expect(next.tabs).toBe(state.tabs);
  });

  it("clearing an unsplit state is a no-op", () => {
    const state = nav();
    expect(clearSplitNav(state)).toBe(state);
  });

  it("focusPane right only works while split", () => {
    const state = nav();
    expect(focusPaneNav(state, "right")).toBe(state);
    const split = nav({ splitKey: "note:b", focusedPane: "left" });
    expect(focusPaneNav(split, "right").focusedPane).toBe("right");
    expect(focusPaneNav(split, "left")).toBe(split);
  });

  it("toggleSplitRight splits with the previous tab on the right and keeps focus left", () => {
    const next = toggleSplitNav(nav());
    expect(next.activeKey).toBe("note:a");
    expect(next.splitKey).toBe("lexicon");
    expect(next.focusedPane).toBe("left");
  });

  it("toggleSplitRight falls back to the next tab when the active tab is first", () => {
    const next = toggleSplitNav(nav({ activeKey: "home" }));
    expect(next.splitKey).toBe("explore");
  });

  it("toggleSplitRight closes an open split", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = toggleSplitNav(state);
    expect(next.splitKey).toBeNull();
    expect(next.focusedPane).toBe("left");
  });
});

describe("activateTabNav (tab strip clicks)", () => {
  it("selects a left-pane tab and focuses the left pane", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = activateTabNav(state, "note:a");
    expect(next.activeKey).toBe("note:a");
    expect(next.focusedPane).toBe("left");
    expect(next.splitKey).toBe("note:b");
  });

  it("focuses the right pane when its tab is clicked in the strip", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    const next = activateTabNav(state, "note:b");
    expect(next.focusedPane).toBe("right");
    expect(next.activeKey).toBe("note:a");
    expect(next.splitKey).toBe("note:b");
  });

  it("selects a tab without a split", () => {
    const next = activateTabNav(nav(), "library");
    expect(next.activeKey).toBe("library");
    expect(next.splitKey).toBeNull();
  });
});

describe("moveToOtherPane / dropTabOnPane", () => {
  it("opens to the right when there is no split", () => {
    const next = moveToOtherPaneNav(nav(), "note:b");
    expect(next.splitKey).toBe("note:b");
    expect(next.focusedPane).toBe("right");
  });

  it("moves the right tab to the left pane (swap)", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = moveToOtherPaneNav(state, "note:b");
    expect(next.activeKey).toBe("note:b");
    expect(next.splitKey).toBe("note:a");
    expect(next.focusedPane).toBe("left");
  });

  it("moves the left tab to the right pane (swap)", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    const next = moveToOtherPaneNav(state, "note:a");
    expect(next.activeKey).toBe("note:b");
    expect(next.splitKey).toBe("note:a");
    expect(next.focusedPane).toBe("right");
  });

  it("moves a hidden strip tab into the right pane", () => {
    const state = nav({ tabs: [...BASE, NOTE_A, NOTE_B, NOTE_C], splitKey: "note:b", focusedPane: "left" });
    const next = moveToOtherPaneNav(state, "note:c");
    expect(next.splitKey).toBe("note:c");
    expect(next.activeKey).toBe("note:a");
    expect(next.focusedPane).toBe("right");
  });

  it("dropping on the right half splits there", () => {
    const next = dropTabOnPaneNav(nav(), "note:b", "right");
    expect(next.splitKey).toBe("note:b");
    expect(next.focusedPane).toBe("right");
  });

  it("dropping on the left half makes it the left tab", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = dropTabOnPaneNav(state, "note:a", "left");
    expect(next.activeKey).toBe("note:a");
    expect(next.focusedPane).toBe("left");
  });

  it("dropping the right tab on the left half swaps it across", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = dropTabOnPaneNav(state, "note:b", "left");
    expect(next.activeKey).toBe("note:b");
    expect(next.splitKey).toBe("note:a");
    expect(next.focusedPane).toBe("left");
  });
});

describe("closeTabNav", () => {
  it("closing the right pane's tab closes the split and keeps the left tab", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = closeTabNav(state, "note:b");
    expect(next.splitKey).toBeNull();
    expect(next.focusedPane).toBe("left");
    expect(next.activeKey).toBe("note:a");
    expect(next.tabs.map((t) => t.key)).not.toContain("note:b");
  });

  it("closing the left tab falls back to the nearest tab, skipping the right pane's tab", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    const next = closeTabNav(state, "note:a");
    expect(next.activeKey).toBe("lexicon");
    expect(next.splitKey).toBe("note:b");
    expect(next.focusedPane).toBe("left");
  });

  it("closing the left tab falls back to the remaining tab and keeps the right pane", () => {
    const state: NavState = {
      tabs: [HOME, NOTE_A, NOTE_B],
      activeKey: "note:a",
      splitKey: "note:b",
      focusedPane: "left",
    };
    const next = closeTabNav(state, "note:a");
    expect(next.activeKey).toBe("home");
    expect(next.splitKey).toBe("note:b");
    expect(next.focusedPane).toBe("left");
  });

  it("closing the last non-split tab promotes the right tab and clears the split", () => {
    const state: NavState = {
      tabs: [NOTE_A, NOTE_B],
      activeKey: "note:a",
      splitKey: "note:b",
      focusedPane: "left",
    };
    const next = closeTabNav(state, "note:a");
    expect(next.activeKey).toBe("note:b");
    expect(next.splitKey).toBeNull();
    expect(next.focusedPane).toBe("left");
  });

  it("closing the right tab keeps the left fallback clean when closing the left tab too", () => {
    const state: NavState = {
      tabs: [HOME, NOTE_A, NOTE_B],
      activeKey: "note:a",
      splitKey: "note:b",
      focusedPane: "left",
    };
    const withoutB = closeTabNav(state, "note:b");
    expect(withoutB.splitKey).toBeNull();
    const next = closeTabNav(withoutB, "note:a");
    expect(next.activeKey).toBe("home");
    expect(next.splitKey).toBeNull();
  });

  it("closing a pinned tab is a no-op", () => {
    const state = nav();
    expect(closeTabNav(state, "home")).toBe(state);
  });

  it("closing a hidden tab keeps the split intact", () => {
    const state: NavState = {
      tabs: [...BASE, NOTE_A, NOTE_B, NOTE_C],
      activeKey: "note:a",
      splitKey: "note:b",
      focusedPane: "right",
    };
    const next = closeTabNav(state, "note:c");
    expect(next.activeKey).toBe("note:a");
    expect(next.splitKey).toBe("note:b");
    expect(next.focusedPane).toBe("right");
  });
});

describe("cycleTabNav", () => {
  it("cycles all tabs without a split", () => {
    const next = cycleTabNav(nav(), 1);
    expect(next.activeKey).toBe("note:b");
  });

  it("cycles only the focused pane's ring while split", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    const next = cycleTabNav(state, 1);
    expect(next.activeKey).toBe("home");
    expect(next.splitKey).toBe("note:b");
  });

  it("cycles the right pane's tab when the right pane is focused", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    const next = cycleTabNav(state, -1);
    expect(next.splitKey).toBe("lexicon");
    expect(next.activeKey).toBe("note:a");
    expect(next.focusedPane).toBe("right");
  });
});

describe("pane helpers", () => {
  it("reports which pane a tab lives in", () => {
    const state = nav({ splitKey: "note:b", focusedPane: "left" });
    expect(paneOfTab(state, "note:b")).toBe("right");
    expect(paneOfTab(state, "note:a")).toBe("left");
    expect(paneTab(state, "left")?.key).toBe("note:a");
    expect(paneTab(state, "right")?.key).toBe("note:b");
    expect(paneTab(nav(), "right")).toBeNull();
  });
});

describe("persistence", () => {
  it("round-trips the split layout through storage", () => {
    const store = new MemoryStorage();
    const state = nav({ splitKey: "note:b", focusedPane: "right" });
    saveSplitLayout(state, store);
    const raw = store.getItem(SPLIT_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const layout = loadSplitLayout(store);
    expect(layout?.leftTab.key).toBe("note:a");
    expect(layout?.rightTab.key).toBe("note:b");
    expect(layout?.focusedPane).toBe("right");
  });

  it("removes the stored layout when there is no split", () => {
    const store = new MemoryStorage();
    saveSplitLayout(nav({ splitKey: "note:b" }), store);
    expect(store.getItem(SPLIT_STORAGE_KEY)).toBeTruthy();
    saveSplitLayout(nav(), store);
    expect(store.getItem(SPLIT_STORAGE_KEY)).toBeNull();
    clearSplitLayout(store);
    expect(loadSplitLayout(store)).toBeNull();
  });

  it("restores the split layout onto the base tabs after a reload", () => {
    const store = new MemoryStorage();
    const state = nav({ splitKey: "source:s1", focusedPane: "right" });
    const withSource = withTabNav(state, SOURCE);
    saveSplitLayout(withSource, store);
    const layout = loadSplitLayout(store)!;
    const restored = restoreSplitNav(BASE, layout);
    expect(restored.activeKey).toBe("note:a");
    expect(restored.splitKey).toBe("source:s1");
    expect(restored.focusedPane).toBe("right");
    expect(restored.tabs.map((t) => t.key)).toEqual([...BASE.map((t) => t.key), "note:a", "source:s1"]);
    const left = restored.tabs.find((t) => t.key === "note:a")!;
    expect(left.kind).toBe("note");
    expect(left.noteId).toBe("a");
  });

  it("restores the focused pane and keeps the base tab definitions", () => {
    const store = new MemoryStorage();
    const state = nav({ activeKey: "library", splitKey: "note:b", focusedPane: "left" });
    saveSplitLayout(state, store);
    const restored = restoreSplitNav(BASE, loadSplitLayout(store)!);
    expect(restored.activeKey).toBe("library");
    expect(restored.splitKey).toBe("note:b");
    expect(restored.tabs.find((t) => t.key === "library")?.closable).toBe(false);
    expect(restored.tabs).toHaveLength(BASE.length + 1);
  });

  it("rejects corrupt or inconsistent layouts", () => {
    const store = new MemoryStorage();
    store.setItem(SPLIT_STORAGE_KEY, "{not json");
    expect(loadSplitLayout(store)).toBeNull();
    store.setItem(SPLIT_STORAGE_KEY, JSON.stringify({ leftTab: NOTE_A, rightTab: NOTE_A, focusedPane: "left" }));
    expect(loadSplitLayout(store)).toBeNull();
    store.setItem(SPLIT_STORAGE_KEY, JSON.stringify({ leftTab: { key: "note:x", kind: "note", title: "X" }, rightTab: NOTE_B }));
    expect(loadSplitLayout(store)).toBeNull();
    store.setItem(SPLIT_STORAGE_KEY, JSON.stringify({ leftTab: { key: "weird", kind: "nope", title: "X" }, rightTab: NOTE_B }));
    expect(loadSplitLayout(store)).toBeNull();
  });

  it("persists the split ratio and clamps it", () => {
    const store = new MemoryStorage();
    expect(loadSplitRatio(store)).toBe(SPLIT_RATIO_DEFAULT);
    saveSplitRatio(0.62, store);
    expect(store.getItem(SPLIT_RATIO_KEY)).toBe("0.62");
    expect(loadSplitRatio(store)).toBe(0.62);
    saveSplitRatio(5, store);
    expect(loadSplitRatio(store)).toBe(SPLIT_RATIO_MAX);
    saveSplitRatio(-1, store);
    expect(loadSplitRatio(store)).toBe(SPLIT_RATIO_MIN);
    store.setItem(SPLIT_RATIO_KEY, "nope");
    expect(loadSplitRatio(store)).toBe(SPLIT_RATIO_DEFAULT);
  });
});

describe("clampSplitRatio", () => {
  it("keeps both panes at least the minimum width when the container can fit them", () => {
    // 1193px pane area: 360px minimum is ~0.302 of the width.
    const min = 360 / 1193;
    expect(clampSplitRatio(0.01, 1193)).toBeCloseTo(min, 5);
    expect(clampSplitRatio(0.99, 1193)).toBeCloseTo(1 - min, 5);
    expect(clampSplitRatio(0.5, 1193)).toBe(0.5);
  });

  it("falls back to an even split when the container is too narrow for two minimum panes", () => {
    expect(clampSplitRatio(0.2, 600)).toBe(0.5);
    expect(clampSplitRatio(0.2, 0)).toBe(0.2);
  });
});

describe("dropMissingNoteTabs (a restored or vanished note leaves no dead tab)", () => {
  it("keeps every note tab whose note is still in the vault", () => {
    const state = nav();
    const { nav: next, closed } = dropMissingNoteTabs(state, ["a", "b"]);
    expect(closed).toEqual([]);
    expect(next).toBe(state);
    expect(next.tabs.map((t) => t.key)).toEqual([...BASE.map((t) => t.key), "note:a", "note:b"]);
  });

  it("closes only the note whose note is gone and lands the active pane on a real tab", () => {
    const state = nav({ activeKey: "note:b" });
    const { nav: next, closed } = dropMissingNoteTabs(state, ["a"]);
    expect(closed.map((t) => t.key)).toEqual(["note:b"]);
    expect(next.tabs.map((t) => t.key)).toEqual([...BASE.map((t) => t.key), "note:a"]);
    expect(next.tabs.some((t) => t.key === next.activeKey)).toBe(true);
    expect(next.activeKey).toBe("note:a");
  });

  it("falls back to the pinned surfaces when every restored note is missing", () => {
    const state = nav({ activeKey: "note:a", splitKey: "note:b" });
    const { nav: next, closed } = dropMissingNoteTabs(state, []);
    expect(closed.map((t) => t.key)).toEqual(["note:a", "note:b"]);
    expect(next.tabs.every((t) => t.kind !== "note")).toBe(true);
    expect(next.splitKey).toBeNull();
    expect(next.tabs.some((t) => t.key === next.activeKey)).toBe(true);
  });

  it("never touches boards, sources or surfaces that share the strip", () => {
    const state = nav({ tabs: [...BASE, SOURCE, NOTE_C], activeKey: "source:s1" });
    const { nav: next, closed } = dropMissingNoteTabs(state, []);
    expect(closed.map((t) => t.key)).toEqual(["note:c"]);
    expect(next.tabs.some((t) => t.key === "source:s1")).toBe(true);
    expect(next.activeKey).toBe("source:s1");
  });
});
