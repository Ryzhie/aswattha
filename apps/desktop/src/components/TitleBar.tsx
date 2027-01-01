import { useEffect, useLayoutEffect, useRef, useState, memo } from "react";
import { BrandMark, Icon, type IconName } from "../lib/icons";
import { useApp, type SurfaceKind, type TabKind } from "../state/store";
import { SyncPill } from "../sync/SyncPill";
import { useW12 } from "../sync/SyncProvider";

export const TAB_ICON: Record<TabKind, IconName> = {
  home: "home",
  explore: "explore",
  think: "think",
  note: "note",
  settings: "settings",
  board: "frame",
  cultivate: "sprout",
  practice: "loop",
  wizard: "spark",
  reader: "frame",
  history: "history",
  library: "library",
  lexicon: "lexicon",
  source: "book",
};

const TAB_DRAG_TYPE = "application/x-aswattha-tab";

// Fixed primary surfaces: always visible in the title bar, never scroll away
// with the tab strip. Everything else (notes, boards, reader, settings…) is a
// content tab that lives in the scrollable strip.
const SURFACES: { key: TabKind; icon: IconName; label: string }[] = [
  { key: "home", icon: "home", label: "Home" },
  { key: "explore", icon: "explore", label: "Explore" },
  { key: "library", icon: "library", label: "Library" },
  { key: "lexicon", icon: "lexicon", label: "Lexicon" },
  { key: "board", icon: "frame", label: "Board" },
];

const SURFACE_KEYS = new Set<string>(SURFACES.map((s) => s.key));

function TitleBarImpl() {
  const app = useApp();
  const w12 = useW12();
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
    } else if (tab.kind === "history" && tab.noteId) app.openHistory(tab.noteId);
    else if (tab.kind === "source" && tab.sourceId) app.openSource(tab.sourceId, tab.title);
    else if (tab.kind !== "note" && tab.kind !== "history" && tab.kind !== "source") app.openSurface(tab.kind);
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
    setOverflowCount(hidden || Math.max(1, stripTabs.length));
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
  const focusedTab = tabs.find((t) => t.key === focusedTabKey);
  const stripTabs = tabs.filter((t) => !SURFACE_KEYS.has(t.key));

  return (
    <header className="titlebar" data-tauri-drag-region>
      <button className="icon-btn" onClick={app.toggleSidebar} title="Toggle sidebar (Ctrl+B)" aria-label="Toggle sidebar">
        <Icon name="sidebar" />
      </button>
      <div className="nav-history" role="group" aria-label="Navigation history">
        <button
          className="icon-btn nav-btn"
          data-testid="nav-back"
          onClick={app.goBack}
          disabled={!app.canGoBack}
          title="Back (Alt+←)"
          aria-label="Back"
        >
          <Icon name="arrowLeft" />
        </button>
        <button
          className="icon-btn nav-btn"
          data-testid="nav-forward"
          onClick={app.goForward}
          disabled={!app.canGoForward}
          title="Forward (Alt+→)"
          aria-label="Forward"
        >
          <Icon name="arrowRight" />
        </button>
      </div>
      <div className="brand" data-tauri-drag-region>
        <BrandMark size={22} />
        <span className="brand-name" data-tauri-drag-region>
          Aswattha
        </span>
      </div>
      <nav className="surfaces" aria-label="Primary surfaces">
        {SURFACES.map((s) => {
          const active =
            focusedTab != null &&
            (s.key === "board" ? focusedTab.kind === "board" : focusedTab.kind === s.key);
          return (
            <button
              key={s.key}
              className={`tab surface${active ? " active" : ""}`}
              onClick={() => {
                const tab = tabs.find((t) => t.key === s.key);
                if (tab) selectTab(s.key);
                else if (s.key === "board") void app.openBoard();
                else app.openSurface(s.key as SurfaceKind);
              }}
              title={s.label}
              aria-label={s.label}
              role="tab"
              aria-selected={active}
              data-testid={`surface-${s.key}`}
            >
              <Icon name={s.icon} size={13} />
              <span className="tab-label">{s.label}</span>
            </button>
          );
        })}
      </nav>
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
          {stripTabs.map((tab) => {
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
                <Icon name={TAB_ICON[tab.kind]} size={13} />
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
                    <Icon name="split" size={11} />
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
                    <Icon name="close" size={9} />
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
            title={`All open tabs · ${stripTabs.length}`}
            aria-label={`All open tabs · ${overflowCount} more`}
            aria-expanded={menuOpen}
            data-testid="tabs-more"
          >
            +{overflowCount}
          </button>
        )}
        {menuOpen && (
          <div className="tabs-menu" role="menu" data-testid="tabs-menu">
            <div className="tabs-menu-eyebrow">Open tabs · {stripTabs.length}</div>
            {stripTabs.map((tab) => {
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
                    <Icon name="close" size={9} />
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
      <div className="tb-right">
        <SyncPill />
        <button className="palette-btn" onClick={() => app.setPaletteOpen(true)} title="Command palette (Ctrl+K)">
          <Icon name="search" size={12} />
          <kbd>Ctrl</kbd>
          <kbd>K</kbd>
        </button>
        <button
          className="icon-btn"
          data-testid="settings-btn"
          onClick={() => app.openSurface("settings")}
          title="Settings (Ctrl+,)"
          aria-label="Settings"
        >
          <Icon name="settings" />
        </button>
        <button
          className="icon-btn"
          data-testid="theme-toggle"
          onClick={() => {
            const next = theme === "night" ? "day" : "night";
            app.toggleTheme();
            void w12.updateSettings({ theme_mode: next });
          }}
          title={theme === "night" ? "Switch to day" : "Switch to night"}
          aria-label="Toggle day or night"
        >
          <Icon name={theme === "night" ? "moon" : "sun"} />
        </button>
        <div className="win-ctrl">
          <button title="Minimize" aria-label="Minimize" onClick={() => app.windowAction("minimize")}>
            <Icon name="minimize" size={11} />
          </button>
          <button title="Maximize" aria-label="Maximize" onClick={() => app.windowAction("toggle_maximize")}>
            <Icon name="maximize" size={11} />
          </button>
          <button className="close" title="Close" aria-label="Close" onClick={() => app.windowAction("close")}>
            <Icon name="close" size={11} />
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

export const TitleBar = memo(TitleBarImpl);
