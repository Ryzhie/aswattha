import { useEffect, useState, type ReactNode } from "react";
import { folderOf, fmt, readingMinutes, shortAgo, STATE_COLOR, noteState, timeAgo } from "../lib/format";
import { Icon } from "../lib/icons";
import { boardStatusText, useBoardStatus } from "../canvas/boardStatus";
import { useApp } from "../state/store";
import { useW12 } from "../sync/SyncProvider";

function useTicker(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

export function StatusBar() {
  const app = useApp();
  const w12 = useW12();
  const { activeTab, notes, graph, home, thoughts, noteStatus, indexedAt, backend, vault } = app;
  const boardStatus = useBoardStatus();
  const sync = w12.sync;
  const now = useTicker(15000);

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
      onClick={() => w12.openSettings("sync")}
      title={sync?.github.connected ? `GitHub · ${sync.github.repo} · ${sync.github.branch}` : "GitHub bridge — connect in Settings → Sync & devices"}
    >
      <Icon name="branch" size={11} />
      {sync?.github.connected ? sync.github.branch : "main"}
    </button>
  );
  const indexedItem = (
    <span className="sitem sink" title={vault?.index_path ?? ""}>
      <Icon name="clock" size={11} />
      indexed {shortAgo(indexedAt, now)}
    </span>
  );

  if (activeTab.kind === "home") {
    left = (
      <span className="sitem">
        Home <span className="sink">·</span> {fmt(notes.length)} notes <span className="sink">·</span> {regions} {regions === 1 ? "region" : "regions"}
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
        Explore <span className="sink">·</span> {fmt(nodes)} nodes <span className="sink">·</span> {fmt(edges)} edges
      </span>
    );
    right = (
      <>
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
  } else if (activeTab.kind === "history") {
    const note = notes.find((n) => n.id === activeTab.noteId);
    const versions = noteStatus && noteStatus.noteId === activeTab.noteId ? noteStatus.versions : null;
    left = (
      <span className="sitem">
        History <span className="sink">·</span> {note ? note.title : "note"}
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
        Settings <span className="sink">·</span> {vault?.name ?? "vault"}
      </span>
    );
    right = (
      <>
        {syncItem}
        {branchItem}
        {indexedItem}
      </>
    );
  } else if (activeTab.kind === "cultivate") {
    left = (
      <span className="sitem">
        Cultivate <span className="sink">·</span> five moves <span className="sink">·</span> proposal → verdict → record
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
  } else if (activeTab.kind === "reader") {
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
    const folder = note ? folderOf(note.path) || "notes" : "note";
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
        <button className="sitem" onClick={() => app.toggleRail("note")} title="Open “This note”">
          <Icon name="backlinks" size={11} />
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
          <Icon name="save" size={11} />
          {saved}
        </span>
        {syncItem}
        {branchItem}
      </>
    );
  }

  return (
    <footer className="statusbar">
      <div className="sgroup">{left}</div>
      <div className="sgroup">{right}</div>
    </footer>
  );
}
