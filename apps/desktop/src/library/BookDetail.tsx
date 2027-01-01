// Book detail: metadata, reading state, progress, collections, highlights and
// metadata editing for one book in the library.

import { useEffect, useMemo, useState } from "react";
import { Icon } from "../lib/icons";
import { fmtDate } from "./ui";
import type {
  BookCollection,
  BookDetail,
  BookFilter,
  BookHighlight,
  BookPatch,
  BookReadStatus,
  HighlightPatch,
} from "../lib/types";
import { useApp } from "../state/store";
import {
  BOOK_STATUSES,
  BookCover,
  HIGHLIGHT_COLORS,
  Stars,
  StatusChip,
  fmtBytes,
  fmtIndex,
  fmtPct,
  highlightColorHex,
  statusMeta,
} from "./booksUi";

const STYLE_LABEL: Record<string, string> = {
  highlight: "Highlight",
  underline: "Underline",
  strikethrough: "Strikethrough",
  squiggly: "Squiggly",
};

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function ago(ms: number | null | undefined): string {
  if (!ms) return "never";
  const diff = Date.now() - ms;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return fmtDate(ms);
}

interface EditDraft {
  title: string;
  subtitle: string;
  authors: string;
  series: string;
  series_index: string;
  tags: string;
  publisher: string;
  published_year: string;
  language: string;
  isbn13: string;
  page_count: string;
  rating: string;
  description: string;
}

function draftFrom(d: BookDetail): EditDraft {
  return {
    title: d.book.title,
    subtitle: d.book.subtitle ?? "",
    authors: d.book.authors.join(", "),
    series: d.book.series ?? "",
    series_index: d.book.series_index != null ? fmtIndex(d.book.series_index) : "",
    tags: d.book.tags.join(", "),
    publisher: d.publisher ?? "",
    published_year: d.book.published_year != null ? String(d.book.published_year) : "",
    language: d.book.language ?? "",
    isbn13: d.isbn13 ?? "",
    page_count: d.book.page_count != null ? String(d.book.page_count) : "",
    rating: d.book.rating != null ? String(d.book.rating) : "0",
    description: d.description ?? "",
  };
}

export function BookDetailView({
  detail,
  covers,
  allCollections,
  onBack,
  onChanged,
  onFilter,
  onRemoved,
  onRead,
}: {
  detail: BookDetail;
  covers: Record<number, string>;
  allCollections: BookCollection[];
  onBack: () => void;
  onChanged: (d: BookDetail) => void;
  onFilter: (patch: Partial<BookFilter>) => void;
  onRemoved: () => void;
  onRead?: () => void;
}) {
  const app = useApp();
  const book = detail.book;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<EditDraft>(() => draftFrom(detail));
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [pctDraft, setPctDraft] = useState<number>(Math.round(detail.progress.percent));
  const [pageDraft, setPageDraft] = useState<string>(detail.progress.page != null ? String(detail.progress.page) : "");

  const [hlOpen, setHlOpen] = useState(false);
  const [hlText, setHlText] = useState("");
  const [hlNote, setHlNote] = useState("");
  const [hlChapter, setHlChapter] = useState("");
  const [hlPage, setHlPage] = useState("");
  const [hlColor, setHlColor] = useState("yellow");
  const [hlStyle, setHlStyle] = useState("highlight");
  const [starOnly, setStarOnly] = useState(false);

  const [newCollection, setNewCollection] = useState("");
  const [addingCollection, setAddingCollection] = useState(false);

  useEffect(() => {
    setEditing(false);
    setConfirmRemove(false);
    setDraft(draftFrom(detail));
    setPctDraft(Math.round(detail.progress.percent));
    setPageDraft(detail.progress.page != null ? String(detail.progress.page) : "");
    setHlOpen(false);
    setStarOnly(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.book.id]);

  useEffect(() => {
    setPctDraft(Math.round(detail.progress.percent));
    setPageDraft(detail.progress.page != null ? String(detail.progress.page) : "");
  }, [detail.progress.percent, detail.progress.page]);

  const run = async (label: string, fn: () => Promise<BookDetail | void>, after?: (d: BookDetail) => void) => {
    setBusy(label);
    setError(null);
    try {
      const res = await fn();
      if (res && typeof res === "object" && "book" in res) {
        onChanged(res as BookDetail);
        after?.(res as BookDetail);
      }
    } catch (e) {
      setError(errText(e));
      app.toast(errText(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const refreshDetail = async () => {
    const fresh = await app.backend.bookDetail(book.id);
    onChanged(fresh);
  };

  const commitProgress = (percent: number, page?: number | null) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    setPctDraft(clamped);
    void run("progress", () =>
      app.backend.bookSetProgress({
        id: book.id,
        percent: clamped,
        page: page !== undefined ? page : pageDraft.trim() ? Number(pageDraft) : null,
      }),
    );
  };

  const commitPage = () => {
    const pages = book.page_count;
    const p = Number(pageDraft);
    if (!pages || !Number.isFinite(p) || p < 0) return;
    const clampedPage = Math.min(pages, Math.max(0, Math.round(p)));
    const pct = (clampedPage / pages) * 100;
    setPageDraft(String(clampedPage));
    commitProgress(pct, clampedPage);
  };

  const setStatus = (status: BookReadStatus) => {
    void run("status", () => app.backend.bookSetStatus({ id: book.id, status, source: "manual" }));
  };

  const toggleStar = (h: BookHighlight) => {
    const patch: HighlightPatch = { starred: !h.starred };
    void (async () => {
      try {
        await app.backend.bookUpdateHighlight(h.id, patch);
        await refreshDetail();
      } catch (e) {
        app.toast(errText(e), "error");
      }
    })();
  };

  const deleteHighlight = (h: BookHighlight) => {
    void (async () => {
      try {
        await app.backend.bookDeleteHighlight(h.id);
        await refreshDetail();
        app.toast("Highlight removed", "info");
      } catch (e) {
        app.toast(errText(e), "error");
      }
    })();
  };

  const addHighlight = () => {
    if (!hlText.trim()) {
      setError("Paste or type the passage first.");
      return;
    }
    void (async () => {
      setBusy("highlight");
      setError(null);
      try {
        await app.backend.bookAddHighlight({
          book_id: book.id,
          text: hlText.trim(),
          note: hlNote.trim() || null,
          color: hlColor,
          style: hlStyle,
          chapter: hlChapter.trim() || null,
          page: hlPage.trim() && Number.isFinite(Number(hlPage)) ? Math.round(Number(hlPage)) : null,
        });
        setHlText("");
        setHlNote("");
        setHlChapter("");
        setHlPage("");
        setHlOpen(false);
        await refreshDetail();
        app.toast("Highlight saved", "ok");
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(null);
      }
    })();
  };

  const toggleCollection = (cid: number) => {
    const current = new Set(book.collection_ids);
    if (current.has(cid)) current.delete(cid);
    else current.add(cid);
    void run("collections", () => app.backend.bookSetCollections(book.id, [...current]));
  };

  const createAndAddCollection = () => {
    const name = newCollection.trim();
    if (!name) {
      setAddingCollection(false);
      return;
    }
    void (async () => {
      try {
        const col = await app.backend.bookCollectionCreate(name);
        setNewCollection("");
        setAddingCollection(false);
        const res = await app.backend.bookSetCollections(book.id, [...book.collection_ids, col.id]);
        onChanged(res);
        app.toast(`Collection “${col.name}” created`, "ok");
      } catch (e) {
        setError(errText(e));
      }
    })();
  };

  const saveMetadata = () => {
    if (!draft.title.trim()) {
      setError("A book needs a title.");
      return;
    }
    const patch: BookPatch = {
      title: draft.title.trim(),
      subtitle: draft.subtitle.trim(),
      authors: draft.authors
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean),
      series: draft.series.trim(),
      tags: draft.tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      publisher: draft.publisher.trim(),
      published_year: draft.published_year.trim() ? Number(draft.published_year) : 0,
      language: draft.language.trim(),
      isbn13: draft.isbn13.trim(),
      page_count: draft.page_count.trim() ? Number(draft.page_count) : 0,
      rating: draft.rating.trim() ? Number(draft.rating) : 0,
      description: draft.description.trim(),
    };
    if (draft.series_index.trim() && Number.isFinite(Number(draft.series_index))) {
      patch.series_index = Number(draft.series_index);
    }
    const renamed =
      patch.title !== book.title ||
      (patch.authors ?? []).join(",") !== book.authors.join(",");
    void run(
      "save",
      () => app.backend.bookUpdate(book.id, patch),
      () => {
        setEditing(false);
        app.toast(renamed ? "Metadata saved — folder and file renamed on disk" : "Metadata saved", "ok");
      },
    );
  };

  const removeBook = () => {
    void (async () => {
      setBusy("remove");
      try {
        await app.backend.bookRemove(book.id);
        app.toast(`Removed “${book.title}” from the library`, "info");
        onRemoved();
      } catch (e) {
        setError(errText(e));
        setBusy(null);
      }
    })();
  };

  const highlights = useMemo(() => (starOnly ? detail.highlights.filter((h) => h.starred) : detail.highlights), [detail.highlights, starOnly]);
  const libraryCollections = allCollections.length > 0 ? allCollections : detail.collections;

  return (
    <div className="bk-detail" data-testid="book-detail">
      <div className="bk-detail-top">
        <button className="bk-back" onClick={onBack} data-testid="detail-back">
          <Icon name="chevronLeft" size={16} />
          All books
        </button>
        <div className="bk-detail-top-actions">
          {confirmRemove ? (
            <span className="bk-confirm" role="alertdialog" aria-label="Confirm remove">
              <span>Remove book and delete its folder?</span>
              <button className="ui-btn ui-btn-danger" onClick={removeBook} disabled={busy === "remove"} data-testid="confirm-remove">
                {busy === "remove" ? "Removing…" : "Remove"}
              </button>
              <button className="ui-btn ui-btn-secondary" onClick={() => setConfirmRemove(false)}>
                Cancel
              </button>
            </span>
          ) : (
            <>
              {onRead && (
                <button className="ui-btn ui-btn-primary" onClick={onRead} data-testid="book-read" title={`Read ${book.title}`}>
                  <Icon name="book" size={12} />
                  Read
                </button>
              )}
              <button className={`ui-btn ui-btn-secondary ${editing ? "on" : ""}`} onClick={() => setEditing((v) => !v)} data-testid="edit-metadata-btn">
                <Icon name="note" size={12} />
                {editing ? "Close editor" : "Edit metadata"}
              </button>
              <button className="ui-btn ui-btn-danger" onClick={() => setConfirmRemove(true)} data-testid="remove-book-btn">
                <Icon name="trash" size={12} />
                Remove
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="bk-error" role="alert">
          <Icon name="spark" size={12} />
          {error}
        </div>
      )}

      <div className="bk-detail-grid">
        <aside className="bk-detail-left">
          <BookCover book={book} covers={covers} size="large" />
          <div className="bk-format-row">
            {book.formats.map((f) => (
              <span key={f} className="bk-fmt">
                {f.toUpperCase()}
              </span>
            ))}
            {!book.present && <span className="bk-missing-tag">file missing</span>}
          </div>
          <div className="bk-facts">
            <div className="bk-facts-h">On disk</div>
            <div className="bk-path" title={detail.absolute_path}>
              <Icon name="folder" size={12} />
              <code>{detail.relative_path}/</code>
            </div>
            {detail.files.map((f) => (
              <div key={f.format} className="bk-file">
                <span className="bk-fmt">{f.format.toUpperCase()}</span>
                <code>{f.file_path}</code>
              </div>
            ))}
            <div className="bk-facts-row">
              <span>Size</span>
              <b>{fmtBytes(book.size_bytes)}</b>
            </div>
            <div className="bk-facts-row">
              <span>Fingerprint</span>
              <b title="KOReader partial MD5 — the same fingerprint BookOrbit stores">
                <code>{book.file_hash ? `${book.file_hash.slice(0, 12)}…` : "—"}</code>
              </b>
            </div>
            <div className="bk-facts-row">
              <span>Indexed</span>
              <b>{fmtDate(book.added_at)}</b>
            </div>
            {detail.book.published_year != null && (
              <div className="bk-facts-row">
                <span>Published</span>
                <b>{detail.book.published_year}</b>
              </div>
            )}
            {detail.book.page_count != null && (
              <div className="bk-facts-row">
                <span>Pages</span>
                <b>{detail.book.page_count}</b>
              </div>
            )}
            {detail.book.language && (
              <div className="bk-facts-row">
                <span>Language</span>
                <b>{detail.book.language}</b>
              </div>
            )}
            {detail.isbn13 && (
              <div className="bk-facts-row">
                <span>ISBN-13</span>
                <b>
                  <code>{detail.isbn13}</code>
                </b>
              </div>
            )}
            {detail.isbn10 && (
              <div className="bk-facts-row">
                <span>ISBN-10</span>
                <b>
                  <code>{detail.isbn10}</code>
                </b>
              </div>
            )}
            {detail.identifiers
              .filter((i) => i.kind !== "isbn")
              .slice(0, 3)
              .map((i) => (
                <div key={`${i.kind}-${i.value}`} className="bk-facts-row">
                  <span>{i.kind}</span>
                  <b>
                    <code title={i.value}>{i.value.length > 22 ? `${i.value.slice(0, 22)}…` : i.value}</code>
                  </b>
                </div>
              ))}
            <div className="bk-facts-row">
              <span>Sidecar</span>
              <b>
                <code>metadata.opf</code>
              </b>
            </div>
          </div>
        </aside>

        <div className="bk-detail-main">
          <div className="bk-detail-eyebrow">
            <StatusChip status={book.status} source={book.status_source} />
            <span className="bk-auto-hint">{book.status_source === "manual" ? "set by you" : "auto from progress"}</span>
            {book.progress > 0 && <span className="bk-auto-hint">· {fmtPct(book.progress)} read · last opened {ago(book.last_read_at)}</span>}
          </div>
          <h2 className="bk-detail-title">{book.title}</h2>
          {book.subtitle && <div className="bk-detail-sub">{book.subtitle}</div>}
          <div className="bk-detail-authors">
            {book.authors.length > 0 ? (
              book.authors.map((a, i) => (
                <span key={a}>
                  {i > 0 && ", "}
                  <button className="bk-link" onClick={() => onFilter({ author: a })} title={`Filter by ${a}`}>
                    {a}
                  </button>
                </span>
              ))
            ) : (
              <span className="bk-muted">Unknown author</span>
            )}
          </div>
          <div className="bk-detail-meta">
            {book.series && (
              <button className="bk-link bk-series-link" onClick={() => onFilter({ series: book.series! })} title={`Filter by series ${book.series}`}>
                <Icon name="layers" size={12} />
                {book.series}
                {book.series_index != null ? ` · book ${fmtIndex(book.series_index)}` : ""}
              </button>
            )}
            {detail.publisher && <span>{detail.publisher}</span>}
            {detail.published_date && <span>{detail.published_date}</span>}
            <Stars rating={book.rating} />
          </div>

          {detail.description && <p className="bk-description">{detail.description}</p>}

          <section className="bk-panel" aria-label="Reading state">
            <div className="bk-panel-h">
              <span className="t-eyebrow">Reading state</span>
              <span className="bk-panel-note">BookOrbit's eight statuses — pick one to set it by hand; progress drives it otherwise.</span>
            </div>
            <div className="bk-status-grid" role="group" aria-label="Reading status">
              {BOOK_STATUSES.map((st) => {
                const meta = statusMeta(st);
                return (
                  <button
                    key={st}
                    className={`bk-status-btn k-${meta.hue} ${book.status === st ? "on" : ""}`}
                    onClick={() => setStatus(st)}
                    disabled={busy === "status"}
                    data-testid={`status-${st}`}
                    aria-pressed={book.status === st}
                  >
                    <i />
                    {meta.label}
                  </button>
                );
              })}
            </div>

            <div className="bk-progress">
              <div className="bk-progress-head">
                <span className="t-eyebrow">Progress</span>
                <b className="bk-progress-val" data-testid="progress-value">
                  {fmtPct(pctDraft)}
                </b>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={pctDraft}
                aria-label="Reading progress percent"
                data-testid="progress-slider"
                onChange={(e) => setPctDraft(Number(e.target.value))}
                onPointerUp={() => commitProgress(pctDraft)}
                onKeyUp={(e) => {
                  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) commitProgress(pctDraft);
                }}
                onBlur={() => {
                  if (Math.round(detail.progress.percent) !== pctDraft) commitProgress(pctDraft);
                }}
              />
              <div className="bk-progress-quick">
                <button className="chip subtle" onClick={() => commitProgress(Math.max(0, pctDraft - 10))}>
                  −10%
                </button>
                <button className="chip subtle" onClick={() => commitProgress(Math.min(100, pctDraft + 10))}>
                  +10%
                </button>
                <button className="chip subtle" onClick={() => commitProgress(100)} data-testid="mark-finished">
                  Finished
                </button>
                <button className="chip subtle" onClick={() => commitProgress(0)}>
                  Reset
                </button>
                {book.page_count != null && (
                  <label className="bk-page-input">
                    <span>page</span>
                    <input
                      type="number"
                      min={0}
                      max={book.page_count}
                      value={pageDraft}
                      onChange={(e) => setPageDraft(e.target.value)}
                      onBlur={commitPage}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitPage();
                      }}
                      placeholder="—"
                      data-testid="page-input"
                    />
                    <span>of {book.page_count}</span>
                  </label>
                )}
              </div>
              {detail.progress.location && (
                <div className="bk-location">
                  <Icon name="marker" size={12} />
                  <code>{detail.progress.location}</code>
                </div>
              )}
            </div>
          </section>

          <section className="bk-panel" aria-label="Tags and collections">
            <div className="bk-panel-h">
              <span className="t-eyebrow">Tags</span>
              <span className="bk-panel-note">Click a tag to filter the shelves.</span>
            </div>
            {book.tags.length > 0 ? (
              <div className="chip-row">
                {book.tags.map((t) => (
                  <button key={t} className="chip subtle" onClick={() => onFilter({ tag: t })}>
                    {t}
                  </button>
                ))}
              </div>
            ) : (
              <div className="bk-empty-line">No tags yet — add some in Edit metadata.</div>
            )}
            <div className="bk-panel-h bk-collections-h">
              <span className="t-eyebrow">Collections</span>
              <span className="bk-panel-note">A book can sit in several.</span>
            </div>
            <div className="bk-collection-picks">
              {libraryCollections.map((c) => {
                const on = book.collection_ids.includes(c.id);
                return (
                  <button
                    key={c.id}
                    className={`bk-collection-pick ${on ? "on" : ""}`}
                    onClick={() => toggleCollection(c.id)}
                    aria-pressed={on}
                    data-testid={`collection-pick-${c.id}`}
                  >
                    <span className="bk-check">{on && <Icon name="check" size={12} />}</span>
                    {c.name}
                    <em>{c.book_count}</em>
                  </button>
                );
              })}
              {addingCollection ? (
                <input
                  className="bk-inline-input"
                  autoFocus
                  placeholder="Collection name…"
                  value={newCollection}
                  onChange={(e) => setNewCollection(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") createAndAddCollection();
                    if (e.key === "Escape") {
                      setAddingCollection(false);
                      setNewCollection("");
                    }
                  }}
                  onBlur={createAndAddCollection}
                />
              ) : (
                <button className="bk-collection-add" onClick={() => setAddingCollection(true)}>
                  <Icon name="plus" size={12} />
                  New collection
                </button>
              )}
            </div>
          </section>

          <section className="bk-panel" aria-label="Highlights">
            <div className="bk-panel-h">
              <span className="t-eyebrow">
                Highlights <b className="bk-count">{detail.highlights.length}</b>
              </span>
              <div className="bk-hl-actions">
                {detail.highlights.some((h) => h.starred) && (
                  <button className={`chip subtle ${starOnly ? "on" : ""}`} onClick={() => setStarOnly((v) => !v)}>
                    ★ Starred only
                  </button>
                )}
                <button className="ui-btn ui-btn-secondary" onClick={() => setHlOpen((v) => !v)} data-testid="add-highlight-toggle">
                  <Icon name="plus" size={12} />
                  {hlOpen ? "Close" : "Add highlight"}
                </button>
              </div>
            </div>

            {hlOpen && (
              <div className="bk-hl-form" data-testid="highlight-form">
                <textarea
                  className="bk-hl-textarea"
                  rows={3}
                  placeholder="Paste the passage you want to keep…"
                  value={hlText}
                  onChange={(e) => setHlText(e.target.value)}
                  data-testid="highlight-text"
                  autoFocus
                />
                <div className="bk-hl-form-grid">
                  <label className="cap-field">
                    <span>Comment</span>
                    <input type="text" placeholder="Why it matters (optional)" value={hlNote} onChange={(e) => setHlNote(e.target.value)} data-testid="highlight-note" />
                  </label>
                  <label className="cap-field">
                    <span>Chapter</span>
                    <input type="text" placeholder="e.g. Book 1" value={hlChapter} onChange={(e) => setHlChapter(e.target.value)} />
                  </label>
                  <label className="cap-field bk-hl-page">
                    <span>Page</span>
                    <input type="number" min={0} placeholder="—" value={hlPage} onChange={(e) => setHlPage(e.target.value)} />
                  </label>
                  <label className="cap-field">
                    <span>Style</span>
                    <select value={hlStyle} onChange={(e) => setHlStyle(e.target.value)}>
                      {Object.entries(STYLE_LABEL).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="bk-color-row">
                  <span className="cap-field-label">Colour</span>
                  <div className="bk-swatches" role="radiogroup" aria-label="Highlight colour">
                    {HIGHLIGHT_COLORS.map((c) => (
                      <button
                        key={c.name}
                        type="button"
                        role="radio"
                        aria-checked={hlColor === c.name}
                        aria-label={c.label}
                        title={c.label}
                        className={`bk-swatch ${hlColor === c.name ? "on" : ""}`}
                        style={{ background: c.hex }}
                        onClick={() => setHlColor(c.name)}
                      />
                    ))}
                  </div>
                  <button className="ui-btn ui-btn-primary" onClick={addHighlight} disabled={busy === "highlight"} data-testid="save-highlight">
                    {busy === "highlight" ? "Saving…" : "Save highlight"}
                  </button>
                </div>
              </div>
            )}

            {highlights.length === 0 ? (
              <div className="bk-empty-line">
                {detail.highlights.length === 0
                  ? "No highlights yet. Paste a passage you want to keep — it lives in metadata.db beside the book."
                  : "No starred highlights."}
              </div>
            ) : (
              <div className="bk-hl-list">
                {highlights.map((h) => (
                  <article key={h.id} className="bk-hl" style={{ ["--hl" as string]: highlightColorHex(h.color) }}>
                    <div className="bk-hl-bar" aria-hidden="true" />
                    <div className="bk-hl-body">
                      <blockquote className="bk-hl-quote">{h.text}</blockquote>
                      {h.note && <p className="bk-hl-note">{h.note}</p>}
                      <div className="bk-hl-meta">
                        <span className="bk-hl-color-name">
                          <i style={{ background: highlightColorHex(h.color) }} />
                          {h.color}
                        </span>
                        {h.style !== "highlight" && <span>{STYLE_LABEL[h.style] ?? h.style}</span>}
                        {h.chapter && <span>{h.chapter}</span>}
                        {h.page != null && <span>p. {h.page}</span>}
                        <span>{ago(h.created_at)}</span>
                        <span className="bk-hl-spacer" />
                        <button
                          className={`icon-btn sm ${h.starred ? "starred" : ""}`}
                          onClick={() => toggleStar(h)}
                          aria-label={h.starred ? "Unstar highlight" : "Star highlight"}
                          title={h.starred ? "Unstar" : "Star"}
                          data-testid={`star-highlight-${h.id}`}
                        >
                          <span className="bk-star-btn">★</span>
                        </button>
                        <button className="icon-btn sm danger" onClick={() => deleteHighlight(h)} aria-label="Delete highlight" title="Delete highlight" data-testid={`delete-highlight-${h.id}`}>
                          <Icon name="trash" size={12} />
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {editing && (
            <section className="bk-panel bk-edit" aria-label="Edit metadata" data-testid="metadata-editor">
              <div className="bk-panel-h">
                <span className="t-eyebrow">Edit metadata</span>
                <span className="bk-panel-note">Changing title or first author renames the folder and file on disk, Calibre-style.</span>
              </div>
              <div className="bk-edit-grid">
                <label className="cap-field span-2">
                  <span>Title</span>
                  <input type="text" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} data-testid="edit-title" />
                </label>
                <label className="cap-field span-2">
                  <span>Subtitle</span>
                  <input type="text" value={draft.subtitle} onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })} />
                </label>
                <label className="cap-field span-2">
                  <span>Authors (comma separated)</span>
                  <input type="text" value={draft.authors} onChange={(e) => setDraft({ ...draft, authors: e.target.value })} placeholder="Unknown author" data-testid="edit-authors" />
                </label>
                <label className="cap-field">
                  <span>Series</span>
                  <input type="text" value={draft.series} onChange={(e) => setDraft({ ...draft, series: e.target.value })} placeholder="None" />
                </label>
                <label className="cap-field">
                  <span>Series index</span>
                  <input type="text" inputMode="decimal" value={draft.series_index} onChange={(e) => setDraft({ ...draft, series_index: e.target.value })} placeholder="1" />
                </label>
                <label className="cap-field span-2">
                  <span>Tags (comma separated)</span>
                  <input type="text" value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} />
                </label>
                <label className="cap-field">
                  <span>Publisher</span>
                  <input type="text" value={draft.publisher} onChange={(e) => setDraft({ ...draft, publisher: e.target.value })} />
                </label>
                <label className="cap-field">
                  <span>Published year</span>
                  <input type="text" inputMode="numeric" value={draft.published_year} onChange={(e) => setDraft({ ...draft, published_year: e.target.value })} />
                </label>
                <label className="cap-field">
                  <span>Language</span>
                  <input type="text" value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value })} />
                </label>
                <label className="cap-field">
                  <span>ISBN-13</span>
                  <input type="text" value={draft.isbn13} onChange={(e) => setDraft({ ...draft, isbn13: e.target.value })} />
                </label>
                <label className="cap-field">
                  <span>Pages</span>
                  <input type="number" min={0} value={draft.page_count} onChange={(e) => setDraft({ ...draft, page_count: e.target.value })} />
                </label>
                <label className="cap-field">
                  <span>Rating (0–10)</span>
                  <input type="number" min={0} max={10} value={draft.rating} onChange={(e) => setDraft({ ...draft, rating: e.target.value })} />
                </label>
                <label className="cap-field span-2">
                  <span>Description</span>
                  <textarea rows={4} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                </label>
              </div>
              <div className="bk-edit-foot">
                <button className="ui-btn ui-btn-secondary" onClick={() => { setDraft(draftFrom(detail)); setEditing(false); }} disabled={busy === "save"}>
                  Cancel
                </button>
                <button className="ui-btn ui-btn-primary" onClick={saveMetadata} disabled={busy === "save"} data-testid="save-metadata">
                  {busy === "save" ? "Saving…" : "Save metadata"}
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
