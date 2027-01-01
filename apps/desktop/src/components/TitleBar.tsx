import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BrandMark, Icon, type IconName } from "../lib/icons";
import { IconButton } from "../ui";
import { useApp, type TabKind } from "../state/store";
import { SyncPill } from "../sync/SyncPill";
import { useW12Optional } from "../sync/SyncProvider";

export const TAB_ICON: Record<TabKind, IconName> = {
  home: "home",
  explore: "explore",
  think: "think",
  note: "note",
  settings: "settings",
  board: "frame",
  practice: "loop",
  wizard: "spark",
  library: "library",
  lexicon: "lexicon",
  voice: "voice",
  source: "book",
  concept: "branch",
};

const TAB_DRAG_TYPE = "application/x-aswattha-tab";

<<<<<<< HEAD
// Fixed primary surfaces: always visible in the title bar, never scroll away
// with the tab strip. Everything else (notes, boards, reader, settings…) is a
// content tab that lives in the scrollable strip.
const SURFACES: { key: TabKind; icon: IconName; label: string }[] = [
  { key: "home", icon: "home", label: "Home" },
  { key: "explore", icon: "explore", label: "Explore" },
  { key: "library", icon: "library", label: "Library" },
  { key: "lexicon", icon: "lexicon", label: "Lexicon" },
  { key: "voice", icon: "voice", label: "Voice" },
  { key: "board", icon: "frame", label: "Board" },
];

const SURFACE_KEYS = new Set<string>(SURFACES.map((s) => s.key));

function TitleBarImpl() {
=======
export function TitleBar({ bare = false }: { bare?: boolean }) {
>>>>>>> b68d07b (WIP Pass 1 coherence: design system, shell, Welcome/Home/Note/Library/Reader rebuild)
  const app = useApp();
  const w12 = useW12Optional();
  const { tabs, activeKey, splitKey, focusedPane, theme, backend } = app;
  const tabsRef = useRef<HTMLElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [overflowCount, setOverflowCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ key: string; x: number; y: number } | null>(null);

  const selectTab = (key: string) => {
    const tab = tabs.find((t) => t.key === key);
    if (!tab) return;
    setMenuOpen(false);
    setCtxMenu(null);
    if (app.splitKey !== null) {
      app.activateTab(key);
      return;
    }
    if (key === activeKey) return;
    if (tab.kind === "note" && tab.noteId) app.openNote(tab.noteId);
    else if (tab.kind === "board") {
      if (tab.boardId) void app.openBoard(tab.boardId, tab.title);
      else void app.openBoard();
    } else if (tab.kind === "source" && tab.sourceId) app.openSource(tab.sourceId, tab.title);
    else if (tab.kind !== "note" && tab.kind !== "source") app.openSurface(tab.kind);
  };

  const measure = () => {
    const el = tabsRef.current;
    if (!el) return;
    const overflowing = el.scrollWidth > el.clientWidth + 2;
    if (!overflowing) {
      setOverflowCount(0);
      return;
    }
    const box = el.getBoundingClientRect();
    let hidden = 0;
    el.querySelectorAll<HTMLElement>(".tab").forEach((t) => {
      const r = t.getBoundingClientRect();
      if (r.right > box.right + 1 || r.left < box.left - 1) hidden++;
    });
    setOverflowCount(hidden || Math.max(1, tabs.length));
  };

  useLayoutEffect(() => {
    measure();
  }, [tabs, activeKey, splitKey, focusedPane]);

  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scroll the focused pane's tab into view by adjusting scrollLeft — never
  // scrollIntoView, which drags ancestors along.
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const active =
      el.querySelector<HTMLElement>(".tab.tab-focus") ?? el.querySelector<HTMLElement>(".tab.active");
    if (active) {
      const left = active.offsetLeft;
      const right = left + active.offsetWidth;
      if (left < el.scrollLeft) el.scrollLeft = Math.max(0, left - 6);
      else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth + 6;
    }
    measure();
  }, [activeKey, splitKey, focusedPane, tabs.length]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.(".tab-ctx")) setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  const focusedTabKey = focusedPane === "right" && splitKey !== null ? splitKey : activeKey;
  const ctxTab = ctxMenu ? tabs.find((t) => t.key === ctxMenu.key) : null;

  return (
    <header className={`titlebar${bare ? " titlebar-bare" : ""}`} data-tauri-drag-region>
      {!bare && (
        <>
          <IconButton
            size="sm"
            icon="sidebar"
            label="Toggle sidebar"
            tooltip="Toggle sidebar (Ctrl+B)"
            group="titlebar"
            className="ui-icon-btn-plain"
            onClick={app.toggleSidebar}
          />
          <div className="nav-history" role="group" aria-label="Navigation history">
            <IconButton
              size="sm"
              icon="arrowLeft"
              label="Back"
              tooltip="Back (Alt+←)"
              group="titlebar"
              className="ui-icon-btn-plain nav-btn"
              data-testid="nav-back"
              onClick={app.goBack}
              disabled={!app.canGoBack}
            />
            <IconButton
              size="sm"
              icon="arrowRight"
              label="Forward"
              tooltip="Forward (Alt+→)"
              group="titlebar"
              className="ui-icon-btn-plain nav-btn"
              data-testid="nav-forward"
              onClick={app.goForward}
              disabled={!app.canGoForward}
            />
          </div>
        </>
      )}
      <div className="brand" data-tauri-drag-region>
        <BrandMark size={22} />
        <span className="brand-name" data-tauri-drag-region>
          Aswattha
        </span>
      </div>
      {!bare && (
      <div className="tabs-wrap" ref={wrapRef}>
        <nav
          className="tabs"
          aria-label="Open tabs"
          ref={tabsRef}
          onScroll={measure}
          onWheel={(e) => {
            if (tabsRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) tabsRef.current.scrollLeft += e.deltaY;
          }}
        >
          {tabs.map((tab) => {
            const isActive = tab.key === activeKey;
            const inRight = splitKey !== null && tab.key === splitKey;
            const shown = isActive || inRight;
            const isFocused = shown && tab.key === focusedTabKey;
            return (
              <button
                key={tab.key}
                className={`tab ${isActive ? "active" : ""} ${inRight ? "in-right" : ""} ${shown ? "shown" : ""} ${isFocused ? "tab-focus" : ""}`}
                onClick={() => selectTab(tab.key)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenuOpen(false);
                  setCtxMenu({ key: tab.key, x: e.clientX, y: e.clientY });
                }}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(TAB_DRAG_TYPE, tab.key);
                  e.dataTransfer.setData("text/plain", tab.key);
                  e.dataTransfer.effectAllowed = "move";
                  setMenuOpen(false);
                  setCtxMenu(null);
                }}
                title={inRight ? `${tab.title} · right pane` : tab.title}
                role="tab"
                aria-selected={isActive}
                data-tab-key={tab.key}
                data-in-right={inRight ? "true" : undefined}
              >
                <Icon name={TAB_ICON[tab.kind]} size={16} />
                {inRight && (
                  <span className="tab-rchip" aria-hidden="true">
                    R
                  </span>
                )}
                <span className="tab-label">{tab.title}</span>
                {isActive && !inRight && (
                  <span
                    className="tab-split"
                    role="button"
                    data-testid="tab-split"
                    aria-label="Open to the right"
                    title="Open to the right"
                    onClick={(e) => {
                      e.stopPropagation();
                      app.setSplit(tab.key);
                    }}
                  >
                    <Icon name="split" size={12} />
                  </span>
                )}
                {tab.closable && (
                  <span
                    className="tx"
                    role="button"
                    aria-label={`Close ${tab.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      app.closeTab(tab.key);
                    }}
                  >
                    <Icon name="close" size={12} />
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        {overflowCount > 0 && (
          <button
            className={`tabs-more ${menuOpen ? "on" : ""}`}
            onClick={() => setMenuOpen((v) => !v)}
            title={`All open tabs · ${tabs.length}`}
            aria-label={`All open tabs · ${overflowCount} more`}
            aria-expanded={menuOpen}
            data-testid="tabs-more"
          >
            +{overflowCount}
          </button>
        )}
        {menuOpen && (
          <div className="tabs-menu" role="menu" data-testid="tabs-menu">
            <div className="tabs-menu-eyebrow">Open tabs · {tabs.length}</div>
            {tabs.map((tab) => {
              const inRight = splitKey !== null && tab.key === splitKey;
              const shown = tab.key === activeKey || inRight;
              return (
              <button
                key={tab.key}
                role="menuitem"
                className={`tabs-menu-item ${shown ? "on" : ""} ${inRight ? "in-right" : ""}`}
                onClick={() => selectTab(tab.key)}
              >
                <Icon name={TAB_ICON[tab.kind]} size={12} />
                <span className="tabs-menu-label">{tab.title}</span>
                {inRight && <span className="tab-rchip">R</span>}
                {tab.closable ? (
                  <span
                    className="tm-close"
                    role="button"
                    aria-label={`Close ${tab.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      app.closeTab(tab.key);
                    }}
                  >
                    <Icon name="close" size={12} />
                  </span>
                ) : (
                  <span className="tm-pin">pinned</span>
                )}
              </button>
              );
            })}
          </div>
        )}
        {ctxMenu && ctxTab && (
          <div
            className="tab-ctx"
            role="menu"
            data-testid="tab-ctx-menu"
            style={{
              left: Math.max(8, Math.min(ctxMenu.x, window.innerWidth - 224)),
              top: Math.max(8, Math.min(ctxMenu.y, window.innerHeight - 168)),
            }}
          >
            <div className="tab-ctx-eyebrow">{ctxTab.title}</div>
            {splitKey !== ctxTab.key && (
              <button
                role="menuitem"
                className="tab-ctx-item"
                data-testid="ctx-open-right"
                onClick={() => {
                  app.setSplit(ctxTab.key);
                  setCtxMenu(null);
                }}
              >
                <Icon name="split" size={12} />
                <span>Open to the right</span>
              </button>
            )}
            {splitKey !== null && (
              <button
                role="menuitem"
                className="tab-ctx-item"
                data-testid="ctx-move-pane"
                onClick={() => {
                  app.moveToOtherPane(ctxTab.key);
                  setCtxMenu(null);
                }}
              >
                <Icon name="split" size={12} />
                <span>{splitKey === ctxTab.key ? "Move to left pane" : "Move to right pane"}</span>
              </button>
            )}
            {ctxTab.closable && (
              <button
                role="menuitem"
                className="tab-ctx-item"
                data-testid="ctx-close"
                onClick={() => {
                  app.closeTab(ctxTab.key);
                  setCtxMenu(null);
                }}
              >
                <Icon name="close" size={12} />
                <span>Close tab</span>
              </button>
            )}
          </div>
        )}
      </div>
      )}
      <div className="tb-right">
        {!bare && <SyncPill />}
        {!bare && (
          <button className="palette-btn" onClick={() => app.setPaletteOpen(true)} title="Command palette (Ctrl+K)" aria-label="Search notes and commands">
            <Icon name="search" size={16} />
            <kbd>Ctrl</kbd>
            <kbd>K</kbd>
          </button>
        )}
        {!bare && (
          <IconButton
            size="sm"
            icon="settings"
            label="Settings"
            tooltip="Settings (Ctrl+,)"
            group="titlebar"
            className="ui-icon-btn-plain"
            data-testid="settings-btn"
            onClick={() => app.openSurface("settings")}
          />
        )}
        <IconButton
          size="sm"
          icon={theme === "night" ? "moon" : "sun"}
          label={theme === "night" ? "Switch to day" : "Switch to night"}
          tooltip={theme === "night" ? "Switch to day" : "Switch to night"}
          group="titlebar"
          className="ui-icon-btn-plain"
          data-testid="theme-toggle"
          onClick={() => {
            const next = theme === "night" ? "day" : "night";
            app.toggleTheme();
            void w12?.updateSettings({ theme_mode: next });
          }}
        />
        <div className="win-ctrl">
          <button title="Minimize" aria-label="Minimize" onClick={() => app.windowAction("minimize")}>
            <Icon name="minimize" size={12} />
          </button>
          <button title="Maximize" aria-label="Maximize" onClick={() => app.windowAction("toggle_maximize")}>
            <Icon name="maximize" size={12} />
          </button>
          <button className="close" title="Close" aria-label="Close" onClick={() => app.windowAction("close")}>
            <Icon name="close" size={12} />
          </button>
        </div>
      </div>
      {backend.kind === "demo" && (
        <span className="sr-only" aria-hidden="true">
          demo vault
        </span>
      )}
    </header>
  );
}
