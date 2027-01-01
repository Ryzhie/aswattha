// Sources & field sheets — the W15 library: shelves of sources, reading state,
// mirror coverage and field-sheet captures. Rendered inside the Library surface
// beside the book library.

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CaptureModal } from "../library/CaptureModal";
import { CoverTile, EmptyState, errorText, fmtAgo, fmtNum, kindMeta, pct, READING_HUE, READING_LABEL, StateChip, useLoader } from "../library/ui";
import { Icon } from "../lib/icons";
import type { CaptureSheet, ReadingState, Source, SourceDetail, SourceKind } from "../lib/types";
import { useApp } from "../state/store";

const KIND_OPTIONS: SourceKind[] = ["book", "essay", "article", "lecture", "paper", "video", "talk", "podcast", "spec", "url", "pdf", "epub", "other"];
const STATES: ReadingState[] = ["unread", "reading", "finished", "abandoned"];

export function SourcesLibrary({ active }: { active: boolean }) {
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

  return (
    <div className="library">
      <header className="lib-head">
        <div>
          <div className="t-eyebrow">
            <Icon name="library" size={13} />
            Library · sources
          </div>
          <h1>What you&apos;re reading</h1>
          <p className="lib-sub">
            Sources live beside your notes. Each one gets a DNA — phrases, fingerprint, clusters, chains — and a mirror that shows which of its
            phrases have already reached your own writing.
          </p>
        </div>
        <div className="lib-actions">
          <button className="pill-ghost" onClick={() => setAddOpen(true)}>
            <Icon name="plus" size={13} />
            Add source
          </button>
          <button className="pill-ink" onClick={() => { setCaptureInitial(null); setCaptureOpen(true); }}>
            <Icon name="capture" size={13} />
            Capture sheet
          </button>
        </div>
      </header>

      <div className="lib-stats">
        <div className="lib-stat">
          <b>{fmtNum(counts?.total ?? 0)}</b>
          <span>sources on the shelves</span>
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
          <span>average mirror coverage</span>
        </div>
      </div>

      {overview.error && (
        <div className="lib-error">
          <Icon name="spark" size={13} />
          {overview.error}
        </div>
      )}

      <div className="lib-body">
        <aside className="lib-shelves" aria-label="Shelves">
          <div className="t-eyebrow">Shelves</div>
          <button className={`shelf-row ${shelf === "all" ? "on" : ""}`} onClick={() => setShelf("all")}>
            <Icon name="layers" size={12} />
            <span>All sources</span>
            <em>{sources.length}</em>
          </button>
          {shelves.map((sh) => (
            <div key={sh.id} className={`shelf-row-wrap ${shelf === sh.id ? "on" : ""}`}>
              <button className={`shelf-row ${shelf === sh.id ? "on" : ""}`} onClick={() => setShelf(sh.id)}>
                <Icon name="folder" size={12} />
                <span>{sh.name}</span>
                <em>{shelfCounts.get(sh.id) ?? 0}</em>
              </button>
              <button className="shelf-del" aria-label={`Remove shelf ${sh.name}`} title="Remove shelf (sources stay)" onClick={() => void removeShelf(sh.id, sh.name)}>
                <Icon name="close" size={9} />
              </button>
            </div>
          ))}
          {newShelf ? (
            <input
              className="shelf-input"
              autoFocus
              placeholder="Shelf name…"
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
            <button className="shelf-add" onClick={() => setNewShelf(true)}>
              <Icon name="plus" size={11} />
              New shelf
            </button>
          )}
          <div className="lib-shelves-note">
            A shelf is a place on the desk, not a folder. Removing it never deletes a source.
          </div>
        </aside>

        <main className="lib-main">
          <div className="lib-filters">
            <div className="lib-search">
              <Icon name="search" size={13} />
              <input type="text" placeholder="Filter by title, author or tag…" value={query} onChange={(e) => setQuery(e.target.value)} />
              {query && (
                <button className="icon-btn sm" onClick={() => setQuery("")} aria-label="Clear filter">
                  <Icon name="close" size={10} />
                </button>
              )}
            </div>
            <div className="chip-row" role="tablist" aria-label="Filter by kind">
              <button className={`chip ${kind === "all" ? "on" : ""}`} onClick={() => setKind("all")}>
                All kinds <b>{sources.length}</b>
              </button>
              {[...kindCounts.entries()].map(([k, c]) => (
                <button key={k} className={`chip ${kind === k ? "on" : ""}`} onClick={() => setKind(k)}>
                  {kindMeta(k).label} <b>{c}</b>
                </button>
              ))}
            </div>
            <div className="chip-row" role="tablist" aria-label="Filter by reading state">
              <button className={`chip subtle ${stateFilter === "all" ? "on" : ""}`} onClick={() => setStateFilter("all")}>
                Any state
              </button>
              {STATES.map((st) => (
                <button key={st} className={`chip subtle ${stateFilter === st ? "on" : ""}`} data-hue={READING_HUE[st]} onClick={() => setStateFilter(st)}>
                  <i className="chip-dot" />
                  {READING_LABEL[st]} <b>{counts?.[st] ?? 0}</b>
                </button>
              ))}
            </div>
          </div>

          {overview.loading && !data ? (
            <div className="lib-loading">Opening the library…</div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon="library"
              title={sources.length === 0 ? "The shelves are empty" : "Nothing matches those filters"}
              hint={sources.length === 0 ? "Add an essay, a paper or a book chapter — paste the text or drop a Markdown, text, HTML or PDF file." : "Clear a filter or add a source to see it here."}
            >
              {sources.length === 0 && (
                <button className="pill-ink" onClick={() => setAddOpen(true)}>
                  <Icon name="plus" size={12} />
                  Add the first source
                </button>
              )}
            </EmptyState>
          ) : (
            <div className="lib-grid">
              {filtered.map((s) => (
                <button key={s.id} className="src-card" onClick={() => openSource(s)} title={`Open ${s.title}`}>
                  <div className="src-card-top">
                    <CoverTile kind={s.kind} title={s.title} />
                    <div className="src-card-head">
                      <div className="src-title">{s.title}</div>
                      <div className="src-byline">
                        {s.author ? s.author : "Unknown author"}
                        {s.year ? ` · ${s.year}` : ""} · {kindMeta(s.kind).label}
                      </div>
                      <div className="src-card-chips">
                        <StateChip state={s.reading_state} />
                        {s.tags.slice(0, 2).map((t) => (
                          <span key={t} className="tag-chip">
                            {t}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="src-progress" title={`Reading progress ${pct(s.progress)}`}>
                    <span className="src-progress-fill" style={{ width: `${Math.round(s.progress * 100)}%` }} />
                  </div>
                  <div className="src-card-foot">
                    <div className="src-mirror" title="Key phrases from this source that already appear in your own streams">
                      <span className={`src-mirror-val ${s.coverage >= 0.5 ? "high" : s.coverage > 0 ? "mid" : ""}`}>{pct(s.coverage)}</span>
                      <span className="src-mirror-label">mirrored</span>
                    </div>
                    <div className="src-meta">
                      {fmtNum(s.words)} words · {s.chunks} sentences · {fmtAgo(s.added_at)}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          <section className="lib-captures">
            <div className="lib-captures-head">
              <div className="t-eyebrow">
                <Icon name="capture" size={12} />
                Field captures
              </div>
              <span className="lib-captures-hint">Paper never writes itself into a note — every capture waits for a verdict.</span>
            </div>
            {capList.length === 0 ? (
              <div className="lib-captures-empty">
                No sheets captured yet. Print a Field Sheet, write on it, and bring it back as a photo or a transcription.
              </div>
            ) : (
              <div className="cap-list">
                {capList.map((c) => {
                  const blocks = c.parsed?.blocks ?? [];
                  return (
                    <div key={c.id} className={`cap-row status-${c.status}`}>
                      <span className={`cap-row-status ${c.status}`}>
                        <i />
                        {c.status === "preview" ? "Preview" : c.status === "committed" ? "Committed" : "Discarded"}
                      </span>
                      <div className="cap-row-main">
                        <div className="cap-row-title">
                          {c.source_ref || c.image_path || "Field sheet"}
                          {c.facsimile && <span className="cap-row-fac">facsimile</span>}
                        </div>
                        <div className="cap-row-meta">
                          {blocks.length} notes
                          {c.status === "committed" && c.blocks_added ? ` · ${c.blocks_added} written` : ""} · {Math.round(c.confidence)}% confidence ·{" "}
                          {fmtAgo(c.created_at)}
                        </div>
                      </div>
                      {c.status === "preview" && (
                        <button
                          className="pill-ghost sm"
                          onClick={() => {
                            setCaptureInitial(c);
                            setCaptureOpen(true);
                          }}
                        >
                          Review
                          <Icon name="arrowRight" size={11} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </main>
      </div>

      {addOpen && (
        <AddSourceModal
          shelves={shelves}
          defaultShelf={shelf !== "all" ? shelf : null}
          onClose={() => setAddOpen(false)}
          onCreated={(detail) => {
            setAddOpen(false);
            overview.reload();
            app.toast(`Added “${detail.source.title}” — DNA computed`, "ok");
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
            <Icon name="close" size={14} />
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
              placeholder="Paste the essay, chapter, lecture transcript or paper text. Paragraphs become notes; headings become sections."
            />
          </label>
        ) : (
          <div className="cap-drop add-drop" onClick={() => fileRef.current?.click()}>
            <span className="cap-drop-icon">
              <Icon name="upload" size={18} />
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
            <Icon name="spark" size={11} />
            DNA is computed on import: phrases, fingerprint, clusters, reasoning chains.
          </span>
          <div className="add-foot-actions">
            <button className="pill-ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="pill-ink" onClick={() => void submit()} disabled={busy}>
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
