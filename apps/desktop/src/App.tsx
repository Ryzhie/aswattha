import { useEffect, useRef, type CSSProperties } from "react";
import { Grain } from "./components/Grain";
import { Palette } from "./components/Palette";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { TitleBar } from "./components/TitleBar";
import { Toasts } from "./components/Toasts";
import { BrandMark } from "./lib/icons";
import { PublishDialog } from "./publish/PublishDialog";
import { Board } from "./screens/Board";
import { Cultivate } from "./screens/Cultivate";
import { Explore } from "./screens/Explore";
import { FlowWizard } from "./screens/FlowWizard";
import { History } from "./screens/History";
import { Home } from "./screens/Home";
import { Lexicon } from "./screens/Lexicon";
import { Library } from "./screens/Library";
import { NoteEditor } from "./screens/NoteEditor";
import { Settings } from "./screens/Settings";
import { Practice } from "./screens/Practice";
import { Reader } from "./screens/Reader";
import { SourceReader } from "./screens/SourceReader";
import { Think } from "./screens/Think";
import { Welcome } from "./screens/Welcome";
import { useApp } from "./state/store";
import { SyncProvider } from "./sync/SyncProvider";

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable === true;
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
      if (mod && !e.altKey) {
        if (e.key === "=" || e.key === "+" || e.code === "NumpadAdd") {
          e.preventDefault();
          e.stopPropagation();
          app.zoomIn();
          return;
        }
        if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
          e.preventDefault();
          e.stopPropagation();
          app.zoomOut();
          return;
        }
        if (e.key === "0" || e.code === "Numpad0") {
          e.preventDefault();
          e.stopPropagation();
          app.resetZoom();
          return;
        }
      }
      if (mod && e.key === ",") {
        e.preventDefault();
        app.openSurface("settings");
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
        if (app.activeTab.kind === "note") app.toggleRail("note");
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        if (app.activeTab.kind === "note") app.toggleRail("graph");
        return;
      }
      if (mod && e.code === "Backslash") {
        e.preventDefault();
        app.toggleSidebar();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("aswattha:focus-sidebar", { detail: "search" }));
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        if (app.activeTab.kind === "note") window.dispatchEvent(new CustomEvent("aswattha:highlight-amber"));
        return;
      }
      if (mod && e.key.toLowerCase() === "h") {
        e.preventDefault();
        const noteId =
          app.activeTab.kind === "note" || app.activeTab.kind === "history"
            ? app.activeTab.noteId
            : app.recentNoteIds[0];
        if (noteId) app.openHistory(noteId);
        else app.toast("Open a note first to see its history");
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        if (app.activeTab.kind === "board") return;
        e.preventDefault();
        if (app.activeTab.kind === "note" && app.activeTab.noteId) {
          window.dispatchEvent(new CustomEvent("aswattha:save-version", { detail: app.activeTab.noteId }));
        } else {
          app.toast("Open a note first to save a version");
        }
        return;
      }
      if (mod && e.key.toLowerCase() === "w") {
        if (app.activeTab.closable) {
          e.preventDefault();
          app.closeTab(app.activeTab.key);
        }
        return;
      }
      if (mod && e.key === "Tab") {
        e.preventDefault();
        app.cycleTab(e.shiftKey ? -1 : 1);
        return;
      }
      if (mod || e.altKey || isTyping(e.target)) return;
      if (app.activeTab.kind === "board") return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        void app.newNote();
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        if (app.activeTab.kind === "home") window.dispatchEvent(new CustomEvent("aswattha:focus-think"));
        else app.openSurface("think");
      } else if (e.key === "/") {
        if (app.activeTab.kind === "explore") return; // Explore focuses its Ask bar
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

  // Keep the webview itself at 100%: Ctrl+wheel and trackpad pinch never zoom
  // the whole page (chrome included) — content zoom is app-level (Ctrl +/-/0).
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onGesture = (e: Event) => e.preventDefault();
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    window.addEventListener("gesturestart", onGesture, { passive: false });
    window.addEventListener("gesturechange", onGesture, { passive: false });
    return () => {
      window.removeEventListener("wheel", onWheel, { capture: true });
      window.removeEventListener("gesturestart", onGesture);
      window.removeEventListener("gesturechange", onGesture);
    };
  }, []);

  if (booting) {
    return (
      <div className="boot-screen">
        <div className="boot-mark">
          <BrandMark size={24} />
          opening vault…
        </div>
      </div>
    );
  }

  if (!vault) {
    return (
      <>
        <Welcome />
        <Toasts />
        <Grain />
      </>
    );
  }

  return (
    <SyncProvider>
      <Workspace />
    </SyncProvider>
  );
}

function Workspace() {
  const app = useApp();
  const { activeTab, tabs, sidebarCollapsed, openBoard } = app;
  const thinkOpen = tabs.some((t) => t.kind === "think");
  const settingsOpen = tabs.some((t) => t.kind === "settings");
  const cultivateOpen = tabs.some((t) => t.kind === "cultivate");
  const practiceOpen = tabs.some((t) => t.kind === "practice");
  const wizardOpen = tabs.some((t) => t.kind === "wizard");
  const readerOpen = tabs.some((t) => t.kind === "reader");
  const noteTabs = tabs.filter((t) => t.kind === "note");
  const appStyle = { "--sidebar-w": `${app.sidebarWidth}px` } as CSSProperties;
  useEffect(() => {
    document.documentElement.dataset.view = activeTab.kind;
    return () => {
      delete document.documentElement.dataset.view;
    };
  }, [activeTab.kind]);
  const baseBoardPending = activeTab.kind === "board" && !activeTab.boardId;
  const baseBoardResolving = useRef(false);
  useEffect(() => {
    if (!baseBoardPending || baseBoardResolving.current) return;
    baseBoardResolving.current = true;
    void openBoard().finally(() => {
      baseBoardResolving.current = false;
    });
  }, [baseBoardPending, openBoard]);
  const boardTabs = tabs.filter((t) => t.kind === "board" && !!t.boardId);
  const historyTabs = tabs.filter((t) => t.kind === "history");
  const sourceTabs = tabs.filter((t) => t.kind === "source");

  return (
    <div className={`app ${sidebarCollapsed ? "sb-collapsed" : ""}`} style={appStyle}>
      <div className="aurora" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </div>
      <TitleBar />
      <div className="body">
        <Sidebar />
        <main className="main">
          <section data-tab-key="home" className={`view view-home ${activeTab.kind === "home" ? "active" : ""}`} aria-label="Home" aria-hidden={activeTab.kind !== "home"}>
            <Home />
          </section>
          <section data-tab-key="explore" className={`view view-explore ${activeTab.kind === "explore" ? "active" : ""}`} aria-label="Explore" aria-hidden={activeTab.kind !== "explore"}>
            <Explore active={activeTab.kind === "explore"} />
          </section>
          <section data-tab-key="library" className={`view view-library ${activeTab.kind === "library" ? "active" : ""}`} aria-label="Library" aria-hidden={activeTab.kind !== "library"}>
            <Library active={activeTab.kind === "library"} />
          </section>
          <section data-tab-key="lexicon" className={`view view-lexicon ${activeTab.kind === "lexicon" ? "active" : ""}`} aria-label="Lexicon" aria-hidden={activeTab.kind !== "lexicon"}>
            <Lexicon active={activeTab.kind === "lexicon"} />
          </section>
          {thinkOpen && (
            <section data-tab-key="think" className={`view view-think ${activeTab.kind === "think" ? "active" : ""}`} aria-label="Think" aria-hidden={activeTab.kind !== "think"}>
              <Think />
            </section>
          )}
          {settingsOpen && (
            <section
              data-tab-key="settings"
              className={`view view-settings ${activeTab.kind === "settings" ? "active" : ""}`}
              aria-label="Settings"
              aria-hidden={activeTab.kind !== "settings"}
            >
              <Settings />
            </section>
          )}
          {boardTabs.map((t) => (
            <section
              key={t.key}
              data-tab-key={t.key}
              className={`view view-board ${activeTab.key === t.key ? "active" : ""}`}
              aria-label={t.title}
              aria-hidden={activeTab.key !== t.key}
            >
              <Board boardId={t.boardId!} active={activeTab.key === t.key} />
            </section>
          ))}
          {cultivateOpen && (
            <section data-tab-key="cultivate" className={`view view-cultivate ${activeTab.kind === "cultivate" ? "active" : ""}`} aria-label="Cultivate" aria-hidden={activeTab.kind !== "cultivate"}>
              <Cultivate />
            </section>
          )}
          {practiceOpen && (
            <section data-tab-key="practice" className={`view view-practice ${activeTab.kind === "practice" ? "active" : ""}`} aria-label="Practice" aria-hidden={activeTab.kind !== "practice"}>
              <Practice />
            </section>
          )}
          {wizardOpen && (
            <section data-tab-key="wizard" className={`view view-wizard ${activeTab.kind === "wizard" ? "active" : ""}`} aria-label="Flow wizard" aria-hidden={activeTab.kind !== "wizard"}>
              <FlowWizard />
            </section>
          )}
          {readerOpen && (
            <section data-tab-key="reader" className={`view view-reader ${activeTab.kind === "reader" ? "active" : ""}`} aria-label="Reader" aria-hidden={activeTab.kind !== "reader"}>
              <Reader />
            </section>
          )}
          {sourceTabs.map((t) => (
            <section
              key={t.key}
              data-tab-key={t.key}
              className={`view view-source ${activeTab.key === t.key ? "active" : ""}`}
              aria-label={t.title}
              aria-hidden={activeTab.key !== t.key}
            >
              <SourceReader sourceId={t.sourceId!} active={activeTab.key === t.key} />
            </section>
          ))}
          {noteTabs.map((t) => (
            <section
              key={t.key}
              data-tab-key={t.key}
              className={`view view-note ${activeTab.key === t.key ? "active" : ""}`}
              aria-label={t.title}
              aria-hidden={activeTab.key !== t.key}
            >
              <NoteEditor noteId={t.noteId!} active={activeTab.key === t.key} />
            </section>
          ))}
          {historyTabs.map((t) => (
            <section
              key={t.key}
              data-tab-key={t.key}
              className={`view view-history ${activeTab.key === t.key ? "active" : ""}`}
              aria-label={t.title}
              aria-hidden={activeTab.key !== t.key}
            >
              <History noteId={t.noteId!} active={activeTab.key === t.key} />
            </section>
          ))}
        </main>
      </div>
      <StatusBar />
      <Palette />
      <PublishDialog />
      <Toasts />
      <Grain />
    </div>
  );
}
