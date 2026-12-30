// Sigil menu — the framework's 9 thought-stream kinds (`>` branch, `?`
// question, `!` claim, `=` definition, `+` evidence, `/` contrast, `~`
// fleeting, `\` aside, `1.` step) plus plain text.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SIGIL_MENU, type BlockKind } from "./sigils";

export interface SigilMenuProps {
  x: number;
  y: number;
  current: BlockKind;
  onPick: (kind: BlockKind) => void;
  onClose: () => void;
}

export function SigilMenu({ x, y, current, onPick, onClose }: SigilMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth || 300;
    const h = el.offsetHeight || 360;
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
      if (e.key === "0") {
        e.preventDefault();
        e.stopPropagation();
        onPick("plain");
        return;
      }
      const item = SIGIL_MENU.find((s) => s.hotkey === e.key);
      if (item) {
        e.preventDefault();
        e.stopPropagation();
        onPick(item.kind);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, onPick]);

  return (
    <div
      ref={ref}
      className="ts-sigil-menu"
      role="menu"
      aria-label="Block kind"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ts-sigil-head">
        <span>Block kind</span>
        <span className="ts-sigil-hint">press 1–9 · 0 plain · Esc</span>
      </div>
      {SIGIL_MENU.map((s) => (
        <button
          key={s.kind}
          type="button"
          role="menuitem"
          className={`ts-sigil-item ${current === s.kind ? "on" : ""}`}
          data-sigil-kind={s.kind}
          onClick={() => onPick(s.kind)}
        >
          <kbd className="ts-sigil-key">{s.hotkey}</kbd>
          <span className={`ts-sigil-glyph ts-kind-${s.kind}`}>{s.sigil}</span>
          <span className="ts-sigil-text">
            <b>{s.label}</b>
            <small>{s.meaning}</small>
          </span>
        </button>
      ))}
      <button
        type="button"
        role="menuitem"
        className={`ts-sigil-item ${current === "plain" ? "on" : ""}`}
        data-sigil-kind="plain"
        onClick={() => onPick("plain")}
      >
        <kbd className="ts-sigil-key">0</kbd>
        <span className="ts-sigil-glyph ts-kind-plain">·</span>
        <span className="ts-sigil-text">
          <b>Plain</b>
          <small>ordinary block</small>
        </span>
      </button>
    </div>
  );
}
