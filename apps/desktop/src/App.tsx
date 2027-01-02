import {
  lazy,
  memo,
  useCallback,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Grain } from "./components/Grain";
import { Palette } from "./components/Palette";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { openSurfaceKey, SURFACES, SurfaceRail } from "./components/SurfaceRail";
import { TAB_ICON, TitleBar } from "./components/TitleBar";
import { Toasts } from "./components/Toasts";
import { BootScreen } from "./components/BootScreen";
import { ScreenSkeleton } from "./components/ScreenSkeleton";
import { prefetchBook, prefetchLexicon, prefetchLibrary, prefetchNote, prefetchVoice } from "./lib/prefetch";
import { Icon } from "./lib/icons";
const PublishDialog = lazy(() => import("./publish/PublishDialog").then((m) => ({ default: m.PublishDialog })));
import { UpdateHost } from "./components/UpdateDialog";
import { PageRail } from "./components/PageRail";
import { MODULE_IDS, useModules } from "./modules/prefs";
import { moduleOf } from "./modules/registry";

const NoteRail = lazy(() => import("./components/NoteRail").then((m) => ({ default: m.NoteRail })));
import { useRailNote } from "./state/railFeed";
import { NOTE_MODE_META } from "./state/navigation";
import { bindScrollFade } from "./lib/scrollFade";
import { Home } from "./screens/Home";
import { Welcome } from "./screens/Welcome";
import { clampSplitRatio, SPLIT_MIN_PANE, type Pane } from "./state/split";
import { useApp, type NoteMode, type Tab } from "./state/store";
import "./styles/note-modes.css";
import { SyncProvider } from "./sync/SyncProvider";
import { Seg } from "./ui";

// Heavy surfaces are split into their own chunks and mounted on first visit:
// the Canopy/WebGL renderer, CodeMirror editors, Library/Lexicon loaders and
// every secondary screen stay out of the boot path and off the initial bundle.
function screen<K extends string>(loader: () => Promise<Record<K, ComponentType<any>>>, name: K) {
  return memo(lazy(() => loader().then((m) => ({ default: m[name] }))));
}

const Board = screen(() => import("./screens/Board"), "Board");
const BoardsShelf = screen(() => import("./screens/BoardsShelf"), "BoardsShelf");
const ConceptView = screen(() => import("./screens/ConceptView"), "ConceptView");
const Cultivate = screen(() => import("./screens/Cultivate"), "Cultivate");
const Explore = screen(() => import("./screens/Explore"), "Explore");
const FlowWizard = screen(() => import("./screens/FlowWizard"), "FlowWizard");
const FolderIndex = screen(() => import("./screens/FolderIndex"), "FolderIndex");
const History = screen(() => import("./screens/History"), "History");
const Lexicon = screen(() => import("./screens/Lexicon"), "Lexicon");
const Voice = screen(() => import("./screens/Voice"), "Voice");
const Library = screen(() => import("./screens/Library"), "Library");
const NoteEditor = screen(() => import("./screens/NoteEditor"), "NoteEditor");
const Settings = screen(() => import("./screens/Settings"), "Settings");
const Reader = screen(() => import("./screens/Reader"), "Reader");
const SourceReader = screen(() => import("./screens/SourceReader"), "SourceReader");
const Think = screen(() => import("./screens/Think"), "Think");
const YouTube = screen(() => import("./screens/YouTube"), "YouTube");
const Essays = screen(() => import("./screens/Essays"), "Essays");
const MemoHome = memo(Home);

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable === true;
}

const TEXT_TARGETS = "input, textarea, select, [contenteditable='true'], [contenteditable=''], .cm-editor";

function zoomCommand(e: KeyboardEvent): "in" | "out" | "reset" | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null;
  if (e.key === "=" || e.key === "+" || e.code === "Equal" || e.code === "NumpadAdd") return "in";
  if (e.key === "-" || e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract") return "out";
  if (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0") return "reset";
  return null;
}

export default function App() {
  const app = useApp();
  const { booting, vault, paletteOpen } = app;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      // Browser-style history navigation: Alt+←/→ and Alt+[/]. Capture phase
      // so CodeMirror never treats Alt+Arrow as a cursor move.
      if (e.altKey && !mod && !e.shiftKey && vault) {
        const back = e.key === "ArrowLeft" || e.key === "[" || e.code === "BracketLeft";
        const forward = e.key === "ArrowRight" || e.key === "]" || e.code === "BracketRight";
        if (back || forward) {
          e.preventDefault();
          e.stopPropagation();
          if (back) app.goBack();
          else app.goForward();
          return;
        }
      }
      const zoom = zoomCommand(e);
      if (zoom) {
        e.preventDefault();
        e.stopPropagation();
        if (zoom === "in") app.zoomIn();
        else if (zoom === "out") app.zoomOut();
        else app.resetZoom();
        return;
      }
      if (mod && e.key === ",") {
        e.preventDefault();
        app.openSurface("settings");
        return;
      }
      if (mod && !e.shiftKey && e.key === ".") {
        e.preventDefault();
        app.toggleRail(app.rail.tab);
        return;
      }
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        app.setPaletteOpen(!paletteOpen);
        return;
      }
      if (e.key === "Escape" && paletteOpen) {
        app.setPaletteOpen(false);
        return;
      }
      if (!vault || paletteOpen) return;
      if (mod && e.shiftKey && e.code === "Backslash") {
        e.preventDefault();
        if (app.focusedTab.kind === "note") app.toggleRail("note");
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        app.ungroupTab(app.focusedTab.key);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        if (app.focusedTab.kind === "note") app.toggleRail("graph");
        return;
      }
      if (mod && !e.shiftKey && e.code === "Backslash") {
        e.preventDefault();
        app.toggleSplitRight();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && /^[1-6]$/.test(e.key)) {
        const surface = SURFACES[Number(e.key) - 1];
        if (surface) {
          e.preventDefault();
          openSurfaceKey(app, surface.key);
          return;
        }
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("aswattha:focus-sidebar", { detail: "search" }));
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        if (app.focusedTab.kind === "note") window.dispatchEvent(new CustomEvent("aswattha:highlight-amber"));
        return;
      }
      if (mod && e.key.toLowerCase() === "h") {
        e.preventDefault();
        const noteId = app.focusedTab.kind === "note" ? app.focusedTab.noteId : app.recentNoteIds[0];
        if (noteId) app.openHistory(noteId);
        else app.toast("Open a stream first to see its history");
        return;
      }
      if (e.key === "Escape" && focusedNoteMode(app.noteModes, app.focusedTab) !== "stream") {
        if (!isTyping(e.target)) {
          e.preventDefault();
          app.setNoteMode(app.focusedTab.noteId!, "stream");
          return;
        }
      }
      if (e.key === "Escape" && app.splitKey !== null && !isTyping(e.target)) {
        // A menu or popup that is open takes the Escape first; split closes next.
        if (!document.querySelector(".palette, [role='dialog'], [role='menu'], .ts-toolbar, .ts-suggest, .tag-menu, .flow-picker")) {
          e.preventDefault();
          app.clearSplit();
          return;
        }
      }
      if (mod && e.key.toLowerCase() === "s") {
        if (app.focusedTab.kind === "board") return;
        e.preventDefault();
        if (app.focusedTab.kind === "note" && app.focusedTab.noteId) {
          window.dispatchEvent(new CustomEvent("aswattha:save-version", { detail: app.focusedTab.noteId }));
        } else {
          app.toast("Open a stream first to save a version");
        }
        return;
      }
      if (mod && e.key.toLowerCase() === "w") {
        if (app.focusedTab.closable) {
          e.preventDefault();
          app.closeTab(app.focusedTab.key);
        }
        return;
      }
      if (mod && e.key === "Tab") {
        e.preventDefault();
        app.cycleTab(e.shiftKey ? -1 : 1);
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "b" && !isTyping(e.target)) {
        e.preventDefault();
        app.toggleSidebar();
        return;
      }
      if (mod || e.altKey || isTyping(e.target)) return;
      if (app.focusedTab.kind === "board") return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        void app.newNote();
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        if (app.focusedTab.kind === "home") window.dispatchEvent(new CustomEvent("aswattha:focus-think"));
        else app.openSurface("think");
      } else if (e.key === "/") {
        if (app.focusedTab.kind === "explore") return; // Explore focuses its Ask bar
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("aswattha:focus-sidebar", { detail: "files" }));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [app, paletteOpen, vault]);

  // Mouse buttons 4/5 (back/forward) where the webview delivers them. Both
  // mouseup and auxclick are heard; the second event of the pair is ignored.
  useEffect(() => {
    let lastButton = -1;
    let lastAt = 0;
    const onMouseNav = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      const t = Date.now();
      if (lastButton === e.button && t - lastAt < 80) return;
      lastButton = e.button;
      lastAt = t;
      e.preventDefault();
      if (e.button === 3) app.goBack();
      else app.goForward();
    };
    window.addEventListener("mouseup", onMouseNav, true);
    window.addEventListener("auxclick", onMouseNav, true);
    return () => {
      window.removeEventListener("mouseup", onMouseNav, true);
      window.removeEventListener("auxclick", onMouseNav, true);
    };
  }, [app]);

  // Keep the webview itself at 100%: Ctrl+wheel, trackpad pinch and Safari-style
  // gesture events never zoom the whole page (chrome included) — content zoom is
  // app-level (Ctrl +/-/0) and scales content surfaces only. The events still
  // reach the canvas that owns the pointer (W102: pinch-zoom on Explore, the
  // Board and the local graph) — preventDefault here is what stops the webview.
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    const onGesture = (e: Event) => {
      e.preventDefault();
    };
    const gestures = ["gesturestart", "gesturechange", "gestureend"];
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    for (const name of gestures) window.addEventListener(name, onGesture, { passive: false, capture: true });
    return () => {
      window.removeEventListener("wheel", onWheel, { capture: true });
      for (const name of gestures) window.removeEventListener(name, onGesture, { capture: true });
    };
  }, []);

  // Native-app chrome: no browser context menu outside editable text, and no
  // drag ghost from links, images or buttons (explicitly draggable rows still drag).
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(TEXT_TARGETS)) e.preventDefault();
    };
    const onDragStart = (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[draggable='true'], .cm-editor, input, textarea, [contenteditable='true']")) {
        e.preventDefault();
      }
    };
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("dragstart", onDragStart, true);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("dragstart", onDragStart, true);
    };
  }, []);

  // Warm the common next screens and their data during idle so the first
  // switch never suspends into a blank frame.
  useEffect(() => {
    if (!vault) return;
    const backend = app.backend;
    const timers: number[] = [];
    timers.push(
      window.setTimeout(() => {
        void import("./screens/Explore");
        void import("./screens/Library");
        void import("./screens/Lexicon");
        void import("./screens/NoteEditor");
        void import("./screens/Board");
        void prefetchLibrary(backend);
        void prefetchLexicon(backend);
        void prefetchVoice(backend);
      }, 500),
    );
    timers.push(
      window.setTimeout(() => {
        void import("./screens/Settings");
        void import("./screens/Think");
        void import("./screens/History");
        void import("./screens/SourceReader");
        void import("./screens/Reader");
        void import("./screens/Cultivate");
        void import("./screens/Practice");
        void import("./screens/FlowWizard");
      }, 1800),
    );
    return () => {
      for (const id of timers) window.clearTimeout(id);
    };
  }, [vault, app.backend]);

  // Hover or focus is intent: warm the screen a control opens before it is
  // clicked. Capture-phase listeners cover the rail, sidebar rows and book
  // cards without every control wiring its own prefetch.
  useEffect(() => {
    if (!vault) return;
    const backend = app.backend;
    const warm = new Map<string, () => void>([
      ["explore", () => void import("./screens/Explore")],
      ["library", () => {
        void import("./screens/Library");
        void prefetchLibrary(backend);
      }],
      ["lexicon", () => {
        void import("./screens/Lexicon");
        void prefetchLexicon(backend);
      }],
      ["voice", () => {
        void import("./screens/Voice");
        void prefetchVoice(backend);
      }],
      ["board", () => void import("./screens/Board")],
      ["home", () => undefined],
    ]);
    const warmed = new Set<string>();
    const onOver = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const surfaceEl = target.closest<HTMLElement>("[data-testid^='surface-']");
      const key = surfaceEl?.dataset.testid?.replace("surface-", "");
      if (key && warm.has(key) && !warmed.has("s:" + key)) {
        warmed.add("s:" + key);
        warm.get(key)!();
      }
      const noteRow = target.closest<HTMLElement>(".note-row[data-note-id]");
      const noteId = noteRow?.dataset.noteId;
      if (noteId && !warmed.has("n:" + noteId)) {
        warmed.add("n:" + noteId);
        void prefetchNote(backend, noteId);
      }
      const bookCard = target.closest<HTMLElement>("[data-testid^='book-card-']");
      const bookId = bookCard ? Number(bookCard.dataset.testid?.match(/(\d+)$/)?.[1]) : NaN;
      if (Number.isFinite(bookId) && !warmed.has("b:" + bookId)) {
        warmed.add("b:" + bookId);
        void prefetchBook(backend, bookId);
      }
    };
    window.addEventListener("pointerover", onOver, true);
    window.addEventListener("focusin", onOver, true);
    return () => {
      window.removeEventListener("pointerover", onOver, true);
      window.removeEventListener("focusin", onOver, true);
    };
  }, [vault, app.backend]);

  if (booting) {
    return <BootScreen progress={app.bootProgress} />;
  }

  if (!vault) {
    return (
      <SyncProvider>
        <div className="app app-welcome">
          <TitleBar />
          <Welcome />
          <Toasts />
          <Grain />
        </div>
      </SyncProvider>
    );
  }

  return (
    <SyncProvider>
      <Workspace />
    </SyncProvider>
  );
}

const SPLIT_GAP = 7;
const PANE_HEAD_H = 32;
const TAB_DRAG_TYPE = "application/x-aswattha-tab";

function focusedNoteMode(modes: Record<string, NoteMode>, tab: Tab): NoteMode {
  if (tab.kind !== "note" || !tab.noteId) return "stream";
  return modes[tab.noteId] ?? "stream";
}

// One note tab, every note sub-feature inside it. The capsule switches which
// face of the note is showing; the tab strip never grows a second tab.
function NoteTab({ noteId, active }: { noteId: string; active: boolean }) {
  const app = useApp();
  const mode = app.noteModes[noteId] ?? "stream";
  // The capsule lives in the note's own header when the stream is showing; the
  // History / Develop / Read faces keep the same capsule at the same top-left
  // so switching never shifts it.
  return (
    <div className="note-tab" data-note-mode={mode} data-testid="note-tab">
      {mode !== "stream" && (
        <div className="note-modebar">
          <div className="note-modebar-inner">
            <Seg
              className="note-mode-seg"
              ariaLabel="Stream mode"
              value={mode}
              onChange={(m) => app.setNoteMode(noteId, m as NoteMode)}
              options={NOTE_MODE_META.map((m) => ({ value: m.mode, label: m.label, testId: `note-mode-${m.mode}` }))}
            />
            <button
              type="button"
              className="note-mode-back"
              data-testid="note-mode-back"
              onClick={() => app.setNoteMode(noteId, "stream")}
              title="Back to the stream (Esc)"
            >
              <Icon name="arrowLeft" size={12} />
              Stream
              <kbd>Esc</kbd>
            </button>
          </div>
        </div>
      )}
      <div className="note-tab-stage" hidden={mode !== "stream"}>
        <NoteEditor noteId={noteId} active={active && mode === "stream"} />
      </div>
      {mode !== "stream" && (
        <div className="note-tab-stage">
          {mode === "history" && <History noteId={noteId} active={active} />}
          {mode === "cultivate" && <Cultivate noteId={noteId} />}
          {mode === "reader" && <Reader noteId={noteId} />}
        </div>
      )}
    </div>
  );
}

function renderView(tab: Tab, active: boolean) {
  // A surface's chunk may suspend for a frame on first visit — it holds the
  // shape of the screen that is coming instead of a blank frame.
  return <Suspense fallback={<ScreenSkeleton kind={tab.kind} />}>{renderViewInner(tab, active)}</Suspense>;
}

function renderViewInner(tab: Tab, active: boolean) {
  switch (tab.kind) {
    case "home":
      return <MemoHome />;
    case "explore":
      return <Explore active={active} />;
    case "library":
      return <Library active={active} />;
    case "lexicon":
      return <Lexicon active={active} />;
    case "voice":
      return <Voice active={active} />;
    case "think":
      return <Think />;
    case "settings":
      return <Settings />;
    case "board":
      return tab.boardId ? <Board boardId={tab.boardId} active={active} /> : <BoardsShelf active={active} />;
    case "practice":
    case "input":
    case "life":
    case "internet": {
      const mod = moduleOf(tab.kind);
      if (!mod) return null;
      const Surface = mod.surface;
      return <Surface />;
    }
    case "wizard":
      return <FlowWizard />;
    case "source":
      return <SourceReader sourceId={tab.sourceId!} active={active} />;
    case "youtube":
      return <YouTube videoId={tab.videoId} />;
    case "essay":
      return <Essays essayId={tab.essayId!} />;
    case "concept":
      return <ConceptView conceptId={tab.conceptId!} active={active} />;
    case "folder":
      return <FolderIndex folder={tab.folderPath ?? ""} active={active} />;
    case "note":
      return <NoteTab noteId={tab.noteId!} active={active} />;
    default:
      return null;
  }
}

// Surfaces rail: stays open on a wide window; on a narrow one it collapses out
// of the reading column (the title-bar toggle or Ctrl+1–6 brings it back).
const RAIL_PREF_KEY = "aswattha.surface-rail";
const RAIL_NARROW = 1100;

function readRailPref(): "open" | "closed" | null {
  try {
    const raw = localStorage.getItem(RAIL_PREF_KEY);
    return raw === "open" || raw === "closed" ? raw : null;
  } catch {
    return null;
  }
}

function Workspace() {
  const app = useApp();
  const railNote = useRailNote();
  const { tabs, activeKey, splitKey, splitTab, focusedPane, splitRatio, sidebarCollapsed, focusedTab, activeTab } = app;
  const [railPref, setRailPref] = useState<"open" | "closed" | null>(readRailPref);
  const [narrow, setNarrow] = useState(() => window.innerWidth < RAIL_NARROW);
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < RAIL_NARROW);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const railCollapsed = railPref ? railPref === "closed" : narrow;
  const toggleRail = useCallback(() => {
    const next = railCollapsed ? "open" : "closed";
    setRailPref(next);
    try {
      localStorage.setItem(RAIL_PREF_KEY, next);
    } catch {
      /* ignore */
    }
  }, [railCollapsed]);
  // W104 — a module switched off in Settings lets go of its place in the strip.
  const moduleState = useModules(app.vault?.path ?? null);
  useEffect(() => {
    for (const id of MODULE_IDS) {
      if (!moduleState[id] && tabs.some((t) => t.kind === id)) app.closeTab(id);
    }
  }, [moduleState, tabs, app]);
  const [visited, setVisited] = useState<Set<string>>(() => new Set(["home"]));
  useEffect(() => {
    for (const kind of [activeTab.kind, splitTab?.kind]) {
      if (kind === "home" || kind === "explore" || kind === "library" || kind === "lexicon" || kind === "voice") {
        setVisited((prev) => (prev.has(kind) ? prev : new Set(prev).add(kind)));
      }
    }
  }, [activeTab.kind, splitTab?.kind]);
  const mountedKind = (kind: string) =>
    kind === "home" || visited.has(kind) || activeTab.kind === kind || splitTab?.kind === kind;
  const mainRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ pointerId: number } | null>(null);
  const appRef = useRef(app);
  appRef.current = app;
  const [mainWidth, setMainWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dropPane, setDropPane] = useState<Pane | null>(null);
  const appStyle = { "--sidebar-w": `${app.sidebarWidth}px` } as CSSProperties;

  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const measure = () => setMainWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Every page scroller fades its own top and bottom edges while more content
  // lies beyond them (the stylesheet turns data-fade-* into a mask).
  useEffect(() => {
    const root = mainRef.current;
    if (!root) return;
    const cleanups: (() => void)[] = [];
    root.querySelectorAll<HTMLElement>(".view").forEach((el) => cleanups.push(bindScrollFade(el)));
    return () => cleanups.forEach((c) => c());
  }, [tabs.length]);

  // W55 — incremental background vectorisation: while a vault is open and the
  // semantic model is installed, embed whatever is stale a few notes at a time
  // so search stays ahead of the writing without blocking the UI.
  const vaultPath = app.vault?.path ?? "";
  const backendRef = useRef(app.backend);
  backendRef.current = app.backend;
  useEffect(() => {
    if (!vaultPath) return;
    let cancelled = false;
    let busy = false;
    // W100 — treat the index like a background job that can end: poll every
    // 6 s only while notes are queued, then back off to two minutes, and never
    // wake the machine for a hidden window.
    let delay = 6000;
    let id: number | undefined;
    const schedule = () => {
      if (!cancelled) id = window.setTimeout(() => void tick(), delay);
    };
    const tick = async () => {
      if (cancelled || busy) return;
      const backend = backendRef.current;
      if (!backend.semanticStatus) return;
      if (document.hidden) {
        delay = 30000;
        schedule();
        return;
      }
      busy = true;
      let pending = 0;
      try {
        const st = await backend.semanticStatus();
        pending = st.installed ? st.pending : 0;
        if (pending > 0) {
          for (let i = 0; i < 3 && !cancelled; i++) {
            const rep = await backend.semanticVectorise?.(8);
            if (!rep) break;
            pending = rep.remaining;
            if (rep.remaining === 0) break;
          }
        }
      } catch {
        /* model absent or busy — lexical search still works */
      } finally {
        busy = false;
      }
      delay = pending > 0 ? 6000 : Math.min(delay * 2, 120000);
      schedule();
    };
    void tick();
    return () => {
      cancelled = true;
      if (id !== undefined) window.clearTimeout(id);
    };
  }, [vaultPath]);
  useEffect(() => {
    const clear = () => setDropPane(null);
    window.addEventListener("dragend", clear, true);
    window.addEventListener("drop", clear, true);
    return () => {
      window.removeEventListener("dragend", clear, true);
      window.removeEventListener("drop", clear, true);
    };
  }, []);

  const paneArea = Math.max(0, mainWidth - SPLIT_GAP);
  const ratio = splitKey !== null ? clampSplitRatio(splitRatio, paneArea, SPLIT_MIN_PANE) : 0.5;
  const leftWidth = splitKey !== null ? Math.round(paneArea * ratio) : mainWidth;

  const paneForDrop = (clientX: number, width: number): Pane => {
    if (splitKey !== null) return clientX > leftWidth + SPLIT_GAP / 2 ? "right" : "left";
    return clientX > width / 2 ? "right" : "left";
  };

  const ratioFromClientX = (clientX: number): number => {
    const el = mainRef.current;
    if (!el) return ratio;
    const rect = el.getBoundingClientRect();
    const area = Math.max(1, rect.width - SPLIT_GAP);
    const x = clientX - rect.left - SPLIT_GAP / 2;
    return clampSplitRatio(x / area, area, SPLIT_MIN_PANE);
  };

  const onDividerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { pointerId: e.pointerId };
    setDragging(true);
    document.body.classList.add("split-resizing");
  };
  const onDividerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    app.setSplitRatio(ratioFromClientX(e.clientX));
  };
  const endDividerDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    document.body.classList.remove("split-resizing");
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const onDividerKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.shiftKey ? 0.1 : 0.02;
      app.setSplitRatio(clampSplitRatio(ratio + (e.key === "ArrowLeft" ? -step : step), paneArea, SPLIT_MIN_PANE));
    } else if (e.key === "Home") {
      e.preventDefault();
      app.setSplitRatio(clampSplitRatio(0, paneArea, SPLIT_MIN_PANE));
    } else if (e.key === "End") {
      e.preventDefault();
      app.setSplitRatio(clampSplitRatio(1, paneArea, SPLIT_MIN_PANE));
    } else if (e.key === "Enter") {
      e.preventDefault();
      app.setSplitRatio(0.5);
    }
  };

  const isTabDrag = (e: ReactDragEvent) => Array.from(e.dataTransfer.types ?? []).includes(TAB_DRAG_TYPE);
  const onDragOver = (e: ReactDragEvent<HTMLElement>) => {
    if (!isTabDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const pane = paneForDrop(e.clientX - rect.left, rect.width);
    if (dropPane !== pane) setDropPane(pane);
  };
  const onDragLeave = (e: ReactDragEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropPane(null);
  };
  const onDrop = (e: ReactDragEvent<HTMLElement>) => {
    if (!isTabDrag(e)) return;
    e.preventDefault();
    const key = e.dataTransfer.getData(TAB_DRAG_TYPE);
    const rect = e.currentTarget.getBoundingClientRect();
    const pane = paneForDrop(e.clientX - rect.left, rect.width);
    setDropPane(null);
    if (key) app.dropTabOnPane(key, pane);
  };

  const focusPaneOnDown = (pane: Pane) => (e: ReactMouseEvent) => {
    if (splitKey === null || focusedPane === pane) return;
    if ((e.target as HTMLElement | null)?.closest(".pane-close")) return;
    app.focusPane(pane);
  };

  return (
    <div className={`app ${sidebarCollapsed ? "sb-collapsed" : ""}`} style={appStyle}>
      <div className="aurora" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </div>
      <TitleBar railCollapsed={railCollapsed} onToggleRail={toggleRail} bare />
      <div className="body">
        <SurfaceRail collapsed={railCollapsed} />
        <Sidebar />
        <main
          ref={mainRef}
          className={`main ${splitKey !== null ? "split" : ""}`}
          data-testid="main"
          data-focus={focusedPane}
          data-rail={app.rail.open ? "true" : undefined}
          style={
            {
              "--split-left": `${leftWidth}px`,
              "--split-gap": `${SPLIT_GAP}px`,
              "--pane-head-h": `${PANE_HEAD_H}px`,
            } as CSSProperties
          }
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          {tabs.map((tab) => {
            if (
              (tab.kind === "explore" || tab.kind === "library" || tab.kind === "lexicon" || tab.kind === "voice") &&
              !mountedKind(tab.kind)
            ) {
              return null;
            }
            const pane: Pane = splitKey !== null && tab.key === splitKey ? "right" : "left";
            const visible = pane === "right" ? tab.key === splitKey : tab.key === activeKey;
            const paneFocused = pane === focusedPane;
            const active = visible && paneFocused;
            return (
              <section
                key={tab.key}
                data-tab-key={tab.key}
                data-pane={pane}
                data-pane-visible={visible ? "true" : undefined}
                data-pane-focused={paneFocused ? "true" : undefined}
                className={`view view-${tab.kind}${visible ? " active" : ""}`}
                aria-label={tab.title}
                aria-hidden={!visible}
                onMouseDownCapture={() => {
                  if (splitKey !== null && focusedPane !== pane) app.focusPane(pane);
                }}
              >
                {renderView(tab, active)}
              </section>
            );
          })}
          {splitKey !== null && splitTab && (
            <>
              <div
                className="pane-outline pane-outline-left"
                data-focused={focusedPane === "left"}
                aria-hidden="true"
              />
              <div
                className="pane-outline pane-outline-right"
                data-focused={focusedPane === "right"}
                aria-hidden="true"
              />
              <div
                className="pane-head pane-head-left"
                data-testid="pane-head-left"
                data-focused={focusedPane === "left"}
                onMouseDown={focusPaneOnDown("left")}
              >
                <span className="pane-head-chip" aria-hidden="true">
                  L
                </span>
                <Icon name={TAB_ICON[activeTab.kind]} size={12} />
                <span className="pane-head-title" title={activeTab.title}>
                  {activeTab.title}
                </span>
                <span className="pane-head-dot" data-on={focusedPane === "left"} aria-hidden="true" />
                <button
                  type="button"
                  className="pane-close"
                  data-testid="pane-close-left"
                  onClick={(e) => {
                    e.stopPropagation();
                    app.clearSplit();
                  }}
                  title="Close split (Esc)"
                  aria-label="Close split"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <div
                className="pane-head pane-head-right"
                data-testid="pane-head"
                data-focused={focusedPane === "right"}
                onMouseDown={focusPaneOnDown("right")}
              >
                <span className="pane-head-chip" aria-hidden="true">
                  R
                </span>
                <Icon name={TAB_ICON[splitTab.kind]} size={12} />
                <span className="pane-head-title" title={splitTab.title}>
                  {splitTab.title}
                </span>
                <span className="pane-head-dot" data-on={focusedPane === "right"} aria-hidden="true" />
                <span className="pane-head-hint" title="Close split (Esc)">
                  Esc
                </span>
                <button
                  type="button"
                  className="pane-close"
                  data-testid="pane-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    app.clearSplit();
                  }}
                  title="Close split (Esc)"
                  aria-label="Close split"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <div
                className={`split-divider${dragging ? " dragging" : ""}`}
                data-testid="split-divider"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize panes"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(ratio * 100)}
                tabIndex={0}
                onPointerDown={onDividerDown}
                onPointerMove={onDividerMove}
                onPointerUp={endDividerDrag}
                onPointerCancel={endDividerDrag}
                onLostPointerCapture={endDividerDrag}
                onDoubleClick={() => app.setSplitRatio(0.5)}
                onKeyDown={onDividerKey}
                title="Drag to resize · double-click to reset · Esc closes split"
              >
                <button
                  type="button"
                  className="split-close"
                  data-testid="split-close"
                  title="Close split (Esc)"
                  aria-label="Close split (Esc)"
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    app.clearSplit();
                  }}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            </>
          )}
          {dropPane !== null && (
            <div className={`split-drop split-drop-${dropPane}`} aria-hidden="true">
              <span>{dropPane === "right" ? "Open in right pane" : "Open in left pane"}</span>
            </div>
          )}
        </main>
        {app.rail.open &&
          (focusedTab.kind === "note" && railNote && railNote.noteId === focusedTab.noteId ? (
            <Suspense fallback={null}>
              <NoteRail
                noteId={railNote.noteId}
                meta={railNote.meta}
                backlinks={railNote.backlinks}
                links={railNote.links}
                history={railNote.history}
                words={railNote.words}
                body={railNote.body}
                onClose={() => app.setRail({ open: false, tab: app.rail.tab })}
                onRestoreVersion={railNote.onRestoreVersion}
                onSaveVersion={railNote.onSaveVersion}
              />
            </Suspense>
          ) : focusedTab.kind !== "note" ? (
            <PageRail tab={focusedTab} onClose={() => app.setRail({ open: false, tab: app.rail.tab })} />
          ) : null)}
      </div>
      <StatusBar />
      <Palette />
      <Suspense fallback={null}>
        <PublishDialog />
      </Suspense>
      <UpdateHost />
      <Toasts />
      <Grain />
    </div>
  );
}
