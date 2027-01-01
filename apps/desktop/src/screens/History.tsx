import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sameAim, type Aim } from "../history/aim";
import { Compare } from "../history/Compare";
import { HoldButton } from "../history/HoldButton";
import { NoteTimeline } from "../history/NoteTimeline";
import { SingleView } from "../history/SingleView";
import { TakesLenses } from "../history/TakesLenses";
import { findMoment, noteMomentTitle, takeName } from "../history/util";
import { clockTime, fmt, wordsIn } from "../lib/format";
import { Icon } from "../lib/icons";
import { stripMarkdown } from "../lib/markdown";
import type {
  DiffResult,
  Fork,
  HistoryView,
  Lens,
  NoteAtView,
  NoteRead,
  NoteSummary,
} from "../lib/types";
import { useApp } from "../state/store";
import { Button, EmptyState, ErrorState, PageHead, Skeleton } from "../ui";
import "../styles/history.css";

const MemoTimeline = memo(NoteTimeline);

function defaultAim(h: HistoryView): Aim {
  const sorted = [...h.note_moments].sort(
    (a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id),
  );
  const manual = sorted.find((m) => m.kind === "manual");
  if (manual) return { kind: "note-moment", momentId: manual.id };
  if (sorted[0]) return { kind: "note-moment", momentId: sorted[0].id };
  return { kind: "now" };
}

export function History({ noteId, active }: { noteId: string; active: boolean }) {
  const app = useApp();
  const backend = app.backend;
  const [history, setHistory] = useState<HistoryView | null>(null);
  const [read, setRead] = useState<NoteRead | null>(null);
  const [lenses, setLenses] = useState<Lens[]>([]);
  const [forks, setForks] = useState<Fork[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<Aim | null>(null);
  const [viewMode, setViewMode] = useState<"single" | "compare">("single");
  const [paneMode, setPaneMode] = useState<"read" | "diff">("read");
  const [compareAims, setCompareAims] = useState<Aim[]>([]);
  const [activeCol, setActiveCol] = useState(0);
  const [expandedFold, setExpandedFold] = useState<string | null>(null);
  const [noteAtCache, setNoteAtCache] = useState<Record<string, NoteAtView>>({});
  const [selectedDiff, setSelectedDiff] = useState<DiffResult | null>(null);
  const [selectedDiffLoading, setSelectedDiffLoading] = useState(false);
  const [savingVersion, setSavingVersion] = useState(false);
  const [savingDiff, setSavingDiff] = useState(false);
  const [savedDiffNote, setSavedDiffNote] = useState<NoteSummary | null>(null);

  const reload = useCallback(async () => {
    try {
      const [h, r, l, f] = await Promise.all([
        backend.history(noteId),
        backend.readNote(noteId),
        backend.listLenses(noteId),
        backend.listForks(noteId),
      ]);
      setHistory(h);
      setRead(r);
      setLenses(l);
      setForks(f);
      setError(null);
      setLoaded(true);
      setSelected((prev) => {
        if (prev) {
          if (prev.kind === "now") return prev;
          if (prev.kind === "note-moment" && h.note_moments.some((m) => m.id === prev.momentId)) return prev;
          if (prev.kind === "block-moment" && findMoment(h, prev.momentId)) return prev;
        }
        return defaultAim(h);
      });
      setCompareAims((prev) => {
        const valid = prev.filter((a) =>
          a.kind === "note-moment"
            ? h.note_moments.some((m) => m.id === a.momentId)
            : a.kind === "block-moment"
              ? !!findMoment(h, a.momentId)
              : false,
        );
        if (valid.length) return valid;
        const base = defaultAim(h);
        return base.kind === "now" ? [] : [base];
      });
    } catch (e) {
      setError(String(e));
      setLoaded(true);
    }
  }, [backend, noteId]);

  useEffect(() => {
    setLoaded(false);
    setHistory(null);
    setRead(null);
    setSelected(null);
    setCompareAims([]);
    setActiveCol(0);
    setNoteAtCache({});
    setExpandedFold(null);
    setViewMode("single");
    setPaneMode("read");
    setSavedDiffNote(null);
    void reload();
  }, [noteId, reload]);

  // Refresh when the tab becomes active again (the editor may have changed).
  useEffect(() => {
    if (active && loaded) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Refresh when the editor restores or saves a version.
  useEffect(() => {
    const handler = (e: Event) => {
      const d = (e as CustomEvent<{ noteId?: string; source?: string }>).detail;
      if (!d || d.noteId !== noteId || d.source === "history") return;
      void reload();
    };
    window.addEventListener("aswattha:note-updated", handler);
    return () => window.removeEventListener("aswattha:note-updated", handler);
  }, [noteId, reload]);

  const neededNoteMomentIds = useMemo(() => {
    const ids = new Set<string>();
    if (selected?.kind === "note-moment") ids.add(selected.momentId);
    for (const a of compareAims) if (a.kind === "note-moment") ids.add(a.momentId);
    return [...ids].sort();
  }, [selected, compareAims]);

  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    for (const id of neededNoteMomentIds) {
      if (noteAtCache[id]) continue;
      backend
        .noteAt(noteId, id)
        .then((res) => {
          if (!cancelled) setNoteAtCache((prev) => (prev[id] ? prev : { ...prev, [id]: res }));
        })
        .catch(() => {
          /* missing moment stays uncached; pane shows a loading slot */
        });
    }
    return () => {
      cancelled = true;
    };
  }, [neededNoteMomentIds, noteAtCache, backend, noteId, loaded]);

  // Whole-note / block moment diff against now for the single view.
  useEffect(() => {
    if (!selected || selected.kind === "now") {
      setSelectedDiff(null);
      setSelectedDiffLoading(false);
      return;
    }
    let cancelled = false;
    setSelectedDiffLoading(true);
    const p =
      selected.kind === "note-moment"
        ? backend.compareVersions(noteId, selected.momentId, "now")
        : backend.compareMoments(noteId, selected.blockId, selected.momentId, "now");
    p.then((res) => {
      if (!cancelled) {
        setSelectedDiff(res);
        setSelectedDiffLoading(false);
      }
    }).catch(() => {
      if (!cancelled) {
        setSelectedDiff(null);
        setSelectedDiffLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selected, backend, noteId, read, history]);

  const notifyNoteUpdated = useCallback(() => {
    window.dispatchEvent(new CustomEvent("aswattha:note-updated", { detail: { noteId, source: "history" } }));
  }, [noteId]);

  const afterMutation = useCallback(
    async (toastText?: string, kind: "ok" | "error" | "info" = "ok") => {
      await reload();
      notifyNoteUpdated();
      void app.refreshGraph();
      void app.refreshHome();
      if (toastText) app.toast(toastText, kind);
    },
    [reload, notifyNoteUpdated, app],
  );

  const saveVersion = async () => {
    if (savingVersion) return;
    setSavingVersion(true);
    try {
      const nm = await app.saveVersion(noteId);
      if (!nm) return;
      await reload();
      setSelected({ kind: "note-moment", momentId: nm.id });
      notifyNoteUpdated();
      app.toast(`Version saved · ${clockTime(nm.created_at)}`, "ok");
    } finally {
      setSavingVersion(false);
    }
  };

  const restoreAim = async (aim: Aim) => {
    try {
      if (aim.kind === "note-moment") {
        await backend.restoreVersion(noteId, aim.momentId);
        await afterMutation("Version restored · now was saved first");
      } else if (aim.kind === "block-moment") {
        await backend.restoreMoment(noteId, aim.blockId, aim.momentId);
        await afterMutation("Restored · the previous text was saved first");
      }
    } catch (e) {
      app.toast(`Could not restore: ${String(e)}`, "error");
    }
  };

  const restoreBlockMoment = async (blockId: string, momentId: string) => {
    try {
      await backend.restoreMoment(noteId, blockId, momentId);
      await afterMutation("Restored · the previous text was saved first");
    } catch (e) {
      app.toast(`Could not restore: ${String(e)}`, "error");
    }
  };

  const forkSelected = async () => {
    const versionId = selected?.kind === "note-moment" ? selected.momentId : undefined;
    try {
      const note = await backend.forkNote(noteId, versionId);
      app.upsertNote(note);
      await afterMutation(`Forked into “${note.title}”`);
    } catch (e) {
      app.toast(`Could not fork: ${String(e)}`, "error");
    }
  };

  const chooseTake = async (blockId: string, takeId: string) => {
    try {
      await backend.chooseTake(noteId, blockId, takeId);
      await afterMutation("Take chosen");
    } catch (e) {
      app.toast(`Could not choose take: ${String(e)}`, "error");
    }
  };

  const branchTake = async (blockId: string, fromTakeId: string) => {
    try {
      const bv = await backend.branchTake(noteId, blockId, fromTakeId);
      const ti = bv.takes.findIndex((t) => t.id === bv.take_id);
      await afterMutation(`Branched ${takeName(Math.max(0, ti), bv.takes[ti]?.label)} · inherits the text`);
    } catch (e) {
      app.toast(`Could not branch take: ${String(e)}`, "error");
    }
  };

  const newBlankTake = async (blockId: string) => {
    try {
      await backend.newBlankTake(noteId, blockId);
      await afterMutation("New blank take · chosen");
    } catch (e) {
      app.toast(`Could not create blank take: ${String(e)}`, "error");
    }
  };

  const applyLens = async (lensId: string) => {
    try {
      await backend.applyLens(noteId, lensId);
      await afterMutation(lensId === "default" ? "Default reading" : "Lens applied");
    } catch (e) {
      app.toast(`Could not apply lens: ${String(e)}`, "error");
    }
  };

  const saveLens = async (name: string) => {
    try {
      await backend.saveLens(noteId, name);
      await afterMutation(`Lens “${name}” saved`);
    } catch (e) {
      app.toast(`Could not save lens: ${String(e)}`, "error");
      throw e;
    }
  };

  const selectTakeMoment = (blockId: string, takeId: string, momentId: string) => {
    setSelected({ kind: "block-moment", blockId, takeId, momentId });
    setViewMode("single");
    setPaneMode("read");
  };

  const aimTime = (a: Aim): number => {
    if (a.kind === "note-moment") return history?.note_moments.find((m) => m.id === a.momentId)?.created_at ?? 0;
    if (a.kind === "block-moment") return findMoment(history, a.momentId)?.moment.created_at ?? 0;
    return Number.MAX_SAFE_INTEGER;
  };

  const applyAims = (next: Aim[], focus?: Aim) => {
    const thenAims = next.filter((a) => a.kind !== "now").slice(0, 3);
    const sorted = [...thenAims].sort((a, b) => aimTime(a) - aimTime(b));
    setCompareAims(sorted);
    if (focus) {
      const idx = sorted.findIndex((a) => sameAim(a, focus));
      if (idx >= 0) setActiveCol(idx);
    } else {
      setActiveCol((c) => Math.max(0, Math.min(sorted.length - 1, c)));
    }
  };

  const enterCompare = () => {
    setViewMode("compare");
    if (compareAims.length === 0 && history) {
      const base = selected && selected.kind !== "now" ? selected : defaultAim(history);
      if (base.kind !== "now") {
        setCompareAims([base]);
        setActiveCol(0);
      }
    }
  };

  const handleTimelineSelect = (momentId: string | null) => {
    const aim: Aim = momentId ? { kind: "note-moment", momentId } : { kind: "now" };
    if (viewMode === "compare" && momentId) {
      const existing = compareAims.findIndex((a) => sameAim(a, aim));
      if (existing >= 0) {
        setActiveCol(existing);
        setSelected(aim);
        return;
      }
      if (compareAims.length === 0) {
        applyAims([aim], aim);
      } else {
        applyAims(
          compareAims.map((a, i) => (i === activeCol ? aim : a)),
          aim,
        );
      }
      setSelected(aim);
      return;
    }
    setSelected(aim);
  };

  const timelineSelectRef = useRef(handleTimelineSelect);
  timelineSelectRef.current = handleTimelineSelect;
  const onTimelineSelect = useCallback((momentId: string | null) => timelineSelectRef.current(momentId), []);
  const onOpenFork = useCallback((id: string) => app.openNote(id), [app]);
  const selectedAim = useMemo<Aim>(() => selected ?? { kind: "now" }, [selected]);

  const dropMoment = (momentId: string) => {
    const aim: Aim = { kind: "note-moment", momentId };
    const existing = compareAims.findIndex((a) => sameAim(a, aim));
    if (existing >= 0) {
      setActiveCol(existing);
      setSelected(aim);
      return;
    }
    if (compareAims.length < 3) {
      applyAims([...compareAims, aim], aim);
    } else {
      applyAims(
        compareAims.map((a, i) => (i === activeCol ? aim : a)),
        aim,
      );
    }
    setSelected(aim);
  };

  const saveDiff = async () => {
    if (savingDiff) return;
    let source: { from: string; fromLabel: string } | null = null;
    if (viewMode === "compare") {
      const noteAims = compareAims.filter(
        (a): a is { kind: "note-moment"; momentId: string } => a.kind === "note-moment",
      );
      const pick = noteAims[noteAims.length - 1];
      if (pick) {
        const nm = history?.note_moments.find((m) => m.id === pick.momentId);
        source = { from: pick.momentId, fromLabel: nm ? noteMomentTitle(nm) : "then" };
      }
    } else if (selected && selected.kind === "note-moment") {
      const nm = history?.note_moments.find((m) => m.id === selected.momentId);
      source = { from: selected.momentId, fromLabel: nm ? noteMomentTitle(nm) : "then" };
    }
    if (!source) {
      app.toast("Pick a whole-stream version to diff against now first", "info");
      return;
    }
    setSavingDiff(true);
    try {
      const note = await backend.saveDiffNote(noteId, source.from, "now", source.fromLabel, "now");
      app.upsertNote(note);
      setSavedDiffNote(note);
      void app.refreshGraph();
      void app.refreshHome();
      app.toast(`Diff saved as “${note.title}”`, "ok");
    } catch (e) {
      app.toast(`Could not save diff: ${String(e)}`, "error");
    } finally {
      setSavingDiff(false);
    }
  };

  const activeLens = useMemo(() => {
    if (!read) return null;
    const blocks = read.note.blocks;
    const defaultTake = (b: (typeof blocks)[number]) => b.takes[0]?.id ?? b.take_id;
    if (blocks.every((b) => b.take_id === defaultTake(b))) return "default";
    for (const l of lenses) {
      const matches = blocks.every((b) => {
        const override = l.choices[b.id];
        const target = override && b.takes.some((t) => t.id === override) ? override : defaultTake(b);
        return b.take_id === target;
      });
      if (matches) return l.id;
    }
    return null;
  }, [read, lenses]);

  const hasHistory = !!history && (history.note_moments.length > 0 || history.blocks.some((b) => b.takes.some((t) => t.moments.length > 0)));

  const selectedLabel = selected
    ? selected.kind === "note-moment"
      ? (() => {
          const nm = history?.note_moments.find((m) => m.id === selected.momentId);
          return nm ? noteMomentTitle(nm) : "";
        })()
      : selected.kind === "block-moment"
        ? findMoment(history, selected.momentId)?.moment.label || "this moment"
        : ""
    : "";

  return (
    <div className="hist-scroll">
      <div className="hist-wrap hist-screen" data-testid="history-screen">
        <PageHead
          className="hist-head"
          eyebrow={
            <button type="button" className="hist-back" onClick={() => app.setNoteMode(noteId, "stream")}>
              <Icon name="arrowLeft" size={12} />
              {read?.note.title ?? "stream"}
            </button>
          }
          title="How this idea changed"
          sub={
            read
              ? (() => {
                  const versionCount = history?.note_moments.length ?? 0;
                  const wordCount = wordsIn(stripMarkdown(read.markdown));
                  return `${read.note.title} · ${versionCount} ${versionCount === 1 ? "version" : "versions"} · ${fmt(wordCount)} ${wordCount === 1 ? "word" : "words"} now`;
                })()
              : "Loading…"
          }
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                data-testid="toggle-compare"
                onClick={() => (viewMode === "compare" ? setViewMode("single") : enterCompare())}
              >
                {viewMode === "compare" ? "Single view" : "Compare"}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                data-testid="save-version"
                disabled={savingVersion}
                onClick={() => void saveVersion()}
              >
                {savingVersion ? "Saving…" : "Save version"}
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon="publish"
                data-testid="history-publish"
                onClick={() =>
                  app.toast("Publishing lands in W7 — the diff dialog is specced in §C.7 of the UI plan")
                }
              >
                Publish
              </Button>
            </>
          }
        />

        {error && (
          <ErrorState
            className="hist-error"
            title="Could not load history"
            body={error}
            actions={
              <Button variant="secondary" size="sm" onClick={() => void reload()}>
                Try again
              </Button>
            }
          />
        )}
        {!loaded && (
          <div className="hist-loading" aria-busy="true">
            <Skeleton w={180} h={14} />
            <Skeleton h={120} r="lg" />
          </div>
        )}

        {loaded && read && history && (
          !hasHistory ? (
            <EmptyState
              className="hist-empty"
              icon="history"
              title="No earlier versions yet"
              line="Save one before your next big edit."
            />
          ) : (
            <>
              <MemoTimeline
                history={history}
                read={read}
                forks={forks}
                selected={selectedAim}
                expandedFold={expandedFold}
                onExpandFold={setExpandedFold}
                onSelect={onTimelineSelect}
                onOpenFork={onOpenFork}
              />

              {viewMode === "single" ? (
                <>
                  <SingleView
                    read={read}
                    history={history}
                    selected={selected ?? { kind: "now" }}
                    noteAt={
                      selected?.kind === "note-moment" ? noteAtCache[selected.momentId] ?? null : null
                    }
                    diff={selectedDiff}
                    diffLoading={selectedDiffLoading}
                    paneMode={paneMode}
                    onPaneMode={setPaneMode}
                  />
                  <div className="hist-foot" data-testid="single-foot">
                    <span className="hf-note">
                      Restore saves now first. Manual versions are never pruned; quiet saves older than 90 days
                      keep the newest 10.
                    </span>
                    <div className="hf-actions">
                      {savedDiffNote && (
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="open-diff-note"
                          onClick={() => app.openNote(savedDiffNote.id)}
                        >
                          Open diff note
                        </Button>
                      )}
                      {selected && selected.kind !== "now" && (
                        <HoldButton
                          label={`Hold to restore${selectedLabel ? ` “${selectedLabel.slice(0, 22)}”` : ""}`}
                          holdingLabel="Restoring…"
                          onComplete={() => void restoreAim(selected)}
                        />
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="branch"
                        data-testid="fork-copy"
                        onClick={() => void forkSelected()}
                      >
                        {selected?.kind === "note-moment" ? "Fork copy" : "Fork stream"}
                      </Button>
                      {selected && selected.kind === "note-moment" && (
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="save-diff"
                          disabled={savingDiff}
                          onClick={() => void saveDiff()}
                        >
                          {savingDiff ? "Saving…" : "Save diff as stream"}
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        data-testid="open-note"
                        onClick={() => app.setNoteMode(noteId, "stream")}
                      >
                        Open note
                      </Button>
                    </div>
                  </div>
                </>
              ) : (
                <Compare
                  noteId={noteId}
                  read={read}
                  history={history}
                  noteAtById={noteAtCache}
                  aims={compareAims}
                  activeCol={activeCol}
                  onActiveCol={setActiveCol}
                  onAims={(next) => applyAims(next)}
                  onDropMoment={dropMoment}
                  onRestore={(aim) => void restoreAim(aim)}
                  onSaveDiff={() => void saveDiff()}
                  savingDiff={savingDiff}
                  savedDiffNote={savedDiffNote}
                  onOpenDiffNote={() => savedDiffNote && app.openNote(savedDiffNote.id)}
                  onOpenNote={() => app.setNoteMode(noteId, "stream")}
                />
              )}

              <TakesLenses
                read={read}
                history={history}
                lenses={lenses}
                activeLens={activeLens}
                selectedMomentId={selected?.kind === "block-moment" ? selected.momentId : null}
                onChooseTake={(blockId, takeId) => void chooseTake(blockId, takeId)}
                onBranchTake={(blockId, fromTakeId) => void branchTake(blockId, fromTakeId)}
                onNewBlankTake={(blockId) => void newBlankTake(blockId)}
                onApplyLens={(lensId) => void applyLens(lensId)}
                onSaveLens={saveLens}
                onRestoreMoment={(blockId, momentId) => void restoreBlockMoment(blockId, momentId)}
                onSelectMoment={selectTakeMoment}
              />
            </>
          )
        )}
      </div>
    </div>
  );
}
