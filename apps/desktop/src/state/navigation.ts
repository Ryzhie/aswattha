// Browser-style Back/Forward history for the app's in-memory navigation.
// A location is the tab key plus the view identity that tab is showing; the
// scroll offset and active block are attached as the user leaves a page.

export type TabKind =
  | "home"
  | "explore"
  | "think"
  | "note"
  | "settings"
  | "board"
  | "practice"
  | "wizard"
  | "library"
  | "lexicon"
  | "voice"
  | "source"
  | "concept"
  | "folder"
  | "input"
  | "life"
  | "internet"
  | "youtube"
  | "essay";

// A note tab keeps its sub-features inside itself: Stream is the note, the
// rest are modes of the same note tab — never tabs of their own.
export type NoteMode = "stream" | "history" | "cultivate" | "reader";
export type NoteTool = Exclude<NoteMode, "stream">;
export const NOTE_MODES: readonly NoteMode[] = ["stream", "history", "cultivate", "reader"];
export const NOTE_TOOLS: ReadonlySet<string> = new Set<string>(["history", "cultivate", "reader"]);

// The note's mode capsule: one quiet switch on the header of the stream.
export const NOTE_MODE_META: { mode: NoteMode; label: string; title: string }[] = [
  { mode: "stream", label: "Stream", title: "Stream — the stream of thought itself" },
  { mode: "history", label: "History", title: "History — every version of this stream (Ctrl+H)" },
  { mode: "cultivate", label: "Develop", title: "Develop — work the idea further" },
  { mode: "reader", label: "Read", title: "Read — ways through this stream" },
];

export function isNoteTool(kind: string): kind is NoteTool {
  return NOTE_TOOLS.has(kind);
}

export function noteModeOf(modes: Record<string, NoteMode>, noteId: string): NoteMode {
  return modes[noteId] ?? "stream";
}

export interface NavLocation {
  tabKey: string;
  kind: TabKind;
  noteId?: string;
  noteMode?: NoteMode;
  boardId?: string;
  sourceId?: string;
  conceptId?: string;
  /** W81 — the folder whose index page this tab shows (relative to `notes/`). */
  folderPath?: string;
  /** W107 — the YouTube video this tab is showing (absent = the feed). */
  videoId?: string;
  /** W108 — the essay this tab is reading. */
  essayId?: string;
  prefill?: string | null;
  title?: string;
  scroll?: number;
  blockId?: string | null;
}

export interface NavTab {
  key: string;
  kind: TabKind;
  noteId?: string;
  boardId?: string;
  sourceId?: string;
  conceptId?: string;
  folderPath?: string;
  videoId?: string;
  essayId?: string;
  title: string;
  closable: boolean;
}

export interface HistoryState {
  entries: NavLocation[];
  index: number;
}

export interface HistoryMove {
  state: HistoryState;
  target: NavLocation;
}

export const HISTORY_LIMIT = 100;
export const PREFILL_KINDS: ReadonlySet<TabKind> = new Set<TabKind>(["think", "internet"]);

const DEFAULT_TITLES: Record<TabKind, string> = {
  home: "Home",
  explore: "Explore",
  think: "Think",
  note: "Stream",
  settings: "Settings",
  board: "Board",
  practice: "Practice",
  wizard: "Flow wizard",
  library: "Library",
  lexicon: "Lexicon",
  voice: "Voice",
  source: "Source",
  concept: "Concept",
  folder: "Folder index",
  input: "Input",
  life: "Life",
  internet: "Internet",
  youtube: "YouTube",
  essay: "Essay",
};

export function defaultTabTitle(kind: TabKind): string {
  return DEFAULT_TITLES[kind];
}

export function closableForKind(kind: TabKind): boolean {
  return kind !== "home" && kind !== "explore";
}

export function homeLocation(): NavLocation {
  return { tabKey: "home", kind: "home", title: "Home" };
}

export function createHistory(home: NavLocation = homeLocation()): HistoryState {
  return { entries: [home], index: 0 };
}

export function currentLocation(state: HistoryState): NavLocation | null {
  return state.entries[state.index] ?? null;
}

function noteModeKey(loc: NavLocation): string | null {
  if (loc.kind === "note") return loc.noteMode ?? "stream";
  return loc.noteMode ?? null;
}

export function sameLocation(a: NavLocation, b: NavLocation): boolean {
  return (
    a.tabKey === b.tabKey &&
    a.kind === b.kind &&
    (a.noteId ?? null) === (b.noteId ?? null) &&
    noteModeKey(a) === noteModeKey(b) &&
    (a.boardId ?? null) === (b.boardId ?? null) &&
    (a.sourceId ?? null) === (b.sourceId ?? null) &&
    (a.conceptId ?? null) === (b.conceptId ?? null) &&
    (a.folderPath ?? null) === (b.folderPath ?? null) &&
    (a.videoId ?? null) === (b.videoId ?? null) &&
    (a.essayId ?? null) === (b.essayId ?? null) &&
    (a.prefill ?? null) === (b.prefill ?? null)
  );
}

function withDefined(base: NavLocation, patch: Partial<NavLocation>): { next: NavLocation; changed: boolean } {
  const next: NavLocation = { ...base };
  let changed = false;
  if (patch.title !== undefined && patch.title !== base.title) {
    next.title = patch.title;
    changed = true;
  }
  if (patch.scroll !== undefined && patch.scroll !== base.scroll) {
    next.scroll = patch.scroll;
    changed = true;
  }
  if (patch.blockId !== undefined && patch.blockId !== base.blockId) {
    next.blockId = patch.blockId;
    changed = true;
  }
  if (patch.noteMode !== undefined && patch.noteMode !== base.noteMode) {
    next.noteMode = patch.noteMode;
    changed = true;
  }
  return { next, changed };
}

export function pushLocation(state: HistoryState, loc: NavLocation): HistoryState {
  const cur = state.entries[state.index];
  if (cur && sameLocation(cur, loc)) {
    const { next, changed } = withDefined(cur, loc);
    if (!changed) return state;
    const entries = state.entries.slice();
    entries[state.index] = next;
    return { entries, index: state.index };
  }
  let entries = [...state.entries.slice(0, state.index + 1), { ...loc }];
  if (entries.length > HISTORY_LIMIT) entries = entries.slice(entries.length - HISTORY_LIMIT);
  return { entries, index: entries.length - 1 };
}

export function updateCurrent(
  state: HistoryState,
  patch: { scroll?: number; blockId?: string | null; title?: string },
): HistoryState {
  const cur = state.entries[state.index];
  if (!cur) return state;
  const { next, changed } = withDefined(cur, patch);
  if (!changed) return state;
  const entries = state.entries.slice();
  entries[state.index] = next;
  return { entries, index: state.index };
}

export function canGoBack(state: HistoryState): boolean {
  return state.index > 0;
}

export function canGoForward(state: HistoryState): boolean {
  return state.index < state.entries.length - 1;
}

export function goBack(state: HistoryState): HistoryMove | null {
  if (!canGoBack(state)) return null;
  const next: HistoryState = { entries: state.entries, index: state.index - 1 };
  return { state: next, target: state.entries[next.index] };
}

export function goForward(state: HistoryState): HistoryMove | null {
  if (!canGoForward(state)) return null;
  const next: HistoryState = { entries: state.entries, index: state.index + 1 };
  return { state: next, target: state.entries[next.index] };
}

export function locationFromTab(tab: NavTab, prefill?: string | null, noteMode?: NoteMode): NavLocation {
  const loc: NavLocation = { tabKey: tab.key, kind: tab.kind, title: tab.title };
  if (tab.noteId !== undefined) loc.noteId = tab.noteId;
  if (tab.kind === "note" && noteMode !== undefined) loc.noteMode = noteMode;
  if (tab.boardId !== undefined) loc.boardId = tab.boardId;
  if (tab.sourceId !== undefined) loc.sourceId = tab.sourceId;
  if (tab.conceptId !== undefined) loc.conceptId = tab.conceptId;
  if (tab.folderPath !== undefined) loc.folderPath = tab.folderPath;
  if (tab.videoId !== undefined) loc.videoId = tab.videoId;
  if (PREFILL_KINDS.has(tab.kind)) loc.prefill = prefill ?? null;
  return loc;
}

export function ensureTab<T extends NavTab>(tabs: T[], loc: NavLocation): { tabs: T[]; added: boolean } {
  if (tabs.some((t) => t.key === loc.tabKey)) return { tabs, added: false };
  const tab = {
    key: loc.tabKey,
    kind: loc.kind,
    title: loc.title ?? defaultTabTitle(loc.kind),
    closable: closableForKind(loc.kind),
    ...(loc.noteId !== undefined ? { noteId: loc.noteId } : {}),
    ...(loc.boardId !== undefined ? { boardId: loc.boardId } : {}),
    ...(loc.sourceId !== undefined ? { sourceId: loc.sourceId } : {}),
    ...(loc.conceptId !== undefined ? { conceptId: loc.conceptId } : {}),
    ...(loc.folderPath !== undefined ? { folderPath: loc.folderPath } : {}),
    ...(loc.videoId !== undefined ? { videoId: loc.videoId } : {}),
  } as T;
  return { tabs: [...tabs, tab], added: true };
}
