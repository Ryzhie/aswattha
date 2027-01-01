import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import type {
  BlockView,
  DiffResult,
  HistoryView,
  NoteAtView,
  NoteMoment,
  NoteRead,
  NoteSummary,
} from "../lib/types";
import { aimKey, type Aim } from "./aim";
import { wordDiff } from "./diff";
import { HoldButton } from "./HoldButton";
import {
  blockFirstMomentAt,
  findMoment,
  noteMomentSub,
  noteMomentTitle,
  shortDate,
  takeName,
} from "./util";

type SlotLabel = "added later" | "not yet written" | "since removed";

function slotLabelFor(history: HistoryView, blockId: string, momentCreatedAt: number): SlotLabel {
  const first = blockFirstMomentAt(history, blockId);
  if (first === null) return "added later";
  return first > momentCreatedAt ? "added later" : "not yet written";
}

interface ColDesc {
  key: string;
  aim: Aim;
  isNow: boolean;
  kicker: string;
  name: string;
  sub: string;
  changes: number;
  noteMoment?: NoteMoment;
}

interface ThenCell {
  kind: "note" | "block" | "skip";
  present: boolean;
  text: string;
}

function thenCell(aim: Aim, rowId: string, noteAtById: Record<string, NoteAtView>, history: HistoryView): ThenCell {
  if (aim.kind === "note-moment") {
    const na = noteAtById[aim.momentId];
    const e = na?.blocks.find((b) => b.block_id === rowId);
    return e ? { kind: "note", present: true, text: e.text } : { kind: "note", present: false, text: "" };
  }
  if (aim.kind === "block-moment") {
    if (aim.blockId !== rowId) return { kind: "skip", present: false, text: "" };
    const ref = findMoment(history, aim.momentId);
    return ref
      ? { kind: "block", present: true, text: ref.moment.text }
      : { kind: "block", present: false, text: "" };
  }
  return { kind: "skip", present: false, text: "" };
}

export function Compare({
  noteId,
  read,
  history,
  noteAtById,
  aims,
  activeCol,
  onActiveCol,
  onAims,
  onDropMoment,
  onRestore,
  onSaveDiff,
  savingDiff,
  savedDiffNote,
  onOpenDiffNote,
  onOpenNote,
}: {
  noteId: string;
  read: NoteRead;
  history: HistoryView;
  noteAtById: Record<string, NoteAtView>;
  aims: Aim[];
  activeCol: number;
  onActiveCol: (i: number) => void;
  onAims: (next: Aim[]) => void;
  onDropMoment: (momentId: string) => void;
  onRestore: (aim: Aim) => void;
  onSaveDiff: () => void;
  savingDiff?: boolean;
  savedDiffNote?: NoteSummary | null;
  onOpenDiffNote?: () => void;
  onOpenNote: () => void;
}) {
  const [menuCol, setMenuCol] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  void noteId;

  useEffect(() => {
    if (menuCol === null) return;
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as HTMLElement | null;
      if (t?.closest(".cmp-menu") || t?.closest(".cmp-aim")) return;
      setMenuCol(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setMenuCol(null);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuCol]);

  const nowBlocks = read.note.blocks;
  const nowById = useMemo(() => new Map(nowBlocks.map((b) => [b.id, b])), [nowBlocks]);

  const rowIds = useMemo(() => {
    const ids: string[] = nowBlocks.map((b) => b.id);
    for (const aim of aims) {
      if (aim.kind === "note-moment") {
        const na = noteAtById[aim.momentId];
        if (!na) continue;
        for (const e of [...na.blocks].sort((a, b) => a.position - b.position)) {
          if (!ids.includes(e.block_id)) ids.push(e.block_id);
        }
      } else if (aim.kind === "block-moment") {
        if (!ids.includes(aim.blockId)) ids.push(aim.blockId);
      }
    }
    return ids;
  }, [nowBlocks, aims, noteAtById]);

  const model = useMemo(() => {
    // Per then-column row diffs.
    const thenDiffs: Array<Record<string, DiffResult>> = aims.map((aim) => {
      const map: Record<string, DiffResult> = {};
      for (const rowId of rowIds) {
        const cell = thenCell(aim, rowId, noteAtById, history);
        if (cell.kind === "skip") continue;
        if (cell.kind === "note" && !cell.present) continue;
        const now = nowById.get(rowId);
        map[rowId] = wordDiff(cell.text, now?.text ?? "");
      }
      return map;
    });

    const thenCounts = aims.map((aim, ci) => {
      let n = 0;
      for (const rowId of rowIds) {
        const cell = thenCell(aim, rowId, noteAtById, history);
        if (cell.kind === "skip") continue;
        const now = nowById.get(rowId);
        if (cell.kind === "note" && !cell.present) {
          if (now) n += wordDiff("", now.text).change_count;
          continue;
        }
        const d = thenDiffs[ci][rowId];
        if (d) n += d.change_count;
      }
      return n;
    });

    const refAim = aims[aims.length - 1] ?? null;
    const nowDiffs: Record<string, DiffResult | null> = {};
    let nowCount = 0;
    for (const rowId of rowIds) {
      const now = nowById.get(rowId);
      if (!refAim) {
        nowDiffs[rowId] = null;
        continue;
      }
      const cell = thenCell(refAim, rowId, noteAtById, history);
      if (cell.kind === "skip") {
        nowDiffs[rowId] = null;
        continue;
      }
      if (cell.kind === "note" && !cell.present) {
        if (now) {
          const d = wordDiff("", now.text);
          nowDiffs[rowId] = d;
          nowCount += d.change_count;
        } else {
          nowDiffs[rowId] = null;
        }
        continue;
      }
      if (now) {
        const d = wordDiff(cell.text, now.text);
        nowDiffs[rowId] = d;
        nowCount += d.change_count;
      } else {
        nowDiffs[rowId] = null;
        nowCount += wordDiff(cell.text, "").change_count;
      }
    }

    return { thenDiffs, thenCounts, nowDiffs, nowCount };
  }, [aims, rowIds, noteAtById, history, nowById]);

  const cols: ColDesc[] = useMemo(() => {
    const out: ColDesc[] = aims.map((aim, i) => {
      if (aim.kind === "note-moment") {
        const nm = history.note_moments.find((m) => m.id === aim.momentId);
        return {
          key: aimKey(aim),
          aim,
          isNow: false,
          kicker: "Then",
          name: nm ? noteMomentTitle(nm) : "Missing version",
          sub: nm ? `${noteMomentSub(nm)} · ${shortDate(nm.created_at)}` : "",
          changes: model.thenCounts[i] ?? 0,
          noteMoment: nm,
        };
      }
      const ref = aim.kind === "block-moment" ? findMoment(history, aim.momentId) : null;
      const takeLabel = ref ? takeName(ref.takeIndex, ref.takeLabel) : "Take";
      const mLabel = ref?.moment.label
        ? ref.moment.label
        : ref?.moment.kind === "manual"
          ? "Manual save"
          : "Quiet save";
      return {
        key: aimKey(aim),
        aim,
        isNow: false,
        kicker: `Then · Note ${(ref?.blockPosition ?? 0) + 1} · ${takeLabel}`,
        name: mLabel,
        sub: ref ? shortDate(ref.moment.created_at) : "",
        changes: model.thenCounts[i] ?? 0,
      };
    });
    out.push({
      key: "now",
      aim: { kind: "now" },
      isNow: true,
      kicker: "Now",
      name: "Now",
      sub: "current text",
      changes: model.nowCount,
    });
    return out;
  }, [aims, history, model]);

  const refCol = cols.length >= 2 ? cols[cols.length - 2] : null;
  const refAim = refCol ? refCol.aim : null;
  const hasNoteAim = aims.some((a) => a.kind === "note-moment");

  const sortedNoteMoments = useMemo(
    () => [...history.note_moments].sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id)),
    [history.note_moments],
  );

  const addColumn = () => {
    if (aims.length >= 3) return;
    const taken = new Set(aims.map((a) => aimKey(a)));
    const candidates = [...sortedNoteMoments].reverse();
    const pick =
      candidates.find((nm) => nm.kind === "manual" && !taken.has(aimKey({ kind: "note-moment", momentId: nm.id }))) ??
      candidates.find((nm) => !taken.has(aimKey({ kind: "note-moment", momentId: nm.id })));
    if (pick) onAims([...aims, { kind: "note-moment", momentId: pick.id }]);
  };

  return (
    <div className="cmp-wrap" ref={rootRef}>
      <div className="cmp-bar">
        <span className="cmp-hint">
          Drag a timeline node into Compare, or re-aim any column header. “Now” is always a standing column.
        </span>
        <button
          type="button"
          className="ui-btn ui-btn-secondary cmp-add"
          data-testid="add-column"
          disabled={aims.length >= 3}
          onClick={addColumn}
          title={aims.length >= 3 ? "Up to 4 columns including Now" : "Add a column"}
        >
          <Icon name="plus" size={12} />
          Add column
        </button>
      </div>

      <div
        className={`cmp-grid ${dragOver ? "dragover" : ""}`}
        data-testid="compare-grid"
        style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const id =
            e.dataTransfer.getData("text/aswattha-moment") || e.dataTransfer.getData("text/plain");
          if (id) onDropMoment(id);
        }}
      >
        {cols.map((col, ci) => {
          const isNow = col.isNow;
          const active = !isNow && ci === activeCol;
          return (
            <div
              key={`head:${col.key}`}
              className={`cmp-head ${isNow ? "now" : "then"} ${active ? "active" : ""}`}
              data-testid="compare-col"
              data-aim={aimKey(col.aim)}
              data-now={isNow ? "true" : "false"}
              onClick={() => {
                if (!isNow) onActiveCol(ci);
              }}
            >
              <div className="cmp-head-top">
                {isNow ? (
                  <span className="cmp-title">
                    <span className="cmp-kicker">Now</span>
                    <span className="cmp-badge">now</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="cmp-aim"
                    data-testid="col-aim"
                    onClick={(e) => {
                      e.stopPropagation();
                      onActiveCol(ci);
                      setMenuCol(menuCol === ci ? null : ci);
                    }}
                    title="Re-aim this column to any take's any moment"
                  >
                    <span className="cmp-kicker">{col.kicker}</span>
                    <span className="cmp-name">{col.name}</span>
                    <Icon name="chevronDown" size={12} />
                  </button>
                )}
                {!isNow && aims.length > 1 && (
                  <button
                    type="button"
                    className="cmp-x"
                    data-testid="remove-column"
                    aria-label="Remove column"
                    title="Remove column"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAims(aims.filter((_, i) => i !== ci));
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
              <div className="cmp-meta">
                <span className="cmp-sub">{col.sub}</span>
                <span className="cmp-count" data-testid="col-changes">
                  {col.changes} change{col.changes === 1 ? "" : "s"} since
                </span>
              </div>

              {menuCol === ci && !isNow && (
                <div className="cmp-menu" data-testid="aim-menu" onClick={(e) => e.stopPropagation()}>
                  <div className="cmp-menu-group">Note versions</div>
                  {sortedNoteMoments.length === 0 && <div className="cmp-menu-empty">No versions yet.</div>}
                  {sortedNoteMoments.map((nm) => {
                    const next: Aim = { kind: "note-moment", momentId: nm.id };
                    return (
                      <button
                        type="button"
                        key={nm.id}
                        className={`cmp-menu-item ${aimKey(col.aim) === aimKey(next) ? "on" : ""}`}
                        data-testid="aim-option"
                        data-aim-kind="note-moment"
                        data-moment-id={nm.id}
                        onClick={() => {
                          onAims(aims.map((a, i) => (i === ci ? next : a)));
                          setMenuCol(null);
                        }}
                      >
                        <span className="mi-name">{noteMomentTitle(nm)}</span>
                        <span className="mi-meta">
                          {noteMomentSub(nm)} · {shortDate(nm.created_at)}
                        </span>
                      </button>
                    );
                  })}
                  {history.blocks.map((b) => (
                    <div key={b.block_id}>
                      <div className="cmp-menu-group">
                        Block {b.position + 1} · {b.takes.length} take{b.takes.length === 1 ? "" : "s"}
                      </div>
                      {b.takes.map((t, ti) => (
                        <div key={t.take_id}>
                          {[...t.moments]
                            .sort((a, b2) => b2.created_at - a.created_at || b2.id.localeCompare(a.id))
                            .slice(0, 8)
                            .map((m) => {
                              const next: Aim = {
                                kind: "block-moment",
                                blockId: b.block_id,
                                takeId: t.take_id,
                                momentId: m.id,
                              };
                              return (
                                <button
                                  type="button"
                                  key={m.id}
                                  className={`cmp-menu-item sub ${aimKey(col.aim) === aimKey(next) ? "on" : ""}`}
                                  data-testid="aim-option"
                                  data-aim-kind="block-moment"
                                  data-moment-id={m.id}
                                  onClick={() => {
                                    onAims(aims.map((a, i) => (i === ci ? next : a)));
                                    setMenuCol(null);
                                  }}
                                >
                                  <span className="mi-name">
                                    {takeName(ti, t.label)} · {m.label || (m.kind === "manual" ? "Manual save" : "Quiet save")}
                                  </span>
                                  <span className="mi-meta">{shortDate(m.created_at)}</span>
                                </button>
                              );
                            })}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {rowIds.map((rowId) => {
          const now: BlockView | undefined = nowById.get(rowId);
          const nowDiff = model.nowDiffs[rowId] ?? null;
          return cols.map((col, ci) => {
            if (col.isNow) {
              if (!now) {
                const inThen = aims.some((a) => {
                  const c = thenCell(a, rowId, noteAtById, history);
                  return c.present;
                });
                if (!inThen) {
                  return <div key={`${rowId}:${col.key}`} className="cmp-cell now blank" />;
                }
                return (
                  <div key={`${rowId}:${col.key}`} className="cmp-cell now" data-testid="cmp-cell">
                    <div className="cmp-slot removed" data-testid="cmp-slot" data-slot="since removed">
                      <span>since removed</span>
                    </div>
                  </div>
                );
              }
              return (
                <div key={`${rowId}:${col.key}`} className="cmp-cell now" data-testid="cmp-cell">
                  <p className="cmp-text">
                    {nowDiff
                      ? nowDiff.new_runs.map((r, i) =>
                          r.kind === "insert" ? (
                            <ins key={i}>{r.text}</ins>
                          ) : (
                            <span key={i}>{r.text}</span>
                          ),
                        )
                      : now.text}
                  </p>
                </div>
              );
            }
            const aim = col.aim;
            const cell = thenCell(aim, rowId, noteAtById, history);
            if (cell.kind === "skip") {
              return <div key={`${rowId}:${col.key}`} className="cmp-cell then blank" />;
            }
            if (cell.kind === "note" && !cell.present) {
              if (!now) {
                return <div key={`${rowId}:${col.key}`} className="cmp-cell then blank" />;
              }
              const nm = history.note_moments.find((m) => m.id === (aim.kind === "note-moment" ? aim.momentId : ""));
              const label = slotLabelFor(history, rowId, nm?.created_at ?? 0);
              return (
                <div key={`${rowId}:${col.key}`} className="cmp-cell then" data-testid="cmp-cell">
                  <div
                    className={`cmp-slot ${label === "added later" ? "later" : "unwritten"}`}
                    data-testid="cmp-slot"
                    data-slot={label}
                  >
                    <span>{label}</span>
                  </div>
                </div>
              );
            }
            const d = model.thenDiffs[ci]?.[rowId];
            return (
              <div key={`${rowId}:${col.key}`} className="cmp-cell then" data-testid="cmp-cell">
                <p className="cmp-text">
                  {d
                    ? d.old_runs.map((r, i) =>
                        r.kind === "delete" ? <del key={i}>{r.text}</del> : <span key={i}>{r.text}</span>,
                      )
                    : cell.text}
                </p>
                {!now && <span className="cmp-tag rose">since removed</span>}
              </div>
            );
          });
        })}
      </div>

      <div className="hist-foot">
        <span className="hf-note">
          Restore saves now first. Word-level diff is computed at view time — nothing is stored.
        </span>
        <div className="hf-actions">
          {savedDiffNote && onOpenDiffNote && (
            <button type="button" className="ui-btn ui-btn-secondary" data-testid="open-diff-note" onClick={onOpenDiffNote}>
              Open diff note
            </button>
          )}
          <HoldButton
            label={`Hold to restore${refCol ? ` “${refCol.name.slice(0, 22)}”` : ""}`}
            holdingLabel="Restoring…"
            onComplete={() => {
              if (refAim) onRestore(refAim);
            }}
          />
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            data-testid="save-diff"
            disabled={!!savingDiff || !hasNoteAim}
            title={hasNoteAim ? "Save this diff as a new stream" : "Aim a column at a whole-stream version to save its diff"}
            onClick={onSaveDiff}
          >
            {savingDiff ? "Saving…" : "Save diff as stream"}
          </button>
          <button type="button" className="ui-btn ui-btn-secondary" onClick={onOpenNote}>
            Open note
          </button>
        </div>
      </div>
    </div>
  );
}
