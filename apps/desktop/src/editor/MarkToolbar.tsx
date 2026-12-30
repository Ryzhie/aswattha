// Notion-style selection toolbar: bold / italic / code / link, highlight
// colours and text colours from the core palette. Appears above the selected
// text in a block's edit textarea.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LinkGlyph } from "./glyphs";
import { PALETTE, PALETTE_HEX } from "./marks";
import type { MarkKind } from "./types";

export interface MarkToolbarProps {
  /** Viewport rect of the selection (start line). */
  rect: { left: number; top: number; bottom: number };
  existingLinkUrl: string | null;
  onApply: (kind: MarkKind, color?: string | null) => void;
  onApplyLink: (url: string) => void;
  onClose: () => void;
  /** Increment to open the link URL input (Ctrl/Cmd+K). */
  linkSignal?: number;
}

function prettyColor(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function MarkToolbar({ rect, existingLinkUrl, onApply, onApplyLink, onClose, linkSignal = 0 }: MarkToolbarProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: rect.left, top: rect.top - 10 });
  const [linkOpen, setLinkOpen] = useState(false);
  const [url, setUrl] = useState(existingLinkUrl ?? "");

  useEffect(() => {
    setUrl(existingLinkUrl ?? "");
    setLinkOpen(false);
  }, [existingLinkUrl]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth || 320;
    const h = el.offsetHeight || 150;
    let left = rect.left - w / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = rect.top - h - 10;
    if (top < 8) top = Math.min(rect.bottom + 10, window.innerHeight - h - 8);
    setPos({ left, top });
  }, [rect.left, rect.top, rect.bottom, linkOpen]);

  useEffect(() => {
    if (linkOpen) inputRef.current?.focus();
  }, [linkOpen]);

  useEffect(() => {
    if (linkSignal > 0) setLinkOpen(true);
  }, [linkSignal]);

  const stop = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const submitLink = () => {
    const value = url.trim();
    if (!value) return;
    onApplyLink(value);
    setLinkOpen(false);
  };

  return (
    <div
      ref={ref}
      className="ts-toolbar"
      role="toolbar"
      aria-label="Text formatting"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={stop}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (linkOpen) setLinkOpen(false);
          else onClose();
        }
      }}
    >
      <div className="ts-toolbar-row">
        <button type="button" className="ts-tb-btn ts-tb-bold" data-mark="bold" title="Bold (Ctrl+B)" onClick={() => onApply("bold")}>
          B
        </button>
        <button type="button" className="ts-tb-btn ts-tb-italic" data-mark="italic" title="Italic (Ctrl+I)" onClick={() => onApply("italic")}>
          I
        </button>
        <button type="button" className="ts-tb-btn ts-tb-code" data-mark="code" title="Inline code (Ctrl+E)" onClick={() => onApply("code")}>
          {"</>"}
        </button>
        <span className="ts-tb-sep" />
        <button
          type="button"
          className={`ts-tb-btn ts-tb-link ${linkOpen ? "on" : ""}`}
          data-mark="link"
          title="Link (Ctrl+K)"
          onClick={() => setLinkOpen((v) => !v)}
        >
          <LinkGlyph size={13} />
        </button>
        <span className="ts-tb-hint">{linkOpen ? "URL or [[wikilink]]" : "Marks"}</span>
      </div>
      {linkOpen && (
        <div className="ts-toolbar-row ts-link-row">
          <input
            ref={inputRef}
            className="ts-link-input"
            data-link-input
            placeholder="https://… or [[Note#Heading]]"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitLink();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setLinkOpen(false);
              }
            }}
          />
          <button type="button" className="ts-tb-apply" data-link-apply onClick={submitLink}>
            Apply
          </button>
        </div>
      )}
      <div className="ts-swatch-row" data-swatches="highlight">
        <span className="ts-swatch-label">Highlight</span>
        <div className="ts-swatches">
          {PALETTE.map((name) => (
            <button
              key={name}
              type="button"
              className={`ts-swatch ts-swatch-hl ts-hl-${name}`}
              data-hl={name}
              title={`Highlight ${prettyColor(name)}`}
              style={{ ["--sw" as string]: PALETTE_HEX[name] }}
              onClick={() => onApply("highlight", name)}
            />
          ))}
          <button
            type="button"
            className="ts-swatch ts-swatch-none"
            data-hl="none"
            title="Remove highlight / default highlight"
            onClick={() => onApply("highlight", null)}
          >
            ⊘
          </button>
        </div>
      </div>
      <div className="ts-swatch-row" data-swatches="color">
        <span className="ts-swatch-label">Text colour</span>
        <div className="ts-swatches">
          {PALETTE.map((name) => (
            <button
              key={name}
              type="button"
              className={`ts-swatch ts-swatch-fg ts-fg-${name}`}
              data-fg={name}
              title={`Text ${prettyColor(name)}`}
              style={{ ["--sw" as string]: PALETTE_HEX[name] }}
              onClick={() => onApply("color", name)}
            />
          ))}
          <button
            type="button"
            className="ts-swatch ts-swatch-none"
            data-fg="none"
            title="Remove text colour"
            onClick={() => onApply("color", "none")}
          >
            ⊘
          </button>
        </div>
      </div>
    </div>
  );
}
