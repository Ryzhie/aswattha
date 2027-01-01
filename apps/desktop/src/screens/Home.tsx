import { useEffect, useMemo, useRef, useState } from "react";
import { renderMiniGraph } from "../graph/canvas2d";
import { useGraphLayout } from "../graph/useLayout";
import { clockTime, fmt, greetingFor, longDate, STATE_COLOR, STATE_LABEL, timeAgo } from "../lib/format";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";

function HomeExploreCard() {
  const app = useApp();
  const layout = useGraphLayout();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !layout) return;
    const draw = () => renderMiniGraph(canvas, layout, app.theme === "day", 1.12);
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [layout, app.theme]);

  if (!layout || layout.nodes.length < 2) return null;

  return (
    <aside className="home-side">
      <button className="explore-card" onClick={() => app.openSurface("explore")} aria-label="Open Explore">
        <canvas ref={canvasRef} />
        <div className="ec-foot">
          <span className="ec-count">{fmt(app.home?.new_this_week ?? 0)} new this week</span>
          <span className="ec-go">Explore →</span>
        </div>
      </button>
    </aside>
  );
}

export function Home() {
  const app = useApp();
  const { home, notes } = app;
  const [text, setText] = useState("");
  const [keptMsg, setKeptMsg] = useState("");
  const [tendIdx, setTendIdx] = useState(0);
  const [swapping, setSwapping] = useState(false);
  const [tendHidden, setTendHidden] = useState(false);
  const keptTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const handler = () => inputRef.current?.focus();
    window.addEventListener("aswattha:focus-think", handler);
    return () => window.removeEventListener("aswattha:focus-think", handler);
  }, []);

  useEffect(() => () => {
    if (keptTimer.current) window.clearTimeout(keptTimer.current);
  }, []);

  const keep = async () => {
    const value = text.trim();
    if (!value) {
      inputRef.current?.focus();
      return;
    }
    const thought = await app.keepThought(value);
    if (!thought) return;
    setText("");
    setKeptMsg(`Kept in Think · ${clockTime(thought.at)}`);
    if (keptTimer.current) window.clearTimeout(keptTimer.current);
    keptTimer.current = window.setTimeout(() => setKeptMsg(""), 3200);
  };

  const tends = home?.tends ?? [];
  const tend = tends.length ? tends[tendIdx % tends.length] : null;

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

  const isEmpty = notes.length === 0;
  const writtenLine = useMemo(() => {
    if (!home) return "";
    const parts = [`${fmt(home.notes)} streams`];
    if (home.written_this_week > 0) parts.push(`${fmt(home.written_this_week)} written this week`);
    else parts.push("Nothing written this week");
    parts.push(`${fmt(home.thoughts_kept)} thoughts kept`);
    return parts.join(" · ");
  }, [home]);

  return (
    <div className="home">
      <nav className="subnav" aria-label="Home views">
        <button className="subnav-tab active">Home</button>
        <button className="subnav-tab" onClick={() => app.openSurface("cultivate")}>
          Cultivate
        </button>
        <button className="subnav-tab" onClick={() => app.openSurface("practice")}>
          Practice
        </button>
        <button className="subnav-tab" onClick={() => app.openSurface("wizard")} title="Guided flow wizard">
          Flow
        </button>
        <button className="subnav-tab" onClick={() => app.openSurface("think")}>
          Think
        </button>
      </nav>
      <div className="home-grid">
        <div className="home-main">
          <header className="greet">
            <h1>{greetingFor()}</h1>
            <p className="greet-sub">
              {longDate()}
              {home && (
                <>
                  <span className="sep">·</span>
                  {writtenLine}
                </>
              )}
            </p>
          </header>

          <div className="thinkbar">
            <textarea
              id="home-think-input"
              ref={inputRef}
              rows={2}
              placeholder="What's on your mind?"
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
              <span className="hint-line">Kept in Think. None of it has to become a note.</span>
              <div className="thinkbar-actions">
                <span className={`kept-msg ${keptMsg ? "show" : ""}`}>{keptMsg}</span>
                <button className="pill-ink" onClick={() => void keep()}>
                  Keep it
                </button>
                <span className="keys">
                  <kbd>Ctrl</kbd>
                  <kbd>↵</kbd>
                </span>
              </div>
            </div>
          </div>

          {isEmpty ? (
            <div className="home-empty-line">
              <span>No streams yet. Write one, or let a thought sit in Think first.</span>
              <button className="pill-ink" onClick={() => void app.newNote()}>
               New stream
              </button>
            </div>
          ) : (
            <>
              {home?.last_note && (
                <section className="sec">
                  <div className="t-eyebrow">
                    <Icon name="loop" size={13} />
                    Where you left off
                  </div>
                  <button className="note-card" onClick={() => app.openNote(home.last_note!.id)}>
                    <div className="nc-top">
                      <Icon name="note" size={12} />
                     Stream
                    </div>
                    <div className="nc-title">{home.last_note.title}</div>
                    <div className="nc-meta">
                      Edited {timeAgo(home.last_note.updated_ms)} · {home.last_note.backlinks} {home.last_note.backlinks === 1 ? "backlink" : "backlinks"}
                    </div>
                  </button>
                </section>
              )}

              {tend && !tendHidden && (
                <section className="sec">
                  <div className="t-eyebrow">
                    <Icon name="sprout" size={13} />
                    One idea to tend
                  </div>
                  <div className={`tend-card ${swapping ? "swapping" : ""}`}>
                    <div className="tend-tile">
                      <Icon name="sprout" size={18} />
                    </div>
                    <div className="tend-body">
                      <div className="tend-title">{tend.title}</div>
                      <div className="tend-meta">
                        <span style={{ color: STATE_COLOR[tend.state] }}>●</span> {STATE_LABEL[tend.state]} · {tend.links} {tend.links === 1 ? "link" : "links"}
                      </div>
                    </div>
                    <div className="tend-actions">
                      <button className="tend-notnow" onClick={notNow}>
                        Not now
                      </button>
                      <button className="pill-ink" onClick={tendWithIt}>
                        Spend five minutes with it →
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {home && (
                <section className="stats" aria-label="This week">
                  <div className="stat">
                    <b>{fmt(home.written_this_week)}</b>
                    <span>streams written</span>
                  </div>
                  <div className="stat">
                    <b>{fmt(home.thoughts_kept)}</b>
                    <span>thoughts kept</span>
                  </div>
                  <div className="stat">
                    <b>{fmt(home.versions_this_week)}</b>
                    <span>versions saved</span>
                  </div>
                  <div className="stat">
                    <b>{fmt(home.streak_days)}</b>
                    <span>day writing streak</span>
                  </div>
                </section>
              )}

              <div className="keyhints">
                <span>
                  <kbd>N</kbd> new stream
                </span>
                <span>
                  <kbd>T</kbd> think
                </span>
                <span>
                  <kbd>/</kbd> search
                </span>
                <span>
                  <kbd>Ctrl</kbd>
                  <kbd>K</kbd> command
                </span>
              </div>
            </>
          )}
        </div>
        {!isEmpty && <HomeExploreCard />}
      </div>
    </div>
  );
}
