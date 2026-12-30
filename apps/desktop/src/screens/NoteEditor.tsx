import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { autocompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history as cmHistory, historyKeymap } from "@codemirror/commands";
import { markdown as markdownLang, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import {
  livePreview,
  livePreviewConfig,
  livePreviewHandlers,
  refreshPreview,
} from "../lib/cm/livePreview";
import { markdownKeymap } from "../lib/cm/markdownKeys";
import { setTextColor, TEXT_COLORS, toggleEmphasis, toggleHighlight } from "../lib/cm/marks";
import { wikilinkCompletionSource } from "../lib/cm/wikilinks";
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
import { parseBlockSpans, stripMarkdown } from "../lib/markdown";
import { RelationsEditor, StateChipEditor } from "../zettel/NoteStatePanel";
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

export function HoldButton({
  label,
  holdingLabel,
  onComplete,
}: {
  label: string;
  holdingLabel?: string;
  onComplete: () => void | Promise<void>;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | null>(null);
  const start = () => {
    if (holding) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setHolding(false);
      void onComplete();
    }, 600);
  };
  const cancel = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      className={`hold-btn ${holding ? "holding" : ""}`}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      title="Hold for 600 ms"
    >
      <span className="hold-fill" />
      <span>{holding ? holdingLabel ?? label : label}</span>
    </button>
  );
}

interface PopoverState {
  blockId: string;
  moment: Moment;
  x: number;
  y: number;
}

interface RailEntry {
  kind: "manual" | "auto" | "fold";
  moment: Moment;
  count: number;
}

function NoteRail({
  meta,
  backlinks,
  links,
  history,
  words,
  onClose,
  onRestoreVersion,
  onSaveVersion,
}: {
  meta: NoteSummary;
  backlinks: Backlink[];
  links: LinkRef[];
  history: HistoryView | null;
  words: number;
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
    <aside className="rail" aria-label="This note">
      <div className="rail-tabs">
        <button className={`rail-tab ${tab === "note" ? "active" : ""}`} onClick={() => app.setRail({ open: true, tab: "note" })}>
          This note
        </button>
        <button className={`rail-tab ${tab === "history" ? "active" : ""}`} onClick={() => app.setRail({ open: true, tab: "history" })}>
          History
        </button>
        <button className="icon-btn sm rail-close" onClick={onClose} aria-label="Close rail">
          <Icon name="close" size={11} />
        </button>
      </div>
      <div className="rail-body">
        {tab === "note" ? (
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
                Cultivate this note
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
                      {l.target} <span className="faint" style={{ marginLeft: "auto", fontSize: 11 }}>create</span>
                    </button>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <div className="rail-section">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <h4 style={{ margin: 0 }}>Versions</h4>
              <button
                className="pill-ink"
                style={{ height: 26, padding: "0 11px", fontSize: 11.5 }}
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
                      {dayLabel(v.created_at)} · {clockTime(v.created_at)} · {v.entries.length} blocks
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
  const [markdown, setMarkdown] = useState("");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [savedAt, setSavedAt] = useState(Date.now());
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [fmtBubble, setFmtBubble] = useState<{ top: number; left: number; highlight: boolean } | null>(null);
  const [railTops, setRailTops] = useState<Record<number, number>>({});

  const editorHost = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);
  const latestBody = useRef("");
  const dirtyRef = useRef(false);
  const editSeq = useRef(0);
  const suppressRef = useRef(false);

  // Load the note + history whenever the note id changes.
  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setError(null);
    setPopover(null);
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
    if (!dirtyRef.current) return true;
    const seq = editSeq.current;
    const body = latestBody.current;
    setSaving(true);
    const res = await appRef.current.saveNote(noteId, body);
    setSaving(false);
    if (!res) {
      // Keep the note dirty and retry: never let a failed write look saved.
      setSaveFailed(true);
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
      retryTimer.current = window.setTimeout(() => {
        retryTimer.current = null;
        void saveNow();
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
    return true;
  }, [noteId]);

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void saveNow();
    }, 800);
  }, [saveNow]);

  const onChange = useCallback(
    (text: string) => {
      latestBody.current = text;
      setMarkdown(text);
      dirtyRef.current = true;
      editSeq.current++;
      setDirty(true);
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

  // Create the CodeMirror view once the note has loaded.
  useEffect(() => {
    if (!loaded) return;
    const host = editorHost.current;
    if (!host || viewRef.current) return;
    const state = EditorState.create({
      doc: latestBody.current,
      extensions: [
        cmHistory(),
        Prec.highest(keymap.of(markdownKeymap)),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdownLang({ base: markdownLanguage }),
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
        placeholder("Start anywhere."),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !suppressRef.current) onChangeRef.current(u.state.doc.toString());
          if (u.selectionSet || u.docChanged || u.focusChanged) {
            const sel = u.state.selection.main;
            const lineA = u.state.doc.lineAt(sel.from).number;
            const lineB = u.state.doc.lineAt(sel.to).number;
            if (!u.view.hasFocus || sel.empty || sel.to - sel.from > 500 || lineA !== lineB) {
              setFmtBubble(null);
            } else {
              const a = u.view.coordsAtPos(sel.from);
              const b = u.view.coordsAtPos(sel.to);
              if (!a || !b) {
                setFmtBubble(null);
              } else {
                const text = u.state.doc.sliceString(sel.from, sel.to);
                const before = u.state.doc.sliceString(Math.max(0, sel.from - 2), sel.from);
                const after = u.state.doc.sliceString(sel.to, Math.min(u.state.doc.length, sel.to + 2));
                const highlight = (/^==[\s\S]+==$/.test(text) && text.length > 4) || (before === "==" && after === "==");
                const left = Math.min(Math.max(170, (a.left + b.right) / 2), window.innerWidth - 170);
                const top = Math.max(60, Math.min(a.top, b.top) - 10);
                setFmtBubble({ top, left, highlight });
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
  }, [loaded]);

  // Re-evaluate wikilink resolution when the notes list changes.
  useEffect(() => {
    if (!loaded) return;
    viewRef.current?.dispatch({ effects: refreshPreview.of(null) });
  }, [app.notes, loaded]);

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
      if (dirtyRef.current) {
        void appRef.current.saveNote(noteId, latestBody.current);
      }
    };
  }, [noteId]);

  // Publish word count / save state to the status bar.
  const words = useMemo(() => wordsIn(stripMarkdown(markdown)), [markdown]);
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

  // Block rail: map history blocks to current block positions.
  const spans = useMemo(() => parseBlockSpans(markdown), [markdown]);
  const railBlocks = useMemo(() => {
    if (!history) return [];
    const byPos = new Map(history.blocks.map((b) => [b.position, b]));
    const out: { index: number; startLine: number; blockId: string; entries: RailEntry[] }[] = [];
    spans.forEach((span, idx) => {
      const bh = byPos.get(idx);
      if (!bh) return;
      const moments = bh.takes
        .flatMap((t) => t.moments)
        .sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id));
      if (!moments.length) return;
      const entries: RailEntry[] = [];
      let i = 0;
      while (i < moments.length) {
        const m = moments[i];
        if (m.kind === "manual") {
          entries.push({ kind: "manual", moment: m, count: 1 });
          i++;
        } else {
          let j = i;
          while (j < moments.length && moments[j].kind === "auto") j++;
          const run = moments.slice(i, j);
          if (run.length >= 2) entries.push({ kind: "fold", moment: run[0], count: run.length });
          else entries.push({ kind: "auto", moment: run[0], count: 1 });
          i = j;
        }
      }
      out.push({ index: idx, startLine: span.startLine, blockId: bh.block_id, entries });
    });
    return out;
  }, [history, spans]);

  const measureRail = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    const tops: Record<number, number> = {};
    for (const b of railBlocks) {
      const lineNo = Math.min(Math.max(1, b.startLine), doc.lines);
      const pos = doc.line(lineNo).from;
      tops[b.index] = view.lineBlockAt(pos).top;
    }
    setRailTops((prev) => (JSON.stringify(prev) === JSON.stringify(tops) ? prev : tops));
  }, [railBlocks]);

  useEffect(() => {
    if (!loaded) return;
    const id = requestAnimationFrame(measureRail);
    return () => cancelAnimationFrame(id);
  }, [railBlocks, markdown, loaded, measureRail]);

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

  const restoreMoment = useCallback(
    async (blockId: string, momentId: string) => {
      try {
        const read = await appRef.current.backend.restoreMoment(noteId, blockId, momentId);
        applyExternal(read);
        setPopover(null);
        await reloadHistory();
        appRef.current.toast("Restored · the previous text was saved first", "ok");
        void appRef.current.refreshGraph();
        void appRef.current.refreshHome();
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
        <div className="note-notice">Could not open this note: {error}</div>
      </div>
    );
  }

  if (!loaded || !meta) {
    return (
      <div className="note-wrap">
        <div className="t-mono faint">opening note…</div>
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
            aria-label="Note title"
          />
          <div className="props">
            <StateChipEditor note={meta} extra={meta.extra} body={markdown} onChanged={onMetaChanged} />
            {meta.tags.map((t) => (
              <span className="tag" key={t}>
                #{t}
              </span>
            ))}
            <span className="prop-meta">updated {timeAgo(meta.updated_ms)}</span>
            <span className="prop-right">
              <button className="pill-ghost" onClick={() => app.openSurface("reader", noteId)} title="Read over notes from here">
                <Icon name="frame" size={13} />
                Read
              </button>
              <button className="pill-ghost" onClick={() => app.openSurface("cultivate", noteId)} title="Cultivate this note">
                <Icon name="sprout" size={13} />
                Cultivate
              </button>
              <button className="pill-ghost" onClick={() => app.toggleRail("history")} title="History rail (Ctrl+Shift+\)">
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
          <RelationsEditor note={meta} extra={meta.extra} onChanged={onMetaChanged} />

          <div className="editor-shell">
            <div ref={editorHost} />
            {railBlocks.length > 0 && (
              <div className="block-rail" aria-label="Block history">
                {railBlocks.map((b) => {
                  const top = railTops[b.index];
                  if (top === undefined) return null;
                  return (
                    <div className="rail-entry" key={b.index} style={{ top: top + 2 }}>
                      {b.entries.map((entry, k) => {
                        const label =
                          entry.kind === "fold"
                            ? `${entry.count} quiet saves`
                            : entry.kind === "manual"
                              ? `Manual${entry.moment.label ? ` · “${entry.moment.label}”` : ""} · ${timeAgo(entry.moment.created_at)}`
                              : `Quiet save · ${timeAgo(entry.moment.created_at)}`;
                        return (
                          <button
                            key={k}
                            className={`rail-dot ${entry.kind} ${popover?.moment.id === entry.moment.id ? "on" : ""}`}
                            title={label}
                            aria-label={label}
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                              setPopover({
                                blockId: b.blockId,
                                moment: entry.moment,
                                x: Math.min(rect.right + 10, Math.max(12, window.innerWidth - 356)),
                                y: Math.max(64, Math.min(rect.top - 8, window.innerHeight - 280)),
                              });
                            }}
                          >
                            {entry.kind === "fold" ? <span>{entry.count} quiet</span> : <i />}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {meta.block_count === 0 && markdown.trim() === "" && <div className="note-empty-hint">Start anywhere. Markdown, [[wikilinks]], headings — the block rail appears as history builds.</div>}
        </div>
      </div>

      {app.rail.open && (
        <NoteRail
          meta={meta}
          backlinks={backlinks}
          links={links}
          history={history}
          words={words}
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
      {fmtBubble &&
        createPortal(
          <div
            className="fmt-bubble"
            style={{ left: fmtBubble.left, top: fmtBubble.top }}
            onMouseDown={(e) => e.preventDefault()}
            role="toolbar"
            aria-label="Format selection"
          >
            <button
              className="fb-btn"
              title="Bold (Ctrl+B)"
              aria-label="Bold"
              onClick={() => {
                const v = viewRef.current;
                if (v) toggleEmphasis(v, "**");
              }}
            >
              <b>B</b>
            </button>
            <button
              className="fb-btn"
              title="Italic (Ctrl+I)"
              aria-label="Italic"
              onClick={() => {
                const v = viewRef.current;
                if (v) toggleEmphasis(v, "*");
              }}
            >
              <i>I</i>
            </button>
            <button
              className={`fb-btn fb-hl ${fmtBubble.highlight ? "on" : ""}`}
              title="Highlight (==text==)"
              aria-label="Highlight"
              aria-pressed={fmtBubble.highlight}
              onClick={() => {
                const v = viewRef.current;
                if (v) toggleHighlight(v);
              }}
            >
              H
            </button>
            <span className="fb-sep" />
            {TEXT_COLORS.map((c) => (
              <button
                key={c.id}
                className="fb-sw"
                style={{ background: c.hex }}
                title={`${c.label} text`}
                aria-label={`${c.label} text colour`}
                onClick={() => {
                  const v = viewRef.current;
                  if (v) setTextColor(v, c.hex);
                }}
              />
            ))}
            <button
              className="fb-sw none"
              title="Clear colour"
              aria-label="Clear text colour"
              onClick={() => {
                const v = viewRef.current;
                if (v) setTextColor(v, null);
              }}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}
