// W96 — the real PDF page viewer. Every page is the book's own page: pdf.js
// rasterises it at the current zoom, lays an invisible text layer over it so
// a selection still maps to the page's words, and keeps annotations in page
// coordinates (normalised 0–1) so they sit in the same place at every zoom.
//
// Tools: select (text highlight), pen, highlighter (the Board's ink), sticky
// note pin and snapshot (drag a rectangle → crop → copy or send to a board).

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { HighlightToolbar, BOOK_HIGHLIGHT_COLORS } from "./HighlightToolbar";
import { findQuoteOffsets, offsetsOfRange, paintMarks, type MarkRange } from "./highlightMarks";
import {
  inkLocation,
  noteLocation,
  pageOfLocation,
  parsePdfLocation,
  rectFromPoints,
  type PdfRect,
} from "./pdfAnnotations";
import {
  INK_COLORS,
  INK_SIZES,
  brushPreset,
  loadInkPrefs,
  saveInkPrefs,
  type InkColor,
  type InkPrefs,
  type InkSize,
} from "../../canvas/ink";
import { readBoardColors, type BoardColors } from "../../canvas/render";
import { Icon } from "../../lib/icons";
import { errorText } from "../../library/ui";
import type { BookHighlight, BookFile } from "../../lib/types";
import "../../styles/pdf.css";

type PdfLib = typeof import("pdfjs-dist");

let libPromise: Promise<PdfLib> | null = null;
function loadPdfjs(): Promise<PdfLib> {
  if (!libPromise) {
    libPromise = import("pdfjs-dist").then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = workerUrl;
      return lib;
    });
  }
  return libPromise;
}

export type PdfTool = "select" | "pen" | "highlighter" | "note" | "snapshot";

export interface PdfCrop {
  page: number;
  rect: PdfRect;
  dataUrl: string;
  width: number;
  height: number;
  anchor: { x: number; y: number };
}

export interface PdfSelection {
  page: number;
  start: number;
  end: number;
  text: string;
  x: number;
  y: number;
  below: boolean;
}

export interface PdfNoteDraft {
  page: number;
  x: number;
  y: number;
  color: string;
  text: string;
  id?: number;
  sx: number;
  sy: number;
}

export interface PdfViewerProps {
  bookId: number;
  file: BookFile;
  initialPage: number;
  jump: { page: number; nonce: number } | null;
  annotations: BookHighlight[];
  activeId: number | null;
  hueOf: (color: string) => string;
  onActivate: (id: number | null) => void;
  onPageChange: (page: number) => void;
  onCreate: (input: { style: "highlight" | "ink" | "note"; text: string; color: string; location: string; page: number }) => Promise<BookHighlight | null>;
  onUpdateNote: (id: number, text: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onSendToBoard: (crop: PdfCrop) => Promise<boolean>;
  onCopy: (crop: PdfCrop) => Promise<boolean>;
}

interface Dims {
  w: number;
  h: number;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function normWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const TOOLS: { id: PdfTool; label: string; hint: string; icon: "cursor" | "pen" | "highlighter" | "pin" | "crop"; key: string }[] = [
  { id: "select", label: "Select", hint: "Select text to highlight", icon: "cursor", key: "V" },
  { id: "pen", label: "Pen", hint: "Draw ink on the page", icon: "pen", key: "P" },
  { id: "highlighter", label: "Highlighter", hint: "Draw a wash over the page", icon: "highlighter", key: "H" },
  { id: "note", label: "Note", hint: "Pin a note to the page", icon: "pin", key: "N" },
  { id: "snapshot", label: "Snapshot", hint: "Drag a rectangle to crop it", icon: "crop", key: "S" },
];

// ── one page ──────────────────────────────────────────────────────────────

interface PdfPageProps {
  doc: PDFDocumentProxy;
  index: number;
  dims: Dims;
  scale: number;
  active: boolean;
  annotations: BookHighlight[];
  activeId: number | null;
  tool: PdfTool;
  ink: InkPrefs;
  hueOf: (color: string) => string;
  registerEl: (index: number, el: HTMLDivElement | null) => void;
  onDims: (index: number, dims: Dims) => void;
  onActivate: (id: number | null) => void;
  onSelectText: (sel: PdfSelection | null) => void;
  onCreate: (input: { style: "highlight" | "ink" | "note"; text: string; color: string; location: string; page: number }) => void;
  onNote: (draft: PdfNoteDraft) => void;
  onSnapshot: (crop: PdfCrop) => void;
}

const PdfPage = memo(function PdfPage({
  doc,
  index,
  dims,
  scale,
  active,
  annotations,
  activeId,
  tool,
  ink,
  hueOf,
  registerEl,
  onDims,
  onActivate,
  onSelectText,
  onCreate,
  onNote,
  onSnapshot,
}: PdfPageProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const renderedScale = useRef(0);
  const taskRef = useRef<RenderTask | null>(null);
  const liveRef = useRef<[number, number][] | null>(null);
  const [textNonce, setTextNonce] = useState(0);
  const [drag, setDrag] = useState<{ a: [number, number]; b: [number, number] } | null>(null);
  const dragRef = useRef<{ a: [number, number]; b: [number, number] } | null>(null);
  const [inkNonce, setInkNonce] = useState(0);

  const cssW = dims.w * scale;
  const cssH = dims.h * scale;

  useEffect(() => {
    registerEl(index, wrapRef.current);
    return () => registerEl(index, null);
  }, [index, registerEl]);

  // rasterise the page + build its text layer whenever it enters the viewport
  useEffect(() => {
    if (!active) return;
    if (renderedScale.current === scale) return;
    let cancelled = false;
    const run = async () => {
      try {
        const page = await doc.getPage(index + 1);
        if (cancelled) return;
        const vp = page.getViewport({ scale });
        const pointW = vp.width / scale;
        const pointH = vp.height / scale;
        if (Math.abs(pointW - dims.w) > 0.5 || Math.abs(pointH - dims.h) > 0.5) onDims(index, { w: pointW, h: pointH });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.max(1, Math.floor(vp.width * dpr));
        canvas.height = Math.max(1, Math.floor(vp.height * dpr));
        canvas.style.width = `${vp.width}px`;
        canvas.style.height = `${vp.height}px`;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        taskRef.current?.cancel();
        const task = page.render({
          canvasContext: ctx,
          viewport: vp,
          transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
        });
        taskRef.current = task;
        await task.promise;
        if (cancelled) return;
        renderedScale.current = scale;
        // text layer — invisible, selectable, positioned in page percentages
        const textEl = textRef.current;
        if (textEl) {
          textEl.textContent = "";
          textEl.style.setProperty("--scale-factor", String(scale));
          try {
            const lib = await loadPdfjs();
            const content = await page.getTextContent();
            if (cancelled) return;
            const layer = new lib.TextLayer({ textContentSource: content, container: textEl, viewport: vp });
            await layer.render();
            if (cancelled) return;
          } catch {
            /* a scanned page has no text layer */
          }
          setTextNonce((n) => n + 1);
        }
      } catch (e) {
        if (!cancelled && (e as { name?: string })?.name !== "RenderingCancelledException") {
          /* the page keeps its blank sheet; nothing else to say */
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
      taskRef.current?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, scale, doc, index]);

  // paint stored text highlights into the page's text layer
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || !textNonce) return;
    const text = el.textContent ?? "";
    const marks: MarkRange[] = [];
    for (const h of annotations) {
      if (h.style && h.style !== "highlight") continue;
      const parsed = parsePdfLocation(h.location);
      let range: { start: number; end: number } | null = null;
      if (parsed && parsed.kind === "text" && parsed.page === index) {
        const slice = text.slice(parsed.start, parsed.end);
        if (slice && normWs(slice) === normWs(h.text)) range = { start: parsed.start, end: parsed.end };
      }
      if (!range && h.text) {
        const found = findQuoteOffsets(text, h.text);
        if (found) range = found;
      }
      if (!range) continue;
      marks.push({ id: String(h.id), start: range.start, end: range.end, hue: hueOf(h.color), active: activeId === h.id });
    }
    paintMarks(el, marks);
  }, [annotations, textNonce, activeId, hueOf, index]);

  // ink overlay
  const drawInk = useCallback(() => {
    const canvas = inkRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(cssW));
    const h = Math.max(1, Math.round(cssH));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const colors = readBoardColors(canvas);
    const paper = paperInks(canvas);
    const factor = scale / (96 / 72);
    for (const a of annotations) {
      if (a.style !== "ink") continue;
      const parsed = parsePdfLocation(a.location);
      if (!parsed || parsed.kind !== "ink" || parsed.page !== index) continue;
      drawStroke(ctx, parsed.points, parsed.brush, parsed.color, parsed.size, cssW, cssH, factor, colors, paper);
    }
    if (liveRef.current) {
      const brush = tool === "highlighter" ? "highlighter" : "pen";
      drawStroke(ctx, liveRef.current, brush, ink.color, ink.size, cssW, cssH, factor, colors, paper);
    }
  }, [annotations, cssW, cssH, scale, index, tool, ink.color, ink.size, inkNonce]);

  useLayoutEffect(() => {
    drawInk();
  }, [drawInk]);

  const pagePoint = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r || r.width === 0 || r.height === 0) return [0, 0];
    return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
  };

  // ink pointer handling (pen / highlighter)
  const onInkDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool !== "pen" && tool !== "highlighter") return;
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    liveRef.current = [pagePoint(e)];
    setInkNonce((n) => n + 1);
  };
  const onInkMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!liveRef.current) return;
    const p = pagePoint(e);
    const last = liveRef.current[liveRef.current.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.0015) return;
    liveRef.current.push(p);
    setInkNonce((n) => n + 1);
  };
  const onInkUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!liveRef.current) return;
    const pts = liveRef.current;
    liveRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* the pointer already left the page */
    }
    if (pts.length < 1) {
      setInkNonce((n) => n + 1);
      return;
    }
    const brush = tool === "highlighter" ? "highlighter" : "pen";
    onCreate({ style: "ink", text: "", color: ink.color, location: inkLocation(index + 1, brush, ink.color, ink.size, pts), page: index });
    setInkNonce((n) => n + 1);
  };

  // text selection (select tool)
  const settle = useCallback(() => {
    const el = textRef.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      onSelectText(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return;
    const off = offsetsOfRange(el, range);
    if (!off) return;
    const rect = range.getBoundingClientRect();
    const below = rect.top < 80;
    onSelectText({
      page: index,
      start: off.start,
      end: off.end,
      text: off.text.replace(/\s+/g, " ").trim(),
      x: Math.max(28, Math.min(window.innerWidth - 28, rect.left + rect.width / 2)),
      y: below ? rect.bottom + 12 : rect.top - 12,
      below,
    });
  }, [index, onSelectText]);

  const onTextMouseUp = () => {
    if (tool !== "select") return;
    window.setTimeout(settle, 0);
  };

  // a click in select mode: a painted mark selects its highlight; otherwise
  // an ink stroke under the pointer is picked; otherwise nothing is selected
  const onWrapClick = (e: React.MouseEvent) => {
    if (tool !== "select") return;
    const target = e.target as HTMLElement | null;
    const mark = target?.closest("mark.br-hl") as HTMLElement | null;
    if (mark?.dataset.hid) {
      onActivate(Number(mark.dataset.hid));
      return;
    }
    if (window.getSelection()?.toString().trim()) return;
    const [nx, ny] = pagePoint(e);
    let hit: BookHighlight | null = null;
    let best = 0.02;
    for (const a of annotations) {
      if (a.style !== "ink") continue;
      const parsed = parsePdfLocation(a.location);
      if (!parsed || parsed.kind !== "ink" || parsed.page !== index) continue;
      for (let i = 1; i < parsed.points.length; i++) {
        const d = distToSegment([nx, ny], parsed.points[i - 1], parsed.points[i]);
        if (d < best) {
          best = d;
          hit = a;
        }
      }
      if (parsed.points.length === 1) {
        const d = Math.hypot(nx - parsed.points[0][0], ny - parsed.points[0][1]);
        if (d < best) {
          best = d;
          hit = a;
        }
      }
    }
    onActivate(hit ? hit.id : null);
  };

  // sticky note tool: click to place a pin
  const onOverlayClick = (e: React.MouseEvent) => {
    if (tool !== "note") return;
    const [nx, ny] = pagePoint(e);
    onNote({ page: index, x: nx, y: ny, color: "yellow", text: "", sx: e.clientX, sy: e.clientY });
  };

  // snapshot: drag a rectangle, crop the PDF page at 2× the screen scale
  const onDragDown = (e: React.PointerEvent) => {
    if (tool !== "snapshot" || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pagePoint(e);
    dragRef.current = { a: p, b: p };
    setDrag(dragRef.current);
  };
  const onDragMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    dragRef.current = { ...dragRef.current, b: pagePoint(e) };
    setDrag(dragRef.current);
  };
  const onDragUp = async (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
    const rect = rectFromPoints(d.a[0], d.a[1], d.b[0], d.b[1]);
    if (rect.w * dims.w < 8 || rect.h * dims.h < 8) return;
    try {
      const page = await doc.getPage(index + 1);
      const cropScale = Math.min(4, Math.max(1.5, scale * 2));
      const vp = page.getViewport({ scale: cropScale });
      const sx = rect.x * vp.width;
      const sy = rect.y * vp.height;
      const sw = Math.max(1, Math.round(rect.w * vp.width));
      const sh = Math.max(1, Math.round(rect.h * vp.height));
      const canvas = document.createElement("canvas");
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -sx, -sy] }).promise;
      const dataUrl = canvas.toDataURL("image/png");
      const box = wrapRef.current?.getBoundingClientRect();
      const anchor = {
        x: Math.max(16, Math.min(window.innerWidth - 320, (box?.left ?? 0) + sx / cropScale * scale)),
        y: Math.max(16, (box?.top ?? 0) + sy / cropScale * scale),
      };
      onSnapshot({ page: index, rect, dataUrl, width: sw, height: sh, anchor });
    } catch (err) {
      void err;
    }
  };

  const notes = annotations.filter((a) => a.style === "note");
  const textMode = tool === "select";
  const inkMode = tool === "pen" || tool === "highlighter";
  const dragRect = drag ? rectFromPoints(drag.a[0], drag.a[1], drag.b[0], drag.b[1]) : null;

  return (
    <div
      ref={wrapRef}
      className={`pdf-page ${active ? "on" : ""}`}
      data-page={index}
      data-testid={`pdf-page-${index + 1}`}
      style={{ width: `${cssW}px`, height: `${cssH}px` }}
      onClick={onWrapClick}
    >
      <canvas ref={canvasRef} className="pdf-canvas" aria-label={`Page ${index + 1}`} />
      <canvas
        ref={inkRef}
        className={`pdf-ink ${inkMode ? "live" : ""}`}
        onPointerDown={onInkDown}
        onPointerMove={onInkMove}
        onPointerUp={onInkUp}
        onPointerCancel={onInkUp}
        data-testid={`pdf-ink-${index + 1}`}
      />
      <div
        ref={textRef}
        className={`pdf-text ${textMode ? "live" : ""}`}
        data-testid={`pdf-text-${index + 1}`}
        onMouseUp={onTextMouseUp}
      />
      {notes.map((h) => {
        const parsed = parsePdfLocation(h.location);
        if (!parsed || parsed.kind !== "note" || parsed.page !== index) return null;
        const on = activeId === h.id;
        return (
          <div key={h.id} className="pdf-pin-wrap" style={{ left: `${parsed.x * 100}%`, top: `${parsed.y * 100}%` }}>
            <button
              className={`pdf-pin ${on ? "on" : ""}`}
              style={{ ["--c" as string]: hueOf(h.color) }}
              title={h.text || "Note"}
              aria-label={h.text ? `Note: ${h.text}` : "Note"}
              data-testid={`pdf-pin-${h.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onActivate(h.id);
                onNote({ page: index, x: parsed.x, y: parsed.y, color: h.color, text: h.text ?? "", id: h.id, sx: e.clientX, sy: e.clientY });
              }}
            >
              <Icon name="pin" size={12} />
            </button>
            {on && h.text ? (
              <div className={`pdf-pin-body ${parsed.x > 0.6 ? "left" : ""} ${parsed.y > 0.72 ? "up" : ""}`}>{h.text}</div>
            ) : null}
          </div>
        );
      })}
      {tool === "note" && (
        <div className="pdf-overlay note" data-testid={`pdf-note-layer-${index + 1}`} onClick={onOverlayClick} />
      )}
      {tool === "snapshot" && (
        <div
          className="pdf-overlay snap"
          data-testid={`pdf-snap-layer-${index + 1}`}
          onPointerDown={onDragDown}
          onPointerMove={onDragMove}
          onPointerUp={(e) => void onDragUp(e)}
          onPointerCancel={(e) => void onDragUp(e)}
        >
          {dragRect && (
            <div
              className="pdf-snap-box"
              style={{
                left: `${dragRect.x * 100}%`,
                top: `${dragRect.y * 100}%`,
                width: `${dragRect.w * 100}%`,
                height: `${dragRect.h * 100}%`,
              }}
            />
          )}
        </div>
      )}
    </div>
  );
});

/** The paper inks (read from the viewer's own CSS): dark nibs on white pages. */
function paperInks(el: HTMLElement): Record<string, string> {
  const cs = getComputedStyle(el);
  const out: Record<string, string> = {};
  for (const c of INK_COLORS) out[c.id] = cs.getPropertyValue(`--pdf-ink-${c.id}`).trim() || cs.getPropertyValue(c.cssVar).trim();
  return out;
}

function distToSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function traceSmooth(ctx: CanvasRenderingContext2D, pts: [number, number][]): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  if (pts.length === 1) {
    ctx.lineTo(pts[0][0] + 0.01, pts[0][1]);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0], last[1]);
}

function drawStroke(
  ctx: CanvasRenderingContext2D,
  points: [number, number][],
  brush: "pen" | "pencil" | "marker" | "highlighter" | "eraser",
  color: InkColor,
  size: InkSize,
  cssW: number,
  cssH: number,
  factor: number,
  colors: BoardColors,
  paper: Record<string, string>,
): void {
  if (brush === "eraser" || points.length === 0) return;
  const preset = brushPreset(brush, size);
  const pts: [number, number][] = points.map(([x, y]) => [x * cssW, y * cssH]);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = brush === "highlighter" ? colors.inkHues[color] ?? colors.ink2 : paper[color] ?? colors.inkHues[color] ?? colors.ink2;
  ctx.globalAlpha = preset.alpha;
  const width = Math.max(0.8, preset.width * factor);
  if (brush === "marker") {
    ctx.globalAlpha = preset.alpha * 0.2;
    ctx.lineWidth = width * 1.4;
    traceSmooth(ctx, pts);
    ctx.stroke();
    ctx.globalAlpha = preset.alpha;
  }
  if (brush === "highlighter") ctx.globalAlpha = Math.min(0.6, preset.alpha * 1.35);
  ctx.lineWidth = width;
  traceSmooth(ctx, pts);
  ctx.stroke();
  ctx.restore();
}

// ── thumbnails ────────────────────────────────────────────────────────────

const PdfThumb = memo(function PdfThumb({
  doc,
  index,
  width,
  active,
  onPick,
}: {
  doc: PDFDocumentProxy | null;
  index: number;
  width: number;
  active: boolean;
  onPick: (index: number) => void;
}) {
  const wrapRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [near, setNear] = useState(false);
  const rendered = useRef(0);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) setNear(e.isIntersecting);
      },
      { rootMargin: "400px 0px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!near || !doc) return;
    if (rendered.current === width) return;
    let cancelled = false;
    void (async () => {
      try {
        const page = await doc.getPage(index + 1);
        const base = page.getViewport({ scale: 1 });
        const scale = width / base.width;
        const vp = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        if (cancelled) return;
        rendered.current = width;
      } catch {
        /* a thumb that cannot render stays an empty sheet */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [near, doc, index, width]);

  return (
    <button
      ref={wrapRef}
      className={`pdf-thumb ${active ? "on" : ""}`}
      onClick={() => onPick(index)}
      aria-label={`Go to page ${index + 1}`}
      aria-current={active ? "page" : undefined}
      data-testid={`pdf-thumb-${index + 1}`}
    >
      <canvas ref={canvasRef} className="pdf-thumb-canvas" />
      <span className="pdf-thumb-num">{index + 1}</span>
    </button>
  );
});

// ── the viewer ────────────────────────────────────────────────────────────

export function PdfViewer({
  bookId,
  file,
  initialPage,
  jump,
  annotations,
  activeId,
  hueOf,
  onActivate,
  onPageChange,
  onCreate,
  onUpdateNote,
  onDelete,
  onSendToBoard,
  onCopy,
}: PdfViewerProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [dims, setDims] = useState<Dims[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState(Math.max(0, initialPage));
  const [visible, setVisible] = useState<Record<number, boolean>>({});
  const [thumbsOpen, setThumbsOpen] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [fit, setFit] = useState(true);
  const [containerW, setContainerW] = useState(0);
  const [tool, setTool] = useState<PdfTool>("select");
  const [ink, setInk] = useState<InkPrefs>(() => loadInkPrefs(`pdf:${bookId}`));
  const [selection, setSelection] = useState<PdfSelection | null>(null);
  const [noteDraft, setNoteDraft] = useState<PdfNoteDraft | null>(null);
  const [crop, setCrop] = useState<PdfCrop | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentBoard, setSentBoard] = useState<string | null>(null);
  const [pageInput, setPageInput] = useState(String(Math.max(0, initialPage) + 1));

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageEls = useRef<Map<number, HTMLDivElement>>(new Map());
  const currentRef = useRef(Math.max(0, initialPage));
  const rafRef = useRef(0);
  const initialRef = useRef(initialPage);

  // document
  useEffect(() => {
    let cancelled = false;
    let loading: ReturnType<PdfLib["getDocument"]> | null = null;
    setError(null);
    setDoc(null);
    setNumPages(0);
    void (async () => {
      try {
        const lib = await loadPdfjs();
        const bytes = base64ToBytes(file.data_base64);
        const task = lib.getDocument({ data: bytes, isEvalSupported: false });
        loading = task;
        const loaded = await task.promise;
        if (cancelled) {
          void loaded.destroy();
          return;
        }
        const start = Math.min(loaded.numPages, Math.max(1, initialRef.current + 1));
        const first = await loaded.getPage(start);
        const vp = first.getViewport({ scale: 1 });
        if (cancelled) return;
        setDims(Array.from({ length: loaded.numPages }, () => ({ w: vp.width, h: vp.height })));
        setNumPages(loaded.numPages);
        setDoc(loaded);
      } catch (e) {
        if (!cancelled) setError(errorText(e));
      }
    })();
    return () => {
      cancelled = true;
      if (loading) void loading.destroy();
    };
  }, [file]);

  const baseW = dims[0]?.w ?? 612;
  const maxW = useMemo(() => dims.reduce((m, d) => Math.max(m, d.w), baseW), [dims, baseW]);
  const scale = useMemo(() => {
    if (fit) {
      const avail = (containerW || 760) - 64;
      return Math.max(0.2, avail / maxW);
    }
    return (zoom / 100) * (96 / 72);
  }, [fit, containerW, maxW, zoom]);
  const zoomPercent = Math.round((scale * 72 / 96) * 100);

  // viewport width
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const read = () => setContainerW(el.clientWidth);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  // track the page at the top of the viewport
  const onScroll = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const el = scrollRef.current;
      if (!el) return;
      const probe = el.scrollTop + el.clientHeight * 0.35;
      let best = 0;
      for (let i = 0; i < numPages; i++) {
        const node = pageEls.current.get(i);
        if (!node) continue;
        const top = node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
        if (top <= probe) best = i;
        else break;
      }
      if (best !== currentRef.current) {
        currentRef.current = best;
        setCurrent(best);
        onPageChange(best);
      }
    });
  }, [numPages, onPageChange]);

  const scrollToPage = useCallback(
    (page: number) => {
      const el = scrollRef.current;
      const node = pageEls.current.get(page);
      if (!el || !node) return;
      const top = node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 16;
      el.scrollTo({ top: Math.max(0, top), behavior: "auto" });
      currentRef.current = page;
      setCurrent(page);
      onPageChange(page);
    },
    [onPageChange],
  );

  // land on the page the book was left at (the pages mount after the doc)
  useEffect(() => {
    if (!doc || !numPages) return;
    const target = Math.max(0, Math.min(numPages - 1, initialRef.current));
    if (target === 0) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => scrollToPage(target));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [doc, numPages, scrollToPage]);

  // observe which pages are near the viewport
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !numPages) return;
    const obs = new IntersectionObserver(
      (entries) => {
        setVisible((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const e of entries) {
            const idx = Number((e.target as HTMLElement).dataset.page);
            if (!Number.isFinite(idx)) continue;
            if (e.isIntersecting && !next[idx]) {
              next[idx] = true;
              changed = true;
            } else if (!e.isIntersecting && next[idx]) {
              delete next[idx];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: "900px 0px" },
    );
    for (const node of pageEls.current.values()) obs.observe(node);
    return () => obs.disconnect();
  }, [numPages, doc]);

  // external jump (rail click, quote focus)
  const jumpNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!jump || !numPages) return;
    if (jumpNonce.current === jump.nonce) return;
    jumpNonce.current = jump.nonce;
    const page = Math.max(0, Math.min(numPages - 1, jump.page));
    const id = requestAnimationFrame(() => scrollToPage(page));
    return () => cancelAnimationFrame(id);
  }, [jump, numPages, scrollToPage]);

  useEffect(() => {
    setPageInput(String(current + 1));
  }, [current]);

  const registerEl = useCallback((index: number, el: HTMLDivElement | null) => {
    if (el) pageEls.current.set(index, el);
    else pageEls.current.delete(index);
  }, []);

  const onDims = useCallback((index: number, next: Dims) => {
    setDims((prev) => {
      const cur = prev[index];
      if (cur && Math.abs(cur.w - next.w) < 0.5 && Math.abs(cur.h - next.h) < 0.5) return prev;
      const out = prev.slice();
      out[index] = next;
      return out;
    });
  }, []);

  const byPage = useMemo(() => {
    const map = new Map<number, BookHighlight[]>();
    for (const h of annotations) {
      if (h.style === "ink" || h.style === "note") {
        const p = parsePdfLocation(h.location)?.page ?? pageOfLocation(h.location);
        if (p == null) continue;
        const list = map.get(p) ?? [];
        list.push(h);
        map.set(p, list);
        continue;
      }
      if (h.style && h.style !== "highlight") continue;
      const parsed = parsePdfLocation(h.location);
      const page = parsed ? parsed.page : h.page != null ? h.page - 1 : null;
      if (page == null) continue;
      const list = map.get(page) ?? [];
      list.push(h);
      map.set(page, list);
    }
    return map;
  }, [annotations]);

  const setToolAndClose = useCallback((next: PdfTool) => {
    setTool(next);
    setSelection(null);
    setNoteDraft(null);
    setCrop(null);
    setSentBoard(null);
    if (next !== "select") window.getSelection()?.removeAllRanges();
    // a highlighter is a wash, not a nib: the neutral pen ink becomes amber
    if (next === "highlighter") {
      setInk((prev) => {
        if (prev.color !== "ink") return prev;
        const chosen = { ...prev, color: "amber" as const };
        saveInkPrefs(`pdf:${bookId}`, chosen);
        return chosen;
      });
    }
  }, [bookId]);

  // keyboard: V P H N S switch tools, Esc closes a draft
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelection(null);
        setNoteDraft(null);
        setCrop(null);
        setSentBoard(null);
        window.getSelection()?.removeAllRanges();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const hit = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
      if (hit) setToolAndClose(hit.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setToolAndClose]);

  const pickInk = useCallback(
    (patch: Partial<InkPrefs>) => {
      setInk((prev) => {
        const next = { ...prev, ...patch };
        saveInkPrefs(`pdf:${bookId}`, next);
        return next;
      });
    },
    [bookId],
  );

  const createFromSelection = useCallback(
    async (colorId: string) => {
      if (!selection || busy) return;
      setBusy(true);
      try {
        const created = await onCreate({
          style: "highlight",
          text: selection.text,
          color: colorId,
          location: `p${selection.page + 1}:${selection.start}:${selection.end}`,
          page: selection.page,
        });
        setSelection(null);
        window.getSelection()?.removeAllRanges();
        if (created) onActivate(created.id);
      } finally {
        setBusy(false);
      }
    },
    [busy, onActivate, onCreate, selection],
  );

  const createInk = useCallback(
    (input: { style: "highlight" | "ink" | "note"; text: string; color: string; location: string; page: number }) => {
      void onCreate(input).then((created) => {
        if (created) onActivate(created.id);
      });
    },
    [onActivate, onCreate],
  );

  const saveNote = useCallback(
    async (draft: PdfNoteDraft) => {
      const text = draft.text.trim();
      if (!text) {
        setNoteDraft(null);
        return;
      }
      if (draft.id != null) {
        await onUpdateNote(draft.id, text);
      } else {
        const created = await onCreate({
          style: "note",
          text,
          color: draft.color,
          location: noteLocation(draft.page + 1, draft.x, draft.y),
          page: draft.page,
        });
        if (created) onActivate(created.id);
      }
      setNoteDraft(null);
    },
    [onActivate, onCreate, onUpdateNote],
  );

  const onPickThumb = useCallback((index: number) => scrollToPage(index), [scrollToPage]);

  const submitPage = () => {
    const n = Number(pageInput);
    if (!Number.isFinite(n) || numPages === 0) return;
    scrollToPage(Math.max(0, Math.min(numPages - 1, Math.round(n) - 1)));
  };

  const ghostW = dims[0]?.w ?? 612;
  const thumbWidth = 96;

  if (error) {
    return (
      <div className="pdf pdf-error" data-testid="pdf-viewer">
        <div className="pdf-error-card">
          <b>This PDF cannot be shown</b>
          <p>{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="pdf" data-testid="pdf-viewer">
      <aside className={`pdf-thumbs ${thumbsOpen ? "" : "off"}`} data-testid="pdf-thumbs" aria-label="Pages">
        <div className="pdf-thumbs-scroll">
          {Array.from({ length: numPages }, (_, i) => (
            <PdfThumb key={i} doc={doc} index={i} width={thumbWidth} active={i === current} onPick={onPickThumb} />
          ))}
        </div>
      </aside>

      <div className="pdf-main">
        <div className="pdf-bar" data-testid="pdf-bar">
          <div className="pdf-bar-group">
            <button
              className={`pdf-icon-btn ${thumbsOpen ? "on" : ""}`}
              onClick={() => setThumbsOpen((v) => !v)}
              aria-label={thumbsOpen ? "Hide page thumbnails" : "Show page thumbnails"}
              title="Page thumbnails"
              data-testid="pdf-thumbs-toggle"
            >
              <Icon name="layers" size={16} />
            </button>
            <div className="pdf-pager">
              <button
                className="pdf-icon-btn"
                onClick={() => scrollToPage(Math.max(0, current - 1))}
                disabled={current <= 0}
                aria-label="Previous page"
                data-testid="pdf-prev"
              >
                <Icon name="chevronLeft" size={16} />
              </button>
              <label className="pdf-pageno">
                <input
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ""))}
                  onBlur={submitPage}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitPage();
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  inputMode="numeric"
                  aria-label="Page number"
                  data-testid="pdf-page-input"
                />
                <span>of {numPages || "…"}</span>
              </label>
              <button
                className="pdf-icon-btn"
                onClick={() => scrollToPage(Math.min(numPages - 1, current + 1))}
                disabled={current >= numPages - 1}
                aria-label="Next page"
                data-testid="pdf-next"
              >
                <Icon name="chevronRight" size={16} />
              </button>
            </div>
          </div>

          <div className="pdf-tools" role="toolbar" aria-label="Page tools">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                className={`pdf-tool ${tool === t.id ? "on" : ""}`}
                onClick={() => setToolAndClose(t.id)}
                aria-pressed={tool === t.id}
                aria-label={t.label}
                title={`${t.label} (${t.key}) — ${t.hint}`}
                data-testid={`pdf-tool-${t.id}`}
              >
                <Icon name={t.icon} size={16} />
                <span>{t.label}</span>
              </button>
            ))}
          </div>

          <div className="pdf-bar-group right">
            {tool === "pen" || tool === "highlighter" ? (
              <div className="pdf-ink-opts" role="group" aria-label="Ink">
                <div className="pdf-swatches">
                  {INK_COLORS.map((c) => (
                    <button
                      key={c.id}
                      className={`pdf-sw ${ink.color === c.id ? "on" : ""}`}
                      style={{ background: `var(--pdf-ink-${c.id})` }}
                      onClick={() => pickInk({ color: c.id })}
                      aria-label={`Ink ${c.label}`}
                      aria-pressed={ink.color === c.id}
                      title={c.label}
                    />
                  ))}
                </div>
                <div className="pdf-sizes" role="group" aria-label="Nib size">
                  {INK_SIZES.map((s) => (
                    <button
                      key={s.id}
                      className={`pdf-size ${ink.size === s.id ? "on" : ""}`}
                      onClick={() => pickInk({ size: s.id })}
                      aria-label={`Nib ${s.label}`}
                      aria-pressed={ink.size === s.id}
                      title={`Nib ${s.label}`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="pdf-zoom">
              <button
                className="pdf-icon-btn"
                onClick={() => {
                  setFit(false);
                  setZoom(Math.max(50, Math.round(zoomPercent - 10)));
                }}
                aria-label="Zoom out"
                title="Zoom out"
                data-testid="pdf-zoom-out"
              >
                <Icon name="zoomOut" size={16} />
              </button>
              <button
                className={`pdf-zoom-btn ${fit ? "on" : ""}`}
                onClick={() => setFit(true)}
                aria-pressed={fit}
                title="Fit the page to the window"
                data-testid="pdf-zoom-fit"
              >
                Fit
              </button>
              <button
                className={`pdf-zoom-btn num ${!fit && zoom === 100 ? "on" : ""}`}
                onClick={() => {
                  setFit(false);
                  setZoom(100);
                }}
                aria-pressed={!fit && zoom === 100}
                title="Actual size (100%)"
                data-testid="pdf-zoom-100"
              >
                100%
              </button>
              <button
                className="pdf-icon-btn"
                onClick={() => {
                  setFit(false);
                  setZoom(Math.min(400, Math.round(zoomPercent + 10)));
                }}
                aria-label="Zoom in"
                title="Zoom in"
                data-testid="pdf-zoom-in"
              >
                <Icon name="zoomIn" size={16} />
              </button>
              <span className="pdf-zoom-pct" data-testid="pdf-zoom-pct">
                {zoomPercent}%
              </span>
            </div>
          </div>
        </div>

        <div className="pdf-scroll" ref={scrollRef} onScroll={onScroll} data-testid="pdf-scroll">
          {!doc && <div className="pdf-loading">Opening the pages…</div>}
          <div className="pdf-pages" style={{ gap: `${Math.round(24)}px` }}>
            {Array.from({ length: numPages }, (_, i) => {
              const d = dims[i] ?? { w: ghostW, h: ghostW * 1.414 };
              return (
                <PdfPage
                  key={i}
                  doc={doc as PDFDocumentProxy}
                  index={i}
                  dims={d}
                  scale={scale}
                  active={!!visible[i] && !!doc}
                  annotations={byPage.get(i) ?? EMPTY}
                  activeId={activeId}
                  tool={tool}
                  ink={ink}
                  hueOf={hueOf}
                  registerEl={registerEl}
                  onDims={onDims}
                  onActivate={onActivate}
                  onSelectText={setSelection}
                  onCreate={createInk}
                  onNote={setNoteDraft}
                  onSnapshot={(c) => {
                    setCrop(c);
                    setSentBoard(null);
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      {selection && (
        <div className={`br-toolbar pdf-toolbar ${selection.below ? "below" : ""}`} style={{ left: selection.x, top: selection.y }}>
          <HighlightToolbar
            x={0}
            y={0}
            colors={BOOK_HIGHLIGHT_COLORS}
            onPick={(c) => void createFromSelection(c)}
            onCancel={() => {
              setSelection(null);
              window.getSelection()?.removeAllRanges();
            }}
            label="Highlight selection"
          />
        </div>
      )}

      {noteDraft && (
        <div
          className="pdf-note-pop"
          style={{ left: Math.min(Math.max(12, noteDraft.sx), window.innerWidth - 292), top: Math.min(Math.max(12, noteDraft.sy + 12), window.innerHeight - 220) }}
          data-testid="pdf-note-pop"
        >
          <textarea
            autoFocus
            value={noteDraft.text}
            placeholder="Write a note on this passage…"
            onChange={(e) => setNoteDraft({ ...noteDraft, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void saveNote(noteDraft);
              }
            }}
            data-testid="pdf-note-text"
          />
          <div className="pdf-note-foot">
            <div className="pdf-swatches">
              {BOOK_HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c.id}
                  className={`pdf-sw ${noteDraft.color === c.id ? "on" : ""}`}
                  style={{ background: c.wash, boxShadow: `inset 0 0 0 2px ${c.hue}` }}
                  onClick={() => setNoteDraft({ ...noteDraft, color: c.id })}
                  aria-label={`Note ${c.label}`}
                  aria-pressed={noteDraft.color === c.id}
                />
              ))}
            </div>
            <div className="pdf-note-actions">
              {noteDraft.id != null && (
                <button
                  className="pdf-text-btn danger"
                  onClick={() => {
                    const id = noteDraft.id as number;
                    setNoteDraft(null);
                    onDelete(id);
                  }}
                  data-testid="pdf-note-delete"
                >
                  Delete
                </button>
              )}
              <button className="pdf-text-btn" onClick={() => setNoteDraft(null)}>
                Cancel
              </button>
              <button className="pdf-text-btn primary" onClick={() => void saveNote(noteDraft)} data-testid="pdf-note-save">
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {crop && (
        <div
          className="pdf-crop-pop"
          style={{ left: Math.min(Math.max(12, crop.anchor.x), window.innerWidth - 300), top: Math.min(Math.max(12, crop.anchor.y), window.innerHeight - 220) }}
          data-testid="pdf-crop-pop"
        >
          <div className="pdf-crop-head">
            <span>Snapshot · p. {crop.page + 1}</span>
            <button
              className="pdf-icon-btn"
              aria-label="Discard snapshot"
              onClick={() => {
                setCrop(null);
                setSentBoard(null);
              }}
              data-testid="pdf-crop-close"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
          <img className="pdf-crop-img" src={crop.dataUrl} alt={`Snapshot of page ${crop.page + 1}`} />
          <div className="pdf-crop-actions">
            <button
              className="pdf-text-btn"
              onClick={() => void onCopy(crop)}
              data-testid="pdf-crop-copy"
            >
              <Icon name="copy" size={13} />
              Copy
            </button>
            <button
              className="pdf-text-btn primary"
              disabled={busy}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  try {
                    const ok = await onSendToBoard(crop);
                    if (ok) setSentBoard("Board");
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
              data-testid="pdf-crop-send"
            >
              <Icon name="expand" size={13} />
              {sentBoard ? "Sent to board" : "Send to board"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const EMPTY: BookHighlight[] = [];
