import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildTree,
  clockTime,
  dayLabel,
  escapeHtml,
  fmt,
  noteState,
  STATE_COLOR,
  type FolderNode,
} from "../lib/format";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";
import type { SearchHit } from "../lib/types";
import { VaultPulse } from "./VaultPulse";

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

function TreeFolder({
  node,
  depth,
  collapsed,
  toggle,
  activeNoteId,
  onOpen,
}: {
  node: FolderNode;
  depth: number;
  collapsed: Set<string>;
  toggle: (path: string) => void;
  activeNoteId: string | null;
  onOpen: (id: string) => void;
}) {
  const open = !collapsed.has(node.path);
  return (
    <div className="tree-group">
      <button className={`folder-row ${open ? "open" : ""}`} onClick={() => toggle(node.path)} style={{ paddingLeft: 6 + depth * 12 }}>
        <Icon name="chevronRight" size={10} className="chev" />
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
            />
          ))}
          {node.notes.map((n) => {
            const state = noteState(n);
            return (
              <button
                key={n.id}
                className={`note-row ${activeNoteId === n.id ? "active" : ""}`}
                style={{ paddingLeft: 24 + depth * 12 }}
                onClick={() => onOpen(n.id)}
                title={`${n.path} · ${state}`}
              >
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

export function Sidebar() {
  const app = useApp();
  const { notes, sidebarMode, thoughts, activeTab } = app;
  const activeNoteId = activeTab.kind === "note" ? activeTab.noteId ?? null : null;
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const searchSeq = useRef(0);

  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const tree = useMemo(() => buildTree(notes), [notes]);
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return null;
    return notes.filter((n) => n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q) || n.tags.some((t) => t.toLowerCase().includes(q)));
  }, [filter, notes]);

  useEffect(() => {
    if (sidebarMode === "search") {
      searchRef.current?.focus();
    } else if (sidebarMode === "files") {
      filterRef.current?.focus();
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

  const toggleFolder = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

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
      </div>

      {sidebarMode === "files" && (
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

      <div className="sb-scroll">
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
      </div>

      <VaultPulse />
    </aside>
  );
}
