// Block form picker (W52) — the 11 block forms as names + plain words, not
// sigils. Opens from the block's marker (one tap) or `K`; the sentence's own
// inference is the first row ("Auto"), every form is one tap away.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FORMS, formOf } from "./blockForms";
import type { BlockKind } from "./sigils";

export interface SigilMenuProps {
  x: number;
  y: number;
  current: BlockKind;
  /** What the sentence implies right now — the Auto row. */
  inferred: BlockKind;
  onPick: (kind: BlockKind) => void;
  onClose: () => void;
}

const HOTKEYS: Partial<Record<BlockKind, string>> = {
  claim: "1",
  question: "2",
  definition: "3",
  evidence: "4",
  contrast: "5",
  fleeting: "6",
  aside: "7",
  step: "8",
  branch: "9",
  plain: "0",
  heading: "H",
};

export function SigilMenu({ x, y, current, inferred, onPick, onClose }: SigilMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth || 320;
    const h = el.offsetHeight || 420;
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - w - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - h - 8)),
    });
  }, [x, y]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      const hit = Object.entries(HOTKEYS).find(([, k]) => k.toLowerCase() === e.key.toLowerCase());
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        onPick(hit[0] as BlockKind);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, onPick]);

  const auto = formOf(inferred);

  return (
    <div
      ref={ref}
      className="ts-sigil-menu"
      role="menu"
      aria-label="Block form"
      data-testid="form-picker"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ts-sigil-head">
        <span>Block form</span>
        <span className="ts-sigil-hint">one tap · Esc to close</span>
      </div>
      <button
        type="button"
        role="menuitem"
        className={`ts-sigil-item ts-form-auto ${current === inferred ? "on" : ""}`}
        data-form-kind="auto"
        onClick={() => onPick(inferred)}
      >
        <span className="ts-form-glyph ts-form-glyph-auto" aria-hidden>
          {auto.glyph}
        </span>
        <span className="ts-sigil-text">
          <b>Auto — {auto.label}</b>
          <small>inferred from the sentence · {auto.cue}</small>
        </span>
      </button>
      <div className="ts-form-list">
        {FORMS.map((f) => (
          <button
            key={f.kind}
            type="button"
            role="menuitem"
            className={`ts-sigil-item ${current === f.kind ? "on" : ""}`}
            data-form-kind={f.kind}
            data-sigil-kind={f.kind}
            onClick={() => onPick(f.kind)}
          >
            <span className={`ts-form-glyph ts-form-glyph-${f.kind}`} aria-hidden>
              {f.kind === "step" ? "1." : f.glyph}
            </span>
            <span className="ts-sigil-text">
              <b>{f.label}</b>
              <small>{f.hint}</small>
            </span>
            <kbd className="ts-signil-key">{HOTKEYS[f.kind] ?? ""}</kbd>
          </button>
        ))}
      </div>
    </div>
  );
}
