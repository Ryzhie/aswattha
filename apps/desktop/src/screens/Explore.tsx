import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./../graph/explore.css";
import "../styles/concepts.css";
import { buildTheme, paletteHex, roleHex, ROLE_CONCEPT, ROLE_IDS, ROLE_NAMES, ROLE_OUTPUT, ROLE_SOURCE } from "../graph/color";
import type { LayoutNode } from "../graph/layout";
import { useGraphLayout } from "../graph/useLayout";
import { useGraphRenderer } from "../graph/useGraphRenderer";
import { DEFAULT_OPTIONS, type GraphMode, type GraphOptions, type GraphViewState, type LayoutMode } from "../graph/view";
import { clamp, fmt, STATE_HUE, STATE_LABEL, timeAgo } from "../lib/format";
import { normalizeTag } from "../lib/tags";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";
import { displayMeta, isInferred, relationSentence } from "../zettel/relationModel";
import { conceptCss } from "../lib/concepts";
import { Button, Chip, IconButton, Seg } from "../ui";
import { Dither, StatLine } from "../components/Undertone";
import "../styles/relations.css";
import "../styles/surfaces.css";

interface Answer {
  eyebrow: string;
  title: string;
  sub: string;
  meta: string;
  samples: number[];
}

type Mode = "all" | "region" | "node" | "ask" | "role" | "tag";

/** A branch leader (W70): a real node of a branch, named with the sidebar's count. */
interface BranchLead {
  name: string;
  count: number;
  /** the node the dot sits on */
  x: number;
  y: number;
  /** the caption's corner in the right lane */
  tx: number;
  ty: number;
}

const ROLE_TITLES = ["Trunk & branches — concept streams", "Roots — sources & literature streams", "Leaves — outputs (evergreen, published pieces)"];
const ROLE_COLOUR_IDS = [ROLE_CONCEPT, ROLE_SOURCE, ROLE_OUTPUT];

export function Explore({ active }: { active: boolean }) {
  const app = useApp();
  const [graphOpts, setGraphOpts] = useState<GraphOptions>(DEFAULT_OPTIONS);
  const layout = useGraphLayout(graphOpts.layout);
  const { graph } = app;
  const toast = app.toast;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const leadsElRef = useRef<HTMLDivElement | null>(null);
  const refreshLeadsRef = useRef<() => void>(() => {});
  const leadTimerRef = useRef<number | null>(null);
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
  const [promoting, setPromoting] = useState(false);
  const [promoteName, setPromoteName] = useState("");
  const [promoteSel, setPromoteSel] = useState<Set<string>>(() => new Set());
  const concepts = app.concepts;
  const suggestions = app.conceptSuggestions;
  const noteById = useMemo(() => new Map(app.notes.map((n) => [n.id, n])), [app.notes]);
  const openNode = useCallback(
    (id: string) => {
      if (id.startsWith("concept:")) app.openConcept(id.slice("concept:".length));
      else app.openNote(id);
    },
    [app],
  );
  const togglePromote = useCallback((id: string) => {
    setPromoteSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const createBranch = useCallback(async () => {
    if (promoteSel.size < 2) return;
    const created = await app.conceptPromote(promoteName.trim() || null, [...promoteSel]);
    if (created) {
      setPromoting(false);
      setPromoteName("");
      setPromoteSel(new Set());
    }
  }, [app, promoteName, promoteSel]);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const tagFilterRef = useRef<string | null>(null);
  const [region, setRegion] = useState(-1);
  const [roleSel, setRoleSel] = useState(-1);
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
  const [menuOpen, setMenuOpen] = useState(false);
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [pinned, setPinned] = useState(-1);
  const hoverRef = useRef(-1);
  hoverRef.current = hover;
  const roleSelRef = useRef(-1);
  roleSelRef.current = roleSel;
  const askKindRef = useRef("");
  askKindRef.current = askKind;
  const highlightRef = useRef<Set<number> | null>(null);
  highlightRef.current = highlight;
  const filterHits = useRef<number[]>([]);
  const hoverPosRef = useRef<{ x: number; y: number } | null>(null);
  hoverPosRef.current = hoverPos;
  const pinnedRef = useRef(-1);
  pinnedRef.current = pinned;
  const hoverCardRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const hitRef = useRef(-1);
  const intentTimer = useRef(0);
  const intentNode = useRef(-1);
  const closeTimer = useRef(0);
  const nodePosRef = useRef<{ x: number; y: number } | null>(null);
  const nodePositions = useRef(new Map<number, { x: number; y: number }>());

  const clearHoverTimers = useCallback(() => {
    if (intentTimer.current) {
      window.clearTimeout(intentTimer.current);
      intentTimer.current = 0;
    }
    if (closeTimer.current) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = 0;
    }
    intentNode.current = -1;
  }, []);
  useEffect(() => clearHoverTimers, [clearHoverTimers]);

  const cancelHoverClose = useCallback(() => {
    if (closeTimer.current) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = 0;
    }
  }, []);

  const hideHover = useCallback(() => {
    clearHoverTimers();
    pinnedRef.current = -1;
    setPinned(-1);
    setHover(-1);
    setHoverPos(null);
    nodePosRef.current = null;
  }, [clearHoverTimers]);

  const scheduleHoverClose = useCallback(
    (ms: number) => {
      if (pinnedRef.current >= 0) return;
      cancelHoverClose();
      closeTimer.current = window.setTimeout(() => {
        closeTimer.current = 0;
        if (pinnedRef.current < 0 && hoverRef.current >= 0) hideHover();
      }, ms);
    },
    [cancelHoverClose, hideHover],
  );

  const pinHover = useCallback(
    (i: number) => {
      if (i < 0) return;
      clearHoverTimers();
      pinnedRef.current = i;
      setPinned(i);
      // A tap (or long-press) on a touchscreen has no mouse hover first, so
      // ask the renderer where the node is when no position is cached yet.
      const pos = nodePositions.current.get(i) ?? nodePosRef.current ?? rendererRef.current?.nodeScreenPosition(i) ?? null;
      if (pos) {
        nodePosRef.current = pos;
        setHoverPos(pos);
      }
      setHover(i);
    },
    [clearHoverTimers],
  );

  const inHoverCorridor = useCallback((px: number, py: number): boolean => {
    const card = hoverCardRef.current;
    const stage = stageRef.current;
    const nodePos = hoverPosRef.current;
    if (!card || !stage || !nodePos) return false;
    const vr = stage.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    const cx = cr.left - vr.left;
    const cy = cr.top - vr.top;
    const cw = cr.width;
    const ch = cr.height;
    if (px >= cx - 6 && px <= cx + cw + 6 && py >= cy - 6 && py <= cy + ch + 6) return true;
    const mx = cx + cw / 2;
    const my = cy + ch / 2;
    const dx = mx - nodePos.x;
    const dy = my - nodePos.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = clamp(((px - nodePos.x) * dx + (py - nodePos.y) * dy) / len2, 0, 1);
    const qx = nodePos.x + dx * t;
    const qy = nodePos.y + dy * t;
    return Math.hypot(px - qx, py - qy) < 46;
  }, []);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const graphModeRef = useRef(graphMode);
  graphModeRef.current = graphMode;
  const fallbackNotified = useRef(false);
  const glOkRef = useRef(true);

  const stateRef = useRef({ mode, region, node, highlight, scrub });
  stateRef.current = { mode, region, node, highlight, scrub };
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;
  const hoverLinksRef = useRef(0);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);

  const clearIsolation = useCallback(() => {
    setMode("all");
    tagFilterRef.current = null;
    setTagFilter(null);
    setRegion(-1);
    setRoleSel(-1);
    setNode(-1);
    setHighlight(null);
    setAskKind("");
    setAnswer(null);
    filterHits.current = [];
    hideHover();
  }, [hideHover]);

  const focusNode = useCallback(
    (i: number, keepHover = false) => {
      const n = layoutRef.current?.nodes[i];
      if (!n) return;
      tagFilterRef.current = null;
      setTagFilter(null);
      setMode("node");
      setNode(i);
      setRegion(-1);
      setRoleSel(-1);
      setAskKind("");
      setHighlight(new Set([i, ...n.adj]));
      setAnswer(null);
      if (!keepHover) hideHover();
    },
    [hideHover],
  );

  const setGraphMode = useCallback(
    (next: GraphMode) => {
      if (next === "3d" && !glOkRef.current) {
        toast("WebGL2 unavailable — staying on the 2D map");
        return;
      }
      setGraphModeState((prev) => (prev === next ? prev : next));
      hideHover();
    },
    [hideHover, toast],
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
    tagFilterRef.current = null;
    setTagFilter(null);
    setMode("region");
    setRegion(i);
    setRoleSel(-1);
    setNode(-1);
    setHighlight(null);
    setAskKind("");
    setAnswer(null);
    hideHover();
    rendererRef.current?.flyToRegion(i);
  }, [clearIsolation, hideHover]);

  const selectRole = useCallback(
    (roleId: number) => {
      if (stateRef.current.mode === "role" && roleSelRef.current === roleId) {
        clearIsolation();
        return;
      }
      const set = new Set<number>();
      for (const n of layoutRef.current?.nodes ?? []) if (n.role === ROLE_IDS[roleId]) set.add(n.i);
      setMode("role");
      setRoleSel(roleId);
      setRegion(-1);
      setNode(-1);
      setAskKind("");
      setAnswer(null);
      setHighlight(set);
      hideHover();
    },
    [clearIsolation, hideHover],
  );

  const chooseLayout = useCallback(
    (next: LayoutMode) => {
      setGraphOpts((o) => (o.layout === next ? o : { ...o, layout: next, colourBy: next === "force" ? "region" : "role" }));
      clearIsolation();
      setQuery("");
    },
    [clearIsolation],
  );

  // Walk the graph: follow a bond in the card to its note, pinning that note's
  // card and isolating its neighbourhood.
  const walkTo = useCallback(
    (j: number) => {
      const n = layoutRef.current?.nodes[j];
      if (!n) return;
      focusNode(j, true);
      pinHover(j);
      const pos = rendererRef.current?.nodeScreenPosition(j) ?? nodePositions.current.get(j);
      if (pos) {
        nodePositions.current.set(j, pos);
        nodePosRef.current = pos;
        setHoverPos(pos);
      }
    },
    [focusNode, pinHover],
  );

  const showAnswer = useCallback((kind: string, a: Answer, set: Set<number>) => {
    tagFilterRef.current = null;
    setTagFilter(null);
    setMode("ask");
    setAskKind(kind);
    setRegion(-1);
    setRoleSel(-1);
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

  // Tag filter: isolate every node carrying the tag (frontmatter or inline
  // #hashtag) and show the matching notes. Driven by the sidebar Tags panel
  // and the note chip menu through `aswattha:graph-filter`.
  const applyTagFilter = useCallback(
    (raw: string | null) => {
      const tag = raw ? normalizeTag(raw) : null;
      if (!tag) {
        clearIsolation();
        return;
      }
      tagFilterRef.current = tag;
      setTagFilter(tag);
      setQuery("");
      const lay = layoutRef.current;
      if (!lay) return;
      const t0 = performance.now();
      const set = new Set<number>();
      for (const n of lay.nodes) {
        if (n.tags.some((t) => normalizeTag(t) === tag)) set.add(n.i);
      }
      const ms = Math.max(1, Math.round(performance.now() - t0));
      setMode("tag");
      setRegion(-1);
      setNode(-1);
      setAskKind("tag");
      setHighlight(set);
      setAnswer({
        eyebrow: `TAG · #${tag}`,
        title: `${fmt(set.size)} ${set.size === 1 ? "stream carries" : "streams carry"} #${tag}.`,
        sub: "Found by: frontmatter tags and inline #hashtags.",
        meta: `${fmt(set.size)} results · ${ms} ms`,
        samples: samplesFrom(set),
      });
      hideHover();
    },
    [clearIsolation, hideHover, samplesFrom],
  );

  const roleCounts = useMemo(() => {
    const counts = [0, 0, 0];
    if (layout) {
      for (const n of layout.nodes) {
        const k = ROLE_IDS.indexOf(n.role);
        if (k >= 0) counts[k]++;
      }
    }
    return counts;
  }, [layout]);

  // Live search: typing in the ask bar filters the graph as you type.
  useEffect(() => {
    if (!layout) return;
    const q = query.trim().toLowerCase();
    if (!q) {
      if (stateRef.current.mode === "ask" && askKindRef.current === "filter") clearIsolation();
      filterHits.current = [];
      return;
    }
    const timer = window.setTimeout(() => {
      const tokens = q.split(/\s+/).filter(Boolean);
      const hits: { i: number; rank: number }[] = [];
      for (const n of layout.nodes) {
        const reg = n.region >= 0 ? layout.regions[n.region]?.name ?? "" : "";
        const hay = `${n.title} ${n.path} ${n.tags.join(" ")} ${n.state} ${reg}`.toLowerCase();
        if (!tokens.every((tok) => hay.includes(tok))) continue;
        const title = n.title.toLowerCase();
        const rank = title === q ? 0 : title.startsWith(q) ? 1 : title.includes(q) ? 2 : 3;
        hits.push({ i: n.i, rank });
      }
      hits.sort((a, b) => a.rank - b.rank || layout.nodes[b.i].degree - layout.nodes[a.i].degree || a.i - b.i);
      filterHits.current = hits.map((h) => h.i);
      setMode("ask");
      setAskKind("filter");
      setRegion(-1);
      setRoleSel(-1);
      setNode(-1);
      setHighlight(new Set(filterHits.current));
      setAnswer(null);
      hideHover();
    }, 110);
    return () => window.clearTimeout(timer);
  }, [query, layout, clearIsolation, hideHover]);

  // "Show in Canopy" from a note: focus that note's neighbourhood and frame it.
  useEffect(() => {
    if (!active || !layout || !app.canopyFocus) return;
    const req = app.canopyFocus;
    const idx = layout.byId.get(req.id);
    app.clearCanopyFocus();
    if (idx === undefined) return;
    setQuery("");
    focusNode(idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, layout, app.canopyFocus]);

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
          title: `${fmt(count)} ${count === 1 ? "stream holds" : "streams hold"} two regions together.`,
          sub: "Found by: links that cross a region boundary.",
        },
        orphans: {
          eyebrow: "ANSWER · ORPHANS",
          title: `${fmt(count)} ${count === 1 ? "stream has" : "streams have"} no links yet.`,
          sub: "Found by: no incoming or outgoing links.",
        },
        alone: {
          eyebrow: "ANSWER · ON THEIR OWN",
          title: `${fmt(count)} ${count === 1 ? "stream sits" : "streams sit"} on their own.`,
          sub: "Found by: no links to another note.",
        },
        fleeting: {
          eyebrow: "ANSWER · FLEETING",
          title: `${fmt(count)} ${count === 1 ? "stream is" : "streams are"} still fleeting.`,
          sub: "Found by: lifecycle state = fleeting.",
        },
        permanent: {
          eyebrow: "ANSWER · PERMANENT",
          title: `${fmt(count)} ${count === 1 ? "stream is" : "streams are"} permanent.`,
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
            title: `${fmt(hits.length)} ${hits.length === 1 ? "stream matches" : "streams match"} “${text}”.`,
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
    hideHover();
    setScrub(1);
    setPlaying(false);
  }, [graph, hideHover]);

  // External tag filter requests (sidebar Tags panel, note chip menu).
  useEffect(() => {
    const onFilter = (e: Event) => {
      const detail = (e as CustomEvent<{ tag?: string | null }>).detail;
      applyTagFilter(detail?.tag ?? null);
    };
    const onClear = () => applyTagFilter(null);
    window.addEventListener("aswattha:graph-filter", onFilter);
    window.addEventListener("aswattha:graph-filter-clear", onClear);
    return () => {
      window.removeEventListener("aswattha:graph-filter", onFilter);
      window.removeEventListener("aswattha:graph-filter-clear", onClear);
    };
  }, [applyTagFilter]);

  // Re-apply a pending/active tag filter once the layout exists (or refreshes
  // after a tag rename/delete).
  useEffect(() => {
    if (layout && tagFilterRef.current) applyTagFilter(tagFilterRef.current);
  }, [layout, applyTagFilter]);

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
      edgeAsk: mode === "ask" && askKind === "bridge" ? "bridges" : null,
      cardOpen: pinned >= 0,
    }),
    [mode, region, node, highlight, scrub, hover, app.theme, reduced, askKind, pinned],
  );
  const zfTheme = useMemo(() => buildTheme(app.theme === "day"), [app.theme]);

  const callbacks = {
    onHover: (i: number, pos: { x: number; y: number } | null) => {
      if (i < 0) {
        hitRef.current = -1;
        nodePosRef.current = null;
        if (intentTimer.current) {
          window.clearTimeout(intentTimer.current);
          intentTimer.current = 0;
        }
        intentNode.current = -1;
        if (pinnedRef.current >= 0) return;
        if (hoverRef.current >= 0) {
          const p = pointerRef.current;
          if (hoverPosRef.current && p && inHoverCorridor(p.x, p.y)) cancelHoverClose();
          else scheduleHoverClose(260);
        }
        return;
      }
      hitRef.current = i;
      if (pos) {
        nodePosRef.current = pos;
        nodePositions.current.set(i, pos);
      }
      if (pinnedRef.current >= 0) return;
      cancelHoverClose();
      if (hoverRef.current === i) {
        if (pos) setHoverPos(pos);
        return;
      }
      if (intentNode.current === i) return;
      intentNode.current = i;
      if (intentTimer.current) window.clearTimeout(intentTimer.current);
      const delay = hoverRef.current >= 0 ? 110 : 70;
      intentTimer.current = window.setTimeout(() => {
        intentTimer.current = 0;
        if (intentNode.current !== i || pinnedRef.current >= 0) return;
        intentNode.current = -1;
        const p = nodePositions.current.get(i) ?? pos;
        if (p) {
          nodePosRef.current = p;
          setHoverPos(p);
        }
        setHover(i);
      }, delay);
    },
    onClickNode: (i: number) => {
      const n = layoutRef.current?.nodes[i];
      if (!n) return;
      // ZF `onGraphClick`: a click on the already-focused node lets go.
      if (stateRef.current.mode === "node" && stateRef.current.node === i) {
        clearIsolation();
        return;
      }
      focusNode(i, true);
      pinHover(i);
    },
    onEmptyClick: () => {
      hideHover();
      if (stateRef.current.mode !== "all") clearIsolation();
    },
    onCameraMove: () => {
      leadsElRef.current?.setAttribute("data-moving", "");
      if (leadTimerRef.current) window.clearTimeout(leadTimerRef.current);
      leadTimerRef.current = window.setTimeout(() => {
        leadTimerRef.current = null;
        leadsElRef.current?.removeAttribute("data-moving");
        refreshLeadsRef.current();
      }, 420);
      if (hoverRef.current >= 0 || pinnedRef.current >= 0) hideHover();
    },
    onClearIsolation: () => clearIsolation(),
    onDoubleClick: (i: number) => {
      const n = layoutRef.current?.nodes[i];
      if (!n) return;
      focusNode(i, true);
      hideHover();
      openNode(n.id);
    },
    onHoverMove: (_i: number, pos: { x: number; y: number }) => {
      hoverPosRef.current = pos;
      const el = hoverCardRef.current;
      if (!el) return;
      const size = stageSizeRef.current;
      let left = pos.x + 20;
      if (left + 314 > size.w - 12) left = pos.x - 324;
      left = clamp(left, 12, Math.max(12, size.w - 316));
      const top = clamp(pos.y - 46, 128, Math.max(128, size.h - (hoverLinksRef.current ? 372 : 250)));
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    },
    onCameraSettled: () => {
      leadsElRef.current?.removeAttribute("data-moving");
      refreshLeadsRef.current();
      const i = pinnedRef.current >= 0 ? pinnedRef.current : hoverRef.current;
      if (i < 0) return;
      const p = rendererRef.current?.nodeScreenPosition(i);
      if (!p) return;
      nodePosRef.current = p;
      setHoverPos(p);
    },
    onReset: (silent: boolean) => {
      clearIsolation();
      if (!silent) {
        const count = layoutRef.current?.nodes.length ?? 0;
        toast(`Framed all · ${fmt(count)} streams`);
      }
    },
    onSpaceTap: () => setPlaying((p) => !p),
    onStats: (st: { fps: number; mode: string; renderer: string }) => {
      window.dispatchEvent(
        new CustomEvent("aswattha:graph-stats", {
          detail: { fps: st.fps, mode: st.mode, renderer: st.renderer },
        }),
      );
    },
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

  // The two branch leaders: one node from each of the two largest branches,
  // its count straight off the sidebar. The graph idles with a short spin
  // after a layout lands, so they anchor once it has stopped, and re-anchor
  // whenever the camera comes to rest.
  const [leads, setLeads] = useState<BranchLead[]>([]);
  const refreshLeads = useCallback(() => {
    const lay = layoutRef.current;
    const renderer = rendererRef.current;
    if (!lay || !renderer) {
      setLeads([]);
      return;
    }
    const size = stageSizeRef.current;
    const top = [...lay.regions].sort((a, b) => b.count - a.count).slice(0, 2);
    const next: BranchLead[] = [];
    for (let k = 0; k < top.length; k++) {
      const reg = top[k];
      // Anchor on the branch's outer limb (the member furthest from the
      // branch's own centre). The caption sits in the free lane at the right
      // edge of the canvas, so it never lands on the graph's own labels.
      let cx = 0;
      let cy = 0;
      let seen = 0;
      const pts: { x: number; y: number }[] = [];
      for (const m of reg.members) {
        const p = renderer.nodeScreenPosition(m);
        if (!p || p.x < 262 || p.y < 110 || p.x > size.w - 24 || p.y > size.h - 96) continue;
        pts.push(p);
        cx += p.x;
        cy += p.y;
        seen++;
      }
      if (!seen) continue;
      cx /= seen;
      cy /= seen;
      let far = pts[0];
      let best = -1;
      for (const q of pts) {
        const d = (q.x - cx) ** 2 + (q.y - cy) ** 2;
        if (d > best) {
          best = d;
          far = q;
        }
      }
      next.push({ name: reg.name, count: reg.count, x: far.x, y: far.y, tx: size.w - 148, ty: size.h - 300 + k * 46 });
    }
    setLeads(next);
  }, [rendererRef]);
  refreshLeadsRef.current = refreshLeads;

  useEffect(() => () => {
    if (leadTimerRef.current) window.clearTimeout(leadTimerRef.current);
  }, []);

  useEffect(() => {
    setLeads([]);
    if (!layout) return;
    const t = window.setTimeout(refreshLeads, 2800);
    return () => window.clearTimeout(t);
  }, [layout, refreshLeads]);

  useEffect(() => {
    const t = window.setTimeout(refreshLeads, 140);
    return () => window.clearTimeout(t);
  }, [stageSize, refreshLeads]);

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
      } else if (e.key === "Enter") {
        const idx = pinnedRef.current >= 0 ? pinnedRef.current : hoverRef.current;
        const n = idx >= 0 ? layoutRef.current?.nodes[idx] : null;
        if (n) {
          e.preventDefault();
          hideHover();
          openNode(n.id);
        }
      } else if (e.key === "Escape") {
        if (menuOpen) {
          setMenuOpen(false);
          return;
        }
        if (stateRef.current.mode === "ask" && askKindRef.current === "filter") {
          clearIsolation();
          setQuery("");
          return;
        }
        if (pinnedRef.current >= 0 || stateRef.current.mode !== "all") {
          clearIsolation();
          return;
        }
        clearIsolation();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, app, clearIsolation, hideHover, menuOpen, openNode, rendererRef, setGraphMode]);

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
  const hoverLinks = useMemo(() => {
    if (!hoverNode || !layout) return [] as { j: number; dir: "out" | "in"; kind: string }[];
    const i = hoverNode.i;
    const map = new Map<number, { j: number; dir: "out" | "in"; kind: string }>();
    for (const e of layout.edges) {
      if (e.from === i) {
        const j = e.to;
        const cur = map.get(j);
        if (!cur) map.set(j, { j, dir: "out", kind: e.type });
        else {
          cur.dir = "out";
          if (cur.kind === "link" && e.type !== "link") cur.kind = e.type;
        }
      } else if (e.to === i) {
        const j = e.from;
        const cur = map.get(j);
        if (!cur) map.set(j, { j, dir: "in", kind: e.type });
        else if (cur.kind === "link" && e.type !== "link") cur.kind = e.type;
      }
    }
    const arr = [...map.values()];
    arr.sort(
      (a, b) =>
        (a.dir === b.dir ? 0 : a.dir === "out" ? -1 : 1) ||
        layout.nodes[b.j].degree - layout.nodes[a.j].degree ||
        layout.nodes[a.j].title.localeCompare(layout.nodes[b.j].title),
    );
    return arr;
  }, [hoverNode, layout]);
  hoverLinksRef.current = hoverLinks.length;
  const visibleCount = layout ? nodes.filter((n) => n.t <= scrub + 1e-6).length : 0;
  const scrubMs = layout ? layout.minCreated + (layout.maxCreated - layout.minCreated) * scrub : 0;
  const scrubDate = scrub >= 0.999 ? "Now" : new Date(scrubMs).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
  const isEmpty = !layout || layout.nodes.length === 0;

  const focusChip =
    mode === "region" && layout && region >= 0 && layout.regions[region]
      ? { label: "Branch", name: layout.regions[region].name, count: layout.regions[region].count }
      : mode === "role" && roleSel >= 0
        ? { label: "Role", name: ROLE_NAMES[roleSel as 0 | 1 | 2], count: highlight?.size ?? 0 }
        : mode === "tag" && tagFilter
          ? { label: "Tag", name: `#${tagFilter}`, count: highlight?.size ?? 0 }
          : mode === "ask" && askKind === "filter" && highlight
            ? { label: "Filter", name: `“${query.trim()}”`, count: highlight.size }
            : mode === "node" && nodes[node]
              ? { label: "Focused on", name: nodes[node].title, count: 0 }
              : null;

  const regionOfNode = (n: LayoutNode) => {
    if (!layout || n.region < 0) return "streams";
    return layout.regions[n.region]?.name ?? "streams";
  };

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    const pos = { x: e.clientX - r.left, y: e.clientY - r.top };
    pointerRef.current = pos;
    const target = e.target as Element | null;
    if (target && target.closest && target.closest(".hover-card")) {
      cancelHoverClose();
      return;
    }
    if (hitRef.current >= 0 || pinnedRef.current >= 0 || hoverRef.current < 0) return;
    if (inHoverCorridor(pos.x, pos.y)) cancelHoverClose();
    else scheduleHoverClose(260);
  };

  const onStagePointerLeave = () => {
    pointerRef.current = null;
    if (pinnedRef.current < 0) scheduleHoverClose(200);
  };

  let hoverLeft = 0;
  let hoverTop = 0;
  if (hoverPos) {
    hoverLeft = hoverPos.x + 20;
    if (hoverLeft + 314 > stageSize.w - 12) hoverLeft = hoverPos.x - 324;
    hoverLeft = clamp(hoverLeft, 12, Math.max(12, stageSize.w - 316));
    hoverTop = clamp(hoverPos.y - 46, 128, Math.max(128, stageSize.h - (hoverLinks.length ? 372 : 250)));
  }

  return (
    <div className="explore-stage" ref={stageRef} onPointerMove={onStagePointerMove} onPointerLeave={onStagePointerLeave}>
      <canvas id="graph2d" ref={canvas2dRef} className={`graph-canvas ${graphMode === "2d" ? "show" : ""}`} />
      <canvas id="graph3d" ref={canvas3dRef} className={`graph-canvas ${graphMode === "3d" && glOk ? "show" : ""}`} />
      <div className="graph-vignette" />
      <Dither density="soft" field className="explore-tex" />
      <canvas id="graphLabels" ref={labelsRef} className="graph-labels" />
      {leads.length > 0 && (
        <div className="tex-leaders" ref={leadsElRef} aria-hidden="true">
          <svg>
            {leads.map((l) => {
              const tx = l.tx - 8;
              const ty = l.ty + 8;
              const d = Math.abs(ty - l.y);
              const dir = tx < l.x ? -1 : 1;
              const ex = dir > 0 ? Math.min(l.x + d, tx - 4) : Math.max(l.x - d, tx + 4);
              return (
                <g key={l.name}>
                  <circle cx={l.x} cy={l.y} r={2} />
                  <path d={`M${l.x} ${l.y} L${ex} ${ty} L${tx} ${ty}`} />
                </g>
              );
            })}
          </svg>
          {leads.map((l) => (
            <span key={l.name} className="tex-lead-cap" style={{ left: l.tx, top: l.ty, width: 120 }}>
              {l.name}
              <b>
                {l.count} {l.count === 1 ? "note" : "notes"}
              </b>
            </span>
          ))}
        </div>
      )}

      {isEmpty ? (
        <div className="explore-empty">
          <div className="explore-empty-card">
            <p>Nothing to map yet. Write two streams and link them.</p>
            <button className="ui-btn ui-btn-primary" onClick={() => void app.newNote()}>
             New stream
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
                placeholder='Ask your graph — e.g. "permanent streams without a source"'
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    if (askKindRef.current === "filter" && filterHits.current.length > 0) {
                      const n = layoutRef.current?.nodes[filterHits.current[0]];
                      if (n) {
                        hideHover();
                        openNode(n.id);
                        return;
                      }
                    }
                    void runTextAsk(query);
                  }
                }}
              />
              <kbd>/</kbd>
              <Button variant="primary" size="sm" onClick={() => void runTextAsk(query)}>
                Ask
              </Button>
            </div>
            <div className="ex-tools">
              <Seg
                className="ex-view-seg"
                ariaLabel="Graph view"
                value={graphMode === "2d" ? "2d" : "3d"}
                onChange={(v) => setGraphMode(v === "2d" ? "2d" : "3d")}
                options={[
                  { value: "2d", label: "2D" },
                  { value: "3d", label: "Canopy" },
                ]}
              />
              <IconButton icon="frame" label="Frame graph" tooltip="Frame all (F)" onClick={resetView} className="ex-tool-btn" />
              <span ref={moreRef} className="ex-tool-wrap">
              <IconButton
                icon="more"
                label="Graph options"
                tooltip="Graph options"
                className="ex-tool-btn"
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
              />
              </span>
            </div>
          </div>

          {menuOpen && (
            <div className="graph-menu" id="graphMenu" role="menu" aria-label="Graph options" style={{ right: menuPos.right, top: menuPos.top }}>
              <div className="pop-title">Graph options</div>
              <div className="pop-row">
                <span>Layout</span>
                <Seg
                  ariaLabel="Layout"
                  value={graphOpts.layout === "force" ? "force" : "tree"}
                  onChange={(v) => chooseLayout(v)}
                  options={[
                    { value: "tree", label: "Tree" },
                    { value: "force", label: "Force" },
                  ]}
                />
              </div>
              <div className="pop-row">
                <span>Colour by</span>
                <Seg
                  ariaLabel="Colour by"
                  value={graphOpts.colourBy}
                  onChange={(v) => setGraphOpts((o) => ({ ...o, colourBy: v as GraphOptions["colourBy"] }))}
                  options={[
                    { value: "role", label: "Role" },
                    { value: "region", label: "Region" },
                    { value: "state", label: "State" },
                  ]}
                />
              </div>
              <div className="pop-row">
                <span>Labels</span>
                <Seg
                  ariaLabel="Labels"
                  value={graphOpts.labels}
                  onChange={(v) => setGraphOpts((o) => ({ ...o, labels: v as GraphOptions["labels"] }))}
                  options={[
                    { value: "few", label: "Fewer" },
                    { value: "more", label: "More" },
                    { value: "off", label: "Off" },
                  ]}
                />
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
                <Icon name="save" size={16} />
                <span>Export PNG</span>
                <span className="pi-r">{graphMode === "2d" ? "2D" : "Canopy"}</span>
              </button>
              <button
                className="pop-item"
                id="gmReset"
                onClick={() => {
                  setMenuOpen(false);
                  resetView();
                }}
              >
                <Icon name="frame" size={16} />
                <span>Reset view</span>
                <span className="pi-r">F</span>
              </button>
            </div>
          )}

          <div className="chips">
            <Chip active={mode === "ask" && askKind === "bridge"} count={fmt(stats.bridge)} onClick={() => runAskKind("bridge")}>
              What joins my regions?
            </Chip>
            <Chip active={mode === "ask" && askKind === "orphans"} count={fmt(stats.orphans)} onClick={() => runAskKind("orphans")}>
              Streams nothing links to
            </Chip>
            <Chip active={mode === "ask" && askKind === "alone"} count={fmt(stats.alone)} onClick={() => runAskKind("alone")}>
              Streams on their own
            </Chip>
          </div>

          <div className="regions">
            <div className="regions-eyebrow">
              Canopy <i /> <b>{fmt(nodes.filter((n) => !n.id.startsWith("concept:")).length)}</b> notes
            </div>
            <div className="role-legend">
              {ROLE_IDS.map((r, k) => (
                <button
                  key={r}
                  className={`role-row ${mode === "role" && roleSel === k ? "on" : ""}`}
                  onClick={() => selectRole(k)}
                  title={ROLE_TITLES[k]}
                  data-role={r}
                >
                  <i className={`role-glyph role-${r}`} style={{ ["--c" as string]: roleHex(zfTheme, ROLE_COLOUR_IDS[k]) }} />
                  <span>{ROLE_NAMES[k as 0 | 1 | 2]}</span>
                  <em>{fmt(roleCounts[k])}</em>
                </button>
              ))}
            </div>
            <div className="tex-legend">
              <StatLine
                items={[
                  ["Notes", fmt(graph?.nodes.length ?? nodes.length)],
                  ["Bonds", fmt(graph?.edges.length ?? 0)],
                ]}
              />
            </div>
            <div className="regions-eyebrow regions-sub">Branches</div>
            <div>
              {layout?.regions.map((reg, i) => (
                <button key={reg.name} className={`region ${mode === "region" && region === i ? "on" : ""}`} onClick={() => selectRegion(i)}>
                  <i style={{ ["--c" as string]: paletteHex(zfTheme, i) }} />
                  <span>{reg.name}</span>
                  <em>{fmt(reg.count)}</em>
                </button>
              ))}
            </div>
            <div className="ex-branches" data-testid="canopy-concepts">
              <div className="regions-eyebrow regions-sub">Concepts</div>
              {concepts.map((c) => (
                <button
                  key={c.id}
                  className="ex-branch"
                  data-testid="canopy-concept"
                  data-concept-id={c.id}
                  title={c.summary}
                  onClick={() => app.openConcept(c.id, c.name)}
                >
                  <i style={{ ["--c" as string]: conceptCss(c.color) }} />
                  <span>{c.name}</span>
                  <em>{fmt(c.members.length)}</em>
                </button>
              ))}
              {concepts.length === 0 && suggestions.length === 0 && (
                <p className="ex-suggest-members">No branch yet — link notes closely and one forms.</p>
              )}
              {suggestions.map((sg) => {
                const titles = sg.members.map((id) => noteById.get(id)?.title ?? "note");
                return (
                  <div key={sg.members.join("|")} className="ex-suggest" data-testid="concept-suggestion">
                    <div className="ex-suggest-title">
                      <i style={{ ["--c" as string]: conceptCss(sg.color) }} />
                      {sg.name}
                    </div>
                    <div className="ex-suggest-members">
                      {titles.slice(0, 4).join(" · ")}
                      {titles.length > 4 ? ` +${titles.length - 4}` : ""}
                    </div>
                    <div className="ex-suggest-btns">
                      <Button variant="primary" size="sm" data-testid="concept-accept" onClick={() => void app.conceptAcceptSuggestion(sg)}>
                        Accept
                      </Button>
                      <Button variant="secondary" size="sm" data-testid="concept-dismiss" onClick={() => void app.conceptDismissSuggestion(sg.members)}>
                        Dismiss
                      </Button>
                    </div>
                  </div>
                );
              })}
              <div className="ex-branch-tools">
                <Button variant="secondary" size="sm" data-testid="concept-new" onClick={() => setPromoting((v) => !v)}>
                  {promoting ? "Close" : "New branch from notes"}
                </Button>
              </div>
              {promoting && (
                <div className="ex-promoter" data-testid="concept-promoter">
                  <div className="ex-pr-title">Pick notes</div>
                  <input
                    className="ex-pr-name"
                    placeholder="Name (optional)"
                    value={promoteName}
                    onChange={(e) => setPromoteName(e.target.value)}
                    data-testid="concept-new-name"
                  />
                  <div className="ex-pr-list">
                    {app.notes
                      .slice()
                      .sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()))
                      .map((n) => (
                        <label key={n.id} data-testid="concept-pick-note">
                          <input type="checkbox" checked={promoteSel.has(n.id)} onChange={() => togglePromote(n.id)} />
                          <span>{n.title}</span>
                        </label>
                      ))}
                  </div>
                  <div className="ex-pr-actions">
                    <Button
                      variant="primary"
                      size="sm"
                      data-testid="concept-new-create"
                      disabled={promoteSel.size < 2}
                      onClick={() => void createBranch()}
                    >
                      Make branch ({promoteSel.size})
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {focusChip && (
            <div className="focus-chip show">
              <span>
                {focusChip.label} · <b>{focusChip.name}</b>
                {focusChip.count > 0 && (
                  <>
                    {" "}
                    <span className="mono" style={{ color: "var(--faint)", fontSize: "var(--fs-mono)" }}>
                      {focusChip.count} {focusChip.count === 1 ? "stream" : "streams"}
                    </span>
                  </>
                )}
              </span>
              <button aria-label="Clear focus" onClick={clearIsolation}>
                <Icon name="close" size={12} />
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
                        openNode(n.id);
                      }}
                    >
                      <i style={{ ["--c" as string]: paletteHex(zfTheme, n.region) }} />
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
              ref={hoverCardRef}
              className={`hover-card show ${pinned === hover ? "pinned" : ""}`}
              data-testid="hover-card"
              style={{
                left: hoverLeft,
                top: hoverTop,
              }}
              onPointerEnter={() => cancelHoverClose()}
              onPointerMove={() => cancelHoverClose()}
              onPointerLeave={() => {
                if (pinnedRef.current < 0) scheduleHoverClose(200);
              }}
            >
              <div className="hc-top">
                <span className="state-chip" data-s={STATE_HUE[hoverNode.state]}>
                  <i />
                  <span>{STATE_LABEL[hoverNode.state]}</span>
                </span>
                <span className="hc-top-r">
                  {pinned === hover && (
                    <span className="hc-pin" data-testid="hover-pin">
                      Pinned
                    </span>
                  )}
                  <span className="hc-path">{regionOfNode(hoverNode)}</span>
                  {pinned === hover && (
                    <button
                      type="button"
                      className="hc-close"
                      aria-label="Close pinned card"
                      title="Close (Esc)"
                      onClick={() => hideHover()}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  )}
                </span>
              </div>
              <div className="hc-title">{hoverNode.title}</div>
              {hoverNode.id.startsWith("concept:") ? (
                <div className="hc-meta">
                  {hoverNode.links} {hoverNode.links === 1 ? "note" : "notes"} held as one branch of the tree
                </div>
              ) : (
                <div className="hc-meta">
                  {hoverNode.backlinks} backlinks · {hoverNode.links} links · edited {timeAgo(hoverNode.updatedMs)}
                </div>
              )}
              {hoverNode.tags.length > 0 && (
                <div className="hc-tags">
                  {hoverNode.tags.slice(0, 4).map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
              )}
              {hoverLinks.length > 0 && (
                <div className="hc-rels" data-testid="hover-links">
                  {hoverLinks.slice(0, 6).map((l) => {
                    const nb = nodes[l.j];
                    if (!nb) return null;
                    const suggestion = isInferred(l.kind);
                    const rel = suggestion
                      ? { ...displayMeta("related"), verb: "might link to", inverse: "might be linked from", glyph: "∼" }
                      : displayMeta(l.kind);
                    const incoming = l.dir === "in";
                    const sentence = suggestion
                      ? `${hoverNode.title} — ${incoming ? rel.inverse : rel.verb} → ${nb.title}`
                      : relationSentence(rel, hoverNode.title, nb.title, incoming);
                    return (
                      <button
                        key={l.j}
                        type="button"
                        className={`hc-rel${incoming ? " in" : ""}${suggestion ? " inferred" : ""}`}
                        data-testid="hover-link"
                        data-kind={suggestion ? "suggested" : rel.id}
                        data-inferred={suggestion ? "true" : undefined}
                        style={{ ["--c" as string]: rel.hue }}
                        title={suggestion ? `${sentence} · confirm it in the note's Connections` : sentence}
                        onClick={() => walkTo(l.j)}
                      >
                        <span className="hc-rel-glyph" aria-hidden="true">
                          {rel.glyph}
                        </span>
                        <Icon name={rel.icon} size={12} />
                        <span className="hc-rel-verb">{incoming ? rel.inverse : rel.verb}</span>
                        <span className="hc-rel-title">{nb.title}</span>
                      </button>
                    );
                  })}
                  {hoverLinks.length > 6 && <span className="hc-rel-more">+{hoverLinks.length - 6} more bonds</span>}
                </div>
              )}
              <div className="hc-foot">
                <button
                  className="ui-btn ui-btn-primary"
                  data-testid="hover-open"
                  onClick={() => {
                    const n = hoverNode;
                    hideHover();
                    openNode(n.id);
                  }}
                >
                  {hoverNode.id.startsWith("concept:") ? "Open branch ↵" : "Open ↵"}
                </button>
                <button
                  className="ui-btn ui-btn-secondary"
                  data-testid="hover-focus"
                  onClick={() => {
                    const n = hoverNode;
                    const keep = pinnedRef.current === n.i;
                    focusNode(n.i, keep);
                    if (!keep) hideHover();
                  }}
                >
                  Focus
                </button>
                <span className="hc-hint">
                  <kbd>F</kbd> frame
                </span>
              </div>
            </div>
          )}

          <div className="scrub">
            <IconButton
              icon={playing ? "pause" : "play"}
              label={playing ? "Pause time" : "Play time"}
              size="sm"
              tooltip="Play time (Space)"
              onClick={() => setPlaying((p) => !p)}
            />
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
              <b>{scrubDate}</b> · {fmt(visibleCount)} streams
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
              <Icon name="frame" size={16} />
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
