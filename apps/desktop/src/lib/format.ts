// Formatting helpers: numbers, relative time, lifecycle states, folders.

import type { NoteState, NoteSummary } from "./types";

export const fmt = (n: number): string => Math.round(n).toLocaleString("en-US");

export function clamp(v: number, a: number, b: number): number {
  return Math.min(b, Math.max(a, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export function timeAgo(ms: number, now: number = Date.now()): string {
  const d = Math.max(0, now - ms);
  if (d < 45_000) return "just now";
  if (d < HOUR) return `${Math.round(d / MIN)}m ago`;
  if (d < DAY) return `${Math.round(d / HOUR)}h ago`;
  if (d < 2 * DAY) return "yesterday";
  if (d < 30 * DAY) return `${Math.round(d / DAY)} days ago`;
  if (d < 60 * DAY) return "last month";
  return `${Math.round(d / (30 * DAY))} months ago`;
}

export function shortAgo(ms: number, now: number = Date.now()): string {
  const d = Math.max(0, now - ms);
  if (d < 60_000) return `${Math.max(0, Math.round(d / 1000))}s ago`;
  if (d < HOUR) return `${Math.round(d / MIN)}m ago`;
  if (d < DAY) return `${Math.round(d / HOUR)}h ago`;
  return `${Math.round(d / DAY)}d ago`;
}

export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function dayLabel(ms: number, now: number = Date.now()): string {
  const d = new Date(ms);
  const n = new Date(now);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const y = new Date(now - DAY);
  if (sameDay(d, n)) return "Today";
  if (sameDay(d, y)) return "Yesterday";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function longDate(ms: number = Date.now()): string {
  return new Date(ms).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}

export function greetingFor(now: Date = new Date()): string {
  const h = now.getHours();
  if (h < 12) return "Good morning.";
  if (h < 18) return "Good afternoon.";
  return "Good evening.";
}

export function wordsIn(text: string): number {
  const m = text.trim().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return m ? m.length : 0;
}

export function readingMinutes(words: number): number {
  return Math.max(1, Math.round(words / 220));
}

export const STATE_LABEL: Record<NoteState, string> = {
  fleeting: "Quick note",
  literature: "Literature",
  developing: "Developing",
  permanent: "Permanent",
  evergreen: "Evergreen",
  archived: "Archived",
};

export const STATE_HUE: Record<NoteState, "amber" | "sky" | "violet" | "green" | "accent" | "rose"> = {
  fleeting: "amber",
  literature: "sky",
  developing: "violet",
  permanent: "green",
  evergreen: "accent",
  archived: "rose",
};

export const STATE_COLOR: Record<NoteState, string> = {
  fleeting: "#bfa66e",
  literature: "#7ea3b4",
  developing: "#a395bf",
  permanent: "#89ab92",
  evergreen: "#868cc4",
  archived: "#a6a299",
};

const STATES: NoteState[] = ["fleeting", "literature", "developing", "permanent", "evergreen", "archived"];

export function noteState(note: Pick<NoteSummary, "note_type">): NoteState {
  const t = (note.note_type ?? "").trim().toLowerCase();
  return (STATES as string[]).includes(t) ? (t as NoteState) : "permanent";
}

/** Folder path of a note relative to `notes/`, or "" for the root. */
export function folderOf(path: string): string {
  const norm = path.replace(/\\/g, "/").replace(/^notes\//, "");
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? "" : norm.slice(0, idx);
}

/** Basename without `.md`, for compact mono meta lines. */
export function noteSlug(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const base = norm.slice(norm.lastIndexOf("/") + 1);
  return base.replace(/\.md$/, "");
}

export function breadcrumbOf(path: string): string[] {
  const norm = path.replace(/\\/g, "/").replace(/^notes\//, "").replace(/\.md$/, "");
  return norm.split("/").filter(Boolean);
}

export interface FolderNode {
  name: string;
  path: string;
  folders: FolderNode[];
  notes: NoteSummary[];
  count: number;
}

/** Parent folder path ("" for a top-level folder). */
export function folderParent(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/^notes\//, "").replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  return idx === -1 ? "" : clean.slice(0, idx);
}

/** Last path segment of a folder path. */
export function folderName(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1);
}

/** First free default name under `parent` ("New folder", "New folder 2", …). */
export function uniqueFolderName(parent: string, existing: Iterable<string>, base = "New folder"): string {
  const taken = new Set(existing);
  const join = (name: string) => (parent ? `${parent}/${name}` : name);
  if (!taken.has(join(base))) return base;
  for (let n = 2; n < 10_000; n++) {
    const name = `${base} ${n}`;
    if (!taken.has(join(name))) return name;
  }
  return `${base} ${Date.now()}`;
}

/**
 * Build the sidebar folder tree from notes merged with the vault's real
 * directories (`folders`, relative to `notes/`). Empty directories become
 * visible folder nodes with count 0.
 */
export function buildTree(notes: NoteSummary[], folders: string[] = []): FolderNode[] {
  const root: FolderNode = { name: "", path: "", folders: [], notes: [], count: 0 };
  const map = new Map<string, FolderNode>([["", root]]);
  const ensureFolder = (folder: string): FolderNode => {
    const parts = folder ? folder.split("/").filter(Boolean) : [];
    let cur = root;
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      let next = map.get(acc);
      if (!next) {
        next = { name: part, path: acc, folders: [], notes: [], count: 0 };
        map.set(acc, next);
        cur.folders.push(next);
      }
      cur = next;
    }
    return cur;
  };
  for (const raw of folders) {
    const clean = raw.replace(/\\/g, "/").replace(/^notes\//, "").replace(/^\/+|\/+$/g, "");
    if (clean) ensureFolder(clean);
  }
  for (const n of notes) {
    const cur = ensureFolder(folderOf(n.path));
    cur.notes.push(n);
    // bump counts up the chain
    let walk: FolderNode | undefined = cur;
    while (walk) {
      walk.count++;
      if (walk === root) break;
      const parentPath = walk.path.includes("/") ? walk.path.slice(0, walk.path.lastIndexOf("/")) : "";
      walk = map.get(parentPath);
    }
  }
  const sortNode = (node: FolderNode) => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    node.notes.sort((a, b) => b.updated_ms - a.updated_ms);
    node.folders.forEach(sortNode);
  };
  sortNode(root);
  return root.folders;
}

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgba(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

export function lighten(hex: string, k: number): string {
  const [r, g, b] = hexToRgb(hex);
  const f = (v: number) => Math.round(v + (255 - v) * k);
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}
