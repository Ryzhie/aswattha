import { describe, expect, it } from "vitest";
import {
  canGoBack,
  canGoForward,
  closableForKind,
  createHistory,
  currentLocation,
  defaultTabTitle,
  ensureTab,
  goBack,
  goForward,
  HISTORY_LIMIT,
  homeLocation,
  isNoteTool,
  locationFromTab,
  noteModeOf,
  pushLocation,
  sameLocation,
  updateCurrent,
  type NavLocation,
  type NavTab,
} from "../navigation";

const home: NavLocation = homeLocation();
const explore: NavLocation = { tabKey: "explore", kind: "explore", title: "Explore" };
const library: NavLocation = { tabKey: "library", kind: "library", title: "Library" };
const note = (id: string, title = "Note"): NavLocation => ({ tabKey: `note:${id}`, kind: "note", noteId: id, title });
const source = (id: string, title = "Source"): NavLocation => ({ tabKey: `source:${id}`, kind: "source", sourceId: id, title });

const baseTabs: NavTab[] = [
  { key: "home", kind: "home", title: "Home", closable: false },
  { key: "explore", kind: "explore", title: "Explore", closable: false },
  { key: "library", kind: "library", title: "Library", closable: false },
  { key: "lexicon", kind: "lexicon", title: "Lexicon", closable: false },
];

describe("navigation history", () => {
  it("starts on Home with nothing to go back or forward to", () => {
    const s = createHistory();
    expect(s.entries).toEqual([home]);
    expect(s.index).toBe(0);
    expect(canGoBack(s)).toBe(false);
    expect(canGoForward(s)).toBe(false);
    expect(goBack(s)).toBeNull();
    expect(goForward(s)).toBeNull();
    expect(currentLocation(s)).toEqual(home);
  });

  it("A -> B -> Back = A, Forward = B", () => {
    let s = createHistory(home);
    s = pushLocation(s, library);
    expect(canGoBack(s)).toBe(true);
    expect(canGoForward(s)).toBe(false);
    expect(currentLocation(s)).toEqual(library);

    const back = goBack(s);
    expect(back).not.toBeNull();
    expect(back!.target).toEqual(home);
    expect(canGoBack(back!.state)).toBe(false);
    expect(canGoForward(back!.state)).toBe(true);
    s = back!.state;

    const fwd = goForward(s);
    expect(fwd).not.toBeNull();
    expect(fwd!.target).toEqual(library);
    expect(canGoForward(fwd!.state)).toBe(false);
    expect(canGoBack(fwd!.state)).toBe(true);
  });

  it("walks a multi-step trail and re-applies entries without pushing", () => {
    let s = createHistory(home);
    s = pushLocation(s, library);
    s = pushLocation(s, source("src_1", "On specifications"));
    s = pushLocation(s, note("n1", "spec.ma"));

    const back1 = goBack(s)!;
    expect(back1.target.tabKey).toBe("source:src_1");
    const back2 = goBack(back1.state)!;
    expect(back2.target.tabKey).toBe("library");
    const back3 = goBack(back2.state)!;
    expect(back3.target.tabKey).toBe("home");
    expect(goBack(back3.state)).toBeNull();
    expect(back3.state.entries).toHaveLength(4);

    const fwd1 = goForward(back3.state)!;
    expect(fwd1.target.tabKey).toBe("library");
    const fwd2 = goForward(fwd1.state)!;
    expect(fwd2.target.tabKey).toBe("source:src_1");
    const fwd3 = goForward(fwd2.state)!;
    expect(fwd3.target.tabKey).toBe("note:n1");
    expect(goForward(fwd3.state)).toBeNull();
    expect(fwd3.state.entries).toHaveLength(4);
    expect(fwd3.state.index).toBe(3);
  });

  it("a new navigation after Back clears the forward stack", () => {
    let s = createHistory(home);
    s = pushLocation(s, library);
    s = pushLocation(s, source("src_1"));
    s = goBack(s)!.state;
    expect(canGoForward(s)).toBe(true);
    s = pushLocation(s, explore);
    expect(canGoForward(s)).toBe(false);
    expect(s.entries.map((e) => e.tabKey)).toEqual(["home", "library", "explore"]);
    expect(s.index).toBe(2);
    expect(goForward(s)).toBeNull();
  });

  it("dedupes consecutive identical locations and keeps their view state", () => {
    let s = createHistory(home);
    const first = pushLocation(s, library);
    const again = pushLocation(first, { ...library });
    expect(again).toBe(first);
    expect(again.entries).toHaveLength(2);

    s = updateCurrent(again, { scroll: 240 });
    const deduped = pushLocation(s, library);
    expect(deduped.entries).toHaveLength(2);
    expect(deduped.entries[1].scroll).toBe(240);
    expect(deduped.entries[1]).toEqual({ ...library, scroll: 240 });

    s = pushLocation(deduped, note("n1", "spec.ma"));
    s = pushLocation(s, note("n1", "spec.ma"));
    s = pushLocation(s, note("n1", "spec.ma"));
    expect(s.entries.map((e) => e.tabKey)).toEqual(["home", "library", "note:n1"]);
  });

  it("treats different prefills on the same surface as distinct view identities", () => {
    const thinkEmpty: NavLocation = { tabKey: "think", kind: "think", title: "Think", prefill: null };
    const thinkSeeded: NavLocation = { tabKey: "think", kind: "think", title: "Think", prefill: "Why notes die — " };
    expect(sameLocation(thinkEmpty, thinkSeeded)).toBe(false);
    let s = createHistory(home);
    s = pushLocation(s, thinkEmpty);
    s = pushLocation(s, thinkSeeded);
    expect(s.entries).toHaveLength(3);
    const back = goBack(s)!;
    expect(back.target.prefill).toBeNull();
    const back2 = goBack(back.state)!;
    expect(back2.target.tabKey).toBe("home");
  });

  it("keeps the same note open under different tabs distinct only by identity", () => {
    expect(sameLocation(note("n1"), note("n1"))).toBe(true);
    expect(sameLocation(note("n1"), note("n2"))).toBe(false);
    expect(sameLocation(note("n1"), { ...note("n1"), scroll: 99, blockId: "blk_1" })).toBe(true);
    let s = createHistory(home);
    s = pushLocation(s, note("n1"));
    s = pushLocation(s, note("n2"));
    s = goBack(s)!.state;
    expect(currentLocation(s)!.noteId).toBe("n1");
    expect(canGoForward(s)).toBe(true);
  });

  it("reopens a closed tab on Back via ensureTab", () => {
    let s = createHistory(home);
    s = pushLocation(s, note("n1", "spec.ma"));
    s = pushLocation(s, note("n2", "Rebuilding the planner"));
    let tabs = baseTabs.slice();
    for (const loc of s.entries.slice(1)) tabs = ensureTab(tabs, loc).tabs;
    expect(tabs.map((t) => t.key)).toEqual(["home", "explore", "library", "lexicon", "note:n1", "note:n2"]);

    // Close the first note tab (not active), then go Back: the closed tab is recreated.
    const closedN1 = tabs.filter((t) => t.key !== "note:n1");
    const back = goBack(s)!;
    expect(back.target.tabKey).toBe("note:n1");
    const reopened = ensureTab(closedN1, back.target);
    expect(reopened.added).toBe(true);
    expect(reopened.tabs.map((t) => t.key)).toContain("note:n1");
    const tab = reopened.tabs.find((t) => t.key === "note:n1")!;
    expect(tab).toMatchObject({ kind: "note", noteId: "n1", title: "spec.ma", closable: true });

    // Closing the active tab records the fallback as a navigation, so Back
    // lands on the closed tab and reopens it.
    const afterClose = pushLocation(s, note("n1", "spec.ma"));
    expect(afterClose.entries.map((e) => e.tabKey)).toEqual(["home", "note:n1", "note:n2", "note:n1"]);
    const closedN2 = tabs.filter((t) => t.key !== "note:n2");
    const backToClosed = goBack(afterClose)!;
    expect(backToClosed.target.tabKey).toBe("note:n2");
    const reopenedN2 = ensureTab(closedN2, backToClosed.target);
    expect(reopenedN2.added).toBe(true);
    expect(reopenedN2.tabs.find((t) => t.key === "note:n2")).toMatchObject({
      kind: "note",
      noteId: "n2",
      title: "Rebuilding the planner",
      closable: true,
    });

    // Going Back again to a tab that is still open does not duplicate it.
    const back2 = goBack(backToClosed.state)!;
    expect(back2.target.tabKey).toBe("note:n1");
    const still = ensureTab(reopenedN2.tabs, back2.target);
    expect(still.added).toBe(false);
    expect(still.tabs).toBe(reopenedN2.tabs);
  });

  it("restores scroll position and active block recorded when leaving a page", () => {
    let s = createHistory(home);
    s = pushLocation(s, library);
    s = updateCurrent(s, { scroll: 260 });
    s = pushLocation(s, note("n1", "spec.ma"));
    s = updateCurrent(s, { scroll: 148, blockId: "blk_000197" });
    s = pushLocation(s, source("src_1", "On specifications"));
    s = updateCurrent(s, { scroll: 64, blockId: null });

    const back1 = goBack(s)!;
    expect(back1.target).toMatchObject({ tabKey: "note:n1", scroll: 148, blockId: "blk_000197" });
    const back2 = goBack(back1.state)!;
    expect(back2.target).toMatchObject({ tabKey: "library", scroll: 260 });
    expect(back2.target.blockId).toBeUndefined();
    const back3 = goBack(back2.state)!;
    expect(back3.target.tabKey).toBe("home");
    expect(back3.target.scroll).toBeUndefined();

    const fwd1 = goForward(back3.state)!;
    expect(fwd1.target).toMatchObject({ tabKey: "library", scroll: 260 });
    const fwd2 = goForward(fwd1.state)!;
    expect(fwd2.target).toMatchObject({ tabKey: "note:n1", scroll: 148, blockId: "blk_000197" });
    const fwd3 = goForward(fwd2.state)!;
    expect(fwd3.target).toMatchObject({ tabKey: "source:src_1", scroll: 64, blockId: null });
  });

  it("updateCurrent is a no-op when the view state did not change", () => {
    let s = createHistory(home);
    s = pushLocation(s, library);
    s = updateCurrent(s, { scroll: 120 });
    expect(updateCurrent(s, { scroll: 120 })).toBe(s);
    expect(updateCurrent(s, { scroll: 121 }).entries[1].scroll).toBe(121);
  });

  it("bounds the stack to HISTORY_LIMIT entries", () => {
    let s = createHistory(home);
    for (let i = 0; i < HISTORY_LIMIT + 25; i++) s = pushLocation(s, note(`n${i}`));
    expect(s.entries).toHaveLength(HISTORY_LIMIT);
    expect(s.index).toBe(HISTORY_LIMIT - 1);
    expect(currentLocation(s)!.noteId).toBe(`n${HISTORY_LIMIT + 24}`);
    expect(s.entries[0].noteId).toBe("n25");
    expect(canGoBack(s)).toBe(true);
    expect(canGoForward(s)).toBe(false);
  });

  it("builds locations from tabs and knows surface titles and pinning", () => {
    const thinkTab: NavTab = { key: "think", kind: "think", title: "Think", closable: true };
    expect(locationFromTab(thinkTab, "seed")).toEqual({
      tabKey: "think",
      kind: "think",
      title: "Think",
      prefill: "seed",
    });
    expect(locationFromTab(thinkTab)).toEqual({ tabKey: "think", kind: "think", title: "Think", prefill: null });
    const noteTab: NavTab = { key: "note:n1", kind: "note", noteId: "n1", title: "spec.ma", closable: true };
    expect(locationFromTab(noteTab)).toEqual({ tabKey: "note:n1", kind: "note", noteId: "n1", title: "spec.ma" });
    expect(locationFromTab(noteTab).prefill).toBeUndefined();
    const boardTab: NavTab = { key: "board:b1", kind: "board", boardId: "b1", title: "Argument map", closable: true };
    expect(locationFromTab(boardTab)).toMatchObject({ boardId: "b1" });
    const sourceTab: NavTab = { key: "source:s1", kind: "source", sourceId: "s1", title: "Source", closable: true };
    expect(locationFromTab(sourceTab)).toMatchObject({ sourceId: "s1" });

    expect(closableForKind("home")).toBe(false);
    expect(closableForKind("explore")).toBe(false);
    expect(closableForKind("library")).toBe(true);
    expect(closableForKind("note")).toBe(true);
    expect(defaultTabTitle("wizard")).toBe("Flow wizard");
    expect(defaultTabTitle("settings")).toBe("Settings");
  });

  it("carries a note tab's sub-mode as part of its location, so Back returns to Stream", () => {
    const stream: NavLocation = { ...note("n1", "Spec"), noteMode: "stream" };
    const history: NavLocation = { ...note("n1", "Spec"), noteMode: "history" };
    expect(sameLocation(stream, history)).toBe(false);
    expect(sameLocation(stream, { ...note("n1", "Spec") })).toBe(true);

    const pushed = pushLocation(createHistory(stream), history);
    expect(pushed.index).toBe(1);
    const back = goBack(pushed);
    expect(back?.target.noteMode).toBe("stream");
    const forward = back ? goForward(back.state) : null;
    expect(forward?.target.noteMode).toBe("history");
  });

  it("keeps note tools (history, cultivate, reader) inside the note tab", () => {
    expect(isNoteTool("history")).toBe(true);
    expect(isNoteTool("cultivate")).toBe(true);
    expect(isNoteTool("reader")).toBe(true);
    expect(isNoteTool("note")).toBe(false);
    expect(isNoteTool("practice")).toBe(false);

    const noteTab: NavTab = { key: "note:n1", kind: "note", noteId: "n1", title: "Spec", closable: true };
    expect(locationFromTab(noteTab, undefined, "history")).toMatchObject({ kind: "note", noteMode: "history" });
    expect(locationFromTab(noteTab, undefined, undefined).noteMode).toBeUndefined();
    expect(noteModeOf({}, "n1")).toBe("stream");
    expect(noteModeOf({ n1: "cultivate" }, "n1")).toBe("cultivate");
  });
});
