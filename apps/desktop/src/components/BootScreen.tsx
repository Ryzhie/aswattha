import { BrandMark } from "../lib/icons";

export interface BootProgress {
  kind?: string;
  stage: string;
  done: number;
  total: number;
}

const num = (n: number) => n.toLocaleString("en-GB");

/** The one honest line for what boot is doing right now. */
export function bootStageLine(p: BootProgress | null): string {
  if (!p) return "Opening your vault";
  if (p.stage === "checking") return "Opening your vault";
  if (p.stage === "indexing") {
    return p.total > 0 ? `Rebuilding the index · ${num(p.done)} of ${num(p.total)} notes` : "Rebuilding the index";
  }
  if (p.stage === "linking") return "Linking notes that belong together";
  if (p.stage === "reconciling") return "Catching up on changes";
  if (p.stage === "ready") return "Almost there";
  return "Opening your vault";
}

// The launch screen. It is the same markup the inline splash in index.html
// paints on the very first frame, so the hand-off from HTML to React is
// invisible. Its content reveals after 200 ms (CSS animation-delay): a boot
// that finishes inside that window never shows it.
export function BootScreen({ progress }: { progress: BootProgress | null }) {
  const line = bootStageLine(progress);
  const pct =
    progress && progress.stage === "indexing" && progress.total > 0
      ? Math.min(100, Math.max(0, Math.round((progress.done / progress.total) * 100)))
      : null;
  return (
    <div className="boot-splash" role="status" aria-live="polite" data-testid="boot-screen">
      <div className="boot-inner">
        <span className="boot-brand">
          <BrandMark size={34} />
          <span className="boot-word">Aswattha</span>
        </span>
        <span className="boot-hair" data-determinate={pct !== null ? "true" : undefined} aria-hidden="true">
          <i style={pct !== null ? { width: `${pct}%` } : undefined} />
        </span>
        <span className="boot-stage" data-testid="boot-stage">
          {line}
        </span>
      </div>
    </div>
  );
}
