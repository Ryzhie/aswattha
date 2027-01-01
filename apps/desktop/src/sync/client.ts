// Backend selection for the W12 settings / sync / publish surface: Tauri IPC
// commands in the desktop webview, the localStorage-backed demo backend in a
// plain browser.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "../lib/backend";
import type { Backend } from "../lib/types";
import { createDemoW12Backend } from "./demo";
import type {
  AppSettings,
  PairingView,
  PublishNoteView,
  PublishOverview,
  PublishResponse,
  ReindexReport,
  SyncView,
  UnpublishResponse,
  UpdateProgress,
  UpdateStatus,
} from "./types";

export interface W12Backend {
  kind: "tauri" | "demo";
  settingsGet(): Promise<AppSettings>;
  settingsUpdate(patch: Partial<AppSettings>): Promise<AppSettings>;
  vaultReindex(): Promise<ReindexReport>;
  syncStatus(): Promise<SyncView>;
  syncNow(): Promise<SyncView>;
  githubConnect(repo: string, branch: string): Promise<SyncView>;
  githubDisconnect(): Promise<SyncView>;
  githubPush(): Promise<SyncView>;
  githubPull(): Promise<SyncView>;
  githubSync(): Promise<SyncView>;
  syncInitKeys(passphrase: string): Promise<SyncView>;
  syncRevokeDevice(deviceId: string, passphrase?: string): Promise<SyncView>;
  syncRotateKey(passphrase: string): Promise<SyncView>;
  syncExportRecovery(): Promise<number[]>;
  pairStart(): Promise<PairingView>;
  pairJoin(ticket: string): Promise<PairingView>;
  pairConfirm(accept: boolean): Promise<PairingView>;
  pairCancel(): Promise<PairingView>;
  pairingStatus(): Promise<PairingView>;
  publishOverview(): Promise<PublishOverview>;
  publishNoteDetail(query: string): Promise<PublishNoteView>;
  publishNote(
    slug: string,
    visibility: string,
    opts?: { force?: boolean; expectedRev?: number | null },
  ): Promise<PublishResponse>;
  publishPreview(slug: string, visibility: string): Promise<PublishResponse>;
  publishUnpublish(slug: string): Promise<UnpublishResponse>;
  publishRollback(slug: string, rev: number): Promise<PublishResponse>;
  /** W88 — in-app updates: cached status, a GitHub check, install + relaunch. */
  updateStatus(): Promise<UpdateStatus>;
  updateCheck(force: boolean): Promise<UpdateStatus>;
  updateInstall(): Promise<string>;
  updateDismiss(version: string): Promise<AppSettings>;
  onUpdateProgress(handler: (p: UpdateProgress) => void): Promise<() => void>;
}

function createTauriW12Backend(): W12Backend {
  const call = <T,>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args);
  return {
    kind: "tauri",
    settingsGet: () => call<AppSettings>("settings_get"),
    settingsUpdate: (patch) => call<AppSettings>("settings_update", { patch }),
    vaultReindex: () => call<ReindexReport>("vault_reindex"),
    syncStatus: () => call<SyncView>("sync_status"),
    syncNow: () => call<SyncView>("sync_now"),
    githubConnect: (repo, branch) => call<SyncView>("github_connect", { repo, branch }),
    githubDisconnect: () => call<SyncView>("github_disconnect"),
    githubPush: () => call<SyncView>("github_push"),
    githubPull: () => call<SyncView>("github_pull"),
    githubSync: () => call<SyncView>("github_sync"),
    syncInitKeys: (passphrase) => call<SyncView>("sync_init_keys", { passphrase }),
    syncRevokeDevice: (deviceId, passphrase) =>
      call<SyncView>("sync_revoke_device", { deviceId, passphrase: passphrase ?? null }),
    syncRotateKey: (passphrase) => call<SyncView>("sync_rotate_key", { passphrase }),
    syncExportRecovery: () => call<number[]>("sync_export_recovery"),
    pairStart: () => call<PairingView>("sync_pair_start"),
    pairJoin: (ticket) => call<PairingView>("sync_pair_join", { ticket }),
    pairConfirm: (accept) => call<PairingView>("sync_pair_confirm", { accept }),
    pairCancel: () => call<PairingView>("sync_pair_cancel"),
    pairingStatus: () => call<PairingView>("sync_pairing_status"),
    publishOverview: () => call<PublishOverview>("publish_overview"),
    publishNoteDetail: (query) => call<PublishNoteView>("publish_note_detail", { query }),
    publishNote: (slug, visibility, opts) =>
      call<PublishResponse>("publish_note", {
        slug,
        visibility,
        status: null,
        force: opts?.force ?? false,
        expectedRev: opts?.expectedRev ?? null,
      }),
    publishPreview: (slug, visibility) =>
      call<PublishResponse>("publish_preview", { slug, visibility }),
    publishUnpublish: (slug) => call<UnpublishResponse>("publish_unpublish", { slug }),
    publishRollback: (slug, rev) => call<PublishResponse>("publish_rollback", { slug, rev }),
    updateStatus: () => call<UpdateStatus>("update_status"),
    updateCheck: (force) => call<UpdateStatus>("update_check", { force }),
    updateInstall: () => call<string>("update_install"),
    updateDismiss: (version) => call<AppSettings>("update_dismiss", { version }),
    onUpdateProgress: async (handler) => {
      const unlisten: UnlistenFn = await listen<UpdateProgress>("aswattha:update-progress", (event) =>
        handler(event.payload),
      );
      return () => unlisten();
    },
  };
}

let cached: { key: Backend; backend: W12Backend } | null = null;

export function getW12Backend(appBackend: Backend): W12Backend {
  if (cached && cached.key === appBackend) return cached.backend;
  const backend = isTauri() ? createTauriW12Backend() : createDemoW12Backend(appBackend);
  cached = { key: appBackend, backend };
  return backend;
}

export function toError(e: unknown): Error {
  if (e instanceof Error) return e;
  return new Error(typeof e === "string" ? e : String(e));
}
