// W88 — pure helpers for the in-app update notice and dialog.

import type { UpdateProgress, UpdateStatus } from "../sync/types";

/** The status-bar notice shows only for a newer release the person has not
 *  already dismissed. */
export function isUpdateNoticeVisible(status: UpdateStatus | null | undefined): boolean {
  return !!status && status.available && !!status.latest && status.dismissed_version !== status.latest;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export interface NoteBlock {
  kind: "heading" | "item" | "para";
  text: string;
}

/** Release notes → the small set of blocks the dialog renders: headings,
 *  bullet items and paragraphs. Inline markdown is flattened to readable text. */
export function notesBlocks(markdown: string): NoteBlock[] {
  const out: NoteBlock[] = [];
  for (const raw of (markdown ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      out.push({ kind: "heading", text: flatten(heading[1]) });
      continue;
    }
    const item = /^(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      out.push({ kind: "item", text: flatten(item[1]) });
      continue;
    }
    out.push({ kind: "para", text: flatten(line) });
  }
  return out;
}

function flatten(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/(^|[\s(])\*(?!\s)([^*]+?)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/(^|[^\w])_(.+?)_(?=[^\w]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1");
}

/** Plain status line for the install progress bar. */
export function progressLabel(progress: UpdateProgress | null): string {
  if (!progress) return "Starting the download…";
  switch (progress.phase) {
    case "download": {
      const percent = Math.max(0, Math.min(100, Math.round(progress.percent ?? 0)));
      const total = progress.total > 0 ? ` · ${formatBytes(progress.total)}` : "";
      return `Downloading… ${percent}%${total}`;
    }
    case "verify":
      return "Verifying SHA-256…";
    case "install":
      return "Installing…";
    case "done":
      return "Installed — restarting Aswattha…";
    default:
      return "Working…";
  }
}

export function progressPercent(progress: UpdateProgress | null): number {
  if (!progress) return 0;
  if (progress.phase === "done" || progress.phase === "install") return 100;
  return Math.max(0, Math.min(100, Math.round(progress.percent ?? 0)));
}

export function checkedLabel(checkedAt: number | null | undefined, now: number): string {
  if (!checkedAt) return "never";
  const delta = Math.max(0, now - checkedAt);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (delta < minute) return "just now";
  if (delta < hour) {
    const n = Math.floor(delta / minute);
    return `${n} minute${n === 1 ? "" : "s"} ago`;
  }
  if (delta < day) {
    const n = Math.floor(delta / hour);
    return `${n} hour${n === 1 ? "" : "s"} ago`;
  }
  const n = Math.floor(delta / day);
  return `${n} day${n === 1 ? "" : "s"} ago`;
}

export function releaseSizeLabel(status: UpdateStatus): string {
  const size = status.release?.appimage?.size ?? 0;
  return size > 0 ? formatBytes(size) : "";
}

/** What the dialog calls the build it is replacing. */
export function platformLabel(status: UpdateStatus): string {
  switch (status.platform) {
    case "windows":
      return "Windows installer";
    case "macos":
      return "macOS build";
    default:
      return "Linux AppImage";
  }
}

export function releaseTitle(status: UpdateStatus): string {
  return status.latest ? `v${status.latest}` : "an update";
}
