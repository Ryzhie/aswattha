import { useMemo } from "react";
import { Icon } from "../lib/icons";
import { folderOf, fmt } from "../lib/format";
import { useApp, type Tab } from "../state/store";

const PAGE_KIND: Record<string, string> = {
  home: "Today",
  explore: "Canopy",
  library: "Library",
  lexicon: "Lexicon",
  voice: "How it reads",
  board: "Board",
  think: "Think",
  practice: "Practice",
  wizard: "Flow",
  settings: "Settings",
  source: "Source",
  concept: "Concept",
  folder: "Folder",
  note: "Stream",
};

// The right dock on a page that is not a note: the same slot, the same close
// control, showing what this page is and the numbers behind it.
export function PageRail({ tab, onClose }: { tab: Tab; onClose: () => void }) {
  const app = useApp();
  const notes = app.notes;
  const stats = useMemo(() => {
    const regions = new Set(notes.map((n) => folderOf(n.path).split("/")[0] || "notes")).size;
    const links = (app.graph?.edges ?? []).reduce((sum, e) => sum + (e.count || 1), 0);
    return { streams: notes.length, links, regions };
  }, [notes, app.graph]);

  const folderCount = useMemo(() => {
    if (tab.kind !== "folder") return 0;
    const root = (tab.folderPath ?? "").replace(/^\/+|\/+$/g, "");
    if (!root) return notes.length;
    return notes.filter((n) => folderOf(n.path) === root || folderOf(n.path).startsWith(`${root}/`)).length;
  }, [notes, tab.kind, tab.folderPath]);

  const concept = tab.kind === "concept" ? (app.concepts ?? []).find((c) => c.id === tab.conceptId) ?? null : null;

  return (
    <aside className="note-rail page-rail" aria-label="This page" data-testid="page-rail">
      <div className="rail-tabs page-rail-tabs">
        <span className="page-rail-eyebrow">This page</span>
        <button className="ui-icon-btn ui-icon-btn-sm rail-close" onClick={onClose} aria-label="Close side panel" title="Close side panel (Ctrl+.)">
          <Icon name="close" size={12} />
        </button>
      </div>
      <div className="rail-body">
        <div className="rail-section page-rail-head">
          <span className="page-rail-kind">{PAGE_KIND[tab.kind] ?? "Page"}</span>
          <h3 className="page-rail-name">{tab.title}</h3>
        </div>

        {tab.kind === "home" && app.home && (
          <div className="rail-section">
            <h4>This week</h4>
            <div className="rail-counts">
              <div className="rail-count">
                <b>{fmt(app.home.written_this_week)}</b>
                <span>written</span>
              </div>
              <div className="rail-count">
                <b>{fmt(app.home.thoughts_kept)}</b>
                <span>thoughts kept</span>
              </div>
              <div className="rail-count">
                <b>{fmt(app.home.versions_this_week)}</b>
                <span>versions</span>
              </div>
              <div className="rail-count">
                <b>{fmt(app.home.streak_days)}</b>
                <span>day streak</span>
              </div>
            </div>
          </div>
        )}

        {tab.kind === "folder" && (
          <div className="rail-section">
            <h4>In this folder</h4>
            <div className="rail-counts">
              <div className="rail-count">
                <b>{fmt(folderCount)}</b>
                <span>streams</span>
              </div>
            </div>
          </div>
        )}

        {tab.kind === "concept" && concept && (
          <div className="rail-section">
            <h4>Concept</h4>
            {concept.summary && <p className="page-rail-summary">{concept.summary}</p>}
            <div className="rail-counts">
              <div className="rail-count">
                <b>{fmt(concept.members.length)}</b>
                <span>streams</span>
              </div>
            </div>
          </div>
        )}

        {tab.kind === "settings" && (
          <div className="rail-section">
            <h4>Appearance</h4>
            <div className="rail-counts">
              <div className="rail-count">
                <b>{app.theme === "night" ? "Night" : "Day"}</b>
                <span>theme</span>
              </div>
              <div className="rail-count">
                <b>{Math.round(app.zoom * 100)}%</b>
                <span>zoom</span>
              </div>
            </div>
          </div>
        )}

        <div className="rail-section">
          <h4>Vault</h4>
          <div className="rail-counts">
            <div className="rail-count">
              <b>{fmt(stats.streams)}</b>
              <span>streams</span>
            </div>
            <div className="rail-count">
              <b>{fmt(stats.links)}</b>
              <span>links</span>
            </div>
            <div className="rail-count">
              <b>{fmt(stats.regions)}</b>
              <span>{stats.regions === 1 ? "region" : "regions"}</span>
            </div>
            <div className="rail-count">
              <b>{fmt(app.boards.length)}</b>
              <span>{app.boards.length === 1 ? "board" : "boards"}</span>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
