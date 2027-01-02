// W117 — Plugins: the per-vault on/off switches and the deterministic runner
// behind each command kind. A plugin is a folder in `.aswattha/plugins`; its
// manifest only names plain actions — no scripting engine, no code execution.

import { useSyncExternalStore } from "react";
import type { PluginCommand } from "./types";

const KEY_PREFIX = "aswattha.plugins.v1:";

type Row = Record<string, boolean>;

const rows = new Map<string, Row>();
const snapshots = new Map<string, Row>();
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
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "boolean") row[id] = value;
      }
    }
  } catch {
    /* an unreadable row falls back to every plugin off */
  }
  rows.set(key, row);
  return row;
}

function snapshotOf(vaultKey: string | null): Row {
  const key = keyOf(vaultKey);
  const cached = snapshots.get(key);
  if (cached) return cached;
  const row = { ...rowOf(vaultKey) };
  snapshots.set(key, row);
  return row;
}

export function pluginOn(vaultKey: string | null, id: string): boolean {
  return snapshotOf(vaultKey)[id] === true;
}

export function setPluginOn(vaultKey: string | null, id: string, on: boolean): void {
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

/** Every plugin switch for this vault; a plugin defaults to off. */
export function usePluginPrefs(vaultKey: string | null): Row {
  return useSyncExternalStore(
    subscribe,
    () => snapshotOf(vaultKey),
    () => snapshotOf(vaultKey),
  );
}

/** Test hook: forget every cached row and snapshot. */
export function resetPluginState(): void {
  rows.clear();
  snapshots.clear();
}

/** Local calendar date as YYYY-MM-DD — the only placeholder token in templates. */
export function formatPluginDate(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Fill `{{date}}` and `{{title}}` in a plugin's text. Deterministic. */
export function fillTemplate(text: string, vars: { date: string; title?: string }): string {
  return text.replace(/\{\{\s*(date|title)\s*\}\}/gi, (_, raw: string) => {
    const key = raw.toLowerCase();
    return key === "date" ? vars.date : (vars.title ?? "");
  });
}

export interface PluginRunContext {
  notes: Array<{ id: string; title: string }>;
  activeNoteId: string | null;
  openNote(id: string, title?: string): void;
  createNote(input: { title: string; body: string }): Promise<unknown>;
  insertIntoStream(noteId: string, text: string): Promise<void>;
  openUrl(url: string): void;
  toast(text: string, kind?: "info" | "ok" | "error" | "violet"): void;
}

export type PluginRunOutcome = "opened" | "created" | "inserted" | "url" | "error";

/** Run one plugin command. Every kind is deterministic: a note is opened or
 *  created from its template, a text is inserted into the current stream, and
 *  a URL is handed to the caller to open (reader or system browser). */
export async function runPluginCommand(
  command: PluginCommand,
  ctx: PluginRunContext,
  now: Date = new Date(),
): Promise<PluginRunOutcome> {
  const date = formatPluginDate(now);
  if (command.kind === "note") {
    const rawTitle = (command.note_title ?? "").trim() || command.title;
    const title = fillTemplate(rawTitle, { date, title: command.title }).trim() || command.title;
    const existing = ctx.notes.find((n) => n.title.trim().toLowerCase() === title.toLowerCase());
    if (existing) {
      ctx.openNote(existing.id, existing.title);
      return "opened";
    }
    const body = fillTemplate(command.template ?? "", { date, title: command.title });
    try {
      await ctx.createNote({ title, body });
      ctx.toast(`New note “${title}”`, "ok");
      return "created";
    } catch (e) {
      ctx.toast(String(e), "error");
      return "error";
    }
  }
  if (command.kind === "template") {
    const text = fillTemplate(command.text ?? "", { date });
    if (!text.trim()) {
      ctx.toast("This plugin command has no text to insert", "error");
      return "error";
    }
    if (!ctx.activeNoteId) {
      ctx.toast("Open a stream first to insert this", "info");
      return "error";
    }
    try {
      await ctx.insertIntoStream(ctx.activeNoteId, text);
      ctx.toast(`Inserted “${command.title}” into the stream`, "ok");
      return "inserted";
    } catch (e) {
      ctx.toast(String(e), "error");
      return "error";
    }
  }
  if (command.kind === "url") {
    const url = (command.url ?? "").trim();
    if (!/^https?:\/\//i.test(url)) {
      ctx.toast("This plugin command has no web address", "error");
      return "error";
    }
    ctx.openUrl(url);
    return "url";
  }
  return "error";
}
