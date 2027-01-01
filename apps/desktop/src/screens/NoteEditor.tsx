import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { breadcrumbOf, clockTime, timeAgo, wordsIn } from "../lib/format";
import { Icon } from "../lib/icons";
import { stripMarkdown } from "../lib/markdown";
import { StateChipEditor } from "../zettel/NoteStatePanel";
import { Relations } from "../zettel/Relations";
import { NoteTags } from "../components/TagEditor";
import { resolveInNotes } from "../components/NoteRail";
import { extractInlineTags } from "../lib/tags";
import { HoldButton } from "../history/HoldButton";
import { ThoughtEditor } from "../editor/ThoughtEditor";
import { openNoteOnBoard } from "../canvas/noteBoard";
import { VoiceSurface } from "../voice/VoiceSurface";
import { useApp, type NoteMode } from "../state/store";
import { useW12 } from "../sync/SyncProvider";
import { Button, Seg, Skeleton } from "../ui";
import { useAfter } from "../lib/loading";
import { peekNote, prefetchNote } from "../lib/prefetch";
import { clearRailNote, setRailNote } from "../state/railFeed";
import { useScrollFade } from "../lib/scrollFade";
import { NOTE_MODE_META } from "../state/navigation";
import type { Backlink, HistoryView, LinkRef, Moment, NoteRead, NoteSummary, NoteView } from "../lib/types";
import "../styles/zettel.css";
import "../styles/relations.css";
import "../styles/editor.css";
import "../styles/surfaces.css";

export { HoldButton };

interface PopoverState {
  blockId: string;
  moment: Moment;
  x: number;
  y: number;
}

// Under 150 ms this shows nothing; past that it holds the stream's shape and
// says what it is doing, so opening a stream is never a dead blank frame.
function NoteOpening({ voiceOpen }: { voiceOpen: boolean }) {
  const show = useAfter(true, 150);
  return (
    <div className={`note-wrap${voiceOpen ? " is-voice" : ""}`} data-testid="note-opening">
      {show && (
        <div className="note-opening">
          <div className="ss-head">
            <Skeleton w={140} h={11} />
            <Skeleton w="52%" h={34} />
            <Skeleton w={260} h={13} />
          </div>
          <div className="ss-prose">
            {["94%", "86%", "78%", "90%", "58%"].map((w, i) => (
              <Skeleton key={i} w={w} h={14} />
            ))}
          </div>
          <div className="wait-note" role="status">
            Opening the stream…
          </div>
        </div>
      )}
    </div>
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
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [markdown, setMarkdown] = useState("");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [savedAt, setSavedAt] = useState(Date.now());
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const [streamStats, setStreamStats] = useState<{ blocks: number; branches: number } | null>(null);
  const [editorEpoch, setEditorEpoch] = useState(0);

  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);
  const latestBody = useRef("");
  const dirtyRef = useRef(false);
  const skipTitleCommit = useRef(false);
  const editSeq = useRef(0);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const graphTimer = useRef<number | null>(null);
  const saveNowRef = useRef<() => Promise<boolean>>(async () => true);

  // Load the note + history whenever the note id changes. A note the pointer
  // already touched is in the prefetch cache: it paints on the first frame,
  // then a fresh read validates behind it while the editor stays composed.
  useEffect(() => {
    let cancelled = false;
    setError(null);
    if (graphTimer.current) {
      window.clearTimeout(graphTimer.current);
      graphTimer.current = null;
    }
    const apply = (read: NoteRead, hist: HistoryView) => {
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
    };
    const cached = peekNote(noteId);
    if (cached) apply(cached.read, cached.history);
    else setLoaded(false);
    (async () => {
      try {
        const entry = await prefetchNote(appRef.current.backend, noteId);
        if (cancelled) return;
        if (!entry) throw new Error("note not found");
        if (cached && dirtyRef.current) return;
        apply(entry.read, entry.history);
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

  // Flush on unmount.
  useEffect(() => {
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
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

  // The right dock is one panel for the whole window: the active note lends
  // it this stream's meta, links and history while it is on screen.
  useEffect(() => {
    if (!active || !loaded || !meta) return;
    setRailNote({
      noteId,
      meta,
      backlinks,
      links,
      history,
      words,
      body: markdown,
      onRestoreVersion: restoreVersion,
      onSaveVersion: saveVersionNow,
    });
  }, [active, loaded, noteId, meta, backlinks, links, history, words, markdown, restoreVersion, saveVersionNow]);

  useEffect(() => {
    if (!active) clearRailNote(noteId);
    return () => clearRailNote(noteId);
  }, [active, noteId]);

  // Focus mode (framework §16.2): dim everything outside the active chain.
  useEffect(() => {
    setFocusMode(false);
  }, [noteId]);

  useEffect(() => {
    document.documentElement.dataset.focus = focusMode ? "on" : "off";
    return () => {
      document.documentElement.dataset.focus = "off";
    };
  }, [focusMode]);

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
  }, [noteId]);

  const toggleFocusMode = () => {
    const next = !focusMode;
    setFocusMode(next);
    app.toast(next ? "Focus mode · only the active chain stays lit" : "Focus mode off");
  };

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  useEffect(() => {
    setMoreOpen(false);
  }, [noteId]);

  // The title is a wrapping field: let it grow to its wrapped height so a long
  // title is never clipped when the column narrows (rail, panel, smaller window).
  useEffect(() => {
    const fit = () => {
      const el = titleRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [title, loaded, app.rail.open]);

  const commitTitle = async () => {
    if (skipTitleCommit.current) {
      skipTitleCommit.current = false;
      return;
    }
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

  useScrollFade(scrollRef, noteId + (loaded ? "1" : "0"));

  if (error) {
    return (
      <div className={`note-wrap${voiceOpen ? " is-voice" : ""}`}>
        <div className="note-notice">Could not open this stream: {error}</div>
      </div>
    );
  }

  if (!loaded || !meta) {
    return <NoteOpening voiceOpen={voiceOpen} />;
  }

  const crumbs = breadcrumbOf(meta.path);
  const noteMode = app.noteModes[noteId] ?? "stream";

  return (
    <div className="note-layout">
      <div className="note-scroll" ref={scrollRef}>
        <div className={`note-wrap${voiceOpen ? " is-voice" : ""}`}>
          <div className="note-head">
            <div className="note-head-left">
              <Seg
                className="note-mode-seg"
                ariaLabel="Stream mode"
                value={noteMode}
                onChange={(m) => app.setNoteMode(noteId, m as NoteMode)}
                options={NOTE_MODE_META.map((m) => ({ value: m.mode, label: m.label, testId: `note-mode-${m.mode}` }))}
              />
            </div>
            <div className="note-head-actions">
              <div className="note-menu" ref={moreRef}>
                <button
                  type="button"
                  className="ui-icon-btn"
                  data-testid="note-more-btn"
                  aria-label="More for this stream"
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  title="More for this stream"
                  onClick={() => setMoreOpen((v) => !v)}
                >
                  <Icon name="more" size={16} />
                </button>
                {moreOpen && (
                  <div className="note-menu-pop" role="menu" data-testid="note-menu-pop" aria-label="More for this stream">
                  <button
                    type="button"
                    role="menuitem"
                    className="note-menu-item"
                    data-testid="note-edgeless"
                    onClick={() => {
                      setMoreOpen(false);
                      void openNoteOnBoard(app, noteId);
                    }}
                  >
                    <Icon name="frame" size={16} />
                    <span>Edgeless board</span>
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={app.rail.open && app.rail.tab === "graph"}
                    className={`note-menu-item${app.rail.open && app.rail.tab === "graph" ? " on" : ""}`}
                    data-testid="note-local-graph"
                    onClick={() => {
                      setMoreOpen(false);
                      app.toggleRail("graph");
                    }}
                  >
                    <Icon name="branch" size={16} />
                    <span>Local graph</span>
                    {app.rail.open && app.rail.tab === "graph" && <Icon name="check" size={12} className="nm-check" />}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="note-menu-item"
                    data-testid="note-canopy-btn"
                    onClick={() => {
                      setMoreOpen(false);
                      app.showInCanopy(noteId);
                    }}
                  >
                    <Icon name="explore" size={16} />
                    <span>Show in Canopy</span>
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={voiceOpen}
                    className={`note-menu-item${voiceOpen ? " on" : ""}`}
                    data-testid="note-voice-btn"
                    onClick={() => {
                      setMoreOpen(false);
                      setVoiceOpen((v) => !v);
                    }}
                  >
                    <Icon name="voice" size={16} />
                    <span>How it reads</span>
                    {voiceOpen && <Icon name="check" size={12} className="nm-check" />}
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={focusMode}
                    className={`note-menu-item${focusMode ? " on" : ""}`}
                    data-testid="note-focus-btn"
                    onClick={() => {
                      setMoreOpen(false);
                      toggleFocusMode();
                    }}
                  >
                    <Icon name="spark" size={16} />
                    <span>Focus mode</span>
                    {focusMode && <Icon name="check" size={12} className="nm-check" />}
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={app.rail.open}
                    className={`note-menu-item${app.rail.open ? " on" : ""}`}
                    data-testid="note-rail-toggle"
                    onClick={() => {
                      setMoreOpen(false);
                      app.toggleRail(app.rail.tab);
                    }}
                  >
                    <Icon name="rail" size={16} />
                    <span>Side panel</span>
                    {app.rail.open && <Icon name="check" size={12} className="nm-check" />}
                  </button>
                  </div>
                )}
              </div>
              <Button
                variant="primary"
                size="sm"
                icon="publish"
                data-testid="note-publish-btn"
                onClick={() => w12.openPublish(noteId)}
              >
                Publish
              </Button>
            </div>
          </div>
          <div className="t-eyebrow note-crumb">
            <Icon name="note" size={16} />
            {crumbs.map((c, i) => (
              <span key={i} className="note-crumb-part">
                {i > 0 && (
                  <span className="note-crumb-sep" aria-hidden="true">
                    /
                  </span>
                )}
                {i < crumbs.length - 1 ? <b>{c}</b> : <span>{c}</span>}
              </span>
            ))}
          </div>
          <div className="note-title-row">
            <textarea
              ref={titleRef}
              className="note-title-input"
              value={title}
              rows={1}
              placeholder="Untitled"
              spellCheck={false}
              onChange={(e) => setTitle(e.target.value.replace(/\n/g, " "))}
              onBlur={() => void commitTitle()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  skipTitleCommit.current = true;
                  setTitle(meta.title);
                  e.currentTarget.blur();
                }
              }}
              aria-label="Stream title"
            />
            <StateChipEditor note={meta} extra={meta.extra} body={markdown} onChanged={onMetaChanged} />
          </div>
          <div className="props note-meta">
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
            <span className="note-meta-facts">
              {streamStats && (
                <>
                  <span
                    className="stream-chip"
                    data-testid="stream-chip"
                    title="Every sentence is a note; branches are children of a note"
                  >
                    {streamStats.blocks} {streamStats.blocks === 1 ? "note" : "notes"}
                  </span>
                  <span className="note-meta-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="stream-chip">
                    {streamStats.branches} {streamStats.branches === 1 ? "branch" : "branches"}
                  </span>
                  <span className="note-meta-sep" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
              <span className="prop-meta">updated {timeAgo(meta.updated_ms)}</span>
            </span>
          </div>
          <Relations note={meta} extra={meta.extra} body={markdown} dirty={dirty} onChanged={onMetaChanged} />

          <div className="editor-shell stream-mode" hidden={voiceOpen}>
            <ThoughtEditor
              key={`${noteId}:${editorEpoch}`}
              noteId={noteId}
              active={active}
              history={history}
              focusMode={focusMode}
              onChanged={refreshFromThought}
              onShowMoment={(blockId, moment, x, y) => setPopover({ blockId, moment, x, y })}
            />
          </div>

          {voiceOpen && (
            <VoiceSurface
              noteId={noteId}
              onBack={() => setVoiceOpen(false)}
              onJumpBlock={(blockId) => {
                setVoiceOpen(false);
                window.setTimeout(
                  () => window.dispatchEvent(new CustomEvent("aswattha:jump-block", { detail: { noteId, blockId } })),
                  60,
                );
              }}
            />
          )}
        </div>
      </div>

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
    </div>
  );
}
