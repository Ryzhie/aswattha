import { Icon, type IconName } from "../lib/icons";
import { useApp, type SurfaceKind } from "../state/store";
import { useModules } from "../modules/prefs";
import { MODULES } from "../modules/registry";

// The six primary surfaces live in the left rail (the ribbon): one icon each,
// always visible, never scrolling away with the content tab strip. Below them
// sit the modules that are switched on in Settings → Modules — the place each
// one opens is its own entry in the registry.
export type RailKind = SurfaceKind | "board";

export const SURFACES: { key: RailKind; icon: IconName; label: string; shortcut: string }[] = [
  { key: "home", icon: "home", label: "Home", shortcut: "Ctrl+1" },
  { key: "explore", icon: "explore", label: "Explore", shortcut: "Ctrl+2" },
  { key: "library", icon: "library", label: "Library", shortcut: "Ctrl+3" },
  { key: "lexicon", icon: "lexicon", label: "Lexicon", shortcut: "Ctrl+4" },
  { key: "voice", icon: "voice", label: "Voice", shortcut: "Ctrl+5" },
  { key: "board", icon: "frame", label: "Board", shortcut: "Ctrl+6" },
];

export const SURFACE_KEYS = new Set<string>(SURFACES.map((s) => s.key));

export function openSurfaceKey(app: ReturnType<typeof useApp>, key: RailKind) {
  if (key === "board") void app.openBoard();
  else app.openSurface(key);
}

export function SurfaceRail({ collapsed }: { collapsed: boolean }) {
  const app = useApp();
  const focused = app.focusedTab;
  const switched = useModules(app.vault?.path ?? null);
  const modules = MODULES.filter((m) => switched[m.id]);
  return (
    <nav
      className="vrail"
      aria-label="Surfaces"
      data-collapsed={collapsed ? "true" : undefined}
      data-testid="surface-rail"
    >
      {SURFACES.map((s) => {
        const active = focused != null && focused.kind === s.key;
        return (
          <button
            key={s.key}
            className={`vrail-btn${active ? " active" : ""}`}
            onClick={() => openSurfaceKey(app, s.key)}
            aria-label={s.label}
            aria-current={active ? "page" : undefined}
            data-testid={`surface-${s.key}`}
          >
            <Icon name={s.icon} size={20} />
            <span className="vrail-tip" role="tooltip" aria-hidden="true">
              {s.label}
              <kbd>{s.shortcut}</kbd>
            </span>
          </button>
        );
      })}
      {modules.length > 0 && <span className="vrail-sep" aria-hidden="true" />}
      {modules.map((m) => {
        const active = focused != null && focused.kind === m.id;
        return (
          <button
            key={m.id}
            className={`vrail-btn${active ? " active" : ""}`}
            onClick={() => app.openSurface(m.id)}
            aria-label={m.name}
            aria-current={active ? "page" : undefined}
            data-testid={`surface-${m.id}`}
          >
            <Icon name={m.icon} size={20} />
            <span className="vrail-tip" role="tooltip" aria-hidden="true">
              {m.name}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
