// W112 — Input · Books: the reading list and its highlights, with a daily
// Resurface card that brings back 1–3 older highlights along a deterministic
// spaced schedule (no AI, no network, a miss costs nothing). Add a book by
// title + author, keep its pages read, attach a quote with an optional page
// and a one-line thought, and act on what resurfaces: keep it in mind,
// write from it, or let it go.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";
import { Button, PageHead, SectionHead } from "../ui";
import {
  agoLabel,
  bookById,
  highlightsForBook,
  pageLabel,
  resurfacePicks,
  sortBooks,
} from "../lib/reading";
import type { ReadingBook, ReadingHighlight, ReadingListState } from "../lib/types";
import { InputSourceTabs } from "../modules/inputSource";
import "../styles/reading.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function Books() {
  const app = useApp();
  const [state, setState] = useState<ReadingListState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // add-book form
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  // add-highlight form
  const [quote, setQuote] = useState("");
  const [page, setPage] = useState("");
  const [thought, setThought] = useState("");
  const [busy, setBusy] = useState(false);

  const now = Date.now();

  useEffect(() => {
    let alive = true;
    app.backend
      .readingState()
      .then((s) => {
        if (alive) setState(s);
      })
      .catch((e) => {
        if (alive) setError(errText(e));
      });
    return () => {
      alive = false;
    };
  }, [app.backend]);

  const books = useMemo(() => sortBooks(state?.books ?? []), [state]);
  const selected = useMemo(() => {
    if (!state) return null;
    if (selectedId) return state.books.find((b) => b.id === selectedId) ?? null;
    return state.books.find((b) => b.status === "reading") ?? state.books[0] ?? null;
  }, [state, selectedId]);

  const highlights = useMemo(() => highlightsForBook(state, selected?.id ?? ""), [state, selected]);
  const picks = useMemo(() => (state ? resurfacePicks(state, now) : []), [state, now]);

  const readingCount = books.filter((b) => b.status === "reading").length;
  const finishedCount = books.filter((b) => b.status === "finished").length;

  const addBook = useCallback(async () => {
    if (busy || !title.trim()) return;
    setBusy(true);
    setError(null);
    const before = new Set(state?.books.map((b) => b.id) ?? []);
    try {
      const next = await app.backend.readingAddBook(title.trim(), author.trim());
      setState(next);
      const fresh = next.books.find((b) => !before.has(b.id));
      if (fresh) setSelectedId(fresh.id);
      setTitle("");
      setAuthor("");
      app.toast(`Added “${fresh?.title ?? title.trim()}” to your reading`, "ok");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [app, author, busy, state, title]);

  const patchBook = useCallback(
    async (id: string, patch: Partial<Pick<ReadingBook, "status" | "pages_read">>) => {
      try {
        const next = await app.backend.readingSetBook({ id, ...patch });
        setState(next);
      } catch (e) {
        setError(errText(e));
      }
    },
    [app],
  );

  const addHighlight = useCallback(async () => {
    if (busy || !selected || !quote.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const p = page.trim() ? Math.max(1, Math.floor(Number(page))) : null;
      const next = await app.backend.readingAddHighlight({
        book_id: selected.id,
        text: quote.trim(),
        page: Number.isFinite(p as number) ? p : null,
        thought: thought.trim() || null,
      });
      setState(next);
      setQuote("");
      setPage("");
      setThought("");
      app.toast(`Highlight kept from ${selected.title}`, "ok");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [app, busy, page, quote, selected, thought]);

  const removeHighlight = useCallback(
    async (h: ReadingHighlight) => {
      try {
        const next = await app.backend.readingDeleteHighlight(h.id);
        setState(next);
      } catch (e) {
        setError(errText(e));
      }
    },
    [app],
  );

  const keepInMind = useCallback(
    async (h: ReadingHighlight) => {
      try {
        const next = await app.backend.readingKeepHighlight(h.id);
        setState(next);
        app.toast("Kept in mind — it will come back when it is due", "ok");
      } catch (e) {
        setError(errText(e));
      }
    },
    [app],
  );

  const letGo = useCallback(
    async (h: ReadingHighlight) => {
      try {
        const next = await app.backend.readingArchiveHighlight(h.id);
        setState(next);
        app.toast("Let go", "ok");
      } catch (e) {
        setError(errText(e));
      }
    },
    [app],
  );

  const writeFrom = useCallback(
    async (h: ReadingHighlight) => {
      const book = bookById(state, h.book_id);
      if (!book) return;
      const created = await app.newNote({ title: `On ${book.title}`, body: "" });
      if (!created) return;
      try {
        await app.backend.quoteInsert({
          note: created.id,
          text: h.text,
          source: {
            source_id: "",
            title: book.title,
            label: pageLabel(h.page) ?? (book.author || "book"),
          },
          synthesis: h.thought?.trim() || null,
        });
        window.dispatchEvent(new CustomEvent("aswattha:note-changed", { detail: created.id }));
        const next = await app.backend.readingKeepHighlight(h.id);
        setState(next);
        app.toast(`Seeded “${created.title}” with the line from ${book.title}`, "ok");
      } catch (e) {
        app.toast(errText(e), "error");
      }
    },
    [app, state],
  );

  return (
    <div className="rd-screen" data-testid="books-screen">
      <div className="rd-wrap">
        <PageHead
          eyebrow="Input"
          title={<InputSourceTabs fallback="Books" />}
          sub={
            state
              ? `${books.length} ${books.length === 1 ? "book" : "books"} · ${state.highlights.filter((h) => !h.archived).length} highlights kept`
              : "What you read, and the lines worth keeping."
          }
        />

        {error && (
          <p className="rd-note bad" role="alert">
            {error}
          </p>
        )}

        {!state && !error && (
          <div className="rd-skel" aria-hidden="true">
            <div className="rd-skel-card" />
            <div className="rd-skel-row" />
            <div className="rd-skel-row" />
          </div>
        )}

        {state && picks.length > 0 && (
          <section className="rd-resurface" data-testid="rd-resurface" aria-label="Resurface">
            <div className="rd-resurface-head">
              <span className="t-eyebrow">Resurface</span>
              <span className="rd-resurface-sub">
                A line you kept, brought back when it was due — keep it, write from it, or let it go.
              </span>
            </div>
            {picks.map((h) => {
              const book = bookById(state, h.book_id);
              const pageText = pageLabel(h.page);
              return (
                <article className="rd-rcard" key={h.id} data-testid={`rd-rcard-${h.id}`}>
                  <span className="rd-rcard-glyph" aria-hidden="true">
                    ❝
                  </span>
                  <blockquote className="rd-rcard-quote">{h.text}</blockquote>
                  {h.thought && (
                    <p className="rd-rcard-thought">
                      <span className="rd-rcard-thought-tag">your thought</span>
                      {h.thought}
                    </p>
                  )}
                  <div className="rd-rcard-foot">
                    <span className="rd-rcard-src">
                      {book && (
                        <>
                          <b>{book.title}</b>
                          {book.author ? ` · ${book.author}` : ""}
                        </>
                      )}
                      {pageText ? ` · ${pageText}` : ""}
                      <span className="rd-rcard-age"> · {agoLabel(h.created_at, now)}</span>
                    </span>
                    <span className="rd-rcard-actions">
                      <Button
                        variant="primary"
                        size="sm"
                        data-testid={`rd-write-${h.id}`}
                        onClick={() => void writeFrom(h)}
                      >
                        Write from this
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        data-testid={`rd-keep-${h.id}`}
                        onClick={() => void keepInMind(h)}
                      >
                        Keep in mind
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`rd-letgo-${h.id}`}
                        onClick={() => void letGo(h)}
                      >
                        Let it go
                      </Button>
                    </span>
                  </div>
                </article>
              );
            })}
          </section>
        )}

        {state && (
          <div className="rd-grid">
            <section className="rd-books" aria-label="Books">
              <SectionHead
                title="Books"
                count={
                  books.length === 0
                    ? undefined
                    : `${readingCount} reading${finishedCount ? ` · ${finishedCount} finished` : ""}`
                }
              />
              <form
                className="rd-addbook"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addBook();
                }}
              >
                <input
                  className="rd-input rd-addbook-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Title"
                  aria-label="Book title"
                  data-testid="rd-add-title"
                  spellCheck={false}
                />
                <input
                  className="rd-input rd-addbook-author"
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  placeholder="Author"
                  aria-label="Book author"
                  data-testid="rd-add-author"
                  spellCheck={false}
                />
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  data-testid="rd-add-book"
                  disabled={busy || !title.trim()}
                >
                  Add book
                </Button>
              </form>

              {books.length === 0 ? (
                <p className="rd-empty-line">
                  Nothing on the shelf yet. Add the book on your desk — then keep the lines that stop you.
                </p>
              ) : (
                <ul className="rd-booklist">
                  {books.map((b) => {
                    const active = selected?.id === b.id;
                    const finished = b.status === "finished";
                    return (
                      <li key={b.id} className={`rd-book${active ? " on" : ""}${finished ? " done" : ""}`}>
                        <div className="rd-book-main">
                          <button
                            type="button"
                            className="rd-book-open"
                            aria-pressed={active}
                            data-testid={`rd-book-${b.id}`}
                            onClick={() => setSelectedId(b.id)}
                          >
                            <span className="rd-book-title">{b.title}</span>
                            <span className="rd-book-author">{b.author || "Unknown author"}</span>
                          </button>
                          <span className="rd-book-tools">
                            <label className="rd-pages-in" title="Pages read">
                              <span>p.</span>
                              <input
                                key={`${b.id}-${b.pages_read}`}
                                type="number"
                                min={0}
                                defaultValue={b.pages_read}
                                aria-label={`Pages read of ${b.title}`}
                                data-testid={`rd-pages-${b.id}`}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                                }}
                                onBlur={(e) => {
                                  const n = Math.max(0, Math.floor(Number(e.target.value) || 0));
                                  if (n !== b.pages_read) void patchBook(b.id, { pages_read: n });
                                }}
                              />
                            </label>
                            <button
                              type="button"
                              className={`rd-status${finished ? " finished" : ""}`}
                              data-testid={`rd-finish-${b.id}`}
                              aria-label={finished ? `Mark ${b.title} as reading` : `Mark ${b.title} as finished`}
                              onClick={() => void patchBook(b.id, { status: finished ? "reading" : "finished" })}
                            >
                              {finished ? "Finished" : "Reading"}
                            </button>
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="rd-hl-panel" aria-label="Highlights">
              {selected ? (
                <>
                  <SectionHead
                    title="Highlights"
                    count={`${highlights.length} from ${selected.title}`}
                  />
                  <form
                    className="rd-addhl"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void addHighlight();
                    }}
                  >
                    <textarea
                      className="rd-input rd-addhl-quote"
                      rows={2}
                      value={quote}
                      onChange={(e) => setQuote(e.target.value)}
                      placeholder="Type the line you want to keep"
                      aria-label="Highlight quote"
                      data-testid="rd-hl-text"
                      spellCheck={false}
                    />
                    <div className="rd-addhl-row">
                      <input
                        className="rd-input rd-addhl-page"
                        type="number"
                        min={1}
                        value={page}
                        onChange={(e) => setPage(e.target.value)}
                        placeholder="Page"
                        aria-label="Page (optional)"
                        data-testid="rd-hl-page"
                      />
                      <input
                        className="rd-input rd-addhl-thought"
                        value={thought}
                        onChange={(e) => setThought(e.target.value)}
                        placeholder="A line of your own (optional)"
                        aria-label="One-line thought (optional)"
                        data-testid="rd-hl-thought"
                        spellCheck={false}
                      />
                      <Button
                        type="submit"
                        variant="secondary"
                        size="sm"
                        data-testid="rd-hl-add"
                        disabled={busy || !quote.trim()}
                      >
                        Add highlight
                      </Button>
                    </div>
                  </form>

                  {highlights.length === 0 ? (
                    <p className="rd-empty-line">
                      No highlights from this book yet. The next line that stops you goes here.
                    </p>
                  ) : (
                    <ul className="rd-hllist">
                      {highlights.map((h) => (
                        <li key={h.id} className="rd-hl" data-testid={`rd-hl-${h.id}`}>
                          <blockquote className="rd-hl-quote">{h.text}</blockquote>
                          {h.thought && <p className="rd-hl-thought">{h.thought}</p>}
                          <div className="rd-hl-meta">
                            {pageLabel(h.page) && <span className="rd-hl-page">{pageLabel(h.page)}</span>}
                            <span className="rd-hl-age">{agoLabel(h.created_at, now)}</span>
                            <button
                              type="button"
                              className="rd-hl-del"
                              aria-label="Delete highlight"
                              data-testid={`rd-hl-del-${h.id}`}
                              onClick={() => void removeHighlight(h)}
                            >
                              <Icon name="close" size={12} />
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <p className="rd-empty-line">
                  Add a book and its highlights will collect here.
                </p>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
