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
import type {
  Backend,
  Graph,
  HomeSummary,
  NewNoteInput,
  NoteMoment,
  NoteSummary,
  NoteWriteResult,
  Thought,
  VaultInfo,
} from "../lib/types";

export type TabKind = "home" | "explore" | "think" | "note" | "settings" | "board";
export type AccentName = "indigo" | "violet" | "sky" | "emerald" | "amber" | "rose";

export interface AppSettings {
  accent: AccentName;
  glass: number;
  serif: boolean;
  githubRepo: string;
  githubBranch: string;
  publishVisibility: "public" | "unlisted";
  autoPublish: boolean;
}
export type Theme = "night" | "day";
export type SidebarMode = "files" | "search" | "thoughts";

export interface Tab {
  key: string;
  kind: TabKind;
  noteId?: string;
  boardId?: string;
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
  tab: "note" | "history";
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
  graph: Graph | null;
  home: HomeSummary | null;
  thoughts: Thought[];
  tabs: Tab[];
  activeKey: string;
  activeTab: Tab;
  theme: Theme;
  zoom: number;
  sidebarWidth: number;
  settings: AppSettings;
  paletteOpen: boolean;
  sidebarCollapsed: boolean;
  sidebarMode: SidebarMode;
  rail: RailState;
  thinkPrefill: string | null;
  toasts: ToastMsg[];
  recentNoteIds: string[];
  indexedAt: number;
  noteStatus: NoteStatus | null;
  // actions
  setNoteStatus(status: NoteStatus | null): void;
  setPaletteOpen(open: boolean): void;
  toggleSidebar(): void;
  setSidebarMode(mode: SidebarMode): void;
  setTheme(theme: Theme): void;
  toggleTheme(): void;
  setZoom(z: number): void;
  zoomIn(): void;
  zoomOut(): void;
  resetZoom(): void;
  setSidebarWidth(width: number): void;
  updateSettings(patch: Partial<AppSettings>): void;
  openSurface(kind: "home" | "explore" | "think" | "settings", prefill?: string): void;
  openBoard(boardId?: string, title?: string): Promise<void>;
  setTabTitle(key: string, title: string): void;
  openNote(id: string, titleHint?: string): void;
  closeTab(key: string): void;
  cycleTab(dir: 1 | -1): void;
  newNote(input?: Partial<NewNoteInput>): Promise<NoteSummary | null>;
  renameNote(id: string, title: string): Promise<boolean>;
  saveNote(id: string, body: string): Promise<NoteWriteResult | null>;
  saveVersion(id: string, label?: string): Promise<NoteMoment | null>;
  keepThought(text: string): Promise<Thought | null>;
  deleteThought(id: string): Promise<void>;
  crystallizeThought(id: string): Promise<void>;
  clearThinkPrefill(): void;
  upsertNote(summary: NoteSummary): void;
  refreshAll(): Promise<void>;
  refreshHome(): Promise<void>;
  refreshGraph(): Promise<void>;
  setRail(rail: RailState): void;
  toggleRail(tab: "note" | "history"): void;
  toast(text: string, kind?: ToastMsg["kind"], action?: ToastAction): void;
  dismissToast(id: number): void;
  openVault(path: string): Promise<string | null>;
  createVault(path: string, name?: string): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  windowAction(action: "minimize" | "toggle_maximize" | "close"): Promise<void>;
}

const Ctx = createContext<AppStore | null>(null);

const THEME_KEY = "aswattha.theme";
const RECENT_KEY = "aswattha.recentNotes";
const ZOOM_KEY = "aswattha.zoom";
const SIDEBAR_KEY = "aswattha.sidebarW";
const SETTINGS_KEY = "aswattha.settings.v1";

export const ZOOM_STEPS = [0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.4, 1.5];
export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 236;

export function clampSidebarWidth(w: number): number {
  return Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)));
}

function clampZoom(z: number): number {
  return Math.min(1.5, Math.max(0.8, Math.round(z * 100) / 100));
}

function loadZoom(): number {
  try {
    const raw = localStorage.getItem(ZOOM_KEY);
    if (raw) {
      const z = Number(raw);
      if (Number.isFinite(z) && z >= 0.8 && z <= 1.5) return clampZoom(z);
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

const DEFAULT_SETTINGS: AppSettings = {
  accent: "indigo",
  glass: 1,
  serif: false,
  githubRepo: "",
  githubBranch: "main",
  publishVisibility: "public",
  autoPublish: false,
};

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return {
        accent: (["indigo", "violet", "sky", "emerald", "amber", "rose"] as AccentName[]).includes(parsed.accent as AccentName)
          ? (parsed.accent as AccentName)
          : DEFAULT_SETTINGS.accent,
        glass: typeof parsed.glass === "number" && Number.isFinite(parsed.glass) ? Math.min(1.4, Math.max(0.4, parsed.glass)) : 1,
        serif: parsed.serif === true,
        githubRepo: typeof parsed.githubRepo === "string" ? parsed.githubRepo : "",
        githubBranch: typeof parsed.githubBranch === "string" && parsed.githubBranch.trim() ? parsed.githubBranch : "main",
        publishVisibility: parsed.publishVisibility === "unlisted" ? "unlisted" : "public",
        autoPublish: parsed.autoPublish === true,
      };
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_SETTINGS;
}

function loadTheme(): Theme {
  try {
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

const BASE_TABS: Tab[] = [
  { key: "home", kind: "home", title: "Home", closable: false },
  { key: "explore", kind: "explore", title: "Explore", closable: false },
];

export function AppProvider({ children }: { children: ReactNode }) {
  const backend = useMemo(() => getBackend(), []);
  const [booting, setBooting] = useState(true);
  const [vault, setVault] = useState<VaultInfo | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [recentVaults, setRecentVaults] = useState<string[]>([]);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [home, setHome] = useState<HomeSummary | null>(null);
  const [thoughts, setThoughts] = useState<Thought[]>([]);
  const [tabs, setTabs] = useState<Tab[]>(BASE_TABS);
  const [activeKey, setActiveKey] = useState("home");
  const [theme, setThemeState] = useState<Theme>(loadTheme);
  const [zoom, setZoomState] = useState<number>(loadZoom);
  const [sidebarWidth, setSidebarWidthState] = useState<number>(loadSidebarWidth);
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("files");
  const [rail, setRail] = useState<RailState>({ open: false, tab: "note" });
  const [thinkPrefill, setThinkPrefill] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [recentNoteIds, setRecentNoteIds] = useState<string[]>(loadRecent);
  const [indexedAt, setIndexedAt] = useState(Date.now());
  const [noteStatus, setNoteStatus] = useState<NoteStatus | null>(null);
  const notesRef = useRef<NoteSummary[]>(notes);
  notesRef.current = notes;
  const toastSeq = useRef(1);
  const refreshTimer = useRef<number | null>(null);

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

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.style.setProperty("--content-zoom", String(zoom));
    try {
      localStorage.setItem(ZOOM_KEY, String(zoom));
    } catch {
      /* ignore */
    }
  }, [zoom]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.accent = settings.accent;
    root.dataset.serif = settings.serif ? "on" : "off";
    root.style.setProperty("--glass", String(settings.glass));
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, String(sidebarWidth));
    } catch {
      /* ignore */
    }
  }, [sidebarWidth]);

  const upsertNote = useCallback((summary: NoteSummary) => {
    setNotes((prev) => {
      const idx = prev.findIndex((n) => n.id === summary.id);
      let next: NoteSummary[];
      if (idx === -1) next = [summary, ...prev];
      else {
        next = prev.slice();
        next[idx] = summary;
      }
      next.sort((a, b) => b.updated_ms - a.updated_ms);
      return next;
    });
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
    const [n, g, h, t] = await Promise.allSettled([
      backend.listNotes(),
      backend.graph(),
      backend.homeSummary(),
      backend.listThoughts(),
    ]);
    if (n.status === "fulfilled") setNotes(n.value);
    if (g.status === "fulfilled") setGraph(g.value);
    if (h.status === "fulfilled") setHome(h.value);
    if (t.status === "fulfilled") setThoughts(t.value);
    setIndexedAt(Date.now());
  }, [backend, vault]);

  const loadVault = useCallback(
    async (info: VaultInfo) => {
      setVault(info);
      setTabs(BASE_TABS);
      setActiveKey("home");
      setRail({ open: false, tab: "note" });
      setNotes([]);
      setGraph(null);
      setHome(null);
      setThoughts([]);
      const [n, g, h, t] = await Promise.allSettled([
        backend.listNotes(),
        backend.graph(),
        backend.homeSummary(),
        backend.listThoughts(),
      ]);
      if (n.status === "fulfilled") setNotes(n.value);
      if (g.status === "fulfilled") setGraph(g.value);
      if (h.status === "fulfilled") setHome(h.value);
      if (t.status === "fulfilled") setThoughts(t.value);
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

  const openSurface = useCallback((kind: "home" | "explore" | "think" | "settings", prefill?: string) => {
    const key = kind;
    setTabs((prev) => {
      if (prev.some((t) => t.key === key)) return prev;
      const titles = { home: "Home", explore: "Explore", think: "Think", settings: "Settings" };
      return [...prev, { key, kind, title: titles[kind], closable: kind === "think" || kind === "settings" }];
    });
    setActiveKey(key);
    if (kind === "think") setThinkPrefill(prefill ?? null);
  }, []);

  const setTabTitle = useCallback((key: string, title: string) => {
    setTabs((prev) => {
      const cur = prev.find((t) => t.key === key);
      if (!cur || cur.title === title) return prev;
      return prev.map((t) => (t.key === key ? { ...t, title } : t));
    });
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
        setTabs((prev) => {
          if (prev.some((t) => t.key === key)) {
            return prev.map((t) => (t.key === key ? { ...t, title: tabTitle } : t));
          }
          return [...prev, { key, kind: "board", boardId: id, title: tabTitle, closable: true }];
        });
        setActiveKey(key);
        setPaletteOpen(false);
        try {
          localStorage.setItem("aswattha.board.last", id);
        } catch {
          /* ignore */
        }
      } catch (e) {
        toast(`Could not open a board: ${String(e)}`, "error");
      }
    },
    [backend, toast],
  );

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

  const openNote = useCallback(
    (id: string, titleHint?: string) => {
      const summary = notesRef.current.find((n) => n.id === id);
      const key = `note:${id}`;
      setTabs((prev) => {
        if (prev.some((t) => t.key === key)) {
          return prev.map((t) => (t.key === key ? { ...t, title: summary?.title ?? titleHint ?? t.title } : t));
        }
        return [...prev, { key, kind: "note", noteId: id, title: summary?.title ?? titleHint ?? "Note", closable: true }];
      });
      setActiveKey(key);
      setPaletteOpen(false);
      rememberRecent(id);
    },
    [rememberRecent],
  );

  const closeTab = useCallback(
    (key: string) => {
      setTabs((prev) => {
        const tab = prev.find((t) => t.key === key);
        if (!tab || !tab.closable) return prev;
        const next = prev.filter((t) => t.key !== key);
        setActiveKey((cur) => {
          if (cur !== key) return cur;
          const idx = prev.findIndex((t) => t.key === key);
          const fallback = next[Math.min(idx, next.length - 1)];
          return fallback?.key ?? "home";
        });
        return next;
      });
    },
    [],
  );

  const cycleTab = useCallback((dir: 1 | -1) => {
    setTabs((prev) => {
      setActiveKey((cur) => {
        const idx = prev.findIndex((t) => t.key === cur);
        if (idx === -1) return cur;
        const nextIdx = (idx + dir + prev.length) % prev.length;
        return prev[nextIdx].key;
      });
      return prev;
    });
  }, []);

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
        setTabs((prev) => prev.map((t) => (t.key === `note:${id}` ? { ...t, title: updated.title } : t)));
        void refreshGraph();
        return true;
      } catch (e) {
        toast(`Could not rename: ${String(e)}`, "error");
        return false;
      }
    },
    [backend, refreshGraph, toast, upsertNote],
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

  const crystallizeThought = useCallback(
    async (id: string) => {
      try {
        const note = await backend.crystallizeThought(id);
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

  const toggleRail = useCallback((tab: "note" | "history") => {
    setRail((prev) => (prev.open && prev.tab === tab ? { open: false, tab } : { open: true, tab }));
  }, []);

  const toggleSidebar = useCallback(() => setSidebarCollapsed((v) => !v), []);
  const setTheme = useCallback((t: Theme) => setThemeState(t), []);
  const toggleTheme = useCallback(() => setThemeState((t) => (t === "night" ? "day" : "night")), []);
  const setZoom = useCallback((z: number) => setZoomState(clampZoom(z)), []);
  const zoomIn = useCallback(() => {
    setZoomState((cur) => {
      const next = ZOOM_STEPS.find((s) => s > cur + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      toast(`Zoom ${Math.round(next * 100)}%`);
      return next;
    });
  }, [toast]);
  const zoomOut = useCallback(() => {
    setZoomState((cur) => {
      const prev = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001) ?? ZOOM_STEPS[0];
      toast(`Zoom ${Math.round(prev * 100)}%`);
      return prev;
    });
  }, [toast]);
  const resetZoom = useCallback(() => {
    setZoomState(1);
    toast("Zoom 100%");
  }, [toast]);
  const setSidebarWidth = useCallback((w: number) => setSidebarWidthState(clampSidebarWidth(w)), []);
  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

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
    graph,
    home,
    thoughts,
    tabs,
    activeKey,
    activeTab,
    theme,
    zoom,
    sidebarWidth,
    settings,
    paletteOpen,
    sidebarCollapsed,
    sidebarMode,
    rail,
    thinkPrefill,
    toasts,
    recentNoteIds,
    indexedAt,
    noteStatus,
    setNoteStatus,
    setPaletteOpen,
    toggleSidebar,
    setSidebarMode,
    setTheme,
    toggleTheme,
    setZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    setSidebarWidth,
    updateSettings,
    openSurface,
    openBoard,
    setTabTitle,
    openNote,
    closeTab,
    cycleTab,
    newNote,
    renameNote,
    saveNote,
    saveVersion,
    keepThought,
    deleteThought,
    crystallizeThought,
    clearThinkPrefill,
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
