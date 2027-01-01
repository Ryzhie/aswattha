// The book reader — open a library book and read its own file: EPUB chapters
// reflowed in book typography, PDF pages shown as their real pages (W96: the
// page viewer — zoom, text layer, ink, notes, snapshots).
// Selecting text in the reading surface offers five highlight colours; each
// highlight is stored on the book (chapter/page + character offsets) and
// painted back into the page. Moving chapters/pages writes reading progress.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HighlightToolbar, BOOK_HIGHLIGHT_COLORS } from "../components/reader/HighlightToolbar";
import { ReaderShell } from "../components/reader/ReaderShell";
import { PdfViewer, type PdfCrop } from "../components/reader/PdfViewer";
import { pageOfLocation, snapshotLocation } from "../components/reader/pdfAnnotations";
import { findQuoteOffsets, formatHighlightLocation, offsetsOfRange, paintMarks, parseHighlightLocation, type MarkRange } from "../components/reader/highlightMarks";
import { deserializeBoard, nextZ, serializeBoard, type BoardFile, type ImageItem } from "../canvas/model";
import { Icon } from "../lib/icons";
import { errorText as errText } from "../library/ui";
import type { BookChapter, BookHighlight, BookRead, BookFile } from "../lib/types";
import { useApp } from "../state/store";
import { Skeleton } from "../ui";
import { useAfter } from "../lib/loading";

const COLOR_HUE: Record<string, string> = {
  yellow: "var(--amber)",
  blue: "var(--sky)",
  green: "var(--green)",
  violet: "var(--violet)",
  rose: "var(--rose)",
  amber: "var(--amber)",
  sky: "var(--sky)",
  red: "var(--rose)",
  purple: "var(--violet)",
  ink: "var(--ink-2)",
  accent: "var(--accent-mark)",
  teal: "var(--teal-mark)",
};

function hueOf(color: string): string {
  return COLOR_HUE[color] ?? "var(--amber)";
}

interface SelectionDraft {
  start: number;
  end: number;
  text: string;
  x: number;
  y: number;
  below: boolean;
}

export interface BookReaderFocus {
  highlightId?: number | null;
  location?: string | null;
  nonce?: number;
}

// Under 150 ms this shows nothing; past that it holds a page of the book
// that is coming and names the wait.
function BookOpening() {
  const show = useAfter(true, 150);
  return (
    <div className="br br-center" data-testid="book-reader">
      {show && (
        <div className="book-opening">
          <div className="book-page-sk">
            <Skeleton w={120} h={11} />
            {["86%", "94%", "72%", "88%", "64%", "90%", "70%"].map((w, i) => (
              <Skeleton key={i} w={w} h={14} />
            ))}
          </div>
          <div className="wait-note" role="status">
            Opening the book…
          </div>
        </div>
      )}
    </div>
  );
}

export function BookReader({
  bookId,
  onClose,
  focus,
}: {
  bookId: number;
  onClose: () => void;
  focus?: BookReaderFocus | null;
}) {
  const app = useApp();
  const [read, setRead] = useState<BookRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [index, setIndex] = useState(0);
  const [highlights, setHighlights] = useState<BookHighlight[]>([]);
  const [draft, setDraft] = useState<SelectionDraft | null>(null);
  const [activeHl, setActiveHl] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [pdfFile, setPdfFile] = useState<BookFile | null>(null);
  const [jump, setJump] = useState<{ page: number; nonce: number } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const seqRef = useRef(0);

  // load the book + its highlights (and the PDF itself for page books)
  useEffect(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    setRead(null);
    setPdfFile(null);
    void (async () => {
      try {
        const [content, detail] = await Promise.all([app.backend.bookRead(bookId), app.backend.bookDetail(bookId)]);
        if (seqRef.current !== seq) return;
        setRead(content);
        setHighlights(detail.highlights);
        setIndex(content.resume?.chapter ?? 0);
        if (content.mode === "pages") {
          const file = await app.backend.bookFile(bookId);
          if (seqRef.current !== seq) return;
          setPdfFile(file);
        }
        setLoading(false);
      } catch (e) {
        if (seqRef.current !== seq) return;
        setError(errText(e));
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, app.backend]);

  const chapters = read?.chapters ?? [];
  const chapter = chapters[index] ?? null;
  const total = chapters.length;
  const percent = total > 0 ? ((index + 1) / total) * 100 : 0;
  const mode = read?.mode ?? "reflow";

  const goTo = useCallback(
    (next: number) => {
      if (!read) return;
      const clamped = Math.max(0, Math.min(read.chapters.length - 1, next));
      if (clamped === index) return;
      setIndex(clamped);
      setDraft(null);
      setActiveHl(null);
      if (read.mode === "pages") setJump({ page: clamped, nonce: Date.now() });
      const ch = read.chapters[clamped];
      const pct = Math.round(((clamped + 1) / read.chapters.length) * 100);
      const location = read.mode === "pages" ? `p${ch.page ?? clamped + 1}` : `c${clamped}`;
      void app.backend
        .bookSetProgress({ id: bookId, percent: pct, location, page: ch.page })
        .catch(() => {
          /* progress is best-effort; reading never blocks on it */
        });
    },
    [app.backend, bookId, index, read],
  );

  // Where a highlight lives: an exact locator first, then the chapter it names
  // (older and seeded highlights only carry the chapter title) or its page.
  const chapterIndexOf = useCallback(
    (h: BookHighlight | null, location: string | null, chapters: BookChapter[]): number | null => {
      const parsed = parseHighlightLocation(location);
      if (parsed && parsed.index >= 0 && parsed.index < chapters.length) return parsed.index;
      const page = pageOfLocation(location);
      if (page != null && page >= 0 && page < chapters.length) return page;
      const title = (h?.chapter ?? "").trim().toLowerCase();
      if (title) {
        const byTitle = chapters.findIndex((c) => (c.title ?? "").trim().toLowerCase() === title);
        if (byTitle >= 0) return byTitle;
      }
      if (h?.page != null) {
        const byPage = chapters.findIndex((c) => c.page === h.page);
        if (byPage >= 0) return byPage;
      }
      return null;
    },
    [],
  );

  // W64 — opened from a quote's locator chip: land on the highlight itself.
  const focusNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!focus || loading || !read) return;
    const nonce = focus.nonce ?? 0;
    if (focusNonceRef.current === nonce) return;
    const hl =
      focus.highlightId != null ? highlights.find((h) => h.id === focus.highlightId) ?? null : null;
    const loc = hl?.location ?? focus.location ?? null;
    const at = chapterIndexOf(hl, loc, read.chapters);
    if (at != null) {
      focusNonceRef.current = nonce;
      setIndex(at);
      setDraft(null);
      if (read.mode === "pages") setJump({ page: at, nonce: Date.now() });
    }
    if (hl) {
      focusNonceRef.current = nonce;
      setActiveHl(hl.id);
    }
  }, [focus, loading, read, highlights, chapterIndexOf]);

  // bring the highlighted passage into view once it is painted
  useEffect(() => {
    if (activeHl == null || mode === "pages") return;
    const el = stageRef.current?.querySelector(`mark.br-hl[data-hid="${activeHl}"]`) as HTMLElement | null;
    if (el) el.scrollIntoView({ block: "center", behavior: "auto" });
  }, [activeHl, index, highlights, mode]);

  // W64 — quote a highlight into the stream as a Quote thought.
  const quoteHighlight = useCallback(
    async (h: BookHighlight) => {
      const parsed = parseHighlightLocation(h.location);
      const label = mode === "pages" ? `p. ${h.page ?? (parsed ? parsed.index + 1 : "?")}` : h.chapter ?? (parsed ? `Chapter ${parsed.index + 1}` : null);
      await app.quoteIntoStream({
        text: h.text,
        source: {
          source_id: "",
          book_id: bookId,
          highlight_id: h.id,
          location: h.location ?? null,
          label: label ?? null,
        },
        sourceTitle: read?.title ?? "the book",
      });
    },
    [app, bookId, mode, read?.title],
  );

  // paint stored highlights into the reflowed chapter: exact locators first,
  // older/seeded highlights fall back to finding their quote in the text
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || !chapter || mode === "pages") return;
    el.innerHTML = chapter.html ?? "";
    const plain = el.textContent ?? "";
    const marks: MarkRange[] = [];
    for (const h of highlights) {
      const parsed = parseHighlightLocation(h.location);
      if (parsed && parsed.index === index) {
        marks.push({ id: String(h.id), start: parsed.start, end: parsed.end, hue: hueOf(h.color), active: activeHl === h.id });
        continue;
      }
      if (parsed) continue;
      const found = findQuoteOffsets(plain, h.text);
      if (found) marks.push({ id: String(h.id), start: found.start, end: found.end, hue: hueOf(h.color), active: activeHl === h.id });
    }
    paintMarks(el, marks);
  }, [chapter, mode, highlights, index, activeHl]);

  const settleSelection = useCallback(() => {
    const el = stageRef.current;
    if (!el || !chapter) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setDraft(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) {
      setDraft(null);
      return;
    }
    const off = offsetsOfRange(el, range);
    if (!off) {
      setDraft(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    const below = rect.top < 70;
    setDraft({
      start: off.start,
      end: off.end,
      text: off.text.replace(/\s+/g, " ").trim(),
      x: Math.max(28, Math.min(window.innerWidth - 28, rect.left + rect.width / 2)),
      y: below ? rect.bottom + 12 : rect.top - 12,
      below,
    });
  }, [chapter]);

  const addHighlight = useCallback(
    async (colorId: string) => {
      if (!draft || !chapter || !read || busy) return;
      setBusy(true);
      try {
        const location = formatHighlightLocation(mode === "pages" ? "page" : "chapter", index, chapter.page, draft.start, draft.end);
        const created = await app.backend.bookAddHighlight({
          book_id: bookId,
          text: draft.text,
          color: colorId,
          style: "highlight",
          chapter: chapter.title || null,
          location,
          page: chapter.page,
        });
        setHighlights((prev) => [...prev, created]);
        setActiveHl(created.id);
        setDraft(null);
        window.getSelection()?.removeAllRanges();
        app.toast("Highlighted", "ok");
      } catch (e) {
        app.toast(errText(e), "error");
      } finally {
        setBusy(false);
      }
    },
    [app, bookId, busy, chapter, draft, index, mode, read],
  );

  const deleteHighlight = useCallback(
    async (h: BookHighlight) => {
      try {
        await app.backend.bookDeleteHighlight(h.id);
        setHighlights((prev) => prev.filter((x) => x.id !== h.id));
        if (activeHl === h.id) setActiveHl(null);
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [activeHl, app],
  );

  const toggleStar = useCallback(
    async (h: BookHighlight) => {
      try {
        const updated = await app.backend.bookUpdateHighlight(h.id, { starred: !h.starred });
        setHighlights((prev) => prev.map((x) => (x.id === h.id ? updated : x)));
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  // ── W96 — annotations on the real PDF page ──────────────────────────────
  const createPageAnnotation = useCallback(
    async (input: { style: "highlight" | "ink" | "note"; text: string; color: string; location: string; page: number }): Promise<BookHighlight | null> => {
      try {
        const created = await app.backend.bookAddHighlight({
          book_id: bookId,
          text: input.text,
          color: input.color,
          style: input.style,
          chapter: chapters[input.page]?.title ?? null,
          location: input.location,
          page: input.page + 1,
        });
        setHighlights((prev) => [...prev, created]);
        return created;
      } catch (e) {
        app.toast(errText(e), "error");
        return null;
      }
    },
    [app, bookId, chapters],
  );

  const updatePageNote = useCallback(
    async (id: number, text: string) => {
      try {
        const updated = await app.backend.bookUpdateHighlight(id, { text });
        setHighlights((prev) => prev.map((x) => (x.id === id ? updated : x)));
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app],
  );

  const onPdfPage = useCallback(
    (page: number) => {
      if (!read) return;
      setIndex(page);
      setDraft(null);
      const pct = Math.round(((page + 1) / Math.max(1, read.chapters.length)) * 100);
      void app.backend
        .bookSetProgress({ id: bookId, percent: pct, location: `p${page + 1}`, page: page + 1 })
        .catch(() => {
          /* progress is best-effort */
        });
    },
    [app.backend, bookId, read],
  );

  // snapshot → a real image card on the book's board, linked back to the page
  const sendToBoard = useCallback(
    async (crop: PdfCrop): Promise<boolean> => {
      try {
        const title = (read?.title ?? "Board").trim();
        const boards = await app.backend.listBoards();
        let board = boards.find((b) => b.title.trim().toLowerCase() === title.toLowerCase()) ?? null;
        let file: BoardFile;
        if (board) {
          file = await app.backend.readBoard(board.id);
        } else {
          file = await app.backend.createBoard(title);
          board = { id: file.id, title: file.title, mode: "board", created_at_ms: Date.now(), updated_at_ms: Date.now(), item_count: 0 };
        }
        const doc = deserializeBoard(file);
        const count = Object.values(doc.items).filter((i) => i.kind !== "meta").length;
        const id = `img_${Date.now().toString(36)}`;
        const ratio = crop.height / crop.width;
        const w = 300;
        const h = Math.max(120, Math.min(420, Math.round(w * ratio))) + 22;
        const card: ImageItem = {
          id,
          kind: "image",
          x: 120 + (count % 3) * 340,
          y: 120 + Math.floor(count / 3) * 300,
          w,
          h,
          z: nextZ(doc.items),
          payload: { src: crop.dataUrl, caption: `p. ${crop.page + 1} · ${title}`, source: { bookId, page: crop.page, bookTitle: title } },
        };
        await app.backend.saveBoard(serializeBoard({ ...doc, items: { ...doc.items, [id]: card } }));
        try {
          const created = await app.backend.bookAddHighlight({
            book_id: bookId,
            text: `Snapshot · p. ${crop.page + 1}`,
            color: "violet",
            style: "snapshot",
            chapter: read?.chapters[crop.page]?.title ?? null,
            location: snapshotLocation(crop.page + 1, crop.rect),
            page: crop.page + 1,
          });
          setHighlights((prev) => [...prev, created]);
        } catch {
          /* the card is on the board either way */
        }
        const boardId = board.id;
        app.toast(`Snapshot sent to “${title}”`, "ok", { label: "Open board", run: () => void app.openBoard(boardId, title) });
        return true;
      } catch (e) {
        app.toast(errText(e), "error");
        return false;
      }
    },
    [app, bookId, read],
  );

  const copyCrop = useCallback(
    async (crop: PdfCrop): Promise<boolean> => {
      try {
        const blob = await (await fetch(crop.dataUrl)).blob();
        if (!navigator.clipboard || typeof ClipboardItem === "undefined") throw new Error("This window cannot copy images — the snapshot is still on screen.");
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
        app.toast("Snapshot copied", "ok");
        return true;
      } catch (e) {
        app.toast(errText(e), "error");
        return false;
      }
    },
    [app],
  );

  // clicking a painted highlight selects it in the rail; clicking elsewhere in
  // the stage clears the selection menu
  const onStageMouseUp = useCallback(() => {
    // let the browser finish the selection first
    window.setTimeout(settleSelection, 0);
  }, [settleSelection]);

  const onStageClick = useCallback((e: React.MouseEvent) => {
    const el = (e.target as HTMLElement | null)?.closest("mark.br-hl") as HTMLElement | null;
    if (el?.dataset.hid) {
      setActiveHl(Number(el.dataset.hid));
      return;
    }
    if (!window.getSelection()?.toString().trim()) setDraft(null);
  }, []);

  useEffect(() => {
    if (!draft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDraft(null);
        window.getSelection()?.removeAllRanges();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft]);

  const orderedHighlights = useMemo(() => {
    const order = (h: BookHighlight) => {
      const p = parseHighlightLocation(h.location);
      if (p) return p.index * 1_000_000 + p.start;
      return (h.page ?? 0) * 1_000_000;
    };
    return [...highlights].sort((a, b) => order(a) - order(b));
  }, [highlights]);

  const jumpToHighlight = useCallback(
    (h: BookHighlight) => {
      const at = chapterIndexOf(h, h.location, chapters);
      if (at != null && at !== index) {
        if (mode === "pages") {
          setIndex(Math.max(0, Math.min(total - 1, at)));
          setJump({ page: Math.max(0, Math.min(total - 1, at)), nonce: Date.now() });
        } else {
          setIndex(Math.max(0, Math.min(total - 1, at)));
        }
        setDraft(null);
      }
      setActiveHl(h.id);
    },
    [chapterIndexOf, chapters, index, mode, total],
  );

  const styleOf = (h: BookHighlight) => h.style || "highlight";

  const rail = read ? (
    <div className="br-rail" data-testid="br-rail">
      <div className="br-rail-head">
        <span>Highlights</span>
        <span className="br-rail-count">{highlights.length}</span>
      </div>
      {orderedHighlights.length === 0 && (
        <p className="br-rail-empty">Select a sentence in the page to keep it. Every highlight stays with the book.</p>
      )}
      {orderedHighlights.map((h) => {
        const p = parseHighlightLocation(h.location);
        const style = styleOf(h);
        const pageIndex = pageOfLocation(h.location);
        const where = mode === "pages" ? `p. ${h.page ?? (pageIndex != null ? pageIndex + 1 : p ? p.index + 1 : "?")}` : h.chapter ?? (p ? `Chapter ${p.index + 1}` : "Chapter");
        const isHere = mode === "pages" ? (pageIndex ?? (h.page != null ? h.page - 1 : null)) === index : p ? p.index === index : h.chapter === chapter?.title;
        return (
          <div
            key={h.id}
            className={`br-hl-item ${activeHl === h.id ? "on" : ""} ${isHere ? "" : "far"}`}
            data-testid="br-hl-item"
            data-hl-id={h.id}
            data-style={style}
          >
            <button className="br-hl-main" onClick={() => jumpToHighlight(h)} title={isHere ? "Look at this highlight" : `Go to ${where}`}>
              {style === "ink" ? (
                <span className="br-hl-quote br-hl-ink" style={{ ["--c" as string]: hueOf(h.color) }}>
                  <Icon name="pen" size={12} /> Ink stroke
                </span>
              ) : style === "snapshot" ? (
                <span className="br-hl-quote br-hl-ink" style={{ ["--c" as string]: hueOf(h.color) }}>
                  <Icon name="crop" size={12} /> {h.text || "Snapshot"}
                </span>
              ) : style === "note" ? (
                <span className="br-hl-quote br-hl-noteq" style={{ ["--c" as string]: hueOf(h.color) }}>
                  <Icon name="pin" size={12} /> {h.text}
                </span>
              ) : (
                <span className="br-hl-quote" style={{ ["--c" as string]: hueOf(h.color) }}>
                  {h.text}
                </span>
              )}
              {h.note && style === "highlight" && <span className="br-hl-note">{h.note}</span>}
              <span className="br-hl-meta">{where}</span>
            </button>
            <div className="br-hl-tools">
              {h.text && style !== "ink" && style !== "snapshot" && (
                <button className="br-hl-tool" data-testid="br-hl-quote" onClick={() => void quoteHighlight(h)} aria-label="Quote this passage" title="Quote this — into your stream">
                  <Icon name="quote" size={12} />
                </button>
              )}
              <button className={`br-hl-tool ${h.starred ? "on" : ""}`} onClick={() => void toggleStar(h)} aria-label={h.starred ? "Unstar highlight" : "Star highlight"} title="Star">
                <Icon name="spark" size={12} />
              </button>
              <button className="br-hl-tool danger" onClick={() => void deleteHighlight(h)} aria-label="Delete highlight" title="Delete highlight" data-testid="br-hl-delete">
                <Icon name="trash" size={12} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  ) : undefined;

  if (loading) {
    return <BookOpening />;
  }

  if (error || !read) {
    return (
      <div className="br br-center" data-testid="book-reader">
        <div className="br-missing">
          <Icon name="book" size={20} />
          <b>This book can’t open in the reader yet</b>
          <p>{error ?? "The file could not be read."}</p>
          <button className="ui-btn ui-btn-secondary" onClick={onClose}>
            Back to the library
          </button>
        </div>
      </div>
    );
  }

  const byline = [read.authors.join(", "), read.format.toUpperCase(), mode === "pages" ? `${total} pages` : `${total} chapters`, `${Math.round(percent)}% read`]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="br" data-testid="book-reader">
      <ReaderShell
        eyebrow={`Library · ${read.format.toUpperCase()}`}
        title={read.title}
        byline={byline}
        chapters={mode === "reflow" ? chapters.map((c) => ({ index: c.index, title: c.title })) : undefined}
        current={index}
        onSelectChapter={goTo}
        onPrev={() => goTo(index - 1)}
        onNext={() => goTo(index + 1)}
        canPrev={index > 0}
        canNext={index < total - 1}
        percent={percent}
        onClose={onClose}
        rail={rail}
        stageClassName={mode === "pages" ? "rdr-stage-bare" : undefined}
        testId="book-reader-shell"
      >
        {mode === "pages" ? (
          pdfFile ? (
            <PdfViewer
              key={bookId}
              bookId={bookId}
              file={pdfFile}
              initialPage={index}
              jump={jump}
              annotations={highlights}
              activeId={activeHl}
              hueOf={hueOf}
              onActivate={(id) => setActiveHl(id)}
              onPageChange={onPdfPage}
              onCreate={createPageAnnotation}
              onUpdateNote={updatePageNote}
              onDelete={async (id) => {
                const h = highlights.find((x) => x.id === id);
                if (h) await deleteHighlight(h);
              }}
              onSendToBoard={sendToBoard}
              onCopy={copyCrop}
            />
          ) : (
            <div className="br-note" style={{ padding: 48 }}>
              Opening the pages…
            </div>
          )
        ) : (
          <div className={`br-sheet br-sheet-${mode}`} data-testid="br-sheet">
            <div className="br-sheet-eyebrow">{chapter?.title}</div>
            <div
              ref={stageRef}
              className={`br-text br-text-${mode}`}
              data-testid="br-stage"
              onMouseUp={onStageMouseUp}
              onClick={onStageClick}
            />
          </div>
        )}
      </ReaderShell>

      {draft && (
        <div className={`br-toolbar ${draft.below ? "below" : ""}`} style={{ left: draft.x, top: draft.y }}>
          <HighlightToolbar
            x={0}
            y={0}
            colors={BOOK_HIGHLIGHT_COLORS}
            onPick={(c) => void addHighlight(c)}
            onCancel={() => {
              setDraft(null);
              window.getSelection()?.removeAllRanges();
            }}
            label="Highlight selection"
          />
        </div>
      )}
    </div>
  );
}
