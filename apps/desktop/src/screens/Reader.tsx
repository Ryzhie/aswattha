import { useEffect, useMemo, useRef, useState } from "react";
import { locatorLabel, openQuoteRef } from "../editor/QuoteThought";
import { STATE_COLOR, STATE_LABEL, noteState, timeAgo } from "../lib/format";
import { stripMarkdown } from "../lib/markdown";
import type { SourceRef } from "../lib/types";
import { MarkdownView } from "../zettel/MarkdownView";
import {
  MAX_CHAPTERS,
  clearPlaces,
  computeWays,
  loadPlaces,
  resolveNote,
  savePlace,
  type ChapterRole,
  type ReaderPlace,
  type WayThrough,
} from "../zettel/ways";
import { buildTrail, followNote, jumpTrail as jumpTrailTo, popFollow, type TrailEntry } from "../zettel/readTrail";
import { useAllReads } from "../zettel/useReads";
import { useApp } from "../state/store";
import { PageHead } from "../ui";
import "../styles/zettel.css";

const ROLE_CLASS: Record<ChapterRole, string> = {
  Thesis: "role-thesis",
  Support: "role-support",
  Counterpoint: "role-counterpoint",
  Synthesis: "role-synthesis",
  Context: "role-context",
};

interface LinkItem {
  id: string;
  title: string;
}

/** The connections around the note being read, and where a quote came from. */
function ReadLinks({
  out,
  inn,
  refs,
  sourceTitles,
  onFollow,
  onSource,
}: {
  out: LinkItem[];
  inn: LinkItem[];
  refs: SourceRef[];
  sourceTitles: Record<string, string>;
  onFollow: (id: string) => void;
  onSource: (ref: SourceRef, title?: string | null) => void;
}) {
  if (out.length === 0 && inn.length === 0 && refs.length === 0) return null;
  return (
    <div className="zt-read-links" data-testid="read-links">
      {out.length > 0 && (
        <div className="zt-read-links-row">
          <span className="zt-read-links-label">Links out</span>
          <div className="zt-read-links-chips">
            {out.map((o) => (
              <button
                key={o.id}
                type="button"
                className="zt-link-chip"
                data-testid="read-link-out"
                data-target={o.id}
                title={`Read “${o.title}”`}
                onClick={() => onFollow(o.id)}
              >
                {o.title}
              </button>
            ))}
          </div>
        </div>
      )}
      {inn.length > 0 && (
        <div className="zt-read-links-row">
          <span className="zt-read-links-label">Links in</span>
          <div className="zt-read-links-chips">
            {inn.map((o) => (
              <button
                key={o.id}
                type="button"
                className="zt-link-chip"
                data-testid="read-link-in"
                data-target={o.id}
                title={`Read “${o.title}”`}
                onClick={() => onFollow(o.id)}
              >
                {o.title}
              </button>
            ))}
          </div>
        </div>
      )}
      {refs.length > 0 && (
        <div className="zt-read-links-row">
          <span className="zt-read-links-label">Source</span>
          <div className="zt-read-links-chips">
            {refs.map((r, i) => {
              const title = r.book_id != null ? null : sourceTitles[r.source_id] ?? null;
              return (
                <button
                  key={`${r.source_id}-${i}`}
                  type="button"
                  className="zt-link-chip zt-link-chip-src"
                  data-testid="read-source-chip"
                  data-locator={locatorLabel(r)}
                  title="Open the source at this passage"
                  onClick={() => onSource(r, title)}
                >
                  {title && <span className="zt-link-chip-src-name">{title}</span>}
                  <span className="zt-link-chip-loc">{locatorLabel(r)}</span>
                  <span aria-hidden>↗</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function Reader({ noteId: seedNoteId }: { noteId?: string } = {}) {
  const app = useApp();
  const { notes, graph } = app;
  const { reads } = useAllReads(notes);
  const [seedId, setSeedId] = useState(seedNoteId ?? "");
  const [wayId, setWayId] = useState<WayThrough["id"] | null>(null);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [followed, setFollowed] = useState<string[]>([]);
  const [places, setPlaces] = useState<ReaderPlace[]>(() => loadPlaces());
  const [sourceTitles, setSourceTitles] = useState<Record<string, string>>({});
  const pendingTitles = useRef<Set<string>>(new Set());
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!seedNoteId) return;
    setSeedId(seedNoteId);
    setWayId(null);
    setChapterIndex(0);
    setFollowed([]);
  }, [seedNoteId]);

  const seed = notes.find((n) => n.id === seedId) ?? null;
  const seedRead = seed ? reads.get(seed.id) : undefined;
  const ways = useMemo(
    () => (seed ? computeWays(seed.id, notes, graph, reads) : []),
    [seed, notes, graph, reads],
  );
  const way = wayId ? ways.find((w) => w.id === wayId) ?? null : null;
  const idx = way ? Math.max(0, Math.min(chapterIndex, way.chapters.length - 1)) : 0;
  const chapter = way ? way.chapters[idx] : null;
  const peekId = followed.length ? followed[followed.length - 1] : null;
  const currentId = peekId ?? chapter?.noteId ?? null;
  const currentNote = currentId ? notes.find((n) => n.id === currentId) ?? null : null;
  const currentRead = currentId ? reads.get(currentId) : undefined;

  useEffect(() => {
    if (!way || !seed) return;
    const ch = way.chapters[idx];
    if (!ch) return;
    const place: ReaderPlace = {
      seedId: seed.id,
      seedTitle: seed.title,
      wayId: way.id,
      wayName: way.name,
      chapterIndex: idx,
      chapterTitle: ch.title,
      chapterCount: way.chapters.length,
      at: Date.now(),
    };
    const next = savePlace(place);
    setPlaces(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.id, way?.id, idx]);

  // A new note being read starts at its top.
  useEffect(() => {
    rootRef.current?.scrollTo({ top: 0 });
  }, [currentId]);

  // Source titles for the locator chips on the note being read.
  const currentRefs = useMemo(() => {
    const out: SourceRef[] = [];
    const seen = new Set<string>();
    for (const b of currentRead?.note.blocks ?? []) {
      for (const r of b.source_refs ?? []) {
        const key = `${r.book_id ?? ""}:${r.source_id}:${r.page ?? ""}:${r.start_ms ?? ""}:${r.label ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(r);
      }
    }
    return out;
  }, [currentRead]);

  useEffect(() => {
    const missing = [...new Set(currentRefs.map((r) => r.source_id).filter((id) => id && !(id in sourceTitles) && !pendingTitles.current.has(id)))];
    if (!missing.length) return;
    for (const id of missing) pendingTitles.current.add(id);
    void Promise.all(
      missing.map((id) =>
        app.backend
          .sourceGet(id)
          .then((d) => [id, d.source.title] as const)
          .catch(() => [id, ""] as const),
      ),
    ).then((pairs) => {
      setSourceTitles((prev) => {
        const next = { ...prev };
        for (const [id, title] of pairs) next[id] = title;
        return next;
      });
    });
  }, [app.backend, currentRefs, sourceTitles]);

  const linkOut = useMemo<LinkItem[]>(() => {
    if (!currentRead) return [];
    const out: LinkItem[] = [];
    const seen = new Set<string>();
    for (const l of currentRead.links) {
      const n = (l.to_id ? notes.find((x) => x.id === l.to_id) : null) ?? resolveNote(l.target, notes);
      if (!n || n.id === currentId || seen.has(n.id)) continue;
      seen.add(n.id);
      out.push({ id: n.id, title: n.title });
    }
    return out;
  }, [currentRead, notes, currentId]);

  const linkIn = useMemo<LinkItem[]>(() => {
    if (!currentRead) return [];
    const out: LinkItem[] = [];
    const seen = new Set<string>();
    for (const b of currentRead.backlinks) {
      if (!b.from_id || b.from_id === currentId || seen.has(b.from_id)) continue;
      seen.add(b.from_id);
      out.push({ id: b.from_id, title: b.from_title });
    }
    return out;
  }, [currentRead, currentId]);

  const trail = useMemo<TrailEntry[]>(() => buildTrail(way, idx, followed, notes), [way, idx, followed, notes]);

  const exitReading = () => {
    if (seedNoteId) app.setNoteMode(seedNoteId, "stream");
    else if (seed) app.setNoteMode(seed.id, "stream");
  };

  const goChapter = (i: number) => {
    setFollowed([]);
    setChapterIndex(i);
  };

  const follow = (id: string) => {
    if (!notes.some((n) => n.id === id)) {
      app.toast("That note is no longer in the vault");
      return;
    }
    setFollowed((prev) => followNote(prev, id, currentId));
  };

  const followWiki = (target: string) => {
    const note = resolveNote(target, notes);
    if (!note) {
      const title = target.split("#")[0].trim();
      app.toast(title ? `“${title}” is not in the vault yet` : "That link has no note yet");
      return;
    }
    follow(note.id);
  };

  const openUrl = (url: string) => {
    try {
      window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      app.toast(url, "info");
    }
  };

  const jumpTrail = (i: number) => {
    const next = jumpTrailTo(trail, i, way, idx, followed);
    setChapterIndex(next.chapterIndex);
    setFollowed(next.followed);
  };

  const backOne = () => setFollowed(popFollow(followed));

  if (!seed) {
    return (
      <div className="zt-screen reader">
        <PageHead
          eyebrow="Reader"
          title="Read over notes"
          sub={`Read any stream as a book. Five ways through, up to ${MAX_CHAPTERS} chapters, each with a role. Reading is read-only — it never writes into your notes.`}
        />

        {places.length > 0 && (
          <section className="zt-section">
            <div className="zt-section-head">
              <div className="zt-section-title">Resume</div>
              <button
                className="zt-text-btn"
                onClick={() => {
                  clearPlaces();
                  setPlaces([]);
                }}
              >
                Clear places
              </button>
            </div>
            <div className="zt-resume-list">
              {places.slice(0, 8).map((p) => (
                <button
                  key={`${p.seedId}:${p.wayId}`}
                  className="zt-resume-item"
                  onClick={() => {
                    if (!notes.some((n) => n.id === p.seedId)) {
                      app.toast(`“${p.seedTitle}” is no longer in the vault`);
                      return;
                    }
                    setSeedId(p.seedId);
                    setWayId(p.wayId);
                    setChapterIndex(p.chapterIndex);
                  }}
                >
                  <div className="zt-resume-main">
                    <b>{p.seedTitle}</b>
                    <span>
                      {p.wayName} · chapter {p.chapterIndex + 1} of {p.chapterCount} — {p.chapterTitle}
                    </span>
                  </div>
                  <em>{timeAgo(p.at)}</em>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="zt-section">
          <div className="zt-section-title">Read from here</div>
          <div className="zt-pick-row">
            <select value={seedId} onChange={(e) => setSeedId(e.target.value)} aria-label="Choose a stream to read">
              <option value="">Choose a stream…</option>
              {notes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
          </div>
          <p className="zt-form-hint">
            Pick a stream and its five ways through open straight away: Around this stream · Argument (typed supports and contradicts) ·
            Story of an idea (working dates) · Essentials (hubs) · Region (its graph region).
          </p>
        </section>
      </div>
    );
  }

  if (!way || !chapter) {
    return (
      <div className="zt-screen reader zt-reader-active">
        <div className="zt-reader-top">
          <button
            className="zt-back"
            onClick={() => {
              setSeedId("");
              setWayId(null);
              setChapterIndex(0);
            }}
          >
            ← All streams
          </button>
          <span className="zt-draft-state">Reading is read-only · resume kept locally</span>
          <button className="ui-btn ui-btn-secondary" onClick={exitReading}>
            Exit reading
          </button>
        </div>

        <div className="zt-reader-seed">
          <div className="zt-reader-seed-meta">
            <span className="state-chip" data-s={noteState(seed) === "evergreen" ? "accent" : noteState(seed) === "permanent" ? "green" : noteState(seed) === "developing" ? "violet" : noteState(seed) === "literature" ? "sky" : "amber"}>
              <i />
              <span>{STATE_LABEL[noteState(seed)]}</span>
            </span>
            <span className="zt-preview-path">{seed.path.replace(/^notes\//, "")}</span>
          </div>
          <h1 className="zt-h1">{seed.title}</h1>
          <p className="zt-reader-excerpt">
            {(() => {
              const excerpt = stripMarkdown(seedRead?.markdown ?? "");
              return excerpt.length > 280 ? `${excerpt.slice(0, 280).trimEnd()}…` : excerpt;
            })()}
          </p>
        </div>

        <section className="zt-section">
          <div className="zt-section-title">Five ways through</div>
          <div className="zt-ways-grid">
            {ways.map((w) => (
              <button
                key={w.id}
                className="zt-way-card"
                onClick={() => {
                  setWayId(w.id);
                  setChapterIndex(0);
                  setFollowed([]);
                }}
              >
                <div className="zt-way-top">
                  <b>{w.name}</b>
                  <span className="zt-way-shape">{w.shape}</span>
                </div>
                <p>{w.blurb}</p>
                <div className="zt-way-roles">
                  {w.chapters.slice(0, 6).map((c) => (
                    <span key={c.noteId} className={`zt-role-dot ${ROLE_CLASS[c.role]}`} title={`${c.role}: ${c.title}`}>
                      {c.role[0]}
                    </span>
                  ))}
                  {w.chapters.length > 6 && <em>+{w.chapters.length - 6}</em>}
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>
    );
  }

  const chapterNote = notes.find((n) => n.id === chapter.noteId);
  const activeNote = peekId ? currentNote : chapterNote;
  const activeState = activeNote ? noteState(activeNote) : "permanent";
  const body = currentRead?.markdown ?? "";
  const peekFrom = peekId && followed.length > 1 ? notes.find((n) => n.id === followed[followed.length - 2]) : null;
  const parentTitle = peekId
    ? (peekFrom?.title ?? chapter.title)
    : null;
  const finished = !peekId && idx >= way.chapters.length - 1;
  const compactTrail = trail.length > 5;
  const shownTrail = compactTrail ? trail.slice(trail.length - 5) : trail;
  const trailOffset = trail.length - shownTrail.length;

  return (
    <div className="zt-screen reader zt-reader-active" ref={rootRef}>
      <div className="zt-reader-top">
        {peekId ? (
          <button className="zt-back" data-testid="read-back" onClick={backOne}>
            ← {parentTitle}
          </button>
        ) : (
          <button
            className="zt-back"
            onClick={() => {
              setWayId(null);
              setChapterIndex(0);
              setFollowed([]);
            }}
          >
            ← {seed.title} · ways through
          </button>
        )}
        <div className="zt-reader-way">
          {peekId ? (
            <>
              <b>{activeNote?.title ?? "Linked note"}</b>
              <span>following links · Read mode</span>
            </>
          ) : (
            <>
              <b>{way.name}</b>
              <span>
                Chapter {idx + 1} of {way.chapters.length}
              </span>
            </>
          )}
        </div>
        <button className="ui-btn ui-btn-secondary" onClick={exitReading}>
          Exit reading
        </button>
      </div>

      {trail.length > 1 && (
        <nav className="zt-trail" aria-label="Reading trail" data-testid="read-trail">
          {compactTrail && <span className="zt-trail-gap" aria-hidden>…</span>}
          {shownTrail.map((entry, i) => {
            const at = trailOffset + i;
            const last = at === trail.length - 1;
            return (
              <span key={`${entry.id}-${at}`} className="zt-trail-part">
                {i > 0 && <span className="zt-trail-sep" aria-hidden>›</span>}
                {last ? (
                  <span className="zt-trail-current" aria-current="page">
                    {entry.title}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="zt-trail-crumb"
                    data-testid="read-trail-crumb"
                    title={`Back to “${entry.title}”`}
                    onClick={() => jumpTrail(at)}
                  >
                    {entry.title}
                  </button>
                )}
              </span>
            );
          })}
        </nav>
      )}

      {!peekId && (
        <div className="zt-chapter-dots" role="tablist" aria-label="Chapters">
          {way.chapters.map((c, i) => (
            <button
              key={`${c.noteId}-${i}`}
              role="tab"
              aria-selected={i === idx}
              className={`zt-chapter-dot ${i === idx ? "on" : ""} ${ROLE_CLASS[c.role]}`}
              onClick={() => goChapter(i)}
              title={`${c.role}: ${c.title}`}
            >
              <i />
              <span>{c.role}</span>
            </button>
          ))}
        </div>
      )}

      <article className="zt-chapter" data-testid={peekId ? "read-peek" : "read-chapter"} data-note-id={currentId ?? undefined}>
        <div className="zt-chapter-head">
          {peekId ? (
            <>
              <span className="zt-role-chip">Linked</span>
              <span className="zt-chapter-reason">following a link from {parentTitle}</span>
            </>
          ) : (
            <>
              <span className={`zt-role-chip ${ROLE_CLASS[chapter.role]}`}>{chapter.role}</span>
              <span className="zt-chapter-reason">{chapter.reason}</span>
            </>
          )}
          <span className="zt-chapter-state" style={{ ["--c" as string]: STATE_COLOR[activeState] }}>
            <i />
            {STATE_LABEL[activeState]}
          </span>
          {currentId && (
            <button className="zt-text-btn" onClick={() => app.setNoteMode(currentId, "stream")}>
              Open stream ↗
            </button>
          )}
        </div>
        <h1 className="zt-chapter-title">{activeNote?.title ?? chapter.title}</h1>
        <div className="zt-chapter-body">
          <MarkdownView markdown={body} onWikiLink={followWiki} onUrl={openUrl} />
        </div>
        <ReadLinks
          out={linkOut}
          inn={linkIn}
          refs={currentRefs}
          sourceTitles={sourceTitles}
          onFollow={follow}
          onSource={(ref, title) => openQuoteRef(app, ref, title)}
        />
      </article>

      <div className="zt-reader-foot">
        {peekId ? (
          <>
            <button className="ui-btn ui-btn-secondary" data-testid="read-back-foot" onClick={backOne}>
              ← Back to {parentTitle}
            </button>
            <span className="zt-reader-progress">following links · read-only</span>
            <span />
          </>
        ) : (
          <>
            <button className="ui-btn ui-btn-secondary" disabled={idx === 0} onClick={() => goChapter(idx - 1)}>
              ← Previous
            </button>
            <span className="zt-reader-progress">
              {idx + 1} / {way.chapters.length} · read-only
            </span>
            {finished ? (
              <button
                className="ui-btn ui-btn-primary"
                onClick={() => {
                  setWayId(null);
                  setChapterIndex(0);
                  setFollowed([]);
                }}
              >
                Finish · another way through
              </button>
            ) : (
              <button className="ui-btn ui-btn-primary" onClick={() => goChapter(idx + 1)}>
                Next chapter →
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
