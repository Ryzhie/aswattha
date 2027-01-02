import { useEffect, useId, useMemo, useRef, useState } from "react";
import { folderOf, fmt, longDate, STATE_LABEL, timeAgo, wordsIn } from "../lib/format";
import { Icon, type IconName } from "../lib/icons";
import { parseBlockSpans, stripMarkdown } from "../lib/markdown";
import type { NoteRead, ReadingListState } from "../lib/types";
import { Button, Card, EmptyState, ErrorState, SectionHead, Skeleton } from "../ui";
import { Dither, StatLine } from "../components/Undertone";
import { PlateFigure, SkeletonLeafPlate } from "../ui/botanical";
import { roleOf } from "../graph/layout";
import { useApp } from "../state/store";
import { bookById, resurfacePicks } from "../lib/reading";
import { writeInputSource } from "../modules/inputSource";
import { useModules } from "../modules/prefs";
import "../styles/reading.css";

const DAY = 86_400_000;

function plainProse(markdown: string): string {
  const lines = markdown
    .split("\n")
    .map((l) => l.replace(/^\s*(?:>>?|[!?=+/~\\]|\d+\.)\s+/, ""))
    .join("\n");
  return stripMarkdown(lines)
    .replace(/==([^=]+)==/g, "$1")
    .replace(/\{amber:([^}]+)\}/g, "$1")
    .trim();
}

function excerpt(markdown: string, max = 150): string {
  const plain = plainProse(markdown);
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > 60 ? cut.slice(0, space) : cut).replace(/[,.;:]$/, "")}…`;
}

function sparkPaths(points: number[], width = 256, height = 52) {
  if (points.length < 2) return { line: "", area: "" };
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = Math.max(1, max - min);
  const x0 = 6;
  const x1 = width - 6;
  const top = 6;
  const bottom = height - 2;
  const coords = points.map((v, i) => {
    const x = x0 + ((x1 - x0) * i) / (points.length - 1);
    const y = bottom - ((v - min) / span) * (bottom - top);
    return [x, y] as const;
  });
  let line = `M${coords[0][0].toFixed(1)} ${coords[0][1].toFixed(1)}`;
  for (let i = 1; i < coords.length; i++) {
    const [px, py] = coords[i - 1];
    const [cx, cy] = coords[i];
    const mx = (px + cx) / 2;
    line += ` C${mx.toFixed(1)} ${py.toFixed(1)} ${mx.toFixed(1)} ${cy.toFixed(1)} ${cx.toFixed(1)} ${cy.toFixed(1)}`;
  }
  const last = coords[coords.length - 1];
  const area = `${line} L${last[0].toFixed(1)} ${height} L${coords[0][0].toFixed(1)} ${height} Z`;
  return { line, area, last };
}

const RITUALS: { title: string; line: string; icon: IconName; action: "think" | "cultivate" | "practice" | "wizard" }[] = [
  { title: "Think", line: "A private place to think out loud.", icon: "think", action: "think" },
  { title: "Interrogate", line: "One idea, five questions.", icon: "sprout", action: "cultivate" },
  { title: "Practice", line: "Recall what you've learned, before you forget it.", icon: "loop", action: "practice" },
  { title: "Flow", line: "Write a note step by step with prompts.", icon: "wand", action: "wizard" },
];

export function Home() {
  const app = useApp();
  const { home, notes, graph } = app;
  const [text, setText] = useState("");
  const [keptMsg, setKeptMsg] = useState("");
  const [tendIdx, setTendIdx] = useState(0);
  const [swapping, setSwapping] = useState(false);
  const [tendHidden, setTendHidden] = useState(false);
  const [lastRead, setLastRead] = useState<NoteRead | null>(null);
  const [tendRead, setTendRead] = useState<NoteRead | null>(null);
  const [loadError, setLoadError] = useState(false);
  const modules = useModules(app.vault?.path ?? null);
  const [reading, setReading] = useState<ReadingListState | null>(null);
  const keptTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const sparkId = useId().replace(/:/g, "");

  useEffect(() => {
    const handler = () => inputRef.current?.focus();
    window.addEventListener("aswattha:focus-think", handler);
    return () => window.removeEventListener("aswattha:focus-think", handler);
  }, []);

  useEffect(
    () => () => {
      if (keptTimer.current) window.clearTimeout(keptTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!modules.input) return;
    let alive = true;
    app.backend
      .readingState()
      .then((s) => {
        if (alive) setReading(s);
      })
      .catch(() => {
        /* the callout is optional — a vault without books simply shows none */
      });
    return () => {
      alive = false;
    };
  }, [app.backend, modules.input]);

  const resurfacePick = useMemo(
    () => (reading ? resurfacePicks(reading, Date.now(), 1)[0] ?? null : null),
    [reading],
  );
  const resurfaceBook = useMemo(
    () => (resurfacePick ? bookById(reading, resurfacePick.book_id) : null),
    [reading, resurfacePick],
  );

  const tends = home?.tends ?? [];
  const tend = tends.length ? tends[tendIdx % tends.length] : null;
  const lastNote = home?.last_note ?? null;

  useEffect(() => {
    if (!lastNote) {
      setLastRead(null);
      return;
    }
    let cancelled = false;
    app.backend
      .readNote(lastNote.id)
      .then((r) => {
        if (!cancelled) setLastRead(r);
      })
      .catch(() => {
        if (!cancelled) setLastRead(null);
      });
    return () => {
      cancelled = true;
    };
  }, [app.backend, lastNote?.id]);

  useEffect(() => {
    if (!tend) {
      setTendRead(null);
      return;
    }
    let cancelled = false;
    app.backend
      .readNote(tend.id)
      .then((r) => {
        if (!cancelled) setTendRead(r);
      })
      .catch(() => {
        if (!cancelled) setTendRead(null);
      });
    return () => {
      cancelled = true;
    };
  }, [app.backend, tend?.id]);

  const retry = async () => {
    setLoadError(false);
    try {
      await app.refreshHome();
    } catch {
      setLoadError(true);
    }
  };

  const keep = async () => {
    const value = text.trim();
    if (!value) {
      inputRef.current?.focus();
      return;
    }
    const thought = await app.keepThought(value);
    if (!thought) return;
    setText("");
    setKeptMsg("Kept in Quick note");
    if (keptTimer.current) window.clearTimeout(keptTimer.current);
    keptTimer.current = window.setTimeout(() => setKeptMsg(""), 3200);
  };

  const notNow = () => {
    if (tends.length <= 1) {
      setTendHidden(true);
      return;
    }
    setSwapping(true);
    window.setTimeout(() => {
      setTendIdx((i) => (i + 1) % tends.length);
      setSwapping(false);
    }, 180);
  };

  const tendWithIt = () => {
    if (!tend) return;
    app.openSurface("think", `${tend.title} — `);
  };

  const isEmpty = app.notesReady && notes.length === 0;
  const regions = useMemo(
    () => new Set(notes.map((n) => folderOf(n.path).split("/")[0] || "notes")).size,
    [notes],
  );
  const linkCount = useMemo(
    () => (graph?.edges ?? []).reduce((sum, e) => sum + (e.count || 1), 0),
    [graph],
  );
  const sourceCount = useMemo(() => notes.filter((n) => roleOf(n, n) === "source").length, [notes]);
  const series = useMemo(() => {
    const now = Date.now();
    const pts: number[] = [];
    for (let i = 11; i >= 0; i--) {
      const t = now - i * 7 * DAY;
      pts.push(notes.filter((n) => n.note_type !== "source" && n.updated_ms <= t).length);
    }
    return pts;
  }, [notes]);
  const spark = useMemo(() => sparkPaths(series), [series]);
  const sparkDelta = series.length ? series[series.length - 1] - series[0] : 0;

  const lastPlain = lastRead ? plainProse(lastRead.markdown) : "";
  const lastBlocks = lastRead ? parseBlockSpans(lastRead.markdown).length : 0;
  const lastLinks = (lastRead?.links.length ?? 0) + (lastNote?.backlinks ?? 0);

  const tendPlain = tendRead ? plainProse(tendRead.markdown) : "";
  const tendWords = tendPlain ? wordsIn(tendPlain) : 0;

  return (
    <div className="home">
      <div className="wrap home-wrap">
        <header className="home-head">
          <div>
            <h1 className="t-display-l">Today</h1>
            <div className="home-sub">
              <span>{longDate()}</span>
              <span className="sep">·</span>
              <span>
                <b>{fmt(home?.notes ?? notes.length)}</b> notes
              </span>
              {home && (
                <>
                  <span className="sep">·</span>
                  <span>
                    <b>{fmt(home.written_this_week)}</b> written this week
                  </span>
                </>
              )}
            </div>
          </div>
          <Button variant="primary" icon="plus" data-testid="home-new-stream" onClick={() => void app.newNote()}>
            New stream
          </Button>
        </header>

        <div className="home-grid">
          <div className="home-main">
            <div className="thinkbar">
              <textarea
                id="home-think-input"
                ref={inputRef}
                rows={2}
                placeholder="What's on your mind?"
                aria-label="Quick thought"
                spellCheck={false}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void keep();
                  }
                }}
              />
              <div className="thinkbar-foot">
                <span className="hint">
                  {keptMsg ? (
                    <span className="kept-msg show" role="status">
                      {keptMsg}
                    </span>
                  ) : (
                    "A private scratchpad — nothing here becomes a note unless you ask."
                  )}
                </span>
                <div className="thinkbar-actions">
                  <Button variant="primary" size="sm" onClick={() => void keep()}>
                    Keep it
                  </Button>
                  <span className="keys">
                    <kbd>Ctrl</kbd>
                    <kbd>↵</kbd>
                  </span>
                </div>
              </div>
            </div>

            {loadError ? (
              <div className="home-sec">
                <ErrorState
                  title="Couldn't load your home summary"
                  body="The vault index didn't answer. Your notes are untouched."
                  actions={
                    <Button variant="secondary" size="sm" icon="refresh" onClick={() => void retry()}>
                      Try again
                    </Button>
                  }
                />
              </div>
            ) : isEmpty ? (
              <div className="home-sec">
                <EmptyState
                  figure={
                    <PlateFigure caption="Plate III · the fig branch">
                      <SkeletonLeafPlate />
                    </PlateFigure>
                  }
                  title="Nothing here yet"
                  line="Write a note, or let a thought sit in Quick note first."
                  action={
                    <Button variant="primary" icon="plus" onClick={() => void app.newNote()}>
                      New note
                    </Button>
                  }
                />
              </div>
            ) : !home ? (
              <>
                <div className="home-sec">
                  <SectionHead title="Pick up where you left off" />
                  <Card className="pick-card pick-skeleton">
                    <Skeleton w={40} h={40} r="md" />
                    <div className="pick-sk-lines">
                      <Skeleton w="42%" h={16} />
                      <Skeleton w="88%" h={12} />
                      <Skeleton w="30%" h={12} />
                    </div>
                  </Card>
                </div>
                <div className="home-sec">
                  <SectionHead title="One idea to tend" />
                  <Card className="tend-card">
                    <Skeleton w={40} h={40} r="md" />
                    <div className="pick-sk-lines">
                      <Skeleton w="34%" h={16} />
                      <Skeleton w="76%" h={12} />
                    </div>
                  </Card>
                </div>
              </>
            ) : (
              <>
                {lastNote && (
                  <section className="home-sec">
                    <SectionHead title="Pick up where you left off" count="1 note open" />
                    <button type="button" className="pick-card" onClick={() => app.openNote(lastNote.id)}>
                      <span className="pick-tile">
                        <Icon name="note" size={20} />
                      </span>
                      <span className="pick-body">
                        <span className="pt">{lastNote.title}</span>
                        {lastPlain && <span className="ps">{excerpt(lastRead?.markdown ?? "", 140) || lastPlain.slice(0, 140)}</span>}
                        <span className="pm">
                          Edited {timeAgo(lastNote.updated_ms)}
                          {lastBlocks > 0 ? ` · ${lastBlocks} ${lastBlocks === 1 ? "block" : "blocks"}` : ""}
                          {lastLinks > 0 ? ` · ${lastLinks} ${lastLinks === 1 ? "link" : "links"}` : ""}
                        </span>
                      </span>
                      <span className="pick-go">
                        Open
                        <Icon name="arrowRight" size={12} />
                      </span>
                    </button>
                  </section>
                )}

                {resurfacePick && resurfaceBook && (
                  <section className="home-sec">
                    <button
                      type="button"
                      className="home-resurface"
                      data-testid="home-resurface"
                      title="Open Books to resurface this line"
                      onClick={() => {
                        writeInputSource("books");
                        app.openSurface("input");
                      }}
                    >
                      <span className="hr-glyph" aria-hidden="true">
                        ❝
                      </span>
                      <span className="hr-quote">{resurfacePick.text}</span>
                      <span className="hr-src">
                        {resurfaceBook.title}
                        {resurfaceBook.author ? ` · ${resurfaceBook.author}` : ""}
                      </span>
                      <span className="hr-go">
                        Resurface
                        <Icon name="arrowRight" size={12} />
                      </span>
                    </button>
                  </section>
                )}

                {tend && !tendHidden && (
                  <section className="home-sec">
                    <SectionHead title="One idea to tend" />
                    <div className={`tend-card${swapping ? " swapping" : ""}`}>
                      <span className="tend-tile">
                        <Icon name="sprout" size={20} />
                      </span>
                      <div className="tend-body">
                        <div className="tend-title">{tend.title}</div>
                        {tendPlain && <div className="tend-line">{excerpt(tendRead?.markdown ?? "", 190) || tendPlain.slice(0, 190)}</div>}
                        <div className="tend-meta">
                          <span className="dot" />
                          <span className="tend-meta-text">
                            {STATE_LABEL[tend.state]} · {tend.links} {tend.links === 1 ? "link" : "links"}
                            {tendWords > 0 ? ` · ${fmt(tendWords)} words` : ""}
                          </span>
                        </div>
                      </div>
                      <div className="tend-actions">
                        <Button variant="ghost" size="sm" onClick={notNow}>
                          Not now
                        </Button>
                        <Button variant="secondary" size="sm" onClick={tendWithIt} iconRight="arrowRight">
                          Spend 5 minutes
                        </Button>
                      </div>
                    </div>
                  </section>
                )}

                <section className="home-sec">
                  <SectionHead title="More ways to work" />
                  <div className="rituals">
                    {RITUALS.map((r) => (
                      <button key={r.title} type="button" className="ritual" onClick={() => app.openSurface(r.action)}>
                        <span className="rt">
                          <Icon name={r.icon} size={16} />
                          {r.title}
                        </span>
                        <span>{r.line}</span>
                      </button>
                    ))}
                  </div>
                </section>

                <div className="home-index">
                  <StatLine
                    items={[
                      ["Notes", fmt(home?.notes ?? notes.length)],
                      ["Bonds", fmt(linkCount)],
                      ["Regions", fmt(regions)],
                      ["Sources", fmt(sourceCount)],
                    ]}
                  />
                  <span className="tex-cap">Vault index</span>
                </div>
              </>
            )}
          </div>

          {!isEmpty && (
            <aside className="home-side">
              <div className="pulse-card tex-host">
                <Dither density="soft" />
                <div className="pc-head">
                  <span className="t-eyebrow">Vault pulse</span>
                </div>
                <div className="pulse-stats">
                  <div>
                    <b>{fmt(home?.notes ?? notes.length)}</b>
                    <span>notes</span>
                  </div>
                  <div>
                    <b>{fmt(linkCount)}</b>
                    <span>links</span>
                  </div>
                  <div>
                    <b>{fmt(regions)}</b>
                    <span>{regions === 1 ? "region" : "regions"}</span>
                  </div>
                </div>
                <svg className="spark" viewBox="0 0 256 52" aria-hidden="true">
                  <defs>
                    <linearGradient id={sparkId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" style={{ stopColor: "var(--accent)", stopOpacity: 0.2 }} />
                      <stop offset="1" style={{ stopColor: "var(--accent)", stopOpacity: 0 }} />
                    </linearGradient>
                  </defs>
                  {spark.area && <path d={spark.area} fill={`url(#${sparkId})`} />}
                  {spark.line && (
                    <path
                      d={spark.line}
                      fill="none"
                      stroke="var(--accent-hi)"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {"last" in spark && spark.last && <circle cx={spark.last[0]} cy={spark.last[1]} r="2.6" fill="var(--accent-hi)" />}
                </svg>
                <div className="spark-cap">
                  <span>Notes over 12 weeks</span>
                  <span>+{fmt(Math.max(0, sparkDelta))}</span>
                </div>
                <div className="pc-div" />
                <div className="pc-sub">This week</div>
                <div className="week-grid">
                  <div>
                    <b>{fmt(home?.written_this_week ?? 0)}</b>
                    <span>notes written</span>
                  </div>
                  <div>
                    <b>{fmt(home?.thoughts_kept ?? 0)}</b>
                    <span>thoughts kept</span>
                  </div>
                  <div>
                    <b>{fmt(home?.versions_this_week ?? 0)}</b>
                    <span>versions saved</span>
                  </div>
                  <div>
                    <b>{fmt(home?.streak_days ?? 0)}</b>
                    <span>{home?.streak_days === 1 ? "day in a row" : "days in a row"}</span>
                  </div>
                </div>
                <div className="pc-foot">
                  <span>{(home?.written_this_week ?? 0) > 0 ? "Growing steadily" : "A quiet week"}</span>
                  <button type="button" className="go" onClick={() => app.openSurface("explore")}>
                    <span>Explore</span>
                    <Icon name="arrowRight" size={12} />
                  </button>
                </div>
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
