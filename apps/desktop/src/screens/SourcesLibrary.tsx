// Sources & field sheets — the W15 library: shelves of sources, reading state,
// coverage and field-sheet captures. Rebuilt to the coherence prototype; the
// book library sits beside it under the Books mode switch.

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CaptureModal } from "../library/CaptureModal";
import { errorText, fmtNum, kindMeta, pct, READING_LABEL, useLoader } from "../library/ui";
import { Icon } from "../lib/icons";
import type { CaptureSheet, ReadingState, Source, SourceDetail, SourceKind } from "../lib/types";
import { Button, Chip, EmptyState, ErrorState, PageHead, SectionHead, Seg, Skeleton, StateChip, Tag } from "../ui";
import { useApp } from "../state/store";

const KIND_OPTIONS: SourceKind[] = ["book", "essay", "article", "lecture", "paper", "video", "talk", "podcast", "spec", "url", "pdf", "epub", "other"];
const STATES: ReadingState[] = ["unread", "reading", "finished", "abandoned"];

const READ_HUE: Record<ReadingState, "amber" | "sky" | "green" | "dim"> = {
  unread: "amber",
  reading: "sky",
  finished: "green",
  abandoned: "dim",
};

const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

function countWord(n: number): string {
  return n >= 0 && n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : fmtNum(n);
}

export function SourcesLibrary({
  active,
  mode,
  onMode,
}: {
  active: boolean;
  mode: "books" | "sources";
  onMode: (mode: "books" | "sources") => void;
}) {
  const app = useApp();
  const [shelf, setShelf] = useState<string>("all");
  const [kind, setKind] = useState<string>("all");
  const [stateFilter, setStateFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureInitial, setCaptureInitial] = useState<CaptureSheet | null>(null);
  const [newShelf, setNewShelf] = useState(false);
  const [shelfName, setShelfName] = useState("");
  const [capTick, setCapTick] = useState(0);

  const overview = useLoader(() => app.backend.libraryOverview(), [app.vault?.path]);
  const captures = useLoader(() => app.backend.captureList(), [capTick]);
  const wasActive = useRef(false);

  useEffect(() => {
    // Refresh only when the surface is re-entered after a change elsewhere;
    // the first visit is already covered by useLoader's mount effect.
    if (!active) return;
    if (!wasActive.current) {
      wasActive.current = true;
      return;
    }
    overview.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    const handler = () => {
      setCaptureInitial(null);
      setCaptureOpen(true);
    };
    window.addEventListener("aswattha:open-capture", handler);
    return () => window.removeEventListener("aswattha:open-capture", handler);
  }, []);

  const data = overview.data;
  const sources = data?.sources ?? [];
  const shelves = data?.shelves ?? [];
  const counts = data?.counts;

  const shelfCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of sources) {
      if (s.shelf_id) m.set(s.shelf_id, (m.get(s.shelf_id) ?? 0) + 1);
    }
    return m;
  }, [sources]);

  const kindCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of sources) m.set(s.kind, (m.get(s.kind) ?? 0) + 1);
    return m;
  }, [sources]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sources.filter((s) => {
      if (shelf !== "all" && s.shelf_id !== shelf) return false;
      if (kind !== "all" && s.kind !== kind) return false;
      if (stateFilter !== "all" && s.reading_state !== stateFilter) return false;
      if (q) {
        const hay = `${s.title} ${s.author ?? ""} ${s.tags.join(" ")} ${s.kind}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sources, shelf, kind, stateFilter, query]);

  const avgCoverage = sources.length ? sources.reduce((a, s) => a + (s.coverage || 0), 0) / sources.length : 0;

  const createShelf = async () => {
    const name = shelfName.trim();
    if (!name) {
      setNewShelf(false);
      return;
    }
    try {
      await app.backend.shelfCreate(name);
      setShelfName("");
      setNewShelf(false);
      overview.reload();
      app.toast(`Shelf “${name}” added`, "ok");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const removeShelf = async (id: string, name: string) => {
    try {
      await app.backend.shelfDelete(id);
      if (shelf === id) setShelf("all");
      overview.reload();
      app.toast(`Shelf “${name}” removed — its sources stayed in the library`, "info");
    } catch (e) {
      app.toast(errorText(e), "error");
    }
  };

  const openSource = (s: Source) => app.openSource(s.id, s.title);
  const capList = (captures.data ?? []).slice(0, 5);
  const subCopy =
    sources.length === 0
      ? "Sources live beside your notes. Add an essay, a lecture or a book to start."
      : `${countWord(sources.length)} ${sources.length === 1 ? "source" : "sources"}, linked to the notes you write.`;

  const clearFilters = () => {
    setShelf("all");
    setKind("all");
    setStateFilter("all");
    setQuery("");
  };

  return (
    <div className="library">
      <div className="wrap lib-wrap">
        <PageHead
          eyebrow={<span className="t-eyebrow">Library</span>}
          title="What you're reading"
          sub={subCopy}
          actions={
            <>
              <Seg
                ariaLabel="Library view"
                value={mode}
                onChange={onMode}
                options={[
                  { value: "sources", label: "Sources" },
                  { value: "books", label: "Books" },
                ]}
              />
              <Button variant="secondary" size="sm" icon="plus" onClick={() => setAddOpen(true)}>
                Add source
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon="capture"
                onClick={() => {
                  setCaptureInitial(null);
                  setCaptureOpen(true);
                }}
              >
                Capture sheet
              </Button>
            </>
          }
        />

        <div className="lib-stats">
          <div className="lib-stat">
            <b>{fmtNum(counts?.total ?? 0)}</b>
            <span>sources on the shelf</span>
          </div>
          <div className="lib-stat">
            <b>{fmtNum(counts?.reading ?? 0)}</b>
            <span>being read right now</span>
          </div>
          <div className="lib-stat">
            <b>{fmtNum(counts?.finished ?? 0)}</b>
            <span>finished</span>
          </div>
          <div className="lib-stat">
            <b>{pct(avgCoverage)}</b>
            <span>already in your notes</span>
          </div>
        </div>

        {overview.error && (
          <div className="lib-error-wrap">
            <ErrorState
              title="Couldn't open the library"
              body={overview.error}
              actions={
                <Button variant="secondary" size="sm" icon="refresh" onClick={() => overview.reload()}>
                  Try again
                </Button>
              }
            />
          </div>
        )}

        <div className="lib-body">
          <aside className="shelves" aria-label="Shelves">
            <button type="button" className={`shelf-row ${shelf === "all" ? "on" : ""}`} onClick={() => setShelf("all")}>
              <Icon name="layers" size={16} />
              <span className="sl">All sources</span>
              <em>{sources.length}</em>
            </button>
            {shelves.map((sh) => (
              <div key={sh.id} className="shelf-row-wrap">
                <button type="button" className={`shelf-row ${shelf === sh.id ? "on" : ""}`} onClick={() => setShelf(sh.id)}>
                  <Icon name="folder" size={16} />
                  <span className="sl">{sh.name}</span>
                  <em>{shelfCounts.get(sh.id) ?? 0}</em>
                </button>
                <button
                  type="button"
                  className="shelf-del"
                  aria-label={`Remove shelf ${sh.name}`}
                  title="Remove shelf (sources stay)"
                  onClick={() => void removeShelf(sh.id, sh.name)}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
            {newShelf ? (
              <input
                className="shelf-input"
                autoFocus
                placeholder="Shelf name…"
                aria-label="New shelf name"
                value={shelfName}
                onChange={(e) => setShelfName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void createShelf();
                  if (e.key === "Escape") {
                    setNewShelf(false);
                    setShelfName("");
                  }
                }}
                onBlur={() => void createShelf()}
              />
            ) : (
              <button type="button" className="shelf-add" onClick={() => setNewShelf(true)}>
                <Icon name="plus" size={16} />
                New shelf
              </button>
            )}
          </aside>

          <div className="lib-main">
            <div className="lib-filters">
              <div className="lib-search">
                <Icon name="search" size={16} />
                <input
                  type="text"
                  placeholder="Filter by title, author or tag…"
                  aria-label="Filter sources"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button type="button" className="lib-search-clear" onClick={() => setQuery("")} aria-label="Clear filter" title="Clear filter">
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
              <div className="chip-row" role="group" aria-label="Filter by kind">
                <Chip active={kind === "all"} count={sources.length} onClick={() => setKind("all")}>
                  All kinds
                </Chip>
                {[...kindCounts.entries()].map(([k, c]) => (
                  <Chip key={k} active={kind === k} count={c} onClick={() => setKind(k)}>
                    {kindMeta(k).label}
                  </Chip>
                ))}
              </div>
              <div className="chip-row" role="group" aria-label="Filter by reading state">
                <Chip active={stateFilter === "all"} onClick={() => setStateFilter("all")}>
                  Any state
                </Chip>
                {STATES.filter((st) => (counts?.[st] ?? 0) > 0).map((st) => (
                  <Chip
                    key={st}
                    active={stateFilter === st}
                    count={counts?.[st] ?? 0}
                    dot={st === "unread" ? "var(--faint)" : st === "reading" ? "var(--sky)" : st === "finished" ? "var(--green)" : "var(--dim)"}
                    onClick={() => setStateFilter(st)}
                  >
                    {READING_LABEL[st]}
                  </Chip>
                ))}
              </div>
            </div>

            {overview.loading && !data ? (
              <div className="src-grid" aria-hidden="true">
                {Array.from({ length: 6 }, (_, i) => (
                  <div className="src-card src-card-sk" key={i}>
                    <div className="src-top">
                      <Skeleton w={40} h={40} r="md" />
                      <div className="src-info">
                        <Skeleton w="80%" h={16} />
                        <div className="sk-gap" />
                        <Skeleton w="56%" h={12} />
                      </div>
                    </div>
                    <div className="sk-gap-lg" />
                    <Skeleton w="100%" h={5} r="sm" />
                    <div className="sk-gap" />
                    <Skeleton w="46%" h={12} />
                  </div>
                ))}
              </div>
            ) : filtered.length === 0 ? (
              <EmptyState
                icon="library"
                title={sources.length === 0 ? "Nothing on the shelf yet" : "No matches in your library."}
                line={
                  sources.length === 0
                    ? "Add a PDF, an EPUB or a page — it stays on this computer."
                    : "Clear a filter or search for something else."
                }
                action={
                  sources.length === 0 ? (
                    <Button variant="primary" size="sm" icon="plus" onClick={() => setAddOpen(true)}>
                      Add a source
                    </Button>
                  ) : (
                    <Button variant="secondary" size="sm" icon="close" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  )
                }
              />
            ) : (
              <div className="src-grid">
                {filtered.map((s) => {
                  const meta = kindMeta(s.kind);
                  const readPct = Math.round(s.progress * 100);
                  return (
                    <button key={s.id} type="button" className="src-card" onClick={() => openSource(s)} title={`Open ${s.title}`}>
                      <div className="src-top">
                        <span className="src-kind" data-k={s.kind}>
                          <Icon name={meta.icon} size={20} />
                        </span>
                        <div className="src-info">
                          <div className="src-title" title={s.title}>{s.title}</div>
                          <div className="src-byline">
                            {meta.label} · {s.author ? s.author : "Unknown author"}
                            {s.year ? ` · ${s.year}` : ""}
                          </div>
                          <div className="src-chips">
                            <StateChip hue={READ_HUE[s.reading_state]}>{READING_LABEL[s.reading_state]}</StateChip>
                            {s.tags.slice(0, 1).map((t) => (
                              <Tag key={t}>{t}</Tag>
                            ))}
                          </div>
                        </div>
                      </div>
                      <div className="src-progress" title={`Reading progress ${readPct}%`}>
                        <div className="track">
                          <div className="fill" style={{ width: `${readPct}%` }} />
                        </div>
                        <span className="pct">{readPct}% read</span>
                      </div>
                      <div className="src-foot">
                        <span className={`src-mirror${s.coverage >= 0.5 ? " mid" : ""}`} title="Key phrases from this source that already appear in your notes">
                          <i />
                          {pct(s.coverage)} <em>in your notes</em>
                        </span>
                        <span className="src-open">
                          Open
                          <Icon name="arrowRight" size={12} />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <section className="captures">
              <SectionHead
                title="Field captures"
                action={
                  <Button
                    variant="secondary"
                    size="sm"
                    icon="plus"
                    onClick={() => {
                      setCaptureInitial(null);
                      setCaptureOpen(true);
                    }}
                  >
                    New capture
                  </Button>
                }
              />
              {captures.loading && !captures.data ? (
                <div className="capture-row capture-row-sk">
                  <Skeleton w={40} h={40} r="md" />
                  <div className="pick-sk-lines">
                    <Skeleton w="52%" h={16} />
                    <Skeleton w="34%" h={12} />
                  </div>
                </div>
              ) : capList.length === 0 ? (
                <EmptyState
                  icon="capture"
                  title="No field captures yet"
                  line="Print a Field Sheet, write on it, and bring it back as a photo or a transcription."
                />
              ) : (
                <div className="cap-list">
                  {capList.map((c) => {
                    const blocks = c.parsed?.blocks ?? [];
                    const title =
                      c.parsed?.blocks?.[0]?.text?.trim().slice(0, 90) ||
                      c.source_ref ||
                      c.image_path ||
                      "Field sheet";
                    const sub =
                      c.status === "preview"
                        ? "Waiting for your verdict"
                        : c.status === "committed"
                          ? `Committed · ${blocks.length} ${blocks.length === 1 ? "block" : "blocks"}${c.blocks_added ? ` · ${c.blocks_added} written` : ""}`
                          : "Discarded";
                    return (
                      <div key={c.id} className="capture-row">
                        <span className="pick-tile capture-tile">
                          <Icon name="quote" size={20} />
                        </span>
                        <div className="capture-body">
                          <div className="ct">{title}</div>
                          <div className="cs">{sub}</div>
                        </div>
                        {c.status === "preview" && (
                          <Button
                            variant="secondary"
                            size="sm"
                            iconRight="arrowRight"
                            onClick={() => {
                              setCaptureInitial(c);
                              setCaptureOpen(true);
                            }}
                          >
                            Review
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>

      {addOpen && (
        <AddSourceModal
          shelves={shelves}
          defaultShelf={shelf !== "all" ? shelf : null}
          onClose={() => setAddOpen(false)}
          onCreated={(detail) => {
            setAddOpen(false);
            overview.reload();
            app.toast(`Added “${detail.source.title}” — indexed for reading`, "ok");
            app.openSource(detail.source.id, detail.source.title);
          }}
        />
      )}
      <CaptureModal
        open={captureOpen}
        initial={captureInitial}
        onClose={() => setCaptureOpen(false)}
        onChanged={() => {
          setCapTick((t) => t + 1);
          overview.reload();
        }}
      />
    </div>
  );
}

// ----- add source modal -----------------------------------------------------

function AddSourceModal({
  shelves,
  defaultShelf,
  onClose,
  onCreated,
}: {
  shelves: { id: string; name: string }[];
  defaultShelf: string | null;
  onClose: () => void;
  onCreated: (detail: SourceDetail) => void;
}) {
  const app = useApp();
  const [tab, setTab] = useState<"paste" | "file">("paste");
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [kind, setKind] = useState<SourceKind>("essay");
  const [year, setYear] = useState("");
  const [url, setUrl] = useState("");
  const [shelfId, setShelfId] = useState<string>(defaultShelf ?? "");
  const [tags, setTags] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const tagList = () =>
    tags
      .split(/[,\n]/)
      .map((t) => t.trim())
      .filter(Boolean);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const yearNum = year.trim() ? Number(year.trim()) : null;
      const shared = {
        title: title.trim() || null,
        author: author.trim() || null,
        kind,
        year: yearNum && Number.isFinite(yearNum) ? Math.round(yearNum) : null,
        url: url.trim() || null,
        shelf_id: shelfId || null,
        tags: tagList(),
      };
      let detail: SourceDetail;
      if (tab === "paste") {
        if (!title.trim()) throw new Error("Give the source a title.");
        if (!text.trim()) throw new Error("Paste some text to read.");
        detail = await app.backend.sourceCreate({
          title: title.trim(),
          author: shared.author,
          kind,
          year: shared.year,
          url: shared.url,
          text,
          shelf_id: shared.shelf_id,
          tags: shared.tags,
          reading_state: "unread",
        });
      } else {
        if (!file) throw new Error("Choose a file to import.");
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result ?? ""));
          reader.onerror = () => reject(new Error("Could not read that file."));
          reader.readAsDataURL(file);
        });
        detail = await app.backend.sourceImportFile({
          filename: file.name,
          data_base64: data,
          title: shared.title,
          author: shared.author,
          kind,
          year: shared.year,
          url: shared.url,
          shelf_id: shared.shelf_id,
          tags: shared.tags,
        });
      }
      onCreated(detail);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="scrim show"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="add-source" role="dialog" aria-label="Add a source">
        <header className="add-head">
          <div>
            <div className="t-eyebrow">
              <Icon name="library" size={12} />
              New source
            </div>
            <h2>Bring something onto the shelf</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="seg add-tabs" role="tablist">
          <button className={tab === "paste" ? "on" : ""} onClick={() => setTab("paste")}>
            Paste text
          </button>
          <button className={tab === "file" ? "on" : ""} onClick={() => setTab("file")}>
            Import file
          </button>
        </div>

        <div className="add-grid">
          <label className="cap-field">
            <span>Title</span>
            <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. On specifications that survive" />
          </label>
          <label className="cap-field">
            <span>Author</span>
            <input type="text" value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Optional" />
          </label>
          <label className="cap-field">
            <span>Kind</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as SourceKind)}>
              {KIND_OPTIONS.map((k) => (
                <option key={k} value={k}>
                  {kindMeta(k).label}
                </option>
              ))}
            </select>
          </label>
          <label className="cap-field">
            <span>Year</span>
            <input type="text" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} placeholder="Optional" />
          </label>
          <label className="cap-field">
            <span>Shelf</span>
            <select value={shelfId} onChange={(e) => setShelfId(e.target.value)}>
              <option value="">No shelf</option>
              {shelves.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="cap-field">
            <span>Tags</span>
            <input type="text" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="comma, separated" />
          </label>
          <label className="cap-field span-2">
            <span>URL</span>
            <input type="text" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Optional link" />
          </label>
        </div>

        {tab === "paste" ? (
          <label className="cap-field">
            <span>Text</span>
            <textarea
              className="add-text"
              rows={8}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Paste the essay, chapter, lecture transcript or paper text. Paragraphs become blocks; headings become sections."
            />
          </label>
        ) : (
          <div className="cap-drop add-drop" onClick={() => fileRef.current?.click()}>
            <span className="cap-drop-icon">
              <Icon name="upload" size={20} />
            </span>
            <div className="cap-drop-title">{file ? file.name : "Choose a file"}</div>
            <div className="cap-drop-hint">Markdown, text, HTML or PDF. PDF extraction uses pdftotext locally in the desktop app.</div>
            <input
              ref={fileRef}
              type="file"
              className="sr-only"
              accept=".md,.markdown,.txt,.html,.htm,.pdf,.epub"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {file && <div className="add-file-meta">{(file.size / 1024).toFixed(1)} KB</div>}
          </div>
        )}

        {error && <div className="cap-error">{error}</div>}

        <footer className="add-foot">
          <span className="add-hint">
            <Icon name="spark" size={12} />
            Phrases, key passages and links are indexed on import.
          </span>
          <div className="add-foot-actions">
            <button className="ui-btn ui-btn-secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="ui-btn ui-btn-primary" onClick={() => void submit()} disabled={busy}>
              {busy ? "Reading…" : "Add to library"}
              <Icon name="arrowRight" size={12} />
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
