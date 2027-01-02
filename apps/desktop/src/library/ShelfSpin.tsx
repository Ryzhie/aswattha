// Shelf Spin — a bookshelf photo read into spine lines, matched to the library
// and the built-in catalogue, saved as books (`source = "shelf"`), spun on a
// quiet wheel, and answered in five minutes. Saving writes a note in the stream
// that cites the book (a quote block with the passage and the writing as its
// synthesis, the book as its source).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import type { BookHighlight, ShelfLine, ShelfMatch } from "../lib/types";
import { useApp } from "../state/store";
import { Button } from "../ui";
import { svgDataUrl } from "./coverArt";
import {
  buildPrompt,
  cleanLine,
  FIVE_MINUTES,
  formatClock,
  hashSeed,
  landingRotation,
  seededIndex,
  spineLabel,
  wedgeAngle,
  type SpinPrompt,
} from "./shelfLogic";
import "../styles/shelf.css";

interface SpinBook {
  id: number | null;
  title: string;
  author: string;
}

interface ReadRow {
  key: number;
  text: string;
  confidence: number;
  on: boolean;
  match: ShelfMatch | null;
}

const SPIN_MS = 2300;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function polar(cx: number, cy: number, r: number, deg: number): { x: number; y: number } {
  const a = (deg * Math.PI) / 180;
  return { x: cx + r * Math.sin(a), y: cy - r * Math.cos(a) };
}

/** One numbered wheel over the recognised books, drawn like an engraved plate. */
function SpinWheel({
  books,
  rotation,
  spinning,
  landedIndex,
}: {
  books: SpinBook[];
  rotation: number;
  spinning: boolean;
  landedIndex: number | null;
}) {
  const cx = 170;
  const cy = 170;
  const R = 158;
  const r = 62;
  const count = Math.max(1, books.length);
  const seg = wedgeAngle(count);
  const showLabels = books.length <= 8;

  const wedges = useMemo(() => {
    if (books.length <= 1) return null;
    const out: React.ReactNode[] = [];
    for (let i = 0; i < books.length; i++) {
      const a0 = i * seg;
      const a1 = (i + 1) * seg;
      const large = a1 - a0 > 180 ? 1 : 0;
      const p0 = polar(cx, cy, R, a0);
      const p1 = polar(cx, cy, R, a1);
      const p2 = polar(cx, cy, r, a1);
      const p3 = polar(cx, cy, r, a0);
      const d = `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${R} ${R} 0 ${large} 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} L ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} A ${r} ${r} 0 ${large} 0 ${p3.x.toFixed(2)} ${p3.y.toFixed(2)} Z`;
      const mid = a0 + seg / 2;
      const at = polar(cx, cy, (R + r) / 2, mid);
      out.push(
        <g key={i} className={`shs-wedge${landedIndex === i ? " hit" : ""}`}>
          <path d={d} />
          <text
            className="shs-wedge-label"
            x={at.x}
            y={at.y}
            textAnchor="middle"
            dominantBaseline="middle"
            transform={`rotate(${mid} ${at.x.toFixed(2)} ${at.y.toFixed(2)})`}
          >
            {showLabels ? spineLabel(books[i].title, count > 6 ? 14 : 20) : i + 1}
          </text>
        </g>,
      );
    }
    return out;
  }, [books, seg, landedIndex, showLabels]);

  const top = polar(cx, cy, (R + r) / 2, 0);
  const hubLetter = landedIndex != null && books[landedIndex] ? (books[landedIndex].title.trim()[0] ?? "?").toUpperCase() : "·";

  return (
    <div className="shs-wheel-wrap">
      <svg className="shs-wheel" viewBox="0 0 340 340" role="img" aria-label={`Wheel of ${books.length} book${books.length === 1 ? "" : "s"}`}>
        <circle cx={cx} cy={cy} r={R + 6} className="shs-wheel-ring" />
        <g
          className="shs-wheel-g"
          style={{
            transform: `rotate(${rotation}deg)`,
            transition: spinning ? `transform ${SPIN_MS}ms cubic-bezier(.22,1,.36,1)` : "none",
          }}
        >
          {wedges ?? (
            <>
              <circle cx={cx} cy={cy} r={R} className="shs-wheel-edge" />
              <text className="shs-wedge-label" x={top.x} y={top.y} textAnchor="middle" dominantBaseline="middle">
                {spineLabel(books[0]?.title ?? "", 18)}
              </text>
            </>
          )}
          {wedges && <circle cx={cx} cy={cy} r={R} className="shs-wheel-edge" />}
        </g>
        <circle cx={cx} cy={cy} r={r} className="shs-hub" />
        <text x={cx} y={cy + 1} textAnchor="middle" dominantBaseline="middle" className="shs-hub-letter">
          {hubLetter}
        </text>
        <path className="shs-pointer" d="M156 2 L184 2 L170 30 Z" />
      </svg>
    </div>
  );
}

export function ShelfSpin({ onClose, onLibraryChanged }: { onClose: () => void; onLibraryChanged: () => void }) {
  const app = useApp();
  const [stage, setStage] = useState<"photo" | "spin" | "write">("photo");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [rows, setRows] = useState<ReadRow[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pool, setPool] = useState<SpinBook[]>([]);
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [spinCount, setSpinCount] = useState(0);
  const [landed, setLanded] = useState<number | null>(null);
  const [chosen, setChosen] = useState<SpinBook | null>(null);
  const [chosenCover, setChosenCover] = useState<string | null>(null);
  const [sessionSeed] = useState(() => hashSeed(`${Date.now()}:${Math.random()}`));
  const nextRowKey = useRef(1);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const spinTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (spinTimer.current != null) window.clearTimeout(spinTimer.current);
    };
  }, []);

  const pairRows = useCallback((lines: ShelfLine[], matches: ShelfMatch[]): ReadRow[] => {
    const used = new Set<number>();
    return lines.map((line) => {
      const key = cleanLine(line.text);
      const idx = matches.findIndex((m, i) => !used.has(i) && m.line === key);
      let match: ShelfMatch | null = null;
      if (idx >= 0) {
        used.add(idx);
        match = matches[idx];
      }
      return {
        key: nextRowKey.current++,
        text: line.text,
        confidence: line.confidence,
        on: match != null,
        match,
      };
    });
  }, []);

  const rematch = useCallback(
    async (current: ReadRow[]) => {
      const fn = app.backend.shelfMatch;
      if (!fn) return;
      const lines: ShelfLine[] = current.map((r) => ({ text: r.text, confidence: r.confidence, angle: 0 }));
      try {
        const matches = await fn(lines);
        setRows((prev) => {
          const byText = new Map(prev.map((r) => [r.key, r]));
          const used = new Set<number>();
          return prev.map((row) => {
            const key = cleanLine(row.text);
            const idx = matches.findIndex((m, i) => !used.has(i) && m.line === key);
            let match: ShelfMatch | null = null;
            if (idx >= 0) {
              used.add(idx);
              match = matches[idx];
            }
            if (row.match?.title === match?.title) return row;
            const was = byText.get(row.key);
            return { ...row, match, on: was ? was.on : match != null };
          });
        });
      } catch {
        /* matching is best-effort; the rows stay editable */
      }
    },
    [app.backend],
  );

  const textKey = useMemo(() => rows.map((r) => r.text).join("\n"), [rows]);
  useEffect(() => {
    if (stage !== "photo" || rows.length === 0) return;
    const t = window.setTimeout(() => void rematch(rows), 260);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textKey, stage]);

  const readImage = async (input: { image_base64?: string; filename?: string; text?: string }) => {
    if (!app.backend.shelfOcr) {
      setError("Reading a shelf photo needs the desktop app — type the titles below instead.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const read = await app.backend.shelfOcr(input);
      setWarnings(read.warnings ?? []);
      const lines = read.lines ?? [];
      let matches: ShelfMatch[] = [];
      if (lines.length && app.backend.shelfMatch) {
        try {
          matches = await app.backend.shelfMatch(lines);
        } catch {
          matches = [];
        }
      }
      setRows(pairRows(lines, matches));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const onPickFile = (file: File | undefined | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result ?? "");
      setPhotoUrl(file.type.startsWith("image/") ? data : null);
      void readImage({ image_base64: data, filename: file.name });
    };
    reader.onerror = () => setError("Could not read that image.");
    reader.readAsDataURL(file);
  };

  const runPaste = () => {
    const text = pasteText.trim();
    if (!text) return;
    void readImage({ text });
    setPasteOpen(false);
  };

  const editRow = (key: number, text: string) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, text } : r)));
  };

  const toggleRow = (key: number) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, on: !r.on } : r)));
  };

  const removeRow = (key: number) => {
    setRows((prev) => prev.filter((r) => r.key !== key));
  };

  const addRow = () => {
    setRows((prev) => [...prev, { key: nextRowKey.current++, text: "", confidence: 100, on: false, match: null }]);
  };

  const withTitle = rows.filter((r) => r.on && (r.match || cleanLine(r.text)));

  const saveBooks = async () => {
    if (!withTitle.length || saving) return;
    const fn = app.backend.shelfSaveBooks;
    if (!fn) {
      setError("Saving books needs the desktop app.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const inputs = withTitle.map((r) => ({
        title: r.match ? r.match.title : cleanLine(r.text),
        author: r.match?.author ?? "",
      }));
      const report = await fn(inputs);
      const seen = new Set<number>();
      const next: SpinBook[] = [];
      for (const s of report.saved) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        next.push({ id: s.id, title: s.title, author: s.author });
      }
      setPool(next);
      onLibraryChanged();
      app.toast(
        report.created > 0
          ? `${report.created} book${report.created === 1 ? "" : "s"} from the shelf ${report.created === 1 ? "is" : "are"} in your library`
          : "Already in your library",
        "ok",
      );
      setLanded(null);
      setRotation(0);
      setStage("spin");
    } catch (e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  };

  const spin = () => {
    if (!pool.length || spinning) return;
    const idx = seededIndex(hashSeed(`${sessionSeed}:${spinCount}`), pool.length);
    const next = landingRotation(rotation, idx, pool.length, 4);
    setSpinCount((c) => c + 1);
    setLanded(null);
    setChosen(null);
    if (prefersReducedMotion()) {
      setRotation(next);
      setLanded(idx);
      setChosen(pool[idx]);
      return;
    }
    setSpinning(true);
    setRotation(next);
    spinTimer.current = window.setTimeout(() => {
      setSpinning(false);
      setLanded(idx);
      setChosen(pool[idx]);
    }, SPIN_MS);
  };

  useEffect(() => {
    if (!chosen) {
      setChosenCover(null);
      return;
    }
    let stop = false;
    setChosenCover(null);
    if (chosen.id != null && app.backend.bookCover) {
      app.backend
        .bookCover(chosen.id)
        .then((c) => {
          if (!stop && c) setChosenCover(`data:${c.mime};base64,${c.data_base64}`);
        })
        .catch(() => {
          /* generated cover stays */
        });
    }
    return () => {
      stop = true;
    };
  }, [chosen, app.backend]);

  const coverFor = (book: SpinBook) => chosenCover ?? svgDataUrl(book.title, book.author || "Unknown author", book.id ?? 0);

  const back = () => {
    if (stage === "write") setStage("spin");
    else if (stage === "spin") setStage("photo");
    else onClose();
  };

  return (
    <div className="shs" data-testid="shelf-spin">
      <header className="shs-head">
        <button className="shs-back" onClick={back} aria-label="Back">
          <Icon name="arrowLeft" size={16} />
        </button>
        <div className="shs-head-text">
          <div className="t-eyebrow">
            <Icon name="camera" size={16} />
            Library · Shelf Spin
          </div>
          <h1>Shelf Spin</h1>
          <p className="shs-sub">
            {stage === "photo"
              ? "Photograph your shelf. I read the spines, match them to your library, and save what you keep."
              : stage === "spin"
                ? "Spin the shelf. One book comes round — then five minutes with it."
                : "Five minutes, one question from the book. Write it down."}
          </p>
        </div>
        <button className="shs-close ui-btn ui-btn-secondary" onClick={onClose} data-testid="shelf-close">
          <Icon name="close" size={16} />
          Close
        </button>
      </header>

      {error && (
        <div className="shs-error" role="alert">
          <Icon name="spark" size={16} />
          <span>{error}</span>
        </div>
      )}

      {stage === "photo" && (
        <section className="shs-photo" aria-label="Shelf photo">
          {rows.length === 0 ? (
            <div className="shs-plate">
              {photoUrl ? (
                <img className="shs-preview" src={photoUrl} alt="Your shelf" />
              ) : (
                <div className="shs-plate-figure" aria-hidden="true">
                  <svg viewBox="0 0 220 140" className="shs-plate-art">
                    <path d="M18 118h184" />
                    <rect x="28" y="34" width="18" height="84" rx="1.5" />
                    <rect x="49" y="24" width="22" height="94" rx="1.5" />
                    <rect x="74" y="40" width="14" height="78" rx="1.5" />
                    <rect x="91" y="18" width="24" height="100" rx="1.5" />
                    <rect x="118" y="44" width="16" height="74" rx="1.5" transform="rotate(-7 126 118)" />
                    <rect x="140" y="28" width="20" height="90" rx="1.5" />
                    <rect x="163" y="38" width="16" height="80" rx="1.5" />
                  </svg>
                </div>
              )}
              <div className="shs-plate-actions">
                <Button variant="primary" size="sm" icon="camera" onClick={() => cameraRef.current?.click()} disabled={busy}>
                  {busy ? "Reading the spines…" : photoUrl ? "Try another photo" : "Take a photo"}
                </Button>
                <Button variant="secondary" size="sm" icon="upload" onClick={() => fileRef.current?.click()} disabled={busy}>
                  Pick an image
                </Button>
                <button className="shs-quiet-btn" onClick={() => setPasteOpen((v) => !v)}>
                  or type the titles
                </button>
              </div>
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                data-testid="shelf-camera-input"
                onChange={(e) => {
                  onPickFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="sr-only"
                data-testid="shelf-file-input"
                onChange={(e) => {
                  onPickFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              {pasteOpen && (
                <div className="shs-paste">
                  <textarea
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder="One title per line"
                    aria-label="Titles on the shelf"
                    rows={4}
                  />
                  <Button variant="primary" size="sm" onClick={runPaste} disabled={busy || !pasteText.trim()}>
                    Read these
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="shs-review">
              <div className="shs-review-head">
                <h2>What I read</h2>
                <span className="shs-count">{rows.length} line{rows.length === 1 ? "" : "s"}</span>
              </div>
              {warnings.map((w, i) => (
                <p className="shs-warning" key={i}>
                  {w}
                </p>
              ))}
              <ul className="shs-read-list" data-testid="shelf-read-list">
                {rows.map((row) => {
                  const matched = row.match;
                  const low = row.confidence > 0 && row.confidence < 62;
                  return (
                    <li key={row.key} className={`shs-read-row${row.on ? " on" : ""}${matched ? "" : " unmatched"}`}>
                      <label className="shs-check">
                        <input
                          type="checkbox"
                          checked={row.on}
                          onChange={() => toggleRow(row.key)}
                          aria-label={matched ? `Include ${matched.title}` : `Add “${cleanLine(row.text) || row.text}” as a book`}
                        />
                        <span />
                      </label>
                      {matched ? (
                        <img
                          className="shs-thumb"
                          src={svgDataUrl(matched.title, matched.author || "Unknown author", matched.book_id ?? 0)}
                          alt=""
                          aria-hidden="true"
                        />
                      ) : (
                        <span className="shs-thumb shs-thumb-empty" aria-hidden="true">
                          <Icon name="book" size={16} />
                        </span>
                      )}
                      <div className="shs-row-main">
                        {matched ? (
                          <>
                            <div className="shs-row-title">{matched.title}</div>
                            <div className="shs-row-sub">
                              {matched.author || "Unknown author"}
                              <span className="shs-dot">·</span>
                              {matched.book_id != null ? "in your library" : "from the catalogue"}
                            </div>
                            <input
                              className="shs-row-read"
                              value={row.text}
                              onChange={(e) => editRow(row.key, e.target.value)}
                              aria-label={`Spine text for ${matched.title}`}
                              spellCheck={false}
                            />
                          </>
                        ) : (
                          <>
                            <input
                              className="shs-row-untitled"
                              value={row.text}
                              onChange={(e) => editRow(row.key, e.target.value)}
                              placeholder="Title"
                              aria-label="Title to add"
                              spellCheck={false}
                            />
                            <div className="shs-row-sub">
                              not matched — tick to add it as a book{low ? " · read faintly" : ""}
                            </div>
                          </>
                        )}
                      </div>
                      <button className="shs-row-x" onClick={() => removeRow(row.key)} aria-label="Remove line" title="Remove line">
                        <Icon name="close" size={12} />
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="shs-review-actions">
                <button className="shs-quiet-btn" onClick={addRow}>
                  <Icon name="plus" size={14} />
                  Add a title
                </button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void saveBooks()}
                  disabled={saving || withTitle.length === 0}
                  data-testid="shelf-save-books"
                >
                  {saving
                    ? "Saving…"
                    : withTitle.length === 0
                      ? "Tick a book to save it"
                      : `Save ${withTitle.length} book${withTitle.length === 1 ? "" : "s"} to the library`}
                </Button>
                {busy && <span className="shs-busy">Reading the spines…</span>}
              </div>
            </div>
          )}
        </section>
      )}

      {stage === "spin" && (
        <section className="shs-spin" aria-label="Spin the shelf">
          <SpinWheel books={pool} rotation={rotation} spinning={spinning} landedIndex={landed} />
          {!chosen && (
            <div className="shs-spin-actions">
              <Button variant="primary" size="sm" icon="spark" onClick={spin} disabled={spinning || pool.length === 0} data-testid="shelf-spin-btn">
                {spinning ? "Spinning…" : "Spin"}
              </Button>
            </div>
          )}
          <div className="shs-result-live" aria-live="polite">
            {chosen && !spinning && (
              <div className="shs-result" data-testid="shelf-result">
                <img className="shs-result-cover" src={coverFor(chosen)} alt="" />
                <div className="shs-result-text">
                  <div className="shs-result-kicker">The shelf gives you</div>
                  <div className="shs-result-title">{chosen.title}</div>
                  <div className="shs-result-author">{chosen.author || "Unknown author"}</div>
                  <div className="shs-result-actions">
                    <Button variant="secondary" size="sm" onClick={spin}>
                      Spin again
                    </Button>
                    <Button variant="primary" size="sm" onClick={() => setStage("write")} data-testid="shelf-five-minutes">
                      Five minutes with it
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {stage === "write" && chosen && (
        <FiveMinutes book={chosen} sessionSeed={sessionSeed} onSpinAgain={() => setStage("spin")} />
      )}
    </div>
  );
}

function FiveMinutes({
  book,
  sessionSeed,
  onSpinAgain,
}: {
  book: SpinBook;
  sessionSeed: number;
  onSpinAgain: () => void;
}) {
  const app = useApp();
  const [remaining, setRemaining] = useState(FIVE_MINUTES);
  const [running, setRunning] = useState(false);
  const [answer, setAnswer] = useState("");
  const [prompt, setPrompt] = useState<SpinPrompt | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const seed = hashSeed(`${sessionSeed}:${book.id ?? 0}:${book.title}`);
    (async () => {
      let highlights: BookHighlight[] = [];
      if (book.id != null) {
        try {
          const detail = await app.backend.bookDetail(book.id);
          highlights = detail.highlights ?? [];
        } catch {
          highlights = [];
        }
      }
      if (!stop) setPrompt(buildPrompt(book, highlights, seed));
    })();
    return () => {
      stop = true;
    };
  }, [app.backend, book, sessionSeed]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setRemaining((s) => {
        if (s <= 1) {
          setRunning(false);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running]);

  const done = remaining === 0;

  const reset = () => {
    setRunning(false);
    setRemaining(FIVE_MINUTES);
  };

  const save = async () => {
    const text = answer.trim();
    if (!text || !prompt || saving) return;
    setSaving(true);
    setError(null);
    try {
      const summary = await app.backend.createNote({
        title: `Shelf Spin · ${book.title}`,
        body: "",
        note_type: null,
        tags: ["shelf-spin"],
        folder: null,
      });
      await app.backend.quoteInsert({
        note: summary.id,
        text: prompt.quote ? prompt.quote.text : prompt.question,
        source: {
          source_id: "",
          book_id: book.id ?? null,
          highlight_id: prompt.quote?.highlightId ?? null,
          label: book.title,
        },
        synthesis: text,
      });
      app.upsertNote(summary);
      void app.refreshGraph();
      void app.refreshHome();
      setSaved({ id: summary.id, title: summary.title });
      app.toast(`Saved to “${summary.title}” — it cites ${book.title}`, "ok");
    } catch (e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="shs-write" aria-label="Five minutes">
      <div className="shs-bookline">
        <img className="shs-bookline-cover" src={svgDataUrl(book.title, book.author || "Unknown author", book.id ?? 0)} alt="" />
        <div>
          <div className="shs-result-kicker">Five minutes with</div>
          <div className="shs-bookline-title">{book.title}</div>
          <div className="shs-bookline-author">{book.author || "Unknown author"}</div>
        </div>
      </div>

      <div className="shs-timer-row">
        <div className={`shs-clock${done ? " done" : ""}${running ? " running" : ""}`} aria-live="off" data-testid="shelf-clock">
          {formatClock(remaining)}
        </div>
        <div className="shs-timer-actions">
          <Button
            variant={running ? "secondary" : "primary"}
            size="sm"
            icon={running ? "pause" : "play"}
            onClick={() => setRunning((r) => !r)}
            disabled={done}
            data-testid="shelf-timer-toggle"
          >
            {running ? "Pause" : remaining === FIVE_MINUTES ? "Start" : "Resume"}
          </Button>
          <Button variant="secondary" size="sm" icon="refresh" onClick={reset} data-testid="shelf-timer-reset">
            Reset
          </Button>
        </div>
      </div>

      <div className="shs-prompt" data-testid="shelf-prompt">
        {prompt === null ? (
          <p className="shs-question shs-question-wait">Opening the book…</p>
        ) : (
          <>
            {prompt.quote && (
              <blockquote className="shs-quote">
                <p>{prompt.quote.text}</p>
                <cite>
                  {book.title}
                  {prompt.quote.label ? ` · ${prompt.quote.label}` : ""}
                </cite>
              </blockquote>
            )}
            <p className="shs-question">{prompt.question}</p>
            <div className="shs-prompt-from">
              {prompt.from === "highlight" ? "from a passage you marked" : "from the book’s title"}
            </div>
          </>
        )}
      </div>

      <textarea
        className="shs-answer"
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        placeholder="Write. No editing for five minutes."
        aria-label="Your five minutes"
        data-testid="shelf-answer"
        spellCheck
      />

      {error && (
        <div className="shs-error" role="alert">
          <Icon name="spark" size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="shs-write-actions">
        {saved ? (
          <>
            <span className="shs-saved">
              <Icon name="check" size={14} />
              Saved to “{saved.title}”
            </span>
            <Button variant="primary" size="sm" onClick={() => app.openNote(saved.id, saved.title)}>
              Open the note
            </Button>
            <Button variant="secondary" size="sm" onClick={onSpinAgain}>
              Spin another
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" size="sm" onClick={onSpinAgain}>
              Spin another
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon="save"
              onClick={() => void save()}
              disabled={saving || !answer.trim() || !prompt}
              data-testid="shelf-save-note"
            >
              {saving ? "Saving…" : "Save to the stream"}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
