import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./../graph/explore.css";
import type { LayoutNode } from "../graph/layout";
import { useGraphLayout } from "../graph/useLayout";
import { useGraphRenderer } from "../graph/useGraphRenderer";
import { DEFAULT_OPTIONS, type GraphMode, type GraphOptions, type GraphViewState } from "../graph/view";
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
  const toast = app.toast;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvas2dRef = useRef<HTMLCanvasElement | null>(null);
  const canvas3dRef = useRef<HTMLCanvasElement | null>(null);
  const labelsRef = useRef<HTMLCanvasElement | null>(null);
  const noteRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef<HTMLDivElement | null>(null);
  const askRef = useRef<HTMLInputElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ right: number; top: number }>({ right: 24, top: 74 });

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
  const [stageSize, setStageSize] = useState({ w: 1200, h: 834 });
  const [graphMode, setGraphModeState] = useState<GraphMode>("3d");
  const [graphOpts, setGraphOpts] = useState<GraphOptions>(DEFAULT_OPTIONS);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const hoverLocked = useRef(false);
  const hoverClearTimer = useRef(0);
  const cancelHoverClear = useCallback(() => {
    if (hoverClearTimer.current) {
      window.clearTimeout(hoverClearTimer.current);
      hoverClearTimer.current = 0;
    }
  }, []);
  useEffect(() => cancelHoverClear, [cancelHoverClear]);
  const hoverRef = useRef(-1);
  hoverRef.current = hover;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const graphModeRef = useRef(graphMode);
  graphModeRef.current = graphMode;
  const fallbackNotified = useRef(false);
  const glOkRef = useRef(true);

  const stateRef = useRef({ mode, region, highlight, scrub });
  stateRef.current = { mode, region, highlight, scrub };

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);

  const clearIsolation = useCallback(() => {
    setMode("all");
    setRegion(-1);
    setNode(-1);
    setHighlight(null);
    setAskKind("");
    setAnswer(null);
    setHover(-1);
    setHoverPos(null);
  }, []);

  const focusNode = useCallback(
    (i: number) => {
      const n = layoutRef.current?.nodes[i];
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
    [],
  );

  const setGraphMode = useCallback(
    (next: GraphMode) => {
      if (next === "3d" && !glOkRef.current) {
        toast("WebGL2 unavailable — staying on the 2D map");
        return;
      }
      setGraphModeState((prev) => (prev === next ? prev : next));
      setHover(-1);
      setHoverPos(null);
    },
    [toast],
  );

  const resetView = useCallback(() => {
    rendererRef.current?.resetView(false);
  }, []);

  const selectRegion = useCallback((i: number) => {
    if (stateRef.current.mode === "region" && stateRef.current.region === i) {
      clearIsolation();
      rendererRef.current?.resetView(true);
      return;
    }
    const reg = layoutRef.current?.regions[i];
    if (!reg) return;
    setMode("region");
    setRegion(i);
    setNode(-1);
    setHighlight(null);
    setAskKind("");
    setAnswer(null);
    setHover(-1);
    setHoverPos(null);
    rendererRef.current?.flyToRegion(i);
  }, [clearIsolation]);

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

  const samplesFrom = useCallback((set: Set<number>): number[] => {
    const out: number[] = [];
    for (const i of set) {
      out.push(i);
      if (out.length === 3) break;
    }
    return out;
  }, []);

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
      showAnswer(kind, { ...copy[kind], meta: `${fmt(count)} results · ${ms} ms`, samples: samplesFrom(set) }, set);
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
            samples: samplesFrom(set),
          },
          set,
        );
      } catch (e) {
        toast(`Search failed: ${String(e)}`, "error");
      }
    },
    [app.backend, layout, runAskKind, samplesFrom, showAnswer, toast],
  );

  const setScrubValue = useCallback((v: number) => {
    let next = clamp(v, 0.06, 1);
    if (next > 0.985) next = 1;
    setScrub(next);
  }, []);

  // Playback of the time scrubber (Space taps play/pause via the renderer).
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let start = 0;
    const from = stateRef.current.scrub >= 0.999 ? 0 : stateRef.current.scrub;
    const dur = Math.max(400, 5200 * (1 - from));
    const tick = (now: number) => {
      if (!start) start = now;
      const p = Math.min(1, (now - start) / dur);
      setScrubValue(from + (1 - from) * p);
      if (p >= 1) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, setScrubValue]);

  useEffect(() => {
    if (!active) setPlaying(false);
  }, [active]);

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

  // Menu closes on outside pointerdown.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && (t.closest(".graph-menu") || t.closest("#moreBtn"))) return;
      setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [menuOpen]);

  // Stage size for hover-card clamping.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) setStageSize({ w: rect.width, h: rect.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  const view = useMemo<GraphViewState>(
    () => ({
      mode,
      region,
      focus: mode === "node" ? node : -1,
      highlight,
      scrub,
      hover,
      day: app.theme === "day",
      reduced,
    }),
    [mode, region, node, highlight, scrub, hover, app.theme, reduced],
  );

  const callbacks = {
    onHover: (i: number, pos: { x: number; y: number } | null) => {
      if (i < 0) {
        // Leave grace: the card sits a few px off the node, so a pointer on
        // its way to the card crosses empty canvas first.
        if (hoverLocked.current || hoverClearTimer.current) return;
        hoverClearTimer.current = window.setTimeout(() => {
          hoverClearTimer.current = 0;
          if (hoverLocked.current) return;
          setHover(-1);
          setHoverPos(null);
        }, 260);
        return;
      }
      cancelHoverClear();
      hoverLocked.current = false;
      setHover(i);
      setHoverPos(pos);
    },
    onClickNode: (i: number) => {
      const n = layoutRef.current?.nodes[i];
      if (!n) return;
      focusNode(i);
      app.openNote(n.id);
    },
    onClearIsolation: () => clearIsolation(),
    onFlyIn: (i: number) => {
      const n = layoutRef.current?.nodes[i];
      focusNode(i);
      if (n) toast(`Flying in · ${n.title}`);
    },
    onReset: (silent: boolean) => {
      clearIsolation();
      if (!silent) {
        const count = layoutRef.current?.nodes.length ?? 0;
        toast(graphModeRef.current === "2d" ? `Framed all · ${fmt(count)} notes` : "Camera reset · yaw 0.6 · pitch −0.32 · dist 820");
      }
    },
    onSpaceTap: () => setPlaying((p) => !p),
    onFallback: () => {
      if (fallbackNotified.current) return;
      fallbackNotified.current = true;
      setGraphModeState("2d");
      toast("WebGL2 unavailable — staying on the 2D map");
    },
  };

  const { rendererRef, glOk } = useGraphRenderer({
    stageRef,
    canvas2dRef,
    canvas3dRef,
    labelsRef,
    noteRef,
    zoomRef,
    layout,
    active,
    mode: graphMode,
    view,
    options: graphOpts,
    callbacks,
  });

  glOkRef.current = glOk;

  // WebGL2 unavailable at boot → stay on 2D and say so once.
  useEffect(() => {
    if (!glOk && graphMode === "3d") {
      setGraphModeState("2d");
      if (!fallbackNotified.current) {
        fallbackNotified.current = true;
        toast("WebGL2 unavailable — staying on the 2D map");
      }
    }
  }, [glOk, graphMode, toast]);

  // Keyboard map while Explore is the active surface. Space (play/pause or
  // Space-drag pan) is owned by the renderer.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (typing) {
        if (e.key === "Escape") (target as HTMLInputElement).blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        askRef.current?.focus();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        rendererRef.current?.resetView(false);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        rendererRef.current?.zoomStep(1.2);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        rendererRef.current?.zoomStep(1 / 1.2);
      } else if (e.key === "1") {
        e.preventDefault();
        setGraphMode("2d");
      } else if (e.key === "2") {
        e.preventDefault();
        setGraphMode("3d");
      } else if (e.key === "Escape") {
        if (menuOpen) {
          setMenuOpen(false);
          return;
        }
        clearIsolation();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, clearIsolation, menuOpen, rendererRef, setGraphMode]);

  const setScrubFromClientX = (clientX: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    setScrubValue((clientX - rect.left) / rect.width);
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

  const exportPng = () => {
    const url = rendererRef.current?.exportPng();
    setMenuOpen(false);
    if (!url) {
      toast("Export failed — canvas is not readable", "error");
      return;
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = `aswattha-graph-${graphMode}.png`;
    a.click();
    toast(`Exported aswattha-graph-${graphMode}.png`);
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

  let hoverLeft = 0;
  let hoverTop = 0;
  if (hoverPos) {
    hoverLeft = hoverPos.x + 20;
    if (hoverLeft + 314 > stageSize.w - 12) hoverLeft = hoverPos.x - 324;
    hoverLeft = clamp(hoverLeft, 12, Math.max(12, stageSize.w - 316));
    hoverTop = clamp(hoverPos.y - 46, 112, Math.max(112, stageSize.h - 250));
  }

  return (
    <div className="explore-stage" ref={stageRef}>
      <canvas id="graph2d" ref={canvas2dRef} className={`graph-canvas ${graphMode === "2d" ? "show" : ""}`} />
      <canvas id="graph3d" ref={canvas3dRef} className={`graph-canvas ${graphMode === "3d" && glOk ? "show" : ""}`} />
      <canvas id="graphLabels" ref={labelsRef} className="graph-labels" />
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
              <div className="view-toggle" id="viewToggle" role="group" aria-label="Graph view">
                <button data-mode="2d" title="2D map (1)" className={graphMode === "2d" ? "on" : ""} onClick={() => setGraphMode("2d")}>
                  2D
                </button>
                <button data-mode="3d" title="3D view (2)" className={graphMode === "3d" ? "on" : ""} onClick={() => setGraphMode("3d")}>
                  3D
                </button>
              </div>
              <button className="glass-btn" id="frameBtn" title="Frame all (F)" aria-label="Frame graph" onClick={resetView}>
                <Icon name="frame" size={15} />
              </button>
              <button
                ref={moreRef}
                className="glass-btn"
                id="moreBtn"
                title="Graph options"
                aria-label="Graph options"
                aria-expanded={menuOpen}
                onClick={() => {
                  const stage = stageRef.current;
                  const btn = moreRef.current;
                  if (stage && btn) {
                    const sr = stage.getBoundingClientRect();
                    const br = btn.getBoundingClientRect();
                    setMenuPos({ right: Math.max(12, Math.round(sr.right - br.right)), top: Math.round(br.bottom - sr.top + 8) });
                  }
                  setMenuOpen((v) => !v);
                }}
              >
                <Icon name="more" size={15} />
              </button>
            </div>
          </div>

          {menuOpen && (
            <div className="graph-menu" id="graphMenu" role="menu" aria-label="Graph options" style={{ right: menuPos.right, top: menuPos.top }}>
              <div className="pop-title">Graph options</div>
              <div className="pop-row">
                <span>Colour by</span>
                <div className="seg" id="gmColour">
                  <button className={graphOpts.colourBy === "region" ? "on" : ""} onClick={() => setGraphOpts((o) => ({ ...o, colourBy: "region" }))}>
                    Region
                  </button>
                  <button className={graphOpts.colourBy === "state" ? "on" : ""} onClick={() => setGraphOpts((o) => ({ ...o, colourBy: "state" }))}>
                    State
                  </button>
                </div>
              </div>
              <div className="pop-row">
                <span>Labels</span>
                <div className="seg" id="gmLabels">
                  {(["auto", "always", "off"] as const).map((l) => (
                    <button key={l} className={graphOpts.labels === l ? "on" : ""} onClick={() => setGraphOpts((o) => ({ ...o, labels: l }))}>
                      {l === "auto" ? "Auto" : l === "always" ? "Always" : "Off"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="pop-row">
                <span>Edges</span>
                <button
                  className="switch"
                  role="switch"
                  aria-label="Edges"
                  aria-checked={graphOpts.edges}
                  onClick={() => setGraphOpts((o) => ({ ...o, edges: !o.edges }))}
                />
              </div>
              <div className="pop-row">
                <span>Fresh rings</span>
                <button
                  className="switch"
                  role="switch"
                  aria-label="Fresh rings"
                  aria-checked={graphOpts.rings}
                  onClick={() => setGraphOpts((o) => ({ ...o, rings: !o.rings }))}
                />
              </div>
              <div className="pop-sep" />
              <button className="pop-item" id="gmExport" onClick={exportPng}>
                <Icon name="save" size={13} />
                <span>Export PNG</span>
                <span className="pi-r">{graphMode.toUpperCase()}</span>
              </button>
              <button
                className="pop-item"
                id="gmReset"
                onClick={() => {
                  setMenuOpen(false);
                  resetView();
                }}
              >
                <Icon name="frame" size={13} />
                <span>Reset view</span>
                <span className="pi-r">F</span>
              </button>
            </div>
          )}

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
                    <button
                      key={i}
                      className="ac-item"
                      onClick={() => {
                        focusNode(i);
                        app.openNote(n.id);
                      }}
                    >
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
                left: hoverLeft,
                top: hoverTop,
              }}
              onMouseEnter={() => {
                cancelHoverClear();
                hoverLocked.current = true;
              }}
              onMouseLeave={() => {
                hoverLocked.current = false;
                cancelHoverClear();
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

          <div className="zoom-ctl" aria-label="Zoom controls">
            <button title="Zoom in (+)" onClick={() => rendererRef.current?.zoomStep(1.2)}>
              +
            </button>
            <button title="Zoom out (−)" onClick={() => rendererRef.current?.zoomStep(1 / 1.2)}>
              −
            </button>
            <button title="Fit (F)" aria-label="Fit" onClick={resetView}>
              <Icon name="frame" size={13} />
            </button>
            <div className="zread" ref={zoomRef} />
          </div>

          <div className="keyhints ex-hints">
            {graphMode === "2d" ? (
              <>
                <span>
                  <kbd>drag</kbd> pan
                </span>
                <span>
                  <kbd>scroll</kbd> zoom
                </span>
                <span>
                  <kbd>dbl-click</kbd> zoom in
                </span>
                <span>
                  <kbd>F</kbd> fit
                </span>
              </>
            ) : (
              <>
                <span>
                  <kbd>drag</kbd> orbit
                </span>
                <span>
                  <kbd>right-drag</kbd> pan
                </span>
                <span>
                  <kbd>scroll</kbd> zoom
                </span>
                <span>
                  <kbd>dbl-click</kbd> fly in
                </span>
                <span>
                  <kbd>F</kbd> frame
                </span>
              </>
            )}
          </div>
          <div className="ex-renderer-note" ref={noteRef} title="Live renderer readout" />
        </>
      )}
    </div>
  );
}
