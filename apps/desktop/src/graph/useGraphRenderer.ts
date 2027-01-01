// React glue for the framework-agnostic GraphRenderer: creates it once,
// forwards callbacks through a ref, syncs layout/view/options/mode/active,
// and writes the fps + zoom readouts straight to DOM nodes so the live loop
// never re-renders React.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { GraphLayout } from "./layout";
import { GraphRenderer, type GraphCallbacks, type GraphStats } from "./renderer";
import type { GraphMode, GraphOptions, GraphViewState } from "./view";

export const OVERLAY_SEL =
  ".ex-top,.chips,.regions,.scrub,.answer-card,.zoom-ctl,.ex-hints,.hover-card,.focus-chip,.graph-menu,.toast,.explore-empty";

export interface UseGraphRendererArgs {
  stageRef: RefObject<HTMLDivElement | null>;
  canvas2dRef: RefObject<HTMLCanvasElement | null>;
  canvas3dRef: RefObject<HTMLCanvasElement | null>;
  labelsRef: RefObject<HTMLCanvasElement | null>;
  noteRef: RefObject<HTMLDivElement | null>;
  zoomRef: RefObject<HTMLDivElement | null>;
  layout: GraphLayout | null;
  active: boolean;
  mode: GraphMode;
  view: GraphViewState;
  options: GraphOptions;
  callbacks: GraphCallbacks;
}

export function useGraphRenderer(args: UseGraphRendererArgs) {
  const { stageRef, canvas2dRef, canvas3dRef, labelsRef, noteRef, zoomRef, layout, active, mode, view, options, callbacks } = args;
  const rendererRef = useRef<GraphRenderer | null>(null);
  const cbRef = useRef(callbacks);
  cbRef.current = callbacks;
  const [glOk, setGlOk] = useState(true);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(() => (typeof document === "undefined" ? true : !document.hidden));
  const [focused, setFocused] = useState(true);

  useEffect(() => {
    const onVis = () => setVisible(!document.hidden);
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const c2 = canvas2dRef.current;
    const c3 = canvas3dRef.current;
    const lab = labelsRef.current;
    if (!stage || !c2 || !c3 || !lab) return;
    const r = new GraphRenderer({
      canvas2d: c2,
      canvas3d: c3,
      labels: lab,
      stage,
      overlaySelector: OVERLAY_SEL,
      callbacks: {
        onHover: (i, pos) => cbRef.current.onHover?.(i, pos),
        onClickNode: (i) => cbRef.current.onClickNode?.(i),
        onEmptyClick: () => cbRef.current.onEmptyClick?.(),
        onCameraMove: () => cbRef.current.onCameraMove?.(),
        onClearIsolation: () => cbRef.current.onClearIsolation?.(),
        onDoubleClick: (i) => cbRef.current.onDoubleClick?.(i),
        onHoverMove: (i, pos) => cbRef.current.onHoverMove?.(i, pos),
        onCameraSettled: () => cbRef.current.onCameraSettled?.(),
        onReset: (silent) => cbRef.current.onReset?.(silent),
        onSpaceTap: () => cbRef.current.onSpaceTap?.(),
        onStats: (stats: GraphStats) => {
          const note = noteRef.current;
          if (note) {
            note.textContent = stats.reduced
              ? `${stats.renderer} · reduced motion · ${stats.mode.toUpperCase()}`
              : `${stats.renderer} · ${stats.fps} fps · ${stats.mode.toUpperCase()}`;
          }
          stage.dataset.fps = String(stats.fps);
          stage.dataset.renderer = stats.renderer;
          stage.dataset.graphMode = stats.mode;
          stage.dataset.drawCalls = String(stats.drawCalls);
          stage.dataset.nodes = String(stats.nodes);
          stage.dataset.edges = String(stats.edges);
          cbRef.current.onStats?.(stats);
        },
        onCamera: (readout) => {
          if (zoomRef.current) zoomRef.current.textContent = readout;
          cbRef.current.onCamera?.(readout);
        },
        onFallback: () => {
          setGlOk(false);
          cbRef.current.onFallback?.();
        },
      },
    });
    rendererRef.current = r;
    (window as unknown as { __aswatthaGraph?: GraphRenderer }).__aswatthaGraph = r;
    setGlOk(r.isWebglOk());
    setReady(true);
    const ro = new ResizeObserver(() => r.resize());
    ro.observe(stage);
    return () => {
      ro.disconnect();
      r.dispose();
      rendererRef.current = null;
      if ((window as unknown as { __aswatthaGraph?: GraphRenderer }).__aswatthaGraph === r) {
        delete (window as unknown as { __aswatthaGraph?: GraphRenderer }).__aswatthaGraph;
      }
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (ready) rendererRef.current?.setLayout(layout);
  }, [layout, ready]);

  useEffect(() => {
    if (ready) rendererRef.current?.setOptions(options);
  }, [options, ready]);

  useEffect(() => {
    if (ready) rendererRef.current?.setView(view);
  }, [view, ready]);

  useEffect(() => {
    if (ready) rendererRef.current?.setMode(mode);
  }, [mode, ready]);

  const running = active && visible && focused;
  useEffect(() => {
    if (ready) rendererRef.current?.setActive(running);
  }, [running, ready]);

  return { rendererRef, glOk };
}
