import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  memo,
} from "react";
import { createPortal } from "react-dom";
import {
  buildTree,
  escapeHtml,
  fmt,
  folderName,
  folderOf,
  folderParent,
  noteState,
  STATE_COLOR,
  uniqueFolderName,
  type FolderNode,
} from "../lib/format";
import { BrandMark, Icon } from "../lib/icons";
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, useApp, useAppSelector } from "../state/store";
import type { SearchHit } from "../lib/types";
import { blockBody, blockKind, type BlockKind } from "../editor/sigils";
import { stripMarks } from "../editor/marks";
import type { BlockTreeNode, BlockTreeView } from "../editor/types";
import { VaultPulse } from "./VaultPulse";
import { TagsPanel } from "./TagsPanel";
import { BoardsShelf } from "../screens/BoardsShelf";
import { ThoughtsPanel } from "./ThoughtsPanel";
import { Chip } from "../ui";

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

type RenameTarget = { kind: "folder"; path: string } | { kind: "note"; id: string };

interface MenuState {
  kind: "folder" | "note" | "root";
  x: number;
  y: number;
  folderPath?: string;
  noteId?: string;
}

interface FlatRow {
  key: string;
  kind: "folder" | "note";
  id: string;
  parent?: string;
  depth: number;
  folder?: FolderNode;
  note?: import("../lib/types").NoteSummary;
  open?: boolean;
}

function flattenRows(tree: FolderNode[], collapsed: Set<string>): FlatRow[] {
  const out: FlatRow[] = [];
  const walk = (folders: FolderNode[], depth: number, parent?: string) => {
    for (const f of folders) {
      const fkey = `folder:${f.path}`;
      const open = !collapsed.has(f.path);
      out.push({ key: fkey, kind: "folder", id: f.path, parent, depth, folder: f, open });
      if (open) {
        walk(f.folders, depth + 1, fkey);
        for (const n of f.notes) out.push({ key: `note:${n.id}`, kind: "note", id: n.id, parent: fkey, depth: depth + 1, note: n });
      }
    }
  };
  walk(tree, 0);
  return out;
}

const ROW_H = 28;
const ROW_OVERSCAN = 10;

function SidebarImpl() {
  const app = useApp();
  const { sidebarMode } = app;
  const notes = useMemo(
    () => app.notes.filter((n) => n.note_type !== "source" && !n.path.startsWith("notes/sources/")),
    [app.notes],
  );
  // Track only the note id: switching between Home/Explore/Library must not
  // re-render the whole sidebar tree.
  const activeNoteId = useAppSelector((s) => (s.activeTab.kind === "note" ? s.activeTab.noteId ?? null : null));
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const tabsRef = useRef<HTMLDivElement | null>(null);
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
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [renaming, setRenaming] = useState<RenameTarget | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const plusRef = useRef<HTMLButtonElement | null>(null);
  const skipBlurRef = useRef(false);
  const committingRef = useRef(false);
  const dragNoteRef = useRef<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(640);
  const pendingFocusRef = useRef<string | null>(null);
  const rafScroll = useRef(0);

  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const tree = useMemo(() => buildTree(notes, app.folders), [notes, app.folders]);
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
    const active = tabsRef.current?.querySelector(".sb-tab.active");
    if (active && tabsRef.current && tabsRef.current.scrollWidth > tabsRef.current.clientWidth) {
      active.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [sidebarMode]);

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

  const rows = useMemo<FlatRow[]>(() => {
    if (filtered) {
      return filtered.map((n) => ({ key: `note:${n.id}`, kind: "note" as const, id: n.id, depth: 0, note: n }));
    }
    return flattenRows(tree, collapsed);
  }, [filtered, tree, collapsed]);

  const windowed = useMemo(() => {
    const total = rows.length * ROW_H;
    const start = Math.max(0, Math.floor(scrollTop / ROW_H) - ROW_OVERSCAN);
    const end = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + ROW_OVERSCAN);
    return { start, end, total };
  }, [rows.length, scrollTop, viewH]);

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
    const idx = rows.findIndex((r) => r.key === key);
    const el = scrollRef.current;
    if (el && idx >= 0) {
      const top = idx * ROW_H;
      const pad = 4;
      if (top < el.scrollTop + pad) el.scrollTop = Math.max(0, top - pad);
      else if (top + ROW_H > el.scrollTop + el.clientHeight - pad) el.scrollTop = top + ROW_H - el.clientHeight + pad;
      setScrollTop(el.scrollTop);
    }
    pendingFocusRef.current = key;
  };

  const focusRowWhenReady = (key: string) => {
    focusRow(key);
  };

  useEffect(() => {
    const key = pendingFocusRef.current;
    if (!key) return;
    const el =
      scrollRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"][tabindex="0"]`) ??
      scrollRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      pendingFocusRef.current = null;
    }
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewH(el.clientHeight || 640);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (rafScroll.current) cancelAnimationFrame(rafScroll.current);
    },
    [],
  );

  const onScroll = () => {
    if (rafScroll.current) return;
    rafScroll.current = requestAnimationFrame(() => {
      rafScroll.current = 0;
      const el = scrollRef.current;
      if (el) setScrollTop(el.scrollTop);
    });
  };

  const expandPath = (path: string) => {
    if (!path) return;
    setCollapsed((prev) => {
      let changed = false;
      const next = new Set(prev);
      let acc = path.replace(/^notes\//, "").replace(/^\/+|\/+$/g, "");
      while (acc) {
        if (next.delete(acc)) changed = true;
        acc = folderParent(acc);
      }
      return changed ? next : prev;
    });
  };

  // ── context menu ────────────────────────────────────────────────────────
  const openMenu = (e: ReactMouseEvent, state: Omit<MenuState, "x" | "y">) => {
    e.preventDefault();
    e.stopPropagation();
    const width = 224;
    const height = state.kind === "folder" ? 204 : state.kind === "root" ? 96 : 56;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - width - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - height - 8));
    setMenu({ ...state, x, y });
  };

  const onFolderContextMenu = (e: ReactMouseEvent, path: string) => openMenu(e, { kind: "folder", folderPath: path });
  const onNoteContextMenu = (e: ReactMouseEvent, id: string) => openMenu(e, { kind: "note", noteId: id });

  const openNewMenu = () => {
    const rect = plusRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 200;
    const height = 96;
    const x = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const y = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8));
    setMenu((cur) => (cur?.kind === "root" ? null : { kind: "root", x, y }));
  };

  const closeMenu = (refocus = false) => {
    const cur = menu;
    setMenu(null);
    if (!refocus || !cur) return;
    if (cur.kind === "folder" && cur.folderPath) focusRow(`folder:${cur.folderPath}`);
    else if (cur.kind === "note" && cur.noteId) focusRow(`note:${cur.noteId}`);
  };

  useEffect(() => {
    if (!menu) return;
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as HTMLElement | null;
      if (t?.closest(".sb-menu")) return;
      setMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeMenu(true);
      }
    };
    const onDismiss = () => setMenu(null);
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    const first = menuRef.current?.querySelector<HTMLButtonElement>(".sbm-item");
    first?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu]);

  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(".sbm-item") ?? []);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = items[(idx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
      next?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === "Tab") {
      setMenu(null);
    }
  };

  // ── inline rename ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!renaming) return;
    let tries = 0;
    let raf = 0;
    const tryFocus = () => {
      const el = renameInputRef.current;
      if (el) {
        // autoFocus + onFocus select already ran on mount; only take focus
        // when something else still holds it, so a fast typist is never
        // re-selected mid-keystroke.
        if (document.activeElement !== el) {
          el.focus({ preventScroll: true });
          el.select();
        }
        return;
      }
      if (tries++ < 12) raf = requestAnimationFrame(tryFocus);
    };
    raf = requestAnimationFrame(tryFocus);
    return () => cancelAnimationFrame(raf);
  }, [renaming]);

  const beginFolderRename = (path: string) => {
    setMenu(null);
    skipBlurRef.current = false;
    committingRef.current = false;
    setRenaming({ kind: "folder", path });
    setRenameValue(folderName(path));
  };

  const beginNoteRename = (id: string, title: string) => {
    setMenu(null);
    skipBlurRef.current = false;
    committingRef.current = false;
    setRenaming({ kind: "note", id });
    setRenameValue(title);
  };

  const startRenameNote = (id: string) => {
    const n = notesById.get(id);
    if (n) beginNoteRename(id, n.title);
  };

  const cancelRename = () => {
    skipBlurRef.current = true;
    setRenaming(null);
    setRenameValue("");
  };

  const finishRename = (nextFocusKey: string) => {
    skipBlurRef.current = true;
    setRenaming(null);
    setRenameValue("");
    setFocusKey(nextFocusKey);
    focusRowWhenReady(nextFocusKey);
  };

  const refocusRename = () => {
    requestAnimationFrame(() => {
      const el = renameInputRef.current;
      if (el) {
        el.focus({ preventScroll: true });
        el.select();
      }
    });
  };

  const commitRename = async () => {
    if (!renaming || committingRef.current) return;
    const target = renaming;
    const value = renameValue.trim();
    committingRef.current = true;
    try {
      if (target.kind === "folder") {
        const oldPath = target.path;
        if (!value || value === folderName(oldPath)) {
          cancelRename();
          return;
        }
        const ok = await app.renameFolder(oldPath, value);
        if (!ok) {
          refocusRename();
          return;
        }
        const parent = folderParent(oldPath);
        const newPath = parent ? `${parent}/${value}` : value;
        setCollapsed((prev) => {
          let changed = false;
          const next = new Set<string>();
          for (const p of prev) {
            if (p === oldPath || p.startsWith(`${oldPath}/`)) {
              next.add(`${newPath}${p.slice(oldPath.length)}`);
              changed = true;
            } else {
              next.add(p);
            }
          }
          let acc = newPath;
          while (acc) {
            if (next.delete(acc)) changed = true;
            acc = folderParent(acc);
          }
          return changed ? next : prev;
        });
        finishRename(`folder:${newPath}`);
      } else {
        const note = notesById.get(target.id);
        if (!value || value === note?.title) {
          cancelRename();
          return;
        }
        const ok = await app.renameNote(target.id, value);
        if (!ok) {
          refocusRename();
          return;
        }
        finishRename(`note:${target.id}`);
      }
    } finally {
      committingRef.current = false;
    }
  };

  const onRenameKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      void commitRename();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelRename();
    }
  };

  const onRenameBlur = () => {
    if (skipBlurRef.current) {
      skipBlurRef.current = false;
      return;
    }
    void commitRename();
  };

  // ── create actions ──────────────────────────────────────────────────────
  const newFolderIn = async (parent: string) => {
    setMenu(null);
    const cleanParent = parent.replace(/\\/g, "/").replace(/^notes\//, "").replace(/^\/+|\/+$/g, "");
    const name = uniqueFolderName(cleanParent, app.folders, "New folder");
    const createdPath = await app.createFolder(cleanParent, name);
    if (!createdPath) return;
    setFilter("");
    expandPath(createdPath);
    beginFolderRename(createdPath);
    setFocusKey(`folder:${createdPath}`);
  };

  const newNoteIn = async (folder: string) => {
    setMenu(null);
    const clean = folder.replace(/\\/g, "/").replace(/^notes\//, "").replace(/^\/+|\/+$/g, "");
    const created = await app.newNote({ folder: clean || null });
    if (!created) return;
    setFilter("");
    if (clean) expandPath(clean);
    expandPath(folderParent(created.path.replace(/^notes\//, "")));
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
    if (e.key === "F2") {
      e.preventDefault();
      if (row.kind === "folder") beginFolderRename(row.id);
      else startRenameNote(row.id);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (row.kind === "folder") {
        if (e.key === " ") toggleFolder(row.id);
        else app.openFolder(row.id);
      } else app.openNote(row.id);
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
    dragNoteRef.current = id;
    setDragNote(id);
  }, []);
  const onNoteDragEnd = useCallback(() => {
    dragNoteRef.current = null;
    setDragNote(null);
    setDropFolder(null);
  }, []);
  const onFolderDragOver = useCallback((e: ReactDragEvent, path: string) => {
    if (!dragNoteRef.current) return;
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = "move";
    } catch {
      /* ignore */
    }
    setDropFolder((cur) => (cur === path ? cur : path));
  }, []);
  const onFolderDragLeave = useCallback((e: ReactDragEvent, path: string) => {
    const current = e.currentTarget as HTMLElement;
    const related = e.relatedTarget as Node | null;
    if (related && current.contains(related)) return;
    setDropFolder((cur) => (cur === path ? null : cur));
  }, []);
  const onFolderDrop = useCallback(
    (e: ReactDragEvent, path: string) => {
      e.preventDefault();
      let id = dragNoteRef.current;
      try {
        id = e.dataTransfer.getData("application/x-aswattha-note") || id;
      } catch {
        /* ignore */
      }
      dragNoteRef.current = null;
      setDragNote(null);
      setDropFolder(null);
      if (id) void app.moveNote(id, path);
    },
    [app],
  );

  const jumpToBlock = (noteId: string, blockId: string) => {
    setActiveBlockId(blockId);
    window.dispatchEvent(new CustomEvent("aswattha:jump-block", { detail: { noteId, blockId } }));
  };

  const outlineOpen = sidebarMode === "files" && outline && outline.noteId === activeNoteId;

  return (
    <aside className="sidebar" aria-label="Vault">
      <div className="sb-head">
        <BrandMark size={16} />
        <span className="sb-vault-name" title={app.vault?.path ?? "Aswattha"}>
          {app.vault?.name ?? "Aswattha"}
        </span>
      </div>
      <nav className="sb-tabs" role="tablist" aria-label="Sidebar" ref={tabsRef}>
        <button className={`sb-tab${sidebarMode === "files" ? " active" : ""}`} role="tab" aria-selected={sidebarMode === "files"} onClick={() => app.setSidebarMode("files")}>
          <Icon name="note" size={16} />
          <span className="sb-tab-label">Streams</span>
        </button>
        <button className={`sb-tab${sidebarMode === "boards" ? " active" : ""}`} role="tab" aria-selected={sidebarMode === "boards"} data-testid="sb-tab-boards" title={app.boards.length > 0 ? `${app.boards.length} board${app.boards.length === 1 ? "" : "s"}` : "Boards"} onClick={() => app.setSidebarMode("boards")}>
          <Icon name="frame" size={16} />
          <span className="sb-tab-label">Boards</span>
        </button>
        <button className={`sb-tab${sidebarMode === "search" ? " active" : ""}`} role="tab" aria-selected={sidebarMode === "search"} onClick={() => app.setSidebarMode("search")}>
          <Icon name="search" size={16} />
          <span className="sb-tab-label">Search</span>
        </button>
        <button className={`sb-tab${sidebarMode === "thoughts" ? " active" : ""}`} role="tab" aria-selected={sidebarMode === "thoughts"} data-testid="sb-tab-notes" title="Notes" onClick={() => app.setSidebarMode("thoughts")}>
          <Icon name="layers" size={16} />
          <span className="sb-tab-label">Notes</span>
        </button>
        <button className={`sb-tab${sidebarMode === "tags" ? " active" : ""}`} role="tab" aria-selected={sidebarMode === "tags"} data-testid="sb-tab-tags" onClick={() => app.setSidebarMode("tags")}>
          <Icon name="tag" size={16} />
          <span className="sb-tab-label">Tags</span>
        </button>
      </nav>

      {sidebarMode === "files" && (
        <div className="sb-filter-row">
          <div className="sb-filter">
            <Icon name="search" size={16} className="fi" />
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
          <Chip
            ref={plusRef}
            className="sb-new"
            glyph={<Icon name="plus" size={12} />}
            onClick={openNewMenu}
            title="New stream or folder"
            aria-label="New stream or folder"
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "root"}
          />
        </div>
      )}
      {sidebarMode === "search" && (
        <div className="sb-filter">
          <Icon name="search" size={16} className="fi" />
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
            <Icon name="search" size={16} className="fi" />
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

      <div
        className={`sb-scroll ${sidebarMode === "thoughts" ? "sb-scroll-flat" : ""}`}
        ref={scrollRef}
        onKeyDown={onTreeKey}
        onScroll={onScroll}
        onContextMenu={(e) => {
          const t = e.target as HTMLElement;
          if (t.closest(".folder-row, .note-row, .sb-menu, input, .sb-outline")) return;
          openMenu(e, { kind: "root" });
        }}
      >
        {sidebarMode === "files" &&
          (filtered ? (
            filtered.length === 0 ? (
              <div className="sb-empty">Nothing matches “{filter}”.</div>
            ) : (
              filtered.map((n) => {
                const state = noteState(n);
                const nkey = `note:${n.id}`;
                if (renaming?.kind === "note" && renaming.id === n.id) {
                  return (
                    <div
                      key={n.id}
                      className={`note-row renaming ${activeNoteId === n.id ? "active" : ""}`}
                      data-note-id={n.id}
                      data-testid="rename-row-note"
                    >
                      <span className="ndot" style={{ ["--c" as string]: STATE_COLOR[state] }} />
                      <input
                        ref={renameInputRef}
                        className="rename-input"
                        data-testid="rename-input"
                        autoFocus
                        value={renameValue}
                        aria-label={`Rename stream ${n.title}`}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={onRenameKeyDown}
                        onBlur={onRenameBlur}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                    </div>
                  );
                }
                return (
                  <button
                    key={n.id}
                    className={`note-row ${activeNoteId === n.id ? "active" : ""}`}
                    data-row={nkey}
                    data-note-id={n.id}
                    tabIndex={tabbableKey === nkey ? 0 : -1}
                    onClick={() => app.openNote(n.id)}
                    onContextMenu={(e) => onNoteContextMenu(e, n.id)}
                  >
                    <span className="ndot" style={{ ["--c" as string]: STATE_COLOR[state] }} />
                    <span className="ntitle">{n.title}</span>
                  </button>
                );
              })
            )
          ) : tree.length === 0 ? (
            <div className="sb-empty">No streams yet. Press N to write the first one.</div>
          ) : (
            <div className="sb-vlist" style={{ height: windowed.total }} role="presentation">
              {rows.slice(windowed.start, windowed.end).map((row, i) => {
                const index = windowed.start + i;
                const style = {
                  ["--depth" as string]: row.depth,
                  position: "absolute" as const,
                  top: index * ROW_H,
                  left: 0,
                  right: 0,
                  height: ROW_H,
                };
                if (row.kind === "folder" && row.folder) {
                  const f = row.folder;
                  const fkey = row.key;
                  const pathActive = activePathFolders.has(f.path);
                  const folderRenaming = renaming?.kind === "folder" && renaming.path === f.path;
                  if (folderRenaming) {
                    return (
                      <div
                        key={fkey}
                        className={`folder-row open renaming ${pathActive ? "on-path" : ""}`}
                        data-folder={f.path}
                        data-testid="rename-row-folder"
                        style={style}
                      >
                        <span className="tw">
                          <Icon name="chevronRight" size={12} className="chev" />
                        </span>
                        <input
                          ref={renameInputRef}
                          className="rename-input"
                          data-testid="rename-input"
                          autoFocus
                          value={renameValue}
                          aria-label={`Rename folder ${f.name}`}
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={onRenameKeyDown}
                          onBlur={onRenameBlur}
                          onFocus={(e) => e.currentTarget.select()}
                        />
                      </div>
                    );
                  }
                  return (
                    <div
                      key={fkey}
                      className={`folder-row ${row.open ? "open" : ""} ${pathActive ? "on-path" : ""} ${dropFolder === f.path ? "drop-target" : ""}`}
                      data-folder={f.path}
                      aria-expanded={row.open}
                      onContextMenu={(e) => onFolderContextMenu(e, f.path)}
                      style={style}
                      onDragEnter={(e) => onFolderDragOver(e, f.path)}
                      onDragOver={(e) => onFolderDragOver(e, f.path)}
                      onDragLeave={(e) => onFolderDragLeave(e, f.path)}
                      onDrop={(e) => onFolderDrop(e, f.path)}
                    >
                      <button
                        type="button"
                        className="tw fchev"
                        data-row={fkey}
                        tabIndex={-1}
                        aria-label={`${row.open ? "Collapse" : "Expand"} ${f.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFolder(f.path);
                        }}
                      >
                        <Icon name="chevronRight" size={12} className="chev" />
                      </button>
                      <button
                        type="button"
                        className="fname"
                        data-row={fkey}
                        data-testid="folder-name"
                        tabIndex={tabbableKey === fkey ? 0 : -1}
                        title={`Open the ${f.name} index`}
                        onClick={() => app.openFolder(f.path)}
                      >
                        {f.name}
                      </button>
                      <span className="fcount">{fmt(f.count)}</span>
                    </div>
                  );
                }
                const n = row.note!;
                const state = noteState(n);
                const nkey = row.key;
                const noteRenaming = renaming?.kind === "note" && renaming.id === n.id;
                if (noteRenaming) {
                  return (
                    <div
                      key={nkey}
                      className={`note-row renaming ${activeNoteId === n.id ? "active" : ""}`}
                      data-note-id={n.id}
                      data-testid="rename-row-note"
                      style={style}
                    >
                      {!filtered && <span className="tw leaf" aria-hidden="true" />}
                      <span className="ndot" style={{ ["--c" as string]: STATE_COLOR[state] }} />
                      <input
                        ref={renameInputRef}
                        className="rename-input"
                        data-testid="rename-input"
                        autoFocus
                        value={renameValue}
                        aria-label={`Rename stream ${n.title}`}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={onRenameKeyDown}
                        onBlur={onRenameBlur}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                    </div>
                  );
                }
                return (
                  <button
                    key={nkey}
                    className={`note-row ${activeNoteId === n.id ? "active" : ""} ${dragNote === n.id ? "dragging" : ""}`}
                    data-row={nkey}
                    data-note-id={n.id}
                    tabIndex={tabbableKey === nkey ? 0 : -1}
                    draggable={!filtered}
                    style={style}
                    onClick={() => app.openNote(n.id)}
                    onContextMenu={(e) => onNoteContextMenu(e, n.id)}
                    onDragStart={(e) => onNoteDragStart(e, n.id)}
                    onDragEnd={onNoteDragEnd}
                    title={`${n.path} · ${state}`}
                  >
                    {!filtered && <span className="tw leaf" aria-hidden="true" />}
                    <span className="ndot" style={{ ["--c" as string]: STATE_COLOR[state] }} />
                    <span className="ntitle">{n.title}</span>
                  </button>
                );
              })}
            </div>
          ))}

        {sidebarMode === "search" &&
          (!query.trim() ? (
            <div className="sb-empty">Search titles, tags and body text. Results show the stream and the line that matched.</div>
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

        {sidebarMode === "thoughts" && <ThoughtsPanel />}

        {sidebarMode === "tags" && <TagsPanel filter={tagFilter} />}

        {sidebarMode === "boards" && <BoardsShelf variant="sidebar" active />}
      </div>

      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className="sb-menu"
            role="menu"
            data-testid="sidebar-menu"
            data-menu-kind={menu.kind}
            style={{ left: menu.x, top: menu.y }}
            onKeyDown={onMenuKeyDown}
            onContextMenu={(e) => e.preventDefault()}
          >
            {menu.kind === "folder" && (
              <>
                <div className="sbm-head" title={menu.folderPath}>
                  {menu.folderPath}
                </div>
                <button
                  className="sbm-item"
                  role="menuitem"
                  data-testid="menu-folder-index"
                  onClick={() => {
                    const p = menu.folderPath ?? "";
                    setMenu(null);
                    app.openFolder(p);
                  }}
                >
                  <Icon name="folderOpen" size={16} />
                  Open folder index
                </button>
                <button className="sbm-item" role="menuitem" onClick={() => void newNoteIn(menu.folderPath ?? "")}>
                  <Icon name="note" size={16} />
                  New stream here
                </button>
                <button className="sbm-item" role="menuitem" onClick={() => void newFolderIn(menu.folderPath ?? "")}>
                  <Icon name="folder" size={16} />
                  New folder here
                </button>
                <div className="sbm-sep" />
                <button className="sbm-item" role="menuitem" onClick={() => beginFolderRename(menu.folderPath ?? "")}>
                  <Icon name="edit" size={16} />
                  Rename…
                  <kbd>F2</kbd>
                </button>
              </>
            )}
            {menu.kind === "note" && (
              <button className="sbm-item" role="menuitem" onClick={() => menu.noteId && startRenameNote(menu.noteId)}>
                <Icon name="edit" size={16} />
                Rename…
                <kbd>F2</kbd>
              </button>
            )}
            {menu.kind === "root" && (
              <>
                <button className="sbm-item" role="menuitem" onClick={() => void newNoteIn("")}>
                  <Icon name="note" size={16} />
                  New stream
                </button>
                <button className="sbm-item" role="menuitem" onClick={() => void newFolderIn("")}>
                  <Icon name="folder" size={16} />
                  New folder
                </button>
              </>
            )}
          </div>,
          document.body,
        )}

      {outlineOpen && outline && (
        <div className="sb-outline show" data-testid="sb-outline" aria-label="Stream outline">
          <div className="ol-head">
            <span>Outline</span>
            <b>
              {outline.title.toUpperCase()} · {outline.rows.length} {outline.rows.length === 1 ? "note" : "notes"}
            </b>
          </div>
          {outline.rows.length === 0 ? (
            <div className="ol-empty">No notes yet.</div>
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

export const Sidebar = memo(SidebarImpl);
