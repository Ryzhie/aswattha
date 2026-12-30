import { useCallback, useEffect, useMemo, useState } from "react";
import type { EditorView } from "@codemirror/view";
import { clockTime, dayLabel, timeAgo } from "../lib/format";
import { Icon } from "../lib/icons";
import { parseBlockSpans } from "../lib/markdown";
import type { DiffResult, HistoryView, Moment } from "../lib/types";
import { useApp } from "../state/store";
import "../styles/history.css";
import { HoldButton } from "./HoldButton";
import { blockMomentList, foldMoments, momentKindLabel, takeName, type FoldRun, type SingleRun } from "./util";

interface ViewerState {
  blockId: string;
  moments: Moment[];
  momentId: string;
  x: number;
  y: number;
}

export function BlockRail({
  noteId,
  markdown,
  history,
  viewRef,
  loaded,
  onRestoreMoment,
  onReload,
}: {
  noteId: string;
  markdown: string;
  history: HistoryView | null;
  viewRef: React.RefObject<EditorView | null>;
  loaded: boolean;
  onRestoreMoment: (blockId: string, momentId: string) => Promise<void> | void;
  onReload: () => Promise<void> | void;
}) {
  const app = useApp();
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [mode, setMode] = useState<"plain" | "diff">("plain");
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [diffState, setDiffState] = useState<"idle" | "loading" | "error">("idle");
  const [diffError, setDiffError] = useState("");
  const [tops, setTops] = useState<Record<number, number>>({});
  const [savingBlock, setSavingBlock] = useState<string | null>(null);

  const spans = useMemo(() => parseBlockSpans(markdown), [markdown]);

  const railBlocks = useMemo(() => {
    if (!history) return [];
    const byPos = new Map(history.blocks.map((b) => [b.position, b]));
    const out: {
      index: number;
      startLine: number;
      blockId: string;
      entries: Array<FoldRun | SingleRun>;
      moments: Moment[];
    }[] = [];
    spans.forEach((span, idx) => {
      const bh = byPos.get(idx);
      if (!bh) return;
      const moments = blockMomentList(history, bh.block_id);
      if (!moments.length) return;
      out.push({
        index: idx,
        startLine: span.startLine,
        blockId: bh.block_id,
        entries: foldMoments(moments),
        moments,
      });
    });
    return out;
  }, [history, spans]);

  const measure = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    const next: Record<number, number> = {};
    for (const b of railBlocks) {
      const lineNo = Math.min(Math.max(1, b.startLine), doc.lines);
      next[b.index] = view.lineBlockAt(doc.line(lineNo).from).top;
    }
    setTops((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [railBlocks, viewRef]);

  useEffect(() => {
    if (!loaded) return;
    const id = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(id);
  }, [railBlocks, markdown, loaded, measure]);

  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);

  const activeMoment = viewer ? viewer.moments.find((m) => m.id === viewer.momentId) ?? null : null;

  const openViewer = (e: React.MouseEvent<HTMLElement>, blockId: string, moments: Moment[], moment: Moment) => {
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.max(12, Math.min(rect.right + 12, window.innerWidth - 400));
    const y = Math.max(56, Math.min(rect.top - 10, window.innerHeight - 360));
    setViewer({ blockId, moments, momentId: moment.id, x, y });
    setMode("plain");
  };

  const step = useCallback(
    (dir: -1 | 1) => {
      setViewer((v) => {
        if (!v) return v;
        const idx = v.moments.findIndex((m) => m.id === v.momentId);
        if (idx < 0) return v;
        const next = Math.max(0, Math.min(v.moments.length - 1, idx + dir));
        if (next === idx) return v;
        return { ...v, momentId: v.moments[next].id };
      });
    },
    [],
  );

  // Close the viewer on outside clicks.
  useEffect(() => {
    if (!viewer) return;
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest(".mread") || target?.closest(".brail-dot") || target?.closest(".brail-add")) return;
      setViewer(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [viewer]);

  // ↑/↓ step, Esc closes.
  useEffect(() => {
    if (!viewer) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setViewer(null);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        step(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewer, step]);

  // Word-level against-now diff for the open moment, computed at view time.
  useEffect(() => {
    if (!viewer || !activeMoment || mode !== "diff") {
      setDiff(null);
      setDiffState("idle");
      return;
    }
    let cancelled = false;
    setDiffState("loading");
    setDiffError("");
    app.backend
      .compareMoments(noteId, viewer.blockId, activeMoment.id, "now")
      .then((res) => {
        if (cancelled) return;
        setDiff(res);
        setDiffState("idle");
      })
      .catch((e) => {
        if (cancelled) return;
        setDiffState("error");
        setDiffError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [viewer, activeMoment, mode, noteId, app.backend]);

  const saveMoment = async (blockId: string) => {
    if (savingBlock) return;
    setSavingBlock(blockId);
    try {
      await app.backend.blockCommit(noteId, blockId);
      await onReload();
      app.toast("Moment saved", "ok");
    } catch (e) {
      app.toast(`Could not save moment: ${String(e)}`, "error");
    } finally {
      setSavingBlock(null);
    }
  };

  const blockInfo = viewer && history ? history.blocks.find((b) => b.block_id === viewer.blockId) ?? null : null;
  const takeIndex =
    blockInfo && activeMoment ? blockInfo.takes.findIndex((t) => t.take_id === activeMoment.take_id) : -1;
  const takeLabel =
    blockInfo && takeIndex >= 0 ? takeName(takeIndex, blockInfo.takes[takeIndex].label) : null;
  const takeCount = blockInfo?.takes.length ?? 1;
  const stepIndex = viewer && activeMoment ? viewer.moments.findIndex((m) => m.id === activeMoment.id) : -1;

  return (
    <>
      {railBlocks.length > 0 && (
        <div className="brail" data-testid="block-rail" aria-label="Block history">
          {railBlocks.map((b) => {
            const top = tops[b.index];
            if (top === undefined) return null;
            return (
              <div
                className="brail-entry"
                key={b.blockId}
                style={{ top: top + 2 }}
                data-block-id={b.blockId}
              >
                <button
                  type="button"
                  className="brail-add"
                  data-testid="rail-save-moment"
                  title="Save a moment of this block"
                  aria-label="Save a moment of this block"
                  disabled={savingBlock === b.blockId}
                  onClick={(e) => {
                    e.stopPropagation();
                    void saveMoment(b.blockId);
                  }}
                >
                  <Icon name="plus" size={8} />
                </button>
                {b.entries.map((entry, k) => {
                  if (entry.kind === "fold") {
                    const first = entry.moments[0];
                    const last = entry.moments[entry.moments.length - 1];
                    const label = `${entry.moments.length} quiet saves · ${dayLabel(first.created_at)} ${clockTime(
                      first.created_at,
                    )} – ${dayLabel(last.created_at)} ${clockTime(last.created_at)}`;
                    return (
                      <button
                        type="button"
                        key={k}
                        className={`brail-dot fold ${viewer?.blockId === b.blockId && entry.moments.some((m) => m.id === viewer.momentId) ? "on" : ""}`}
                        data-testid="rail-fold"
                        data-count={entry.moments.length}
                        title={label}
                        aria-label={`${entry.moments.length} quiet saves`}
                        onClick={(e) => openViewer(e, b.blockId, b.moments, first)}
                      >
                        <span>{entry.moments.length} quiet saves</span>
                      </button>
                    );
                  }
                  const m = entry.moments[0];
                  const label =
                    entry.kind === "manual"
                      ? `Manual${m.label ? ` · “${m.label}”` : ""} · ${timeAgo(m.created_at)}`
                      : entry.kind === "bracket"
                        ? `${m.label ?? "Bracket save"} · ${timeAgo(m.created_at)}`
                        : `Quiet save${m.label ? ` · ${m.label}` : ""} · ${timeAgo(m.created_at)}`;
                  return (
                    <button
                      type="button"
                      key={k}
                      className={`brail-dot ${entry.kind} ${viewer?.momentId === m.id ? "on" : ""}`}
                      data-testid="rail-dot"
                      data-kind={entry.kind}
                      data-moment-id={m.id}
                      title={label}
                      aria-label={label}
                      onClick={(e) => openViewer(e, b.blockId, b.moments, m)}
                    >
                      <i />
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {viewer && activeMoment && (
        <div
          className="mread"
          data-testid="moment-pop"
          style={{ left: viewer.x, top: viewer.y }}
          role="dialog"
          aria-label="Moment"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mread-head">
            <span className={`mread-kind ${activeMoment.kind}`}>
              <i />
              {momentKindLabel(activeMoment)}
            </span>
            {takeCount > 1 && takeLabel && <span className="mread-take">{takeLabel}</span>}
            <span className="mread-when">{timeAgo(activeMoment.created_at)}</span>
            <div className="mread-steps">
              <button
                type="button"
                data-testid="pop-prev"
                disabled={stepIndex <= 0}
                onClick={() => step(-1)}
                title="Newer moment (↑)"
                aria-label="Newer moment"
              >
                ↑
              </button>
              <span className="mread-pos">
                {stepIndex + 1}/{viewer.moments.length}
              </span>
              <button
                type="button"
                data-testid="pop-next"
                disabled={stepIndex < 0 || stepIndex >= viewer.moments.length - 1}
                onClick={() => step(1)}
                title="Older moment (↓)"
                aria-label="Older moment"
              >
                ↓
              </button>
            </div>
            <button
              type="button"
              className="mread-close"
              onClick={() => setViewer(null)}
              aria-label="Close moment"
            >
              <Icon name="close" size={10} />
            </button>
          </div>
          <div className="mread-sub">
            {dayLabel(activeMoment.created_at)} · {clockTime(activeMoment.created_at)}
          </div>
          <div className="mread-toggle" role="tablist" aria-label="Moment reading">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "plain"}
              data-testid="pop-plain"
              className={mode === "plain" ? "on" : ""}
              onClick={() => setMode("plain")}
            >
              Plain
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "diff"}
              data-testid="pop-diff"
              className={mode === "diff" ? "on" : ""}
              onClick={() => setMode("diff")}
            >
              Against now
            </button>
          </div>
          {mode === "plain" ? (
            <div className="mread-text" data-testid="pop-text">
              {activeMoment.text || <span className="faint">— empty take —</span>}
            </div>
          ) : diffState === "loading" ? (
            <div className="mread-text faint">Comparing…</div>
          ) : diffState === "error" ? (
            <div className="mread-text mread-err">Could not compare: {diffError}</div>
          ) : diff ? (
            <div className="mread-text mread-diff" data-testid="pop-diff-text">
              {diff.change_count === 0 ? (
                <span className="faint">Same as now.</span>
              ) : (
                diff.unified_runs.map((r, i) =>
                  r.kind === "equal" ? (
                    <span key={i}>{r.text}</span>
                  ) : r.kind === "delete" ? (
                    <del key={i}>{r.text}</del>
                  ) : (
                    <ins key={i}>{r.text}</ins>
                  ),
                )
              )}
              <div className="mread-count">
                {diff.change_count} change{diff.change_count === 1 ? "" : "s"} since
              </div>
            </div>
          ) : null}
          <div className="mread-foot">
            <span className="mread-note">Restore saves now first. Nothing is lost.</span>
            <HoldButton
              label="Hold to restore"
              holdingLabel="Restoring…"
              onComplete={() => {
                const target = activeMoment;
                setViewer(null);
                void onRestoreMoment(viewer.blockId, target.id);
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
