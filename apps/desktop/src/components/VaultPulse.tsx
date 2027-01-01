import { useEffect, useRef, memo } from "react";
import { renderMiniGraph } from "../graph/canvas2d";
import { useGraphLayout } from "../graph/useLayout";
import { fmt } from "../lib/format";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";

function VaultPulseImpl() {
  const app = useApp();
  const layout = useGraphLayout();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const theme = app.theme;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      if (!layout) return;
      renderMiniGraph(canvas, layout, theme === "day", 1.08);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [layout, theme]);

  const count = app.notes.length;

  return (
    <div
      className="pulse"
      role="button"
      tabIndex={0}
      aria-label="Open Explore"
      title="Open Explore"
      onClick={() => app.openSurface("explore")}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") app.openSurface("explore");
      }}
    >
      <div className="pulse-head">
        <span className="pl">
          <i className="live" />
          Vault pulse
        </span>
      </div>
      <canvas ref={canvasRef} />
      <div className="pulse-foot">
        <span className="pf-count">{fmt(count)} streams</span>
        <span className="pf-go">
          Explore <Icon name="arrowRight" size={10} />
        </span>
      </div>
    </div>
  );
}

export const VaultPulse = memo(VaultPulseImpl);
