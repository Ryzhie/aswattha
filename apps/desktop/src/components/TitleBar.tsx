import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BrandMark, Icon, type IconName } from "../lib/icons";
import { useApp, type TabKind } from "../state/store";
import { SyncPill } from "../sync/SyncPill";
import { useW12 } from "../sync/SyncProvider";

const TAB_ICON: Record<TabKind, IconName> = {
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

export function TitleBar() {
  const app = useApp();
  const w12 = useW12();
  const { tabs, activeKey, theme, backend } = app;
  const tabsRef = useRef<HTMLElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [overflowCount, setOverflowCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);

  const selectTab = (key: string) => {
    const tab = tabs.find((t) => t.key === key);
    if (!tab) return;
    setMenuOpen(false);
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
    setOverflowCount(hidden || Math.max(1, tabs.length));
  };

  useLayoutEffect(() => {
    measure();
  }, [tabs]);

  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scroll the active tab into view by adjusting scrollLeft — never
  // scrollIntoView, which drags ancestors along.
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>(".tab.active");
    if (active) {
      const left = active.offsetLeft;
      const right = left + active.offsetWidth;
      if (left < el.scrollLeft) el.scrollLeft = Math.max(0, left - 6);
      else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth + 6;
    }
    measure();
  }, [activeKey, tabs.length]);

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

  return (
    <header className="titlebar" data-tauri-drag-region>
      <button className="icon-btn" onClick={app.toggleSidebar} title="Toggle sidebar (Ctrl+\)" aria-label="Toggle sidebar">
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
            return (
              <button
                key={tab.key}
                className={`tab ${isActive ? "active" : ""}`}
                onClick={() => selectTab(tab.key)}
                title={tab.title}
                role="tab"
                aria-selected={isActive}
              >
                <Icon name={TAB_ICON[tab.kind]} size={13} />
                <span className="tab-label">{tab.title}</span>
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
            {tabs.map((tab) => (
              <button
                key={tab.key}
                role="menuitem"
                className={`tabs-menu-item ${tab.key === activeKey ? "on" : ""}`}
                onClick={() => selectTab(tab.key)}
              >
                <Icon name={TAB_ICON[tab.kind]} size={12} />
                <span className="tabs-menu-label">{tab.title}</span>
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
            ))}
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
