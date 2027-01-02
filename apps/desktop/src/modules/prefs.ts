// W104 — the module switches (Settings → Modules). Each vault keeps its own
// set, in localStorage beside the app's other per-machine preferences, keyed by
// the vault path. A module the person has not touched takes its default from
// the registry (on only when something real is already behind the switch).

import { useSyncExternalStore } from "react";
import { MODULE_BY_ID } from "./registry";

export type ModuleId = "input" | "practice" | "life" | "internet";

export const MODULE_IDS: ModuleId[] = ["input", "practice", "life", "internet"];

const KEY_PREFIX = "aswattha.modules.v1:";

type Row = Partial<Record<ModuleId, boolean>>;
export type ModuleState = Record<ModuleId, boolean>;

const rows = new Map<string, Row>();
const snapshots = new Map<string, ModuleState>();
const listeners = new Set<() => void>();

function keyOf(vaultKey: string | null): string {
  return vaultKey && vaultKey.length > 0 ? vaultKey : "no-vault";
}

function rowOf(vaultKey: string | null): Row {
  const key = keyOf(vaultKey);
  const cached = rows.get(key);
  if (cached) return cached;
  const row: Row = {};
  try {
    const raw = localStorage.getItem(`${KEY_PREFIX}${key}`);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      for (const id of MODULE_IDS) {
        const value = (parsed as Record<string, unknown>)[id];
        if (typeof value === "boolean") row[id] = value;
      }
    }
  } catch {
    /* an unreadable row falls back to the registry defaults */
  }
  rows.set(key, row);
  return row;
}

function snapshotOf(vaultKey: string | null): ModuleState {
  const key = keyOf(vaultKey);
  const cached = snapshots.get(key);
  if (cached) return cached;
  const row = rowOf(vaultKey);
  const next = {} as ModuleState;
  for (const id of MODULE_IDS) next[id] = row[id] ?? MODULE_BY_ID[id].defaultOn ?? MODULE_BY_ID[id].ready;
  snapshots.set(key, next);
  return next;
}

export function moduleOn(vaultKey: string | null, id: ModuleId): boolean {
  return snapshotOf(vaultKey)[id];
}

export function setModuleOn(vaultKey: string | null, id: ModuleId, on: boolean): void {
  const key = keyOf(vaultKey);
  const row: Row = { ...rowOf(vaultKey), [id]: on };
  rows.set(key, row);
  snapshots.delete(key);
  try {
    localStorage.setItem(`${KEY_PREFIX}${key}`, JSON.stringify(row));
  } catch {
    /* still switches for this run when storage is unavailable */
  }
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useModules(vaultKey: string | null): ModuleState {
  return useSyncExternalStore(
    subscribe,
    () => snapshotOf(vaultKey),
    () => snapshotOf(vaultKey),
  );
}

export function useModuleOn(vaultKey: string | null, id: ModuleId): boolean {
  return useModules(vaultKey)[id];
}

/** Test hook: forget every cached row and snapshot. */
export function resetModuleState(): void {
  rows.clear();
  snapshots.clear();
}
