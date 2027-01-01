// Selection toolbar (W56) — the one-tap popover that appears over a text
// selection in a reading surface: a colour dot per highlight colour, plus
// optional extra actions (used by the source reader for annotation verbs).

import type { CSSProperties, ReactNode } from "react";
import "../../styles/reader.css";

export interface HighlightColorOption {
  id: string;
  label: string;
  /** CSS colour expression, e.g. "var(--amber)" or "#ffc857". */
  hue: string;
  /** Highlight wash (defaults to a low-alpha version of the hue). */
  wash?: string;
}

export interface HighlightToolbarAction {
  id: string;
  label: string;
  icon?: ReactNode;
  onRun: () => void;
}

export interface HighlightToolbarProps {
  /** Pointer position of the selection, in viewport pixels. */
  x: number;
  y: number;
  colors: HighlightColorOption[];
  onPick: (colorId: string) => void;
  onCancel: () => void;
  actions?: HighlightToolbarAction[];
  /** Small caption read by screen readers, e.g. "Highlight selection". */
  label?: string;
}

export const BOOK_HIGHLIGHT_COLORS: HighlightColorOption[] = [
  { id: "yellow", label: "Yellow", hue: "var(--amber)", wash: "rgba(255, 200, 87, .22)" },
  { id: "blue", label: "Blue", hue: "var(--sky)", wash: "rgba(92, 200, 255, .20)" },
  { id: "green", label: "Green", hue: "var(--green)", wash: "rgba(88, 224, 140, .20)" },
  { id: "violet", label: "Violet", hue: "var(--violet)", wash: "rgba(183, 140, 255, .22)" },
  { id: "rose", label: "Rose", hue: "var(--rose)", wash: "rgba(255, 122, 184, .22)" },
];

export function HighlightToolbar({
  x,
  y,
  colors,
  onPick,
  onCancel,
  actions,
  label = "Highlight selection",
}: HighlightToolbarProps) {
  const style = { left: x, top: y } as CSSProperties;
  return (
    <div
      className="hl-bar"
      role="toolbar"
      aria-label={label}
      data-testid="highlight-toolbar"
      style={style}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="hl-bar-colors">
        {colors.map((c) => (
          <button
            key={c.id}
            type="button"
            className="hl-dot"
            style={{ ["--c" as string]: c.hue, ["--w" as string]: c.wash ?? "transparent" }}
            aria-label={`Highlight ${c.label.toLowerCase()}`}
            title={`Highlight · ${c.label}`}
            data-testid={`hl-color-${c.id}`}
            onClick={() => onPick(c.id)}
          />
        ))}
      </div>
      {actions && actions.length > 0 && (
        <div className="hl-bar-actions">
          {actions.map((a) => (
            <button key={a.id} type="button" className="hl-action" onClick={a.onRun} data-testid={`hl-action-${a.id}`}>
              {a.icon}
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      )}
      <button type="button" className="hl-cancel" onClick={onCancel} aria-label="Cancel" title="Cancel (Esc)">
        ×
      </button>
    </div>
  );
}
