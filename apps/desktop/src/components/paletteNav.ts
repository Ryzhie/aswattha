export type PaletteMove = "next" | "prev" | "first" | "last" | "page-next" | "page-prev";

export const PALETTE_ROW_PADDING = 12;

export function movePaletteSelection(current: number, count: number, move: PaletteMove, pageSize = 1): number {
  if (count <= 0) return 0;
  const index = Math.min(Math.max(0, current), count - 1);
  switch (move) {
    case "first":
      return 0;
    case "last":
      return count - 1;
    case "page-next":
      return Math.min(count - 1, index + Math.max(1, pageSize));
    case "page-prev":
      return Math.max(0, index - Math.max(1, pageSize));
    case "next":
      return (index + 1) % count;
    case "prev":
      return (index - 1 + count) % count;
  }
}

export function nearestScrollTop(
  scrollTop: number,
  clientHeight: number,
  rowTop: number,
  rowBottom: number,
  padding = PALETTE_ROW_PADDING,
): number {
  if (clientHeight <= 0) return scrollTop;
  const pad = Math.max(0, padding);
  if (rowTop - pad < scrollTop) return Math.max(0, rowTop - pad);
  if (rowBottom + pad > scrollTop + clientHeight) return Math.max(0, rowBottom + pad - clientHeight);
  return scrollTop;
}
