// Side-by-side panes: the left pane shows the active tab, the right pane shows
// the split tab. Every transition here is pure so the store and the tests share
// one definition of how focus, opening, closing and swapping behave.

import type { NoteMode } from "./navigation";
import type { Tab, TabKind } from "./store";

export type Pane = "left" | "right";

export interface NavState {
  tabs: Tab[];
  activeKey: string;
  splitKey: string | null;
  focusedPane: Pane;
}

export interface SplitLayout {
  leftTab: Tab;
  rightTab: Tab;
  focusedPane: Pane;
}

export const SPLIT_MIN_PANE = 360;
export const SPLIT_RATIO_DEFAULT = 0.5;
export const SPLIT_RATIO_MIN = 0.15;
export const SPLIT_RATIO_MAX = 0.85;
export const SPLIT_STORAGE_KEY = "aswattha.split";
export const SPLIT_RATIO_KEY = "aswattha.splitRatio";

const TAB_KINDS: ReadonlySet<string> = new Set<TabKind>([
  "home",
  "explore",
  "think",
  "note",
  "settings",
  "board",
  "practice",
  "wizard",
  "library",
  "lexicon",
  "source",
  "concept",
  "folder",
  "input",
  "life",
  "internet",
]);

const LEGACY_NOTE_TOOLS: ReadonlySet<string> = new Set(["history", "cultivate", "reader"]);

export function clampStoredRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SPLIT_RATIO_DEFAULT;
  const bounded = Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, ratio));
  return Math.round(bounded * 1000) / 1000;
}

// Fraction of the pane area given to the left pane. Clamped so neither pane is
// narrower than `minPane` whenever the container can hold both; when it cannot,
// the panes fall back to an even split.
export function clampSplitRatio(ratio: number, paneAreaWidth: number, minPane = SPLIT_MIN_PANE): number {
  const base = Number.isFinite(ratio) ? clampStoredRatio(ratio) : SPLIT_RATIO_DEFAULT;
  if (!Number.isFinite(paneAreaWidth) || paneAreaWidth <= 0) return base;
  if (paneAreaWidth <= minPane * 2) return SPLIT_RATIO_DEFAULT;
  const minRatio = minPane / paneAreaWidth;
  const maxRatio = 1 - minRatio;
  return Math.min(maxRatio, Math.max(minRatio, base));
}

export function paneTab(nav: NavState, pane: Pane): Tab | null {
  if (pane === "right") return nav.splitKey ? (nav.tabs.find((t) => t.key === nav.splitKey) ?? null) : null;
  return nav.tabs.find((t) => t.key === nav.activeKey) ?? null;
}

export function paneOfTab(nav: NavState, key: string): Pane {
  return nav.splitKey !== null && key === nav.splitKey ? "right" : "left";
}

function neighborTab(tabs: Tab[], key: string, dir: 1 | -1, exclude?: string | null): Tab | null {
  const idx = tabs.findIndex((t) => t.key === key);
  if (idx === -1) return null;
  for (let i = idx + dir; i >= 0 && i < tabs.length; i += dir) {
    const cand = tabs[i];
    if (cand.key === key || (exclude && cand.key === exclude)) continue;
    return cand;
  }
  return null;
}

// Adds a tab if missing, or retitles an existing one when asked.
export function withTabNav(nav: NavState, tab: Tab, updateTitle = true): NavState {
  const existing = nav.tabs.find((t) => t.key === tab.key);
  if (existing) {
    if (!updateTitle || existing.title === tab.title) return nav;
    return { ...nav, tabs: nav.tabs.map((t) => (t.key === tab.key ? { ...t, title: tab.title } : t)) };
  }
  return { ...nav, tabs: [...nav.tabs, tab] };
}

export function retitleTabNav(nav: NavState, key: string, title: string): NavState {
  const cur = nav.tabs.find((t) => t.key === key);
  if (!cur || cur.title === title) return nav;
  return { ...nav, tabs: nav.tabs.map((t) => (t.key === key ? { ...t, title } : t)) };
}

export function focusPaneNav(nav: NavState, pane: Pane): NavState {
  if (pane === "right" && nav.splitKey === null) return nav;
  if (nav.focusedPane === pane) return nav;
  return { ...nav, focusedPane: pane };
}

// "Open to the right": show `key` in the right pane and focus it. If `key` is
// already the left pane's tab it moves across (the old right tab, or the
// neighbouring tab when there was no split, takes the left pane).
export function splitWithNav(nav: NavState, key: string): NavState {
  const tab = nav.tabs.find((t) => t.key === key);
  if (!tab) return nav;
  if (nav.splitKey === key) return nav.focusedPane === "right" ? nav : { ...nav, focusedPane: "right" };
  if (key === nav.activeKey) {
    const nextLeft =
      nav.splitKey !== null
        ? nav.splitKey
        : (neighborTab(nav.tabs, key, -1) ?? neighborTab(nav.tabs, key, 1))?.key ?? null;
    if (!nextLeft) return nav;
    return { ...nav, activeKey: nextLeft, splitKey: key, focusedPane: "right" };
  }
  return { ...nav, splitKey: key, focusedPane: "right" };
}

export function clearSplitNav(nav: NavState): NavState {
  if (nav.splitKey === null && nav.focusedPane === "left") return nav;
  return { ...nav, splitKey: null, focusedPane: "left" };
}

// Ctrl+\ / "Split right": split with the previous tab (or next tab in the
// strip) on the right, leaving the active tab on the left and keeping focus
// there. When a split is open it closes it.
export function toggleSplitNav(nav: NavState): NavState {
  if (nav.splitKey !== null) return clearSplitNav(nav);
  const pick = neighborTab(nav.tabs, nav.activeKey, -1) ?? neighborTab(nav.tabs, nav.activeKey, 1);
  if (!pick) return nav;
  return { ...nav, splitKey: pick.key, focusedPane: "left" };
}

// Selecting an existing tab in the strip: the right pane's tab focuses the
// right pane; any other tab becomes the left pane's tab and takes focus.
export function activateTabNav(nav: NavState, key: string): NavState {
  const tab = nav.tabs.find((t) => t.key === key);
  if (!tab) return nav;
  if (nav.splitKey !== null && key === nav.splitKey) {
    return nav.focusedPane === "right" ? nav : { ...nav, focusedPane: "right" };
  }
  if (nav.activeKey === key && nav.focusedPane === "left") return nav;
  return { ...nav, activeKey: key, focusedPane: "left" };
}

// Opening a tab (note, source, board, history, surface): targets the focused
// pane. When the tab is already shown in the other pane the two panes swap so
// the same tab is never on both sides.
export function routeOpenNav(nav: NavState, key: string): NavState {
  const tab = nav.tabs.find((t) => t.key === key);
  if (!tab) return nav;
  if (nav.splitKey !== null) {
    if (nav.focusedPane === "right") {
      if (key === nav.splitKey) return nav;
      if (key === nav.activeKey) return { ...nav, activeKey: nav.splitKey, splitKey: key };
      return { ...nav, splitKey: key };
    }
    if (key === nav.activeKey) return nav;
    if (key === nav.splitKey) return { ...nav, activeKey: key, splitKey: nav.activeKey };
    return { ...nav, activeKey: key };
  }
  if (nav.activeKey === key) return nav;
  return { ...nav, activeKey: key };
}

// "Move to other pane" from the tab context menu.
export function moveToOtherPaneNav(nav: NavState, key: string): NavState {
  const tab = nav.tabs.find((t) => t.key === key);
  if (!tab) return nav;
  if (nav.splitKey === null) return splitWithNav(nav, key);
  if (key === nav.splitKey) {
    return { ...nav, activeKey: key, splitKey: nav.activeKey, focusedPane: "left" };
  }
  if (key === nav.activeKey) {
    return { ...nav, activeKey: nav.splitKey, splitKey: key, focusedPane: "right" };
  }
  return { ...nav, splitKey: key, focusedPane: "right" };
}

// Dropping a dragged tab on the left or right half of the main area.
export function dropTabOnPaneNav(nav: NavState, key: string, pane: Pane): NavState {
  const tab = nav.tabs.find((t) => t.key === key);
  if (!tab) return nav;
  if (pane === "right") return splitWithNav(nav, key);
  if (nav.splitKey === key) {
    return { ...nav, activeKey: key, splitKey: nav.activeKey, focusedPane: "left" };
  }
  if (nav.activeKey === key) return nav.focusedPane === "left" ? nav : { ...nav, focusedPane: "left" };
  return { ...nav, activeKey: key, focusedPane: "left" };
}

export function closeTabNav(nav: NavState, key: string): NavState {
  const idx = nav.tabs.findIndex((t) => t.key === key);
  if (idx === -1) return nav;
  const tab = nav.tabs[idx];
  if (!tab.closable) return nav;
  const tabs = nav.tabs.filter((t) => t.key !== key);
  let activeKey = nav.activeKey;
  let splitKey = nav.splitKey;
  let focusedPane = nav.focusedPane;
  if (splitKey === key) {
    splitKey = null;
    focusedPane = "left";
  } else if (activeKey === key) {
    const candidates: Tab[] = [];
    for (let i = idx; i < tabs.length; i++) candidates.push(tabs[i]);
    for (let i = idx - 1; i >= 0; i--) candidates.push(tabs[i]);
    const fallback = candidates.find((t) => t.key !== splitKey);
    if (fallback) {
      activeKey = fallback.key;
    } else if (splitKey !== null) {
      activeKey = splitKey;
      splitKey = null;
      focusedPane = "left";
    } else {
      activeKey = "home";
    }
  }
  return { ...nav, tabs, activeKey, splitKey, focusedPane };
}

// Note tabs whose note is no longer in the vault (deleted on disk, dropped by
// a reload, or a restored tab from before the note was gone). Only note tabs
// can go missing: boards, sources and the pinned surfaces keep their own keys.
export function missingNoteTabs(tabs: Tab[], noteIds: Iterable<string>): Tab[] {
  const known = new Set(noteIds);
  return tabs.filter((t) => t.kind === "note" && !!t.noteId && !known.has(t.noteId));
}

// Closes those tabs and leaves the panes on a tab that is really there, so a
// missing note never renders as a broken tab or an error notice.
export function dropMissingNoteTabs(
  nav: NavState,
  noteIds: Iterable<string>,
): { nav: NavState; closed: Tab[] } {
  const closed = missingNoteTabs(nav.tabs, noteIds);
  if (closed.length === 0) return { nav, closed };
  let next = nav;
  for (const tab of closed) next = closeTabNav(next, tab.key);
  return { nav: next, closed };
}

// Ctrl+Tab cycles the tabs of the focused pane.
export function cycleTabNav(nav: NavState, dir: 1 | -1): NavState {
  if (nav.tabs.length === 0) return nav;
  const inRight = nav.splitKey !== null && nav.focusedPane === "right";
  const ring = nav.splitKey !== null ? nav.tabs.filter((t) => t.key !== (inRight ? nav.activeKey : nav.splitKey)) : nav.tabs;
  if (ring.length === 0) return nav;
  const curKey = inRight ? nav.splitKey! : nav.activeKey;
  const idx = ring.findIndex((t) => t.key === curKey);
  if (idx === -1) return nav;
  const next = ring[(idx + dir + ring.length) % ring.length];
  if (next.key === curKey) return nav;
  if (inRight) return { ...nav, splitKey: next.key };
  return { ...nav, activeKey: next.key, focusedPane: "left" };
}

// A saved layout from before the note sub-modes were folded into the note tab
// can still hold a "history:" / "cultivate:" / "reader:" tab. It degrades to
// the note itself, carrying the mode it was showing.
function legacyNoteMode(raw: Record<string, unknown>): NoteMode | null {
  if (typeof raw.kind !== "string" || !LEGACY_NOTE_TOOLS.has(raw.kind)) return null;
  return raw.kind as NoteMode;
}

function validTab(raw: unknown): Tab | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.key !== "string" || !t.key) return null;
  if (typeof t.title !== "string") return null;
  const legacyMode = legacyNoteMode(t);
  if (legacyMode) {
    if (typeof t.noteId !== "string" || !t.noteId) return null;
    return {
      key: `note:${t.noteId}`,
      kind: "note",
      noteId: t.noteId,
      noteMode: legacyMode,
      title: t.title.replace(/^(History|Cultivate|Reader) · /, "") || "Note",
      closable: t.closable !== false,
    };
  }
  if (typeof t.kind !== "string" || !TAB_KINDS.has(t.kind)) return null;
  const kind = t.kind as TabKind;
  const tab: Tab = { key: t.key, kind, title: t.title, closable: t.closable !== false };
  if (kind === "note") {
    if (typeof t.noteId !== "string" || !t.noteId) return null;
    tab.noteId = t.noteId;
  } else if (kind === "board") {
    if (typeof t.boardId === "string" && t.boardId) tab.boardId = t.boardId;
    else if (t.key !== "board") return null;
  } else if (kind === "source") {
    if (typeof t.sourceId !== "string" || !t.sourceId) return null;
    tab.sourceId = t.sourceId;
  } else if (kind === "concept") {
    if (typeof t.conceptId !== "string" || !t.conceptId) return null;
    tab.conceptId = t.conceptId;
  } else if (kind === "folder") {
    if (typeof t.folderPath !== "string") return null;
    tab.folderPath = t.folderPath;
  } else if (t.key !== kind) {
    return null;
  }
  return tab;
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSplitLayout(storage?: Storage): SplitLayout | null {
  try {
    const store = storage ?? defaultStorage();
    if (!store) return null;
    const raw = store.getItem(SPLIT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const leftTab = validTab(parsed.leftTab);
    const rightTab = validTab(parsed.rightTab);
    if (!leftTab || !rightTab || leftTab.key === rightTab.key) return null;
    return {
      leftTab,
      rightTab,
      focusedPane: parsed.focusedPane === "right" ? "right" : "left",
    };
  } catch {
    return null;
  }
}

export function saveSplitLayout(nav: NavState, storage?: Storage): void {
  try {
    const store = storage ?? defaultStorage();
    if (!store) return;
    const leftTab = nav.tabs.find((t) => t.key === nav.activeKey);
    const rightTab = nav.splitKey ? nav.tabs.find((t) => t.key === nav.splitKey) : undefined;
    if (!leftTab || !rightTab) {
      store.removeItem(SPLIT_STORAGE_KEY);
      return;
    }
    const layout: SplitLayout = { leftTab, rightTab, focusedPane: nav.focusedPane };
    store.setItem(SPLIT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    /* ignore */
  }
}

export function clearSplitLayout(storage?: Storage): void {
  try {
    const store = storage ?? defaultStorage();
    if (store) store.removeItem(SPLIT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function loadSplitRatio(storage?: Storage): number {
  try {
    const store = storage ?? defaultStorage();
    if (!store) return SPLIT_RATIO_DEFAULT;
    const raw = store.getItem(SPLIT_RATIO_KEY);
    if (raw === null) return SPLIT_RATIO_DEFAULT;
    const n = Number(raw);
    if (!Number.isFinite(n)) return SPLIT_RATIO_DEFAULT;
    return clampStoredRatio(n);
  } catch {
    return SPLIT_RATIO_DEFAULT;
  }
}

export function saveSplitRatio(ratio: number, storage?: Storage): void {
  try {
    const store = storage ?? defaultStorage();
    if (store) store.setItem(SPLIT_RATIO_KEY, String(clampStoredRatio(ratio)));
  } catch {
    /* ignore */
  }
}

// Rebuilds the navigation state after a reload: the pinned base tabs plus the
// two tabs that were on screen, with the split restored.
export function restoreSplitNav(baseTabs: Tab[], layout: SplitLayout): NavState {
  const tabs = baseTabs.slice();
  for (const tab of [layout.leftTab, layout.rightTab]) {
    if (!tabs.some((t) => t.key === tab.key)) tabs.push({ ...tab });
  }
  const activeKey = tabs.some((t) => t.key === layout.leftTab.key) ? layout.leftTab.key : (tabs[0]?.key ?? "home");
  let splitKey: string | null = tabs.some((t) => t.key === layout.rightTab.key) ? layout.rightTab.key : null;
  if (splitKey === activeKey) splitKey = null;
  return {
    tabs,
    activeKey,
    splitKey,
    focusedPane: splitKey ? layout.focusedPane : "left",
  };
}
