// W75 — the relation chip's picker. No connector curves: a relation is a chip
// on the block's own line (glyph + verb + target title). Tapping the glyph
// opens this picker next to that chip; dragging from a block's lead draws one
// straight preview line to the pointer.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BlockLinkKind, BlockLinkView } from "../lib/types";
import { FLOW_KINDS, flowKindDef } from "./flowLinks";

export interface FlowAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface FlowPickerProps {
  link: BlockLinkView | null;
  anchor: FlowAnchorRect | null;
  onPick: (link: BlockLinkView, kind: BlockLinkKind) => void;
  onRemove: (link: BlockLinkView) => void;
  onClose: () => void;
}

const PICKER_W = 248;
const GAP = 8;
const EDGE = 8;

export function FlowPicker({ link, anchor, onPick, onRemove, onClose }: FlowPickerProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!link || !anchor) {
      setPos(null);
      return;
    }
    const el = ref.current;
    const w = el?.offsetWidth || PICKER_W;
    const h = el?.offsetHeight || 268;
    const left = Math.max(EDGE, Math.min(anchor.right - w, window.innerWidth - w - EDGE));
    let top = anchor.bottom + GAP;
    if (top + h > window.innerHeight - EDGE) top = Math.max(EDGE, anchor.top - h - GAP);
    setPos((prev) => (prev && prev.left === left && prev.top === top ? prev : { left, top }));
  }, [link, anchor]);

  useEffect(() => {
    if (!link) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest(".flow-picker") || t.closest(".ts-thread"))) return;
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [link, onClose]);

  if (!link) return null;
  const def = flowKindDef(link.type);
  const inferred = link.origin === "inferred";
  const low = inferred && (link.confidence ?? 1) < 0.62;

  return (
    <div
      ref={ref}
      className={`flow-picker hue-${def.hue}`}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      role="menu"
      data-testid="flow-picker"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="fp-head">
        <span className="fp-title">
          <span aria-hidden="true">{def.glyph}</span> {def.verb}
        </span>
        {inferred ? (
          <span className={`fp-tag ${low ? "unsure" : ""}`}>
            inferred{link.confidence != null ? ` · ${Math.round(link.confidence * 100)}%` : ""}
          </span>
        ) : (
          <span className="fp-tag explicit">explicit</span>
        )}
      </div>
      {inferred && link.reason && <div className="fp-reason">{link.reason}</div>}
      {FLOW_KINDS.map((k) => (
        <button
          key={k.kind}
          type="button"
          role="menuitemradio"
          aria-checked={k.kind === link.type}
          className={`fp-row hue-${k.hue} ${k.kind === link.type ? "cur" : ""}`}
          data-kind={k.kind}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            onPick(link, k.kind);
          }}
        >
          <span className="fp-glyph" aria-hidden="true">
            {k.glyph}
          </span>
          <span className="fp-label">{k.kind === link.type && inferred ? "keep" : k.verb}</span>
          <span className="fp-hint">{k.hint}</span>
          {k.kind === link.type && <i className="fp-dot" aria-hidden="true" />}
        </button>
      ))}
      {!inferred && (
        <div className="fp-foot">
          <button
            type="button"
            className="fp-remove"
            data-action="flow-remove"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(link);
            }}
          >
            Remove relation
          </button>
        </div>
      )}
    </div>
  );
}

/** The one line a drag-create draws: straight, from the grabbed glyph to the
 *  pointer — or, once a row is under it, locked glyph-to-glyph on that row. */
export function FlowDragLine({
  from,
  x,
  y,
  locked = false,
}: {
  from: { x: number; y: number };
  x: number;
  y: number;
  locked?: boolean;
}) {
  const minX = Math.min(from.x, x) - 8;
  const minY = Math.min(from.y, y) - 8;
  const w = Math.abs(x - from.x) + 16;
  const h = Math.abs(y - from.y) + 16;
  return (
    <svg
      className={`flow-drag-svg ${locked ? "locked" : ""}`}
      style={{ left: minX, top: minY, width: w, height: h }}
      aria-hidden="true"
    >
      <line x1={from.x - minX} y1={from.y - minY} x2={x - minX} y2={y - minY} />
      <circle cx={x - minX} cy={y - minY} r={locked ? 3.6 : 2.6} />
    </svg>
  );
}
