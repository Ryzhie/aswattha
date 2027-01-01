import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { autocompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history as cmHistory, historyKeymap } from "@codemirror/commands";
import { streamMarkdown } from "../lib/cm/markdown";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import {
  livePreview,
  livePreviewConfig,
  livePreviewHandlers,
  refreshPreview,
} from "../lib/cm/livePreview";
import { linkShortcut, markdownKeymap } from "../lib/cm/markdownKeys";
import {
  applyLink as cmApplyLink,
  clearMarks as cmClearMarks,
  toggleHighlight,
  toggleMark,
} from "../lib/cm/marks";
import { wikilinkCompletionSource } from "../lib/cm/wikilinks";
import { activeMarksAt, type MarkActive } from "../editor/marks";
import { MarkToolbar } from "../editor/MarkToolbar";
import {
  breadcrumbOf,
  clockTime,
  dayLabel,
  fmt,
  noteState,
  STATE_HUE,
  STATE_LABEL,
  timeAgo,
  wordsIn,
} from "../lib/format";
import { Icon } from "../lib/icons";
import { stripMarkdown } from "../lib/markdown";
import { StateChipEditor } from "../zettel/NoteStatePanel";
import { Relations, RelationsRailSection } from "../zettel/Relations";
import { BlockRail } from "../history/BlockRail";
import { NoteTags } from "../components/TagEditor";
import { extractInlineTags } from "../lib/tags";
import { HoldButton } from "../history/HoldButton";
import { ThoughtEditor } from "../editor/ThoughtEditor";
import { openNoteOnBoard } from "../canvas/noteBoard";
import { LocalGraph } from "../note/LocalGraph";
import { VoicePanel } from "../voice/VoicePanel";
import { lexiconHighlight, lexiconRefresh } from "../editor/lexiconCm";
import { useLexiconHighlight } from "../editor/lexiconDeco";
import { useApp } from "../state/store";
import { useW12 } from "../sync/SyncProvider";
import type {
  Backlink,
  HistoryView,
  LinkRef,
  Moment,
  NoteRead,
  NoteSummary,
  NoteView,
} from "../lib/types";

export { HoldButton };

interface PopoverState {
  blockId: string;
  moment: Moment;
  x: number;
  y: number;
}

function resolveInNotes(target: string, notes: NoteSummary[]): NoteSummary | null {
  const t = target.trim().toLowerCase();
  if (!t) return null;
  return (
    notes.find((n) => n.id === target) ??
    notes.find((n) => n.title.toLowerCase() === t) ??
    notes.find((n) => n.aliases.some((a) => a.toLowerCase() === t)) ??
    notes.find((n) => n.path.toLowerCase() === t || n.path.toLowerCase() === `notes/${t}.md`) ??
    notes.find((n) => n.path.replace(/\.md$/, "").split("/").pop()?.toLowerCase() === t) ??
    null
  );
}

function NoteRail({
  noteId,
  meta,
  backlinks,
  links,
  history,
  words,
  body,
  onClose,
  onRestoreVersion,
  onSaveVersion,
}: {
  noteId: string;
  meta: NoteView;
  backlinks: Backlink[];
  links: LinkRef[];
  history: HistoryView | null;
  words: number;
  body: string;
  onClose: () => void;
  onRestoreVersion: (versionId: string) => Promise<void>;
  onSaveVersion: () => Promise<void>;
}) {
  const app = useApp();
  const tab = app.rail.tab;
  const state = noteState(meta);
  const versions = history?.note_moments ?? [];
  const [saving, setSaving] = useState(false);

  return (
    <aside className="rail" aria-label="This stream">
      <div className="rail-tabs">
        <button className={`rail-tab ${tab === "note" ? "active" : ""}`} onClick={() => app.setRail({ open: true, tab: "note" })}>
          This stream
        </button>
        <button className={`rail-tab ${tab === "history" ? "active" : ""}`} onClick={() => app.setRail({ open: true, tab: "history" })}>
          History
        </button>
        <button className={`rail-tab ${tab === "graph" ? "active" : ""}`} data-testid="rail-tab-graph" onClick={() => app.setRail({ open: true, tab: "graph" })}>
          Graph
        </button>
        <button className="icon-btn sm rail-close" onClick={onClose} aria-label="Close rail">
          <Icon name="close" size={11} />
        </button>
      </div>
      <div className={`rail-body ${tab === "graph" ? "rail-body-graph" : ""}`}>
        {tab === "graph" ? (
          <LocalGraph noteId={noteId} meta={meta} links={links} backlinks={backlinks} body={body} />
        ) : tab === "note" ? (
          <>
            <div className="rail-section">
              <span className="state-chip" data-s={STATE_HUE[state]}>
                <i />
                <span>{STATE_LABEL[state]}</span>
              </span>
              <div className="rail-counts">
                <div className="rail-count">
                  <b>{fmt(backlinks.length)}</b>
                  <span>links in</span>
                </div>
                <div className="rail-count">
                  <b>{fmt(links.length)}</b>
                  <span>links out</span>
                </div>
                <div className="rail-count">
                  <b>{fmt(words)}</b>
                  <span>words</span>
                </div>
                <div className="rail-count">
                  <b>{fmt(versions.length)}</b>
                  <span>versions</span>
                </div>
              </div>
            </div>
            <div className="rail-section zt-rail-actions">
              <button className="pill-ghost" onClick={() => app.openSurface("cultivate", meta.id)}>
                <Icon name="sprout" size={12} />
                Cultivate this stream
              </button>
              <button className="pill-ghost" onClick={() => app.openSurface("reader", meta.id)}>
                <Icon name="frame" size={12} />
                Read from here
              </button>
            </div>
            <div className="rail-section">
              <h4>Links in</h4>
              {backlinks.length === 0 ? (
                <div className="rail-empty">Nothing links here yet.</div>
              ) : (
                backlinks.map((b) => (
                  <button key={b.from_id} className="rail-link" onClick={() => app.openNote(b.from_id)}>
                    <i />
                    {b.from_title}
                  </button>
                ))
              )}
            </div>
            <div className="rail-section">
              <h4>Links out</h4>
              {links.length === 0 ? (
                <div className="rail-empty">No links yet. Type [[ to connect a note.</div>
              ) : (
                links.map((l, i) => {
                  const target = (l.to_id ? app.notes.find((n) => n.id === l.to_id) : null) ?? resolveInNotes(l.target, app.notes);
                  if (target) {
                    return (
                      <button key={`${l.target}-${i}`} className="rail-link" onClick={() => app.openNote(target.id)}>
                        <i style={{ ["--c" as string]: "var(--sky)" }} />
                        {target.title}
                      </button>
                    );
                  }
                  return (
                    <button key={`${l.target}-${i}`} className="rail-link" onClick={() => void app.newNote({ title: l.target })} title={`Create “${l.target}”`}>
                      <i style={{ ["--c" as string]: "var(--faint)" }} />
                      {l.target} <span className="faint" style={{ marginLeft: "auto", fontSize: "var(--fs-label)" }}>create</span>
                    </button>
                  );
                })
              )}
            </div>
            <RelationsRailSection note={meta} extra={meta.extra} />
          </>
        ) : (
          <div className="rail-section">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <h4 style={{ margin: 0 }}>Versions</h4>
              <button
                className="pill-ink"
                style={{ height: 26, padding: "0 11px", fontSize: "var(--fs-label)" }}
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  await onSaveVersion();
                  setSaving(false);
                }}
              >
                {saving ? "Saving…" : "Save version"}
              </button>
            </div>
            {versions.length === 0 ? (
              <div className="rail-empty">No earlier versions yet. Save one before your next big edit.</div>
            ) : (
              versions.map((v) => (
                <div className="version-row" key={v.id}>
                  <span className={`version-dot ${v.kind}`} />
                  <div className="version-main">
                    <div className="version-label">
                      {v.kind === "manual" ? v.label ?? "Saved version" : v.label === "initial" ? "First version" : v.label ? `Quiet · ${v.label}` : "Quiet save"}
                    </div>
                    <div className="version-meta">
                      {dayLabel(v.created_at)} · {clockTime(v.created_at)} · {v.entries.length} notes
                    </div>
                  </div>
                  <HoldButton label="Restore" holdingLabel="Restoring…" onComplete={() => onRestoreVersion(v.id)} />
                </div>
              ))
            )}
            <div className="rail-empty" style={{ marginTop: 12 }}>
              Restoring saves now first. History is append-only — nothing is truncated.
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

export function NoteEditor({ noteId, active }: { noteId: string; active: boolean }) {
  const app = useApp();
  const w12 = useW12();
  const lx = useLexiconHighlight(active);
  const lxRef = useRef(lx);
  lxRef.current = lx;
  const appRef = useRef(app);
  appRef.current = app;
  const notesRef = useRef(app.notes);
  notesRef.current = app.notes;

  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<NoteView | null>(null);
  const [title, setTitle] = useState("");
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [links, setLinks] = useState<LinkRef[]>([]);
  const [history, setHistory] = useState<HistoryView | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [markdown, setMarkdown] = useState("");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [savedAt, setSavedAt] = useState(Date.now());
  // W52 — one editing surface: the thought stream. The raw Markdown view is gone.
  const [mode] = useState<"stream" | "source">("stream");
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [selRect, setSelRect] = useState<{ left: number; top: number; bottom: number } | null>(null);
  const [markActive, setMarkActive] = useState<MarkActive>({
    bold: false,
    italic: false,
    strikethrough: false,
    underline: false,
    code: false,
    link: false,
    highlight: null,
    color: null,
    linkUrl: null,
  });
  const [linkSignal, setLinkSignal] = useState(0);
  const [focusMode, setFocusMode] = useState(false);
  const [streamStats, setStreamStats] = useState<{ blocks: number; branches: number } | null>(null);
  const [editorEpoch, setEditorEpoch] = useState(0);

  const editorHost = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);
  const latestBody = useRef("");
  const dirtyRef = useRef(false);
  const editSeq = useRef(0);
  const suppressRef = useRef(false);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const markdownTimer = useRef<number | null>(null);
  const graphTimer = useRef<number | null>(null);
  const saveNowRef = useRef<() => Promise<boolean>>(async () => true);

  // Load the note + history whenever the note id changes.
  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setError(null);
    if (markdownTimer.current) {
      window.clearTimeout(markdownTimer.current);
      markdownTimer.current = null;
    }
    if (graphTimer.current) {
      window.clearTimeout(graphTimer.current);
      graphTimer.current = null;
    }
    (async () => {
      try {
        const [read, hist] = await Promise.all([
          appRef.current.backend.readNote(noteId),
          appRef.current.backend.history(noteId),
        ]);
        if (cancelled) return;
        setMeta(read.note);
        setTitle(read.note.title);
        setBacklinks(read.backlinks);
        setLinks(read.links);
        setHistory(hist);
        setMarkdown(read.markdown);
        latestBody.current = read.markdown;
        dirtyRef.current = false;
        setDirty(false);
        setSaving(false);
        setSaveFailed(false);
        setSavedAt(Date.now());
        setLoaded(true);
        if (read.note.title === "Untitled") {
          requestAnimationFrame(() => titleRef.current?.select());
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [noteId]);

  const saveNow = useCallback(async (): Promise<boolean> => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (savingRef.current) {
      pendingSaveRef.current = true;
      return true;
    }
    if (!dirtyRef.current) return true;
    const seq = editSeq.current;
    const body = latestBody.current;
    savingRef.current = true;
    setSaving(true);
    let res: Awaited<ReturnType<typeof appRef.current.saveNote>> = null;
    try {
      res = await appRef.current.saveNote(noteId, body);
    } finally {
      savingRef.current = false;
    }
    setSaving(false);
    if (!res) {
      // Keep the note dirty and retry: never let a failed write look saved.
      setSaveFailed(true);
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
      retryTimer.current = window.setTimeout(() => {
        retryTimer.current = null;
        void saveNowRef.current();
      }, 2500);
      return false;
    }
    setSaveFailed(false);
    if (seq === editSeq.current) {
      dirtyRef.current = false;
      setDirty(false);
    }
    setMeta((m) => (m ? { ...m, ...res.note } : m));
    setSavedAt(Date.now());
    window.dispatchEvent(new CustomEvent("aswattha:note-changed", { detail: noteId }));
    // The rail is the only consumer of backlinks/links/versions; refresh those
    // lazily instead of paying two more IPC round-trips on every autosave.
    if (appRef.current.rail.open) {
      try {
        const [hist, fresh] = await Promise.all([
          appRef.current.backend.history(noteId),
          appRef.current.backend.readNote(noteId),
        ]);
        setHistory(hist);
        setLinks(fresh.links);
        setBacklinks(fresh.backlinks);
      } catch {
        /* history / link refresh is best-effort */
      }
    }
    window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: { noteId } }));
    if (pendingSaveRef.current) {
      pendingSaveRef.current = false;
      if (dirtyRef.current) {
        if (saveTimer.current) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
          saveTimer.current = null;
          void saveNowRef.current();
        }, 400);
      }
    }
    return true;
  }, [noteId]);
  saveNowRef.current = saveNow;

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void saveNowRef.current();
    }, 500);
  }, [saveNow]);

  useEffect(() => {
    try {
      localStorage.setItem("aswattha.editorMode", mode);
    } catch {
      /* ignore */
    }
  }, [mode]);

  const onChange = useCallback(
    (text: string) => {
      latestBody.current = text;
      dirtyRef.current = true;
      editSeq.current++;
      setDirty(true);
      if (markdownTimer.current) window.clearTimeout(markdownTimer.current);
      markdownTimer.current = window.setTimeout(() => {
        markdownTimer.current = null;
        setMarkdown(latestBody.current);
      }, 160);
      scheduleSave();
    },
    [scheduleSave],
  );
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const openWikilink = useCallback(async (target: string) => {
    const t = target.trim();
    if (!t) return;
    const found = resolveInNotes(t, notesRef.current);
    if (found) {
      appRef.current.openNote(found.id);
      return;
    }
    try {
      const resolved = await appRef.current.backend.resolveNote(t);
      if (resolved) {
        appRef.current.upsertNote(resolved);
        appRef.current.openNote(resolved.id, resolved.title);
        return;
      }
    } catch {
      /* fall through and create */
    }
    const created = await appRef.current.newNote({ title: t });
    if (created) appRef.current.toast(`Created “${created.title}”`, "ok");
  }, []);
  const openWikilinkRef = useRef(openWikilink);
  openWikilinkRef.current = openWikilink;

  // Create the CodeMirror view once the note has loaded (Source mode only).
  useEffect(() => {
    if (!loaded || mode !== "source") return;
    const host = editorHost.current;
    if (!host || viewRef.current) return;
    const state = EditorState.create({
      doc: latestBody.current,
      extensions: [
        cmHistory(),
        Prec.highest(keymap.of(markdownKeymap)),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        streamMarkdown,
        EditorView.lineWrapping,
        autocompletion({
          override: [wikilinkCompletionSource(() => notesRef.current)],
          activateOnTyping: true,
          icons: false,
          maxRenderedOptions: 12,
          closeOnBlur: true,
        }),
        livePreviewConfig.of({
          isResolved: (target) => resolveInNotes(target, notesRef.current) !== null,
          openLink: (target) => {
            void openWikilinkRef.current(target);
          },
        }),
        livePreview,
        livePreviewHandlers,
        linkShortcut(() => setLinkSignal((v) => v + 1)),
        lexiconHighlight(
          () => (lxRef.current.enabled ? lxRef.current.matcher : null),
          (id) => lxRef.current.openWord(id),
        ),
        placeholder("Start anywhere."),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !suppressRef.current) onChangeRef.current(u.state.doc.toString());
          if (u.selectionSet || u.docChanged || u.focusChanged) {
            const sel = u.state.selection.main;
            const active = document.activeElement as HTMLElement | null;
            const inToolbar = !!active?.closest?.(".ts-toolbar");
            if (sel.empty || (!u.view.hasFocus && !inToolbar)) {
              setSelRect(null);
            } else {
              const a = u.view.coordsAtPos(sel.from);
              const b = u.view.coordsAtPos(sel.to);
              if (!a || !b) {
                setSelRect(null);
              } else {
                setSelRect({
                  left: (a.left + b.right) / 2,
                  top: Math.min(a.top, b.top),
                  bottom: Math.max(a.bottom, b.bottom),
                });
                setMarkActive(activeMarksAt(u.state.doc.toString(), sel.from, sel.to));
              }
            }
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    if (import.meta.env.DEV) (window as unknown as { __cmView?: EditorView }).__cmView = view;
    return () => {
      view.destroy();
      viewRef.current = null;
      if (import.meta.env.DEV && (window as unknown as { __cmView?: EditorView }).__cmView === view) {
        delete (window as unknown as { __cmView?: EditorView }).__cmView;
      }
    };
  }, [loaded, mode]);

  // Re-decorate lexicon words when the index loads or the setting changes.
  useEffect(() => {
    const view = viewRef.current;
    if (view) view.dispatch({ effects: lexiconRefresh.of(null) });
  }, [lx.matcher]);

  // Re-evaluate wikilink resolution when the notes list changes.
  useEffect(() => {
    if (!loaded) return;
    viewRef.current?.dispatch({ effects: refreshPreview.of(null) });
  }, [app.notes, loaded]);

  // Keep the open note's title/path in sync when the sidebar renames it or
  // its folder — the tab stays open and the breadcrumb follows the file.
  useEffect(() => {
    const summary = app.notes.find((n) => n.id === noteId);
    if (!summary) return;
    setMeta((m) => {
      if (!m) return m;
      if (m.title === summary.title && m.path === summary.path && m.aliases.join("\u0000") === summary.aliases.join("\u0000")) return m;
      return { ...m, title: summary.title, path: summary.path, aliases: summary.aliases };
    });
    if (document.activeElement !== titleRef.current) setTitle(summary.title);
  }, [app.notes, noteId]);

  // Focus the editor when a note becomes the active tab so you can type at once.
  useEffect(() => {
    if (!active || !loaded || !meta) return;
    if (meta.title === "Untitled") return;
    const id = requestAnimationFrame(() => viewRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [active, loaded, meta?.id]);

  // Flush on unmount.
  useEffect(() => {
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
      if (markdownTimer.current) window.clearTimeout(markdownTimer.current);
      if (graphTimer.current) window.clearTimeout(graphTimer.current);
      if (dirtyRef.current) {
        void appRef.current.saveNote(noteId, latestBody.current);
      }
    };
  }, [noteId]);

  // Publish word count / save state to the status bar.
  const words = useMemo(() => wordsIn(stripMarkdown(markdown)), [markdown]);
  const inlineTags = useMemo(() => extractInlineTags(markdown), [markdown]);
  useEffect(() => {
    if (!loaded || !meta) return;
    appRef.current.setNoteStatus({
      noteId,
      words,
      saving,
      dirty,
      failed: saveFailed,
      savedAt,
      backlinks: backlinks.length,
      versions: history?.note_moments.length ?? 0,
    });
  }, [loaded, meta, noteId, words, saving, dirty, saveFailed, savedAt, backlinks.length, history]);
  useEffect(() => {
    return () => {
      appRef.current.setNoteStatus(null);
    };
  }, [noteId]);

  // Close the moment popover on outside clicks.
  useEffect(() => {
    if (!popover) return;
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest(".moment-pop") || target?.closest(".rail-dot")) return;
      setPopover(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [popover]);

  const applyExternal = useCallback((read: NoteRead) => {
    suppressRef.current = true;
    const view = viewRef.current;
    if (view) {
      const cur = view.state.doc.toString();
      if (cur !== read.markdown) {
        view.dispatch({ changes: { from: 0, to: cur.length, insert: read.markdown }, selection: { anchor: 0 } });
      }
    }
    suppressRef.current = false;
    latestBody.current = read.markdown;
    setMarkdown(read.markdown);
    setMeta(read.note);
    setTitle(read.note.title);
    setBacklinks(read.backlinks);
    setLinks(read.links);
    dirtyRef.current = false;
    setDirty(false);
    setSaving(false);
    setSaveFailed(false);
    setSavedAt(Date.now());
    editSeq.current++;
  }, []);

  const reloadHistory = useCallback(async () => {
    try {
      setHistory(await appRef.current.backend.history(noteId));
    } catch {
      /* best effort */
    }
  }, [noteId]);

  const onMetaChanged = useCallback(
    (summary: NoteSummary) => {
      setMeta((m) => (m ? { ...m, ...summary } : m));
      void reloadHistory();
      appRef.current.backend
        .readNote(noteId)
        .then((read) => setMeta((m) => (m ? { ...m, ...read.note } : m)))
        .catch(() => {});
    },
    [noteId, reloadHistory],
  );

  const refreshFromThought = useCallback(async () => {
    try {
      const read = await appRef.current.backend.readNote(noteId);
      applyExternal(read);
      if (appRef.current.rail.open) {
        setHistory(await appRef.current.backend.history(noteId));
      }
      if (graphTimer.current) window.clearTimeout(graphTimer.current);
      graphTimer.current = window.setTimeout(() => {
        graphTimer.current = null;
        void appRef.current.refreshGraph();
        void appRef.current.refreshHome();
      }, 600);
      window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: { noteId } }));
    } catch {
      /* best effort — the stream keeps its own tree */
    }
  }, [applyExternal, noteId]);

  // Tags (and sidebar rename/delete) changed the note on disk: re-read it.
  // Never re-broadcast `aswattha:tags-changed` from here: every open note tab
  // listens to it, so broadcasting would make two tabs reload each other forever.
  const reloadNote = useCallback(async () => {
    try {
      const [read, hist] = await Promise.all([
        appRef.current.backend.readNote(noteId),
        appRef.current.backend.history(noteId),
      ]);
      applyExternal(read);
      setHistory(hist);
      setEditorEpoch((e) => e + 1);
      void appRef.current.refreshGraph();
      void appRef.current.refreshHome();
    } catch {
      /* best effort */
    }
  }, [applyExternal, noteId]);

  // Rewrite the note body (used when removing an inline #tag from the header).
  const rewriteBody = useCallback(
    async (next: string): Promise<boolean> => {
      const res = await appRef.current.saveNote(noteId, next);
      if (!res) return false;
      try {
        const [read, hist] = await Promise.all([
          appRef.current.backend.readNote(noteId),
          appRef.current.backend.history(noteId),
        ]);
        applyExternal(read);
        setHistory(hist);
        setEditorEpoch((e) => e + 1);
        void appRef.current.refreshGraph();
        void appRef.current.refreshHome();
        window.dispatchEvent(new CustomEvent("aswattha:tags-changed", { detail: { noteId } }));
      } catch {
        /* best effort */
      }
      return true;
    },
    [applyExternal, noteId],
  );

  const restoreMoment = useCallback(
    async (blockId: string, momentId: string) => {
      try {
        const read = await appRef.current.backend.restoreMoment(noteId, blockId, momentId);
        applyExternal(read);
        await reloadHistory();
        appRef.current.toast("Restored · the previous text was saved first", "ok");
        void appRef.current.refreshGraph();
        void appRef.current.refreshHome();
        window.dispatchEvent(new CustomEvent("aswattha:note-updated", { detail: { noteId, source: "editor" } }));
      } catch (e) {
        appRef.current.toast(`Could not restore: ${String(e)}`, "error");
      }
    },
    [applyExternal, noteId, reloadHistory],
  );

  const restoreVersion = useCallback(
    async (versionId: string) => {
      try {
        const read = await appRef.current.backend.restoreVersion(noteId, versionId);
        applyExternal(read);
        await reloadHistory();
        appRef.current.toast("Version restored · now was saved first", "ok");
        void appRef.current.refreshGraph();
        void appRef.current.refreshHome();
        window.dispatchEvent(new CustomEvent("aswattha:note-updated", { detail: { noteId, source: "editor" } }));
      } catch (e) {
        appRef.current.toast(`Could not restore version: ${String(e)}`, "error");
      }
    },
    [applyExternal, noteId, reloadHistory],
  );

  const saveVersionNow = useCallback(async () => {
    await saveNow();
    const moment = await appRef.current.saveVersion(noteId);
    if (moment) {
      await reloadHistory();
      appRef.current.toast(`Version saved · ${clockTime(moment.created_at)}`, "ok");
      window.dispatchEvent(new CustomEvent("aswattha:note-updated", { detail: { noteId, source: "editor" } }));
    }
  }, [noteId, reloadHistory, saveNow]);

  useEffect(() => {
    const handler = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id === noteId) void saveVersionNow();
    };
    window.addEventListener("aswattha:save-version", handler);
    return () => window.removeEventListener("aswattha:save-version", handler);
  }, [noteId, saveVersionNow]);

  // Tags renamed or deleted from the sidebar touch every note that carried them.
  // Events carrying a noteId are local to that note's own editor (already
  // applied there); only vault-wide events (no noteId) need a reload here.
  useEffect(() => {
    const onTags = (e: Event) => {
      const detail = (e as CustomEvent<{ noteId?: string }>).detail;
      if (detail?.noteId) return;
      void reloadNote();
    };
    window.addEventListener("aswattha:tags-changed", onTags);
    return () => window.removeEventListener("aswattha:tags-changed", onTags);
  }, [noteId, reloadNote]);

  // Another surface (History) changed this note: restore/lens/take switch.
  useEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent<{ noteId?: string; source?: string }>).detail;
      if (!detail || detail.noteId !== noteId || detail.source === "editor") return;
      try {
        const [read, hist] = await Promise.all([
          appRef.current.backend.readNote(noteId),
          appRef.current.backend.history(noteId),
        ]);
        applyExternal(read);
        setHistory(hist);
      } catch {
        /* best effort — the editor keeps its buffer if the refresh fails */
      }
    };
    window.addEventListener("aswattha:note-updated", handler);
    return () => window.removeEventListener("aswattha:note-updated", handler);
  }, [noteId, applyExternal]);

  // Opening the rail fetches the backlinks/links/versions it displays.
  const railOpen = app.rail.open;
  useEffect(() => {
    if (!railOpen || !loaded) return;
    let cancelled = false;
    void (async () => {
      try {
        const [hist, fresh] = await Promise.all([
          appRef.current.backend.history(noteId),
          appRef.current.backend.readNote(noteId),
        ]);
        if (cancelled) return;
        setHistory(hist);
        setLinks(fresh.links);
        setBacklinks(fresh.backlinks);
      } catch {
        /* best effort */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [railOpen, loaded, noteId]);

  // Focus mode (framework §16.2): dim everything outside the active chain.
  useEffect(() => {
    setFocusMode(false);
  }, [noteId]);

  useEffect(() => {
    if (mode !== "stream") {
      document.documentElement.dataset.focus = "off";
      return;
    }
    document.documentElement.dataset.focus = focusMode ? "on" : "off";
    return () => {
      document.documentElement.dataset.focus = "off";
    };
  }, [focusMode, mode]);

  useEffect(() => {
    const onStats = (e: Event) => {
      const d = (e as CustomEvent<{ noteId?: string; blocks?: number; branches?: number }>).detail;
      if (d && d.noteId === noteId) setStreamStats({ blocks: d.blocks ?? 0, branches: d.branches ?? 0 });
    };
    window.addEventListener("aswattha:stream-stats", onStats);
    return () => window.removeEventListener("aswattha:stream-stats", onStats);
  }, [noteId]);

  useEffect(() => {
    setStreamStats(null);
  }, [noteId, mode]);

  useEffect(() => {
    const onHighlight = () => {
      if (mode === "source" && viewRef.current) toggleHighlight(viewRef.current, "amber");
    };
    window.addEventListener("aswattha:highlight-amber", onHighlight);
    return () => window.removeEventListener("aswattha:highlight-amber", onHighlight);
  }, [mode]);

  const toggleFocusMode = () => {
    const next = !focusMode;
    setFocusMode(next);
    app.toast(next ? "Focus mode · only the active chain stays lit" : "Focus mode off");
  };

  const commitTitle = async () => {
    if (!meta) return;
    const next = title.trim();
    if (!next) {
      setTitle(meta.title);
      return;
    }
    if (next === meta.title) return;
    const ok = await appRef.current.renameNote(noteId, next);
    if (ok) {
      setMeta((m) => (m ? { ...m, title: next } : m));
      appRef.current.toast("Renamed", "ok");
    } else {
      setTitle(meta.title);
    }
  };

  if (error) {
    return (
      <div className="note-wrap">
        <div className="note-notice">Could not open this stream: {error}</div>
      </div>
    );
  }

  if (!loaded || !meta) {
    return (
      <div className="note-wrap">
        <div className="t-mono faint">opening stream…</div>
      </div>
    );
  }

  const crumbs = breadcrumbOf(meta.path);

  return (
    <div className="note-layout">
      <div className="note-scroll">
        <div className="note-wrap">
          <div className="crumb">
            {crumbs.slice(0, -1).map((c, i) => (
              <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <b>{c}</b>
                <span>/</span>
              </span>
            ))}
            <span>{crumbs[crumbs.length - 1]}</span>
          </div>
          <input
            ref={titleRef}
            className="note-title-input"
            value={title}
            placeholder="Untitled"
            spellCheck={false}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void commitTitle()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                (e.target as HTMLInputElement).blur();
              } else if (e.key === "Escape") {
                setTitle(meta.title);
                (e.target as HTMLInputElement).blur();
              }
            }}
            aria-label="Stream title"
          />
          <div className="props">
            <StateChipEditor note={meta} extra={meta.extra} body={markdown} onChanged={onMetaChanged} />
            <NoteTags
              noteId={noteId}
              tags={meta.tags}
              inlineTags={inlineTags}
              markdown={markdown}
              onTagsSaved={(summary) => setMeta((m) => (m ? { ...m, ...summary } : m))}
              onReload={reloadNote}
              onFlush={saveNow}
              onRewriteBody={rewriteBody}
            />
            {mode === "stream" && streamStats && (
              <span
                className="stream-chip"
                data-testid="stream-chip"
                title="Every sentence is a note; branches are children of a note"
              >
                {streamStats.blocks} notes · {streamStats.branches} {streamStats.branches === 1 ? "branch" : "branches"}
              </span>
            )}
            <span className="prop-meta">updated {timeAgo(meta.updated_ms)}</span>
            <span className="prop-right">
              <span className="editor-mode" role="group" aria-label="Editor mode">
                <button
                  className="on"
                  data-mode="stream"
                  title="Thought stream — sentences as a tree"
                >
                  Stream
                </button>
              </span>
              <button
                className="pill-ghost"
                data-testid="note-edgeless"
                onClick={() => void openNoteOnBoard(app, noteId)}
                title="Open this stream on an edgeless board"
              >
                <Icon name="frame" size={13} />
                Edgeless
              </button>
              <button
                className={`pill-ghost ${app.rail.open && app.rail.tab === "graph" ? "on" : ""}`}
                data-testid="note-graph-btn"
                aria-pressed={app.rail.open && app.rail.tab === "graph"}
                onClick={() => app.toggleRail("graph")}
                title="Local graph (Ctrl+Shift+G)"
              >
                <Icon name="explore" size={13} />
                Graph
              </button>
              <button className="pill-ghost" onClick={() => app.openSurface("reader", noteId)} title="Read over streams from here">
                <Icon name="frame" size={13} />
                Read
              </button>
              <button className="pill-ghost" onClick={() => app.openSurface("cultivate", noteId)} title="Cultivate this stream">
                <Icon name="sprout" size={13} />
                Cultivate
              </button>
              <button
                className="pill-ghost"
                data-testid="note-canopy-btn"
                onClick={() => app.showInCanopy(noteId)}
                title="Show in Canopy — focus this stream's neighbourhood"
              >
                <Icon name="explore" size={13} />
                Canopy
              </button>
              <button
                className={`pill-ghost ${voiceOpen ? "on" : ""}`}
                data-testid="note-voice-btn"
                aria-pressed={voiceOpen}
                onClick={() => setVoiceOpen((v) => !v)}
                title="How it reads — variety, rhythm, repeats and the shape of your words"
              >
                <Icon name="voice" size={13} />
                How it reads
              </button>
              <button
                className={`pill-ghost ${focusMode ? "on" : ""}`}
                data-testid="note-focus-btn"
                aria-pressed={focusMode}
                onClick={toggleFocusMode}
                title="Focus mode — dim everything but the active chain"
              >
                <Icon name="spark" size={13} />
                Focus
              </button>
              <button className="pill-ghost" data-testid="open-history" onClick={() => app.openHistory(noteId)} title="History (Ctrl+H)">
                <Icon name="history" size={13} />
                History
              </button>
              <button
                className="pill-ink"
                data-testid="note-publish-btn"
                onClick={() => w12.openPublish(noteId)}
              >
                <Icon name="publish" size={13} />
                Publish
              </button>
            </span>
          </div>
          <Relations note={meta} extra={meta.extra} body={markdown} dirty={dirty} onChanged={onMetaChanged} />

          <div className={`editor-shell ${mode === "stream" ? "stream-mode" : ""}`}>
            {mode === "stream" ? (
              <ThoughtEditor
                key={`${noteId}:${editorEpoch}`}
                noteId={noteId}
                active={active}
                history={history}
                focusMode={focusMode}
                onChanged={refreshFromThought}
                onShowMoment={(blockId, moment, x, y) => setPopover({ blockId, moment, x, y })}
              />
            ) : (
              <div ref={editorHost} />
            )}
            {mode === "source" && (
              <BlockRail
                noteId={noteId}
                markdown={markdown}
                history={history}
                viewRef={viewRef}
                loaded={loaded}
                onRestoreMoment={restoreMoment}
                onReload={reloadHistory}
              />
            )}
          </div>
          {mode === "source" && meta.block_count === 0 && markdown.trim() === "" && <div className="note-empty-hint">Start anywhere. Markdown, [[wikilinks]], headings — the history rail appears as history builds.</div>}
        </div>
      </div>

      {voiceOpen && (
        <VoicePanel
          noteId={noteId}
          onClose={() => setVoiceOpen(false)}
          onJumpBlock={(blockId) =>
            window.dispatchEvent(new CustomEvent("aswattha:jump-block", { detail: { noteId, blockId } }))
          }
        />
      )}

      {app.rail.open && active && (
        <NoteRail
          noteId={noteId}
          meta={meta}
          backlinks={backlinks}
          links={links}
          history={history}
          words={words}
          body={markdown}
          onClose={() => app.setRail({ open: false, tab: app.rail.tab })}
          onRestoreVersion={restoreVersion}
          onSaveVersion={saveVersionNow}
        />
      )}

      {popover && (
        <div className="moment-pop" style={{ position: "fixed", left: popover.x, top: popover.y }} onClick={(e) => e.stopPropagation()}>
          <div className="mp-head">
            <span className={`mp-kind ${popover.moment.kind}`}>
              <i />
              {popover.moment.kind === "manual"
                ? `Manual${popover.moment.label ? ` · “${popover.moment.label}”` : ""}`
                : `Quiet save${popover.moment.label ? ` · ${popover.moment.label}` : ""}`}
            </span>
            <span className="mp-when">{timeAgo(popover.moment.created_at)}</span>
          </div>
          <div className="mp-text">{popover.moment.text}</div>
          <div className="mp-foot">
            <span className="mp-note">Restore saves now first. Nothing is lost.</span>
            <HoldButton label="Hold to restore" holdingLabel="Restoring…" onComplete={() => restoreMoment(popover.blockId, popover.moment.id)} />
          </div>
        </div>
      )}
      {active && null}
      {selRect &&
        createPortal(
          <MarkToolbar
            rect={selRect}
            existingLinkUrl={markActive.linkUrl}
            active={markActive}
            onApply={(kind, color) => {
              const v = viewRef.current;
              if (!v) return;
              toggleMark(v, kind, color);
              v.focus();
            }}
            onApplyLink={(url) => {
              const v = viewRef.current;
              if (!v) return;
              cmApplyLink(v, url);
              v.focus();
            }}
            onClear={() => {
              const v = viewRef.current;
              if (!v) return;
              cmClearMarks(v);
              v.focus();
            }}
            onClose={() => {
              setSelRect(null);
              viewRef.current?.focus();
            }}
            linkSignal={linkSignal}
          />,
          document.body,
        )}
    </div>
  );
}
