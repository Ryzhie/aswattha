import { useEffect, useRef, useState, type ReactNode, memo } from "react";
import { folderOf, fmt, readingMinutes, shortAgo, STATE_COLOR, noteState, timeAgo } from "../lib/format";
import { Icon } from "../lib/icons";
import { boardStatusText, useBoardStatus } from "../canvas/boardStatus";
import { useApp } from "../state/store";
import { useW12 } from "../sync/SyncProvider";
import { UpdateNotice } from "./UpdateDialog";
import { MODULE_BY_ID } from "../modules/registry";

function useTicker(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

/** 5×5 activity dot matrix (framework §16.1): lights on edit / save / sync and
 *  fades after 900 ms. The lit set is deterministic: (i·7+3) mod 25 < level. */
function GlyphMatrix({ syncState }: { syncState: string }) {
  const [level, setLevel] = useState(0);
  const clearTimer = useRef(0);
  const pulse = (n: number) => {
    setLevel(n);
    if (clearTimer.current) window.clearTimeout(clearTimer.current);
    clearTimer.current = window.setTimeout(() => {
      clearTimer.current = 0;
      setLevel(0);
    }, 900);
  };
  const pulseRef = useRef(pulse);
  pulseRef.current = pulse;
  const prevSync = useRef(syncState);
  useEffect(() => {
    const onNote = () => pulseRef.current(7);
    const onVersion = () => pulseRef.current(12);
    const onSync = () => pulseRef.current(9);
    window.addEventListener("aswattha:note-changed", onNote);
    window.addEventListener("aswattha:version-saved", onVersion);
    window.addEventListener("aswattha:sync-pulse", onSync);
    return () => {
      window.removeEventListener("aswattha:note-changed", onNote);
      window.removeEventListener("aswattha:version-saved", onVersion);
      window.removeEventListener("aswattha:sync-pulse", onSync);
    };
  }, []);
  useEffect(() => {
    if (syncState === prevSync.current) return;
    prevSync.current = syncState;
    if (syncState === "syncing") pulseRef.current(16);
    else if (syncState === "synced") pulseRef.current(9);
  }, [syncState]);
  useEffect(
    () => () => {
      if (clearTimer.current) window.clearTimeout(clearTimer.current);
    },
    [],
  );
  return (
    <span className="dmatrix-wrap" title="Activity · edits, saves and sync rounds" aria-hidden="true">
      <span className="dmatrix" data-level={level}>
        {Array.from({ length: 25 }, (_, i) => (
          <i key={i} className={(i * 7 + 3) % 25 < level ? "on" : ""} />
        ))}
      </span>
    </span>
  );
}

function StatusBarImpl() {
  const app = useApp();
  const w12 = useW12();
  const { focusedTab: activeTab, notes, graph, home, thoughts, noteStatus, indexedAt, backend, vault } = app;
  const boardStatus = useBoardStatus();
  const sync = w12.sync;
  const now = useTicker(15000);
  const [stats, setStats] = useState<{ fps: number; mode: string; renderer: string } | null>(null);

  useEffect(() => {
    const onStats = (e: Event) => {
      const d = (e as CustomEvent<{ fps: number; mode: string; renderer: string }>).detail;
      if (d) setStats(d);
    };
    window.addEventListener("aswattha:graph-stats", onStats);
    return () => window.removeEventListener("aswattha:graph-stats", onStats);
  }, []);

  const nodes = graph?.nodes.length ?? 0;
  const edges = graph?.edges.length ?? 0;
  const regions = home ? new Set(graph?.nodes.map((n) => folderOf(n.path).split("/")[0] || "notes") ?? []).size : 0;

  let left: ReactNode;
  let right: ReactNode;

  const syncLabel = !sync
    ? "local"
    : sync.state === "synced"
      ? "synced"
      : sync.state === "syncing"
        ? "syncing"
        : sync.state === "error"
          ? "error"
          : sync.configured
            ? "offline"
            : "local";
  const syncItem = (
    <button className="sitem" onClick={() => w12.openSettings("sync")} title="Sync status — open Settings → Sync & devices">
      <span className="sdot" data-state={syncLabel === "local" ? "local" : (sync?.state ?? "offline")} />
      {syncLabel}
      {backend.kind === "demo" ? <span className="sink">· demo</span> : null}
    </button>
  );
  const branchItem = (
    <button
      className="sitem"
      onClick={() => w12.openSettings("github")}
      title={sync?.github.connected ? `GitHub · ${sync.github.repo} · ${sync.github.branch}` : "GitHub bridge — connect in Settings → GitHub"}
    >
      <Icon name="branch" size={12} />
      {sync?.github.connected ? sync.github.branch : "main"}
    </button>
  );
  const indexedItem = (
    <button className="sitem sink" onClick={() => w12.openSettings("vault")} title={vault?.index_path ?? "Vault index"}>
      <Icon name="clock" size={12} />
      indexed {shortAgo(indexedAt, now)}
    </button>
  );

  // A note tab shows the status of the mode it is in (Stream · History · Cultivate · Read).
  const view = activeTab.kind === "note" && activeTab.noteId ? (app.noteModes[activeTab.noteId] ?? "stream") : activeTab.kind;

  if (activeTab.kind === "home") {
    left = (
      <span className="sitem">
        Home <span className="sink">·</span> {fmt(notes.length)} streams <span className="sink">·</span> {regions} {regions === 1 ? "region" : "regions"}
      </span>
    );
    right = (
      <>
        {syncItem}
        {branchItem}
        {indexedItem}
      </>
    );
  } else if (activeTab.kind === "explore") {
    left = (
      <span className="sitem">
        Explore <span className="sink">·</span> Canopy <span className="sink">·</span> {fmt(nodes)} nodes <span className="sink">·</span> {fmt(edges)} bonds
      </span>
    );
    right = (
      <>
        {stats && (
          <span className="sitem" title="Live renderer readout">
            {stats.fps} fps <span className="sink">·</span> {stats.mode === "3d" ? "3D" : "2D"}
          </span>
        )}
        {syncItem}
        {branchItem}
        {indexedItem}
      </>
    );
  } else if (activeTab.kind === "board") {
    left = <span className="sitem">{boardStatusText(boardStatus)}</span>;
    right = (
      <>
        {syncItem}
        {branchItem}
      </>
    );
  } else if (view === "history") {
    const note = notes.find((n) => n.id === activeTab.noteId);
    const versions = noteStatus && noteStatus.noteId === activeTab.noteId ? noteStatus.versions : null;
    left = (
      <span className="sitem">
        History <span className="sink">·</span> {note ? note.title : "stream"}
        {versions !== null && (
          <>
            {" "}<span className="sink">·</span> {fmt(versions)} versions
          </>
        )}
      </span>
    );
    right = (
      <>
        {syncItem}
        {branchItem}
        {indexedItem}
      </>
    );
  } else if (activeTab.kind === "think") {
    left = (
      <span className="sitem">
        Think <span className="sink">·</span> private <span className="sink">·</span> not in the graph
      </span>
    );
    right = (
      <>
        <span className="sitem">{fmt(thoughts.length)} thoughts kept</span>
        {syncItem}
        {branchItem}
      </>
    );
  } else if (activeTab.kind === "settings") {
    left = (
      <span className="sitem">
        Settings <span className="sink">·</span> glance <span className="sink">·</span> vault <span className="sink">·</span> modules{" "}
        <span className="sink">·</span> github{" "}
        <span className="sink">·</span> sync <span className="sink">·</span> keys <span className="sink">·</span> appearance{" "}
        <span className="sink">·</span> editor <span className="sink">·</span> publish <span className="sink">·</span> about{" "}
        <span className="sink">·</span> advanced
      </span>
    );
    right = (
      <>
        {syncItem}
        {branchItem}
        {indexedItem}
      </>
    );
  } else if (view === "cultivate") {
    left = (
      <span className="sitem">
        Develop <span className="sink">·</span> five moves <span className="sink">·</span> proposal → verdict → record
      </span>
    );
    right = (
      <>
        {syncItem}
        {indexedItem}
      </>
    );
  } else if (activeTab.kind === "practice") {
    left = (
      <span className="sitem">
        Practice <span className="sink">·</span> local <span className="sink">·</span> no AI required
      </span>
    );
    right = (
      <>
        <span className="sitem">claims · wagers · highlights · recall · collisions</span>
        {syncItem}
      </>
    );
  } else if (activeTab.kind === "input" || activeTab.kind === "life" || activeTab.kind === "internet") {
    const mod = MODULE_BY_ID[activeTab.kind];
    left = (
      <span className="sitem">
        {mod.name} <span className="sink">·</span> module
      </span>
    );
    right = (
      <>
        <span className="sitem">{mod.ready ? "works today" : "not built yet"}</span>
        {syncItem}
      </>
    );
  } else if (activeTab.kind === "wizard") {
    left = (
      <span className="sitem">
        Flow wizard <span className="sink">·</span> nothing written until the end
      </span>
    );
    right = (
      <>
        <span className="sitem">drafts resumable</span>
        {syncItem}
      </>
    );
  } else if (view === "reader") {
    left = (
      <span className="sitem">
        Reader <span className="sink">·</span> read-only <span className="sink">·</span> resume kept locally
      </span>
    );
    right = (
      <>
        {syncItem}
        {branchItem}
        {indexedItem}
      </>
    );
  } else {
    const note = notes.find((n) => n.id === activeTab.noteId);
    const state = noteStatus && noteStatus.noteId === activeTab.noteId ? noteStatus : null;
    const backlinks = state?.backlinks ?? 0;
    const words = state?.words ?? 0;
    const folder = note ? folderOf(note.path) || "notes" : "stream";
    const saved = state
      ? state.failed
        ? "not saved — retrying"
        : state.saving || state.dirty
          ? "saving…"
          : `saved ${shortAgo(state.savedAt, now)}`
      : note
        ? `updated ${timeAgo(note.updated_ms, now)}`
        : "";
    left = (
      <>
        <button className="sitem" onClick={() => app.toggleRail("note")} title="Open “This stream”">
          <Icon name="backlinks" size={12} />
          {backlinks} {backlinks === 1 ? "backlink" : "backlinks"} <span className="sink">·</span> {folder}
        </button>
        {note && (
          <span className="sitem sink">
            <span style={{ width: 5, height: 5, borderRadius: "50%", background: STATE_COLOR[noteState(note)], display: "inline-block" }} />
            {noteState(note)}
          </span>
        )}
      </>
    );
    right = (
      <>
        <span className="sitem">
          {fmt(words)} words <span className="sink">·</span> {readingMinutes(words)} min
        </span>
        <span
          className={`sitem ${state?.failed ? "sfail" : ""}`}
          title={state?.failed ? "The write to disk failed — retrying automatically; your text is still here" : state?.dirty || state?.saving ? "Saving to the vault…" : "Saved to Markdown + Loro"}
        >
          <i
            className="sb-savedot"
            data-state={state?.failed ? "failed" : state?.dirty || state?.saving ? "saving" : "saved"}
            aria-hidden="true"
          />
          <Icon name="save" size={12} />
          {saved}
        </span>
        {syncItem}
        {branchItem}
      </>
    );
  }

  // The side panel's toggle lives here on every page, not only on a note.
  const panelToggle = (
    <button
      type="button"
      className="sitem sitem-rail"
      aria-pressed={app.rail.open}
      onClick={() => app.toggleRail(app.rail.tab)}
      title="Toggle side panel (Ctrl+.)"
      data-testid="statusbar-rail-toggle"
    >
      <Icon name="rail" size={12} />
      Panel
    </button>
  );

  return (
    <footer className="statusbar">
      <div className="sgroup">{left}</div>
      <div className="sgroup">
        <GlyphMatrix syncState={syncLabel} />
        <UpdateNotice status={w12.update} onOpen={w12.openUpdateDialog} />
        {right}
        {panelToggle}
      </div>
    </footer>
  );
}

export const StatusBar = memo(StatusBarImpl);
