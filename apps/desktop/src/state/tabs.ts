// Tab strip: order, grouping and their persistence. Pure functions so the
// store, the title bar and the tests share one definition of the strip.

import type { Tab } from "./store";

export const GROUP_COLORS = ["sky", "violet", "amber", "green", "rose", "accent"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

export interface TabGroup {
  id: string;
  name: string;
  color: GroupColor;
  collapsed: boolean;
  keys: string[];
}

export interface StripLayout {
  order: string[];
  groups: TabGroup[];
}

export interface StripRun {
  group: TabGroup | null;
  tabs: Tab[];
}

export const TABS_STORAGE_KEY = "aswattha.tabs.v1";
export const OPEN_TABS_KEY = "aswattha.opentabs.v1";

const TAB_KINDS = new Set([
  "home", "explore", "think", "note", "settings", "board", "practice", "wizard", "library", "lexicon", "voice", "source",
  "concept", "folder", "input", "life", "internet", "youtube", "essay",
]);

export interface OpenTabs {
  tabs: Tab[];
  activeKey: string;
}

// Moves a tab so it sits before `insertBefore` (0…tabs.length) in the strip.
export function moveTab(tabs: Tab[], key: string, insertBefore: number): Tab[] {
  const from = tabs.findIndex((t) => t.key === key);
  if (from === -1) return tabs;
  const at = Math.max(0, Math.min(tabs.length, insertBefore));
  const to = at > from ? at - 1 : at;
  if (to === from) return tabs;
  const next = tabs.slice();
  const [tab] = next.splice(from, 1);
  next.splice(to, 0, tab);
  return next;
}

// Moves a tab one position left or right (keyboard reorder).
export function moveTabBy(tabs: Tab[], key: string, dir: 1 | -1): Tab[] {
  const from = tabs.findIndex((t) => t.key === key);
  if (from === -1) return tabs;
  return moveTab(tabs, key, from + dir + (dir > 0 ? 1 : 0));
}

// Rebuilds the strip order from a stored order list: known keys first in that
// order, anything newer keeps its natural place at the end.
export function applyOrder(tabs: Tab[], order: string[]): Tab[] {
  if (!order || order.length === 0) return tabs;
  const rank = new Map(order.map((k, i) => [k, i]));
  return tabs.slice().sort((a, b) => {
    const ra = rank.has(a.key) ? rank.get(a.key)! : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b.key) ? rank.get(b.key)! : Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}

function runLengths(indices: number[]): number[][] {
  const runs: number[][] = [];
  for (const i of indices) {
    const last = runs[runs.length - 1];
    if (last && i === last[last.length - 1] + 1) last.push(i);
    else runs.push([i]);
  }
  return runs;
}

// A group holds one contiguous run of the strip. After a reorder the group
// keeps its longest run and sheds tabs dragged out of it; empty groups go.
export function reconcileGroups(tabs: Tab[], groups: TabGroup[]): TabGroup[] {
  if (groups.length === 0) return groups;
  const index = new Map(tabs.map((t, i) => [t.key, i]));
  const claimed = new Set<string>();
  const out: TabGroup[] = [];
  for (const g of groups) {
    const idxs = g.keys
      .filter((k) => index.has(k))
      .map((k) => index.get(k)!)
      .sort((a, b) => a - b);
    if (idxs.length === 0) continue;
    const runs = runLengths(idxs);
    const keep = runs.reduce((best, r) => (r.length > best.length ? r : best), runs[0]);
    const keys = keep.map((i) => tabs[i].key).filter((k) => !claimed.has(k));
    if (keys.length === 0) continue;
    for (const k of keys) claimed.add(k);
    out.push({ ...g, keys });
  }
  return out;
}

// Pulls a group's tabs together so the group reads as one run in the strip.
export function packGroup(tabs: Tab[], keys: string[]): Tab[] {
  const members = new Set(keys);
  const grouped = tabs.filter((t) => members.has(t.key));
  if (grouped.length <= 1) return tabs;
  const firstIdx = tabs.findIndex((t) => members.has(t.key));
  const before = tabs.slice(0, firstIdx).filter((t) => !members.has(t.key));
  const after = tabs.filter((t) => !members.has(t.key)).slice(before.length);
  return [...before, ...grouped, ...after];
}

export function groupOfKey(groups: TabGroup[], key: string): TabGroup | null {
  return groups.find((g) => g.keys.includes(key)) ?? null;
}

export function nextGroupNumber(groups: TabGroup[]): number {
  let n = 1;
  for (const g of groups) {
    const m = /^Group (\d+)$/.exec(g.name);
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  return n;
}

// Creates a group out of the given tabs (in strip order). Tabs already in a
// group leave it; the new group takes the next name and the next hue.
export function createGroup(tabs: Tab[], groups: TabGroup[], keys: string[], id?: string): TabGroup[] {
  const wanted = tabs.filter((t) => keys.includes(t.key)).map((t) => t.key);
  if (wanted.length < 2) return groups;
  const rest = groups
    .map((g) => ({ ...g, keys: g.keys.filter((k) => !wanted.includes(k)) }))
    .filter((g) => g.keys.length > 0);
  const group: TabGroup = {
    id: id ?? `g_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    name: `Group ${nextGroupNumber(rest)}`,
    color: GROUP_COLORS[rest.length % GROUP_COLORS.length],
    collapsed: false,
    keys: wanted,
  };
  return [...rest, group];
}

export function renameGroup(groups: TabGroup[], id: string, name: string): TabGroup[] {
  const clean = name.trim() || "Group";
  return groups.map((g) => (g.id === id ? { ...g, name: clean } : g));
}

export function setGroupColor(groups: TabGroup[], id: string, color: GroupColor): TabGroup[] {
  return groups.map((g) => (g.id === id ? { ...g, color } : g));
}

export function cycleGroupColor(groups: TabGroup[], id: string): TabGroup[] {
  return groups.map((g) => {
    if (g.id !== id) return g;
    const i = GROUP_COLORS.indexOf(g.color);
    return { ...g, color: GROUP_COLORS[(i + 1) % GROUP_COLORS.length] };
  });
}

export function toggleGroupCollapsed(groups: TabGroup[], id: string): TabGroup[] {
  return groups.map((g) => (g.id === id ? { ...g, collapsed: !g.collapsed } : g));
}

export function ungroupTab(groups: TabGroup[], key: string): TabGroup[] {
  return groups
    .map((g) => (g.keys.includes(key) ? { ...g, keys: g.keys.filter((k) => k !== key) } : g))
    .filter((g) => g.keys.length > 0);
}

export function ungroupGroup(groups: TabGroup[], id: string): TabGroup[] {
  return groups.filter((g) => g.id !== id);
}

// Groups the strip for rendering: consecutive tabs of one group become a run.
export function stripRuns(tabs: Tab[], groups: TabGroup[]): StripRun[] {
  const owner = new Map<string, TabGroup>();
  for (const g of groups) for (const k of g.keys) owner.set(k, g);
  const runs: StripRun[] = [];
  for (const t of tabs) {
    const g = owner.get(t.key) ?? null;
    const last = runs[runs.length - 1];
    if (g && last?.group && last.group.id === g.id) last.tabs.push(t);
    else runs.push({ group: g, tabs: [t] });
  }
  return runs;
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function validGroup(raw: unknown): TabGroup | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.id !== "string" || !g.id) return null;
  if (!Array.isArray(g.keys)) return null;
  const keys = g.keys.filter((k): k is string => typeof k === "string");
  if (keys.length === 0) return null;
  const color = GROUP_COLORS.includes(g.color as GroupColor) ? (g.color as GroupColor) : GROUP_COLORS[0];
  return {
    id: g.id,
    name: typeof g.name === "string" && g.name.trim() ? g.name.trim() : "Group",
    color,
    collapsed: g.collapsed === true,
    keys,
  };
}

export function loadStripLayout(storage?: Storage): StripLayout | null {
  try {
    const store = storage ?? defaultStorage();
    if (!store) return null;
    const raw = store.getItem(TABS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const order = Array.isArray(parsed.order) ? parsed.order.filter((k): k is string => typeof k === "string") : [];
    const groups = Array.isArray(parsed.groups)
      ? parsed.groups.map(validGroup).filter((g): g is TabGroup => g !== null)
      : [];
    if (order.length === 0 && groups.length === 0) return null;
    return { order, groups };
  } catch {
    return null;
  }
}

export function saveStripLayout(tabs: Tab[], groups: TabGroup[], storage?: Storage): void {
  try {
    const store = storage ?? defaultStorage();
    if (!store) return;
    const layout: StripLayout = { order: tabs.map((t) => t.key), groups };
    store.setItem(TABS_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    /* ignore */
  }
}


// Which content tabs were open, so a reload lands back where the person was.
// Primary surfaces are rebuilt from BASE_TABS and never stored.
export function saveOpenTabs(tabs: Tab[], activeKey: string, storage?: Storage): void {
  try {
    const store = storage ?? defaultStorage();
    if (!store) return;
    const content = tabs
      .filter((t) => t.closable)
      .map((t) => ({
        key: t.key,
        kind: t.kind,
        title: t.title,
        noteId: t.noteId,
        noteMode: t.noteMode,
        boardId: t.boardId,
        sourceId: t.sourceId,
        conceptId: t.conceptId,
        folderPath: t.folderPath,
        closable: t.closable,
      }));
    const payload: OpenTabs = { tabs: content as Tab[], activeKey };
    store.setItem(OPEN_TABS_KEY, JSON.stringify(payload));
  } catch {
    /* ignore */
  }
}

export function loadOpenTabs(storage?: Storage): OpenTabs | null {
  try {
    const store = storage ?? defaultStorage();
    if (!store) return null;
    const raw = store.getItem(OPEN_TABS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.tabs)) return null;
    const tabs: Tab[] = [];
    for (const item of parsed.tabs) {
      if (!item || typeof item !== "object") continue;
      const t = item as Record<string, unknown>;
      if (typeof t.key !== "string" || !t.key) continue;
      if (typeof t.kind !== "string" || !TAB_KINDS.has(t.kind)) continue;
      tabs.push({
        key: t.key,
        kind: t.kind as Tab["kind"],
        title: typeof t.title === "string" && t.title ? t.title : "Untitled",
        noteId: typeof t.noteId === "string" ? t.noteId : undefined,
        noteMode: typeof t.noteMode === "string" ? (t.noteMode as Tab["noteMode"]) : undefined,
        boardId: typeof t.boardId === "string" ? t.boardId : undefined,
        sourceId: typeof t.sourceId === "string" ? t.sourceId : undefined,
        conceptId: typeof t.conceptId === "string" ? t.conceptId : undefined,
        folderPath: typeof t.folderPath === "string" ? t.folderPath : undefined,
        closable: t.closable !== false,
      });
    }
    const activeKey = typeof parsed.activeKey === "string" ? parsed.activeKey : "";
    return { tabs, activeKey };
  } catch {
    return null;
  }
}
