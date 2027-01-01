import { useMemo } from "react";
import { wordsIn } from "../lib/format";
import { InlineProse, Prose } from "../ui";
import { stripMarkdown } from "../lib/markdown";
import type { DiffResult, HistoryView, NoteAtView, NoteRead } from "../lib/types";
import { aimKey, type Aim } from "./aim";
import { wordDiff } from "./diff";
import { blockFirstMomentAt, findMoment, noteMomentTitle, shortDate, takeName } from "./util";

type SlotLabel = "added later" | "not yet written";

function slotLabelFor(history: HistoryView, blockId: string, momentCreatedAt: number): SlotLabel {
  const first = blockFirstMomentAt(history, blockId);
  if (first === null) return "added later";
  return first > momentCreatedAt ? "added later" : "not yet written";
}

interface RowSpec {
  blockId: string;
  state: "present" | "removed" | "missing";
  thenText?: string;
  nowText?: string;
  slot?: SlotLabel;
}

export function SingleView({
  read,
  history,
  selected,
  noteAt,
  diff,
  diffLoading,
  paneMode,
  onPaneMode,
}: {
  read: NoteRead;
  history: HistoryView;
  selected: Aim;
  noteAt: NoteAtView | null;
  diff: DiffResult | null;
  diffLoading?: boolean;
  paneMode: "read" | "diff";
  onPaneMode: (mode: "read" | "diff") => void;
}) {
  const nowBlocks = read.note.blocks;
  const nowById = useMemo(() => new Map(nowBlocks.map((b) => [b.id, b])), [nowBlocks]);

  const noteMoment =
    selected.kind === "note-moment"
      ? history.note_moments.find((m) => m.id === selected.momentId) ?? null
      : null;

  const blockRef = selected.kind === "block-moment" ? findMoment(history, selected.momentId) : null;

  const rows = useMemo<RowSpec[]>(() => {
    if (selected.kind !== "note-moment" || !noteAt) return [];
    const pastBlocks = [...noteAt.blocks].sort((a, b) => a.position - b.position);
    const pastById = new Map(pastBlocks.map((b) => [b.block_id, b]));
    const rowIds: string[] = nowBlocks.map((b) => b.id);
    let lastPresent: string | null = null;
    for (const pb of pastBlocks) {
      if (nowById.has(pb.block_id)) {
        lastPresent = pb.block_id;
        continue;
      }
      if (!rowIds.includes(pb.block_id)) {
        const at = lastPresent ? rowIds.indexOf(lastPresent) + 1 : 0;
        rowIds.splice(at, 0, pb.block_id);
      }
      lastPresent = pb.block_id;
    }
    const createdAt = noteMoment?.created_at ?? 0;
    return rowIds.map((blockId) => {
      const past = pastById.get(blockId);
      const now = nowById.get(blockId);
      if (past && now) {
        return { blockId, state: "present", thenText: past.text, nowText: now.text };
      }
      if (past && !now) {
        return { blockId, state: "removed", thenText: past.text };
      }
      return {
        blockId,
        state: "missing",
        nowText: now?.text ?? "",
        slot: slotLabelFor(history, blockId, createdAt),
      };
    });
  }, [selected, noteAt, nowBlocks, nowById, history, noteMoment]);

  const rowDiffs = useMemo(() => {
    const map: Record<string, DiffResult> = {};
    for (const row of rows) {
      if (row.state === "present") {
        map[row.blockId] = wordDiff(row.thenText ?? "", row.nowText ?? "");
      } else if (row.state === "removed") {
        map[row.blockId] = wordDiff(row.thenText ?? "", "");
      } else {
        map[row.blockId] = wordDiff("", row.nowText ?? "");
      }
    }
    return map;
  }, [rows]);

  const localCount = useMemo(
    () => Object.values(rowDiffs).reduce((n, d) => n + d.change_count, 0),
    [rowDiffs],
  );
  const changeCount = diff?.change_count ?? localCount;

  const isNow = selected.kind === "now";
  const title = noteMoment
    ? noteMomentTitle(noteMoment)
    : blockRef
      ? blockRef.moment.label ||
        (blockRef.moment.kind === "manual" ? "Manual save" : "Quiet save")
      : "";
  const when = noteMoment
    ? shortDate(noteMoment.created_at)
    : blockRef
      ? shortDate(blockRef.moment.created_at)
      : "";

  return (
    <div className="hist-pane" data-testid="single-view" data-selected={aimKey(selected)}>
      <div className="hist-pane-head">
        <div className="hp-title">
          {isNow ? (
            <span className="hp-name">Now · current text</span>
          ) : (
            <>
              <span className="hp-kicker">
                {selected.kind === "block-moment" && blockRef
                  ? `Then · Note ${blockRef.blockPosition + 1} · ${takeName(blockRef.takeIndex, blockRef.takeLabel)}`
                  : "Then"}
              </span>
              <span className="hp-name">“{title}” → now</span>
            </>
          )}
        </div>
        <div className="hp-right">
          {isNow ? (
            <span className="hp-meta">
              {wordsIn(stripMarkdown(read.markdown))} words
            </span>
          ) : (
            <>
              <span className="hp-meta" data-testid="single-count">
                {diffLoading ? "comparing…" : `${changeCount} change${changeCount === 1 ? "" : "s"} since`}
                {when ? ` · ${when}` : ""}
              </span>
              <div className="hp-toggle" role="tablist" aria-label="Pane reading">
                <button
                  type="button"
                  role="tab"
                  aria-selected={paneMode === "read"}
                  data-testid="pane-read"
                  className={paneMode === "read" ? "on" : ""}
                  onClick={() => onPaneMode("read")}
                >
                  Read
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={paneMode === "diff"}
                  data-testid="pane-diff"
                  className={paneMode === "diff" ? "on" : ""}
                  onClick={() => onPaneMode("diff")}
                >
                  Diff
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div
        key={aimKey(selected)}
        className={`hist-pane-body mode-${paneMode} ${isNow ? "now" : "then"} ${selected.kind}`}
        data-testid={paneMode === "diff" && !isNow ? "diff-pane" : "read-pane"}
        data-mode={paneMode}
      >
        {isNow && (
          <div className="hr-now">
            {nowBlocks.length === 0 ? (
              <p className="hr-empty-text">Empty note.</p>
            ) : (
              nowBlocks.map((b) => (
                <Prose key={b.id} markdown={b.text} variant="compact" className="hr-text sans hr-prose" />
              ))
            )}
          </div>
        )}

        {selected.kind === "block-moment" && blockRef && (
          <div className="hr-block-moment" data-testid="block-moment-view">
            {paneMode === "read" || !diff ? (
              blockRef.moment.text ? (
                <Prose markdown={blockRef.moment.text} variant="compact" className="hr-text serif hr-prose" />
              ) : (
                <p className="hr-text serif">— empty take —</p>
              )
            ) : diff.change_count === 0 ? (
              <p className="hr-text serif">Same as now.</p>
            ) : (
              <p className="hr-text serif">
                {diff.unified_runs.map((r, i) =>
                  r.kind === "equal" ? (
                    <span key={i}>
                      <InlineProse text={r.text} />
                    </span>
                  ) : r.kind === "delete" ? (
                    <del key={i}>
                      <InlineProse text={r.text} />
                    </del>
                  ) : (
                    <ins key={i}>
                      <InlineProse text={r.text} />
                    </ins>
                  ),
                )}
              </p>
            )}
            <div className="hr-block-meta">
              Block {blockRef.blockPosition + 1} · {takeName(blockRef.takeIndex, blockRef.takeLabel)} ·{" "}
              {blockRef.moment.kind === "manual" ? "Manual save" : "Quiet save"}
            </div>
          </div>
        )}

        {selected.kind === "note-moment" && rows.map((row) => {
          if (row.state === "missing") {
            const label = row.slot ?? "added later";
            const d = rowDiffs[row.blockId];
            return (
              <div
                key={row.blockId}
                className={`hr-slot ${label === "added later" ? "later" : "unwritten"}`}
                data-testid="read-slot"
                data-slot={label}
              >
                <span className="hr-slot-label">{label}</span>
                {paneMode === "diff" && d ? (
                  <span className="hr-slot-text">
                    {d.new_runs.map((r, i) =>
                      r.kind === "insert" ? (
                        <ins key={i}>
                          <InlineProse text={r.text} />
                        </ins>
                      ) : (
                        <span key={i}>
                          <InlineProse text={r.text} />
                        </span>
                      ),
                    )}
                  </span>
                ) : (
                  <span className="hr-slot-text">
                    <InlineProse text={row.nowText ?? ""} />
                  </span>
                )}
              </div>
            );
          }
          if (row.state === "removed") {
            const d = rowDiffs[row.blockId];
            return (
              <div key={row.blockId} className="hr-row removed" data-testid="read-row" data-state="removed">
                {paneMode === "diff" && d ? (
                  <p className="hr-text serif">
                    {d.old_runs.map((r, i) =>
                      r.kind === "delete" ? (
                        <del key={i}>
                          <InlineProse text={r.text} />
                        </del>
                      ) : (
                        <span key={i}>
                          <InlineProse text={r.text} />
                        </span>
                      ),
                    )}
                  </p>
                ) : (
                  <Prose markdown={row.thenText ?? ""} variant="compact" className="hr-text serif hr-prose" />
                )}
                <span className="hr-tag rose">since removed</span>
              </div>
            );
          }
          const d = rowDiffs[row.blockId];
          const changed = !!d && d.change_count > 0;
          return (
            <div
              key={row.blockId}
              className={`hr-row ${changed ? "changed" : ""}`}
              data-testid="read-row"
              data-state="present"
              data-changed={changed ? "true" : "false"}
            >
              {paneMode === "diff" && d ? (
                <p className="hr-text serif">
                  {d.unified_runs.map((r, i) =>
                    r.kind === "equal" ? (
                      <span key={i}>
                        <InlineProse text={r.text} />
                      </span>
                    ) : r.kind === "delete" ? (
                      <del key={i}>
                        <InlineProse text={r.text} />
                      </del>
                    ) : (
                      <ins key={i}>
                        <InlineProse text={r.text} />
                      </ins>
                    ),
                  )}
                </p>
              ) : (
                <Prose markdown={row.thenText ?? ""} variant="compact" className="hr-text serif hr-prose" />
              )}
              {paneMode === "read" && changed && <span className="hr-tag">changed since</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
