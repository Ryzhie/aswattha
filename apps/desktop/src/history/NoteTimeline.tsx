import { useMemo, useRef } from "react";
import { timeAgo } from "../lib/format";
import { Icon } from "../lib/icons";
import type { Fork, HistoryView, NoteMoment, NoteRead } from "../lib/types";
import type { Aim } from "./aim";
import { noteMomentTitle, shortDate, shortDateTime } from "./util";

export type TimelineItem =
  | { type: "moment"; moment: NoteMoment; key: string }
  | { type: "fold"; moments: NoteMoment[]; key: string }
  | { type: "now"; key: "now" };

function isBracketNoteMoment(nm: NoteMoment): boolean {
  const l = (nm.label ?? "").trim().toLowerCase();
  return l === "before restore" || l.startsWith("before ") || l.startsWith("after ");
}

function isFoldableNoteMoment(nm: NoteMoment): boolean {
  return nm.kind === "auto" && nm.label !== "initial" && !isBracketNoteMoment(nm);
}

export function buildTimelineItems(history: HistoryView): TimelineItem[] {
  const sorted = [...history.note_moments].sort(
    (a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
  );
  const items: TimelineItem[] = [];
  let i = 0;
  while (i < sorted.length) {
    const nm = sorted[i];
    if (isFoldableNoteMoment(nm)) {
      let j = i;
      while (j < sorted.length && isFoldableNoteMoment(sorted[j])) j++;
      const run = sorted.slice(i, j);
      if (run.length >= 2) items.push({ type: "fold", moments: run, key: `fold:${run[0].id}` });
      else items.push({ type: "moment", moment: run[0], key: run[0].id });
      i = j;
    } else {
      items.push({ type: "moment", moment: nm, key: nm.id });
      i++;
    }
  }
  items.push({ type: "now", key: "now" });
  return items;
}

export function NoteTimeline({
  history,
  read,
  forks,
  selected,
  expandedFold,
  onExpandFold,
  onSelect,
  onOpenFork,
}: {
  history: HistoryView;
  read: NoteRead;
  forks: Fork[];
  selected: Aim;
  expandedFold: string | null;
  onExpandFold: (key: string | null) => void;
  onSelect: (momentId: string | null) => void;
  onOpenFork: (noteId: string) => void;
}) {
  const items = useMemo(() => buildTimelineItems(history), [history]);
  const nodesRef = useRef<HTMLDivElement | null>(null);
  const scrubbing = useRef(false);
  const scrubMoved = useRef(false);

  const selectedId = selected.kind === "note-moment" ? selected.momentId : selected.kind === "now" ? "now" : null;

  const selectedItemIndex = useMemo(() => {
    if (selectedId === "now") return items.length - 1;
    if (!selectedId) return -1;
    return items.findIndex((it) =>
      it.type === "moment"
        ? it.moment.id === selectedId
        : it.type === "fold"
          ? it.moments.some((m) => m.id === selectedId)
          : false,
    );
  }, [items, selectedId]);

  const fillPct =
    selectedItemIndex >= 0 && items.length > 0 ? ((selectedItemIndex + 0.5) / items.length) * 100 : 0;

  const itemIndexForMoment = (momentId: string | null | undefined): number => {
    if (!momentId) return items.length - 1;
    const idx = items.findIndex((it) =>
      it.type === "moment"
        ? it.moment.id === momentId
        : it.type === "fold"
          ? it.moments.some((m) => m.id === momentId)
          : false,
    );
    return idx >= 0 ? idx : items.length - 1;
  };

  const forkPlacements = useMemo(
    () =>
      forks.map((fork, i) => {
        const originIdx = itemIndexForMoment(fork.from_moment_id);
        const originPct = ((originIdx + 0.5) / Math.max(1, items.length)) * 100;
        const chipPct = Math.max(8, Math.min(94, originPct + 7 + (i % 3) * 15));
        return { fork, originPct, chipPct };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [forks, items],
  );

  const selectFromX = (clientX: number) => {
    const el = nodesRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const raw = Math.floor(((clientX - rect.left) / rect.width) * items.length);
    const idx = Math.max(0, Math.min(items.length - 1, raw));
    const item = items[idx];
    if (!item) return;
    if (item.type === "now") onSelect(null);
    else if (item.type === "moment") onSelect(item.moment.id);
    else {
      onExpandFold(item.key);
      onSelect(item.moments[0].id);
    }
  };

  const startScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest(".tl-foldchip")) return;
    if (target.closest(".tl-foldrow")) return;
    scrubbing.current = true;
    scrubMoved.current = false;
    const startX = e.clientX;
    if (!target.closest(".tl-item")) selectFromX(startX);
    const onMove = (ev: PointerEvent) => {
      if (!scrubbing.current) return;
      if (Math.abs(ev.clientX - startX) > 4) {
        scrubMoved.current = true;
        selectFromX(ev.clientX);
      }
    };
    const onUp = () => {
      scrubbing.current = false;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.setTimeout(() => {
        scrubMoved.current = false;
      }, 0);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const pick = (momentId: string | null) => (e: React.MouseEvent) => {
    if (scrubMoved.current) return;
    e.stopPropagation();
    onSelect(momentId);
  };

  return (
    <div className="tl-wrap" data-testid="history-timeline">
      <div className="tl-track" aria-hidden="true">
        <div className="tl-fill" style={{ width: `${fillPct}%` }} />
      </div>
      <div className="tl-nodes" ref={nodesRef} onPointerDown={startScrub}>
        {items.map((item) => {
          if (item.type === "now") {
            const active = selectedId === "now";
            return (
              <button
                type="button"
                key="now"
                className={`tl-item tl-now ${active ? "sel" : ""}`}
                data-testid="tl-now"
                onClick={pick(null)}
                aria-label="Now"
              >
                <span className="tl-name">Now</span>
                <span className="tl-dotrow">
                  <span className="tl-dot now" />
                </span>
                <span className="tl-label">{timeAgo(read.note.updated_ms)}</span>
              </button>
            );
          }
          if (item.type === "fold") {
            const expanded = expandedFold === item.key;
            const anySelected = item.moments.some((m) => m.id === selectedId);
            const range = `${shortDate(item.moments[0].created_at)} – ${shortDate(
              item.moments[item.moments.length - 1].created_at,
            )}`;
            return (
              <div className={`tl-item tl-foldgroup ${anySelected ? "sel" : ""}`} key={item.key}>
                <span className="tl-name" />
                <span className="tl-dotrow">
                  {expanded ? (
                    <>
                      <span className="tl-foldrow">
                        {item.moments.map((m) => (
                          <button
                            type="button"
                            key={m.id}
                            className={`tl-mini ${selectedId === m.id ? "sel" : ""}`}
                            data-testid="tl-node"
                            data-kind="auto"
                            data-moment-id={m.id}
                            title={`${noteMomentTitle(m)} · ${shortDateTime(m.created_at)}`}
                            aria-label={`Quiet save · ${shortDateTime(m.created_at)}`}
                            onClick={pick(m.id)}
                          >
                            <i />
                          </button>
                        ))}
                      </span>
                      <button
                        type="button"
                        className="tl-foldchip small"
                        data-testid="tl-fold"
                        onClick={(e) => {
                          e.stopPropagation();
                          onExpandFold(null);
                        }}
                        aria-label={`Fold ${item.moments.length} quiet saves`}
                        title="Fold quiet saves"
                      >
                        <Icon name="chevronDown" size={12} />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="tl-foldchip"
                      data-testid="tl-fold"
                      data-count={item.moments.length}
                      onClick={(e) => {
                        e.stopPropagation();
                        onExpandFold(item.key);
                      }}
                      title={`Expand ${item.moments.length} quiet saves`}
                    >
                      <span>{item.moments.length} quiet saves</span>
                      <Icon name="chevronRight" size={12} />
                    </button>
                  )}
                </span>
                <span className="tl-label">{range}</span>
              </div>
            );
          }
          const nm = item.moment;
          const kind = nm.kind === "manual" ? "manual" : isBracketNoteMoment(nm) ? "bracket" : "auto";
          const isInitial = nm.kind === "auto" && nm.label === "initial";
          const name =
            nm.kind === "manual" || isInitial || kind === "bracket" ? noteMomentTitle(nm) : "";
          const active = selectedId === nm.id;
          const dragId = nm.id;
          return (
            <button
              type="button"
              key={item.key}
              className={`tl-item tl-node ${kind} ${isInitial ? "initial" : ""} ${active ? "sel" : ""}`}
              data-testid="tl-node"
              data-kind={kind}
              data-moment-id={nm.id}
              data-label={noteMomentTitle(nm)}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("text/aswattha-moment", dragId);
                e.dataTransfer.setData("text/plain", dragId);
                e.dataTransfer.effectAllowed = "copy";
              }}
              onClick={pick(nm.id)}
              title={`${noteMomentTitle(nm)} · ${shortDateTime(nm.created_at)}`}
              aria-label={`${noteMomentTitle(nm)} · ${shortDateTime(nm.created_at)}`}
            >
              <span className="tl-name">{name}</span>
              <span className="tl-dotrow">
                <span className={`tl-dot ${kind}`} />
              </span>
              <span className="tl-label">{shortDate(nm.created_at)}</span>
            </button>
          );
        })}
      </div>

      {forkPlacements.length > 0 && (
        <div className="tl-forks" data-testid="timeline-forks">
          <svg
            className="tl-branches"
            viewBox="0 0 1000 40"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {forkPlacements.map(({ fork, originPct, chipPct }) => {
              const ox = originPct * 10;
              const cx = chipPct * 10;
              const mid = (ox + cx) / 2;
              return (
                <path
                  key={fork.id}
                  d={`M ${ox} 0 C ${ox} 22, ${mid} 10, ${cx} 30`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>
          {forkPlacements.map(({ fork, chipPct }) => (
            <button
              type="button"
              key={fork.id}
              className="tl-fork"
              data-testid="tl-fork"
              data-note-id={fork.note_id}
              style={{ left: `${chipPct}%` }}
              onClick={() => onOpenFork(fork.note_id)}
              title={`Open fork · ${fork.title}`}
            >
              <Icon name="branch" size={12} />
              <span>{fork.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

