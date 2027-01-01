import { memo } from "react";
import { folderOf, fmt } from "../lib/format";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";

function VaultPulseImpl() {
  const app = useApp();
  const regions = new Set(app.notes.map((n) => folderOf(n.path).split("/")[0] || "notes")).size;
  return (
    <button
      type="button"
      className="sb-pulse"
      aria-label={`Vault pulse — open Explore. ${fmt(app.notes.length)} notes, ${regions} regions`}
      title="Open Explore"
      onClick={() => app.openSurface("explore")}
    >
      <svg className="sp-tree" viewBox="0 0 40 40" aria-hidden="true">
        <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 35V19" />
          <path d="M20 24c-4-1-7-4-8-8M20 24c4-1 7-4 8-8M20 19c-3-2-5-5-6-8M20 19c3-2 5-5 6-8" />
          <path d="M20 35c-3 0-6 1-8 2.5M20 35c3 0 6 1 8 2.5" />
        </g>
        <g fill="currentColor">
          <circle cx="11" cy="15" r="2" />
          <circle cx="29" cy="15" r="2" />
          <circle cx="14" cy="10" r="1.8" />
          <circle cx="26" cy="10" r="1.8" />
        </g>
      </svg>
      <span className="sp-text">
        <b>Vault pulse</b>
        <span>
          {fmt(app.notes.length)} notes · {regions} {regions === 1 ? "region" : "regions"}
        </span>
<<<<<<< HEAD
      </div>
      <canvas ref={canvasRef} />
      <div className="pulse-foot">
        <span className="pf-count">{fmt(count)} streams</span>
        <span className="pf-go">
          Explore <Icon name="arrowRight" size={10} />
        </span>
      </div>
    </div>
=======
      </span>
      <Icon name="chevronRight" size={16} className="sp-arrow" />
    </button>
>>>>>>> eb4abab (WIP Pass 1 coherence: design system, shell, Welcome/Home/Note/Library/Reader rebuild)
  );
}

export const VaultPulse = memo(VaultPulseImpl);
