import { useEffect, useLayoutEffect, useMemo, useRef, useState, memo } from "react";
import { folderName, noteState, STATE_COLOR } from "../lib/format";
import { Icon, type IconName } from "../lib/icons";
import { useApp } from "../state/store";
import { useW12 } from "../sync/SyncProvider";
import type { SearchHit } from "../lib/types";
import { writeInputSource } from "../modules/inputSource";
import { moduleOn } from "../modules/prefs";
import { openExternal } from "../lib/openExternal";
import { runPluginCommand, usePluginPrefs } from "../lib/plugins";
import type { BlockTreeNode } from "../editor/types";
import { movePaletteSelection, nearestScrollTop, PALETTE_ROW_PADDING } from "./paletteNav";
import type { InstalledPlugin, PluginCommand } from "../lib/types";

interface Item {
  id: string;
  group: string;
  label: string;
  sub?: string;
  icon?: IconName;
  dot?: string;
  keys?: string[];
  run: () => void;
}

function matches(label: string, tokens: string[]): boolean {
  const l = label.toLowerCase();
  return tokens.every((t) => l.includes(t));
}

function countBlocks(nodes: BlockTreeNode[]): number {
  return nodes.reduce((total, node) => total + 1 + countBlocks(node.children), 0);
}

function pluginIcon(kind: PluginCommand["kind"]): IconName {
  return kind === "note" ? "note" : kind === "url" ? "globe" : "edit";
}

function PaletteImpl() {
  const app = useApp();
  const w12 = useW12();
  const open = app.paletteOpen;
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]);
  const vaultKey = app.vault?.path ?? null;
  const pluginPrefs = usePluginPrefs(vaultKey);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSel(0);
      setHits([]);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    app.backend
      .pluginsList()
      .then((list) => {
        if (alive) setPlugins(list.plugins);
      })
      .catch(() => {
        if (alive) setPlugins([]);
      });
    return () => {
      alive = false;
    };
  }, [open, app.backend]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    const mySeq = ++seq.current;
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await app.backend.search(q, 8);
        if (seq.current === mySeq) setHits(res);
      } catch {
        if (seq.current === mySeq) setHits([]);
      }
    }, 130);
    return () => window.clearTimeout(timer);
  }, [query, open, app.backend]);

  const items = useMemo<Item[]>(() => {
    const q = query.trim().toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    const out: Item[] = [];

    // Jump to: recent notes first, then any matching note.
    const recent = app.recentNoteIds
      .map((id) => app.notes.find((n) => n.id === id))
      .filter((n): n is NonNullable<typeof n> => !!n);
    const pool = [...recent, ...app.notes.filter((n) => !app.recentNoteIds.includes(n.id))];
    const seen = new Set<string>();
    const noteMatches = pool.filter((n) => {
      if (seen.has(n.id)) return false;
      if (!tokens.length) return true;
      const hay = `${n.title} ${n.path} ${n.tags.join(" ")} ${n.aliases.join(" ")}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
    for (const n of noteMatches.slice(0, tokens.length ? 6 : 5)) {
      seen.add(n.id);
      const st = noteState(n);
      out.push({
        id: `note:${n.id}`,
        group: "Jump to",
        label: n.title,
        sub: n.path.replace(/^notes\//, ""),
        dot: STATE_COLOR[st],
        run: () => app.openNote(n.id),
      });
    }

    // Full-text search hits for longer queries.
    if (q.length >= 2) {
      for (const h of hits) {
        if (seen.has(h.note_id)) continue;
        seen.add(h.note_id);
        const note = app.notes.find((n) => n.id === h.note_id);
        const st = note ? noteState(note) : "permanent";
        out.push({
          id: `hit:${h.note_id}`,
          group: "Streams",
          label: h.title,
          sub: h.path.replace(/^notes\//, ""),
          dot: STATE_COLOR[st],
          run: () => app.openNote(h.note_id),
        });
      }
    }

    // Folders — each opens its own index page (the branch's tree and table).
    const folderPool = [...app.folders].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const folderMatches = folderPool.filter((f) => {
      if (!tokens.length) return true;
      const hay = `open folder index ${f} ${folderName(f)}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
    for (const f of folderMatches.slice(0, tokens.length ? 6 : 4)) {
      out.push({
        id: `folder:${f}`,
        group: "Folder index",
        label: `Open folder index — ${folderName(f)}`,
        sub: `notes/${f}`,
        icon: "folderOpen",
        run: () => app.openFolder(f),
      });
    }

    const surfaces: Array<{ id: string; label: string; icon: IconName; run: () => void }> = [
      { id: "s:home", label: "Home", icon: "home", run: () => app.openSurface("home") },
      { id: "s:explore", label: "Explore", icon: "explore", run: () => app.openSurface("explore") },
      { id: "s:library", label: "Library", icon: "library", run: () => app.openSurface("library") },
      { id: "s:lexicon", label: "Lexicon", icon: "lexicon", run: () => app.openSurface("lexicon") },
      { id: "s:voice", label: "Voice — how you write", icon: "voice", run: () => app.openSurface("voice") },
      { id: "s:think", label: "Think", icon: "think", run: () => app.openSurface("think") },
      { id: "s:settings", label: "Settings", icon: "settings", run: () => app.openSurface("settings") },
      { id: "s:board", label: "Board", icon: "frame", run: () => void app.openBoard() },
      { id: "s:cultivate", label: "Develop", icon: "sprout", run: () => app.openSurface("cultivate") },
      { id: "s:practice", label: "Practice", icon: "loop", run: () => app.openSurface("practice") },
      { id: "s:input", label: "Input — YouTube, Essays, Books", icon: "play", run: () => app.openSurface("input") },
      { id: "s:books", label: "Input — Books & highlights", icon: "bookOpen", run: () => { writeInputSource("books"); app.openSurface("input"); } },
      { id: "s:wizard", label: "Guided flow wizard", icon: "spark", run: () => app.openSurface("wizard") },
      { id: "s:reader", label: "Reader — ways through streams", icon: "frame", run: () => app.openSurface("reader") },
    ];
    for (const s of surfaces) {
      if (tokens.length && !matches(s.label, tokens)) continue;
      out.push({ id: s.id, group: "Surfaces", label: s.label, icon: s.icon, run: s.run });
    }

    const splitActions: Array<{ id: string; label: string; icon: IconName; keys?: string[]; run: () => void }> =
      app.splitKey === null
        ? [
            {
              id: "a:split-right",
              label: "Split right — open active tab to the right",
              icon: "split",
              keys: ["Ctrl", "\\"],
              run: app.toggleSplitRight,
            },
          ]
        : [{ id: "a:split-close", label: "Close split", icon: "split", keys: ["Ctrl", "\\"], run: app.clearSplit }];

    const actions: Array<{ id: string; label: string; icon: IconName; keys?: string[]; run: () => void; when?: boolean }> = [
      ...splitActions,
      ...(app.canGoBack ? [{ id: "a:back", label: "Go back", icon: "arrowLeft", keys: ["Alt", "←"], run: app.goBack }] : []),
      ...(app.canGoForward ? [{ id: "a:forward", label: "Go forward", icon: "arrowRight", keys: ["Alt", "→"], run: app.goForward }] : []),
      { id: "a:new", label: "New stream", icon: "plus", keys: ["N"], run: () => void app.newNote() },
      {
        id: "a:capture",
        label: "Capture a field sheet",
        icon: "capture",
        run: () => {
          app.openSurface("library");
          window.setTimeout(() => window.dispatchEvent(new CustomEvent("aswattha:open-capture")), 60);
        },
      },
      {
        id: "a:shelf-spin",
        label: "Shelf Spin — read a shelf photo",
        icon: "camera",
        run: () => {
          app.openSurface("library");
          window.setTimeout(() => window.dispatchEvent(new CustomEvent("aswattha:open-shelf-spin")), 60);
        },
      },
      {
        id: "a:version",
        label: "Save version",
        icon: "save",
        keys: ["Ctrl", "S"],
        run: () => {
          if (app.focusedTab.kind === "note" && app.focusedTab.noteId) {
            const id = app.focusedTab.noteId;
            window.dispatchEvent(new CustomEvent("aswattha:save-version", { detail: id }));
          } else {
            app.toast("Open a stream first to save a version");
          }
        },
      },
      {
        id: "a:history",
        label: "Open history",
        icon: "history",
        keys: ["Ctrl", "H"],
        run: () => {
          const noteId = app.focusedTab.kind === "note" ? app.focusedTab.noteId : app.recentNoteIds[0];
          if (noteId) app.openHistory(noteId);
          else app.toast("Open a stream first to see its history");
        },
      },
      {
        id: "a:theme",
        label: app.theme === "night" ? "Switch to day" : "Switch to night",
        icon: app.theme === "night" ? "sun" : "moon",
        run: () => {
          const next = app.theme === "night" ? "day" : "night";
          app.toggleTheme();
          void w12.updateSettings({ theme_mode: next });
        },
      },
      {
        id: "a:canopy",
        label: "Show in Canopy",
        icon: "explore",
        run: () => {
          const noteId = app.activeTab.kind === "note" ? app.activeTab.noteId : app.recentNoteIds[0];
          if (noteId) app.showInCanopy(noteId);
          else app.openSurface("explore");
        },
      },
      { id: "a:sidebar", label: "Toggle sidebar", icon: "sidebar", keys: ["Ctrl", "B"], run: app.toggleSidebar },
      {
        id: "a:panel",
        label: "Toggle side panel",
        icon: "rail",
        keys: ["Ctrl", "."],
        run: () => {
          if (app.focusedTab.kind === "note") app.toggleRail(app.rail.tab);
        },
      },
      { id: "a:zin", label: "Zoom in", icon: "plus", keys: ["Ctrl", "="], run: app.zoomIn },
      { id: "a:zout", label: "Zoom out", icon: "minimize", keys: ["Ctrl", "−"], run: app.zoomOut },
      { id: "a:zreset", label: "Reset zoom", icon: "frame", keys: ["Ctrl", "0"], run: app.resetZoom },
      { id: "a:sync", label: "Sync now", icon: "sync", run: () => void w12.syncNow() },
    ];
    for (const a of actions) {
      if (tokens.length && !matches(a.label, tokens)) continue;
      out.push({ id: a.id, group: "Actions", label: a.label, icon: a.icon, keys: a.keys, run: a.run });
    }

    // W117 — each enabled plugin's commands, grouped under the plugin's name.
    const runPlugin = (command: PluginCommand) => {
      void runPluginCommand(command, {
        notes: app.notes.map((n) => ({ id: n.id, title: n.title })),
        activeNoteId: app.focusedTab.kind === "note" ? (app.focusedTab.noteId ?? null) : null,
        openNote: (id, title) => app.openNote(id, title),
        createNote: async ({ title, body }) => {
          await app.newNote({ title, body });
        },
        insertIntoStream: async (noteId, text) => {
          const paragraphs = text
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean);
          const tree = await app.backend.thought.tree(noteId);
          let index = countBlocks(tree.roots);
          for (const paragraph of paragraphs) {
            await app.backend.thought.insertBlock(noteId, index, paragraph);
            index += 1;
          }
          window.dispatchEvent(new CustomEvent("aswattha:stream-inserted", { detail: noteId }));
        },
        openUrl: (url) => {
          if (moduleOn(vaultKey, "internet")) app.openSurface("internet", url);
          else void openExternal(url);
        },
        toast: (text, kind) => app.toast(text, kind),
      });
    };
    for (const plugin of plugins) {
      if (pluginPrefs[plugin.id] !== true) continue;
      for (const command of plugin.commands) {
        const hay = `${plugin.name} ${plugin.id} ${command.title} ${command.id} ${command.kind} plugin`.toLowerCase();
        if (tokens.length && !tokens.every((t) => hay.includes(t))) continue;
        out.push({
          id: `plugin:${plugin.id}:${command.id}`,
          group: plugin.name,
          label: command.title,
          sub: plugin.name,
          icon: pluginIcon(command.kind),
          run: () => runPlugin(command),
        });
      }
    }
    return out;
  }, [app, w12, query, hits, plugins, pluginPrefs, vaultKey]);

  useEffect(() => {
    setSel((s) => Math.min(Math.max(0, s), Math.max(0, items.length - 1)));
  }, [items.length]);

  useLayoutEffect(() => {
    if (!open) return;
    const list = listRef.current;
    if (!list) return;
    if (sel === 0) {
      list.scrollTop = 0;
      return;
    }
    const row = list.querySelector<HTMLElement>(".pal-item.sel");
    if (!row) return;
    const listRect = list.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const rowTop = rowRect.top - listRect.top + list.scrollTop;
    const rowBottom = rowRect.bottom - listRect.top + list.scrollTop;
    const next = nearestScrollTop(list.scrollTop, list.clientHeight, rowTop, rowBottom, PALETTE_ROW_PADDING);
    if (next !== list.scrollTop) list.scrollTop = next;
  }, [open, sel, query]);

  if (!open) return null;

  const close = () => app.setPaletteOpen(false);
  const runItem = (item: Item | undefined) => {
    if (!item) return;
    close();
    item.run();
  };
  const pageSize = () => {
    const list = listRef.current;
    if (!list) return 5;
    const rowHeight = list.querySelector<HTMLElement>(".pal-item")?.offsetHeight ?? 38;
    return Math.max(1, Math.floor(list.clientHeight / rowHeight) - 1);
  };

  let lastGroup = "";
  return (
    <div
      className="scrim show"
      aria-hidden={false}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-label="Command palette"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setSel((s) => movePaletteSelection(s, items.length, "next"));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSel((s) => movePaletteSelection(s, items.length, "prev"));
          } else if (e.key === "Home") {
            e.preventDefault();
            setSel((s) => movePaletteSelection(s, items.length, "first"));
          } else if (e.key === "End") {
            e.preventDefault();
            setSel((s) => movePaletteSelection(s, items.length, "last"));
          } else if (e.key === "PageDown") {
            e.preventDefault();
            setSel((s) => movePaletteSelection(s, items.length, "page-next", pageSize()));
          } else if (e.key === "PageUp") {
            e.preventDefault();
            setSel((s) => movePaletteSelection(s, items.length, "page-prev", pageSize()));
          } else if (e.key === "Enter") {
            e.preventDefault();
            runItem(items[sel]);
          }
        }}
      >
        <div className="pal-in">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            type="text"
            placeholder="Type a command or search streams…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSel(0);
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="pal-list" ref={listRef}>
          {items.length === 0 ? (
            <div className="pal-empty">Nothing matches “{query.trim()}”.</div>
          ) : (
            items.map((item, i) => {
              const header = item.group !== lastGroup ? item.group : null;
              lastGroup = item.group;
              return (
                <div key={item.id}>
                  {header && <div className="pal-group">{header}</div>}
                  <button
                    className={`pal-item ${i === sel ? "sel" : ""}`}
                    onMouseMove={() => setSel((s) => (s === i ? s : i))}
                    onClick={() => runItem(item)}
                  >
                    {item.icon ? <Icon name={item.icon} size={16} /> : <span className="pi-dot" style={{ ["--c" as string]: item.dot ?? "var(--faint)" }} />}
                    <span className="pi-label">{item.label}</span>
                    <span className="pi-sub">
                      {item.sub && <span>{item.sub}</span>}
                      {item.keys?.map((k) => <kbd key={k}>{k}</kbd>)}
                    </span>
                  </button>
                </div>
              );
            })
          )}
        </div>
        <div className="pal-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}

export const Palette = memo(PaletteImpl);
