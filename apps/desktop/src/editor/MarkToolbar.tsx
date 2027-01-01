// Notion-style selection toolbar: bold / italic / strikethrough / underline /
// code / link, five highlight colours and five text colours from the core
// palette. Appears above the selected text in a block's editing surface and
// shows which marks are active on the current selection.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { placeFloating } from "../lib/place";
import { LinkGlyph } from "./glyphs";
import { HIGHLIGHT_COLORS, TEXT_COLOR_NAMES, type MarkActive } from "./marks";
import type { MarkKind } from "./types";

export interface MarkToolbarProps {
  /** Viewport rect of the selection: centre x, top of the first line, bottom of the last. */
  rect: { left: number; top: number; bottom: number };
  /** Open on the side the pointer finished on (below after a downward drag, above after an upward one). */
  preferBelow?: boolean;
  existingLinkUrl: string | null;
  active?: MarkActive;
  onApply: (kind: MarkKind, color?: string | null) => void;
  onApplyLink: (url: string) => void;
  onClear?: () => void;
  onClose: () => void;
  /** Increment to open the link URL input (Ctrl/Cmd+K). */
  linkSignal?: number;
}

const EMPTY_ACTIVE: MarkActive = {
  bold: false,
  italic: false,
  strikethrough: false,
  underline: false,
  code: false,
  link: false,
  highlight: null,
  color: null,
  linkUrl: null,
};

function prettyColor(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function MarkToolbar({
  rect,
  preferBelow = false,
  existingLinkUrl,
  active = EMPTY_ACTIVE,
  onApply,
  onApplyLink,
  onClear,
  onClose,
  linkSignal = 0,
}: MarkToolbarProps) {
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
    const anchor = { left: rect.left, top: rect.top, right: rect.left, bottom: rect.bottom };
    const p = placeFloating(anchor, { width: el.offsetWidth || 320, height: el.offsetHeight || 150 }, {
      prefer: preferBelow ? ["bottom", "top"] : ["top", "bottom"],
      gap: 10,
      align: "center",
    });
    setPos((prev) => (prev.left === p.left && prev.top === p.top ? prev : { left: p.left, top: p.top }));
  }, [rect.left, rect.top, rect.bottom, linkOpen, preferBelow]);

  useEffect(() => {
    if (linkOpen) inputRef.current?.focus();
  }, [linkOpen]);

  useEffect(() => {
    if (linkSignal > 0) setLinkOpen(true);
  }, [linkSignal]);

  const stop = (e: React.MouseEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag !== "INPUT") e.preventDefault();
    e.stopPropagation();
  };

  const submitLink = () => {
    const value = url.trim();
    if (!value) return;
    onApplyLink(value);
    setLinkOpen(false);
  };

  const stateAttr = (on: boolean) => ({ "data-active": on ? "true" : "false", "aria-pressed": on });

  return (
    <div
      ref={ref}
      className="ts-toolbar"
      role="toolbar"
      aria-label="Text formatting"
      data-testid="mark-toolbar"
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
        <button
          type="button"
          className={`ts-tb-btn ts-tb-bold ${active.bold ? "on" : ""}`}
          data-mark="bold"
          title="Bold (Ctrl+B)"
          {...stateAttr(active.bold)}
          onClick={() => onApply("bold")}
        >
          B
        </button>
        <button
          type="button"
          className={`ts-tb-btn ts-tb-italic ${active.italic ? "on" : ""}`}
          data-mark="italic"
          title="Italic (Ctrl+I)"
          {...stateAttr(active.italic)}
          onClick={() => onApply("italic")}
        >
          I
        </button>
        <button
          type="button"
          className={`ts-tb-btn ts-tb-strike ${active.strikethrough ? "on" : ""}`}
          data-mark="strikethrough"
          title="Strikethrough (Ctrl+Shift+X)"
          {...stateAttr(active.strikethrough)}
          onClick={() => onApply("strikethrough")}
        >
          S
        </button>
        <button
          type="button"
          className={`ts-tb-btn ts-tb-underline ${active.underline ? "on" : ""}`}
          data-mark="underline"
          title="Underline (Ctrl+U)"
          {...stateAttr(active.underline)}
          onClick={() => onApply("underline")}
        >
          U
        </button>
        <button
          type="button"
          className={`ts-tb-btn ts-tb-code ${active.code ? "on" : ""}`}
          data-mark="code"
          title="Inline code (Ctrl+E)"
          {...stateAttr(active.code)}
          onClick={() => onApply("code")}
        >
          {"</>"}
        </button>
        <span className="ts-tb-sep" />
        <button
          type="button"
          className={`ts-tb-btn ts-tb-link ${linkOpen || active.link ? "on" : ""}`}
          data-mark="link"
          title="Link (Ctrl+K)"
          {...stateAttr(linkOpen || active.link)}
          onClick={() => setLinkOpen((v) => !v)}
        >
          <LinkGlyph size={16} />
        </button>
        {onClear && (
          <button
            type="button"
            className="ts-tb-btn ts-tb-clear"
            data-mark="clear"
            title="Clear formatting"
            onClick={onClear}
          >
            Clear
          </button>
        )}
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
          {HIGHLIGHT_COLORS.map((name) => {
            const on = active.highlight === name;
            return (
              <button
                key={name}
                type="button"
                className={`ts-swatch ts-swatch-hl ts-hl-${name} ${on ? "on" : ""}`}
                data-hl={name}
                title={`Highlight ${prettyColor(name)}`}
                {...stateAttr(on)}
                style={{ ["--sw" as string]: `var(--mk-${name})` }}
                onClick={() => onApply("highlight", name)}
              />
            );
          })}
          <button
            type="button"
            className="ts-swatch ts-swatch-none"
            data-hl="none"
            title="Remove highlight"
            onClick={() => onApply("highlight", "none")}
          >
            ⊘
          </button>
        </div>
      </div>
      <div className="ts-swatch-row" data-swatches="color">
        <span className="ts-swatch-label">Text colour</span>
        <div className="ts-swatches">
          {TEXT_COLOR_NAMES.map((name) => {
            const on = active.color === name;
            return (
              <button
                key={name}
                type="button"
                className={`ts-swatch ts-swatch-fg ts-fg-${name} ${on ? "on" : ""}`}
                data-fg={name}
                title={`Text ${prettyColor(name)}`}
                {...stateAttr(on)}
                style={{ ["--sw" as string]: `var(--mk-${name})` }}
                onClick={() => onApply("color", name)}
              />
            );
          })}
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
