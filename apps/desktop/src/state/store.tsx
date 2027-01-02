import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { BoardSummary } from "../canvas/model";
import { isTauri, loadBackend } from "../lib/backend";
import type { BootProgress } from "../components/BootScreen";
import { folderOf, noteSlug } from "../lib/format";
import { readGraphPanelPref, writeGraphPanelPref } from "../note/localGraphModel";
import {
  applyOrder,
  createGroup as createTabGroup,
  cycleGroupColor as cycleTabGroupColorOf,
  loadOpenTabs,
  loadStripLayout,
  moveTab,
  moveTabBy as moveTabByOffset,
  packGroup,
  reconcileGroups,
  renameGroup as renameTabGroupOf,
  saveOpenTabs,
  saveStripLayout,
  setGroupColor as setTabGroupColorOf,
  toggleGroupCollapsed as toggleTabGroupCollapsedOf,
  ungroupGroup as ungroupGroupOf,
  ungroupTab as ungroupTabKey,
  type GroupColor,
  type StripLayout,
  type TabGroup,
} from "./tabs";
import type {
  Backend,
  Concept,
  ConceptSuggestion,
  CrystallizeOptions,
  Graph,
  HomeSummary,
  NewNoteInput,
  NoteMoment,
  NoteSummary,
  NoteWriteResult,
  SourceRef,
  Thought,
  ThoughtPatch,
  VaultInfo,
} from "../lib/types";
import {
  PREFILL_KINDS,
  canGoBack as historyCanGoBack,
  canGoForward as historyCanGoForward,
  createHistory,
  currentLocation,
  defaultTabTitle,
  goBack as historyGoBack,
  goForward as historyGoForward,
  homeLocation,
  isNoteTool,
  locationFromTab,
  noteModeOf,
  pushLocation,
  updateCurrent,
  type HistoryState,
  type NavLocation,
  type NoteMode,
  type NoteTool,
  type TabKind,
} from "./navigation";
import { applyScrollTop, findViewRoot, hasBlockRow, readScrollTop } from "./viewState";
import {
  activateTabNav,
  clampStoredRatio,
  clearSplitNav,
  closeTabNav,
  dropMissingNoteTabs,
  dropTabOnPaneNav,
  focusPaneNav,
  loadSplitLayout,
  loadSplitRatio,
  moveToOtherPaneNav,
  restoreSplitNav,
  retitleTabNav,
  routeOpenNav,
  saveSplitLayout,
  saveSplitRatio,
  splitWithNav,
  toggleSplitNav,
  withTabNav,
  type NavState,
  type Pane,
  type SplitLayout,
} from "./split";

export type { Pane } from "./split";
export type { TabKind, NoteMode, NoteTool } from "./navigation";
export type SurfaceKind = Exclude<TabKind, "note" | "board" | "source">;
/** Surfaces that are really modes of a note: they render inside the note tab. */
export type OpenKind = SurfaceKind | NoteTool;
export type Theme = "night" | "day";
export type ThemeMode = "night" | "day" | "auto";
export type SidebarMode = "files" | "search" | "thoughts" | "tags" | "boards";

// The side panel's open state and the tab it was showing live for the session,
// so closing the rail never forgets which panel you were in.
const RAIL_SESSION_KEY = "aswattha.rail.v1";

function readRailSession(): RailState | null {
  try {
    const raw = sessionStorage.getItem(RAIL_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { open?: unknown; tab?: unknown };
    if (typeof parsed.open !== "boolean") return null;
    if (parsed.tab !== "note" && parsed.tab !== "graph" && parsed.tab !== "history") return null;
    return { open: parsed.open, tab: parsed.tab };
  } catch {
    return null;
  }
}

function writeRailSession(rail: RailState): void {
  try {
    sessionStorage.setItem(RAIL_SESSION_KEY, JSON.stringify(rail));
  } catch {
    /* session storage is optional */
  }
}

export interface Tab {
  key: string;
  kind: TabKind;
  noteId?: string;
  /** Only set when a saved pre-submode tab was migrated back into its note. */
  noteMode?: NoteMode;
  boardId?: string;
  sourceId?: string;
  conceptId?: string;
  /** W81 — the folder whose index page this tab shows (relative to `notes/`). */
  folderPath?: string;
  /** W107 — the YouTube video this tab shows (absent = the feed). */
  videoId?: string;
  /** W108 — the essay this tab is reading. */
  essayId?: string;
  title: string;
  closable: boolean;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

/** W64 — where a source tab should open: the passage a quote or link came from. */
export interface SourceFocus {
  sourceId: string;
  blockId?: string | null;
  page?: number | null;
  startMs?: number | null;
  nonce: number;
}

/** W64 — which book (and highlight) the Library should open at. */
export interface BookFocus {
  bookId: number;
  highlightId?: number | null;
  location?: string | null;
  nonce: number;
}

/** W107 — a YouTube video the Input surface should open, at a timestamp. */
export interface YouTubeFocus {
  videoId: string;
  /** Where a quote's locator chip was taken from (ms). */
  startMs?: number | null;
  nonce: number;
}

export interface ToastMsg {
  id: number;
  text: string;
  kind?: "info" | "ok" | "error" | "violet";
  action?: ToastAction;
}

export interface RailState {
  open: boolean;
  tab: "note" | "history" | "graph";
}

export interface NoteStatus {
  noteId: string;
  words: number;
  saving: boolean;
  dirty: boolean;
  failed?: boolean;
  savedAt: number;
  backlinks: number;
  versions: number;
}

interface AppStore {
  backend: Backend;
  booting: boolean;
  /** What the vault is doing while it opens (index rebuild progress). */
  bootProgress: BootProgress | null;
  vault: VaultInfo | null;
  bootError: string | null;
  recentVaults: string[];
  /** W100 — true once the first snapshot of the vault has landed. */
  notesReady: boolean;
  notes: NoteSummary[];
  boards: BoardSummary[];
  folders: string[];
  graph: Graph | null;
  concepts: Concept[];
  conceptSuggestions: ConceptSuggestion[];
  home: HomeSummary | null;
  thoughts: Thought[];
  tabs: Tab[];
  tabGroups: TabGroup[];
  activeKey: string;
  activeTab: Tab;
  splitKey: string | null;
  splitTab: Tab | null;
  focusedPane: Pane;
  focusedKey: string;
  focusedTab: Tab;
  splitRatio: number;
  theme: Theme;
  themeMode: ThemeMode;
  zoom: number;
  sidebarWidth: number;
  paletteOpen: boolean;
  sidebarCollapsed: boolean;
  sidebarMode: SidebarMode;
  rail: RailState;
  thinkPrefill: string | null;
  /** W117 — a URL handed to the Internet surface (from a plugin command). */
  internetPrefill: { url: string; nonce: number } | null;
  lexiconFocus: string | null;
  /** A note the Canopy should focus next (set by "Show in Canopy"). */
  canopyFocus: { id: string; nonce: number } | null;
  /** W64 — a source opened at a passage (from a quote's locator chip). */
  sourceFocus: SourceFocus | null;
  /** W64 — a book opened at a highlight (from a quote's locator chip). */
  bookFocus: BookFocus | null;
  /** W107 — a YouTube video opened at a timestamp (from a quote's locator chip). */
  youtubeFocus: YouTubeFocus | null;
  toasts: ToastMsg[];
  recentNoteIds: string[];
  indexedAt: number;
  noteStatus: NoteStatus | null;
  /** Which mode each note tab is showing — Stream, History, Cultivate or Read. */
  noteModes: Record<string, NoteMode>;
  canGoBack: boolean;
  canGoForward: boolean;
  // actions
  goBack(): void;
  goForward(): void;
  setNoteStatus(status: NoteStatus | null): void;
  setPaletteOpen(open: boolean): void;
  toggleSidebar(): void;
  setSidebarMode(mode: SidebarMode): void;
  setTheme(theme: Theme): void;
  setThemeMode(mode: ThemeMode): void;
  toggleTheme(): void;
  setZoom(z: number): void;
  zoomIn(): void;
  zoomOut(): void;
  resetZoom(): void;
  setSidebarWidth(width: number): void;
  openSurface(kind: OpenKind, prefill?: string): void;
  openLexiconWord(wordId: string): void;
  clearLexiconFocus(): void;
  openBoard(boardId?: string, title?: string): Promise<void>;
  refreshBoards(): Promise<void>;
  renameBoard(id: string, title: string): Promise<boolean>;
  deleteBoard(id: string): Promise<boolean>;
  setTabTitle(key: string, title: string): void;
  openNote(id: string, titleHint?: string): void;
  openHistory(id: string): void;
  setNoteMode(id: string, mode: NoteMode): void;
  openSource(id: string, title?: string, focus?: Omit<SourceFocus, "sourceId" | "nonce">): void;
  openBookAt(bookId: number, opts?: { highlightId?: number | null; location?: string | null }): void;
  /** W107 — open a YouTube video's page (making a tab for it), optionally at a timestamp. */
  openYouTubeVideo(id: string, opts?: { startMs?: number | null; title?: string }): void;
  /** W108 — open an essay's reader (making a tab for it). */
  openEssay(id: string, opts?: { title?: string }): void;
  quoteIntoStream(input: {
    text: string;
    source: SourceRef;
    sourceTitle?: string;
    annotation?: { block_id: string; start: number; end: number } | null;
    /** W108 — the essay's "build on this" rides with the quote as its synthesis. */
    synthesis?: string | null;
  }): Promise<{ noteId: string; title: string; created: boolean } | null>;
  openConcept(id: string, title?: string): void;
  /** W81 — open a folder as its own index page tab. */
  openFolder(path: string): void;
  refreshConcepts(): Promise<void>;
  conceptPromote(name: string | null, members: string[]): Promise<Concept | null>;
  conceptAcceptSuggestion(s: ConceptSuggestion): Promise<Concept | null>;
  conceptDismissSuggestion(members: string[]): Promise<void>;
  conceptRecompute(): Promise<void>;
  activateTab(key: string): void;
  setSplit(key: string): void;
  clearSplit(): void;
  toggleSplitRight(): void;
  focusPane(pane: Pane): void;
  moveToOtherPane(key: string): void;
  dropTabOnPane(key: string, pane: Pane): void;
  setSplitRatio(ratio: number): void;
  closeTab(key: string): void;
  cycleTab(dir: 1 | -1): void;
  moveTabTo(key: string, index: number): void;
  nudgeTab(key: string, dir: 1 | -1): void;
  groupTabs(keys: string[]): void;
  renameTabGroup(id: string, name: string): void;
  setTabGroupColor(id: string, color: GroupColor): void;
  cycleTabGroupColor(id: string): void;
  toggleTabGroupCollapsed(id: string): void;
  ungroupTab(key: string): void;
  ungroupGroup(id: string): void;
  newNote(input?: Partial<NewNoteInput>): Promise<NoteSummary | null>;
  renameNote(id: string, title: string): Promise<boolean>;
  moveNote(id: string, folder: string): Promise<boolean>;
  createFolder(parent: string, name: string): Promise<string | null>;
  renameFolder(path: string, newName: string): Promise<boolean>;
  saveNote(id: string, body: string): Promise<NoteWriteResult | null>;
  saveVersion(id: string, label?: string): Promise<NoteMoment | null>;
  keepThought(text: string): Promise<Thought | null>;
  deleteThought(id: string): Promise<void>;
  updateThought(id: string, patch: ThoughtPatch): Promise<Thought | null>;
  forkThought(id: string, text?: string): Promise<Thought | null>;
  restoreThought(thought: Thought): Promise<Thought | null>;
  crystallizeThought(id: string, opts?: CrystallizeOptions): Promise<void>;
  clearThinkPrefill(): void;
  showInCanopy(id: string): void;
  clearCanopyFocus(): void;
  upsertNote(summary: NoteSummary): void;
  refreshAll(): Promise<void>;
  refreshHome(): Promise<void>;
  refreshGraph(): Promise<void>;
  setRail(rail: RailState): void;
  toggleRail(tab: RailState["tab"]): void;
  toast(text: string, kind?: ToastMsg["kind"], action?: ToastAction): void;
  dismissToast(id: number): void;
  openVault(path: string): Promise<string | null>;
  createVault(path: string, name?: string): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  exportAswVault(dir: string): Promise<string[] | null>;
  windowAction(action: "minimize" | "toggle_maximize" | "close"): Promise<void>;
}

// The store is published through one runtime object. Components subscribe to
// only the keys they actually read during render (tracked by a per-component
// proxy in `useApp`), so a word-count update re-renders the status bar and not
// the sidebar, palette, editor tree or every open tab.
interface StoreListener {
  deps?: { current: Set<string> };
  notify: () => void;
}

interface StoreRuntime {
  state: AppStore;
  listeners: Set<StoreListener>;
}

const RuntimeCtx = createContext<StoreRuntime | null>(null);

const THEME_KEY = "aswattha.theme";
const THEME_MODE_KEY = "aswattha.themeMode";
const RECENT_KEY = "aswattha.recentNotes";
const ZOOM_KEY = "aswattha.zoom";
const SIDEBAR_KEY = "aswattha.sidebarW";

export const ZOOM_STEPS = [0.9, 1, 1.25, 1.5];
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 360;
export const SIDEBAR_DEFAULT = 240;

export function clampSidebarWidth(w: number): number {
  return Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)));
}

function clampZoom(z: number): number {
  return Math.min(1.5, Math.max(0.9, Math.round(z * 100) / 100));
}

function loadZoom(): number {
  try {
    const raw = localStorage.getItem(ZOOM_KEY);
    if (raw) {
      const z = Number(raw);
      if (Number.isFinite(z) && z >= 0.9 && z <= 1.5) return clampZoom(z);
    }
  } catch {
    /* ignore */
  }
  return 1;
}

function loadSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_KEY);
    if (raw) {
      const w = Number(raw);
      if (Number.isFinite(w)) return clampSidebarWidth(w);
    }
  } catch {
    /* ignore */
  }
  return SIDEBAR_DEFAULT;
}

function systemTheme(): Theme {
  try {
    if (typeof window !== "undefined" && window.matchMedia) {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "day";
    }
  } catch {
    /* ignore */
  }
  return "night";
}

function loadThemeMode(): ThemeMode {
  try {
    const m = localStorage.getItem(THEME_MODE_KEY);
    if (m === "night" || m === "day" || m === "auto") return m;
    const t = localStorage.getItem(THEME_KEY);
    if (t === "day" || t === "night") return t;
  } catch {
    /* ignore */
  }
  return "night";
}

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === "string");
    }
  } catch {
    /* ignore */
  }
  return [];
}

export const BASE_TABS: Tab[] = [
  { key: "home", kind: "home", title: "Home", closable: false },
  { key: "explore", kind: "explore", title: "Explore", closable: false },
  { key: "library", kind: "library", title: "Library", closable: false },
  { key: "lexicon", kind: "lexicon", title: "Lexicon", closable: false },
  { key: "voice", kind: "voice", title: "Voice", closable: false },
  { key: "board", kind: "board", title: "Board", closable: false },
];

function focusedKeyOf(nav: NavState): string {
  return nav.focusedPane === "right" && nav.splitKey !== null ? nav.splitKey : nav.activeKey;
}

function prefillForTab(
  tab: Tab,
  prefills: { think: string | null; internet: string | null },
  clear = false,
): string | null | undefined {
  if (tab.kind === "think") return clear ? null : prefills.think;
  if (tab.kind === "internet") return clear ? null : prefills.internet;
  return undefined;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const backendRef = useRef<Backend | null>(null);
  const backend = useMemo<Backend>(
    () =>
      new Proxy({} as Backend, {
        get(_target, prop) {
          const real = backendRef.current;
          if (!real) throw new Error("backend not ready");
          const value = (real as unknown as Record<string | symbol, unknown>)[prop];
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(real) : value;
        },
      }),
    [],
  );
  const runtimeRef = useRef<StoreRuntime | null>(null);
  if (!runtimeRef.current) {
    runtimeRef.current = { state: null as unknown as AppStore, listeners: new Set() };
  }
  const runtime = runtimeRef.current;
  const publishedRef = useRef<AppStore | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootProgress, setBootProgress] = useState<BootProgress | null>(null);
  const [vault, setVault] = useState<VaultInfo | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [recentVaults, setRecentVaults] = useState<string[]>([]);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [notesReady, setNotesReady] = useState(false);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [concepts, setConcepts] = useState<Concept[]>([]);
  const [conceptSuggestions, setConceptSuggestions] = useState<ConceptSuggestion[]>([]);
  const conceptsRef = useRef<Concept[]>([]);
  conceptsRef.current = concepts;
  const [home, setHome] = useState<HomeSummary | null>(null);
  const [thoughts, setThoughts] = useState<Thought[]>([]);
  const [nav, setNav] = useState<NavState>(() => ({
    tabs: BASE_TABS,
    activeKey: "home",
    splitKey: null,
    focusedPane: "left",
  }));
  const navRef = useRef<NavState>(nav);
  navRef.current = nav;
  const updateNav = useCallback((fn: (cur: NavState) => NavState) => {
    const prev = navRef.current;
    const next = fn(prev);
    if (next === prev) return;
    navRef.current = next;
    setNav(next);
  }, []);
  const { tabs, activeKey, splitKey, focusedPane } = nav;
  const [splitRatio, setSplitRatioState] = useState<number>(() => loadSplitRatio());
  const [initialLayout] = useState<SplitLayout | null>(() => loadSplitLayout());
  const initialLayoutRef = useRef<SplitLayout | null>(initialLayout);
  const [initialStrip] = useState<StripLayout | null>(() => loadStripLayout());
  const initialStripRef = useRef<StripLayout | null>(initialStrip);
  const [tabGroups, setTabGroupsState] = useState<TabGroup[]>(() =>
    initialStrip ? reconcileGroups(BASE_TABS, initialStrip.groups) : [],
  );
  const tabGroupsRef = useRef<TabGroup[]>(tabGroups);
  tabGroupsRef.current = tabGroups;
  const updateTabGroups = useCallback((fn: (cur: TabGroup[]) => TabGroup[]) => {
    const next = fn(tabGroupsRef.current);
    if (next === tabGroupsRef.current) return;
    tabGroupsRef.current = next;
    setTabGroupsState(next);
  }, []);
  useEffect(() => {
    saveStripLayout(nav.tabs, tabGroups);
  }, [nav.tabs, tabGroups]);

  const bootedRef = useRef(false);
  // The note list has arrived at least once, so a missing note tab is really
  // missing and not just "the vault has not been read yet".
  const notesReadyRef = useRef(false);
  // The boot list has been reconciled: after that a tab closing because its
  // note vanished gets a quiet notice instead of going silently.
  const bootPrunedRef = useRef(false);

  // Only persist once a vault has loaded: the first render's BASE_TABS must
  // never overwrite what the last session left open.
  useEffect(() => {
    if (!bootedRef.current) return;
    saveOpenTabs(nav.tabs, nav.activeKey);
  }, [nav.tabs, nav.activeKey]);
  const [themeMode, setThemeModeState] = useState<ThemeMode>(loadThemeMode);
  const [systemDark, setSystemDark] = useState<boolean>(() => systemTheme() === "night");
  const [zoom, setZoomState] = useState<number>(loadZoom);
  const [sidebarWidth, setSidebarWidthState] = useState<number>(loadSidebarWidth);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("files");
  const [rail, setRailRaw] = useState<RailState>(() => readRailSession() ?? { open: readGraphPanelPref(), tab: "note" });
  const setRail = useCallback((next: RailState) => {
    if (next.tab === "graph") writeGraphPanelPref(next.open);
    writeRailSession(next);
    setRailRaw(next);
  }, []);
  const [thinkPrefill, setThinkPrefill] = useState<string | null>(null);
  const [internetPrefill, setInternetPrefill] = useState<{ url: string; nonce: number } | null>(null);
  const [noteModes, setNoteModes] = useState<Record<string, NoteMode>>({});
  const noteModesRef = useRef<Record<string, NoteMode>>(noteModes);
  noteModesRef.current = noteModes;
  const [lexiconFocus, setLexiconFocus] = useState<string | null>(null);
  const [canopyFocus, setCanopyFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [sourceFocus, setSourceFocus] = useState<SourceFocus | null>(null);
  const [bookFocus, setBookFocus] = useState<BookFocus | null>(null);
  const [youtubeFocus, setYoutubeFocus] = useState<YouTubeFocus | null>(null);
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [recentNoteIds, setRecentNoteIds] = useState<string[]>(loadRecent);
  const recentNoteIdsRef = useRef(recentNoteIds);
  recentNoteIdsRef.current = recentNoteIds;
  const [indexedAt, setIndexedAt] = useState(Date.now());
  const [noteStatus, setNoteStatus] = useState<NoteStatus | null>(null);
  const [historyState, setHistoryState] = useState<HistoryState>(() => createHistory());
  const historyRef = useRef<HistoryState>(historyState);
  const prefillRef = useRef({ think: thinkPrefill, internet: internetPrefill?.url ?? null });
  prefillRef.current = { think: thinkPrefill, internet: internetPrefill?.url ?? null };
  const activeBlocksRef = useRef<Map<string, string>>(new Map());
  const restoreSeqRef = useRef(0);
  const notesRef = useRef<NoteSummary[]>(notes);
  notesRef.current = notes;
  const toastSeq = useRef(1);
  const refreshTimer = useRef<number | null>(null);

  useEffect(() => {
    const onActiveBlock = (e: Event) => {
      const detail = (e as CustomEvent<{ noteId?: string; blockId?: string | null }>).detail;
      if (!detail?.noteId) return;
      if (detail.blockId) activeBlocksRef.current.set(`note:${detail.noteId}`, detail.blockId);
      else activeBlocksRef.current.delete(`note:${detail.noteId}`);
    };
    window.addEventListener("aswattha:active-block", onActiveBlock);
    return () => window.removeEventListener("aswattha:active-block", onActiveBlock);
  }, []);

  const toast = useCallback((text: string, kind: ToastMsg["kind"] = "info", action?: ToastAction) => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-2), { id, text, kind, action }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, action ? 6000 : 3200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const theme: Theme = themeMode === "auto" ? (systemDark ? "night" : "day") : themeMode;

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemDark(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
      localStorage.setItem(THEME_MODE_KEY, themeMode);
    } catch {
      /* ignore */
    }
  }, [theme, themeMode]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--content-zoom", String(zoom));
    root.dataset.zoom = String(Math.round(zoom * 100));
    try {
      localStorage.setItem(ZOOM_KEY, String(zoom));
    } catch {
      /* ignore */
    }
  }, [zoom]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, String(sidebarWidth));
    } catch {
      /* ignore */
    }
  }, [sidebarWidth]);

  useEffect(() => {
    if (!bootedRef.current) return;
    saveSplitLayout(nav);
  }, [nav]);

  useEffect(() => {
    saveSplitRatio(splitRatio);
  }, [splitRatio]);

  const upsertNote = useCallback((summary: NoteSummary) => {
    const prev = notesRef.current;
    const idx = prev.findIndex((n) => n.id === summary.id);
    let next: NoteSummary[];
    if (idx === -1) next = [summary, ...prev];
    else {
      next = prev.slice();
      next[idx] = summary;
    }
    next.sort((a, b) => b.updated_ms - a.updated_ms);
    notesRef.current = next;
    setNotes(next);
  }, []);

  const refreshHome = useCallback(async () => {
    if (!vault) return;
    try {
      setHome(await backend.homeSummary());
    } catch {
      /* keep the previous summary */
    }
  }, [backend, vault]);

  const refreshBoards = useCallback(async () => {
    try {
      setBoards(await backend.listBoards());
    } catch {
      /* keep the previous list */
    }
  }, [backend]);

  const refreshGraph = useCallback(async () => {
    if (!vault) return;
    try {
      setGraph(await backend.graph());
    } catch {
      /* keep the previous graph */
    }
  }, [backend, vault]);

  const refreshConcepts = useCallback(async () => {
    if (!vault) return;
    try {
      const [list, sugg] = await Promise.all([backend.concepts(), backend.conceptSuggestions()]);
      setConcepts(list);
      setConceptSuggestions(sugg);
    } catch {
      /* keep the previous concepts */
    }
  }, [backend, vault]);

  const refreshAll = useCallback(async () => {
    if (!vault) return;
    if (backend.snapshot) {
      try {
        const snap = await backend.snapshot();
        notesReadyRef.current = true;
          setNotesReady(true);
        setNotes(snap.notes);
        setGraph(snap.graph);
        setHome(snap.home);
        setThoughts(snap.thoughts);
        setIndexedAt(Date.now());
        return;
      } catch {
        /* fall back to individual calls */
      }
    }
    const [n, g, h, t, f] = await Promise.allSettled([
      backend.listNotes(),
      backend.graph(),
      backend.homeSummary(),
      backend.listThoughts(),
      backend.listFolders(),
    ]);
    if (n.status === "fulfilled") {
      notesReadyRef.current = true;
          setNotesReady(true);
      setNotes(n.value);
    }
    if (g.status === "fulfilled") setGraph(g.value);
    if (h.status === "fulfilled") setHome(h.value);
    if (t.status === "fulfilled") setThoughts(t.value);
    if (f.status === "fulfilled") setFolders(f.value);
    setIndexedAt(Date.now());
  }, [backend, vault]);

  const loadVault = useCallback(
    async (info: VaultInfo) => {
      setVault(info);
      const layout = initialLayoutRef.current;
      initialLayoutRef.current = null;
      const strip = initialStripRef.current;
      initialStripRef.current = null;
      const surfaces = strip ? applyOrder(BASE_TABS, strip.order) : BASE_TABS;
      // Content tabs come back where they were left: the reload lands on the
      // same note, with the same strip order and groups.
      const saved = loadOpenTabs();
      const restored = (saved?.tabs ?? []).filter((t) => !BASE_TABS.some((b) => b.key === t.key));
      const baseTabs = [...surfaces, ...restored];
      const savedActive = saved?.activeKey && baseTabs.some((t) => t.key === saved.activeKey) ? saved.activeKey : null;
      const nextNav: NavState = layout
        ? restoreSplitNav(baseTabs, layout)
        : { tabs: baseTabs, activeKey: savedActive ?? "home", splitKey: null, focusedPane: "left" };
      if (savedActive && nextNav.activeKey !== savedActive) {
        const splitStill = nextNav.splitKey !== null && baseTabs.some((t) => t.key === nextNav.splitKey);
        nextNav.activeKey = savedActive;
        if (!splitStill) nextNav.splitKey = null;
      }
      if (strip) {
        const groups = reconcileGroups(nextNav.tabs, strip.groups);
        tabGroupsRef.current = groups;
        setTabGroupsState(groups);
      }
      navRef.current = nextNav;
      setNav(nextNav);
      bootedRef.current = true;
      const restoredModes: Record<string, NoteMode> = {};
      for (const t of nextNav.tabs) {
        if (t.kind === "note" && t.noteId && t.noteMode) restoredModes[t.noteId] = t.noteMode;
      }
      if (Object.keys(restoredModes).length) {
        noteModesRef.current = { ...noteModesRef.current, ...restoredModes };
        setNoteModes(noteModesRef.current);
      }
      const restoredTab = nextNav.tabs.find((t) => t.key === focusedKeyOf(nextNav)) ?? nextNav.tabs[0];
      const freshHistory = createHistory(
        restoredTab
          ? locationFromTab(
              restoredTab,
              undefined,
              restoredTab.kind === "note" && restoredTab.noteId ? noteModeOf(noteModesRef.current, restoredTab.noteId) : undefined,
            )
          : homeLocation(),
      );
      historyRef.current = freshHistory;
      setHistoryState(freshHistory);
      restoreSeqRef.current += 1;
      setRailRaw(readRailSession() ?? { open: readGraphPanelPref(), tab: "note" });
      notesReadyRef.current = false;
      setNotesReady(false);
      bootPrunedRef.current = false;
      setNotes([]);
      setFolders([]);
      setGraph(null);
      setHome(null);
      setThoughts([]);
      setConcepts([]);
      setConceptSuggestions([]);
      // W100 — boards, concepts and the periodic concept recompute are not
      // needed for the first screen. They take the vault lock and can wait
      // until after the snapshot has painted.
      const warmSecondary = () => {
        void refreshBoards();
        void (async () => {
          try {
            const [cl, cs] = await Promise.all([backend.concepts(), backend.conceptSuggestions()]);
            setConcepts(cl);
            setConceptSuggestions(cs);
            const tick = await backend.conceptsTick();
            if (tick) {
              const [cl2, cs2] = await Promise.all([backend.concepts(), backend.conceptSuggestions()]);
              setConcepts(cl2);
              setConceptSuggestions(cs2);
              void refreshGraph();
            }
          } catch {
            /* concepts stay absent */
          }
        })();
      };
      const warm = window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof warm.requestIdleCallback === "function") warm.requestIdleCallback(warmSecondary, { timeout: 1500 });
      else window.setTimeout(warmSecondary, 400);
      if (backend.snapshot) {
        try {
          const snap = await backend.snapshot();
          notesReadyRef.current = true;
          setNotesReady(true);
          setNotes(snap.notes);
          setGraph(snap.graph);
          setHome(snap.home);
          setThoughts(snap.thoughts);
          setFolders(snap.folders ?? []);
          setIndexedAt(Date.now());
          return;
        } catch {
          /* fall back to individual calls */
        }
      }
      const [n, g, h, t, f] = await Promise.allSettled([
        backend.listNotes(),
        backend.graph(),
        backend.homeSummary(),
        backend.listThoughts(),
        backend.listFolders(),
      ]);
      if (n.status === "fulfilled") {
        notesReadyRef.current = true;
          setNotesReady(true);
        setNotes(n.value);
      }
      if (g.status === "fulfilled") setGraph(g.value);
      if (h.status === "fulfilled") setHome(h.value);
      if (t.status === "fulfilled") setThoughts(t.value);
      if (f.status === "fulfilled") setFolders(f.value);
      setIndexedAt(Date.now());
    },
    [backend, refreshBoards],
  );

  // The desktop shell reports what opening the vault is doing — a cold index
  // rebuild names its count on the launch screen instead of freezing.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    let gone = false;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const off = await listen<BootProgress>("vault-progress", (ev) => {
          const p = ev.payload;
          if (!p.kind || p.kind === "open") setBootProgress(p);
        });
        if (gone) off();
        else unlisten = off;
      } catch {
        /* no event bridge (browser demo) */
      }
    })();
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const real = await loadBackend();
        if (cancelled) return;
        backendRef.current = real;
        const boot = await real.bootstrap();
        if (cancelled) return;
        setRecentVaults(boot.recent_vaults ?? []);
        if (boot.boot_error) {
          setBootError(boot.boot_error);
          toast(boot.boot_error, "error");
        }
        if (boot.vault) {
          // W100 — the shell paints as soon as the vault is open; Home shows a
          // skeleton while the first snapshot is still arriving, so the window
          // never sits on the boot splash for the whole round-trip.
          const loading = loadVault(boot.vault);
          setBooting(false);
          await loading;
        }
      } catch (e) {
        if (!cancelled) {
          setBootError(`Could not start: ${String(e)}`);
          toast(`Could not start: ${String(e)}`, "error");
        }
      } finally {
        if (!cancelled) {
          setBooting(false);
          setBootProgress(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rememberRecent = useCallback((id: string) => {
    setRecentNoteIds((prev) => {
      const next = [id, ...prev.filter((x) => x !== id)].slice(0, 12);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  // ── History-aware navigation ─────────────────────────────────────────────
  // applyLocation performs the tab/prefill switch for a location without
  // touching history; it targets the focused pane (left → activeKey, right →
  // splitKey). recordLocation captures where the user is leaving and pushes
  // the new location; moveHistory walks the stack without pushing.
  const applyNoteMode = useCallback((noteId: string, mode: NoteMode) => {
    if (noteModeOf(noteModesRef.current, noteId) === mode) return;
    const next = { ...noteModesRef.current, [noteId]: mode };
    noteModesRef.current = next;
    setNoteModes(next);
    // The open tab carries the mode so a reload lands on the same surface.
    updateNav((prev) => {
      const i = prev.tabs.findIndex((t) => t.kind === "note" && t.noteId === noteId);
      if (i === -1 || prev.tabs[i].noteMode === mode) return prev;
      const tabs = prev.tabs.slice();
      tabs[i] = { ...tabs[i], noteMode: mode };
      return { ...prev, tabs };
    });
  }, [updateNav]);

  const applyLocation = useCallback(
    (loc: NavLocation, opts?: { fromHistory?: boolean; titleUpdate?: string | null }) => {
      if (!opts?.fromHistory) restoreSeqRef.current += 1;
      const existed = navRef.current.tabs.some((t) => t.key === loc.tabKey);
      updateNav((prev) => {
        const existing = prev.tabs.find((t) => t.key === loc.tabKey);
        let next = prev;
        if (!existing) {
          let title = opts?.titleUpdate ?? loc.title ?? defaultTabTitle(loc.kind);
          if (loc.kind === "note" && loc.noteId) {
            const fresh = notesRef.current.find((n) => n.id === loc.noteId)?.title;
            if (fresh) title = opts?.titleUpdate ?? fresh;
          }
          const tab: Tab = {
            key: loc.tabKey,
            kind: loc.kind,
            title,
            closable: loc.kind !== "home" && loc.kind !== "explore",
            ...(loc.noteId !== undefined ? { noteId: loc.noteId } : {}),
            ...(loc.boardId !== undefined ? { boardId: loc.boardId } : {}),
            ...(loc.sourceId !== undefined ? { sourceId: loc.sourceId } : {}),
            ...(loc.conceptId !== undefined ? { conceptId: loc.conceptId } : {}),
            ...(loc.folderPath !== undefined ? { folderPath: loc.folderPath } : {}),
            ...(loc.videoId !== undefined ? { videoId: loc.videoId } : {}),
            ...(loc.essayId !== undefined ? { essayId: loc.essayId } : {}),
          };
          next = withTabNav(prev, tab, true);
        } else if (opts?.titleUpdate && existing.title !== opts.titleUpdate) {
          next = retitleTabNav(prev, loc.tabKey, opts.titleUpdate);
        }
        return routeOpenNav(next, loc.tabKey);
      });
      setPaletteOpen(false);
      if (loc.kind === "think" && (!opts?.fromHistory || !existed)) setThinkPrefill(loc.prefill ?? null);
      if (loc.kind === "internet" && (!opts?.fromHistory || !existed)) {
        setInternetPrefill(loc.prefill ? { url: loc.prefill, nonce: Date.now() + Math.random() } : null);
      }
      if (loc.kind === "note" && loc.noteId) {
        applyNoteMode(loc.noteId, loc.noteMode ?? noteModeOf(noteModesRef.current, loc.noteId));
      }
      if (loc.kind === "note" && loc.noteId) rememberRecent(loc.noteId);
    },
    [applyNoteMode, rememberRecent, updateNav],
  );

  const captureCurrentIntoHistory = useCallback((): HistoryState => {
    const state = historyRef.current;
    const cur = currentLocation(state);
    const active = focusedKeyOf(navRef.current);
    if (!cur || cur.tabKey !== active) return state;
    const root = findViewRoot(active);
    const patch: { scroll?: number; blockId?: string | null } = {};
    if (root) patch.scroll = readScrollTop(root);
    if (cur.kind === "note") patch.blockId = activeBlocksRef.current.get(cur.tabKey) ?? null;
    if (patch.scroll === undefined && patch.blockId === undefined) return state;
    const next = updateCurrent(state, patch);
    if (next !== state) historyRef.current = next;
    return next;
  }, []);

  const restoreViewState = useCallback((loc: NavLocation) => {
    const seq = ++restoreSeqRef.current;
    const delays = [0, 60, 160, 320, 600, 1000, 1500, 2200];
    let attempt = 0;
    const wantsBlock = loc.kind === "note" && !!loc.blockId;
    const run = () => {
      if (restoreSeqRef.current !== seq) return;
      const root = findViewRoot(loc.tabKey);
      const last = attempt >= delays.length - 1;
      let done = false;
      if (wantsBlock) {
        if (root && hasBlockRow(root, loc.blockId!)) {
          window.dispatchEvent(
            new CustomEvent("aswattha:jump-block", { detail: { noteId: loc.noteId, blockId: loc.blockId } }),
          );
          done = true;
        } else if (last) {
          if (root) applyScrollTop(root, loc.scroll ?? 0);
          done = true;
        }
      } else if (root) {
        done = applyScrollTop(root, loc.scroll ?? 0);
      }
      attempt += 1;
      if (!done && attempt < delays.length) window.setTimeout(run, delays[attempt]);
    };
    run();
  }, []);

  const recordLocation = useCallback(
    (loc: NavLocation) => {
      const captured = captureCurrentIntoHistory();
      const next = pushLocation(captured, loc);
      if (next !== historyRef.current) {
        historyRef.current = next;
        setHistoryState(next);
      }
    },
    [captureCurrentIntoHistory],
  );

  const tabLocation = useCallback((tab: Tab, clearPrefill = false): NavLocation => {
    const mode =
      tab.kind === "note" && tab.noteId ? noteModeOf(noteModesRef.current, tab.noteId) : undefined;
    return locationFromTab(tab, prefillForTab(tab, prefillRef.current, clearPrefill), mode);
  }, []);

  const moveHistory = useCallback(
    (dir: -1 | 1) => {
      const captured = captureCurrentIntoHistory();
      const move = dir === -1 ? historyGoBack(captured) : historyGoForward(captured);
      if (!move) return;
      historyRef.current = move.state;
      setHistoryState(move.state);
      const nav = navRef.current;
      const targetKey = move.target.tabKey;
      if (nav.splitKey !== null && targetKey === nav.splitKey) {
        updateNav((cur) => focusPaneNav(cur, "right"));
      } else if (nav.splitKey !== null && targetKey === nav.activeKey) {
        updateNav((cur) => focusPaneNav(cur, "left"));
      } else {
        applyLocation(move.target, { fromHistory: true });
      }
      restoreViewState(move.target);
    },
    [applyLocation, captureCurrentIntoHistory, restoreViewState, updateNav],
  );

  const goBack = useCallback(() => moveHistory(-1), [moveHistory]);
  const goForward = useCallback(() => moveHistory(1), [moveHistory]);

  const setNoteMode = useCallback(
    (id: string, mode: NoteMode) => {
      const summary = notesRef.current.find((n) => n.id === id);
      const title = summary?.title ?? "Note";
      const loc: NavLocation = { tabKey: `note:${id}`, kind: "note", noteId: id, noteMode: mode, title };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate: summary?.title ?? null });
    },
    [applyLocation, recordLocation],
  );

  const openSurface = useCallback(
    (kind: OpenKind, prefill?: string) => {
      // History, Cultivate and Read are modes of a note, not tabs: they always
      // open inside the note tab of the note they are about.
      if (isNoteTool(kind)) {
        const active = navRef.current.tabs.find((t) => t.key === focusedKeyOf(navRef.current));
        const noteId =
          prefill ?? (active?.kind === "note" ? active.noteId : undefined) ?? recentNoteIdsRef.current[0];
        if (!noteId) {
          toast(
            kind === "history"
              ? "Open a note first to see its history"
              : kind === "cultivate"
                ? "Open a note first to cultivate it"
                : "Open a note first to read over it",
          );
          return;
        }
        setNoteMode(noteId, kind);
        return;
      }
      const loc: NavLocation = { tabKey: kind, kind, title: defaultTabTitle(kind) };
      if (PREFILL_KINDS.has(kind)) loc.prefill = prefill ?? null;
      recordLocation(loc);
      applyLocation(loc);
    },
    [applyLocation, recordLocation, setNoteMode, toast],
  );

  const showInCanopy = useCallback(
    (id: string) => {
      openSurface("explore");
      setCanopyFocus({ id, nonce: Date.now() + Math.random() });
    },
    [openSurface],
  );

  const openLexiconWord = useCallback(
    (wordId: string) => {
      setLexiconFocus(wordId);
      openSurface("lexicon");
    },
    [openSurface],
  );

  const clearLexiconFocus = useCallback(() => setLexiconFocus(null), []);

  const setTabTitle = useCallback(
    (key: string, title: string) => {
      updateNav((cur) => retitleTabNav(cur, key, title));
    },
    [updateNav],
  );

  const openBoard = useCallback(
    async (boardId?: string, title?: string): Promise<void> => {
      // W53: the Board surface is the Boards shelf — never an auto-created
      // "Argument map". Only an explicit board id opens a board tab.
      if (!boardId) {
        const shelf: NavLocation = { tabKey: "board", kind: "board", title: defaultTabTitle("board") };
        recordLocation(shelf);
        applyLocation(shelf);
        setSidebarMode("boards");
        return;
      }
      try {
        const key = `board:${boardId}`;
        const tabTitle = title ?? "Board";
        const loc: NavLocation = { tabKey: key, kind: "board", boardId, title: tabTitle };
        recordLocation(loc);
        applyLocation(loc, { titleUpdate: tabTitle });
        try {
          localStorage.setItem("aswattha.board.last", boardId);
        } catch {
          /* ignore */
        }
      } catch (e) {
        toast(`Could not open a board: ${String(e)}`, "error");
      }
    },
    [applyLocation, recordLocation, toast],
  );

  const openNote = useCallback(
    (id: string, titleHint?: string) => {
      const summary = notesRef.current.find((n) => n.id === id);
      const titleUpdate = summary?.title ?? titleHint ?? null;
      const loc: NavLocation = {
        tabKey: `note:${id}`,
        kind: "note",
        noteId: id,
        noteMode: noteModeOf(noteModesRef.current, id),
        title: titleUpdate ?? "Stream",
      };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate });
    },
    [applyLocation, recordLocation],
  );

  const openHistory = useCallback((id: string) => setNoteMode(id, "history"), [setNoteMode]);

  const openSource = useCallback(
    (id: string, title?: string, focus?: Omit<SourceFocus, "sourceId" | "nonce">) => {
      const key = `source:${id}`;
      const existing = navRef.current.tabs.find((t) => t.key === key);
      if (focus) setSourceFocus({ ...focus, sourceId: id, nonce: Date.now() + Math.random() });
      const loc: NavLocation = { tabKey: key, kind: "source", sourceId: id, title: title ?? existing?.title ?? "Source" };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate: title ?? null });
    },
    [applyLocation, recordLocation],
  );

  const openYouTubeVideo = useCallback(
    (id: string, opts?: { startMs?: number | null; title?: string }) => {
      const key = `youtube:${id}`;
      const existing = navRef.current.tabs.find((t) => t.key === key);
      if (opts?.startMs != null) {
        setYoutubeFocus({ videoId: id, startMs: opts.startMs, nonce: Date.now() + Math.random() });
      }
      const loc: NavLocation = {
        tabKey: key,
        kind: "youtube",
        videoId: id,
        title: opts?.title ?? existing?.title ?? "Video",
      };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate: opts?.title ?? null });
    },
    [applyLocation, recordLocation],
  );

  const openEssay = useCallback(
    (id: string, opts?: { title?: string }) => {
      const key = `essay:${id}`;
      const existing = navRef.current.tabs.find((t) => t.key === key);
      const loc: NavLocation = {
        tabKey: key,
        kind: "essay",
        essayId: id,
        title: opts?.title ?? existing?.title ?? "Essay",
      };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate: opts?.title ?? null });
    },
    [applyLocation, recordLocation],
  );

  const openBookAt = useCallback(
    (bookId: number, opts?: { highlightId?: number | null; location?: string | null }) => {
      setBookFocus({ bookId, highlightId: opts?.highlightId ?? null, location: opts?.location ?? null, nonce: Date.now() + Math.random() });
      openSurface("library");
    },
    [openSurface],
  );

  const quoteIntoStream = useCallback(
    async (input: {
      text: string;
      source: SourceRef;
      sourceTitle?: string;
      annotation?: { block_id: string; start: number; end: number } | null;
      synthesis?: string | null;
    }) => {
      try {
        const tabsNow = navRef.current.tabs;
        const activeTab = tabsNow.find((t) => t.key === navRef.current.activeKey);
        let target: { id: string; title: string } | null = null;
        if (activeTab?.kind === "note" && activeTab.noteId) {
          target = { id: activeTab.noteId, title: activeTab.title };
        } else {
          const recent = tabsNow.find((t) => t.kind === "note" && t.noteId);
          if (recent?.noteId) target = { id: recent.noteId, title: recent.title };
        }
        let created = false;
        if (!target) {
          const title = input.sourceTitle ? `Quotes — ${input.sourceTitle}` : "Quotes";
          const summary = await backend.createNote({ title, body: "", note_type: null, tags: [], folder: null });
          upsertNote(summary);
          target = { id: summary.id, title: summary.title };
          created = true;
          void refreshGraph();
          void refreshHome();
        }
        const note = target;
        await backend.quoteInsert({
          note: note.id,
          text: input.text,
          source: input.source,
          synthesis: input.synthesis?.trim() ? input.synthesis.trim() : null,
          annotation: input.annotation ?? null,
        });
        window.dispatchEvent(new CustomEvent("aswattha:note-changed", { detail: note.id }));
        toast(`Quoted from ${input.sourceTitle ?? "the source"} — in “${note.title}”`, "ok", {
          label: "Open",
          run: () => openNote(note.id, note.title),
        });
        return { noteId: note.id, title: note.title, created };
      } catch (e) {
        toast(String(e), "error");
        return null;
      }
    },
    [backend, openNote, refreshGraph, refreshHome, toast, upsertNote],
  );


  const openConcept = useCallback(
    (id: string, title?: string) => {
      const key = "concept:" + id;
      const existing = navRef.current.tabs.find((t) => t.key === key);
      const name = title ?? conceptsRef.current.find((c) => c.id === id)?.name ?? existing?.title ?? "Concept";
      const loc: NavLocation = { tabKey: key, kind: "concept", conceptId: id, title: name };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate: name });
    },
    [applyLocation, recordLocation],
  );

  const openFolder = useCallback(
    (path: string) => {
      const clean = path.replace(/\\/g, "/").replace(/^notes\//, "").replace(/^\/+|\/+$/g, "");
      const key = `folder:${clean}`;
      const existing = navRef.current.tabs.find((t) => t.key === key);
      const name = clean ? clean.slice(clean.lastIndexOf("/") + 1) : "Vault";
      const title = existing?.title ?? name;
      const loc: NavLocation = { tabKey: key, kind: "folder", folderPath: clean, title };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate: title });
    },
    [applyLocation, recordLocation],
  );

  const conceptPromote = useCallback(
    async (name: string | null, members: string[]): Promise<Concept | null> => {
      try {
        const c = await backend.conceptPromote(name, members);
        await refreshConcepts();
        void refreshGraph();
        toast("New branch: " + c.name, "ok");
        return c;
      } catch (e) {
        toast("Could not make the branch: " + String(e instanceof Error ? e.message : e), "error");
        return null;
      }
    },
    [backend, refreshConcepts, refreshGraph, toast],
  );

  const conceptAcceptSuggestion = useCallback(
    async (s: ConceptSuggestion): Promise<Concept | null> => {
      try {
        const c = await backend.conceptAccept(s.members, s.name);
        await refreshConcepts();
        void refreshGraph();
        toast("Accepted " + c.name, "ok");
        return c;
      } catch (e) {
        toast("Could not accept the suggestion: " + String(e instanceof Error ? e.message : e), "error");
        return null;
      }
    },
    [backend, refreshConcepts, refreshGraph, toast],
  );

  const conceptDismissSuggestion = useCallback(
    async (members: string[]) => {
      try {
        await backend.conceptDismiss(members);
        await refreshConcepts();
      } catch (e) {
        toast(String(e instanceof Error ? e.message : e), "error");
      }
    },
    [backend, refreshConcepts, toast],
  );

  const conceptRecompute = useCallback(async () => {
    try {
      const report = await backend.conceptsRecompute();
      await refreshConcepts();
      void refreshGraph();
      toast("Concepts recomputed — " + report.created + " new, " + report.updated + " refreshed", "ok");
    } catch (e) {
      toast("Could not recompute: " + String(e instanceof Error ? e.message : e), "error");
    }
  }, [backend, refreshConcepts, refreshGraph, toast]);

  const closeTab = useCallback(
    (key: string) => {
      const prev = navRef.current;
      const tab = prev.tabs.find((t) => t.key === key);
      if (!tab || !tab.closable) return;
      let next = closeTabNav(prev, key);
      const closedActive = prev.activeKey === key;
      const closedFocused = focusedKeyOf(prev) === key;
      if (closedActive) {
        const active = next.tabs.find((t) => t.key === next.activeKey);
        if (active && active.kind === "board" && !active.boardId) {
          const idx = prev.tabs.findIndex((t) => t.key === key);
          const fallback = next.tabs[Math.min(idx, next.tabs.length - 1)] ?? next.tabs[0];
          let pick =
            fallback && fallback.key !== next.splitKey && !(fallback.kind === "board" && !fallback.boardId)
              ? fallback
              : undefined;
          if (!pick) {
            pick = [...next.tabs]
              .reverse()
              .find((t) => t.key !== next.splitKey && !(t.kind === "board" && !t.boardId));
          }
          if (pick) next = { ...next, activeKey: pick.key };
        }
      }
      if (tab.kind === "note" && tab.noteId && noteModesRef.current[tab.noteId]) {
        const rest = { ...noteModesRef.current };
        delete rest[tab.noteId];
        noteModesRef.current = rest;
        setNoteModes(rest);
      }
      updateNav(() => next);
      updateTabGroups((groups) => reconcileGroups(next.tabs, groups));
      if (!closedFocused) return;
      const fallback = next.tabs.find((t) => t.key === next.activeKey);
      if (!fallback) return;
      const loc = tabLocation(fallback);
      recordLocation(loc);
    },
    [recordLocation, tabLocation, updateNav],
  );

  // A tab never outlives its note: once the vault's note list is authoritative,
  // restore tabs whose note is gone (or close a tab whose note was deleted mid
  // session) instead of leaving a dead stream with an error notice on it.
  useEffect(() => {
    if (!notesReadyRef.current) return;
    const prev = navRef.current;
    const { nav: next, closed } = dropMissingNoteTabs(prev, notes.map((n) => n.id));
    if (closed.length === 0) {
      bootPrunedRef.current = true;
      return;
    }
    for (const tab of closed) {
      if (tab.noteId && noteModesRef.current[tab.noteId]) {
        const rest = { ...noteModesRef.current };
        delete rest[tab.noteId];
        noteModesRef.current = rest;
        setNoteModes(rest);
      }
    }
    updateNav(() => next);
    updateTabGroups((groups) => reconcileGroups(next.tabs, groups));
    if (closed.some((t) => t.key === focusedKeyOf(prev))) {
      const fallback = next.tabs.find((t) => t.key === next.activeKey);
      if (fallback) recordLocation(tabLocation(fallback));
    }
    if (bootPrunedRef.current) {
      const first = closed[0];
      toast(
        closed.length === 1
          ? `“${first.title}” is no longer in the vault — closed`
          : `${closed.length} streams are no longer in the vault — closed`,
        "info",
      );
    }
    bootPrunedRef.current = true;
  }, [notes, recordLocation, tabLocation, toast, updateNav, updateTabGroups]);

  const renameBoard = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      const next = title.trim() || "Untitled board";
      try {
        const file = await backend.readBoard(id);
        await backend.saveBoard({ ...file, title: next });
        setBoards((prev) => prev.map((b) => (b.id === id ? { ...b, title: next } : b)));
        setTabTitle(`board:${id}`, next);
        return true;
      } catch (e) {
        toast(`Could not rename the board: ${String(e)}`, "error");
        return false;
      }
    },
    [backend, setTabTitle, toast],
  );

  const deleteBoard = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        await backend.deleteBoard(id);
        setBoards((prev) => prev.filter((b) => b.id !== id));
        closeTab(`board:${id}`);
        return true;
      } catch (e) {
        toast(`Could not delete the board: ${String(e)}`, "error");
        return false;
      }
    },
    [backend, closeTab, toast],
  );

  const cycleTab = useCallback(
    (dir: 1 | -1) => {
      const prev = navRef.current;
      const inRight = prev.splitKey !== null && prev.focusedPane === "right";
      const ring = prev.splitKey !== null ? prev.tabs.filter((t) => t.key !== (inRight ? prev.activeKey : prev.splitKey)) : prev.tabs;
      if (ring.length === 0) return;
      const cur = inRight ? prev.splitKey! : prev.activeKey;
      const idx = ring.findIndex((t) => t.key === cur);
      if (idx === -1) return;
      let next = ring[(idx + dir + ring.length) % ring.length];
      if (next && next.kind === "board" && !next.boardId) {
        if (dir === 1) {
          void openBoard();
          return;
        }
        next = ring[(ring.indexOf(next) + dir + ring.length) % ring.length];
      }
      if (!next || next.key === cur) return;
      const loc = tabLocation(next);
      recordLocation(loc);
      applyLocation(loc);
    },
    [applyLocation, openBoard, recordLocation, tabLocation],
  );

  const newNote = useCallback(
    async (input?: Partial<NewNoteInput>): Promise<NoteSummary | null> => {
      if (!vault) return null;
      try {
        const created = await backend.createNote({
          title: input?.title ?? "Untitled",
          body: input?.body ?? "",
          note_type: input?.note_type ?? null,
          tags: input?.tags ?? [],
          folder: input?.folder ?? null,
        });
        upsertNote(created);
        openNote(created.id, created.title);
        void refreshGraph();
        void refreshHome();
        return created;
      } catch (e) {
        toast(`Could not create note: ${String(e)}`, "error");
        return null;
      }
    },
    [backend, openNote, refreshGraph, refreshHome, toast, upsertNote, vault],
  );

  const renameNote = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      try {
        const updated = await backend.renameNote(id, title);
        upsertNote(updated);
        updateNav((cur) => retitleTabNav(cur, `note:${id}`, updated.title));
        void refreshGraph();
        void refreshHome();
        void backend
          .listNotes()
          .then((list) => {
            notesRef.current = list;
            setNotes(list);
          })
          .catch(() => {
            /* keep the upserted summary */
          });
        return true;
      } catch (e) {
        toast(`Could not rename: ${String(e)}`, "error");
        return false;
      }
    },
    [backend, refreshGraph, refreshHome, toast, updateNav, upsertNote],
  );

  const moveNote = useCallback(
    async (id: string, folder: string): Promise<boolean> => {
      const note = notesRef.current.find((n) => n.id === id);
      if (!note) return false;
      const fromFolder = folderOf(note.path);
      const toFolder = folder.trim();
      if (fromFolder === toFolder) return false;
      const newPath = toFolder ? `notes/${toFolder}/${noteSlug(note.path)}.md` : `notes/${noteSlug(note.path)}.md`;
      try {
        const updated = await backend.moveNote(id, newPath);
        upsertNote(updated);
        void refreshGraph();
        void refreshHome();
        toast(`Moved “${note.title}” · ${fromFolder || "notes"} → ${toFolder || "notes"}`, "info", {
          label: "Undo",
          run: () => {
            void (async () => {
              try {
                const back = await backend.moveNote(id, note.path);
                upsertNote(back);
                void refreshGraph();
              } catch (e) {
                toast(`Could not undo move: ${String(e)}`, "error");
              }
            })();
          },
        });
        return true;
      } catch (e) {
        toast(`Could not move note: ${String(e)}`, "error");
        return false;
      }
    },
    [backend, refreshGraph, refreshHome, toast, upsertNote],
  );

  const createFolder = useCallback(
    async (parent: string, name: string): Promise<string | null> => {
      const cleanParent = parent.replace(/\\/g, "/").replace(/^notes\//, "").replace(/^\/+|\/+$/g, "");
      const cleanName = name.trim();
      if (!cleanName) return null;
      const rel = cleanParent ? `${cleanParent}/${cleanName}` : cleanName;
      try {
        const tree = await backend.createFolder(rel);
        notesRef.current = tree.notes;
        setNotes(tree.notes);
        setFolders(tree.folders);
        return rel;
      } catch (e) {
        toast(`Could not create folder: ${String(e)}`, "error");
        return null;
      }
    },
    [backend, toast],
  );

  const renameFolder = useCallback(
    async (path: string, newName: string): Promise<boolean> => {
      const cleanName = newName.trim();
      if (!cleanName) return false;
      try {
        const tree = await backend.renameFolder(path, cleanName);
        notesRef.current = tree.notes;
        setNotes(tree.notes);
        setFolders(tree.folders);
        void refreshGraph();
        void refreshHome();
        return true;
      } catch (e) {
        toast(`Could not rename folder: ${String(e)}`, "error");
        return false;
      }
    },
    [backend, refreshGraph, refreshHome, toast],
  );

  const scheduleGraphRefresh = useCallback(() => {
    if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      if (backend.graphHome) {
        void backend
          .graphHome()
          .then((gh) => {
            setGraph(gh.graph);
            setHome(gh.home);
          })
          .catch(() => {
            void refreshGraph();
            void refreshHome();
          });
        return;
      }
      void refreshGraph();
      void refreshHome();
    }, 600);
  }, [backend, refreshGraph, refreshHome]);

  const saveNote = useCallback(
    async (id: string, body: string): Promise<NoteWriteResult | null> => {
      try {
        const res = await backend.writeNote(id, body);
        const existing = notesRef.current.find((n) => n.id === id);
        if (!existing || existing.title !== res.note.title || existing.path !== res.note.path || existing.note_type !== res.note.note_type) {
          upsertNote(res.note);
        }
        updateNav((cur) => retitleTabNav(cur, `note:${id}`, res.note.title));
        scheduleGraphRefresh();
        return res;
      } catch (e) {
        toast(`Could not save: ${String(e)}`, "error");
        return null;
      }
    },
    [backend, scheduleGraphRefresh, toast, updateNav, upsertNote],
  );

  const saveVersion = useCallback(
    async (id: string, label?: string): Promise<NoteMoment | null> => {
      try {
        const moment = await backend.versionSave(id, label);
        void refreshHome();
        return moment;
      } catch (e) {
        toast(`Could not save version: ${String(e)}`, "error");
        return null;
      }
    },
    [backend, refreshHome, toast],
  );

  const keepThought = useCallback(
    async (text: string): Promise<Thought | null> => {
      try {
        const t = await backend.keepThought(text);
        setThoughts((prev) => [t, ...prev]);
        void refreshHome();
        return t;
      } catch (e) {
        toast(String(e instanceof Error ? e.message : e), "error");
        return null;
      }
    },
    [backend, refreshHome, toast],
  );

  const deleteThought = useCallback(
    async (id: string) => {
      try {
        await backend.deleteThought(id);
        setThoughts((prev) => prev.filter((t) => t.id !== id));
        void refreshHome();
      } catch (e) {
        toast(`Could not delete thought: ${String(e)}`, "error");
      }
    },
    [backend, refreshHome, toast],
  );

  const updateThought = useCallback(
    async (id: string, patch: ThoughtPatch): Promise<Thought | null> => {
      try {
        const updated = await backend.updateThought(id, patch);
        setThoughts((prev) => prev.map((t) => (t.id === id ? updated : t)));
        void refreshHome();
        return updated;
      } catch (e) {
        toast(String(e instanceof Error ? e.message : e), "error");
        return null;
      }
    },
    [backend, refreshHome, toast],
  );

  const forkThought = useCallback(
    async (id: string, text?: string): Promise<Thought | null> => {
      try {
        const forked = await backend.forkThought(id, text);
        setThoughts((prev) => [forked, ...prev]);
        return forked;
      } catch (e) {
        toast(String(e instanceof Error ? e.message : e), "error");
        return null;
      }
    },
    [backend, toast],
  );

  const restoreThought = useCallback(
    async (thought: Thought): Promise<Thought | null> => {
      try {
        const restored = await backend.restoreThought(thought);
        setThoughts((prev) => (prev.some((t) => t.id === restored.id) ? prev : [restored, ...prev]));
        void refreshHome();
        return restored;
      } catch (e) {
        toast(String(e instanceof Error ? e.message : e), "error");
        return null;
      }
    },
    [backend, refreshHome, toast],
  );

  const crystallizeThought = useCallback(
    async (id: string, opts?: CrystallizeOptions) => {
      try {
        const note = await backend.crystallizeThought(id, opts);
        setThoughts((prev) => prev.filter((t) => t.id !== id));
        upsertNote(note);
        openNote(note.id, note.title);
        void refreshGraph();
        void refreshHome();
        toast(`Crystallized into “${note.title}”`, "ok");
      } catch (e) {
        toast(`Could not crystallize: ${String(e)}`, "error");
      }
    },
    [backend, openNote, refreshGraph, refreshHome, toast, upsertNote],
  );

  const activateTab = useCallback(
    (key: string) => {
      const cur = navRef.current;
      const tab = cur.tabs.find((t) => t.key === key);
      if (!tab) return;
      if (key === cur.activeKey && cur.focusedPane === "left") return;
      const inRight = cur.splitKey !== null && key === cur.splitKey;
      if (inRight) {
        recordLocation(tabLocation(tab));
        updateNav((prev) => activateTabNav(prev, key));
        setPaletteOpen(false);
        if (tab.kind === "note" && tab.noteId) rememberRecent(tab.noteId);
        return;
      }
      const freshTitle =
        tab.kind === "note" && tab.noteId ? notesRef.current.find((n) => n.id === tab.noteId)?.title : undefined;
      const nextTab: Tab = freshTitle && freshTitle !== tab.title ? { ...tab, title: freshTitle } : tab;
      recordLocation(tabLocation(nextTab, true));
      updateNav((prev) => activateTabNav(nextTab !== tab ? withTabNav(prev, nextTab, true) : prev, key));
      setPaletteOpen(false);
      if (tab.kind === "think") setThinkPrefill(null);
      if (tab.kind === "internet") setInternetPrefill(null);
      if (tab.kind === "note" && tab.noteId) rememberRecent(tab.noteId);
    },
    [rememberRecent, recordLocation, tabLocation, updateNav],
  );

  const recordFocusedTab = useCallback(
    (tab: Tab | null | undefined) => {
      if (tab) recordLocation(tabLocation(tab));
    },
    [recordLocation, tabLocation],
  );

  const setSplit = useCallback(
    (key: string) => {
      const nav = navRef.current;
      const tab = nav.tabs.find((t) => t.key === key);
      if (!tab) return;
      recordLocation(tabLocation(tab));
      updateNav((cur) => splitWithNav(cur, key));
      setPaletteOpen(false);
    },
    [recordLocation, tabLocation, updateNav],
  );

  const clearSplit = useCallback(() => {
    const nav = navRef.current;
    if (nav.splitKey === null) return;
    const leftTab = nav.tabs.find((t) => t.key === nav.activeKey);
    if (nav.focusedPane === "right") recordFocusedTab(leftTab);
    updateNav((cur) => clearSplitNav(cur));
  }, [recordFocusedTab, updateNav]);

  const toggleSplitRight = useCallback(() => {
    const nav = navRef.current;
    if (nav.splitKey !== null && nav.focusedPane === "right") {
      recordFocusedTab(nav.tabs.find((t) => t.key === nav.activeKey));
    }
    updateNav((cur) => toggleSplitNav(cur));
  }, [recordFocusedTab, updateNav]);

  const focusPane = useCallback(
    (pane: Pane) => {
      updateNav((cur) => focusPaneNav(cur, pane));
    },
    [updateNav],
  );

  const moveToOtherPane = useCallback(
    (key: string) => {
      const tab = navRef.current.tabs.find((t) => t.key === key);
      if (!tab) return;
      recordLocation(tabLocation(tab));
      updateNav((cur) => moveToOtherPaneNav(cur, key));
      setPaletteOpen(false);
    },
    [recordLocation, tabLocation, updateNav],
  );

  const dropTabOnPane = useCallback(
    (key: string, pane: Pane) => {
      const tab = navRef.current.tabs.find((t) => t.key === key);
      if (!tab) return;
      recordLocation(tabLocation(tab));
      updateNav((cur) => dropTabOnPaneNav(cur, key, pane));
    },
    [recordLocation, tabLocation, updateNav],
  );

  const moveTabTo = useCallback(
    (key: string, index: number) => {
      updateNav((cur) => {
        const tabs = moveTab(cur.tabs, key, index);
        if (tabs === cur.tabs) return cur;
        updateTabGroups((groups) => reconcileGroups(tabs, groups));
        return { ...cur, tabs };
      });
    },
    [updateNav, updateTabGroups],
  );

  const nudgeTab = useCallback(
    (key: string, dir: 1 | -1) => {
      updateNav((cur) => {
        const tabs = moveTabByOffset(cur.tabs, key, dir);
        if (tabs === cur.tabs) return cur;
        updateTabGroups((groups) => reconcileGroups(tabs, groups));
        return { ...cur, tabs };
      });
    },
    [updateNav, updateTabGroups],
  );

  const groupTabs = useCallback(
    (keys: string[]) => {
      const cur = navRef.current.tabs;
      const prev = tabGroupsRef.current;
      const groups = createTabGroup(cur, prev, keys);
      const created = groups.find((g) => !prev.some((o) => o.id === g.id));
      if (!created) return;
      updateTabGroups(() => groups);
      const packed = packGroup(cur, created.keys);
      if (packed !== cur) updateNav((nav) => ({ ...nav, tabs: packed }));
    },
    [updateNav, updateTabGroups],
  );

  const renameTabGroup = useCallback(
    (id: string, name: string) => updateTabGroups((groups) => renameTabGroupOf(groups, id, name)),
    [updateTabGroups],
  );
  const setTabGroupColor = useCallback(
    (id: string, color: GroupColor) => updateTabGroups((groups) => setTabGroupColorOf(groups, id, color)),
    [updateTabGroups],
  );
  const cycleTabGroupColor = useCallback(
    (id: string) => updateTabGroups((groups) => cycleTabGroupColorOf(groups, id)),
    [updateTabGroups],
  );
  const toggleTabGroupCollapsed = useCallback(
    (id: string) => updateTabGroups((groups) => toggleTabGroupCollapsedOf(groups, id)),
    [updateTabGroups],
  );
  const ungroupTab = useCallback((key: string) => updateTabGroups((groups) => ungroupTabKey(groups, key)), [updateTabGroups]);
  const ungroupGroup = useCallback((id: string) => updateTabGroups((groups) => ungroupGroupOf(groups, id)), [updateTabGroups]);

  const setSplitRatio = useCallback((ratio: number) => {
    setSplitRatioState(clampStoredRatio(ratio));
  }, []);

  const clearThinkPrefill = useCallback(() => setThinkPrefill(null), []);
  const clearCanopyFocus = useCallback(() => setCanopyFocus(null), []);

  const toggleRail = useCallback((tab: RailState["tab"]) => {
    setRailRaw((prev) => {
      const next: RailState = prev.open && prev.tab === tab ? { open: false, tab } : { open: true, tab };
      if (tab === "graph") writeGraphPanelPref(next.open);
      writeRailSession(next);
      return next;
    });
  }, []);

  const toggleSidebar = useCallback(() => setSidebarCollapsed((v) => !v), []);
  const setTheme = useCallback((t: Theme) => setThemeModeState(t), []);
  const setThemeMode = useCallback((m: ThemeMode) => setThemeModeState(m), []);
  const toggleTheme = useCallback(
    () =>
      setThemeModeState((m) => {
        const resolved = m === "auto" ? systemTheme() : m;
        return resolved === "night" ? "day" : "night";
      }),
    [],
  );
  const setZoom = useCallback((z: number) => setZoomState(clampZoom(z)), []);
  const zoomIn = useCallback(() => {
    setZoomState((cur) => {
      const next = ZOOM_STEPS.find((s) => s > cur + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      toast(`Content zoom · ${Math.round(next * 100)}%`);
      return next;
    });
  }, [toast]);
  const zoomOut = useCallback(() => {
    setZoomState((cur) => {
      const prev = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001) ?? ZOOM_STEPS[0];
      toast(`Content zoom · ${Math.round(prev * 100)}%`);
      return prev;
    });
  }, [toast]);
  const resetZoom = useCallback(() => {
    setZoomState(1);
    toast("Content zoom · 100%");
  }, [toast]);
  const setSidebarWidth = useCallback((w: number) => setSidebarWidthState(clampSidebarWidth(w)), []);

  const openVault = useCallback(
    async (path: string): Promise<string | null> => {
      try {
        const info = await backend.openVault(path);
        setBootError(null);
        await loadVault(info);
        toast(`Opened ${info.name}`, "ok");
        return null;
      } catch (e) {
        return String(e);
      }
    },
    [backend, loadVault, toast],
  );

  const createVault = useCallback(
    async (path: string, name?: string): Promise<string | null> => {
      try {
        const info = await backend.createVault(path, name);
        setBootError(null);
        await loadVault(info);
        toast(`Created ${info.name}`, "ok");
        return null;
      } catch (e) {
        return String(e);
      }
    },
    [backend, loadVault, toast],
  );

  const pickFolder = useCallback(async (): Promise<string | null> => {
    try {
      return await backend.pickFolder();
    } catch (e) {
      toast(`Folder picker failed: ${String(e)}`, "error");
      return null;
    }
  }, [backend, toast]);

  const exportAswVault = useCallback(
    async (dir: string): Promise<string[] | null> => {
      try {
        const written = await backend.exportAswVault(dir);
        toast(`Exported ${written.length} stream${written.length === 1 ? "" : "s"} as .asw`, "ok");
        return written;
      } catch (e) {
        toast(`.asw export failed: ${String(e)}`, "error");
        return null;
      }
    },
    [backend, toast],
  );

  const windowAction = useCallback(
    async (action: "minimize" | "toggle_maximize" | "close") => {
      if (backend.kind === "tauri") {
        try {
          await backend.windowAction(action);
        } catch (e) {
          toast(String(e), "error");
        }
      } else {
        toast("Window controls live in the desktop app");
      }
    },
    [backend, toast],
  );

  const activeTab = useMemo(() => tabs.find((t) => t.key === activeKey) ?? tabs[0], [tabs, activeKey]);
  const splitTab = useMemo(() => (splitKey ? (tabs.find((t) => t.key === splitKey) ?? null) : null), [tabs, splitKey]);
  const focusedKey = focusedPane === "right" && splitKey ? splitKey : activeKey;
  const focusedTab = focusedPane === "right" && splitTab ? splitTab : activeTab;

  const value: AppStore = {
    backend,
    booting,
    bootProgress,
    vault,
    bootError,
    recentVaults,
    notesReady,
    notes,
    boards,
    folders,
    graph,
    concepts,
    conceptSuggestions,
    home,
    thoughts,
    tabs,
    tabGroups,
    activeKey,
    activeTab,
    splitKey,
    splitTab,
    focusedPane,
    focusedKey,
    focusedTab,
    splitRatio,
    theme,
    themeMode,
    zoom,
    sidebarWidth,
    paletteOpen,
    sidebarCollapsed,
    sidebarMode,
    rail,
    thinkPrefill,
    internetPrefill,
    noteModes,
    lexiconFocus,
    canopyFocus,
    toasts,
    recentNoteIds,
    indexedAt,
    noteStatus,
    canGoBack: historyCanGoBack(historyState),
    canGoForward: historyCanGoForward(historyState),
    goBack,
    goForward,
    setNoteStatus,
    setPaletteOpen,
    toggleSidebar,
    setSidebarMode,
    setTheme,
    setThemeMode,
    toggleTheme,
    setZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    setSidebarWidth,
    openSurface,
    openLexiconWord,
    clearLexiconFocus,
    openBoard,
    refreshBoards,
    renameBoard,
    deleteBoard,
    setTabTitle,
    openNote,
    openHistory,
    setNoteMode,
    openSource,
    openBookAt,
    quoteIntoStream,
    sourceFocus,
    bookFocus,
    youtubeFocus,
    openYouTubeVideo,
    openEssay,
    openConcept,
    openFolder,
    refreshConcepts,
    conceptPromote,
    conceptAcceptSuggestion,
    conceptDismissSuggestion,
    conceptRecompute,
    activateTab,
    setSplit,
    clearSplit,
    toggleSplitRight,
    focusPane,
    moveToOtherPane,
    dropTabOnPane,
    setSplitRatio,
    closeTab,
    cycleTab,
    moveTabTo,
    nudgeTab,
    groupTabs,
    renameTabGroup,
    setTabGroupColor,
    cycleTabGroupColor,
    toggleTabGroupCollapsed,
    ungroupTab,
    ungroupGroup,
    newNote,
    renameNote,
    moveNote,
    createFolder,
    renameFolder,
    saveNote,
    saveVersion,
    keepThought,
    deleteThought,
    updateThought,
    forkThought,
    restoreThought,
    crystallizeThought,
    clearThinkPrefill,
    showInCanopy,
    clearCanopyFocus,
    upsertNote,
    refreshAll,
    refreshHome,
    refreshGraph,
    setRail,
    toggleRail,
    toast,
    dismissToast,
    openVault,
    createVault,
    pickFolder,
    exportAswVault,
    windowAction,
  };

  runtime.state = value;
  useLayoutEffect(() => {
    const prev = publishedRef.current;
    publishedRef.current = value;
    if (!prev || prev === value) return;
    const listeners = [...runtime.listeners];
    for (const l of listeners) {
      if (!l.deps) {
        l.notify();
        continue;
      }
      for (const k of l.deps.current) {
        if (!Object.is((prev as unknown as Record<string, unknown>)[k], (value as unknown as Record<string, unknown>)[k])) {
          l.notify();
          break;
        }
      }
    }
  });

  return <RuntimeCtx.Provider value={runtime}>{children}</RuntimeCtx.Provider>;
}

/** Subscribe to the whole store, re-rendering only when a field read during
 *  render actually changes. The returned proxy always reads the latest state. */
export function useApp(): AppStore {
  const runtime = useContext(RuntimeCtx);
  if (!runtime) throw new Error("useApp must be used inside AppProvider");
  const trackedRef = useRef<Set<string>>(new Set());
  const depsRef = useRef<Set<string>>(new Set());
  const trackingRef = useRef(true);
  trackingRef.current = true;
  const [, force] = useReducer((c: number) => c + 1, 0);
  const proxyRef = useRef<AppStore | null>(null);
  if (!proxyRef.current) {
    proxyRef.current = new Proxy({} as AppStore, {
      get(_target, prop) {
        if (typeof prop === "string" && trackingRef.current) trackedRef.current.add(prop);
        return (runtime.state as unknown as Record<string | symbol, unknown>)[prop];
      },
      has(_target, prop) {
        return prop in (runtime.state as unknown as object);
      },
      ownKeys() {
        return Reflect.ownKeys(runtime.state as unknown as object);
      },
      getOwnPropertyDescriptor(_target, prop) {
        return { configurable: true, enumerable: true, value: (runtime.state as unknown as Record<string | symbol, unknown>)[prop] };
      },
    });
  }
  useLayoutEffect(() => {
    depsRef.current = new Set(trackedRef.current);
    trackedRef.current.clear();
    trackingRef.current = false;
  });
  useEffect(() => {
    const listener: StoreListener = { deps: depsRef, notify: () => force() };
    runtime.listeners.add(listener);
    return () => {
      runtime.listeners.delete(listener);
    };
  }, [runtime]);
  return proxyRef.current;
}

/** Fine-grained selector subscription with a custom equality check. */
export function useAppSelector<T>(
  selector: (state: AppStore) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const runtime = useContext(RuntimeCtx);
  if (!runtime) throw new Error("useAppSelector must be used inside AppProvider");
  const selRef = useRef(selector);
  selRef.current = selector;
  const eqRef = useRef(isEqual);
  eqRef.current = isEqual;
  const [, force] = useReducer((c: number) => c + 1, 0);
  const value = selector(runtime.state);
  const lastRef = useRef<T>(value);
  if (!eqRef.current(lastRef.current, value)) lastRef.current = value;
  useEffect(() => {
    const listener: StoreListener = {
      notify: () => {
        const next = selRef.current(runtime.state);
        if (!eqRef.current(lastRef.current, next)) force();
      },
    };
    runtime.listeners.add(listener);
    return () => {
      runtime.listeners.delete(listener);
    };
  }, [runtime]);
  return lastRef.current;
}
