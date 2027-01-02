import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useApp } from "../state/store";
import { getW12Backend, toError, type W12Backend } from "./client";
import { normalizeSettings } from "./defaults";
import { WALL_MAX } from "../lib/windowGlass";
import type { AppSettings, PairingView, SyncView, UpdateProgress, UpdateStatus } from "./types";

export type SettingsSection =
  | "glance"
  | "vault"
  | "modules"
  | "github"
  | "sync"
  | "keys"
  | "appearance"
  | "editor"
  | "semantic"
  | "publish"
  | "about"
  | "advanced";

interface W12ContextValue {
  backend: W12Backend;
  settings: AppSettings;
  settingsReady: boolean;
  updateSettings(patch: Partial<AppSettings>): Promise<void>;
  sync: SyncView | null;
  syncBusy: string | null;
  refreshSync(): Promise<void>;
  pairing: PairingView | null;
  refreshPairing(): Promise<void>;
  syncNow(): Promise<void>;
  githubConnect(repo: string, branch: string): Promise<boolean>;
  githubDisconnect(): Promise<void>;
  githubPush(): Promise<void>;
  githubPull(): Promise<void>;
  githubSync(): Promise<void>;
  initKeys(passphrase: string): Promise<boolean>;
  revokeDevice(deviceId: string, passphrase?: string): Promise<boolean>;
  rotateKey(passphrase: string): Promise<boolean>;
  exportRecovery(): Promise<void>;
  pairStart(): Promise<void>;
  pairJoin(ticket: string): Promise<boolean>;
  pairConfirm(accept: boolean): Promise<void>;
  pairCancel(): Promise<void>;
  publishNoteId: string | null;
  openPublish(noteId: string): void;
  closePublish(): void;
  openSettings(section?: SettingsSection): void;
  settingsSection: SettingsSection;
  setSettingsSection(section: SettingsSection): void;
  vaultPassphrase: string;
  setVaultPassphrase(passphrase: string): void;
  publishRefreshKey: number;
  bumpPublishRefresh(): void;
  /** W88 — in-app updates. */
  update: UpdateStatus | null;
  updateNotice: boolean;
  updateChecking: boolean;
  updateInstalling: boolean;
  updateInstalled: boolean;
  updateProgress: UpdateProgress | null;
  updateError: string | null;
  updateDialogOpen: boolean;
  checkUpdates(force?: boolean): Promise<UpdateStatus | null>;
  installUpdate(): Promise<void>;
  dismissUpdate(version: string): Promise<void>;
  openUpdateDialog(): void;
  closeUpdateDialog(): void;
}

interface W12Listener {
  deps: { current: Set<string> };
  notify: () => void;
}

interface W12Runtime {
  value: W12ContextValue;
  listeners: Set<W12Listener>;
}

const Ctx = createContext<W12Runtime | null>(null);

const FALLBACK_SETTINGS = normalizeSettings(null);

export function SyncProvider({ children }: { children: ReactNode }) {
  const app = useApp();
  const { toast, setThemeMode, openSurface, backend: appBackend, vault } = app;
  const w12 = useMemo(() => getW12Backend(appBackend), [appBackend]);

  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(false);
  const [sync, setSync] = useState<SyncView | null>(null);
  const [pairing, setPairing] = useState<PairingView | null>(null);
  const [syncBusy, setSyncBusy] = useState<string | null>(null);
  const [publishNoteId, setPublishNoteId] = useState<string | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("glance");
  const [vaultPassphrase, setVaultPassphrase] = useState("");
  const [publishRefreshKey, setPublishRefreshKey] = useState(0);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateInstalled, setUpdateInstalled] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);

  const toastRef = useRef(toast);
  toastRef.current = toast;
  const w12Ref = useRef(w12);
  w12Ref.current = w12;
  const syncRef = useRef(sync);
  syncRef.current = sync;

  const refreshSync = useCallback(async (): Promise<void> => {
    if (!vault) return;
    try {
      const view = await w12Ref.current.syncStatus();
      setSync(view);
      if (view.pairing.state !== "idle") setPairing(view.pairing);
    } catch (e) {
      /* vault not open yet or backend unavailable; surfaced on actions */
      void e;
    }
  }, [vault]);

  const refreshPairing = useCallback(async (): Promise<void> => {
    if (!vault) return;
    try {
      setPairing(await w12Ref.current.pairingStatus());
    } catch {
      /* ignore */
    }
  }, [vault]);

  const refreshSettings = useCallback(async () => {
    try {
      const loaded = await w12Ref.current.settingsGet();
      setSettings(normalizeSettings(loaded));
    } catch (e) {
      toastRef.current(`Could not load settings: ${toError(e).message}`, "error");
    } finally {
      setSettingsReady(true);
    }
  }, []);

  useEffect(() => {
    if (!vault) return;
    let cancelled = false;
    (async () => {
      try {
        const loaded = await w12Ref.current.settingsGet();
        if (!cancelled) setSettings(normalizeSettings(loaded));
      } catch (e) {
        if (!cancelled) toastRef.current(`Could not load settings: ${toError(e).message}`, "error");
      } finally {
        if (!cancelled) setSettingsReady(true);
      }
      if (!cancelled) void refreshSync();
    })();
    return () => {
      cancelled = true;
    };
  }, [vault, refreshSync]);

  // W88 — check at launch (when auto-check is on) and every 24 h while the
  // app stays open. Progress events from an install stream into the dialog.
  useEffect(() => {
    if (!settingsReady) return;
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    (async () => {
      try {
        unsubscribe = await w12Ref.current.onUpdateProgress((p) => {
          if (!cancelled) setUpdateProgress(p);
        });
      } catch {
        /* progress is best-effort; the install still reports success or failure */
      }
      try {
        const cached = await w12Ref.current.updateStatus();
        if (cancelled) return;
        setUpdate((prev) => prev ?? cached);
        if (cached.auto_check) {
          const checked = await w12Ref.current.updateCheck(false);
          if (!cancelled) setUpdate(checked);
        }
      } catch (e) {
        if (!cancelled) setUpdateError(toError(e).message);
      }
    })();
    const timer = window.setInterval(
      () => {
        void w12Ref.current
          .updateCheck(false)
          .then((next) => {
            if (!cancelled) setUpdate(next);
          })
          .catch(() => {});
      },
      24 * 60 * 60 * 1000,
    );
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      unsubscribe?.();
    };
  }, [settingsReady]);

  const checkUpdates = useCallback(async (force = true): Promise<UpdateStatus | null> => {
    setUpdateChecking(true);
    setUpdateError(null);
    try {
      const next = await w12Ref.current.updateCheck(force);
      setUpdate(next);
      return next;
    } catch (e) {
      setUpdateError(toError(e).message);
      return null;
    } finally {
      setUpdateChecking(false);
    }
  }, []);

  const installUpdate = useCallback(async () => {
    setUpdateInstalling(true);
    setUpdateInstalled(false);
    setUpdateError(null);
    setUpdateProgress({ phase: "download", downloaded: 0, total: 0, percent: 0 });
    try {
      await w12Ref.current.updateInstall();
      setUpdateInstalled(true);
      setUpdateInstalling(false);
    } catch (e) {
      setUpdateError(toError(e).message);
      setUpdateInstalling(false);
      setUpdateProgress(null);
    }
  }, []);

  const dismissUpdate = useCallback(async (version: string) => {
    setUpdateDialogOpen(false);
    setUpdate((prev) => (prev ? { ...prev, dismissed_version: version } : prev));
    try {
      const saved = await w12Ref.current.updateDismiss(version);
      setSettings(normalizeSettings(saved));
    } catch {
      /* if the dismissal could not be saved the notice simply stays */
    }
  }, []);

  const installingRef = useRef(false);
  installingRef.current = updateInstalling;
  const openUpdateDialog = useCallback(() => {
    if (!installingRef.current) {
      setUpdateInstalled(false);
      setUpdateProgress(null);
      setUpdateError(null);
    }
    setUpdateDialogOpen(true);
  }, []);
  const closeUpdateDialog = useCallback(() => setUpdateDialogOpen(false), []);

  // Apply appearance preferences to the document root. The app-level zoom
  // (store) owns --content-zoom / data-zoom; the reading font size multiplies
  // into it via --font-scale. Glass intensity is the named data-glass level
  // (off · subtle · regular · strong) read by glass.css.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.night = settings.night_style;
    root.dataset.accent = settings.accent;
    root.dataset.glass = settings.glass;
    root.dataset.fontSize = String(settings.font_size);
    root.dataset.grain = settings.grain ? "on" : "off";
    root.dataset.reduced = settings.reduced_motion ? "1" : "0";
    root.dataset.serif = settings.serif_face ? "1" : "0";
    root.dataset.rail = settings.show_rail ? "on" : "off";
    root.dataset.wall = settings.window_transparency > 0 ? "on" : "off";
    root.style.setProperty("--wall-amount", String(settings.window_transparency / WALL_MAX));
    root.style.setProperty("--font-scale", String(settings.font_size / 100));
  }, [
    settings.night_style,
    settings.accent,
    settings.glass,
    settings.font_size,
    settings.grain,
    settings.reduced_motion,
    settings.serif_face,
    settings.show_rail,
    settings.window_transparency,
  ]);

  // Theme mode is owned by the store; mirror settings into it when loaded or
  // changed from the Settings screen.
  useEffect(() => {
    setThemeMode(settings.theme_mode);
  }, [settings.theme_mode, setThemeMode]);

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((prev) => normalizeSettings({ ...prev, ...patch }));
    try {
      const saved = await w12Ref.current.settingsUpdate(patch);
      setSettings(normalizeSettings(saved));
    } catch (e) {
      toastRef.current(`Could not save settings: ${toError(e).message}`, "error");
      await refreshSettings();
    }
  }, [refreshSettings]);

  const run = useCallback(
    async <T,>(name: string, fn: () => Promise<T>, onOk?: (value: T) => void): Promise<T | null> => {
      setSyncBusy(name);
      try {
        const value = await fn();
        onOk?.(value);
        return value;
      } catch (e) {
        toastRef.current(toError(e).message, "error");
        void refreshSync();
        return null;
      } finally {
        setSyncBusy(null);
      }
    },
    [refreshSync],
  );

  const syncNow = useCallback(async () => {
    await run("sync", () => w12Ref.current.syncNow(), (view) => {
      setSync(view);
      if (view.state === "error" || view.state === "offline") {
        toastRef.current(view.last_error ?? "Sync failed", "error");
      } else {
        const active = view.devices.filter((d) => !d.is_current && d.revoked_at_ms === null).length;
        toastRef.current(
          view.github.connected
            ? view.github.last_action ?? "Synced with GitHub"
            : active > 0
              ? `Synced · ${active} device${active === 1 ? "" : "s"}`
              : "Synced",
          "ok",
        );
      }
    });
  }, [run]);

  const githubConnect = useCallback(
    async (repo: string, branch: string): Promise<boolean> => {
      const res = await run("github-connect", () => w12Ref.current.githubConnect(repo, branch), (view) => {
        setSync(view);
        toastRef.current(`Connected to GitHub · ${view.github.repo} · ${view.github.branch}`, "ok");
      });
      return res !== null;
    },
    [run],
  );

  const githubDisconnect = useCallback(async () => {
    await run("github-disconnect", () => w12Ref.current.githubDisconnect(), (view) => {
      setSync(view);
      toastRef.current("GitHub disconnected · local git untouched");
    });
  }, [run]);

  const githubAction = useCallback(
    async (name: "push" | "pull" | "sync") => {
      const fn =
        name === "push"
          ? () => w12Ref.current.githubPush()
          : name === "pull"
            ? () => w12Ref.current.githubPull()
            : () => w12Ref.current.githubSync();
      await run(`github-${name}`, fn, (view) => {
        setSync(view);
        const msg = view.github.last_action ?? (name === "pull" ? "Pulled" : name === "push" ? "Pushed" : "Synced");
        toastRef.current(msg, "ok");
        if (view.conflict && view.conflict.kind !== "merged") {
          toastRef.current(view.conflict.message, "error");
        }
      });
    },
    [run],
  );

  const githubPush = useCallback(() => githubAction("push"), [githubAction]);
  const githubPull = useCallback(() => githubAction("pull"), [githubAction]);
  const githubSync = useCallback(() => githubAction("sync"), [githubAction]);

  const initKeys = useCallback(
    async (passphrase: string): Promise<boolean> => {
      const res = await run("keys", () => w12Ref.current.syncInitKeys(passphrase), (view) => {
        setSync(view);
        toastRef.current("Recovery passphrase saved · vault keys ready", "ok");
      });
      return res !== null;
    },
    [run],
  );

  const revokeDevice = useCallback(
    async (deviceId: string, passphrase?: string): Promise<boolean> => {
      const name = syncRef.current?.devices.find((d) => d.device_id === deviceId)?.name ?? "device";
      const res = await run(
        "revoke",
        () => w12Ref.current.syncRevokeDevice(deviceId, passphrase || vaultPassphrase || undefined),
        (view) => {
          setSync(view);
          toastRef.current(`Revoked ${name} · vault key rotated for future bundles`, "ok");
        },
      );
      return res !== null;
    },
    [run, vaultPassphrase],
  );

  const rotateKey = useCallback(
    async (passphrase: string): Promise<boolean> => {
      const res = await run("rotate", () => w12Ref.current.syncRotateKey(passphrase), (view) => {
        setSync(view);
        const count = view.devices.filter((d) => d.revoked_at_ms === null).length;
        toastRef.current(`Vault key rotated · ${count} device${count === 1 ? "" : "s"} re-wrapped`, "ok");
      });
      return res !== null;
    },
    [run],
  );

  const exportRecovery = useCallback(async () => {
    try {
      const bytes = await w12Ref.current.syncExportRecovery();
      const blob = new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "aswattha-recovery.age";
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      toastRef.current("Recovery bundle exported · aswattha-recovery.age", "ok");
    } catch (e) {
      toastRef.current(toError(e).message, "error");
    }
  }, []);

  const pairStart = useCallback(async () => {
    const res = await run("pair-start", () => w12Ref.current.pairStart(), (view) => {
      setPairing(view);
    });
    if (!res) setPairing(null);
  }, [run]);

  const pairJoin = useCallback(
    async (ticket: string): Promise<boolean> => {
      const res = await run("pair-join", () => w12Ref.current.pairJoin(ticket), (view) => {
        setPairing(view);
      });
      if (!res) setPairing(null);
      return res !== null;
    },
    [run],
  );

  const pairConfirm = useCallback(
    async (accept: boolean) => {
      try {
        const next = await w12Ref.current.pairConfirm(accept);
        setPairing(next);
        if (next.state === "paired") {
          toastRef.current(`Paired ${next.peer_name ?? "device"} · vault key handed over`, "ok");
          void refreshSync();
        } else if (next.state === "cancelled") {
          toastRef.current("Pairing cancelled");
        }
      } catch (e) {
        toastRef.current(toError(e).message, "error");
      }
    },
    [refreshSync],
  );

  const pairCancel = useCallback(async () => {
    try {
      const next = await w12Ref.current.pairCancel();
      setPairing(next);
    } catch (e) {
      toastRef.current(toError(e).message, "error");
    }
  }, []);

  // Poll the pairing session while it is active so the SAS appears as soon
  // as the other device connects, and the state flips to paired when the
  // handoff finishes.
  const pairingActive = pairing?.active ?? false;
  const pairingState = pairing?.state ?? "idle";
  useEffect(() => {
    if (!pairingActive) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const next = await w12Ref.current.pairingStatus();
        if (cancelled) return;
        setPairing((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        if (next.state === "paired") void refreshSync();
      } catch {
        /* ignore transient poll errors */
      }
    };
    const id = window.setInterval(() => void tick(), 450);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [pairingActive, pairingState, refreshSync]);

  const openPublish = useCallback((noteId: string) => setPublishNoteId(noteId), []);
  const closePublish = useCallback(() => setPublishNoteId(null), []);
  const bumpPublishRefresh = useCallback(() => setPublishRefreshKey((n) => n + 1), []);

  const openSettings = useCallback(
    (section?: SettingsSection) => {
      if (section) setSettingsSection(section);
      openSurface("settings");
    },
    [openSurface],
  );

  const runtimeRef = useRef<W12Runtime | null>(null);
  if (!runtimeRef.current) runtimeRef.current = { value: null as unknown as W12ContextValue, listeners: new Set() };
  const runtime = runtimeRef.current;
  const publishedRef = useRef<W12ContextValue | null>(null);

  const updateNotice =
    !!update && update.available && !!update.latest && update.dismissed_version !== update.latest;

  const value: W12ContextValue = {
    backend: w12,
    settings,
    settingsReady,
    updateSettings,
    sync,
    syncBusy,
    refreshSync,
    pairing,
    refreshPairing,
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
    pairStart,
    pairJoin,
    pairConfirm,
    pairCancel,
    publishNoteId,
    openPublish,
    closePublish,
    openSettings,
    settingsSection,
    setSettingsSection,
    vaultPassphrase,
    setVaultPassphrase,
    publishRefreshKey,
    bumpPublishRefresh,
    update,
    updateNotice,
    updateChecking,
    updateInstalling,
    updateInstalled,
    updateProgress,
    updateError,
    updateDialogOpen,
    checkUpdates,
    installUpdate,
    dismissUpdate,
    openUpdateDialog,
    closeUpdateDialog,
  };

  runtime.value = value;
  useLayoutEffect(() => {
    const prev = publishedRef.current;
    publishedRef.current = value;
    if (!prev || prev === value) return;
    for (const l of [...runtime.listeners]) {
      for (const k of l.deps.current) {
        if (!Object.is((prev as unknown as Record<string, unknown>)[k], (value as unknown as Record<string, unknown>)[k])) {
          l.notify();
          break;
        }
      }
    }
  });

  return <Ctx.Provider value={runtime}>{children}</Ctx.Provider>;
}

/** Subscribe to only the sync/settings fields a component reads during render. */
export function useW12(): W12ContextValue {
  const runtime = useContext(Ctx);
  if (!runtime) throw new Error("useW12 must be used inside SyncProvider");
  const trackedRef = useRef<Set<string>>(new Set());
  const depsRef = useRef<Set<string>>(new Set());
  const trackingRef = useRef(true);
  trackingRef.current = true;
  const [, force] = useReducer((c: number) => c + 1, 0);
  const proxyRef = useRef<W12ContextValue | null>(null);
  if (!proxyRef.current) {
    proxyRef.current = new Proxy({} as W12ContextValue, {
      get(_target, prop) {
        if (typeof prop === "string" && trackingRef.current) trackedRef.current.add(prop);
        return (runtime.value as unknown as Record<string | symbol, unknown>)[prop];
      },
    });
  }
  useLayoutEffect(() => {
    depsRef.current = new Set(trackedRef.current);
    trackedRef.current.clear();
    trackingRef.current = false;
  });
  useEffect(() => {
    const listener: W12Listener = { deps: depsRef, notify: () => force() };
    runtime.listeners.add(listener);
    return () => {
      runtime.listeners.delete(listener);
    };
  }, [runtime]);
  return proxyRef.current;
}

export function useW12Optional(): W12ContextValue | null {
  const runtime = useContext(Ctx);
  return runtime ? runtime.value : null;
}
