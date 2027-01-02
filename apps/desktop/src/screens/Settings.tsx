import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dayLabel, fmt, shortAgo, timeAgo } from "../lib/format";
import { BrandMark, Icon } from "../lib/icons";
import { isTauri } from "../lib/backend";
import { acknowledgeStill } from "../lib/loading";
import { useApp, ZOOM_STEPS } from "../state/store";
import { setModuleOn, useModules } from "../modules/prefs";
import { MODULES, type ModuleDef } from "../modules/registry";
import { PluginsPanel } from "../modules/PluginsPanel";
import { YouTubeChannels } from "../modules/YouTubeChannels";
import { EssayFeeds } from "../modules/EssayFeeds";
import { roleOf } from "../graph/layout";
import { siteDisplay } from "../sync/defaults";
import { WALL_MAX, wallBleed } from "../lib/windowGlass";
import { useW12, type SettingsSection } from "../sync/SyncProvider";
import type { AccentName, GlassLevel, LexiconHighlightBand, NightStyle, ThemeMode, Visibility } from "../sync/types";
import type { GeminiStatus, SemanticStatus, TagSuggestion } from "../lib/types";
import { HueBar, StatPlate } from "../components/Undertone";
import { StateChip } from "../ui";
import "../styles/modules.css";
import { FigLeafMark, SprigRule } from "../ui/botanical";
import "../styles/settings.css";
import { openExternal } from "../lib/openExternal";
import { checkedLabel } from "../lib/update";
import "../styles/library.css";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function buildDateLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[(m || 1) - 1]} ${y}`;
}

const NAV: Array<{ id: SettingsSection; label: string }> = [
  { id: "glance", label: "At a glance" },
  { id: "vault", label: "Vault" },
  { id: "modules", label: "Modules" },
  { id: "github", label: "GitHub" },
  { id: "sync", label: "Sync & devices" },
  { id: "keys", label: "Keys" },
  { id: "appearance", label: "Appearance" },
  { id: "editor", label: "Editor" },
  { id: "semantic", label: "Semantic" },
  { id: "publish", label: "Publishing" },
  { id: "about", label: "About" },
  { id: "advanced", label: "Advanced" },
];

const ACCENT_SWATCHES: Array<{ id: AccentName; color: string; label: string }> = [
  { id: "indigo", color: "var(--charm-indigo)", label: "Dusty indigo" },
  { id: "sky", color: "var(--sky)", label: "Dusty sky" },
  { id: "violet", color: "var(--violet)", label: "Dusty violet" },
  { id: "amber", color: "var(--amber)", label: "Dusty amber" },
  { id: "emerald", color: "var(--green)", label: "Dusty emerald" },
  { id: "rose", color: "var(--rose)", label: "Dusty rose" },
];

const NIGHT_OPTIONS: Array<{ id: NightStyle; label: string }> = [
  { id: "onyx", label: "Onyx" },
  { id: "ink", label: "Ink" },
];

const GLASS_OPTIONS: Array<{ id: GlassLevel; label: string }> = [
  { id: "off", label: "Off" },
  { id: "subtle", label: "Subtle" },
  { id: "regular", label: "Regular" },
  { id: "strong", label: "Strong" },
];

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ["Ctrl", "K"], label: "Command palette" },
  { keys: ["Ctrl", ","], label: "Settings" },
  { keys: ["Ctrl", "="], label: "Zoom in (content)" },
  { keys: ["Ctrl", "−"], label: "Zoom out (content)" },
  { keys: ["Ctrl", "0"], label: "Reset zoom" },
  { keys: ["Ctrl", "B"], label: "Toggle sidebar" },
  { keys: ["Ctrl", "\\"], label: "Toggle split panes" },
  { keys: ["Ctrl", "Shift", "\\"], label: "Stream rail (notes · history)" },
  { keys: ["Ctrl", "."], label: "Toggle side panel" },
  { keys: ["Alt", "Shift", "←/→"], label: "Move tab" },
  { keys: ["Ctrl", "Shift", "G"], label: "Ungroup current tab" },
  { keys: ["Ctrl", "S"], label: "Save a version" },
  { keys: ["Ctrl", "Tab"], label: "Cycle tabs" },
  { keys: ["Ctrl", "W"], label: "Close tab" },
  { keys: ["N"], label: "New stream" },
  { keys: ["T"], label: "Think" },
  { keys: ["/"], label: "Filter files" },
];

const VIS_LABEL: Record<Visibility, string> = {
  private: "Private",
  unlisted: "Unlisted",
  public: "Garden",
};

function Switch({
  checked,
  onChange,
  label,
  testId,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      className="switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

function HoldAction({
  label,
  holdingLabel,
  onComplete,
  disabled,
  testId,
}: {
  label: string;
  holdingLabel: string;
  onComplete: () => unknown;
  disabled?: boolean;
  testId?: string;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | null>(null);
  const cancel = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const start = () => {
    if (disabled || holding) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setHolding(false);
      void onComplete();
    }, 600);
  };
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      className={`hold-btn rose ${holding ? "holding" : ""}`}
      disabled={disabled}
      data-testid={testId}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
    >
      <span className="hold-fill" />
      <span>{holding ? holdingLabel : label}</span>
    </button>
  );
}

function WallPreview({ bleed }: { bleed: number }) {
  return (
    <span
      className="wall-preview"
      aria-hidden="true"
      data-testid="wall-preview"
      style={{ ["--p-bleed" as string]: bleed.toFixed(3) }}
    >
      <span className="wp-desktop" />
      <span className="wp-window">
        <i className="wp-bar" />
        <i className="wp-line" />
        <i className="wp-line short" />
      </span>
    </span>
  );
}

function ToggleRow({
  title,
  desc,
  checked,
  onChange,
  testId,
  disabled,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <div className="srow-s">
      <div className="sl">
        <div className="st">{title}</div>
        <div className="sd">{desc}</div>
      </div>
      <div className="sc">
        <Switch checked={checked} onChange={onChange} label={title} testId={testId} disabled={disabled} />
      </div>
    </div>
  );
}

function ModuleCard({
  def,
  on,
  onChange,
}: {
  def: ModuleDef;
  on: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="s-card mod-card" data-testid={`module-card-${def.id}`} data-on={on ? "true" : "false"}>
      <div className="mod-card-head">
        <span className="mod-card-glyph" aria-hidden="true">
          <Icon name={def.icon} size={18} />
        </span>
        <div className="mod-card-title">
          <div className="mod-card-name">
            {def.name}
            <StateChip hue={def.ready ? "green" : "dim"}>{def.ready ? "Works today" : "Not built yet"}</StateChip>
          </div>
          <p className="mod-card-purpose">{def.purpose}</p>
        </div>
        <Switch checked={on} onChange={onChange} label={`${def.name} module`} testId={`module-switch-${def.id}`} />
      </div>
      {def.id === "input" && (
        <>
          <YouTubeChannels />
          <EssayFeeds />
        </>
      )}
      <div className="mod-card-now" data-testid={`module-now-${def.id}`}>
        <div className="t-eyebrow">{def.ready ? "What works today" : "What exists so far"}</div>
        <p className="mod-card-now-line">{def.now}</p>
      </div>
      <div className="mod-card-will">
        <div className="t-eyebrow">What it will do</div>
        <ul className="mod-will-list">
          {def.willDo.map((step) => (
            <li key={step.name}>
              <span className="mod-will-name">{step.name}</span>
              <span className="mod-will-about">{step.about}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Seg<T extends string | number>({
  options,
  value,
  onChange,
  label,
  testId,
  disabled,
}: {
  options: Array<{ id: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
  label: string;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <div className="seg" role="group" aria-label={label} data-testid={testId}>
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          className={value === o.id ? "on" : ""}
          data-value={String(o.id)}
          disabled={disabled}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Settings() {
  const app = useApp();
  const w12 = useW12();
  const {
    settings,
    updateSettings,
    sync,
    syncBusy,
    syncNow,
    githubConnect,
    githubDisconnect,
    githubPush,
    githubPull,
    githubSync,
    initKeys,
    revokeDevice,
    rotateKey,
    exportRecovery,
    pairing,
    pairStart,
    pairJoin,
    pairConfirm,
    pairCancel,
    settingsSection,
    setSettingsSection,
    vaultPassphrase,
    setVaultPassphrase,
    update,
    updateNotice,
    updateChecking,
    checkUpdates,
    openUpdateDialog,
  } = w12;

  const section = settingsSection;
  const [ghRepo, setGhRepo] = useState(settings.github_repo);
  const [ghBranch, setGhBranch] = useState(settings.github_branch);
  const [pubSite, setPubSite] = useState(siteDisplay(settings.publish_site));
  const [pubToken, setPubToken] = useState(settings.publish_token);
  const [gemKey, setGemKey] = useState(settings.gemini_api_key);
  const [bondWeight, setBondWeight] = useState<number>(settings.bond_semantic_weight ?? 0.3);
  const [wallAmount, setWallAmount] = useState<number>(settings.window_transparency ?? 0);
  const [gemStatus, setGemStatus] = useState<GeminiStatus | null>(null);
  const [semStatus, setSemStatus] = useState<SemanticStatus | null>(null);
  const [semBusy, setSemBusy] = useState<"" | "install" | "embed" | "cluster">("");
  const [semClusters, setSemClusters] = useState<TagSuggestion[] | null>(null);
  const [pairOpen, setPairOpen] = useState(false);
  const [pairTicket, setPairTicket] = useState("");
  const [rebuilding, setRebuilding] = useState(false);
  const [reindex, setReindex] = useState<{ notes: number; elapsed_ms: number } | null>(null);
  const [reindexProgress, setReindexProgress] = useState<{ done: number; total: number } | null>(null);
  const [stillNote, setStillNote] = useState<string | null>(null);
  const stillTimer = useRef<number | null>(null);
  const [indexedAt, setIndexedAt] = useState<number>(app.indexedAt);
  const [logLevel, setLogLevel] = useState<"info" | "debug">(() => {
    try {
      return localStorage.getItem("aswattha.logLevel") === "debug" ? "debug" : "info";
    } catch {
      return "info";
    }
  });

  useEffect(() => {
    setGhRepo(settings.github_repo);
    setGhBranch(settings.github_branch);
  }, [settings.github_repo, settings.github_branch]);
  useEffect(() => {
    setPubSite(siteDisplay(settings.publish_site));
    setPubToken(settings.publish_token);
  }, [settings.publish_site, settings.publish_token]);
  useEffect(() => {
    setIndexedAt(app.indexedAt);
  }, [app.indexedAt]);
  useEffect(() => {
    if (pairing && pairing.state === "idle") setPairOpen(false);
  }, [pairing]);

  const vault = app.vault;
  const moduleKey = vault?.path ?? null;
  const moduleState = useModules(moduleKey);
  const notes = app.notes;
  const graph = app.graph;
  const aboutCounts = useMemo(
    () => ({
      notes: notes.length,
      bonds: (graph?.edges ?? []).reduce((sum, e) => sum + (e.count || 1), 0),
      sources: notes.filter((n) => roleOf(n, n) === "source").length,
    }),
    [notes, graph],
  );
  const site = siteDisplay(settings.publish_site);
  const gh = sync?.github;
  const keys = sync?.keys;
  const activeDevices = useMemo(
    () => (sync?.devices ?? []).filter((d) => d.revoked_at_ms === null),
    [sync],
  );
  const revokedDevices = useMemo(
    () => (sync?.devices ?? []).filter((d) => d.revoked_at_ms !== null),
    [sync],
  );
  const otherActive = activeDevices.filter((d) => !d.is_current);

  const syncStateLabel =
    sync?.state === "synced"
      ? "Synced"
      : sync?.state === "syncing"
        ? "Syncing…"
        : sync?.state === "error"
          ? "Error"
          : sync?.configured
            ? "Offline"
            : "Local only";
  const syncChip =
    sync?.state === "synced" ? "green" : sync?.state === "syncing" ? "accent" : sync?.state === "error" ? "rose" : "amber";

  const copy = (text: string, label: string) => {
    try {
      void navigator.clipboard?.writeText(text).then(
        () => app.toast(`Copied ${label}`),
        () => app.toast(`Copied ${label}`),
      );
    } catch {
      app.toast(`Copied ${label}`);
    }
  };

  const saveGhField = (field: "github_repo" | "github_branch", value: string) => {
    const next = value.trim();
    if (field === "github_repo" && next === settings.github_repo) return;
    if (field === "github_branch" && (next || "main") === settings.github_branch) return;
    void updateSettings({ [field]: next } as Partial<typeof settings>);
  };

  const savePublishField = (field: "publish_site" | "publish_token", value: string) => {
    if (field === "publish_site") {
      const normalized = value.trim();
      if (normalized === settings.publish_site || siteDisplay(normalized) === siteDisplay(settings.publish_site)) return;
      void updateSettings({ publish_site: normalized });
    } else if (value.trim() !== settings.publish_token) {
      void updateSettings({ publish_token: value.trim() });
    }
  };

  const semanticBackend = app.backend;
  const refreshSemantic = useCallback(async () => {
    if (!semanticBackend.semanticStatus) return;
    try {
      setSemStatus(await semanticBackend.semanticStatus());
    } catch {
      /* desktop backend only — the demo vault has no semantics */
    }
  }, [semanticBackend]);

  const refreshGemini = useCallback(async () => {
    if (!semanticBackend.geminiStatus) return;
    try {
      setGemStatus(await semanticBackend.geminiStatus());
    } catch {
      /* optional tier — silent when unavailable */
    }
  }, [semanticBackend]);

  useEffect(() => {
    setGemKey(settings.gemini_api_key);
  }, [settings.gemini_api_key]);

  // While the 23 MB model downloads, poll the status so the row shows real progress.
  useEffect(() => {
    if (semBusy !== "install") return;
    const id = window.setInterval(() => void refreshSemantic(), 400);
    return () => window.clearInterval(id);
  }, [semBusy, refreshSemantic]);

  useEffect(() => {
    if (section === "semantic") {
      void refreshSemantic();
      void refreshGemini();
    }
  }, [section, refreshSemantic, refreshGemini, vault?.path]);

  const saveGeminiKey = useCallback(() => {
    const next = gemKey.trim();
    if (next === settings.gemini_api_key.trim()) return;
    void updateSettings({ gemini_api_key: next }).then(() => {
      app.toast(next ? "Gemini key saved — local engine unchanged" : "Gemini key removed — everything stays local", "ok");
      void refreshGemini();
    });
  }, [gemKey, settings.gemini_api_key, updateSettings, app, refreshGemini]);

  const embedSemantic = useCallback(async () => {
    if (!semanticBackend.semanticVectorise) return;
    setSemBusy("embed");
    try {
      for (let guard = 0; guard < 200; guard++) {
        const rep = await semanticBackend.semanticVectorise(48);
        setSemStatus((s) => (s ? { ...s, embedded: s.notes - rep.remaining, pending: rep.remaining } : s));
        if (rep.remaining === 0) break;
      }
      app.toast("Semantic index up to date", "ok");
      void refreshSemantic();
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setSemBusy("");
    }
  }, [semanticBackend, app, refreshSemantic]);

  const installSemantic = useCallback(async () => {
    if (!semanticBackend.semanticInstall) return;
    setSemBusy("install");
    try {
      const st = await semanticBackend.semanticInstall();
      setSemStatus(st);
      app.toast("Semantic model installed", "ok");
      setSemBusy("");
      await embedSemantic();
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
      setSemBusy("");
    }
  }, [semanticBackend, app, embedSemantic]);

  const suggestClusters = useCallback(async () => {
    if (!semanticBackend.semanticTagSuggestions) return;
    setSemBusy("cluster");
    try {
      setSemClusters(await semanticBackend.semanticTagSuggestions());
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setSemBusy("");
    }
  }, [semanticBackend, app]);

  const applyClusterTag = useCallback(
    async (c: TagSuggestion) => {
      const byId = new Map(notes.map((n) => [n.id, n]));
      let applied = 0;
      for (const id of c.note_ids) {
        const n = byId.get(id);
        if (!n || n.tags.includes(c.tag)) continue;
        await app.backend.setNoteTags(id, [...n.tags, c.tag]);
        applied++;
      }
      app.toast(applied ? `Tagged ${applied} streams · ${c.tag}` : `Already tagged · ${c.tag}`, "ok");
      void app.refreshAll();
    },
    [notes, app],
  );

  useEffect(() => {
    setBondWeight(settings.bond_semantic_weight ?? 0.3);
  }, [settings.bond_semantic_weight]);

  useEffect(() => {
    setWallAmount(settings.window_transparency ?? 0);
  }, [settings.window_transparency]);

  const commitWall = useCallback(
    (next: number) => {
      const v = Math.min(WALL_MAX, Math.max(0, Math.round(next)));
      if (v === settings.window_transparency) return;
      void updateSettings({ window_transparency: v });
      app.toast(v === 0 ? "Window · solid" : `Window transparency · ${v}%`);
    },
    [settings.window_transparency, updateSettings, app],
  );

  const commitBondWeight = useCallback(
    (next: number) => {
      const w = Math.min(1, Math.max(0, Math.round(next * 100) / 100));
      if (Math.abs(w - settings.bond_semantic_weight) < 0.001) return;
      void updateSettings({ bond_semantic_weight: w }).then(() => {
        void app.backend.setBondWeight?.(w).catch(() => undefined);
        app.toast(`Meaning in bonds · ${Math.round(w * 100)}%`, "ok");
      });
    },
    [settings.bond_semantic_weight, updateSettings, app],
  );

  // Honest progress for the manual rebuild — the same event the launch screen
  // reads when a cold vault opens.
  useEffect(() => {
    if (!isTauri()) return;
    let off: (() => void) | null = null;
    let gone = false;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const un = await listen<{ kind?: string; stage: string; done: number; total: number }>("vault-progress", (ev) => {
          if (ev.payload.kind === "reindex") setReindexProgress({ done: ev.payload.done, total: ev.payload.total });
        });
        if (gone) un();
        else off = un;
      } catch {
        /* browser demo — no progress events */
      }
    })();
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  const quietNote = useCallback((text: string) => {
    acknowledgeStill("reindex");
    setStillNote(text);
    if (stillTimer.current) window.clearTimeout(stillTimer.current);
    stillTimer.current = window.setTimeout(() => setStillNote(null), 2600);
  }, []);

  const rebuild = async () => {
    if (rebuilding) {
      // A second ask while the job runs is acknowledged, never double-run.
      quietNote("Still indexing — the rebuild is already running.");
      return;
    }
    setRebuilding(true);
    setReindex(null);
    setReindexProgress(null);
    setStillNote(null);
    try {
      const report = await w12.backend.vaultReindex();
      setReindex({ notes: report.notes, elapsed_ms: report.elapsed_ms });
      setIndexedAt(report.indexed_at_ms);
      app.toast(`Indexed ${fmt(report.notes)} streams in ${report.elapsed_ms} ms`, "ok");
      void app.refreshAll();
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setRebuilding(false);
      setReindexProgress(null);
    }
  };

  const exportAsw = async () => {
    const dir = await app.pickFolder();
    if (!dir) return;
    await app.exportAswVault(dir);
  };

  const startPairHost = async () => {
    setPairOpen(true);
    await pairStart();
  };

  const joinPair = async () => {
    if (!pairTicket.trim()) {
      app.toast("Paste the pairing ticket from the other device first", "error");
      return;
    }
    setPairOpen(true);
    const ok = await pairJoin(pairTicket.trim());
    if (ok) setPairTicket("");
  };

  const closePair = () => {
    if (pairing?.active) void pairCancel();
    setPairOpen(false);
  };

  const passphraseReady = vaultPassphrase.trim().length >= 8;

  return (
    <div className="settings" data-testid="settings-screen">
      <div className="settings-head">
        <div className="t-micro" style={{ color: "var(--accent-hi)" }}>
          SETTINGS
        </div>
        <h1>Settings</h1>
      </div>
      <div className="settings-grid">
        <nav className="snav" aria-label="Settings sections">
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className={section === item.id ? "on" : ""}
              data-sec={item.id}
              onClick={() => setSettingsSection(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="spane active" data-testid={`settings-pane-${section}`}>
          {section === "glance" && (
            <>
              <h2>At a glance</h2>
              <p className="sdesc">The system's state in plain sentences — no gauges to decode.</p>
              <div className="glance">
                <p>
                  <i />
                  <span>
                    Vault at <b>{vault?.path ?? "—"}</b> — <b>{fmt(notes.length)} streams</b>, indexed {shortAgo(indexedAt)}.
                  </span>
                </p>
                <p>
                  <i className={sync?.state === "synced" ? "" : sync?.state === "error" ? "rose" : "amber"} />
                  <span>
                    {sync?.state === "synced" ? (
                      sync.configured ? (
                        <>
                          Synced with <b>{activeDevices.length} devices</b> over iroh; last round{" "}
                          {sync.last_synced_ms ? shortAgo(sync.last_synced_ms) : "just now"}.
                        </>
                      ) : (
                        <>Synced locally — no peer or GitHub repository connected yet.</>
                      )
                    ) : sync?.state === "syncing" ? (
                      <>Syncing… {sync.pending_docs ? `${sync.pending_docs} documents pending.` : ""}</>
                    ) : sync?.state === "error" ? (
                      <>Sync error — {sync.last_error ?? "check Settings → Sync & devices"}.</>
                    ) : (
                      <>{sync?.configured ? "Offline" : "Local only"} — {sync?.last_error ?? "pair a device or connect GitHub to sync."}</>
                    )}
                  </span>
                </p>
                <p>
                  <i className={gh?.connected ? "" : "amber"} />
                  <span>
                    GitHub:{" "}
                    {gh?.connected ? (
                      <>
                        <b>connected to {gh.repo} on {gh.branch}</b> — local git stays authoritative.
                      </>
                    ) : (
                      <>
                        <b>not connected</b> — the vault stays local only.
                      </>
                    )}
                  </span>
                </p>
                <p>
                  <i className="accent" />
                  <span>
                    Publishing to <b>{site}/garden</b>; default visibility{" "}
                    <b>{VIS_LABEL[settings.default_visibility]}</b>.{" "}
                    {settings.publish_token.trim()
                      ? "Publish token is set."
                      : "No token in settings — the environment token is used when present."}
                  </span>
                </p>
                <p>
                  <i className={keys?.has_keys && keys.recovery_saved_at_ms ? "" : "amber"} />
                  <span>
                    {keys?.has_keys
                      ? keys.recovery_saved_at_ms
                        ? `Recovery passphrase saved ${timeAgo(keys.recovery_saved_at_ms)} · vault key epoch ${keys.epoch}.`
                        : "No recovery passphrase saved. A fresh device cannot boot without one."
                      : "Vault keys are not initialised yet — save a recovery passphrase under Keys."}
                  </span>
                </p>
                <p>
                  <i className="amber" />
                  <span>AI is off — every surface works without it.</span>
                </p>
              </div>
            </>
          )}

          {section === "modules" && (
            <>
              <h2>Modules</h2>
              <p className="sdesc">
                Four parts of Aswattha, each its own switch. A module that is on takes a place in the rail and opens its
                own screen; one that is off leaves no trace. Everything else in Aswattha works the same either way.
              </p>
              <div className="mod-cards">
                {MODULES.map((m) => (
                  <ModuleCard
                    key={m.id}
                    def={m}
                    on={moduleState[m.id]}
                    onChange={(next) => setModuleOn(moduleKey, m.id, next)}
                  />
                ))}
              </div>
              <PluginsPanel vaultKey={moduleKey} />
            </>
          )}

          {section === "vault" && (
            <>
              <h2>Vault</h2>
              <p className="sdesc">
                Plain Markdown on disk. The <code className="inline-code">.aswattha/</code> folder holds documents and
                metadata; the index lives in the state directory and can be rebuilt at any time.
              </p>
              <div className="s-card">
                <div className="kv">
                  <span className="k">Vault path</span>
                  <span className="v">
                    {vault?.path ?? "—"}{" "}
                    <button className="icon-btn sm" title="Copy path" aria-label="Copy vault path" onClick={() => copy(vault?.path ?? "", "vault path")}>
                      <Icon name="note" size={12} />
                    </button>
                  </span>
                </div>
                <div className="kv">
                  <span className="k">Size</span>
                  <span className="v">
                    {fmt(notes.length)} notes · {fmt(graph?.nodes.length ?? 0)} nodes · {fmt(graph?.edges.length ?? 0)} edges
                  </span>
                </div>
                <div className="kv">
                  <span className="k">Index</span>
                  <span className="v">
                    {fmt(notes.length)} streams · indexed {shortAgo(indexedAt)}
                  </span>
                </div>
                <div className="kv">
                  <span className="k">State directory</span>
                  <span className="v">{vault?.state_dir ?? "—"}</span>
                </div>
                <div className="kv">
                  <span className="k">Vault id</span>
                  <span className="v">{sync?.vault_id ?? "—"}</span>
                </div>
              </div>
              <div className="s-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Rebuild index</div>
                    <div className="sd">SQLite FTS5 + graph, rebuilt from the Markdown projection. Budget: 3 s per 1,000 notes.</div>
                    <div className="meter" aria-hidden="true">
                      <i
                        style={{
                          width: rebuilding
                            ? reindexProgress && reindexProgress.total > 0
                              ? `${Math.max(2, Math.round((reindexProgress.done / reindexProgress.total) * 100))}%`
                              : "38%"
                            : reindex
                              ? "100%"
                              : "0%",
                        }}
                        className={rebuilding && !reindexProgress ? "busy" : ""}
                      />
                    </div>
                    {rebuilding && (
                      <div className="wait-line" style={{ marginTop: 8 }} role="status" data-testid="reindex-progress">
                        <span>
                          {reindexProgress && reindexProgress.total > 0
                            ? `Indexing ${fmt(reindexProgress.done)} of ${fmt(reindexProgress.total)} streams…`
                            : "Indexing your streams…"}
                        </span>
                        <span className="wait-bar" data-determinate={reindexProgress && reindexProgress.total > 0 ? "true" : undefined}>
                          <i style={reindexProgress && reindexProgress.total > 0 ? { width: `${Math.round((reindexProgress.done / reindexProgress.total) * 100)}%` } : undefined} />
                        </span>
                      </div>
                    )}
                    {reindex && (
                      <div className="sd" style={{ marginTop: 6 }} data-testid="reindex-result">
                        {fmt(reindex.notes)} streams · {reindex.elapsed_ms} ms · indexed just now
                      </div>
                    )}
                  </div>
                  <div className="sc">
                    <button
                      className="ui-btn ui-btn-secondary"
                      data-testid="rebuild-btn"
                      aria-busy={rebuilding}
                      onClick={() => void rebuild()}
                    >
                      {rebuilding ? "Rebuilding…" : "Rebuild index"}
                    </button>
                  </div>
                </div>
                {stillNote && (
                  <div className="wait-note" data-tone="still" role="status" style={{ marginTop: 8 }} data-testid="still-working">
                    {stillNote}
                  </div>
                )}
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Projection</div>
                    <div className="sd">
                      Markdown is the readable projection; the Loro document is the source of truth. Re-import of equal
                      content is a no-op.
                    </div>
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Export .asw</div>
                    <div className="sd">
                      Write every stream as a .asw file — the plain-text stream language, one thought per line. Drop a
                      .asw back in through Import to read it as a stream.
                    </div>
                  </div>
                  <div className="sc">
                    <button
                      className="ui-btn ui-btn-secondary"
                      data-testid="export-asw-btn"
                      onClick={() => void exportAsw()}
                    >
                      Export .asw
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {section === "sync" && (
            <>
              <h2>Sync &amp; devices</h2>
              <p className="sdesc">
                Encrypted peer-to-peer sync over iroh, plus a private GitHub repository as the off-site copy. Git is the
                transport; the Loro CRDT is the merger — text never conflicts and git never text-merges Markdown.
              </p>

              <div className="s-card">
                <div className="sync-state-row">
                  <span className="state-chip" data-s={syncChip}>
                    <i />
                    <span data-testid="sync-state-label">{syncStateLabel}</span>
                  </span>
                  <span className="mono sync-transport">{sync?.transport ?? "iroh · ALPN aswattha/sync/1"}</span>
                  <button className="ui-btn ui-btn-primary" data-testid="sync-now-btn" disabled={syncBusy === "sync" || sync?.state === "syncing"} onClick={() => void syncNow()}>
                    {syncBusy === "sync" || sync?.state === "syncing" ? "Syncing…" : "Sync now"}
                  </button>
                </div>
                <div className="kv">
                  <span className="k">Last round</span>
                  <span className="v">
                    {sync?.last_synced_ms ? `${shortAgo(sync.last_synced_ms)} · ${new Date(sync.last_synced_ms).toLocaleString("en-GB")}` : "never"}
                  </span>
                </div>
                <div className="kv">
                  <span className="k">Pending documents</span>
                  <span className="v">{sync?.pending_docs ?? 0}</span>
                </div>
                <div className="kv">
                  <span className="k">Peer</span>
                  <span className="v">{sync?.peer ?? "none yet"}</span>
                </div>
                {sync?.conflict && (
                  <div className={`s-notice ${sync.conflict.kind === "merged" ? "info" : "bad"}`} data-testid="settings-conflict">
                    <b>{sync.conflict.kind === "merged" ? "Merged" : sync.conflict.kind === "skipped" ? "Key epoch" : "Rejected"}:</b>{" "}
                    {sync.conflict.message}
                  </div>
                )}
                {sync?.last_error && (
                  <div className="s-notice bad" data-testid="settings-sync-error">
                    {sync.last_error}
                  </div>
                )}
                <div className="s-notice neutral">
                  Conflict handling · concurrent edits merge at character level in the Loro CRDT; a rejected push becomes a
                  CRDT merge and re-commit (no conflict files, no force-push). Every merge is a readable commit.
                </div>
              </div>

              <div className="s-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Devices</div>
                    <div className="sd">
                      {otherActive.length === 0
                        ? "Only this device holds the vault key. Pair another to sync."
                        : `${activeDevices.length} devices hold the vault key. Revoking rotates the vault key for future bundles.`}
                    </div>
                  </div>
                  <div className="sc">
                    <button
                      className="ui-btn ui-btn-primary"
                      data-testid="pair-btn"
                      onClick={() => {
                        if (pairOpen && pairing?.active) {
                          closePair();
                        } else {
                          setPairOpen(true);
                        }
                      }}
                    >
                      Pair a device
                    </button>
                  </div>
                </div>
                <div className="dev-list" data-testid="device-list">
                  {[...activeDevices, ...revokedDevices].map((d) => (
                    <div className={`dev-row ${d.revoked_at_ms ? "revoked" : ""}`} key={d.device_id} data-device={d.name}>
                      <span className="dev-ico">
                        <Icon name="vault" size={16} />
                      </span>
                      <div className="dev-body">
                        <div className="dev-name">
                          {d.name}
                          {d.is_current && <span className="this">this device</span>}
                          {d.revoked_at_ms && <span className="revoked-chip">revoked</span>}
                        </div>
                        <div className="dev-meta">
                          {d.revoked_at_ms
                            ? `revoked ${timeAgo(d.revoked_at_ms)}`
                            : `added ${timeAgo(d.added_at_ms)}`}{" "}
                          · {d.short_id} · epoch {d.key_epoch}
                        </div>
                      </div>
                      {!d.is_current && !d.revoked_at_ms && (
                        <HoldAction
                          label="Hold to revoke"
                          holdingLabel="Revoking…"
                          disabled={syncBusy === "revoke"}
                          testId={`revoke-${d.name}`}
                          onComplete={() => revokeDevice(d.device_id, vaultPassphrase || undefined)}
                        />
                      )}
                    </div>
                  ))}
                </div>

                {pairOpen && (
                  <div className="pair-sheet show" data-testid="pair-sheet">
                    {!pairing || pairing.state === "idle" || pairing.state === "cancelled" ? (
                      <>
                        <div className="ps-label">Pair a device · SAS key handoff</div>
                        <div className="ps-hint">
                          Both devices show the same short code. Only after both confirm does the vault key get wrapped for
                          the new device. No third party ever sees it.
                        </div>
                        <div className="ps-actions" style={{ flexWrap: "wrap", alignItems: "center" }}>
                          <button className="ui-btn ui-btn-primary" data-testid="pair-host" onClick={() => void startPairHost()}>
                            Host this vault
                          </button>
                          <span className="ps-or">or</span>
                          <input
                            className="s-input"
                            style={{ flex: "1 1 240px" }}
                            data-testid="pair-ticket-input"
                            placeholder="Paste pairing ticket (aswattha-pair-v1:…)"
                            value={pairTicket}
                            spellCheck={false}
                            onChange={(e) => setPairTicket(e.target.value)}
                          />
                          <button className="ui-btn ui-btn-secondary" data-testid="pair-join" onClick={() => void joinPair()}>
                            Join a vault
                          </button>
                          <button className="ui-btn ui-btn-secondary" onClick={() => setPairOpen(false)}>
                            Close
                          </button>
                        </div>
                        {pairing?.state === "cancelled" && pairing.error && (
                          <div className="ps-error" data-testid="pair-error">{pairing.error}</div>
                        )}
                      </>
                    ) : pairing.state === "error" ? (
                      <>
                        <div className="ps-label">Pairing failed</div>
                        <div className="ps-error" data-testid="pair-error">{pairing.error ?? "Pairing failed"}</div>
                        <div className="ps-actions">
                          <button className="ui-btn ui-btn-primary" onClick={() => void startPairHost()}>
                            Try again
                          </button>
                          <button className="ui-btn ui-btn-secondary" onClick={closePair}>
                            Close
                          </button>
                        </div>
                      </>
                    ) : pairing.state === "paired" ? (
                      <>
                        <div className="ps-label">Paired · key handed over</div>
                        <div className="ps-hint">
                          {pairing.peer_name ? `Paired with ${pairing.peer_name}.` : "Pairing complete."} The new device holds
                          the vault key for epoch {keys?.epoch ?? 1}.
                        </div>
                        <div className="ps-actions">
                          <button className="ui-btn ui-btn-primary" data-testid="pair-done" onClick={closePair}>
                            Done
                          </button>
                        </div>
                      </>
                    ) : pairing.state === "confirm" ? (
                      <>
                        <div className="ps-label">Pairing code · compare on both screens</div>
                        <div className="ps-code" data-testid="pair-sas">{pairing.sas ?? "····-····"}</div>
                        <div className="ps-hint">
                          Compare this code on the other device. Only confirm when both screens show the same code — a
                          different code means the connection is being intercepted.
                        </div>
                        <div className="ps-actions">
                          <button className="ui-btn ui-btn-primary" data-testid="pair-confirm" onClick={() => void pairConfirm(true)}>
                            Codes match · Pair
                          </button>
                          <button className="ui-btn ui-btn-secondary" data-testid="pair-reject" onClick={() => void pairConfirm(false)}>
                            Reject
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="ps-label">{pairing.role === "host" ? "WAITING FOR THE OTHER DEVICE" : "CONNECTING TO HOST"}</div>
                        {pairing.role === "host" && pairing.ticket && (
                          <>
                            <div className="ps-ticket" data-testid="pair-ticket">{pairing.ticket}</div>
                            <div className="ps-hint">
                              On the other device: Settings → Sync &amp; devices → Pair a device → paste this ticket → Join a
                              vault. The pairing code appears here as soon as it connects.
                            </div>
                            <div className="ps-actions" style={{ marginBottom: 10 }}>
                              <button className="ui-btn ui-btn-secondary" onClick={() => copy(pairing.ticket ?? "", "pairing ticket")}>
                                Copy ticket
                              </button>
                            </div>
                          </>
                        )}
                        {pairing.role === "joiner" && (
                          <div className="ps-hint">Waiting for the host to reply with the pairing code…</div>
                        )}
                        <div className="ps-actions">
                          <button className="ui-btn ui-btn-secondary" data-testid="pair-cancel" onClick={closePair}>
                            Cancel
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

            </>
          )}

          {section === "github" && (
            <>
              <h2>GitHub</h2>
              <p className="sdesc">
                A private GitHub repository as the off-site copy. Git is the transport; the Loro CRDT is the merger — text
                never conflicts and git never text-merges Markdown.
              </p>
              <div className="s-card">
                <div className="gh-hero">
                  <span className="gh-ico">
                    <Icon name="branch" size={20} />
                  </span>
                  <div className="gh-meta">
                    <div className="gh-repo">{gh?.connected ? gh.repo : settings.github_repo || "no repository yet"}</div>
                    <div className="gh-sub">
                      <span className={`gh-dot ${gh?.connected ? "on" : syncBusy === "github-connect" ? "busy" : ""}`} style={{ display: "inline-block", marginRight: 6 }} />
                      {gh?.connected
                        ? `Connected · branch ${gh.branch}`
                        : syncBusy === "github-connect"
                          ? "Connecting to GitHub…"
                          : "Not connected · vault is local only"}
                    </div>
                  </div>
                  <span className="state-chip" data-s={gh?.connected ? "green" : syncBusy === "github-connect" ? "accent" : ""} style={{ marginLeft: "auto" }}>
                    <i />
                    <span>{gh?.connected ? "Connected" : syncBusy === "github-connect" ? "Connecting…" : "Disconnected"}</span>
                  </span>
                </div>
                <div className="s-fields">
                  <label className="full">
                    Repository
                    <input
                      className="s-input wide"
                      data-testid="gh-repo"
                      value={ghRepo}
                      placeholder="owner/repo"
                      spellCheck={false}
                      disabled={!!gh?.connected || syncBusy === "github-connect"}
                      onChange={(e) => setGhRepo(e.target.value)}
                      onBlur={() => saveGhField("github_repo", ghRepo)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                    />
                  </label>
                  <label>
                    Branch
                    <input
                      className="s-input wide"
                      data-testid="gh-branch"
                      value={ghBranch}
                      placeholder="main"
                      spellCheck={false}
                      disabled={!!gh?.connected || syncBusy === "github-connect"}
                      onChange={(e) => setGhBranch(e.target.value)}
                      onBlur={() => saveGhField("github_branch", ghBranch)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                    />
                  </label>
                  <label>
                    Remote
                    <input className="s-input wide" value={gh?.remote_url || "origin"} spellCheck={false} disabled readOnly />
                  </label>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">{gh?.connected ? "Disconnect this repository" : "Connect repository"}</div>
                    <div className="sd">
                      {gh?.connected
                        ? `Local git stays intact; Aswattha stops pushing commits.${gh.last_push_ms ? ` Last push ${shortAgo(gh.last_push_ms)}.` : ""}`
                        : "Pushes the vault as plain Markdown commits plus encrypted sync bundles using your system git credentials."}
                    </div>
                  </div>
                  <div className="sc">
                    {gh?.connected ? (
                      <button className="ui-btn ui-btn-secondary" data-testid="gh-disconnect" disabled={syncBusy !== null} onClick={() => void githubDisconnect()}>
                        Disconnect
                      </button>
                    ) : (
                      <button
                        className="ui-btn ui-btn-primary"
                        data-testid="gh-connect"
                        disabled={syncBusy === "github-connect"}
                        onClick={() => void githubConnect(ghRepo, ghBranch)}
                      >
                        {syncBusy === "github-connect" ? "Connecting…" : "Connect repository"}
                      </button>
                    )}
                  </div>
                </div>
                {gh?.connected && (
                  <>
                    <div className="srow-s">
                      <div className="sl">
                        <div className="st">Bridge actions</div>
                        <div className="sd">
                          {gh.last_action ? `${gh.last_action}${gh.last_push_ms ? ` · last push ${shortAgo(gh.last_push_ms)}` : ""}${gh.last_pull_ms ? ` · last pull ${shortAgo(gh.last_pull_ms)}` : ""}` : "Push commits the vault; pull imports remote bundles; sync does both."}
                        </div>
                      </div>
                      <div className="sc">
                        <button className="ui-btn ui-btn-secondary" data-testid="gh-pull" disabled={syncBusy !== null} onClick={() => void githubPull()}>
                          {syncBusy === "github-pull" ? "Pulling…" : "Pull"}
                        </button>
                        <button className="ui-btn ui-btn-secondary" data-testid="gh-push" disabled={syncBusy !== null} onClick={() => void githubPush()}>
                          {syncBusy === "github-push" ? "Pushing…" : "Push"}
                        </button>
                        <button className="ui-btn ui-btn-secondary" data-testid="gh-sync" disabled={syncBusy !== null} onClick={() => void githubSync()}>
                          {syncBusy === "github-sync" ? "Syncing…" : "Sync"}
                        </button>
                      </div>
                    </div>
                    {gh.last_error && (
                      <div className="s-notice bad" data-testid="gh-error">
                        {gh.last_error}
                      </div>
                    )}
                  </>
                )}
                <ToggleRow
                  title="Push on save"
                  desc="Commits are batched: one push after 2 minutes of quiet, or on Save version. Manual Push and Sync always work."
                  checked={settings.github_auto_push}
                  testId="gh-auto-push"
                  onChange={(v) => void updateSettings({ github_auto_push: v })}
                />
              </div>
            </>
          )}

          {section === "keys" && (
            <>
              <h2>Keys</h2>
              <p className="sdesc">
                The vault key is wrapped per device with age. Rotating re-wraps it for every device; revoked devices stay
                locked out. Keep the recovery bundle offline.
              </p>
              <div className="s-card">
                <div className="kv">
                  <span className="k">Vault key fingerprint</span>
                  <span className="v" data-testid="key-fingerprint">
                    {keys?.has_keys ? `${keys.fingerprint} · epoch ${keys.epoch}` : "not initialised"}
                  </span>
                </div>
                <div className="kv">
                  <span className="k">Recovery passphrase</span>
                  <span className="v" style={{ color: keys?.recovery_saved_at_ms ? "var(--green)" : "var(--amber)" }} data-testid="recovery-state">
                    {keys?.recovery_saved_at_ms ? `Saved · ${dayLabel(keys.recovery_saved_at_ms)}` : "Not saved"}
                  </span>
                </div>
                {!keys?.recovery_saved_at_ms && (
                  <div className="srow-s">
                    <div className="sl">
                      <div className="st">Save a recovery passphrase</div>
                      <div className="sd">
                        No recovery passphrase saved. A fresh device cannot boot from the repo without one. The passphrase is
                        kept in memory for this session; the vault file only stores the age-encrypted recovery copy.
                      </div>
                    </div>
                    <div className="sc">
                      <input
                        className="s-input"
                        type="password"
                        data-testid="keys-passphrase"
                        placeholder="At least 8 characters"
                        value={vaultPassphrase}
                        autoComplete="new-password"
                        onChange={(e) => setVaultPassphrase(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && passphraseReady) void initKeys(vaultPassphrase);
                        }}
                      />
                      <button
                        className="ui-btn ui-btn-primary"
                        data-testid="keys-save"
                        disabled={!passphraseReady || syncBusy === "keys"}
                        onClick={() => void initKeys(vaultPassphrase)}
                      >
                        {syncBusy === "keys" ? "Saving…" : "Save passphrase"}
                      </button>
                    </div>
                  </div>
                )}
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Export recovery bundle</div>
                    <div className="sd">
                      The age-encrypted recovery envelope (<code className="inline-code">recovery.age</code>). Keep it offline;
                      it is useless without the passphrase.
                    </div>
                  </div>
                  <div className="sc">
                    <button className="ui-btn ui-btn-secondary" data-testid="export-recovery" disabled={!keys?.has_keys} onClick={() => void exportRecovery()}>
                      Export bundle
                    </button>
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Rotate vault key</div>
                    <div className="sd">
                      Rotating re-wraps the vault key for every device. Revoked devices stay locked out; existing bundles are
                      not re-encrypted. Uses the recovery passphrase above.
                    </div>
                    {!passphraseReady && (
                      <div className="sd" style={{ color: "var(--amber)" }}>
                        Enter the recovery passphrase above (8+ characters) to enable rotation.
                      </div>
                    )}
                  </div>
                  <div className="sc">
                    <HoldAction
                      label="Hold to rotate"
                      holdingLabel="Rotating…"
                      disabled={!passphraseReady || syncBusy === "rotate" || !keys?.has_keys}
                      testId="rotate-key"
                      onComplete={() => rotateKey(vaultPassphrase)}
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {section === "appearance" && (
            <>
              <h2>Appearance</h2>
              <p className="sdesc">
                Night is neutral black — Onyx is true black, Ink a soft charcoal — with one muted accent for selection, focus
                and links. Day is warm paper, never flat white. Source Serif 4 carries reading and writing, Archivo
                carries the interface, Basteleur keeps the wordmark and quotes, JetBrains Mono holds the instruments.
              </p>
              <div className="s-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Theme</div>
                    <div className="sd">Auto follows the system light / dark preference.</div>
                  </div>
                  <div className="sc">
                    <span className="theme-glyph" aria-hidden="true">
                      <Icon name={app.theme === "night" ? "moon" : "sun"} size={16} />
                    </span>
                    <Seg<ThemeMode>
                      label="Theme"
                      testId="set-theme"
                      value={settings.theme_mode}
                      options={[
                        { id: "day", label: "Day" },
                        { id: "night", label: "Night" },
                        { id: "auto", label: "Auto" },
                      ]}
                      onChange={(v) => {
                        void updateSettings({ theme_mode: v });
                        app.toast(v === "auto" ? "Theme · auto" : v === "night" ? "Theme · night" : "Theme · day");
                      }}
                    />
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Night finish</div>
                    <div className="sd">Onyx is true black with neutral glass; Ink is a soft charcoal. Applies in Night.</div>
                  </div>
                  <div className="sc">
                    <Seg<NightStyle>
                      label="Night finish"
                      testId="set-night"
                      value={settings.night_style}
                      options={NIGHT_OPTIONS}
                      onChange={(v) => {
                        void updateSettings({ night_style: v });
                        app.toast(`Night · ${v === "ink" ? "Ink" : "Onyx"}`);
                      }}
                    />
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Glass intensity</div>
                    <div className="sd">How much the chrome refracts the light behind it: blur, saturation and rim strength. Off is flat and opaque.</div>
                  </div>
                  <div className="sc">
                    <Seg<GlassLevel>
                      label="Glass intensity"
                      testId="set-glass"
                      value={settings.glass}
                      options={GLASS_OPTIONS}
                      onChange={(v) => {
                        void updateSettings({ glass: v });
                        app.toast(`Glass · ${v}`);
                      }}
                    />
                  </div>
                </div>
                <div className="srow-s" data-testid="set-wall">
                  <div className="sl">
                    <div className="st">Window transparency</div>
                    <div className="sd">
                      The whole window turns to glass over the desktop — the wallpaper shows faintly through a blur. 0% is
                      solid.
                    </div>
                  </div>
                  <div className="sc">
                    <WallPreview bleed={wallBleed(wallAmount, app.theme)} />
                    <input
                      type="range"
                      className="s-range s-range-wall"
                      data-testid="set-wall-amount"
                      min={0}
                      max={WALL_MAX}
                      step={1}
                      value={wallAmount}
                      aria-label="Window transparency"
                      onChange={(e) => setWallAmount(Number(e.target.value))}
                      onPointerUp={(e) => commitWall(Number((e.target as HTMLInputElement).value))}
                      onKeyUp={(e) => commitWall(Number((e.target as HTMLInputElement).value))}
                      onBlur={(e) => commitWall(Number((e.target as HTMLInputElement).value))}
                    />
                    <span className="s-range-val" data-testid="set-wall-val">
                      {wallAmount}%
                    </span>
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Accent</div>
                    <div className="sd">One muted accent for selection, focus and links. Dusty indigo is the house colour; the other five are the same dusted family on the neutral base.</div>
                  </div>
                  <div className="sc">
                    <div className="swatches" role="group" aria-label="Accent">
                      {ACCENT_SWATCHES.map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          className={`swatch ${settings.accent === a.id ? "on" : ""}`}
                          style={{ background: a.color }}
                          title={a.label}
                          aria-label={`Accent ${a.label}`}
                          data-accent={a.id}
                          onClick={() => {
                            void updateSettings({ accent: a.id });
                            app.toast(`Accent · ${a.id}`);
                          }}
                        />
                      ))}
                    </div>
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Content zoom</div>
                    <div className="sd">
                      Scales reading and writing surfaces only. The title bar, sidebar and status bar stay put. Shortcuts:
                      Ctrl + = / − / 0.
                    </div>
                  </div>
                  <div className="sc">
                    <Seg<number>
                      label="Content zoom"
                      testId="set-content-zoom"
                      value={Math.round(app.zoom * 100)}
                      options={ZOOM_STEPS.map((z) => ({ id: Math.round(z * 100), label: `${Math.round(z * 100)}%` }))}
                      onChange={(v) => {
                        app.setZoom(v / 100);
                        app.toast(`Content zoom · ${v}%`);
                      }}
                    />
                  </div>
                </div>
              </div>
              <div className="s-card">
                <ToggleRow
                  title="Film grain"
                  desc="One static grain overlay over the whole window; the surface textures yield to it while it is on."
                  checked={settings.grain}
                  testId="set-grain"
                  onChange={(v) => void updateSettings({ grain: v })}
                />
                <ToggleRow
                  title="Basteleur reading face"
                  desc="Stream bodies switch from Source Serif 4 to Basteleur Moonlight; the interface stays Archivo."
                  checked={settings.serif_face}
                  testId="set-serif"
                  onChange={(v) => void updateSettings({ serif_face: v })}
                />
                <ToggleRow
                  title="Reduce motion"
                  desc="Freezes graph time and removes entrance motion. Mirrors the OS setting when off."
                  checked={settings.reduced_motion}
                  testId="set-reduced"
                  onChange={(v) => void updateSettings({ reduced_motion: v })}
                />
              </div>
            </>
          )}

          {section === "editor" && (
            <>
              <h2>Editor</h2>
              <p className="sdesc">
                Every sentence is a note. A note can own children — branch deeper with Tab or the branch button — and
                folded branches keep their depth behind a chip.
              </p>
              <div className="s-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Editor model</div>
                    <div className="sd">Sentence stream shows branches, indent guides and the outline. Document flattens the same notes into paragraphs.</div>
                  </div>
                  <div className="sc">
                    <Seg<"stream" | "document">
                      label="Editor model"
                      testId="set-editor-mode"
                      value={settings.editor_mode}
                      options={[
                        { id: "stream", label: "Stream" },
                        { id: "document", label: "Document" },
                      ]}
                      onChange={(v) => void updateSettings({ editor_mode: v })}
                    />
                  </div>
                </div>
                <ToggleRow
                  title="Indent guides"
                  desc="A hairline per ancestor beside a nested note."
                  checked={settings.indent_guides}
                  testId="set-indent-guides"
                  onChange={(v) => void updateSettings({ indent_guides: v })}
                />
                <ToggleRow
                  title="History rail"
                  desc="Manual saves in accent, quiet saves folded, deleted takes at the foot of each note."
                  checked={settings.show_rail}
                  testId="set-show-rail"
                  onChange={(v) => void updateSettings({ show_rail: v })}
                />
              </div>
              <div className="s-card">
                <ToggleRow
                  title="Link autocomplete"
                  desc="Typing [[ lists every stream; ![[ embeds a note. Plain titles become links when you finish the word."
                  checked={settings.link_autocomplete}
                  testId="set-link-autocomplete"
                  onChange={(v) => void updateSettings({ link_autocomplete: v })}
                />
                <ToggleRow
                  title="Live embeds"
                  desc="An embedded note re-renders when its source note changes."
                  checked={settings.embeds_live}
                  testId="set-embeds-live"
                  onChange={(v) => void updateSettings({ embeds_live: v })}
                />
                <ToggleRow
                  title="Lexicon highlights"
                  desc="Subtle underline on the words worth learning while reading or writing; hover for the gloss, click to open the word. Words you already know stay quiet."
                  checked={settings.lexicon_highlight}
                  testId="set-lexicon-highlight"
                  onChange={(v) => void updateSettings({ lexicon_highlight: v })}
                />
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Which words get underlined</div>
                    <div className="sd">Core words (the top 1,000 — “link”, “state”) are never underlined by default. Rare only is the quietest; All also marks everyday words.</div>
                  </div>
                  <div className="sc">
                    <Seg<LexiconHighlightBand>
                      label="Lexicon highlight level"
                      testId="set-lexicon-band"
                      value={settings.lexicon_highlight_band ?? "rare"}
                      options={[
                        { id: "rare", label: "Rare only" },
                        { id: "uncommon", label: "Uncommon + Rare" },
                        { id: "all", label: "All" },
                      ]}
                      onChange={(v) => {
                        void updateSettings({ lexicon_highlight_band: v });
                        app.toast(
                          v === "rare" ? "Highlights · rare words only" : v === "all" ? "Highlights · every lexicon word" : "Highlights · uncommon + rare",
                        );
                      }}
                    />
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Marks</div>
                    <div className="sd">Select text for the floating toolbar: five highlight colours, five text colours, clear.</div>
                  </div>
                  <div className="sc">
                    <span className="mono">5 + 5</span>
                  </div>
                </div>
              </div>
            </>
          )}

          {section === "publish" && (
            <>
              <h2>Publishing</h2>
              <p className="sdesc">
                Manual publish always shows the diff first: NEW / CHANGED / UNCHANGED / REMOVED. Drafts and private streams
                never auto-publish.
              </p>
              <div className="s-card">
                <div className="s-fields">
                  <label className="full">
                    Site
                    <input
                      className="s-input wide"
                      data-testid="pub-site"
                      value={pubSite}
                      placeholder="study.ryzhe.me"
                      spellCheck={false}
                      onChange={(e) => setPubSite(e.target.value)}
                      onBlur={() => savePublishField("publish_site", pubSite)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                    />
                  </label>
                  <label className="full">
                    Publish token
                    <input
                      className="s-input wide tok-mask"
                      data-testid="pub-token"
                      type="password"
                      value={pubToken}
                      placeholder="Bearer token (or leave empty to use ASWATTHA_PUBLISH_TOKEN)"
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(e) => setPubToken(e.target.value)}
                      onBlur={() => savePublishField("publish_token", pubToken)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                    />
                  </label>
                </div>
                <div className="kv">
                  <span className="k">Endpoint</span>
                  <span className="v">{settings.publish_site} · /api/publish</span>
                </div>
                <div className="kv">
                  <span className="k">Token state</span>
                  <span className="v" style={{ color: settings.publish_token.trim() ? "var(--green)" : "var(--amber)" }} data-testid="token-state">
                    {settings.publish_token.trim()
                      ? "set · from settings · bearer"
                      : "not in settings — uses ASWATTHA_PUBLISH_TOKEN / token file when present"}
                  </span>
                </div>
              </div>
              <div className="s-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Default visibility</div>
                    <div className="sd">Applied to streams the first time you publish them (Private streams stay local; Unlisted is hidden behind the study-site login; Garden is public).</div>
                  </div>
                  <div className="sc">
                    <Seg<Visibility>
                      label="Default visibility"
                      testId="set-visibility"
                      value={settings.default_visibility}
                      options={[
                        { id: "private", label: "Private" },
                        { id: "unlisted", label: "Unlisted" },
                        { id: "public", label: "Garden" },
                      ]}
                      onChange={(v) => void updateSettings({ default_visibility: v })}
                    />
                  </div>
                </div>
                <ToggleRow
                  title="Auto-publish streams marked publish: true"
                  desc="Off. Only Garden/Unlisted streams with the flag update when saved; drafts and private streams never auto-publish."
                  checked={settings.auto_publish}
                  testId="set-auto-publish"
                  onChange={(v) => void updateSettings({ auto_publish: v })}
                />
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Publish dialog</div>
                    <div className="sd">Open a stream and press Publish. The dialog shows the vault diff, the stream's paragraph diff, a reader preview, rollback and unpublish.</div>
                  </div>
                  <div className="sc">
                    <button
                      className="ui-btn ui-btn-secondary"
                      onClick={() => {
                        if (app.activeTab.kind === "note" && app.activeTab.noteId) {
                          w12.openPublish(app.activeTab.noteId);
                        } else {
                          app.toast("Open a stream first, then press Publish");
                        }
                      }}
                    >
                      Open publish for current stream
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {section === "advanced" && (
            <>
              <h2>Advanced</h2>
              <p className="sdesc">Paths, logs and diagnostics. Everything here stays on this machine.</p>
              <div className="s-card">
                <div className="kv">
                  <span className="k">State directory</span>
                  <span className="v">
                    {vault?.state_dir ?? "—"}{" "}
                    <button className="icon-btn sm" title="Copy state directory" aria-label="Copy state directory" onClick={() => copy(vault?.state_dir ?? "", "state directory")}>
                      <Icon name="note" size={12} />
                    </button>
                  </span>
                </div>
                <div className="kv">
                  <span className="k">Index path</span>
                  <span className="v">
                    {vault?.index_path ?? "—"}{" "}
                    <button className="icon-btn sm" title="Copy index path" aria-label="Copy index path" onClick={() => copy(vault?.index_path ?? "", "index path")}>
                      <Icon name="note" size={12} />
                    </button>
                  </span>
                </div>
                <div className="kv">
                  <span className="k">Log file</span>
                  <span className="v">
                    {vault?.state_dir ? `${vault.state_dir}/aswattha.log` : "—"}{" "}
                    <button
                      className="icon-btn sm"
                      title="Copy log path"
                      aria-label="Copy log path"
                      onClick={() => copy(vault?.state_dir ? `${vault.state_dir}/aswattha.log` : "", "log path")}
                    >
                      <Icon name="note" size={12} />
                    </button>
                  </span>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Log level</div>
                    <div className="sd">Recorded locally, nothing sent. Debug writes more detail about index and sync rounds.</div>
                  </div>
                  <div className="sc">
                    <Seg<"info" | "debug">
                      label="Log level"
                      testId="set-log-level"
                      value={logLevel}
                      options={[
                        { id: "info", label: "info" },
                        { id: "debug", label: "debug" },
                      ]}
                      onChange={(v) => {
                        setLogLevel(v);
                        try {
                          localStorage.setItem("aswattha.logLevel", v);
                        } catch {
                          /* ignore */
                        }
                        app.toast(`Log level · ${v}`);
                      }}
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {section === "semantic" && (
            <>
              <h2>Semantic engine</h2>
              <p className="sdesc">
                A 23 MB model reads your streams on this machine and lets search find by meaning, not only by words. Nothing
                leaves the device and it works offline.
              </p>
              <div className="s-card" data-testid="semantic-card">
                {!semStatus ? (
                  <div className="srow-s">
                    <div className="sl">
                      <div className="st">Local semantic engine</div>
                      <div className="sd">Only available in the desktop app with a vault open.</div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="srow-s">
                      <div className="sl">
                        <div className="st">{semStatus.installed ? "Installed — all-MiniLM-L6-v2 (int8)" : "Not installed yet"}</div>
                        <div className="sd" data-testid="semantic-desc">
                          {semStatus.installed
                            ? `${fmt(semStatus.embedded)} of ${fmt(semStatus.notes)} streams embedded · ${semStatus.dim}-dim vectors on this machine.`
                            : semBusy === "install" && semStatus.downloading && (semStatus.total ?? 0) > 0
                              ? `Downloading ${((semStatus.downloaded ?? 0) / 1e6).toFixed(1)} of ${((semStatus.total ?? 0) / 1e6).toFixed(1)} MB · ${Math.min(100, Math.round(((semStatus.downloaded ?? 0) / (semStatus.total ?? 1)) * 100))}% — then everything runs locally.`
                              : "One download of 23 MB, then everything runs locally."}
                        </div>
                      </div>
                      <div className="sc">
                        {semStatus.installed ? (
                          <button
                            type="button"
                            className="pill"
                            data-testid="semantic-embed"
                            disabled={semBusy !== "" || semStatus.pending === 0}
                            onClick={() => void embedSemantic()}
                          >
                            {semBusy === "embed"
                              ? `Embedding ${fmt(semStatus.notes - semStatus.pending)} of ${fmt(semStatus.notes)}…`
                              : semStatus.pending === 0
                                ? "Up to date"
                                : `Embed ${fmt(semStatus.pending)} remaining`}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="ui-btn ui-btn-primary"
                            data-testid="semantic-install"
                            disabled={semBusy !== ""}
                            onClick={() => void installSemantic()}
                          >
                            {semBusy === "install" ? "Downloading…" : "Install · 23 MB"}
                          </button>
                        )}
                      </div>
                    </div>
                    {semStatus.installed && semBusy === "embed" && (
                      <div className="srow-s">
                        <div className="sl">
                          <div className="wait-line" role="status" data-testid="embed-progress">
                            <span>Embedding your streams · {fmt(semStatus.notes - semStatus.pending)} of {fmt(semStatus.notes)}</span>
                            <span className="wait-bar" data-determinate="true">
                              <i style={{ width: `${semStatus.notes > 0 ? Math.max(2, Math.round(((semStatus.notes - semStatus.pending) / semStatus.notes) * 100)) : 0}%` }} />
                            </span>
                          </div>
                        </div>
                      </div>
                    )}
                    {semStatus.installed && (
                      <div className="srow-s">
                        <div className="sl">
                          <div className="st">Suggested tags</div>
                          <div className="sd">Group the vault by meaning and propose the tag each group already shares. One tap applies it.</div>
                        </div>
                        <div className="sc">
                          <button
                            type="button"
                            className="pill"
                            data-testid="semantic-suggest-tags"
                            disabled={semBusy !== "" || semStatus.pending > 0}
                            onClick={() => void suggestClusters()}
                          >
                            {semBusy === "cluster" ? "Clustering…" : "Suggest tags"}
                          </button>
                        </div>
                      </div>
                    )}
                    {semClusters && semClusters.length > 0 && (
                      <div className="sem-clusters" data-testid="semantic-clusters">
                        {semClusters.map((c) => (
                          <button
                            key={c.tag + c.note_ids.length}
                            type="button"
                            className="sem-cluster"
                            data-testid="semantic-cluster"
                            onClick={() => void applyClusterTag(c)}
                          >
                            <b>{c.tag}</b>
                            <span>
                              {c.note_ids.length} notes · {c.terms.slice(0, 3).join(", ")}
                            </span>
                            <em>Apply tag</em>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="s-card" data-testid="bond-weight-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">How much meaning counts in the Gardener</div>
                    <div className="sd">
                      How strongly the local model’s sense of similarity weighs on “similar” bonds behind the graph. 0% is
                      wording only; 30% is the default.
                    </div>
                  </div>
                  <div className="sc">
                    <input
                      type="range"
                      className="s-range"
                      data-testid="bond-weight"
                      min={0}
                      max={1}
                      step={0.05}
                      value={bondWeight}
                      aria-label="Semantic weight in bonds"
                      onChange={(e) => setBondWeight(Number(e.target.value))}
                      onPointerUp={(e) => commitBondWeight(Number((e.target as HTMLInputElement).value))}
                      onKeyUp={(e) => commitBondWeight(Number((e.target as HTMLInputElement).value))}
                      onBlur={(e) => commitBondWeight(Number((e.target as HTMLInputElement).value))}
                    />
                    <span className="s-range-val" data-testid="bond-weight-val">
                      {Math.round(bondWeight * 100)}%
                    </span>
                  </div>
                </div>
              </div>

              <div className="s-card" data-testid="gemini-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Optional: Gemini — leaves your machine</div>
                    <div className="sd">
                      An optional second opinion for tag suggestions: the stream’s title and first 4,000 characters go to
                      Google with your own free-tier key. The local engine answers first and its work stays on this machine;
                      answers are cached so the same stream is never sent twice. No key — nothing ever leaves this machine.
                    </div>
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Gemini API key</div>
                    <div className="sd" data-testid="gemini-state">
                      {gemStatus?.configured
                        ? `${gemStatus.model} · ${gemStatus.calls_today} call${gemStatus.calls_today === 1 ? "" : "s"} today · ${gemStatus.cached} cached answers`
                        : "Not configured — everything is answered locally."}
                    </div>
                  </div>
                  <div className="sc">
                    <input
                      className="s-input wide tok-mask"
                      data-testid="gemini-key"
                      type="password"
                      value={gemKey}
                      placeholder="AIza… (leave empty to stay local)"
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(e) => setGemKey(e.target.value)}
                      onBlur={saveGeminiKey}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {section === "about" && (
            <>
              <div className="about-intro">
                <div>
                  <h2>About</h2>
                  <p className="sdesc">
                    Aswattha is a thinking system: streams that argue, a graph that shows the shape of them, and a thought stream
                    that can branch.
                  </p>
                </div>
                <StatPlate
                  className="about-plate"
                  items={[
                    ["Notes", fmt(aboutCounts.notes)],
                    ["Bonds", fmt(aboutCounts.bonds)],
                    ["Sources", fmt(aboutCounts.sources)],
                  ]}
                />
              </div>
              <div className="s-card upd-about" data-testid="settings-updates">
                <div className="upd-about-row">
                  <div>
                    <div className="upd-about-line">
                      <span data-testid="upd-current">You are on v{update?.current ?? __APP_VERSION__}</span>
                      <span className="upd-sep">·</span>
                      <span className="upd-dim" data-testid="upd-checked">
                        last checked {checkedLabel(update?.checked_at_ms ?? settings.update_last_check_ms, Date.now())}
                      </span>
                      <span className="upd-sep">·</span>
                      <button
                        type="button"
                        className="upd-about-act"
                        data-testid="settings-check-updates"
                        disabled={updateChecking}
                        onClick={() => void checkUpdates(true)}
                      >
                        {updateChecking ? "Checking…" : "Check for updates"}
                      </button>
                    </div>
                    {updateNotice && update?.latest ? (
                      <div className="upd-about-note" data-testid="upd-available">
                        v{update.latest} is available —{" "}
                        <button type="button" className="upd-about-act" onClick={openUpdateDialog}>
                          see what changed
                        </button>
                      </div>
                    ) : update?.note ? (
                      <div className="upd-about-note is-error" data-testid="upd-note">
                        {update.note}
                      </div>
                    ) : update?.checked_at_ms ? (
                      <div className="upd-about-note" data-testid="upd-note">
                        Aswattha is up to date.
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="upd-about-row">
                  <div>
                    <div className="st">Check for updates automatically</div>
                    <div className="sd">Asks GitHub once at launch and once a day while Aswattha is open. Nothing else is sent.</div>
                  </div>
                  <div className="upd-about-side">
                    <Switch
                      checked={settings.update_auto_check}
                      onChange={(v) => void updateSettings({ update_auto_check: v })}
                      label="Check for updates automatically"
                      testId="upd-auto-check"
                    />
                  </div>
                </div>
              </div>
              <div className="s-card">
                <div className="bot-frame">
                  <div className="about-hero">
                    <BrandMark size={46} />
                    <div>
                      <div className="about-tag">v{__APP_VERSION__} · UI rev 3 · {buildDateLabel(__BUILD_DATE__)}</div>
                      <HueBar className="about-huebar" />
                    </div>
                  </div>
                  <SprigRule className="bot-about-rule" />
                  <div className="bot-caption-row">
                    <FigLeafMark height={20} />
                    <span className="bot-cap">Plate I · Ficus religiosa · Aswattha</span>
                  </div>
                </div>
                <div className="kv">
                  <span className="k">Application</span>
                  <span className="v">Aswattha desktop · Tauri 2.11 · React 19 · CodeMirror 6</span>
                </div>
                <div className="kv">
                  <span className="k">Vault format</span>
                  <span className="v">Markdown projection + Loro document + SQLite index</span>
                </div>
                <div className="kv">
                  <span className="k">Sync</span>
                  <span className="v">iroh 1.x · age post-quantum envelopes · Loro CRDT · GitHub bridge</span>
                </div>
                <div className="kv">
                  <span className="k">Publish</span>
                  <span className="v">{site} · /api/publish · bearer token</span>
                </div>
                <div className="kv">
                  <span className="k">Type</span>
                  <span className="v">Source Serif 4 (SIL OFL) · Archivo (SIL OFL) · Basteleur (SIL OFL) · JetBrains Mono (SIL OFL)</span>
                </div>
                <div className="kv">
                  <span className="k">Etymology</span>
                  <span className="v">Bundled offline dataset (data/etymology.json) · original compilation, MIT OR Apache-2.0 · curated histories first, honest prefix + root + suffix decomposition second, never a guess</span>
                </div>
                <div className="kv">
                  <span className="k">Repository</span>
                  <span className="v">github.com/Ryzhie/aswattha · private</span>
                </div>
                <div className="kv">
                  <span className="k">Data</span>
                  <span className="v">Local-first · no telemetry · AI off by default</span>
                </div>
              </div>
              <div className="s-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Keyboard</div>
                    <div className="sd">Every surface has a shortcut; the palette (Ctrl+K) lists them all with their keys.</div>
                  </div>
                </div>
                <div className="s-keys">
                  {SHORTCUTS.map((sc) => (
                    <div className="s-key" key={sc.label}>
                      <span>{sc.label}</span>
                      <span className="kbds">
                        {sc.keys.map((k) => (
                          <kbd key={k}>{k}</kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="s-card">
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Documentation</div>
                    <div className="sd">The design system, keyboard map and vault model live in the repository docs.</div>
                  </div>
                  <div className="sc">
                    <button type="button" className="link-ext" onClick={() => void openExternal("https://github.com/Ryzhie/aswattha")}>
                      Open docs ↗
                    </button>
                    <button type="button" className="link-ext" onClick={() => void openExternal("https://github.com/Ryzhie/aswattha/releases")}>
                      Changelog ↗
                    </button>
                  </div>
                </div>
                <div className="srow-s">
                  <div className="sl">
                    <div className="st">Report an issue</div>
                    <div className="sd">Bugs and rough edges go to the private repository.</div>
                  </div>
                  <div className="sc">
                    <button type="button" className="link-ext" onClick={() => void openExternal("https://github.com/Ryzhie/aswattha/issues")}>
                      Report an issue ↗
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
