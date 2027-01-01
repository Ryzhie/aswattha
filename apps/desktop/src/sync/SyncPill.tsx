import { useEffect, useRef, useState, memo } from "react";
import { shortAgo } from "../lib/format";
import { useApp } from "../state/store";
import { useW12 } from "./SyncProvider";
import { Chip } from "../ui";

function useTicker(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

function SyncPillImpl() {
  const app = useApp();
  const w12 = useW12();
  const { sync, syncBusy, syncNow, openSettings } = w12;
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number }>({ top: 46, right: 120 });
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const now = useTicker(10_000);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && (pillRef.current?.contains(target) || popRef.current?.contains(target))) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = () => {
    if (!open && pillRef.current) {
      const rect = pillRef.current.getBoundingClientRect();
      setPos({ top: rect.bottom + 8, right: Math.max(12, window.innerWidth - rect.right) });
    }
    setOpen((v) => !v);
  };

  const state = sync?.state ?? "offline";
  const configured = sync?.configured ?? false;
  const syncing = state === "syncing" || syncBusy === "sync";
  const label = !sync
    ? "local"
    : state === "syncing"
      ? `syncing${sync.pending_docs ? ` ${sync.pending_docs}` : ""}`
      : state === "synced"
        ? "synced"
        : state === "error"
          ? "error"
          : configured
            ? "offline"
            : "local";
  const dataState = label === "local" ? "local" : state;

  const activeDevices = sync?.devices.filter((d) => d.revoked_at_ms === null) ?? [];
  const otherDevices = activeDevices.filter((d) => !d.is_current);
  const devicesLabel =
    activeDevices.length === 0
      ? "Only this device"
      : otherDevices.length === 0
        ? "Only this device"
        : `${activeDevices.length} · ${activeDevices.map((d) => d.name).join(", ")}`;

  const stateLabel = !sync
    ? "Local only"
    : state === "synced"
      ? "Synced"
      : state === "syncing"
        ? "Syncing…"
        : state === "error"
          ? "Error"
          : configured
            ? "Offline"
            : "Local only";
  const chip = state === "synced" ? "green" : state === "syncing" ? "accent" : state === "error" ? "rose" : "amber";
  // Steady states (synced / local-only, not mid-round) collapse to the dot to
  // keep the title bar quiet; anything needing attention keeps its label.
  const steady = !syncing && (state === "synced" || !sync);
  const pillTitle =
    stateLabel + (sync?.last_synced_ms ? ` · last round ${shortAgo(sync.last_synced_ms, now)}` : "");

  const github = sync?.github;

  return (
    <>
      <Chip
        ref={pillRef}
        className="sync-pill"
        glyph={<span className="dot" />}
        data-state={dataState}
        data-compact={steady || undefined}
        data-testid="sync-pill"
        title={pillTitle}
        aria-label={pillTitle}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        {!steady && <span>{label}</span>}
      </Chip>
      {open && (
        <div
          ref={popRef}
          className="sync-pop"
          role="dialog"
          aria-label="Sync status"
          data-testid="sync-popover"
          style={{ top: pos.top, right: pos.right }}
        >
          <div className="sp-head">
            <div>
              <div className="t-micro" style={{ color: "var(--accent-hi)" }}>
                SYNC
              </div>
              <div className="sp-state">{stateLabel}</div>
            </div>
            <span className="state-chip" data-s={chip}>
              <i />
              <span>{stateLabel}</span>
            </span>
          </div>
          <div className="sp-grid">
            <div>
              <span>Last round</span>
              <b>{sync?.last_synced_ms ? shortAgo(sync.last_synced_ms, now) : "never"}</b>
            </div>
            <div>
              <span>Transport</span>
              <b className="mono">{sync?.transport ?? "iroh · ALPN aswattha/sync/1"}</b>
            </div>
            <div>
              <span>Devices</span>
              <b>{devicesLabel}</b>
            </div>
            <div>
              <span>GitHub</span>
              <b>{github?.connected ? `${github.repo} · ${github.branch}` : "Not connected"}</b>
            </div>
          </div>
          {sync?.conflict && (
            <div className={`sp-notice ${sync.conflict.kind === "merged" ? "info" : "bad"}`} data-testid="sync-conflict">
              {sync.conflict.message}
            </div>
          )}
          {sync?.last_error && (
            <div className="sp-notice bad" data-testid="sync-error">
              {sync.last_error}
            </div>
          )}
          {github?.last_action && !sync?.last_error && !github?.last_error && (
            <div className="sp-action">GitHub · {github.last_action}</div>
          )}
          <div className="sp-foot">
            <button
              className="ui-btn ui-btn-primary"
              disabled={syncing}
              onClick={() => {
                void syncNow();
              }}
            >
              {syncing ? "Syncing…" : "Sync now"}
            </button>
            <button
              className="ui-btn ui-btn-secondary"
              onClick={() => {
                setOpen(false);
                openSettings("sync");
              }}
            >
              Manage devices…
            </button>
            <button
              className="icon-btn sm"
              style={{ marginLeft: "auto" }}
              aria-label="Close sync popover"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </div>
          {app.backend.kind === "demo" && <div className="sp-demo">demo vault · mocked sync backend</div>}
        </div>
      )}
    </>
  );
}

export const SyncPill = memo(SyncPillImpl);
