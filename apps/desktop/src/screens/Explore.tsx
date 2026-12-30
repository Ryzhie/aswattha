import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GraphRenderer } from "../graph/canvas2d";
import type { LayoutNode } from "../graph/layout";
import { useGraphLayout } from "../graph/useLayout";
import { clamp, fmt, STATE_HUE, STATE_LABEL, timeAgo } from "../lib/format";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";

interface Answer {
  eyebrow: string;
  title: string;
  sub: string;
  meta: string;
  samples: number[];
}

type Mode = "all" | "region" | "node" | "ask";

export function Explore({ active }: { active: boolean }) {
  const app = useApp();
  const layout = useGraphLayout();
  const { graph } = app;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<GraphRenderer | null>(null);
  const askRef = useRef<HTMLInputElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const [mode, setMode] = useState<Mode>("all");
  const [region, setRegion] = useState(-1);
  const [node, setNode] = useState(-1);
  const [highlight, setHighlight] = useState<Set<number> | null>(null);
  const [askKind, setAskKind] = useState("");
  const [scrub, setScrub] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [hover, setHover] = useState(-1);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [query, setQuery] = useState("");
  const [stageSize, setStageSize] = useState({ w: 1000, h: 700 });
  const hoverLocked = useRef(false);
  const leaveTimer = useRef<number | null>(null);
  const hoverRef = useRef(-1);
  hoverRef.current = hover;

  const cancelHoverLeave = useCallback(() => {
    if (leaveTimer.current !== null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
  }, []);

  const stateRef = useRef({ mode, region, highlight, scrub });
  stateRef.current = { mode, region, highlight, scrub };


  // Renderer lifecycle
  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const renderer = new GraphRenderer(canvas);
    rendererRef.current = renderer;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    renderer.setView({ reduced, day: app.theme === "day" });
    const ro = new ResizeObserver(() => {
      renderer.resize();
      const rect = stage.getBoundingClientRect();
      setStageSize({ w: rect.width, h: rect.height });
    });
    ro.observe(stage);
    return () => {
      ro.disconnect();
      renderer.stop();
      rendererRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !layout) return;
    renderer.setLayout(layout);
  }, [layout]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (active && layout) {
      renderer.resize();
      renderer.start();
    } else {
      renderer.stop();
    }
  }, [active, layout]);

  useEffect(() => {
    rendererRef.current?.setView({ mode, region, highlight, scrub, hover, day: app.theme === "day" });
  }, [mode, region, highlight, scrub, hover, app.theme]);

  useEffect(() => () => cancelHoverLeave(), [cancelHoverLeave]);

  // Reset transient states when the layout identity changes (vault switch).
  useEffect(() => {
    setMode("all");
    setRegion(-1);
    setNode(-1);
    setHighlight(null);
    setAskKind("");
    setAnswer(null);
    setHover(-1);
    setHoverPos(null);
    setScrub(1);
    setPlaying(false);
  }, [graph]);

  const clearIsolation = useCallback(() => {
    setMode("all");
    setRegion(-1);
    setNode(-1);
    setHighlight(null);
    setAskKind("");
    setAnswer(null);
  }, []);

  const selectRegion = useCallback((i: number) => {
    setMode((m) => {
      if (m === "region" && stateRef.current.region === i) {
        setRegion(-1);
        setHighlight(null);
        setAskKind("");
        setAnswer(null);
        return "all";
      }
      setRegion(i);
      setNode(-1);
      setHighlight(null);
      setAskKind("");
      setAnswer(null);
      return "region";
    });
  }, []);

  const focusNode = useCallback(
    (i: number) => {
      const n = layout?.nodes[i];
      if (!n) return;
      setMode("node");
      setNode(i);
      setRegion(-1);
      setAskKind("");
      setHighlight(new Set([i, ...n.adj]));
      setAnswer(null);
      setHover(-1);
      setHoverPos(null);
    },
    [layout],
  );

  const showAnswer = useCallback((kind: string, a: Answer, set: Set<number>) => {
    setMode("ask");
    setAskKind(kind);
    setRegion(-1);
    setNode(-1);
    setHighlight(set);
    setAnswer(a);
  }, []);

  const stats = useMemo(() => {
    if (!layout) return { bridge: 0, orphans: 0, alone: 0, fleeting: 0, permanent: 0 };
    const bridgeSet = new Set<number>();
    for (const e of layout.edges) {
      if (e.bridge) {
        bridgeSet.add(e.a);
        bridgeSet.add(e.b);
      }
    }
    let orphans = 0;
    let alone = 0;
    let fleeting = 0;
    let permanent = 0;
    for (const n of layout.nodes) {
      if (n.links + n.backlinks === 0) orphans++;
      if (n.adj.length === 0) alone++;
      if (n.state === "fleeting") fleeting++;
      if (n.state === "permanent") permanent++;
    }
    return { bridge: bridgeSet.size, orphans, alone, fleeting, permanent };
  }, [layout]);

  const samplesFrom = useCallback(
    (set: Set<number>, layoutNodes: LayoutNode[]): number[] => {
      const out: number[] = [];
      for (const i of set) {
        out.push(i);
        if (out.length === 3) break;
      }
      void layoutNodes;
      return out;
    },
    [],
  );

  const runAskKind = useCallback(
    (kind: "bridge" | "orphans" | "alone" | "fleeting" | "permanent") => {
      if (!layout) return;
      const t0 = performance.now();
      const set = new Set<number>();
      if (kind === "bridge") {
        for (const e of layout.edges) {
          if (e.bridge) {
            set.add(e.a);
            set.add(e.b);
          }
        }
      } else if (kind === "orphans") {
        for (const n of layout.nodes) if (n.links + n.backlinks === 0) set.add(n.i);
      } else if (kind === "alone") {
        for (const n of layout.nodes) if (n.adj.length === 0) set.add(n.i);
      } else {
        for (const n of layout.nodes) if (n.state === kind) set.add(n.i);
      }
      const count = set.size;
      const ms = Math.max(1, Math.round(performance.now() - t0));
      const copy: Record<string, { eyebrow: string; title: string; sub: string }> = {
        bridge: {
          eyebrow: "ANSWER · BRIDGES",
          title: `${fmt(count)} ${count === 1 ? "note holds" : "notes hold"} two regions together.`,
          sub: "Found by: links that cross a region boundary.",
        },
        orphans: {
          eyebrow: "ANSWER · ORPHANS",
          title: `${fmt(count)} ${count === 1 ? "note has" : "notes have"} no links yet.`,
          sub: "Found by: no incoming or outgoing links.",
        },
        alone: {
          eyebrow: "ANSWER · ON THEIR OWN",
          title: `${fmt(count)} ${count === 1 ? "note sits" : "notes sit"} on their own.`,
          sub: "Found by: no links to another note.",
        },
        fleeting: {
          eyebrow: "ANSWER · FLEETING",
          title: `${fmt(count)} ${count === 1 ? "note is" : "notes are"} still fleeting.`,
          sub: "Found by: lifecycle state = fleeting.",
        },
        permanent: {
          eyebrow: "ANSWER · PERMANENT",
          title: `${fmt(count)} ${count === 1 ? "note is" : "notes are"} permanent.`,
          sub: "Found by: lifecycle state = permanent.",
        },
      };
      showAnswer(kind, { ...copy[kind], meta: `${fmt(count)} results · ${ms} ms`, samples: samplesFrom(set, layout.nodes) }, set);
    },
    [layout, samplesFrom, showAnswer],
  );

  const runTextAsk = useCallback(
    async (q: string) => {
      const text = q.trim();
      if (!text || !layout) return;
      const lower = text.toLowerCase();
      if (/(join|bridge|cross|region)/.test(lower) && !/without|no /.test(lower)) {
        runAskKind("bridge");
        return;
      }
      if (/(orphan|nothing links|no links|unlinked)/.test(lower)) {
        runAskKind("orphans");
        return;
      }
      if (/(on their own|alone|isolated)/.test(lower)) {
        runAskKind("alone");
        return;
      }
      if (/fleeting/.test(lower)) {
        runAskKind("fleeting");
        return;
      }
      if (/permanent/.test(lower)) {
        runAskKind("permanent");
        return;
      }
      const t0 = performance.now();
      try {
        const hits = await app.backend.search(text, 60);
        const ms = Math.max(1, Math.round(performance.now() - t0));
        const set = new Set<number>();
        for (const h of hits) {
          const idx = layout.byId.get(h.note_id);
          if (idx !== undefined) set.add(idx);
        }
        showAnswer(
          "text",
          {
            eyebrow: "ANSWER · TEXT",
            title: `${fmt(hits.length)} ${hits.length === 1 ? "note matches" : "notes match"} “${text}”.`,
            sub: "Found by: title, tags and body text.",
            meta: `${fmt(hits.length)} results · ${ms} ms`,
            samples: samplesFrom(set, layout.nodes),
          },
          set,
        );
      } catch (e) {
        app.toast(`Search failed: ${String(e)}`, "error");
      }
    },
    [app, layout, runAskKind, samplesFrom, showAnswer],
  );

  // Playback of the time scrubber.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let start = 0;
    const from = stateRef.current.scrub >= 0.999 ? 0 : stateRef.current.scrub;
    const dur = Math.max(400, 5200 * (1 - from));
    const tick = (now: number) => {
      if (!start) start = now;
      const p = Math.min(1, (now - start) / dur);
      setScrub(from + (1 - from) * p);
      if (p >= 1) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  useEffect(() => {
    if (!active) setPlaying(false);
  }, [active]);

  // Keyboard map while Explore is the active surface.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (typing) {
        if (e.key === "Escape") (target as HTMLInputElement).blur();
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        askRef.current?.focus();
      } else if (e.key === "f" || e.key === "F") {
        clearIsolation();
      } else if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === "Escape") {
        clearIsolation();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, clearIsolation]);

  const onCanvasMove = (e: React.MouseEvent) => {
    const renderer = rendererRef.current;
    const stage = stageRef.current;
    if (!renderer || !stage) return;
    cancelHoverLeave();
    const idx = renderer.hitTest(e.clientX, e.clientY);
    if (idx !== hoverRef.current) setHover(idx);
    if (idx >= 0) {
      const rect = stage.getBoundingClientRect();
      setHoverPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    } else if (!hoverLocked.current) {
      setHoverPos(null);
    }
  };

  const onCanvasLeave = () => {
    if (hoverLocked.current) return;
    // Grace period so the pointer can travel from the node to the hover card
    // (and its Open / Focus buttons) without the card vanishing first.
    cancelHoverLeave();
    leaveTimer.current = window.setTimeout(() => {
      leaveTimer.current = null;
      if (hoverLocked.current) return;
      setHover(-1);
      setHoverPos(null);
    }, 280);
  };

  const setScrubFromClientX = (clientX: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    setScrub(clamp((clientX - rect.left) / rect.width, 0, 1));
  };

  const onTrackDown = (e: React.PointerEvent) => {
    e.preventDefault();
    setPlaying(false);
    setScrubFromClientX(e.clientX);
    const move = (ev: PointerEvent) => setScrubFromClientX(ev.clientX);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const nodes = layout?.nodes ?? [];
  const hoverNode = hover >= 0 ? nodes[hover] : null;
  const visibleCount = layout ? nodes.filter((n) => n.t <= scrub + 1e-6).length : 0;
  const scrubMs = layout ? layout.minCreated + (layout.maxCreated - layout.minCreated) * scrub : 0;
  const scrubDate = scrub >= 0.999 ? "Now" : new Date(scrubMs).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
  const isEmpty = !layout || layout.nodes.length === 0;

  const focusChip =
    mode === "region" && layout && region >= 0 && layout.regions[region]
      ? { label: "Region", name: layout.regions[region].name, count: layout.regions[region].count }
      : mode === "node" && nodes[node]
        ? { label: "Focused on", name: nodes[node].title, count: 0 }
        : null;

  const regionOfNode = (n: LayoutNode) => {
    if (!layout || n.region < 0) return "notes";
    return layout.regions[n.region]?.name ?? "notes";
  };

  return (
    <div className="explore-stage" ref={stageRef}>
      <canvas
        id="graphCanvas"
        ref={canvasRef}
        onMouseMove={onCanvasMove}
        onMouseLeave={onCanvasLeave}
        onClick={() => {
          if (hover >= 0 && nodes[hover]) app.openNote(nodes[hover].id);
        }}
        onDoubleClick={() => {
          if (hover >= 0 && nodes[hover]) app.openNote(nodes[hover].id);
        }}
        style={{ cursor: hover >= 0 ? "pointer" : "default" }}
      />
      <div className="graph-vignette" />

      {isEmpty ? (
        <div className="explore-empty">
          <div className="explore-empty-card">
            <p>Nothing to map yet. Write two notes and link them.</p>
            <button className="pill-ink" onClick={() => void app.newNote()}>
              New note
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="ex-top">
            <div className="askbar">
              <Icon name="search" size={16} />
              <input
                ref={askRef}
                type="text"
                placeholder='Ask your graph — e.g. "permanent notes without a source"'
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void runTextAsk(query);
                }}
              />
              <kbd>/</kbd>
              <button className="pill-ink" onClick={() => void runTextAsk(query)}>
                Ask
              </button>
            </div>
            <div className="ex-tools">
              <button className="glass-btn" title="Frame all (F)" aria-label="Frame graph" onClick={clearIsolation}>
                <Icon name="frame" size={15} />
              </button>
              <button className="glass-btn" title="Graph options — overlays and export land with the W3 renderer" aria-label="More" onClick={() => app.toast("Graph options — colour by state, overlays, export land with the W3 renderer")}>
                <Icon name="more" size={15} />
              </button>
            </div>
          </div>

          <div className="chips">
            <button className={`chip ${mode === "ask" && askKind === "bridge" ? "on" : ""}`} onClick={() => runAskKind("bridge")}>
              What joins my regions? <b>{fmt(stats.bridge)}</b>
            </button>
            <button className={`chip ${mode === "ask" && askKind === "orphans" ? "on" : ""}`} onClick={() => runAskKind("orphans")}>
              Notes nothing links to <b>{fmt(stats.orphans)}</b>
            </button>
            <button className={`chip ${mode === "ask" && askKind === "alone" ? "on" : ""}`} onClick={() => runAskKind("alone")}>
              Notes on their own <b>{fmt(stats.alone)}</b>
            </button>
          </div>

          <div className="regions">
            <div className="regions-eyebrow">
              REGIONS <i /> <b>{fmt(nodes.length)}</b> NOTES
            </div>
            <div>
              {layout?.regions.map((reg, i) => (
                <button key={reg.name} className={`region ${mode === "region" && region === i ? "on" : ""}`} onClick={() => selectRegion(i)}>
                  <i style={{ ["--c" as string]: reg.color }} />
                  <span>{reg.name}</span>
                  <em>{fmt(reg.count)}</em>
                </button>
              ))}
            </div>
          </div>

          {focusChip && (
            <div className="focus-chip show">
              <span>
                {focusChip.label} · <b>{focusChip.name}</b>
                {focusChip.count > 0 && (
                  <>
                    {" "}
                    <span className="mono" style={{ color: "var(--faint)", fontSize: 11 }}>
                      {focusChip.count} notes
                    </span>
                  </>
                )}
              </span>
              <button aria-label="Clear focus" onClick={clearIsolation}>
                <Icon name="close" size={9} />
              </button>
            </div>
          )}

          {answer && (
            <div className="answer-card show">
              <div className="ac-eyebrow">
                <i />
                <span>{answer.eyebrow}</span>
              </div>
              <div className="ac-title">{answer.title}</div>
              <div className="ac-sub">{answer.sub}</div>
              <div className="ac-list">
                {answer.samples.map((i) => {
                  const n = nodes[i];
                  if (!n) return null;
                  return (
                    <button key={i} className="ac-item" onClick={() => app.openNote(n.id)}>
                      <i style={{ ["--c" as string]: n.color }} />
                      <span>{n.title}</span>
                    </button>
                  );
                })}
              </div>
              <div className="ac-foot">
                <span>{answer.meta}</span>
                <button className="ac-clear" onClick={clearIsolation}>
                  Clear <kbd>Esc</kbd>
                </button>
              </div>
            </div>
          )}

          {hoverNode && hoverPos && (
            <div
              className="hover-card show"
              style={{
                left: clamp(hoverPos.x + 18, 12, Math.max(12, stageSize.w - 318)),
                top: clamp(hoverPos.y + 18, 12, Math.max(12, stageSize.h - 230)),
              }}
              onMouseEnter={() => {
                cancelHoverLeave();
                hoverLocked.current = true;
              }}
              onMouseLeave={() => {
                hoverLocked.current = false;
                cancelHoverLeave();
                setHover(-1);
                setHoverPos(null);
              }}
            >
              <div className="hc-top">
                <span className="state-chip" data-s={STATE_HUE[hoverNode.state]}>
                  <i />
                  <span>{STATE_LABEL[hoverNode.state]}</span>
                </span>
                <span className="hc-path">{regionOfNode(hoverNode)}</span>
              </div>
              <div className="hc-title">{hoverNode.title}</div>
              <div className="hc-meta">
                {hoverNode.backlinks} backlinks · {hoverNode.links} links · edited {timeAgo(hoverNode.updatedMs)}
              </div>
              {hoverNode.tags.length > 0 && (
                <div className="hc-tags">
                  {hoverNode.tags.slice(0, 4).map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
              )}
              <div className="hc-foot">
                <button className="pill-ink" onClick={() => app.openNote(hoverNode.id)}>
                  Open ↵
                </button>
                <button className="pill-ghost" onClick={() => focusNode(hoverNode.i)}>
                  Focus
                </button>
                <span className="hc-hint">
                  <kbd>F</kbd> frame
                </span>
              </div>
            </div>
          )}

          <div className="scrub">
            <button className="play" title="Play time (Space)" aria-label={playing ? "Pause time" : "Play time"} onClick={() => setPlaying((p) => !p)}>
              <Icon name={playing ? "pause" : "play"} size={10} />
            </button>
            <div
              className="track"
              ref={trackRef}
              role="slider"
              aria-label="Time scrubber"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(scrub * 100)}
              tabIndex={0}
              onPointerDown={onTrackDown}
            >
              <div className="fill" style={{ width: `${scrub * 100}%` }} />
              <div className="knob" style={{ left: `${scrub * 100}%` }} />
            </div>
            <div className="scrub-read">
              <b>{scrubDate}</b> · {fmt(visibleCount)} notes
            </div>
          </div>

          <div className="keyhints ex-hints">
            <span>
              <kbd>/</kbd> ask
            </span>
            <span>
              <kbd>F</kbd> frame
            </span>
            <span>
              <kbd>Space</kbd> time
            </span>
            <span>
              <kbd>Esc</kbd> clear
            </span>
          </div>
          <div className="ex-renderer-note" title="The W3 graph renderer replaces this Canvas2D preview with the WebGL2 additive renderer">
            Canvas2D preview · W3 swaps in WebGL2
          </div>
        </>
      )}
    </div>
  );
}
