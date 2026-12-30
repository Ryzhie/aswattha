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

export type TabKind = "home" | "explore" | "think" | "note" | "settings" | "board" | "cultivate" | "practice" | "wizard" | "reader" | "history" | "library" | "lexicon" | "source";
export type SurfaceKind = Exclude<TabKind, "note" | "board" | "history" | "source">;
export type Theme = "night" | "day";
export type ThemeMode = "night" | "day" | "auto";
export type SidebarMode = "files" | "search" | "thoughts";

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
  setThemeMode(mode: ThemeMode): void;
  toggleTheme(): void;
  setZoom(z: number): void;
  zoomIn(): void;
  zoomOut(): void;
  resetZoom(): void;
  setSidebarWidth(width: number): void;
  openSurface(kind: SurfaceKind, prefill?: string): void;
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

const BASE_TABS: Tab[] = [
  { key: "home", kind: "home", title: "Home", closable: false },
  { key: "explore", kind: "explore", title: "Explore", closable: false },
  { key: "library", kind: "library", title: "Library", closable: false },
  { key: "lexicon", kind: "lexicon", title: "Lexicon", closable: false },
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
  const [themeMode, setThemeModeState] = useState<ThemeMode>(loadThemeMode);
  const [systemDark, setSystemDark] = useState<boolean>(() => systemTheme() === "night");
  const [zoom, setZoomState] = useState<number>(loadZoom);
  const [sidebarWidth, setSidebarWidthState] = useState<number>(loadSidebarWidth);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("files");
  const [rail, setRail] = useState<RailState>({ open: false, tab: "note" });
  const [thinkPrefill, setThinkPrefill] = useState<string | null>(null);
  const [cultivatePrefill, setCultivatePrefill] = useState<string | null>(null);
  const [readerPrefill, setReaderPrefill] = useState<string | null>(null);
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

  const openSurface = useCallback((kind: SurfaceKind, prefill?: string) => {
    const key = kind;
    setTabs((prev) => {
      if (prev.some((t) => t.key === key)) return prev;
      const titles: Record<SurfaceKind, string> = {
        home: "Home",
        explore: "Explore",
        think: "Think",
        settings: "Settings",
        cultivate: "Cultivate",
        practice: "Practice",
        wizard: "Flow wizard",
        reader: "Reader",
        library: "Library",
        lexicon: "Lexicon",
      };
      return [...prev, { key, kind, title: titles[kind], closable: kind !== "home" && kind !== "explore" }];
    });
    setActiveKey(key);
    setPaletteOpen(false);
    if (kind === "think") setThinkPrefill(prefill ?? null);
    if (kind === "cultivate") setCultivatePrefill(prefill ?? null);
    if (kind === "reader") setReaderPrefill(prefill ?? null);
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

  const openHistory = useCallback(
    (id: string) => {
      const summary = notesRef.current.find((n) => n.id === id);
      const key = `history:${id}`;
      setTabs((prev) => {
        if (prev.some((t) => t.key === key)) return prev;
        return [
          ...prev,
          {
            key,
            kind: "history",
            noteId: id,
            title: summary ? `History · ${summary.title}` : "History",
            closable: true,
          },
        ];
      });
      setActiveKey(key);
      setPaletteOpen(false);
      rememberRecent(id);
    },
    [rememberRecent],
  );

  const openSource = useCallback((id: string, title?: string) => {
    const key = `source:${id}`;
    setTabs((prev) => {
      if (prev.some((t) => t.key === key)) {
        return prev.map((t) => (t.key === key && title ? { ...t, title } : t));
      }
      return [...prev, { key, kind: "source", sourceId: id, title: title ?? "Source", closable: true }];
    });
    setActiveKey(key);
    setPaletteOpen(false);
  }, []);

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
        return true;
      } catch (e) {
        toast(`Could not rename: ${String(e)}`, "error");
        return false;
      }
    },
    [backend, refreshGraph, toast, upsertNote],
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

  const toggleRail = useCallback((tab: "note" | "history") => {
    setRail((prev) => (prev.open && prev.tab === tab ? { open: false, tab } : { open: true, tab }));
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
    toasts,
    recentNoteIds,
    indexedAt,
    noteStatus,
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
