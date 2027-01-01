// Shared atoms for the book library: status vocabulary, highlight palette,
// generated cover fallback and small formatting helpers.

import { svgDataUrl } from "./coverArt";
import type { BookCard, BookReadStatus } from "../lib/types";

export const BOOK_STATUSES: BookReadStatus[] = [
  "unread",
  "want_to_read",
  "reading",
  "on_hold",
  "rereading",
  "read",
  "skimmed",
  "abandoned",
];

export const BOOK_STATUS_META: Record<BookReadStatus, { label: string; hue: string }> = {
  unread: { label: "Unread", hue: "dim" },
  want_to_read: { label: "Want to read", hue: "amber" },
  reading: { label: "Reading", hue: "sky" },
  on_hold: { label: "On hold", hue: "violet" },
  rereading: { label: "Rereading", hue: "sky" },
  read: { label: "Read", hue: "green" },
  skimmed: { label: "Skimmed", hue: "amber" },
  abandoned: { label: "Abandoned", hue: "rose" },
};

export function statusMeta(status: string) {
  return BOOK_STATUS_META[status as BookReadStatus] ?? { label: status, hue: "dim" };
}

// BookOrbit's annotation highlight palette.
export const HIGHLIGHT_COLORS: { name: string; label: string; hex: string }[] = [
  { name: "yellow", label: "Yellow", hex: "#c6a967" },
  { name: "green", label: "Green", hex: "#82b28f" },
  { name: "blue", label: "Blue", hex: "#77a6bb" },
  { name: "pink", label: "Pink", hex: "#c4869a" },
  { name: "orange", label: "Orange", hex: "#c28b7a" },
  { name: "red", label: "Red", hex: "#c18585" },
  { name: "olive", label: "Olive", hex: "#98bc80" },
  { name: "cyan", label: "Cyan", hex: "#78b5af" },
  { name: "purple", label: "Purple", hex: "#a18fc5" },
  { name: "gray", label: "Gray", hex: "#a6a299" },
];

export function highlightColorHex(name: string): string {
  return HIGHLIGHT_COLORS.find((c) => c.name === name)?.hex ?? "#c6a967";
}

export function fmtIndex(index: number | null | undefined): string {
  if (index == null) return "";
  return Number.isInteger(index) ? String(index) : String(Math.round(index * 100) / 100);
}

export function fmtBytes(n: number | null | undefined): string {
  if (n == null || n <= 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function fmtPct(v: number): string {
  if (!Number.isFinite(v)) return "0%";
  const rounded = Math.round(v * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

export function coverSrc(book: Pick<BookCard, "id" | "title" | "authors" | "has_cover">, covers: Record<number, string>): string {
  const loaded = covers[book.id];
  if (loaded) return loaded;
  return svgDataUrl(book.title, book.authors.join(" · ") || "Unknown author", book.id);
}

export function BookCover({
  book,
  covers,
  size = "grid",
}: {
  book: Pick<BookCard, "id" | "title" | "authors" | "has_cover" | "present">;
  covers: Record<number, string>;
  size?: "grid" | "large" | "thumb";
}) {
  return (
    <span className={`bk-cover bk-cover-${size} ${book.present ? "" : "is-missing"}`}>
      <img src={coverSrc(book, covers)} alt="" loading="lazy" draggable={false} />
      <span className="bk-cover-sheen" aria-hidden="true" />
    </span>
  );
}

export function StatusChip({ status, source, compact = false }: { status: string; source?: string; compact?: boolean }) {
  const meta = statusMeta(status);
  return (
    <span className={`bk-status-chip k-${meta.hue} ${compact ? "sm" : ""}`} title={source === "manual" ? `${meta.label} · set by you` : `${meta.label} · derived from progress`}>
      <i />
      {meta.label}
    </span>
  );
}

export function Stars({ rating }: { rating: number | null }) {
  if (!rating) return null;
  const half = rating / 2;
  return (
    <span className="bk-stars" title={`${rating}/10`} aria-label={`Rated ${rating} out of 10`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`bk-star ${half >= i ? "full" : half >= i - 0.5 ? "half" : ""}`}>
          ★
        </span>
      ))}
    </span>
  );
}
