// W81 — the folder index page: one folder opened as its own branch, a small
// database view in the Obsidian Bases spirit with a Things-style tree. The
// tree shows which note lives below which; the table shows every note as a
// row. Both read the same entries, index ids and real links.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "../styles/folder-index.css";
import { useApp } from "../state/store";
import { Icon } from "../lib/icons";
import { STATE_COLOR, STATE_LABEL, fmt, shortAgo, timeAgo, wordsIn } from "../lib/format";
import {
  buildFolderIndex,
  filterFolderEntries,
  inBranch,
  sortFolderEntries,
  type FolderNoteEntry,
  type FolderSortDir,
  type FolderSortKey,
  type FolderTreeEntry,
} from "../lib/folderIndex";
import { Button, EmptyState, Seg } from "../ui";
import { folderOf } from "../lib/format";

const VIEW_KEY = "aswattha.folder-index.view";

type ViewMode = "tree" | "table";

interface SortState {
  key: FolderSortKey;
  dir: FolderSortDir;
}

const COLUMNS: { key: FolderSortKey; label: string; numeric?: boolean }[] = [
  { key: "title", label: "Note" },
  { key: "index", label: "Index" },
  { key: "state", label: "Kind" },
  { key: "linksIn", label: "Links in", numeric: true },
  { key: "linksOut", label: "Links out", numeric: true },
  { key: "words", label: "Words", numeric: true },
  { key: "updated", label: "Updated" },
  { key: "concept", label: "Branch" },
];

function readViewPref(): ViewMode {
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    return raw === "table" ? "table" : "tree";
  } catch {
    return "tree";
  }
}

function stateLabel(entry: FolderNoteEntry): string {
  return STATE_LABEL[entry.state];
}

interface LinkPop {
  noteId: string;
  dir: "in" | "out";
  x: number;
  y: number;
}

export function FolderIndex({ folder, active }: { folder: string; active: boolean }) {
  const app = useApp();
  const [view, setViewState] = useState<ViewMode>(readViewPref);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortState>({ key: "title", dir: 1 });
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [words, setWords] = useState<Record<string, number>>({});
  const [pop, setPop] = useState<LinkPop | null>(null);
  const wordsRef = useRef(new Map<string, { ms: number; words: number }>());
  const popRef = useRef<HTMLDivElement | null>(null);

  const setView = useCallback((next: ViewMode) => {
    setViewState(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* storage is optional */
    }
  }, []);

  const index = useMemo(
    () =>
      buildFolderIndex({
        folder,
        notes: app.notes,
        folders: app.folders,
        graph: app.graph,
        concepts: app.concepts,
      }),
    [folder, app.notes, app.folders, app.graph, app.concepts],
  );

  // Word counts come from the note itself; read once per note version.
  useEffect(() => {
    let cancelled = false;
    const needed = index.entries.filter((e) => {
      const hit = wordsRef.current.get(e.id);
      return !hit || hit.ms < e.updatedMs;
    });
    if (!needed.length) {
      const known: Record<string, number> = {};
      for (const e of index.entries) {
        const hit = wordsRef.current.get(e.id);
        if (hit) known[e.id] = hit.words;
      }
      setWords((prev) => (Object.keys(known).length === Object.keys(prev).length ? prev : known));
      return;
    }
    void (async () => {
      const next: Record<string, number> = {};
      await Promise.all(
        needed.map(async (e) => {
          try {
            const read = await app.backend.readNote(e.id);
            const n = wordsIn(read.markdown);
            wordsRef.current.set(e.id, { ms: e.updatedMs, words: n });
            next[e.id] = n;
          } catch {
            /* the cell reads as a dash */
          }
        }),
      );
      if (!cancelled) setWords((prev) => ({ ...prev, ...next }));
    })();
    return () => {
      cancelled = true;
    };
  }, [index.entries, app.backend]);

  // Link popover: click outside or Escape closes it.
  useEffect(() => {
    if (!pop) return;
    const onDown = (ev: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(ev.target as Node)) setPop(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setPop(null);
    };
    const onBlur = () => setPop(null);
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [pop]);

  const notesById = useMemo(() => new Map(app.notes.map((n) => [n.id, n])), [app.notes]);

  const toggleNode = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const openLinks = useCallback((ev: React.MouseEvent, noteId: string, dir: "in" | "out") => {
    ev.stopPropagation();
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    setPop({ noteId, dir, x: Math.min(rect.left, window.innerWidth - 316), y: rect.bottom + 6 });
  }, []);

  const searchTokens = query.trim().length > 0;
  const matching = useMemo(
    () => filterFolderEntries(index.entries, query),
    [index.entries, query],
  );
  const tableRows = useMemo(
    () => sortFolderEntries(matching, sort.key, sort.dir, words),
    [matching, sort, words],
  );

  const toggleSort = (key: FolderSortKey) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  };

  const popTargets = useMemo(() => {
    if (!pop) return [] as FolderNoteEntry[];
    const entry = index.entries.find((e) => e.id === pop.noteId);
    if (!entry) return [];
    const ids = pop.dir === "in" ? entry.inIds : entry.outIds;
    const rows: FolderNoteEntry[] = [];
    for (const id of ids) {
      const inside = index.entries.find((e) => e.id === id);
      if (inside) {
        rows.push(inside);
        continue;
      }
      const n = notesById.get(id);
      if (!n) continue;
      const folderPath = folderOf(n.path);
      rows.push({
        id: n.id,
        title: n.title,
        path: n.path,
        branch: folderPath,
        indexId: "",
        state: "permanent",
        linksIn: 0,
        linksOut: 0,
        inIds: [],
        outIds: [],
        updatedMs: n.updated_ms,
        tags: n.tags,
        concept: null,
      });
    }
    return rows.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  }, [pop, index.entries, notesById]);

  const whereLabel = (branch: string) => {
    if (branch === index.folder) return "here";
    if (!inBranch(branch, index.folder)) return "elsewhere";
    return branch.slice(index.folder ? index.folder.length + 1 : 0);
  };

  const renderNoteRow = (entry: FolderNoteEntry, opts: { childCount: number; open: boolean; key: string }) => {
    const hasLinks = entry.linksIn + entry.linksOut > 0;
    const linksInner = (
      <>
        <b>{entry.linksIn}</b> in · <b>{entry.linksOut}</b> out
      </>
    );
    return (
      <div className="fi-row fi-row-note">
        {opts.childCount > 0 ? (
          <button
            type="button"
            className="fi-tw"
            aria-label={opts.open ? "Collapse linked notes" : "Expand linked notes"}
            aria-expanded={opts.open}
            onClick={(ev) => {
              ev.stopPropagation();
              toggleNode(opts.key);
            }}
          >
            <Icon name="chevronRight" size={12} className="chev" />
          </button>
        ) : (
          <span className="fi-tw leaf" aria-hidden="true" />
        )}
        <button
          type="button"
          className="fi-note-title"
          data-testid="fi-note"
          title={entry.path}
          onClick={() => app.openNote(entry.id)}
        >
          <span className="fi-dot" style={{ ["--c" as string]: STATE_COLOR[entry.state] }} aria-hidden="true" />
          <span className="fi-note-text">{entry.title}</span>
        </button>
        <span className="fi-idx" title="Index id">
          {entry.indexId}
        </span>
        {hasLinks ? (
          <button
            type="button"
            className="fi-links"
            data-testid="fi-links"
            title={`${entry.linksIn} links in · ${entry.linksOut} links out`}
            onClick={(ev) => openLinks(ev, entry.id, "out")}
          >
            {linksInner}
          </button>
        ) : (
          <span className="fi-links none">—</span>
        )}
        <span className="fi-concept-cell">
          {entry.concept ? (
            <button
              type="button"
              className="fi-concept"
              data-testid="fi-concept"
              title={`Branch: ${entry.concept.name}`}
              onClick={() => app.openConcept(entry.concept!.id, entry.concept!.name)}
            >
              <i style={{ ["--c" as string]: `var(--${entry.concept.color}, var(--accent))` }} aria-hidden="true" />
              <span>{entry.concept.name}</span>
            </button>
          ) : (
            <span className="fi-none">—</span>
          )}
        </span>
      </div>
    );
  };

  const renderTreeEntry = (node: FolderTreeEntry): ReactNode => {
    if (node.kind === "branch") {
      const open = !collapsed.has(node.key);
      const kids = node.children;
      return (
        <div
          key={node.key}
          className="fi-item fi-item-branch"
          data-branch={node.path}
          role="treeitem"
          aria-level={node.depth + 1}
          aria-expanded={kids.length ? open : undefined}
        >
          <div className="fi-row fi-row-branch">
            {kids.length ? (
              <button
                type="button"
                className="fi-tw"
                aria-label={open ? `Collapse ${node.name}` : `Expand ${node.name}`}
                aria-expanded={open}
                onClick={() => toggleNode(node.key)}
              >
                <Icon name="chevronRight" size={12} className="chev" />
              </button>
            ) : (
              <span className="fi-tw leaf" aria-hidden="true" />
            )}
            <button
              type="button"
              className="fi-branch-name"
              data-testid="fi-branch"
              onClick={() => app.openFolder(node.path)}
            >
              <Icon name="folderOpen" size={16} />
              <span>{node.name}</span>
            </button>
            <span className="fi-branch-meta">
              {node.counts.notes} {node.counts.notes === 1 ? "note" : "notes"}
              {node.counts.branches > 0
                ? ` · ${node.counts.branches} ${node.counts.branches === 1 ? "sub-branch" : "sub-branches"}`
                : ""}
            </span>
          </div>
          {kids.length > 0 && open && (
            <div className="fi-kids" role="group">
              {kids.map((k) => renderTreeEntry(k))}
            </div>
          )}
        </div>
      );
    }
    const entry = node.entry;
    const open = !collapsed.has(node.key);
    return (
      <div
        key={node.key}
        className="fi-item fi-item-note"
        data-note-id={entry.id}
        role="treeitem"
        aria-level={node.depth + 1}
        aria-expanded={node.children.length ? open : undefined}
      >
        {renderNoteRow(entry, { childCount: node.children.length, open, key: node.key })}
        {node.children.length > 0 && open && (
          <div className="fi-kids" role="group">
            {node.children.map((k) => renderTreeEntry(k))}
          </div>
        )}
      </div>
    );
  };

  const counts = index.counts;
  const creating = async () => {
    const created = await app.newNote({ folder: index.folder || null });
    if (created) app.openNote(created.id, created.title);
  };

  const nothingHere = index.entries.length === 0 && index.tree.length === 0;

  return (
    <div
      className="folder-index"
      data-testid="folder-index"
      data-folder={index.folder}
      data-view={view}
      data-active={active ? "1" : "0"}
    >
      <header className="fi-head">
        <div className="fi-head-main">
          <div className="t-eyebrow fi-eyebrow">
            <Icon name="folderOpen" size={16} />
            Branch · folder index
          </div>
          <h1 data-testid="fi-title">{index.name}</h1>
          <p className="fi-path">
            <code>{index.pathLabel}</code>
          </p>
        </div>
        <div className="fi-actions">
          <Seg
            ariaLabel="Folder index view"
            value={view}
            onChange={(v) => setView(v as ViewMode)}
            options={[
              { value: "tree", label: "Tree", icon: "branch", testId: "fi-tab-tree" },
              { value: "table", label: "Table", icon: "grid", testId: "fi-tab-table" },
            ]}
          />
        </div>
      </header>

      <div className="fi-stats" data-testid="fi-stats">
        <div className="fi-stat">
          <b data-testid="fi-count-notes">{fmt(counts.notes)}</b>
          <span>notes</span>
        </div>
        <div className="fi-stat">
          <b>{fmt(counts.linksInside)}</b>
          <span>links inside</span>
        </div>
        <div className="fi-stat">
          <b>{fmt(counts.linksOut)}</b>
          <span>links out</span>
        </div>
        <div className="fi-stat">
          <b>{fmt(counts.branches)}</b>
          <span>sub-branches</span>
        </div>
        <div className="fi-stat">
          <b className="fi-stat-time">{counts.updatedMs ? timeAgo(counts.updatedMs) : "—"}</b>
          <span>last edited</span>
        </div>
      </div>

      {nothingHere ? (
        <EmptyState
          icon="folderOpen"
          title="This branch is empty"
          line="Nothing sits in this folder yet. Write the first stream and it will appear here with its index id."
          action={
            <Button variant="primary" icon="plus" onClick={() => void creating()} data-testid="fi-new-note">
              New stream here
            </Button>
          }
        />
      ) : (
        <>
          <div className="fi-toolbar">
            <div className="lib-search fi-search">
              <Icon name="search" size={16} />
              <input
                type="text"
                placeholder="Filter notes by title, index, kind, branch…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                data-testid="fi-filter"
                spellCheck={false}
                autoComplete="off"
              />
              {query && (
                <button type="button" className="icon-btn sm" onClick={() => setQuery("")} aria-label="Clear filter">
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
            <span className="fi-result-count" data-testid="fi-result-count">
              {searchTokens
                ? `${matching.length} of ${index.entries.length} notes`
                : `${index.entries.length} ${index.entries.length === 1 ? "note" : "notes"}`}
            </span>
          </div>

          {view === "tree" ? (
            searchTokens ? (
              matching.length === 0 ? (
                <div className="fi-empty-line">Nothing in this branch matches “{query.trim()}”.</div>
              ) : (
                <div className="fi-flat" data-testid="folder-index-tree" role="tree">
                  {matching.map((e) => (
                    <div key={e.id} className="fi-item fi-item-note" data-note-id={e.id} role="treeitem" aria-level={1}>
                      {renderNoteRow(e, { childCount: 0, open: false, key: `note:${e.id}` })}
                    </div>
                  ))}
                </div>
              )
            ) : (
              <div className="fi-tree" data-testid="folder-index-tree" role="tree" aria-label={`${index.name} — notes in this branch`}>
                {index.tree.map((node) => renderTreeEntry(node))}
              </div>
            )
          ) : (
            <div className="fi-table-wrap">
              <table className="fi-table" data-testid="folder-index-table">
                <thead>
                  <tr>
                    {COLUMNS.map((col) => {
                      const on = sort.key === col.key;
                      return (
                        <th
                          key={col.key}
                          aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
                          className={col.numeric ? "num" : undefined}
                        >
                          <button
                            type="button"
                            className={`fi-th ${on ? "on" : ""}`}
                            data-sort={col.key}
                            onClick={() => toggleSort(col.key)}
                            title={`Sort by ${col.label.toLowerCase()}`}
                          >
                            <span>{col.label}</span>
                            <Icon name={on ? (sort.dir === 1 ? "chevronUp" : "chevronDown") : "chevronDown"} size={12} className="fi-sort-ico" />
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {tableRows.map((e) => {
                    const w = words[e.id];
                    return (
                      <tr key={e.id} data-note-id={e.id}>
                        <td className="fi-td-note">
                          <button
                            type="button"
                            className="fi-note-link"
                            data-testid="fi-table-note"
                            title={e.path}
                            onClick={() => app.openNote(e.id)}
                          >
                            <span className="fi-dot" style={{ ["--c" as string]: STATE_COLOR[e.state] }} aria-hidden="true" />
                            <span>{e.title}</span>
                          </button>
                        </td>
                        <td className="fi-td-idx">
                          <span className="fi-idx">{e.indexId}</span>
                        </td>
                        <td className="fi-td-kind">
                          <span className="fi-kind">
                            <i style={{ ["--c" as string]: STATE_COLOR[e.state] }} aria-hidden="true" />
                            {stateLabel(e)}
                          </span>
                        </td>
                        <td className="num">
                          {e.linksIn > 0 ? (
                            <button
                              type="button"
                              className="fi-num-link"
                              title={`${e.linksIn} links in`}
                              onClick={(ev) => openLinks(ev, e.id, "in")}
                            >
                              {fmt(e.linksIn)}
                            </button>
                          ) : (
                            <span className="fi-num none">0</span>
                          )}
                        </td>
                        <td className="num">
                          {e.linksOut > 0 ? (
                            <button
                              type="button"
                              className="fi-num-link"
                              title={`${e.linksOut} links out`}
                              onClick={(ev) => openLinks(ev, e.id, "out")}
                            >
                              {fmt(e.linksOut)}
                            </button>
                          ) : (
                            <span className="fi-num none">0</span>
                          )}
                        </td>
                        <td className="num">
                          <span className="fi-num">{w === undefined ? "—" : fmt(w)}</span>
                        </td>
                        <td className="fi-td-updated">
                          <span title={new Date(e.updatedMs).toLocaleString("en-GB")}>{shortAgo(e.updatedMs)}</span>
                        </td>
                        <td className="fi-td-concept">
                          {e.concept ? (
                            <button
                              type="button"
                              className="fi-concept"
                              title={`Branch: ${e.concept.name}`}
                              onClick={() => app.openConcept(e.concept!.id, e.concept!.name)}
                            >
                              <i style={{ ["--c" as string]: `var(--${e.concept.color}, var(--accent))` }} aria-hidden="true" />
                              <span>{e.concept.name}</span>
                            </button>
                          ) : (
                            <span className="fi-none">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {tableRows.length === 0 && (
                <div className="fi-empty-line">Nothing in this branch matches “{query.trim()}”.</div>
              )}
            </div>
          )}
        </>
      )}

      {pop &&
        createPortal(
          <div
            className="fi-pop"
            data-testid="fi-links-pop"
            role="dialog"
            aria-label={pop.dir === "in" ? "Links in" : "Links out"}
            ref={popRef}
            style={{ left: Math.max(8, pop.x), top: pop.y }}
          >
            <div className="fi-pop-head">
              <span>{pop.dir === "in" ? "Links in" : "Links out"}</span>
              <b>{popTargets.length}</b>
            </div>
            {popTargets.length === 0 ? (
              <div className="fi-pop-empty">No links yet.</div>
            ) : (
              popTargets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="fi-pop-row"
                  data-testid="fi-pop-link"
                  onClick={() => {
                    setPop(null);
                    app.openNote(t.id);
                  }}
                >
                  <span className="fi-dot" style={{ ["--c" as string]: STATE_COLOR[t.state] }} aria-hidden="true" />
                  <span className="fi-pop-title">{t.title}</span>
                  <span className="fi-pop-where">{whereLabel(t.branch)}</span>
                </button>
              ))
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
