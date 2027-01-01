import { useEffect, useMemo, useState } from "react";
import { STATE_COLOR, STATE_LABEL, noteState, timeAgo } from "../lib/format";
import { MarkdownView } from "../zettel/MarkdownView";
import {
  MAX_CHAPTERS,
  clearPlaces,
  computeWays,
  loadPlaces,
  savePlace,
  type ChapterRole,
  type ReaderPlace,
  type WayThrough,
} from "../zettel/ways";
import { useAllReads } from "../zettel/useReads";
import { useApp } from "../state/store";

const ROLE_CLASS: Record<ChapterRole, string> = {
  Thesis: "role-thesis",
  Support: "role-support",
  Counterpoint: "role-counterpoint",
  Synthesis: "role-synthesis",
  Context: "role-context",
};

export function Reader({ noteId: seedNoteId }: { noteId?: string } = {}) {
  const app = useApp();
  const { notes, graph } = app;
  const { reads } = useAllReads(notes);
  const [seedId, setSeedId] = useState(seedNoteId ?? "");
  const [wayId, setWayId] = useState<WayThrough["id"] | null>(null);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [places, setPlaces] = useState<ReaderPlace[]>(() => loadPlaces());

  useEffect(() => {
    if (!seedNoteId) return;
    setSeedId(seedNoteId);
    setWayId(null);
    setChapterIndex(0);
  }, [seedNoteId]);

  const seed = notes.find((n) => n.id === seedId) ?? null;
  const seedRead = seed ? reads.get(seed.id) : undefined;
  const ways = useMemo(
    () => (seed ? computeWays(seed.id, notes, graph, reads) : []),
    [seed, notes, graph, reads],
  );
  const way = wayId ? ways.find((w) => w.id === wayId) ?? null : null;

  useEffect(() => {
    if (!way || !seed) return;
    const idx = Math.max(0, Math.min(chapterIndex, way.chapters.length - 1));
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
  }, [seed?.id, way?.id, chapterIndex]);

  const exitReading = () => {
    if (seedNoteId) app.setNoteMode(seedNoteId, "stream");
    else if (seed) app.setNoteMode(seed.id, "stream");
  };

  if (!seed) {
    return (
      <div className="zt-screen reader">
        <div className="zt-eyebrow zt-eyebrow-sky">
          <i />
          READER
        </div>
        <h1 className="zt-h1">Read over notes</h1>
        <p className="zt-sub">
          Read any stream as a book. Five ways through, up to {MAX_CHAPTERS} chapters, each with a role. Reading is read-only — it never
          writes into your notes.
        </p>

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

  if (!way) {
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
          <button className="pill-ghost" onClick={exitReading}>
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
            {(seedRead?.markdown ?? "").replace(/\s+/g, " ").trim().slice(0, 280)}
            {(seedRead?.markdown ?? "").length > 280 ? "…" : ""}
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

  const idx = Math.max(0, Math.min(chapterIndex, way.chapters.length - 1));
  const chapter = way.chapters[idx];
  const chapterRead = reads.get(chapter.noteId);
  const chapterNote = notes.find((n) => n.id === chapter.noteId);
  const chapterBody = chapterRead?.markdown ?? "";
  const chapterState = chapterNote ? noteState(chapterNote) : "permanent";
  const finished = idx >= way.chapters.length - 1;

  return (
    <div className="zt-screen reader zt-reader-active">
      <div className="zt-reader-top">
        <button
          className="zt-back"
          onClick={() => {
            setWayId(null);
            setChapterIndex(0);
          }}
        >
          ← {seed.title} · ways through
        </button>
        <div className="zt-reader-way">
          <b>{way.name}</b>
          <span>
            Chapter {idx + 1} of {way.chapters.length}
          </span>
        </div>
        <button className="pill-ghost" onClick={exitReading}>
          Exit reading
        </button>
      </div>

      <div className="zt-chapter-dots" role="tablist" aria-label="Chapters">
        {way.chapters.map((c, i) => (
          <button
            key={`${c.noteId}-${i}`}
            role="tab"
            aria-selected={i === idx}
            className={`zt-chapter-dot ${i === idx ? "on" : ""} ${ROLE_CLASS[c.role]}`}
            onClick={() => setChapterIndex(i)}
            title={`${c.role}: ${c.title}`}
          >
            <i />
            <span>{c.role}</span>
          </button>
        ))}
      </div>

      <article className="zt-chapter">
        <div className="zt-chapter-head">
          <span className={`zt-role-chip ${ROLE_CLASS[chapter.role]}`}>{chapter.role}</span>
          <span className="zt-chapter-reason">{chapter.reason}</span>
          <span className="zt-chapter-state" style={{ ["--c" as string]: STATE_COLOR[chapterState] }}>
            <i />
            {STATE_LABEL[chapterState]}
          </span>
          {chapterNote && (
            <button className="zt-text-btn" onClick={() => app.setNoteMode(chapterNote.id, "stream")}>
              Open stream ↗
            </button>
          )}
        </div>
        <h1 className="zt-chapter-title">{chapter.title}</h1>
        <div className="zt-chapter-body">
          <MarkdownView markdown={chapterBody} />
        </div>
      </article>

      <div className="zt-reader-foot">
        <button className="pill-ghost" disabled={idx === 0} onClick={() => setChapterIndex(idx - 1)}>
          ← Previous
        </button>
        <span className="zt-reader-progress">
          {idx + 1} / {way.chapters.length} · read-only
        </span>
        {finished ? (
          <button
            className="pill-ink"
            onClick={() => {
              setWayId(null);
              setChapterIndex(0);
            }}
          >
            Finish · another way through
          </button>
        ) : (
          <button className="pill-ink" onClick={() => setChapterIndex(idx + 1)}>
            Next chapter →
          </button>
        )}
      </div>
    </div>
  );
}
