import { BrandMark, Icon, type IconName } from "../lib/icons";
import { useApp, type TabKind } from "../state/store";

const TAB_ICON: Record<TabKind, IconName> = {
  home: "home",
  explore: "explore",
  think: "think",
  note: "note",
};

export function TitleBar() {
  const app = useApp();
  const { tabs, activeKey, theme, backend } = app;

  const selectTab = (key: string) => {
    const tab = tabs.find((t) => t.key === key);
    if (!tab) return;
    if (tab.kind === "note" && tab.noteId) app.openNote(tab.noteId);
    else if (tab.kind === "home" || tab.kind === "explore" || tab.kind === "think") app.openSurface(tab.kind);
  };

  return (
    <header className="titlebar" data-tauri-drag-region>
      <button className="icon-btn" onClick={app.toggleSidebar} title="Toggle sidebar (Ctrl+\)" aria-label="Toggle sidebar">
        <Icon name="sidebar" />
      </button>
      <div className="brand" data-tauri-drag-region>
        <BrandMark size={22} />
        <span className="brand-name" data-tauri-drag-region>
          Aswattha
        </span>
      </div>
      <nav className="tabs" aria-label="Open tabs">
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
      <div className="tb-right">
        <button
          className="sync-pill"
          data-state="local"
          title="Local vault — encrypted P2P and GitHub sync land in W6"
          onClick={() => app.toast("Local vault only — sync lands in W6")}
        >
          <span className="dot" />
          <span>local</span>
        </button>
        <button className="palette-btn" onClick={() => app.setPaletteOpen(true)} title="Command palette (Ctrl+K)">
          <Icon name="search" size={12} />
          <kbd>Ctrl</kbd>
          <kbd>K</kbd>
        </button>
        <button className="icon-btn" onClick={app.toggleTheme} title={theme === "night" ? "Switch to day" : "Switch to night"} aria-label="Toggle day or night">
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
