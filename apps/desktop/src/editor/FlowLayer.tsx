// W49 — the SVG + chip + picker layer for note-side flow connectors (W34 §4).
//
// Reads the thought stream's DOM to anchor each connector on its block's rail
// lead, lays the connectors out in lanes (`layoutFlowLinks`), and renders the
// always-visible verb chip on each edge. Clicking a chip opens the compact
// 5-row picker; the visual form (hue, glyph, end mark, dashed-when-inferred)
// is derived from the link kind so meaning and form always travel together.

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import type { BlockLinkKind, BlockLinkView } from "../lib/types";
import { FLOW_CONFIDENCE_FLOOR, FLOW_KINDS, flowKindDef, layoutFlowLinks, type FlowAnchor, type FlowSegment } from "./flowLinks";

export interface FlowDragLine {
  fromId: string;
  x: number;
  y: number;
}

interface FlowLayerProps {
  links: BlockLinkView[];
  streamRef: RefObject<HTMLDivElement | null>;
  /** Changes whenever the stream's rows (or their sizes) could have moved. */
  version: string;
  selectedId: string | null;
  pickerId: string | null;
  onTogglePicker: (id: string | null) => void;
  onPick: (link: BlockLinkView, kind: BlockLinkKind) => void;
  onRemove: (link: BlockLinkView) => void;
  drag: FlowDragLine | null;
}

interface Layout {
  anchors: Record<string, FlowAnchor>;
  w: number;
  h: number;
}

const EMPTY_LAYOUT: Layout = { anchors: {}, w: 0, h: 0 };

function FlowEndMark({ kind, x, y }: { kind: BlockLinkKind; x: number; y: number }) {
  if (kind === "opposes") {
    return <line className="flow-end" x1={x - 3} y1={y - 5} x2={x - 3} y2={y + 5} />;
  }
  if (kind === "questions") {
    return <circle className="flow-end open" cx={x - 4.5} cy={y} r={3.4} />;
  }
  if (kind === "defines") {
    return (
      <path
        className="flow-end"
        d={`M ${x - 9} ${y} L ${x - 5} ${y - 4} L ${x - 1} ${y} L ${x - 5} ${y + 4} Z`}
      />
    );
  }
  if (kind === "answers") {
    return (
      <path className="flow-end stroke" d={`M ${x - 10} ${y} L ${x - 5.5} ${y + 4.5} L ${x - 0.5} ${y - 4.5}`} />
    );
  }
  return <path className="flow-end" d={`M ${x - 8} ${y - 4.2} L ${x - 1.5} ${y} L ${x - 8} ${y + 4.2} Z`} />;
}

export function FlowLayer({
  links,
  streamRef,
  version,
  selectedId,
  pickerId,
  onTogglePicker,
  onPick,
  onRemove,
  drag,
}: FlowLayerProps) {
  const [layout, setLayout] = useState<Layout>(EMPTY_LAYOUT);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const measure = () => {
    const stream = streamRef.current;
    if (!stream) return;
    const sr = stream.getBoundingClientRect();
    const anchors: Record<string, FlowAnchor> = {};
    stream.querySelectorAll<HTMLElement>(".ts-row[data-block-id]").forEach((row) => {
      const id = row.getAttribute("data-block-id");
      if (!id) return;
      const lead = row.querySelector(".ts-lead") as HTMLElement | null;
      const r = (lead ?? row).getBoundingClientRect();
      if (!r.width && !r.height) return;
      anchors[id] = { x: r.left - sr.left + r.width / 2, y: r.top - sr.top + r.height / 2 };
    });
    const next: Layout = { anchors, w: stream.scrollWidth, h: stream.scrollHeight };
    setLayout((prev) =>
      prev.w === next.w && prev.h === next.h && JSON.stringify(prev.anchors) === JSON.stringify(next.anchors) ? prev : next,
    );
  };

  useLayoutEffect(() => {
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, links]);

  useEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(stream);
    window.addEventListener("resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", schedule);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamRef]);

  // Hover/selection highlights both endpoint rows (imperatively, so the
  // CodeMirror surfaces are never re-rendered for a hover).
  useEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    stream.querySelectorAll(".ts-row.flow-hl, .ts-row.flow-hl-start, .ts-row.flow-hl-end").forEach((el) =>
      el.classList.remove("flow-hl", "flow-hl-start", "flow-hl-end"),
    );
    const active = hoverId ?? selectedId;
    const link = links.find((l) => l.id === active);
    if (!link) return;
    const mark = (id: string, cls: string) => {
      const row = stream.querySelector(`.ts-row[data-block-id="${CSS.escape(id)}"]`);
      row?.classList.add("flow-hl", cls);
    };
    mark(link.from, "flow-hl-start");
    mark(link.to, "flow-hl-end");
  }, [hoverId, selectedId, links, streamRef]);

  // Esc closes the picker; a press anywhere else on the stream does too.
  useEffect(() => {
    if (!pickerId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onTogglePicker(null);
      }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest(".flow-picker") || t.closest(".flow-chip"))) return;
      onTogglePicker(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [pickerId, onTogglePicker]);

  const segments: FlowSegment[] = layoutFlowLinks(layout.anchors, links);
  const byId = new Map(links.map((l) => [l.id, l]));
  const active = segments.find((s) => s.id === pickerId);
  const activeLink = active ? byId.get(active.id) : undefined;
  const dragAnchor = drag ? layout.anchors[drag.fromId] : undefined;

  if (!segments.length && !dragAnchor) return null;

  const pickerLeft = active ? Math.max(6, Math.min(active.badge.x + 14, Math.max(6, layout.w - 258))) : 0;
  const pickerTop = active ? Math.max(6, Math.min(active.badge.y + 14, Math.max(6, layout.h - 262))) : 0;

  return (
    <div className="flow-layer" data-testid="flow-layer">
      <svg className="flow-svg" width={layout.w} height={layout.h} aria-hidden="true">
        {dragAnchor && drag && (
          <path
            className="flow-edge drag"
            d={`M ${dragAnchor.x} ${dragAnchor.y} C ${dragAnchor.x - 30} ${dragAnchor.y} ${drag.x - 30} ${drag.y} ${drag.x} ${drag.y}`}
          />
        )}
        {segments.map((s) => {
          const link = byId.get(s.id);
          if (!link) return null;
          const def = flowKindDef(link.type);
          const isActive = hoverId === s.id || selectedId === s.id || pickerId === s.id;
          return (
            <g
              key={s.id}
              className={`flow-edge hue-${def.hue} kind-${link.type} ${link.origin === "inferred" ? "inferred" : "explicit"} ${
                isActive ? "active" : ""
              }`}
              data-link-id={s.id}
              data-link-kind={link.type}
            >
              <path className="flow-path" d={s.d} />
              <FlowEndMark kind={link.type} x={s.end.x} y={s.end.y} />
            </g>
          );
        })}
      </svg>
      {segments.map((s) => {
        const link = byId.get(s.id);
        if (!link) return null;
        const def = flowKindDef(link.type);
        const isOpen = pickerId === s.id;
        const low = link.origin === "inferred" && (link.confidence ?? 1) < FLOW_CONFIDENCE_FLOOR;
        return (
          <button
            key={s.id}
            type="button"
            className={`flow-chip hue-${def.hue} kind-${link.type} ${link.origin === "inferred" ? "inferred" : "explicit"} ${
              isOpen ? "open" : ""
            } ${low ? "unsure" : ""}`}
            style={{ left: s.badge.x, top: s.badge.y }}
            data-testid="flow-chip"
            data-link-id={link.id}
            data-link-kind={link.type}
            data-link-origin={link.origin}
            title={link.origin === "inferred" && link.reason ? `${def.verb} — ${link.reason}` : `${def.verb} · tap to change`}
            aria-haspopup="menu"
            aria-expanded={isOpen}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setHoverId(s.id)}
            onMouseLeave={() => setHoverId(null)}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePicker(pickerId === s.id ? null : s.id);
            }}
          >
            <span className="fc-glyph" aria-hidden="true">
              {def.glyph}
            </span>
            <span className="fc-verb">{def.verb}</span>
          </button>
        );
      })}
      {active && activeLink && (
        <div
          className={`flow-picker hue-${flowKindDef(activeLink.type).hue}`}
          style={{ left: pickerLeft, top: pickerTop }}
          role="menu"
          data-testid="flow-picker"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="fp-head">
            <span className="fp-title">
              <span aria-hidden="true">{flowKindDef(activeLink.type).glyph}</span> {flowKindDef(activeLink.type).verb}
            </span>
            {activeLink.origin === "inferred" ? (
              <span className="fp-tag">
                inferred{activeLink.confidence != null ? ` · ${Math.round(activeLink.confidence * 100)}%` : ""}
              </span>
            ) : (
              <span className="fp-tag explicit">explicit</span>
            )}
          </div>
          {activeLink.origin === "inferred" && activeLink.reason && <div className="fp-reason">{activeLink.reason}</div>}
          {FLOW_KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              role="menuitemradio"
              aria-checked={k.kind === activeLink.type}
              className={`fp-row hue-${k.hue} ${k.kind === activeLink.type ? "cur" : ""}`}
              data-kind={k.kind}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                onPick(activeLink, k.kind);
              }}
            >
              <span className="fp-glyph" aria-hidden="true">
                {k.glyph}
              </span>
              <span className="fp-label">{k.kind === activeLink.type && activeLink.origin === "inferred" ? "keep" : k.verb}</span>
              <span className="fp-hint">{k.hint}</span>
              {k.kind === activeLink.type && <i className="fp-dot" aria-hidden="true" />}
            </button>
          ))}
          {activeLink.origin === "explicit" && (
            <div className="fp-foot">
              <button
                type="button"
                className="fp-remove"
                data-action="flow-remove"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(activeLink);
                }}
              >
                Remove connector
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
