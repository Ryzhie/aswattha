import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getBackend } from "../lib/backend";
import { folderOf, noteSlug } from "../lib/format";
import { readGraphPanelPref, writeGraphPanelPref } from "../note/localGraph";
import type {
  Backend,
  CrystallizeOptions,
  Graph,
  HomeSummary,
  NewNoteInput,
  NoteMoment,
  NoteSummary,
  NoteWriteResult,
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
  ensureTab,
  goBack as historyGoBack,
  goForward as historyGoForward,
  homeLocation,
  locationFromTab,
  pushLocation,
  updateCurrent,
  type HistoryState,
  type NavLocation,
  type TabKind,
} from "./navigation";
import { applyScrollTop, findViewRoot, hasBlockRow, readScrollTop } from "./viewState";

export type { TabKind } from "./navigation";
export type SurfaceKind = Exclude<TabKind, "note" | "board" | "history" | "source">;
export type Theme = "night" | "day";
export type ThemeMode = "night" | "day" | "auto";
export type SidebarMode = "files" | "search" | "thoughts" | "tags";

export interface Tab {
  key: string;
  kind: TabKind;
  noteId?: string;
  boardId?: string;
  sourceId?: string;
  title: string;
  closable: boolean;
}

export interface ToastAction {
  label: string;
  run: () => void;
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
  vault: VaultInfo | null;
  bootError: string | null;
  recentVaults: string[];
  notes: NoteSummary[];
  folders: string[];
  graph: Graph | null;
  home: HomeSummary | null;
  thoughts: Thought[];
  tabs: Tab[];
  activeKey: string;
  activeTab: Tab;
  theme: Theme;
  themeMode: ThemeMode;
  zoom: number;
  sidebarWidth: number;
  paletteOpen: boolean;
  sidebarCollapsed: boolean;
  sidebarMode: SidebarMode;
  rail: RailState;
  thinkPrefill: string | null;
  cultivatePrefill: string | null;
  readerPrefill: string | null;
  lexiconFocus: string | null;
  /** A note the Canopy should focus next (set by "Show in Canopy"). */
  canopyFocus: { id: string; nonce: number } | null;
  toasts: ToastMsg[];
  recentNoteIds: string[];
  indexedAt: number;
  noteStatus: NoteStatus | null;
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
  openSurface(kind: SurfaceKind, prefill?: string): void;
  openLexiconWord(wordId: string): void;
  clearLexiconFocus(): void;
  openBoard(boardId?: string, title?: string): Promise<void>;
  setTabTitle(key: string, title: string): void;
  openNote(id: string, titleHint?: string): void;
  openHistory(id: string): void;
  openSource(id: string, title?: string): void;
  closeTab(key: string): void;
  cycleTab(dir: 1 | -1): void;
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
  clearCultivatePrefill(): void;
  clearReaderPrefill(): void;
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
  windowAction(action: "minimize" | "toggle_maximize" | "close"): Promise<void>;
}

const Ctx = createContext<AppStore | null>(null);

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
  { key: "board", kind: "board", title: "Board", closable: false },
];

export function AppProvider({ children }: { children: ReactNode }) {
  const backend = useMemo(() => getBackend(), []);
  const [booting, setBooting] = useState(true);
  const [vault, setVault] = useState<VaultInfo | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [recentVaults, setRecentVaults] = useState<string[]>([]);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [home, setHome] = useState<HomeSummary | null>(null);
  const [thoughts, setThoughts] = useState<Thought[]>([]);
  const [tabs, setTabs] = useState<Tab[]>(BASE_TABS);
  const [activeKey, setActiveKey] = useState("home");
  const [themeMode, setThemeModeState] = useState<ThemeMode>(loadThemeMode);
  const [systemDark, setSystemDark] = useState<boolean>(() => systemTheme() === "night");
  const [zoom, setZoomState] = useState<number>(loadZoom);
  const [sidebarWidth, setSidebarWidthState] = useState<number>(loadSidebarWidth);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("files");
  const [rail, setRailRaw] = useState<RailState>(() => ({ open: readGraphPanelPref(), tab: "graph" }));
  const setRail = useCallback((next: RailState) => {
    if (next.tab === "graph") writeGraphPanelPref(next.open);
    setRailRaw(next);
  }, []);
  const [thinkPrefill, setThinkPrefill] = useState<string | null>(null);
  const [cultivatePrefill, setCultivatePrefill] = useState<string | null>(null);
  const [readerPrefill, setReaderPrefill] = useState<string | null>(null);
  const [lexiconFocus, setLexiconFocus] = useState<string | null>(null);
  const [canopyFocus, setCanopyFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [recentNoteIds, setRecentNoteIds] = useState<string[]>(loadRecent);
  const [indexedAt, setIndexedAt] = useState(Date.now());
  const [noteStatus, setNoteStatus] = useState<NoteStatus | null>(null);
  const [historyState, setHistoryState] = useState<HistoryState>(() => createHistory());
  const historyRef = useRef<HistoryState>(historyState);
  const tabsRef = useRef<Tab[]>(tabs);
  tabsRef.current = tabs;
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;
  const prefillRef = useRef({ think: thinkPrefill, cultivate: cultivatePrefill, reader: readerPrefill });
  prefillRef.current = { think: thinkPrefill, cultivate: cultivatePrefill, reader: readerPrefill };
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

  const refreshGraph = useCallback(async () => {
    if (!vault) return;
    try {
      setGraph(await backend.graph());
    } catch {
      /* keep the previous graph */
    }
  }, [backend, vault]);

  const refreshAll = useCallback(async () => {
    if (!vault) return;
    const [n, g, h, t, f] = await Promise.allSettled([
      backend.listNotes(),
      backend.graph(),
      backend.homeSummary(),
      backend.listThoughts(),
      backend.listFolders(),
    ]);
    if (n.status === "fulfilled") setNotes(n.value);
    if (g.status === "fulfilled") setGraph(g.value);
    if (h.status === "fulfilled") setHome(h.value);
    if (t.status === "fulfilled") setThoughts(t.value);
    if (f.status === "fulfilled") setFolders(f.value);
    setIndexedAt(Date.now());
  }, [backend, vault]);

  const loadVault = useCallback(
    async (info: VaultInfo) => {
      setVault(info);
      setTabs(BASE_TABS);
      setActiveKey("home");
      tabsRef.current = BASE_TABS;
      activeKeyRef.current = "home";
      const freshHistory = createHistory(homeLocation());
      historyRef.current = freshHistory;
      setHistoryState(freshHistory);
      restoreSeqRef.current += 1;
      setRailRaw({ open: readGraphPanelPref(), tab: "graph" });
      setNotes([]);
      setFolders([]);
      setGraph(null);
      setHome(null);
      setThoughts([]);
      const [n, g, h, t, f] = await Promise.allSettled([
        backend.listNotes(),
        backend.graph(),
        backend.homeSummary(),
        backend.listThoughts(),
        backend.listFolders(),
      ]);
      if (n.status === "fulfilled") setNotes(n.value);
      if (g.status === "fulfilled") setGraph(g.value);
      if (h.status === "fulfilled") setHome(h.value);
      if (t.status === "fulfilled") setThoughts(t.value);
      if (f.status === "fulfilled") setFolders(f.value);
      setIndexedAt(Date.now());
    },
    [backend],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const boot = await backend.bootstrap();
        if (cancelled) return;
        setRecentVaults(boot.recent_vaults ?? []);
        if (boot.boot_error) {
          setBootError(boot.boot_error);
          toast(boot.boot_error, "error");
        }
        if (boot.vault) await loadVault(boot.vault);
      } catch (e) {
        if (!cancelled) {
          setBootError(`Could not start: ${String(e)}`);
          toast(`Could not start: ${String(e)}`, "error");
        }
      } finally {
        if (!cancelled) setBooting(false);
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
  // touching history; recordLocation captures where the user is leaving and
  // pushes the new location; moveHistory walks the stack without pushing.
  const applyLocation = useCallback(
    (loc: NavLocation, opts?: { fromHistory?: boolean; titleUpdate?: string | null }) => {
      if (!opts?.fromHistory) restoreSeqRef.current += 1;
      const prevTabs = tabsRef.current;
      const existing = prevTabs.find((t) => t.key === loc.tabKey);
      let nextTabs = prevTabs;
      if (!existing) {
        let title = opts?.titleUpdate ?? loc.title ?? defaultTabTitle(loc.kind);
        if (loc.kind === "note" && loc.noteId) {
          const fresh = notesRef.current.find((n) => n.id === loc.noteId)?.title;
          if (fresh) title = opts?.titleUpdate ?? fresh;
        } else if (loc.kind === "history" && loc.noteId) {
          const fresh = notesRef.current.find((n) => n.id === loc.noteId)?.title;
          if (fresh) title = `History · ${fresh}`;
        }
        nextTabs = ensureTab(prevTabs, { ...loc, title }).tabs;
      } else if (opts?.titleUpdate && existing.title !== opts.titleUpdate) {
        const titleUpdate = opts.titleUpdate;
        nextTabs = prevTabs.map((t) => (t.key === loc.tabKey ? { ...t, title: titleUpdate } : t));
      }
      if (nextTabs !== prevTabs) {
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
      }
      activeKeyRef.current = loc.tabKey;
      setActiveKey(loc.tabKey);
      setPaletteOpen(false);
      if (loc.kind === "think" && (!opts?.fromHistory || !existing)) setThinkPrefill(loc.prefill ?? null);
      if (loc.kind === "cultivate" && (!opts?.fromHistory || !existing)) setCultivatePrefill(loc.prefill ?? null);
      if (loc.kind === "reader" && (!opts?.fromHistory || !existing)) setReaderPrefill(loc.prefill ?? null);
      if ((loc.kind === "note" || loc.kind === "history") && loc.noteId) rememberRecent(loc.noteId);
    },
    [rememberRecent],
  );

  const captureCurrentIntoHistory = useCallback((): HistoryState => {
    const state = historyRef.current;
    const cur = currentLocation(state);
    const active = activeKeyRef.current;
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

  const moveHistory = useCallback(
    (dir: -1 | 1) => {
      const captured = captureCurrentIntoHistory();
      const move = dir === -1 ? historyGoBack(captured) : historyGoForward(captured);
      if (!move) return;
      historyRef.current = move.state;
      setHistoryState(move.state);
      applyLocation(move.target, { fromHistory: true });
      restoreViewState(move.target);
    },
    [applyLocation, captureCurrentIntoHistory, restoreViewState],
  );

  const goBack = useCallback(() => moveHistory(-1), [moveHistory]);
  const goForward = useCallback(() => moveHistory(1), [moveHistory]);

  const openSurface = useCallback(
    (kind: SurfaceKind, prefill?: string) => {
      const loc: NavLocation = { tabKey: kind, kind, title: defaultTabTitle(kind) };
      if (PREFILL_KINDS.has(kind)) loc.prefill = prefill ?? null;
      recordLocation(loc);
      applyLocation(loc);
    },
    [applyLocation, recordLocation],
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

  const setTabTitle = useCallback((key: string, title: string) => {
    const prev = tabsRef.current;
    const cur = prev.find((t) => t.key === key);
    if (!cur || cur.title === title) return;
    const next = prev.map((t) => (t.key === key ? { ...t, title } : t));
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const openBoard = useCallback(
    async (boardId?: string, title?: string): Promise<void> => {
      try {
        let id = boardId;
        let label = title;
        if (!id) {
          const boards = await backend.listBoards();
          let last: string | null = null;
          try {
            last = localStorage.getItem("aswattha.board.last");
          } catch {
            /* ignore */
          }
          const pick = boards.find((b) => b.id === last) ?? boards[0];
          if (pick) {
            id = pick.id;
            label = label ?? pick.title;
          } else {
            const created = await backend.createBoard("Argument map");
            id = created.id;
            label = label ?? created.title;
          }
        }
        const key = `board:${id}`;
        const tabTitle = label ?? "Board";
        const loc: NavLocation = { tabKey: key, kind: "board", boardId: id, title: tabTitle };
        recordLocation(loc);
        applyLocation(loc, { titleUpdate: tabTitle });
        try {
          localStorage.setItem("aswattha.board.last", id);
        } catch {
          /* ignore */
        }
      } catch (e) {
        toast(`Could not open a board: ${String(e)}`, "error");
      }
    },
    [applyLocation, backend, recordLocation, toast],
  );

  const openNote = useCallback(
    (id: string, titleHint?: string) => {
      const summary = notesRef.current.find((n) => n.id === id);
      const titleUpdate = summary?.title ?? titleHint ?? null;
      const loc: NavLocation = { tabKey: `note:${id}`, kind: "note", noteId: id, title: titleUpdate ?? "Note" };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate });
    },
    [applyLocation, recordLocation],
  );

  const openHistory = useCallback(
    (id: string) => {
      const summary = notesRef.current.find((n) => n.id === id);
      const title = summary ? `History · ${summary.title}` : "History";
      const loc: NavLocation = { tabKey: `history:${id}`, kind: "history", noteId: id, title };
      recordLocation(loc);
      applyLocation(loc);
    },
    [applyLocation, recordLocation],
  );

  const openSource = useCallback(
    (id: string, title?: string) => {
      const key = `source:${id}`;
      const existing = tabsRef.current.find((t) => t.key === key);
      const loc: NavLocation = { tabKey: key, kind: "source", sourceId: id, title: title ?? existing?.title ?? "Source" };
      recordLocation(loc);
      applyLocation(loc, { titleUpdate: title ?? null });
    },
    [applyLocation, recordLocation],
  );

  const closeTab = useCallback(
    (key: string) => {
      const prev = tabsRef.current;
      const tab = prev.find((t) => t.key === key);
      if (!tab || !tab.closable) return;
      const next = prev.filter((t) => t.key !== key);
      tabsRef.current = next;
      setTabs(next);
      if (activeKeyRef.current !== key) return;
      const idx = prev.findIndex((t) => t.key === key);
      let fallback = next[Math.min(idx, next.length - 1)] ?? next[0];
      if (fallback && fallback.kind === "board" && !fallback.boardId) {
        fallback = [...next].reverse().find((t) => !(t.kind === "board" && !t.boardId)) ?? fallback;
      }
      if (!fallback) return;
      const prefills = prefillRef.current;
      const prefill =
        fallback.kind === "think"
          ? prefills.think
          : fallback.kind === "cultivate"
            ? prefills.cultivate
            : fallback.kind === "reader"
              ? prefills.reader
              : undefined;
      const loc = locationFromTab(fallback, prefill);
      recordLocation(loc);
      applyLocation(loc);
    },
    [applyLocation, recordLocation],
  );

  const cycleTab = useCallback(
    (dir: 1 | -1) => {
      const prev = tabsRef.current;
      const cur = activeKeyRef.current;
      const idx = prev.findIndex((t) => t.key === cur);
      if (idx === -1) return;
      let next = prev[(idx + dir + prev.length) % prev.length];
      if (next && next.kind === "board" && !next.boardId) {
        if (dir === 1) {
          void openBoard();
          return;
        }
        next = prev[(prev.indexOf(next) + dir + prev.length) % prev.length];
      }
      if (!next || next.key === cur) return;
      const prefills = prefillRef.current;
      const prefill =
        next.kind === "think"
          ? prefills.think
          : next.kind === "cultivate"
            ? prefills.cultivate
            : next.kind === "reader"
              ? prefills.reader
              : undefined;
      const loc = locationFromTab(next, prefill);
      recordLocation(loc);
      applyLocation(loc);
    },
    [applyLocation, openBoard, recordLocation],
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
        setTabs((prev) =>
          prev.map((t) =>
            t.key === `note:${id}`
              ? { ...t, title: updated.title }
              : t.key === `history:${id}`
                ? { ...t, title: `History · ${updated.title}` }
                : t,
          ),
        );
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
    [backend, refreshGraph, refreshHome, toast, upsertNote],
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
      void refreshGraph();
      void refreshHome();
    }, 1400);
  }, [refreshGraph, refreshHome]);

  const saveNote = useCallback(
    async (id: string, body: string): Promise<NoteWriteResult | null> => {
      try {
        const res = await backend.writeNote(id, body);
        upsertNote(res.note);
        setTabs((prev) => prev.map((t) => (t.key === `note:${id}` ? { ...t, title: res.note.title } : t)));
        scheduleGraphRefresh();
        return res;
      } catch (e) {
        toast(`Could not save: ${String(e)}`, "error");
        return null;
      }
    },
    [backend, scheduleGraphRefresh, toast, upsertNote],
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

  const clearThinkPrefill = useCallback(() => setThinkPrefill(null), []);
  const clearCultivatePrefill = useCallback(() => setCultivatePrefill(null), []);
  const clearReaderPrefill = useCallback(() => setReaderPrefill(null), []);
  const clearCanopyFocus = useCallback(() => setCanopyFocus(null), []);

  const toggleRail = useCallback((tab: RailState["tab"]) => {
    setRailRaw((prev) => {
      const next: RailState = prev.open && prev.tab === tab ? { open: false, tab } : { open: true, tab };
      if (tab === "graph") writeGraphPanelPref(next.open);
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

  const value: AppStore = {
    backend,
    booting,
    vault,
    bootError,
    recentVaults,
    notes,
    folders,
    graph,
    home,
    thoughts,
    tabs,
    activeKey,
    activeTab,
    theme,
    themeMode,
    zoom,
    sidebarWidth,
    paletteOpen,
    sidebarCollapsed,
    sidebarMode,
    rail,
    thinkPrefill,
    cultivatePrefill,
    readerPrefill,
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
    setTabTitle,
    openNote,
    openHistory,
    openSource,
    closeTab,
    cycleTab,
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
    clearCultivatePrefill,
    clearReaderPrefill,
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
    windowAction,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppStore {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}
