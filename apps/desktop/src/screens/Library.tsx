// Library — the book library on the BookOrbit + Calibre model: books on disk
// under Library/Author/Title (id)/, indexed in Library/metadata.db, shown as a
// covers grid with author/series/tag/collection/status filters, a book detail
// view (status, progress, highlights, collections, metadata editing) and the
// Add books import pipeline. The W15 sources & field-sheet view sits beside it
// under the Sources tab.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookDetailView } from "../library/BookDetail";
import { ShelfSpin } from "../library/ShelfSpin";
import { BookReader } from "./BookReader";
import { BookCover, StatusChip, fmtPct, statusMeta } from "../library/booksUi";
import { Icon, type IconName } from "../lib/icons";
import type { BookCard, BookDetail, BookFilter, BookLibraryView, BookReadStatus, ImportReport, ImportResult } from "../lib/types";
import { useApp } from "../state/store";
import { SourcesLibrary } from "./SourcesLibrary";
import { Button, Chip, EmptyState, Seg } from "../ui";
import { StatLine } from "../components/Undertone";
import { useVirtualWindow } from "../components/virtual";
import { OpenBookPlate, PlateFigure } from "../ui/botanical";
import { fmt } from "../lib/format";
import { useAfter } from "../lib/loading";
import { peekLibrary } from "../lib/prefetch";
import { ScreenSkeleton } from "../components/ScreenSkeleton";
import "../styles/books.css";
import "../styles/library.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function readFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

const DUP_REASON: Record<string, string> = {
  file_hash: "same file fingerprint",
  isbn: "same ISBN",
  title_author: "same title & author",
};

const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: "title", label: "Title" },
  { value: "author", label: "Author" },
  { value: "added", label: "Recently added" },
  { value: "recent", label: "Last read" },
  { value: "year", label: "Year" },
];

// A library that takes longer than a blink holds its grid shape and says so.
function LibraryOpening() {
  const show = useAfter(true, 150);
  if (!show) return null;
  return (
    <div className="lib-opening" data-testid="library-opening">
      <ScreenSkeleton kind="library" />
      <div className="wait-note lib-opening-note" role="status">
        Opening the library…
      </div>
    </div>
  );
}

export function Library({ active }: { active: boolean }) {
  const app = useApp();
  const [mode, setMode] = useState<"books" | "sources">("books");
  const [readingId, setReadingId] = useState<number | null>(null);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [libNonce, setLibNonce] = useState(0);
  useEffect(() => {
    const onShelf = () => setShelfOpen(true);
    window.addEventListener("aswattha:open-shelf-spin", onShelf);
    return () => window.removeEventListener("aswattha:open-shelf-spin", onShelf);
  }, []);
  // W64 — a quote's locator chip opens the book at its highlight.
  const bookFocus = app.bookFocus;
  useEffect(() => {
    if (bookFocus) setReadingId(bookFocus.bookId);
  }, [bookFocus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  if (readingId != null) {
    return (
      <BookReader
        bookId={readingId}
        onClose={() => setReadingId(null)}
        focus={bookFocus && bookFocus.bookId === readingId ? bookFocus : null}
      />
    );
  }
  if (shelfOpen) {
    return (
      <div className="booklib">
        <ShelfSpin onClose={() => setShelfOpen(false)} onLibraryChanged={() => setLibNonce((n) => n + 1)} />
      </div>
    );
  }
  return (
    <div className="booklib">
      {mode === "books" ? (
        <>
          <div className="bk-modebar">
            <Seg
              ariaLabel="Library view"
              value={mode}
              onChange={setMode}
              options={[
                { value: "sources", label: "Sources" },
                { value: "books", label: "Books" },
              ]}
            />
          </div>
          <BooksView key={libNonce} active={active} onRead={setReadingId} onShelfSpin={() => setShelfOpen(true)} />
        </>
      ) : (
        <SourcesLibrary active={active} mode={mode} onMode={setMode} />
      )}
    </div>
  );
}

function BooksView({ active, onRead, onShelfSpin }: { active: boolean; onRead: (id: number) => void; onShelfSpin: () => void }) {
  const app = useApp();
  const [filter, setFilter] = useState<BookFilter>({ sort: "title" });
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<BookDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [covers, setCovers] = useState<Record<number, string>>({});
  const [report, setReport] = useState<ImportReport | null>(null);
  const [busyImport, setBusyImport] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [view, setView] = useState<BookLibraryView | null>(() => peekLibrary());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [newCollection, setNewCollection] = useState(false);
  const [collectionName, setCollectionName] = useState("");
  const [rescanning, setRescanning] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scroller = rootRef.current?.closest(".view");
    if (scroller) scroller.scrollTop = 0;
  }, [selectedId]);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const requestedCovers = useRef<Set<number>>(new Set());
  const detailSeq = useRef(0);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    if (!view) setLoading(true);
    app.backend
      .booksView({ ...filter, query: query.trim() || null })
      .then((res) => {
        if (cancelled) return;
        setView(res);
        setLoadError(null);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setLoadError(errText(e));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active, app.backend, filter, query, tick]);

  const openBook = useCallback(
    (id: number) => {
      const seq = ++detailSeq.current;
      setSelectedId(id);
      setDetailLoading(true);
      app.backend
        .bookDetail(id)
        .then((d) => {
          if (detailSeq.current !== seq) return;
          setDetail(d);
          setDetailLoading(false);
        })
        .catch((e) => {
          if (detailSeq.current !== seq) return;
          setDetailLoading(false);
          app.toast(errText(e), "error");
        });
    },
    [app],
  );

  const backToGrid = useCallback(() => {
    detailSeq.current++;
    setSelectedId(null);
    setDetail(null);
    reload();
  }, [reload]);

  const onDetailChanged = useCallback(
    (d: BookDetail) => {
      setDetail(d);
      reload();
    },
    [reload],
  );

  const onRemoved = useCallback(() => {
    detailSeq.current++;
    setSelectedId(null);
    setDetail(null);
    reload();
  }, [reload]);

  const patchFilter = (patch: Partial<BookFilter>) => {
    setFilter((prev) => {
      const next: BookFilter = { ...prev };
      for (const [k, v] of Object.entries(patch)) {
        const key = k as keyof BookFilter;
        if (v === undefined || v === null || v === "") delete next[key];
        else (next as Record<string, unknown>)[key] = v;
      }
      return next;
    });
  };

  const toggleFilter = useCallback((key: "author" | "series" | "tag" | "status" | "format", value: string) => {
    setFilter((prev) => {
      const next: BookFilter = { ...prev };
      if (prev[key] && prev[key]!.toLowerCase() === value.toLowerCase()) delete next[key];
      else (next as Record<string, unknown>)[key] = value;
      return next;
    });
  }, []);

  const setCollection = useCallback((id: number | null) => {
    setFilter((prev) => {
      const next: BookFilter = { ...prev };
      if (id == null) delete next.collection;
      else next.collection = id;
      return next;
    });
  }, []);

  const pickRail = useCallback(
    (kind: "author" | "series" | "tag" | "status" | "collection", value: string | number) => {
      if (kind === "collection") setCollection(value === "" ? null : Number(value));
      else toggleFilter(kind, String(value));
    },
    [setCollection, toggleFilter],
  );

  const activeFilters = useMemo(() => {
    const list: { key: keyof BookFilter; label: string; clear: () => void }[] = [];
    if (filter.author) list.push({ key: "author", label: `Author · ${filter.author}`, clear: () => patchFilter({ author: null }) });
    if (filter.series) list.push({ key: "series", label: `Series · ${filter.series}`, clear: () => patchFilter({ series: null }) });
    if (filter.tag) list.push({ key: "tag", label: `Tag · ${filter.tag}`, clear: () => patchFilter({ tag: null }) });
    if (filter.collection != null) {
      const c = view?.collections.find((x) => x.id === filter.collection);
      list.push({ key: "collection", label: `Collection · ${c?.name ?? filter.collection}`, clear: () => patchFilter({ collection: null }) });
    }
    if (filter.status) list.push({ key: "status", label: `Status · ${statusMeta(filter.status).label}`, clear: () => patchFilter({ status: null }) });
    if (filter.format) list.push({ key: "format", label: `Format · ${filter.format.toUpperCase()}`, clear: () => patchFilter({ format: null }) });
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, view]);

  const clearAll = () => {
    setFilter({ sort: filter.sort ?? "title" });
    setQuery("");
  };

  const finishImport = (rep: ImportReport) => {
    setReport(rep);
    reload();
    const parts: string[] = [];
    if (rep.added) parts.push(`${rep.added} book${rep.added === 1 ? "" : "s"} added`);
    if (rep.duplicates) parts.push(`${rep.duplicates} duplicate${rep.duplicates === 1 ? "" : "s"} skipped`);
    if (rep.cancelled) parts.push(`${rep.cancelled} cancelled`);
    if (rep.errors) parts.push(`${rep.errors} failed`);
    app.toast(parts.join(" · ") || "Nothing imported", rep.errors > 0 ? "error" : "ok");
    const added = rep.results.filter((r) => r.status === "added" && r.book_id != null);
    if (added.length === 1 && rep.duplicates === 0 && rep.errors === 0 && rep.cancelled === 0) {
      openBook(added[0].book_id!);
    }
  };

  const addBooks = async () => {
    if (busyImport) return;
    setReport(null);
    setAddError(null);
    if (app.backend.kind === "tauri") {
      try {
        const paths = await app.backend.bookPickFiles();
        if (!paths || paths.length === 0) return;
        setBusyImport(true);
        setCancelling(false);
        const rep = await app.backend.bookImportPaths(paths);
        finishImport(rep);
      } catch (e) {
        const message = errText(e);
        setAddError(message);
        app.toast(message, "error");
      } finally {
        setBusyImport(false);
        setCancelling(false);
      }
    } else {
      fileRef.current?.click();
    }
  };

  const cancelImport = async () => {
    if (!busyImport || cancelling) return;
    setCancelling(true);
    try {
      await app.backend.bookImportCancel();
    } catch (e) {
      setAddError(errText(e));
      setCancelling(false);
    }
  };

  const onFilesPicked = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setReport(null);
    setBusyImport(true);
    const results: ImportResult[] = [];
    try {
      for (const file of Array.from(files)) {
        try {
          const dataUrl = await readFileDataUrl(file);
          const res = await app.backend.bookImportFile({ filename: file.name, data_base64: dataUrl });
          results.push(res);
        } catch (e) {
          results.push({
            filename: file.name,
            status: "error",
            book_id: null,
            title: null,
            duplicate_of: null,
            reason: null,
            message: errText(e),
          });
        }
      }
      finishImport({
        added: results.filter((r) => r.status === "added").length,
        duplicates: results.filter((r) => r.status === "duplicate").length,
        errors: results.filter((r) => r.status === "error").length,
        cancelled: results.filter((r) => r.status === "cancelled").length,
        results,
      });
    } finally {
      setBusyImport(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const rescan = async () => {
    if (rescanning) return;
    setRescanning(true);
    try {
      const r = await app.backend.bookRescan();
      reload();
      const parts: string[] = [];
      if (r.adopted) parts.push(`${r.adopted} folder${r.adopted === 1 ? "" : "s"} adopted`);
      if (r.formats_added) parts.push(`${r.formats_added} format${r.formats_added === 1 ? "" : "s"} indexed`);
      if (r.marked_missing) parts.push(`${r.marked_missing} marked missing`);
      app.toast(parts.length ? `Rescanned Library/ — ${parts.join(" · ")}` : `Rescanned Library/ — ${r.folders_scanned} folder${r.folders_scanned === 1 ? "" : "s"}, nothing new`, "info");
    } catch (e) {
      app.toast(errText(e), "error");
    } finally {
      setRescanning(false);
    }
  };

  const createCollection = async () => {
    const name = collectionName.trim();
    if (!name) {
      setNewCollection(false);
      return;
    }
    try {
      await app.backend.bookCollectionCreate(name);
      setCollectionName("");
      setNewCollection(false);
      reload();
      app.toast(`Collection “${name}” created`, "ok");
    } catch (e) {
      app.toast(errText(e), "error");
    }
  };

  const deleteCollection = async (id: number, name: string) => {
    try {
      await app.backend.bookCollectionDelete(id);
      if (filter.collection === id) patchFilter({ collection: null });
      reload();
      app.toast(`Collection “${name}” removed — the books stayed in the library`, "info");
    } catch (e) {
      app.toast(errText(e), "error");
    }
  };

  const stats = view?.stats;
  const books = view?.books ?? [];
  const isFiltered = activeFilters.length > 0 || query.trim().length > 0;
  const statusesShown = useMemo(() => {
    const counts = new Map((view?.statuses ?? []).map((s) => [s.name, s.count]));
    return (["reading", "want_to_read", "on_hold", "rereading", "read", "skimmed", "abandoned", "unread"] as BookReadStatus[])
      .map((s) => ({ name: s, count: counts.get(s) ?? 0 }))
      .filter((s) => s.count > 0);
  }, [view]);

  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
  const [gridW, setGridW] = useState(0);
  const [viewEl, setViewEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!gridEl) return;
    const scroller = gridEl.closest<HTMLElement>(".view");
    if (scroller) setViewEl(scroller);
    const measure = () => setGridW(gridEl.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(gridEl);
    return () => ro.disconnect();
  }, [gridEl]);

  const gridCols = gridW > 0 ? Math.max(1, Math.floor((gridW + 16) / (146 + 16))) : 1;
  const cardW = gridW > 0 ? (gridW - 16 * (gridCols - 1)) / gridCols : 160;
  const rowH = Math.ceil(cardW * 1.5 + 100) + 24;
  const rowCount = Math.ceil(books.length / gridCols);
  const virtualGrid = books.length > 80;
  const gridWin = useVirtualWindow(rowCount, rowH, viewEl, () => {
    if (!gridEl || !viewEl) return 0;
    return gridEl.getBoundingClientRect().top - viewEl.getBoundingClientRect().top + viewEl.scrollTop;
  }, 2);

  const firstShown = virtualGrid ? gridWin.start * gridCols : 0;
  const lastShown = virtualGrid ? Math.min(books.length, gridWin.end * gridCols) : books.length;
  const shownBooks = useMemo(() => books.slice(firstShown, lastShown), [books, firstShown, lastShown]);

  // Load covers for the books on screen, cached per id.
  useEffect(() => {
    for (const b of shownBooks) {
      if (!b.has_cover || covers[b.id] || requestedCovers.current.has(b.id)) continue;
      requestedCovers.current.add(b.id);
      app.backend
        .bookCover(b.id)
        .then((c) => {
          if (!c) return;
          setCovers((prev) => ({ ...prev, [b.id]: `data:${c.mime};base64,${c.data_base64}` }));
        })
        .catch(() => {
          requestedCovers.current.delete(b.id);
        });
    }
  }, [shownBooks, covers, app.backend]);

  return (
    <div className="library bk-lib" data-testid="books-view" ref={rootRef}>
      <header className="lib-head bk-head">
        <div>
          <div className="t-eyebrow">
            <Icon name="book" size={16} />
            Library · books
          </div>
          <h1>The library</h1>
          <p className="lib-sub">
            Books live on disk in <code>Library/Author/Title (id)/</code> with their cover and a Calibre-compatible <code>metadata.opf</code>, indexed in{" "}
            <code>Library/metadata.db</code> — metadata, formats, reading status, progress and highlights, on the Calibre + BookOrbit model.
          </p>
        </div>
        <div className="lib-actions">
          <button className="ui-btn ui-btn-secondary" onClick={onShelfSpin} data-testid="shelf-spin-open" title="Photograph a bookshelf, recognise the books, spin one out for five minutes">
            <Icon name="camera" size={16} />
            Shelf Spin
          </button>
          <button className="ui-btn ui-btn-secondary" onClick={() => void rescan()} disabled={rescanning} data-testid="rescan-books" title="Adopt folders dropped into Library/ and flag missing files">
            <Icon name="refresh" size={16} />
            {rescanning ? "Scanning…" : "Rescan"}
          </button>
          {busyImport && (
            <button className="ui-btn ui-btn-secondary" onClick={() => void cancelImport()} disabled={cancelling} data-testid="cancel-import">
              {cancelling ? "Cancelling…" : "Cancel"}
            </button>
          )}
          <button className="ui-btn ui-btn-primary" onClick={() => void addBooks()} disabled={busyImport} data-testid="add-books">
            <Icon name="upload" size={16} />
            {busyImport ? "Importing…" : "Add books"}
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".epub,.pdf,.mobi,.azw3,.azw,.fb2,.cbz,.cbr"
            className="sr-only"
            data-testid="book-file-input"
            onChange={(e) => void onFilesPicked(e.target.files)}
          />
        </div>
      </header>

      <div className="lib-stats bk-stats">
        <div className="lib-stat">
          <b>{stats?.books ?? 0}</b>
          <span>
            books · {stats?.authors ?? 0} authors · {stats?.series ?? 0} series
          </span>
        </div>
        <div className="lib-stat">
          <b>{stats?.reading ?? 0}</b>
          <span>being read now</span>
        </div>
        <div className="lib-stat">
          <b>{stats?.finished ?? 0}</b>
          <span>finished</span>
        </div>
        <div className="lib-stat">
          <b>{stats?.highlights ?? 0}</b>
          <span>highlights kept</span>
        </div>
        <div className="lib-stat">
          <b>{stats?.want_to_read ?? 0}</b>
          <span>on the to-read pile</span>
        </div>
      </div>

      {loadError && (
        <div className="lib-error" role="alert">
          <Icon name="spark" size={16} />
          {loadError}
        </div>
      )}

      {addError && (
        <div className="bk-error" role="alert" data-testid="import-error">
          <Icon name="spark" size={16} />
          <span style={{ flex: 1 }}>{addError}</span>
          <button className="ui-btn ui-btn-secondary" onClick={() => void addBooks()} data-testid="import-retry">
            Try again
          </button>
          <button className="icon-btn sm" onClick={() => setAddError(null)} aria-label="Dismiss import error">
            <Icon name="close" size={12} />
          </button>
        </div>
      )}

      {report && (
        <div className="bk-report" role="status" data-testid="import-report">
          <div className="bk-report-head">
            <div className="bk-report-summary">
              <Icon name="check" size={12} />
              <b>
                {report.added} added · {report.duplicates} duplicate{report.duplicates === 1 ? "" : "s"} skipped
                {report.cancelled > 0 ? ` · ${report.cancelled} cancelled` : ""} · {report.errors} error
                {report.errors === 1 ? "" : "s"}
              </b>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              {(report.errors > 0 || report.cancelled > 0) && (
                <button className="ui-btn ui-btn-secondary" onClick={() => void addBooks()} data-testid="import-report-retry">
                  Try again
                </button>
              )}
              <button className="icon-btn sm" onClick={() => setReport(null)} aria-label="Dismiss import report">
                <Icon name="close" size={12} />
              </button>
            </div>
          </div>
          <ul className="bk-report-list">
            {report.results.map((r, i) => (
              <li key={`${r.filename}-${i}`} className={`bk-report-row st-${r.status}`}>
                <span className="bk-report-dot" />
                <code className="bk-report-file">{r.filename}</code>
                {r.status === "added" && <span>→ {r.title ?? "Untitled"}</span>}
                {r.status === "duplicate" && (
                  <span>
                    already in the library as “{r.title ?? `#${r.duplicate_of}`}” ({DUP_REASON[r.reason ?? ""] ?? r.reason ?? "duplicate"})
                  </span>
                )}
                {r.status === "cancelled" && <span>{r.message ?? "Import cancelled"}</span>}
                {r.status === "error" && <span className="bk-report-err">{r.message ?? "import failed"}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {selectedId != null ? (
        detail && detail.book.id === selectedId ? (
          <BookDetailView
            detail={detail}
            covers={covers}
            allCollections={view?.collections ?? []}
            onBack={backToGrid}
            onRead={() => onRead(detail.book.id)}
            onChanged={onDetailChanged}
            onFilter={(patch) => {
              patchFilter(patch);
              backToGrid();
            }}
            onRemoved={onRemoved}
          />
        ) : (
          <div className="lib-loading">{detailLoading ? "Opening the book…" : "Book not found."}</div>
        )
      ) : (
        <div className="bk-body">
          <aside className="bk-rail" aria-label="Library filters">
            <div className="bk-rail-scroll">
              <div className="bk-rail-section">
                <div className="t-eyebrow">Collections</div>
                <RailRow icon="layers" label="All books" count={stats?.books ?? 0} active={filter.collection == null} onPick={pickRail} pickKind="collection" pickValue="" />
                {(view?.collections ?? []).map((c) => (
                  <div key={c.id} className="bk-rail-row-wrap">
                    <RailRow
                      icon="folder"
                      label={c.name}
                      count={c.book_count}
                      active={filter.collection === c.id}
                      onPick={pickRail}
                      pickKind="collection"
                      pickValue={c.id}
                      title={c.description ?? c.name}
                    />
                    <button className="bk-rail-del" aria-label={`Delete collection ${c.name}`} title="Delete collection (books stay)" onClick={() => void deleteCollection(c.id, c.name)}>
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                ))}
                {newCollection ? (
                  <input
                    className="bk-rail-input"
                    autoFocus
                    placeholder="Collection name…"
                    value={collectionName}
                    onChange={(e) => setCollectionName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void createCollection();
                      if (e.key === "Escape") {
                        setNewCollection(false);
                        setCollectionName("");
                      }
                    }}
                    onBlur={() => void createCollection()}
                    data-testid="new-collection-input"
                  />
                ) : (
                  <button className="bk-rail-add" onClick={() => setNewCollection(true)} data-testid="new-collection">
                    <Icon name="plus" size={12} />
                    <span>New collection</span>
                  </button>
                )}
              </div>

              <div className="bk-rail-section">
                <div className="t-eyebrow">Status</div>
                {statusesShown.map((s) => {
                  const meta = statusMeta(s.name);
                  return (
                    <RailRow
                      key={s.name}
                      dotHue={meta.hue}
                      label={meta.label}
                      count={s.count}
                      active={(filter.status ?? "").toLowerCase() === s.name}
                      onPick={pickRail}
                      pickKind="status"
                      pickValue={s.name}
                    />
                  );
                })}
              </div>

              {(view?.authors.length ?? 0) > 0 && (
                <div className="bk-rail-section">
                  <div className="t-eyebrow">Authors</div>
                  {view!.authors.map((a) => (
                    <RailRow key={a.name} label={a.name} count={a.count} active={(filter.author ?? "").toLowerCase() === a.name.toLowerCase()} onPick={pickRail} pickKind="author" pickValue={a.name} />
                  ))}
                </div>
              )}

              {(view?.series.length ?? 0) > 0 && (
                <div className="bk-rail-section">
                  <div className="t-eyebrow">Series</div>
                  {view!.series.map((s) => (
                    <RailRow key={s.name} icon="layers" label={s.name} count={s.count} active={(filter.series ?? "").toLowerCase() === s.name.toLowerCase()} onPick={pickRail} pickKind="series" pickValue={s.name} />
                  ))}
                </div>
              )}

              {(view?.tags.length ?? 0) > 0 && (
                <div className="bk-rail-section">
                  <div className="t-eyebrow">Tags</div>
                  <div className="bk-tag-cloud">
                    {view!.tags.map((t) => (
                      <Chip
                        key={t.name}
                        active={(filter.tag ?? "").toLowerCase() === t.name.toLowerCase()}
                        count={t.count}
                        onClick={() => toggleFilter("tag", t.name)}
                        title={`${t.name} · ${t.count} book${t.count === 1 ? "" : "s"}`}
                      >
                        {t.name}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}

              {(view?.formats.length ?? 0) > 0 && (
                <div className="bk-rail-section">
                  <div className="t-eyebrow">Formats</div>
                  <div className="chip-row">
                    {view!.formats.map((f) => (
                      <Chip
                        key={f.name}
                        active={(filter.format ?? "").toLowerCase() === f.name.toLowerCase()}
                        count={f.count}
                        onClick={() => toggleFilter("format", f.name)}
                      >
                        {f.name}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="bk-rail-note">
              The folder is the truth. Drop a Calibre-style folder into <code>Library/</code> and hit Rescan to adopt it; books with missing files are flagged, never deleted.
            </div>
          </aside>

          <main className="bk-main">
            <div className="bk-toolbar">
              <div className="lib-search bk-search">
                <Icon name="search" size={16} />
                <input
                  type="text"
                  placeholder="Search title, author, series, tag, ISBN…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  data-testid="book-search"
                />
                {query && (
                  <button className="icon-btn sm" onClick={() => setQuery("")} aria-label="Clear search">
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
              <div className="bk-toolbar-right">
                <label className="bk-sort">
                  <span>Sort</span>
                  <select value={filter.sort ?? "title"} onChange={(e) => setFilter((p) => ({ ...p, sort: e.target.value }))} data-testid="book-sort">
                    {SORT_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {activeFilters.length > 0 && (
              <div className="bk-active-filters" data-testid="active-filters">
                {activeFilters.map((f) => (
                  <button key={f.key} className="bk-filter-chip" onClick={f.clear} title="Remove filter">
                    {f.label}
                    <Icon name="close" size={12} />
                  </button>
                ))}
                <button className="bk-clear-filters" onClick={clearAll}>
                  Clear all
                </button>
              </div>
            )}

            {loading && !view ? (
              <LibraryOpening />
            ) : (stats?.books ?? 0) === 0 ? (
              <EmptyState
                className="bk-empty"
                texture="soft"
                figure={
                  <PlateFigure caption="Plate II · the open book and pressed sprig">
                    <OpenBookPlate />
                  </PlateFigure>
                }
                title="The shelves are empty"
                line="Add EPUB or PDF books and each one is filed into Library/Author/Title (id)/ with its cover and metadata.opf, and indexed in Library/metadata.db. Metadata comes from the EPUB OPF or the PDF Info dictionary; duplicates are caught by file fingerprint, ISBN and title + author."
                action={
                  <>
                    {busyImport && (
                      <Button variant="secondary" size="sm" onClick={() => void cancelImport()} disabled={cancelling}>
                        {cancelling ? "Cancelling…" : "Cancel"}
                      </Button>
                    )}
                    <Button variant="primary" size="sm" icon="upload" onClick={() => void addBooks()} disabled={busyImport}>
                      {busyImport ? "Importing…" : "Add books"}
                    </Button>
                  </>
                }
                footer={
                  <StatLine
                    className="bk-empty-stats"
                    items={[
                      ["Books", fmt(stats?.books ?? 0)],
                      ["Authors", fmt(stats?.authors ?? 0)],
                      ["Series", fmt(stats?.series ?? 0)],
                      ["Highlights", fmt(stats?.highlights ?? 0)],
                    ]}
                  />
                }
              />
            ) : books.length === 0 ? (
              <EmptyState
                className="bk-empty"
                icon="filter"
                title="Nothing matches those filters"
                line="Clear a filter or widen the search to see books again."
                action={
                  <Button variant="secondary" size="sm" onClick={clearAll}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <>
                <div className="bk-count-line">
                  <span>
                    {books.length} of {stats?.books ?? books.length} book{books.length === 1 ? "" : "s"}
                    {isFiltered ? " match" : ""}
                  </span>
                  <span className="bk-libpath" title={view?.library_path}>
                    <Icon name="folder" size={12} />
                    <code>{view?.library_path ?? "Library"}</code>
                  </span>
                </div>
                <div
                  className={`bk-grid${virtualGrid ? " bk-vgrid" : ""}`}
                  data-testid="book-grid"
                  ref={setGridEl}
                  style={
                    virtualGrid
                      ? { display: "block", position: "relative", height: Math.max(0, rowCount * rowH - 24) }
                      : undefined
                  }
                >
                  {shownBooks.map((b, k) => {
                    if (!virtualGrid) {
                      return <BookCardView key={b.id} book={b} cover={covers[b.id]} onOpen={openBook} />;
                    }
                    const i = firstShown + k;
                    const row = Math.floor(i / gridCols);
                    const col = i % gridCols;
                    return (
                      <div
                        key={b.id}
                        style={{ position: "absolute", top: row * rowH, left: col * (cardW + 16), width: cardW }}
                      >
                        <BookCardView book={b} cover={covers[b.id]} onOpen={openBook} />
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </main>
        </div>
      )}
    </div>
  );
}

const BookCardView = memo(function BookCardView({
  book,
  cover,
  onOpen,
}: {
  book: BookCard;
  cover?: string;
  onOpen: (id: number) => void;
}) {
  const pct = Math.max(0, Math.min(100, book.progress));
  const covers = useMemo(() => (cover ? { [book.id]: cover } : {}), [book.id, cover]);
  return (
    <button
      className={`bk-card ${book.present ? "" : "is-missing"}`}
      onClick={() => onOpen(book.id)}
      data-testid={`book-card-${book.id}`}
      title={`${book.title} — ${book.authors.join(", ") || "Unknown author"}`}
    >
      <div className="bk-card-cover">
        <BookCover book={book} covers={covers} size="grid" />
        {book.highlight_count > 0 && (
          <span className="bk-hl-badge" title={`${book.highlight_count} highlight${book.highlight_count === 1 ? "" : "s"}`}>
            <Icon name="quote" size={12} />
            {book.highlight_count}
          </span>
        )}
        {!book.present && <span className="bk-missing-tag">missing</span>}
        {pct > 0 && (
          <span className="bk-card-progress" title={`${fmtPct(pct)} read`}>
            <i style={{ width: `${pct}%` }} />
          </span>
        )}
      </div>
      <div className="bk-card-body">
        <div className="bk-card-title">{book.title}</div>
        <div className="bk-card-author">{book.authors.length > 0 ? book.authors.join(", ") : "Unknown author"}</div>
        <div className="bk-card-meta">
          <StatusChip status={book.status} source={book.status_source} compact />
          {book.primary_format && <span className="bk-card-fmt">{book.primary_format.toUpperCase()}</span>}
          {book.series && (
            <span className="bk-card-series" title={book.series}>
              {book.series}
              {book.series_index != null ? ` #${Number.isInteger(book.series_index) ? book.series_index : book.series_index.toFixed(1)}` : ""}
            </span>
          )}
        </div>
      </div>
    </button>
  );
});

const RailRow = memo(function RailRow({
  icon,
  dotHue,
  label,
  count,
  active,
  onClick,
  onPick,
  pickKind,
  pickValue,
  title,
}: {
  icon?: IconName;
  dotHue?: string;
  label: string;
  count: number;
  active: boolean;
  onClick?: () => void;
  onPick?: (kind: "author" | "series" | "tag" | "status" | "collection", value: string | number) => void;
  pickKind?: "author" | "series" | "tag" | "status" | "collection";
  pickValue?: string | number;
  title?: string;
}) {
  const handle = onPick && pickKind != null ? () => onPick(pickKind, pickValue ?? "") : onClick;
  return (
    <button className={`bk-rail-row ${active ? "on" : ""}`} onClick={handle} title={title ?? label} aria-pressed={active}>
      {icon ? <Icon name={icon} size={12} /> : dotHue ? <i className={`bk-dot k-${dotHue}`} /> : <i className="bk-dot bk-dot-plain" />}
      <span>{label}</span>
      <em>{count}</em>
    </button>
  );
});
