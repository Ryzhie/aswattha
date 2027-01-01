import { useCallback, useEffect, useMemo, useRef, useState, memo, type CSSProperties } from "react";
import {
  buildPulseScene,
  hitTestPulse,
  pulseGrowth,
  snapshotPulse,
  type PulseNode,
  type PulseSnapshot,
} from "../graph/pulse";
import { buildTheme, paletteColour, rgbaCss } from "../graph/color";
import { useGraphLayout } from "../graph/useLayout";
import { fmt } from "../lib/format";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";

const RIPPLE_TTL = 1100;
// Day reads on paper: the same palette-B family, deepened so each cluster is a
// clearly coloured ink instead of collapsing to brown-black.
const DAY_PULSE = ["#5c64b8", "#3f8767", "#b9654b", "#7c63b0", "#3b8f88", "#b45c7a", "#a8863c", "#b65c5c"];
const DAY_LOOSE = "#8f8a7e";
const BREATH_BURST_MS = 1800;
const BREATH_REST_IDLE_MS = 24000;
const BREATH_REST_HOVER_MS = 4500;
const FIRST_BREATH_MS = 700;

interface RippleMark {
  key: number;
  id: string;
}

function VaultPulseImpl() {
  const app = useApp();
  const layout = useGraphLayout();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const snapshotRef = useRef<PulseSnapshot | null>(null);
  const rippleKey = useRef(0);
  const timers = useRef<number[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [ripples, setRipples] = useState<RippleMark[]>([]);
  const [flare, setFlare] = useState(false);
  const [active, setActive] = useState(true);
  const [alive, setAlive] = useState(false);
  const [pulseIdx, setPulseIdx] = useState(-1);
  const theme = app.theme;

  const count = app.notes.length;
  const links = app.graph?.edges.length ?? 0;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      if (!w || !h) return;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  // Motion only while the app is visible and focused (matches Canopy's rAF park).
  useEffect(() => {
    const sync = () => setActive(document.visibilityState === "visible" && document.hasFocus());
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
    };
  }, []);

  useEffect(
    () => () => {
      for (const t of timers.current) window.clearTimeout(t);
      timers.current = [];
    },
    [],
  );

  const scene = useMemo(
    () => (layout && size.w > 40 && size.h > 40 ? buildPulseScene(layout, size.w, size.h) : null),
    [layout, size.w, size.h],
  );

  // One quiet breath every few seconds: clusters expand and turn, a light
  // crosses the next strongest bond, then the card rests (idle CPU stays low).
  useEffect(() => {
    if (!active || !scene || scene.pulseOrder.length === 0) {
      setAlive(false);
      return;
    }
    const rest = hoverId ? BREATH_REST_HOVER_MS : BREATH_REST_IDLE_MS;
    let on = 0;
    let off = 0;
    const cycle = () => {
      setPulseIdx((i) => (i + 1) % scene.pulseOrder.length);
      setAlive(true);
      on = window.setTimeout(() => {
        setAlive(false);
        off = window.setTimeout(cycle, rest);
      }, BREATH_BURST_MS);
    };
    setAlive(false);
    off = window.setTimeout(cycle, hoverId ? FIRST_BREATH_MS : FIRST_BREATH_MS * 2);
    return () => {
      window.clearTimeout(on);
      window.clearTimeout(off);
    };
  }, [active, scene, hoverId]);
  const nodeById = useMemo(() => new Map((scene?.nodes ?? []).map((n) => [n.id, n])), [scene]);
  const fills = useMemo(() => {
    const t = buildTheme(theme === "day");
    const map = new Map<string, string>();
    for (const n of scene?.nodes ?? []) {
      if (theme === "day") {
        map.set(n.id, n.region < 0 ? DAY_LOOSE : DAY_PULSE[n.region % DAY_PULSE.length]);
      } else {
        map.set(n.id, rgbaCss(paletteColour(t, n.region), 1));
      }
    }
    return map;
  }, [scene, theme]);

  // Growth: a ripple leaves every note and link that just arrived.
  useEffect(() => {
    if (!layout) return;
    const snap = snapshotPulse(layout);
    const prev = snapshotRef.current;
    snapshotRef.current = snap;
    if (!prev) return;
    const growth = pulseGrowth(prev, layout);
    if (!growth.nodes.length && !growth.edges.length) return;
    const ids = new Set<string>(growth.nodes);
    for (const edge of growth.edges) {
      // A new note's own links ripple from the note; an existing note that
      // gained a link ripples once, not twice.
      if (ids.has(edge.a) || ids.has(edge.b)) continue;
      ids.add(edge.a);
    }
    const marks: RippleMark[] = [];
    for (const id of ids) {
      if (!nodeById.has(id)) continue;
      const key = ++rippleKey.current;
      marks.push({ key, id });
      const timer = window.setTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.key !== key));
        timers.current = timers.current.filter((t) => t !== timer);
      }, RIPPLE_TTL);
      timers.current.push(timer);
    }
    if (!marks.length) return;
    setRipples((prev) => [...prev, ...marks].slice(-16));
    setFlare(true);
    const flareTimer = window.setTimeout(() => {
      setFlare(false);
      timers.current = timers.current.filter((t) => t !== flareTimer);
    }, 900);
    timers.current.push(flareTimer);
  }, [layout, nodeById]);

  const hitAt = useCallback(
    (clientX: number, clientY: number) => {
      const stage = stageRef.current;
      if (!stage || !scene) return null;
      const rect = stage.getBoundingClientRect();
      return hitTestPulse(scene, clientX - rect.left, clientY - rect.top);
    },
    [scene],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const hit = hitAt(e.clientX, e.clientY);
      setHoverId((prev) => {
        const next = hit?.node.id ?? null;
        return prev === next ? prev : next;
      });
    },
    [hitAt],
  );

  const clearHover = useCallback(() => setHoverId(null), []);

  const onClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const hit = hitAt(e.clientX, e.clientY);
      if (hit) {
        e.stopPropagation();
        setHoverId(null);
        app.openNote(hit.node.id, hit.node.title);
        return;
      }
      app.openSurface("explore");
    },
    [app, hitAt],
  );

  const hoverNode = hoverId ? nodeById.get(hoverId) ?? null : null;
  const neighbours = useMemo(() => {
    const set = new Set<string>();
    if (!hoverId || !scene) return set;
    for (const bond of scene.bonds) {
      const a = scene.nodes[bond.a];
      const b = scene.nodes[bond.b];
      if (a.id === hoverId) set.add(b.id);
      else if (b.id === hoverId) set.add(a.id);
    }
    return set;
  }, [hoverId, scene]);

  const ariaLabel = useMemo(
    () => `Vault pulse — ${count} streams, ${links} links. Open Explore`,
    [count, links],
  );

  const tipX = (() => {
    if (!hoverNode) return 0;
    const half = Math.min(84, Math.max(0, size.w / 2 - 8));
    return Math.min(Math.max(hoverNode.x, half), Math.max(half, size.w - half));
  })();

  return (
    <div
      className={`pulse${active ? "" : " paused"}${alive ? " alive" : ""}${flare ? " flare" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      onClick={onClick}
      onPointerMove={onPointerMove}
      onPointerLeave={clearHover}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          app.openSurface("explore");
        }
      }}
    >
      <div className="pulse-head">
        <span className="pl">
          <span className="live-ring" aria-hidden="true" />
          Vault pulse
        </span>
        <span className="pf-n" aria-hidden="true">
          {fmt(count)}
        </span>
      </div>
      <div className="pulse-stage" ref={stageRef}>
        {scene && (
          <div className="pulse-cloud" aria-hidden="true">
            <svg
              className="pulse-bonds"
              viewBox={`0 0 ${scene.width} ${scene.height}`}
              width={scene.width}
              height={scene.height}
            >
              {scene.bonds.map((bond) => {
                const a = scene.nodes[bond.a];
                const b = scene.nodes[bond.b];
                const lit = hoverId !== null && (a.id === hoverId || b.id === hoverId);
                return (
                  <line
                    key={bond.key}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    className={`pulse-bond${lit ? " lit" : ""}`}
                    strokeWidth={0.75 + Math.min(0.35, Math.max(0, bond.w - 1) * 0.15)}
                  />
                );
              })}
            </svg>
            {scene.clusters.map((cluster, ci) => (
              <div
                key={ci}
                className="pulse-cluster"
                style={
                  {
                    left: cluster.x,
                    top: cluster.y,
                    "--spin": `${cluster.spin.toFixed(2)}deg`,
                    "--dur": `${cluster.dur.toFixed(0)}ms`,
                    "--delay": `${cluster.delay.toFixed(0)}ms`,
                  } as CSSProperties
                }
              >
                {scene.nodes
                  .filter((n) => n.cluster === ci)
                  .map((n) => (
                    <PulseDot key={n.id} node={n} fill={fills.get(n.id) ?? "var(--dim)"} theme={theme} hot={n.id === hoverId} near={neighbours.has(n.id)} />
                  ))}
              </div>
            ))}
            {scene.pulseOrder.map((bondIndex, i) => {
              const bond = scene.bonds[bondIndex];
              if (!bond) return null;
              const a = scene.nodes[bond.a];
              const b = scene.nodes[bond.b];
              const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
              return (
                <span
                  key={bond.key}
                  className={`pulse-traveller${alive && i === pulseIdx ? " run" : ""}`}
                  style={
                    {
                      "--pax": `${a.x.toFixed(1)}px`,
                      "--pay": `${a.y.toFixed(1)}px`,
                      "--pbx": `${b.x.toFixed(1)}px`,
                      "--pby": `${b.y.toFixed(1)}px`,
                      "--pang": `${ang.toFixed(2)}deg`,
                    } as CSSProperties
                  }
                />
              );
            })}
          </div>
        )}
        {ripples.map((ripple) => {
          const node = nodeById.get(ripple.id);
          if (!node) return null;
          return (
            <span
              key={ripple.key}
              className="pulse-ripple"
              style={
                {
                  left: node.x,
                  top: node.y,
                  "--rip": fills.get(node.id) ?? "var(--accent)",
                } as CSSProperties
              }
            />
          );
        })}
        {hoverNode && (
          <div
            className={`pulse-tip${hoverNode.y < 56 ? " below" : ""}`}
            style={{ left: tipX, top: hoverNode.y }}
            aria-hidden="true"
          >
            <i style={{ background: fills.get(hoverNode.id) ?? "var(--accent)" }} />
            <span>{hoverNode.title}</span>
          </div>
        )}
      </div>
      <div className="pulse-foot">
        <span className="pf-count">{links === 1 ? "1 link" : `${links} links`}</span>
        <span className="pf-go">
          Explore <Icon name="arrowRight" size={12} />
        </span>
      </div>
    </div>
  );
}

function PulseDot({ node, fill, theme, hot, near }: { node: PulseNode; fill: string; theme: string; hot: boolean; near: boolean }) {
  const alpha = theme === "day" ? (node.fresh ? 0.96 : 0.9) : node.fresh ? 0.96 : 0.84;
  return (
    <span
      className={`pulse-dot${hot ? " hot" : ""}${near ? " near" : ""}`}
      style={
        {
          left: node.dx,
          top: node.dy,
          width: node.r * 2,
          height: node.r * 2,
          background: fill,
          color: fill,
          "--o": alpha,
        } as CSSProperties
      }
    />
  );
}

export const VaultPulse = memo(VaultPulseImpl);
