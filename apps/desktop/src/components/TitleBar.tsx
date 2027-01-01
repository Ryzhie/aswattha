import { useEffect, useLayoutEffect, useRef, useState, memo } from "react";
import { BrandMark, Icon, type IconName } from "../lib/icons";
import { useApp, type SurfaceKind, type Tab, type TabKind } from "../state/store";
import { stripRuns } from "../state/tabs";
import { SyncPill } from "../sync/SyncPill";
import { useW12 } from "../sync/SyncProvider";
import { Button } from "../ui";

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
  const app = useApp();
  const w12 = useW12();
  const { tabs, tabGroups, activeKey, splitKey, focusedPane, theme, backend } = app;
  const tabsRef = useRef<HTMLElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [overflowCount, setOverflowCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dropLine, setDropLine] = useState<number | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
  const lastSelectedRef = useRef<string | null>(null);
  const dragKeyRef = useRef<string | null>(null);
  const refocusKeyRef = useRef<string | null>(null);
  const suppressClickRef = useRef(false);
  const touchDragRef = useRef<{ key: string; x: number; y: number; id: number; active: boolean } | null>(null);
  const strip = tabs.filter((t) => !SURFACE_KEYS.has(t.key));
  const surfaceCount = tabs.length - strip.length;

  // Where a dragged tab would land: an insertion index and the x of the line.
  const insertionAt = (clientX: number) => {
    const el = tabsRef.current;
    if (!el) return { index: strip.length, x: 0 };
    const els = Array.from(el.querySelectorAll<HTMLElement>(".tab"));
    const box = el.getBoundingClientRect();
    let index = els.length;
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      if (clientX < r.left + r.width / 2) {
        index = i;
        break;
      }
    }
    const x =
      index < els.length
        ? els[index].getBoundingClientRect().left - box.left + el.scrollLeft - 2
        : els.length > 0
          ? els[els.length - 1].getBoundingClientRect().right - box.left + el.scrollLeft + 2
          : 0;
    return { index, x };
  };

  const setDrop = (index: number | null, x: number | null) => {
    setDropLine(index === null ? null : x);
  };

  const beginDragOver = (clientX: number) => {
    const el = tabsRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    if (clientX < box.left + 28) el.scrollLeft -= 16;
    else if (clientX > box.right - 28) el.scrollLeft += 16;
    const { index, x } = insertionAt(clientX);
    setDrop(index, x);
    if (menuOpen) setMenuOpen(false);
    if (ctxMenu) setCtxMenu(null);
  };

  const finishDrag = (key: string, clientX: number) => {
    const { index } = insertionAt(clientX);
    setDrop(null, null);
    dragKeyRef.current = null;
    if (key) app.moveTabTo(key, surfaceCount + index);
  };

  const onStripDragOver = (e: React.DragEvent<HTMLElement>) => {
    if (!dragKeyRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    beginDragOver(e.clientX);
  };

  const onStripDrop = (e: React.DragEvent<HTMLElement>) => {
    const key = dragKeyRef.current || e.dataTransfer.getData(TAB_DRAG_TYPE);
    if (!key) return;
    e.preventDefault();
    e.stopPropagation();
    finishDrag(key, e.clientX);
  };

  const onStripDragLeave = (e: React.DragEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null, null);
  };

  const onStripKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!(e.altKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight"))) return;
    e.preventDefault();
    e.stopPropagation();
    const dir = e.key === "ArrowLeft" ? -1 : 1;
    const key = (e.target as HTMLElement | null)?.closest<HTMLElement>(".tab")?.dataset.tabKey ?? focusedTabKey;
    const pos = strip.findIndex((t) => t.key === key);
    if (pos === -1) return;
    if (dir === 1 && pos >= strip.length - 1) return;
    if (dir === -1 && pos <= 0) return;
    refocusKeyRef.current = key;
    app.moveTabTo(key, surfaceCount + pos + (dir === 1 ? 2 : -1));
  };

  // Touch reorder: a finger drag inside the strip moves the tab; taps still click.
  const onTabPointerDown = (e: React.PointerEvent<HTMLButtonElement>, key: string) => {
    if (e.pointerType !== "touch") return;
    touchDragRef.current = { key, x: e.clientX, y: e.clientY, id: e.pointerId, active: false };
  };
  const onTabPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = touchDragRef.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.active) {
      const dx = Math.abs(e.clientX - d.x);
      const dy = Math.abs(e.clientY - d.y);
      if (dx < 10 || dx < dy) return;
      d.active = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    beginDragOver(e.clientX);
  };
  const onTabPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = touchDragRef.current;
    if (!d || d.id !== e.pointerId) return;
    touchDragRef.current = null;
    if (d.active) {
      suppressClickRef.current = true;
      finishDrag(d.key, e.clientX);
    }
    setDrop(null, null);
  };

  const selectForGroup = (e: React.MouseEvent, tab: Tab) => {
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(tab.key)) next.delete(tab.key);
        else next.add(tab.key);
        return next;
      });
      lastSelectedRef.current = tab.key;
      return true;
    }
    if (e.shiftKey && lastSelectedRef.current) {
      const a = tabs.findIndex((t) => t.key === lastSelectedRef.current);
      const b = tabs.findIndex((t) => t.key === tab.key);
      if (a !== -1 && b !== -1) {
        e.preventDefault();
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelected(new Set(tabs.slice(lo, hi + 1).map((t) => t.key)));
        lastSelectedRef.current = tab.key;
        return true;
      }
    }
    return false;
  };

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

  // A reordered tab keeps keyboard focus even though React moves the node.
  useEffect(() => {
    const key = refocusKeyRef.current;
    if (!key) return;
    refocusKeyRef.current = null;
    tabsRef.current?.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(key)}"]`)?.focus();
  }, [tabs]);

  useEffect(() => {
    if (selected.size === 0) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.(".tabs") || t?.closest?.(".tab-ctx")) return;
      setSelected(new Set());
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [selected, ctxMenu, menuOpen]);

  const focusedTabKey = focusedPane === "right" && splitKey !== null ? splitKey : activeKey;
  const ctxTab = ctxMenu ? tabs.find((t) => t.key === ctxMenu.key) : null;
  const focusedTab = tabs.find((t) => t.key === focusedTabKey);
  const stripTabs = strip;

  const renderTab = (tab: Tab) => {
    const isActive = tab.key === activeKey;
    const inRight = splitKey !== null && tab.key === splitKey;
    const shown = isActive || inRight;
    const isFocused = shown && tab.key === focusedTabKey;
    return (
      <button
        key={tab.key}
        className={`tab ${isActive ? "active" : ""} ${inRight ? "in-right" : ""} ${shown ? "shown" : ""} ${isFocused ? "tab-focus" : ""} ${selected.has(tab.key) ? "selected" : ""}`}
        onClick={(e) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          if (selectForGroup(e, tab)) return;
          setSelected(new Set());
          selectTab(tab.key);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuOpen(false);
          setCtxMenu({ key: tab.key, x: e.clientX, y: e.clientY });
        }}
        onPointerDown={(e) => onTabPointerDown(e, tab.key)}
        onPointerMove={onTabPointerMove}
        onPointerUp={onTabPointerUp}
        onPointerCancel={() => {
          touchDragRef.current = null;
          setDrop(null, null);
        }}
        draggable
        onDragStart={(e) => {
          dragKeyRef.current = tab.key;
          e.dataTransfer.setData(TAB_DRAG_TYPE, tab.key);
          e.dataTransfer.setData("text/plain", tab.key);
          e.dataTransfer.effectAllowed = "move";
          setMenuOpen(false);
          setCtxMenu(null);
        }}
        onDragEnd={() => {
          dragKeyRef.current = null;
          setDrop(null, null);
        }}
        title={inRight ? `${tab.title} · right pane` : `${tab.title} · drag to reorder, Alt+Shift+←/→ to move`}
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
              setSelected((prev) => {
                if (!prev.has(tab.key)) return prev;
                const next = new Set(prev);
                next.delete(tab.key);
                return next;
              });
            }}
          >
            <Icon name="close" size={12} />
          </span>
        )}
      </button>
    );
  };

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
        <BrandMark size={20} />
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
              <Icon name={s.icon} size={16} />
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
          onDragOver={onStripDragOver}
          onDrop={onStripDrop}
          onDragLeave={onStripDragLeave}
          onKeyDown={onStripKeyDown}
          onWheel={(e) => {
            if (tabsRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) tabsRef.current.scrollLeft += e.deltaY;
          }}
        >
          {dropLine !== null && <span className="tab-drop-line" style={{ left: dropLine }} aria-hidden="true" />}
          {stripRuns(strip, tabGroups).map((run) => {
            if (!run.group) return run.tabs.map(renderTab);
            const g = run.group;
            const style = { ["--g-col" as string]: `var(--${g.color})` };
            if (g.collapsed) {
              return (
                <button
                  key={`grp-${g.id}`}
                  type="button"
                  className="tab-group-pill"
                  style={style}
                  data-group-id={g.id}
                  data-testid={`tab-group-${g.id}`}
                  title={`${g.name} · ${run.tabs.length} tabs — click to open`}
                  onClick={() => app.toggleTabGroupCollapsed(g.id)}
                >
                  <i className="tab-group-dot" aria-hidden="true" />
                  <span className="tab-group-name">{g.name}</span>
                  <span className="tab-group-count">{run.tabs.length}</span>
                </button>
              );
            }
            return (
              <div key={`grp-${g.id}`} className="tab-group" style={style} data-group-id={g.id} data-testid={`tab-group-${g.id}`}>
                <span className="tab-group-head">
                  <button
                    type="button"
                    className="tab-group-dot-btn"
                    title="Change group colour"
                    aria-label={`Change colour of ${g.name}`}
                    data-testid="tab-group-color"
                    onClick={(e) => {
                      e.stopPropagation();
                      app.cycleTabGroupColor(g.id);
                    }}
                  >
                    <i className="tab-group-dot" aria-hidden="true" />
                  </button>
                  {renamingGroup === g.id ? (
                    <input
                      className="tab-group-input"
                      autoFocus
                      defaultValue={g.name}
                      aria-label="Group name"
                      onFocus={(e) => e.currentTarget.select()}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={(e) => {
                        app.renameTabGroup(g.id, e.target.value);
                        setRenamingGroup(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                        if (e.key === "Escape") setRenamingGroup(null);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="tab-group-name-btn"
                      title="Rename group"
                      data-testid="tab-group-name"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRenamingGroup(g.id);
                      }}
                    >
                      {g.name}
                    </button>
                  )}
                </span>
                {run.tabs.map(renderTab)}
                <button
                  type="button"
                  className="tab-group-fold"
                  title={`Collapse ${g.name}`}
                  aria-label={`Collapse ${g.name}`}
                  data-testid="tab-group-collapse"
                  onClick={(e) => {
                    e.stopPropagation();
                    app.toggleTabGroupCollapsed(g.id);
                  }}
                >
                  <Icon name="chevronUp" size={12} />
                </button>
              </div>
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
            {selected.size >= 2 && (
              <button
                role="menuitem"
                className="tab-ctx-item"
                data-testid="ctx-group-tabs"
                onClick={() => {
                  app.groupTabs(Array.from(selected));
                  setSelected(new Set());
                  setCtxMenu(null);
                }}
              >
                <Icon name="layers" size={12} />
                <span>Group {selected.size} tabs</span>
              </button>
            )}
            {tabGroups.some((g) => g.keys.includes(ctxTab.key)) && (
              <button
                role="menuitem"
                className="tab-ctx-item"
                data-testid="ctx-ungroup-tab"
                onClick={() => {
                  app.ungroupTab(ctxTab.key);
                  setCtxMenu(null);
                }}
              >
                <Icon name="close" size={12} />
                <span>Remove from group</span>
              </button>
            )}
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
        <Button
          variant="secondary"
          size="sm"
          className="palette-btn"
          icon="search"
          onClick={() => app.setPaletteOpen(true)}
          title="Command palette (Ctrl+K)"
        >
          <kbd>Ctrl</kbd>
          <kbd>K</kbd>
        </Button>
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

export const TitleBar = memo(TitleBarImpl);
