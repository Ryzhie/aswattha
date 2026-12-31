import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type DragEvent as ReactDragEvent } from "react";
import {
  buildTree,
  clockTime,
  dayLabel,
  escapeHtml,
  fmt,
  folderOf,
  noteState,
  STATE_COLOR,
  type FolderNode,
} from "../lib/format";
import { Icon } from "../lib/icons";
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, useApp } from "../state/store";
import type { SearchHit } from "../lib/types";
import { blockBody, blockKind, type BlockKind } from "../editor/sigils";
import { stripMarks } from "../editor/marks";
import type { BlockTreeNode, BlockTreeView } from "../editor/types";
import { VaultPulse } from "./VaultPulse";
import { TagsPanel } from "./TagsPanel";

function highlight(text: string, query: string): string {
  const safe = escapeHtml(text);
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!tokens.length) return safe;
  const re = new RegExp(`(${tokens.join("|")})`, "gi");
  return safe.replace(re, "<mark>$1</mark>");
}

interface OutlineRow {
  id: string;
  depth: number;
  kind: BlockKind;
  text: string;
  hasKids: boolean;
  folded: boolean;
}

function visibleOutline(tree: BlockTreeView): OutlineRow[] {
  const out: OutlineRow[] = [];
  const walk = (nodes: BlockTreeNode[], depth: number) => {
    for (const n of nodes) {
      const b = n.block;
      const kind = blockKind(b);
      const text = stripMarks(blockBody(b)).replace(/\s+/g, " ").trim();
      out.push({ id: b.id, depth, kind, text: text || "(empty)", hasKids: n.children.length > 0, folded: !!n.folded });
      if (!n.folded) walk(n.children, depth + 1);
    }
  };
  walk(tree.roots, 0);
  return out;
}

interface TreeFolderProps {
  node: FolderNode;
  depth: number;
  collapsed: Set<string>;
  toggle: (path: string) => void;
  activeNoteId: string | null;
  onOpen: (id: string) => void;
  onPath: Set<string>;
  tabbableKey: string | null;
  dragNote: string | null;
  dropFolder: string | null;
  onNoteDragStart: (e: ReactDragEvent, id: string) => void;
  onNoteDragEnd: () => void;
  onFolderDragOver: (e: ReactDragEvent, path: string) => void;
  onFolderDragLeave: (path: string) => void;
  onFolderDrop: (e: ReactDragEvent, path: string) => void;
}

function TreeFolder({
  node,
  depth,
  collapsed,
  toggle,
  activeNoteId,
  onOpen,
  onPath,
  tabbableKey,
  dragNote,
  dropFolder,
  onNoteDragStart,
  onNoteDragEnd,
  onFolderDragOver,
  onFolderDragLeave,
  onFolderDrop,
}: TreeFolderProps) {
  const open = !collapsed.has(node.path);
  const fkey = `folder:${node.path}`;
  const pathActive = onPath.has(node.path);
  return (
    <div className="tree-group">
      <button
        className={`folder-row ${open ? "open" : ""} ${pathActive ? "on-path" : ""} ${dropFolder === node.path ? "drop-target" : ""}`}
        data-row={fkey}
        data-folder={node.path}
        tabIndex={tabbableKey === fkey ? 0 : -1}
        aria-expanded={open}
        onClick={() => toggle(node.path)}
        style={{ ["--depth" as string]: depth }}
        onDragOver={(e) => onFolderDragOver(e, node.path)}
        onDragLeave={() => onFolderDragLeave(node.path)}
        onDrop={(e) => onFolderDrop(e, node.path)}
      >
        <span className="tw">
          <Icon name="chevronRight" size={10} className="chev" />
        </span>
        <span className="fname">{node.name}</span>
        <span className="fcount">{fmt(node.count)}</span>
      </button>
      {open && (
        <>
          {node.folders.map((f) => (
            <TreeFolder
              key={f.path}
              node={f}
              depth={depth + 1}
              collapsed={collapsed}
              toggle={toggle}
              activeNoteId={activeNoteId}
              onOpen={onOpen}
              onPath={onPath}
              tabbableKey={tabbableKey}
              dragNote={dragNote}
              dropFolder={dropFolder}
              onNoteDragStart={onNoteDragStart}
              onNoteDragEnd={onNoteDragEnd}
              onFolderDragOver={onFolderDragOver}
              onFolderDragLeave={onFolderDragLeave}
              onFolderDrop={onFolderDrop}
            />
          ))}
          {node.notes.map((n) => {
            const state = noteState(n);
            const nkey = `note:${n.id}`;
            return (
              <button
                key={n.id}
                className={`note-row ${activeNoteId === n.id ? "active" : ""} ${dragNote === n.id ? "dragging" : ""}`}
                data-row={nkey}
                data-note-id={n.id}
                tabIndex={tabbableKey === nkey ? 0 : -1}
                draggable
                style={{ ["--depth" as string]: depth + 1 }}
                onClick={() => onOpen(n.id)}
                onDragStart={(e) => onNoteDragStart(e, n.id)}
                onDragEnd={onNoteDragEnd}
                title={`${n.path} · ${state}`}
              >
                <span className="tw leaf" aria-hidden="true" />
                <span className="ndot" style={{ ["--c" as string]: STATE_COLOR[state] }} />
                <span className="ntitle">{n.title}</span>
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}

interface TreeRow {
  key: string;
  kind: "folder" | "note";
  id: string;
  parent?: string;
}

function flattenTree(tree: FolderNode[], collapsed: Set<string>): TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (folders: FolderNode[], parent?: string) => {
    for (const f of folders) {
      const fkey = `folder:${f.path}`;
      out.push({ key: fkey, kind: "folder", id: f.path, parent });
      if (!collapsed.has(f.path)) {
        walk(f.folders, fkey);
        for (const n of f.notes) out.push({ key: `note:${n.id}`, kind: "note", id: n.id, parent: fkey });
      }
    }
  };
  walk(tree);
  return out;
}

export function Sidebar() {
  const app = useApp();
  const { sidebarMode, thoughts, activeTab } = app;
  const notes = useMemo(
    () => app.notes.filter((n) => n.note_type !== "source" && !n.path.startsWith("notes/sources/")),
    [app.notes],
  );
  const activeNoteId = activeTab.kind === "note" ? activeTab.noteId ?? null : null;
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const tagFilterRef = useRef<HTMLInputElement | null>(null);
  const [tagFilter, setTagFilter] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchSeq = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [dragNote, setDragNote] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const [outline, setOutline] = useState<{ noteId: string; title: string; rows: OutlineRow[] } | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);

  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const tree = useMemo(() => buildTree(notes), [notes]);
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return null;
    return notes.filter((n) => n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q) || n.tags.some((t) => t.toLowerCase().includes(q)));
  }, [filter, notes]);

  const activeNote = activeNoteId ? notesById.get(activeNoteId) : undefined;
  const activePathFolders = useMemo(() => {
    const out = new Set<string>();
    if (!activeNote) return out;
    const parts = folderOf(activeNote.path).split("/").filter(Boolean);
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      out.add(acc);
    }
    return out;
  }, [activeNote]);

  // Opening a note reveals its folder path in the tree.
  useEffect(() => {
    if (!activePathFolders.size) return;
    setCollapsed((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const p of activePathFolders) {
        if (next.delete(p)) changed = true;
      }
      return changed ? next : prev;
    });
  }, [activePathFolders]);

  // Outline panel mirrors the active note's visible block tree.
  useEffect(() => {
    setActiveBlockId(null);
    if (!activeNoteId) {
      setOutline(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const t = await app.backend.thought.tree(activeNoteId);
        if (!cancelled) setOutline({ noteId: activeNoteId, title: t.title, rows: visibleOutline(t) });
      } catch {
        if (!cancelled) setOutline(null);
      }
    };
    void load();
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<string>).detail === activeNoteId) void load();
    };
    const onActive = (e: Event) => {
      const d = (e as CustomEvent<{ noteId: string; blockId: string | null }>).detail;
      if (d && d.noteId === activeNoteId) setActiveBlockId(d.blockId);
    };
    window.addEventListener("aswattha:note-changed", onChanged);
    window.addEventListener("aswattha:active-block", onActive);
    return () => {
      cancelled = true;
      window.removeEventListener("aswattha:note-changed", onChanged);
      window.removeEventListener("aswattha:active-block", onActive);
    };
  }, [activeNoteId, activeNote?.updated_ms, app.backend.thought]);

  useEffect(() => {
    if (sidebarMode === "search") {
      searchRef.current?.focus();
    } else if (sidebarMode === "files") {
      filterRef.current?.focus();
    } else if (sidebarMode === "tags") {
      tagFilterRef.current?.focus();
    }
  }, [sidebarMode]);

  // expose focus helper for the global `/` shortcut
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === "files") {
        app.setSidebarMode("files");
        requestAnimationFrame(() => filterRef.current?.focus());
      } else if (detail === "search") {
        app.setSidebarMode("search");
        requestAnimationFrame(() => searchRef.current?.focus());
      }
    };
    window.addEventListener("aswattha:focus-sidebar", handler);
    return () => window.removeEventListener("aswattha:focus-sidebar", handler);
  }, [app]);

  useEffect(() => {
    if (sidebarMode !== "search") return;
    const q = query.trim();
    const seq = ++searchSeq.current;
    if (!q) {
      setHits(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await app.backend.search(q, 24);
        if (seq === searchSeq.current) {
          setHits(res);
          setSearching(false);
        }
      } catch {
        if (seq === searchSeq.current) {
          setHits([]);
          setSearching(false);
        }
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [query, sidebarMode, app.backend]);

  const rows = useMemo<TreeRow[]>(() => {
    if (filtered) return filtered.map((n) => ({ key: `note:${n.id}`, kind: "note", id: n.id }));
    return flattenTree(tree, collapsed);
  }, [filtered, tree, collapsed]);

  const tabbableKey = useMemo(() => {
    if (focusKey && rows.some((r) => r.key === focusKey)) return focusKey;
    const activeRow = rows.find((r) => r.kind === "note" && r.id === activeNoteId);
    if (activeRow) return activeRow.key;
    return rows[0]?.key ?? null;
  }, [focusKey, rows, activeNoteId]);

  const toggleFolder = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const focusRow = (key: string) => {
    setFocusKey(key);
    requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "nearest" });
    });
  };

  const onTreeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (sidebarMode !== "files" || rows.length === 0) return;
    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
    const curKey = target.dataset?.row ?? focusKey;
    const idx = rows.findIndex((r) => r.key === curKey);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = idx === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, idx + (e.key === "ArrowDown" ? 1 : -1)));
      focusRow(rows[next].key);
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      focusRow(rows[0].key);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      focusRow(rows[rows.length - 1].key);
      return;
    }
    if (idx === -1) return;
    const row = rows[idx];
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (row.kind === "folder") toggleFolder(row.id);
      else app.openNote(row.id);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (row.kind === "folder") {
        if (collapsed.has(row.id)) {
          toggleFolder(row.id);
          return;
        }
        const child = rows.find((r) => r.parent === row.key);
        if (child) focusRow(child.key);
      }
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (row.kind === "folder" && !collapsed.has(row.id)) {
        toggleFolder(row.id);
        return;
      }
      if (row.parent) focusRow(row.parent);
    }
  };

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = app.sidebarWidth;
    setDragging(true);
    document.body.classList.add("sb-resizing");
    const move = (ev: PointerEvent) => app.setSidebarWidth(startW + (ev.clientX - startX));
    const up = () => {
      setDragging(false);
      document.body.classList.remove("sb-resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const onResizeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      app.setSidebarWidth(app.sidebarWidth - 8);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      app.setSidebarWidth(app.sidebarWidth + 8);
    } else if (e.key === "Home") {
      e.preventDefault();
      app.setSidebarWidth(SIDEBAR_MIN);
    } else if (e.key === "End") {
      e.preventDefault();
      app.setSidebarWidth(SIDEBAR_MAX);
    } else if (e.key === "Enter") {
      e.preventDefault();
      app.setSidebarWidth(SIDEBAR_DEFAULT);
    }
  };

  const onNoteDragStart = useCallback((e: ReactDragEvent, id: string) => {
    try {
      e.dataTransfer.setData("application/x-aswattha-note", id);
      e.dataTransfer.setData("text/plain", id);
      e.dataTransfer.effectAllowed = "move";
    } catch {
      /* ignore */
    }
    setDragNote(id);
  }, []);
  const onNoteDragEnd = useCallback(() => {
    setDragNote(null);
    setDropFolder(null);
  }, []);
  const onFolderDragOver = useCallback(
    (e: ReactDragEvent, path: string) => {
      if (!dragNote) return;
      e.preventDefault();
      try {
        e.dataTransfer.dropEffect = "move";
      } catch {
        /* ignore */
      }
      if (dropFolder !== path) setDropFolder(path);
    },
    [dragNote, dropFolder],
  );
  const onFolderDragLeave = useCallback((path: string) => {
    setDropFolder((cur) => (cur === path ? null : cur));
  }, []);
  const onFolderDrop = useCallback(
    (e: ReactDragEvent, path: string) => {
      e.preventDefault();
      let id = dragNote;
      try {
        id = e.dataTransfer.getData("application/x-aswattha-note") || id;
      } catch {
        /* ignore */
      }
      setDragNote(null);
      setDropFolder(null);
      if (id) void app.moveNote(id, path);
    },
    [app, dragNote],
  );

  const jumpToBlock = (noteId: string, blockId: string) => {
    setActiveBlockId(blockId);
    window.dispatchEvent(new CustomEvent("aswattha:jump-block", { detail: { noteId, blockId } }));
  };

  const outlineOpen = sidebarMode === "files" && outline && outline.noteId === activeNoteId;

  return (
    <aside className="sidebar" aria-label="Vault">
      <div className="sb-tabs" role="tablist">
        <button className={`sb-tab ${sidebarMode === "files" ? "active" : ""}`} role="tab" aria-selected={sidebarMode === "files"} onClick={() => app.setSidebarMode("files")}>
          <Icon name="folder" size={12} />
          Files
        </button>
        <button className={`sb-tab ${sidebarMode === "search" ? "active" : ""}`} role="tab" aria-selected={sidebarMode === "search"} onClick={() => app.setSidebarMode("search")}>
          <Icon name="search" size={12} />
          Search
        </button>
        <button className={`sb-tab ${sidebarMode === "thoughts" ? "active" : ""}`} role="tab" aria-selected={sidebarMode === "thoughts"} onClick={() => app.setSidebarMode("thoughts")}>
          <Icon name="think" size={12} />
          Thoughts
          {thoughts.length > 0 && <span className="sb-count">{thoughts.length}</span>}
        </button>
        <button className={`sb-tab ${sidebarMode === "tags" ? "active" : ""}`} role="tab" aria-selected={sidebarMode === "tags"} data-testid="sb-tab-tags" onClick={() => app.setSidebarMode("tags")}>
          <Icon name="tag" size={12} />
          Tags
        </button>
      </div>

      {sidebarMode === "files" && (
        <div className="sb-filter-row">
          <div className="sb-filter">
            <Icon name="search" size={13} className="fi" />
            <input
              ref={filterRef}
              type="text"
              placeholder="Filter files…"
              autoComplete="off"
              spellCheck={false}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setFilter("");
                  (e.target as HTMLInputElement).blur();
                }
                if (e.key === "Enter" && filtered && filtered.length) app.openNote(filtered[0].id);
              }}
            />
            <kbd>/</kbd>
          </div>
          <button className="sb-new" onClick={() => void app.newNote()} title="New note (N)" aria-label="New note">
            <Icon name="plus" size={12} />
          </button>
        </div>
      )}
      {sidebarMode === "search" && (
        <div className="sb-filter">
          <Icon name="search" size={13} className="fi" />
          <input
            ref={searchRef}
            type="text"
            placeholder="Search the vault…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                (e.target as HTMLInputElement).blur();
              }
              if (e.key === "Enter" && hits && hits.length) app.openNote(hits[0].note_id);
            }}
          />
          <kbd>Esc</kbd>
        </div>
      )}

      {sidebarMode === "tags" && (
        <div className="sb-filter-row">
          <div className="sb-filter">
            <Icon name="search" size={13} className="fi" />
            <input
              ref={tagFilterRef}
              type="text"
              placeholder="Filter tags…"
              autoComplete="off"
              spellCheck={false}
              value={tagFilter}
              data-testid="tag-filter-input"
              onChange={(e) => setTagFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setTagFilter("");
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
            <kbd>Esc</kbd>
          </div>
        </div>
      )}

      <div className="sb-scroll" ref={scrollRef} onKeyDown={onTreeKey}>
        {sidebarMode === "files" &&
          (notes.length === 0 ? (
            <div className="sb-empty">No notes yet. Press N to write the first one.</div>
          ) : filtered ? (
            filtered.length === 0 ? (
              <div className="sb-empty">Nothing matches “{filter}”.</div>
            ) : (
              filtered.map((n) => {
                const state = noteState(n);
                return (
                  <button key={n.id} className={`note-row ${activeNoteId === n.id ? "active" : ""}`} onClick={() => app.openNote(n.id)}>
                    <span className="ndot" style={{ ["--c" as string]: STATE_COLOR[state] }} />
                    <span className="ntitle">{n.title}</span>
                  </button>
                );
              })
            )
          ) : (
            tree.map((folder) => (
              <TreeFolder
                key={folder.path}
                node={folder}
                depth={0}
                collapsed={collapsed}
                toggle={toggleFolder}
                activeNoteId={activeNoteId}
                onOpen={(id) => app.openNote(id)}
                onPath={activePathFolders}
                tabbableKey={tabbableKey}
                dragNote={dragNote}
                dropFolder={dropFolder}
                onNoteDragStart={onNoteDragStart}
                onNoteDragEnd={onNoteDragEnd}
                onFolderDragOver={onFolderDragOver}
                onFolderDragLeave={onFolderDragLeave}
                onFolderDrop={onFolderDrop}
              />
            ))
          ))}

        {sidebarMode === "search" &&
          (!query.trim() ? (
            <div className="sb-empty">Search titles, tags and body text. Results show the note and the line that matched.</div>
          ) : hits === null || searching ? (
            <div className="sb-empty">Searching…</div>
          ) : hits.length === 0 ? (
            <div className="sb-empty">Nothing matches “{query.trim()}”.</div>
          ) : (
            <div className="sr-list">
              {hits.map((h) => {
                const note = notesById.get(h.note_id);
                const state = note ? noteState(note) : "permanent";
                return (
                  <button key={h.note_id} className="sr-item" onClick={() => app.openNote(h.note_id)}>
                    <div className="sr-top">
                      <span className="ndot" style={{ ["--c" as string]: STATE_COLOR[state] }} />
                      <span className="sr-title">{h.title}</span>
                    </div>
                    <div className="sr-meta">{h.path.replace(/^notes\//, "")}</div>
                    <div className="sr-snippet" dangerouslySetInnerHTML={{ __html: highlight(h.snippet, query) }} />
                  </button>
                );
              })}
            </div>
          ))}

        {sidebarMode === "thoughts" &&
          (thoughts.length === 0 ? (
            <div className="sb-empty">Nothing in Think yet. The bar on Home is the fastest way in.</div>
          ) : (
            <div className="th-list">
              {thoughts.map((t) => (
                <button key={t.id} className="th-item" onClick={() => app.openSurface("think")}>
                  <div className="th-text">{t.text}</div>
                  <div className="th-meta">
                    <i />
                    {dayLabel(t.at)} · {clockTime(t.at)}
                  </div>
                </button>
              ))}
            </div>
          ))}

        {sidebarMode === "tags" && <TagsPanel filter={tagFilter} />}
      </div>

      {outlineOpen && outline && (
        <div className="sb-outline show" data-testid="sb-outline" aria-label="Note outline">
          <div className="ol-head">
            <span>OUTLINE</span>
            <b>
              {outline.title.toUpperCase()} · {outline.rows.length} {outline.rows.length === 1 ? "block" : "blocks"}
            </b>
          </div>
          {outline.rows.length === 0 ? (
            <div className="ol-empty">No blocks yet.</div>
          ) : (
            outline.rows.map((row) => (
              <button
                key={row.id}
                type="button"
                className={`ol-row ${row.kind === "heading" ? "h" : ""} ${activeBlockId === row.id ? "cur" : ""}`}
                data-outline-block={row.id}
                style={{ ["--depth" as string]: row.depth }}
                title={row.text}
                onClick={() => jumpToBlock(outline.noteId, row.id)}
              >
                <span className={`oldot k-${row.kind}`} />
                <span className="olt">{row.text}</span>
                {row.folded && <span className="olfold">folded</span>}
              </button>
            ))
          )}
        </div>
      )}

      <VaultPulse />
      <div
        className={`sb-resize ${dragging ? "dragging" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuenow={app.sidebarWidth}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        tabIndex={0}
        title="Drag to resize · double-click to reset"
        onPointerDown={startResize}
        onDoubleClick={() => app.setSidebarWidth(SIDEBAR_DEFAULT)}
        onKeyDown={onResizeKey}
      >
        <span className="rz-grip" aria-hidden="true" />
      </div>
    </aside>
  );
}
