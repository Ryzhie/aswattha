// Board-local icon set — fine stroke (≈1.2 units on a 16×16 grid), currentColor.
// Kept in the canvas folder so the shared shell icon set stays untouched.

import type { CSSProperties, ReactNode } from "react";

const GLYPHS: Record<string, ReactNode> = {
  select: <path d="M3.5 2.3 12.4 8.2l-3.9.9-1.9 3.8z" />,
  note: (
    <>
      <path d="M3.7 2.3h5.1l3.3 3.3v8.1H3.7z" />
      <path d="M8.8 2.3v3.3h3.3" />
      <path d="M5.7 8.4h4.6M5.7 10.8h3.2" />
    </>
  ),
  text: <path d="M3.4 3.2h9.2M8 3.2v9.6M6 12.8h4" />,
  image: (
    <>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2.2" />
      <circle cx="5.6" cy="6.1" r="1" />
      <path d="M2.8 11.9 5.9 8.5l2.4 2.5 2.1-2 3.2 2.9" />
    </>
  ),
  link: (
    <>
      <path d="M6.7 9.3a2.9 2.9 0 0 0 4.1 0l1.6-1.6a2.9 2.9 0 0 0-4.1-4.1L7.1 4.8" />
      <path d="M9.3 6.7a2.9 2.9 0 0 0-4.1 0L3.6 8.3a2.9 2.9 0 0 0 4.1 4.1l1.2-1.2" />
    </>
  ),
  frame: (
    <>
      <path d="M2.7 5.9V4.5a1.8 1.8 0 0 1 1.8-1.8h1.4M10.1 2.7h1.4a1.8 1.8 0 0 1 1.8 1.8v1.4M13.3 10.1v1.4a1.8 1.8 0 0 1-1.8 1.8h-1.4M5.9 13.3H4.5a1.8 1.8 0 0 1-1.8-1.8v-1.4" />
      <circle cx="8" cy="8" r="1.7" />
    </>
  ),
  connect: (
    <>
      <circle cx="3.4" cy="12.2" r="1.4" />
      <circle cx="12.6" cy="3.8" r="1.4" />
      <path d="M4.5 11.2 11.4 4.8" />
      <path d="M8.3 4.8h3.1v3.1" />
    </>
  ),
  pen: (
    <>
      <path d="M11.3 2.6 13.4 4.7 6.2 11.9l-3.4.8.8-3.4z" />
      <path d="M9.9 4 12 6.1" />
    </>
  ),
  pencil: (
    <>
      <path d="M4.2 11.8 5 9.4l5-5 2.2 2.2-5 5z" />
      <path d="M9.4 5.2l2.2 2.2" />
      <path d="M4.2 11.8 3.4 13.6l1.8-.8" />
    </>
  ),
  marker: (
    <>
      <path d="M5.2 13h6.4" />
      <path d="M6.4 10 10.4 3l3 1.8-4 7z" />
      <path d="M6.4 10l2.6 1.4" />
    </>
  ),
  highlighter: (
    <>
      <path d="M3.4 13h9.2" />
      <path d="M5.6 9.2h6l1.2-3.4-2.8-1.8-3.4 1z" />
      <path d="M5.6 9.2l2.4.9" />
    </>
  ),
  eraser: (
    <>
      <path d="M7 13.2h5.6" />
      <path d="M3.6 9.6 8.6 5l3.8 3.2-4.6 5H5z" />
      <path d="M6.2 7.4l3.6 3.6" />
    </>
  ),
  minus: <path d="M3.4 8h9.2" />,
  plus: <path d="M8 3.4v9.2M3.4 8h9.2" />,
  fit: <path d="M9.6 2.8H13.2v3.6M6.4 13.2H2.8V9.6M13.2 2.8 8.6 7.4M2.8 13.2l4.6-4.6" />,
  open: <path d="M4.6 11.4 11.4 4.6M6 4.6h5.4V10" />,
  close: <path d="M3.8 3.8l8.4 8.4M12.2 3.8 3.8 12.2" />,
  chevronDown: <path d="M3.8 6.1 8 10.3 12.2 6.1" />,
  check: <path d="M3.2 8.4 6.4 11.6 12.8 4.8" />,
  undo: (
    <>
      <path d="M4.6 5.6H10a3.1 3.1 0 0 1 0 6.2H6.4" />
      <path d="M6.8 3.3 4.4 5.6l2.4 2.3" />
    </>
  ),
  redo: (
    <>
      <path d="M11.4 5.6H6a3.1 3.1 0 0 0 0 6.2h3.6" />
      <path d="M9.2 3.3l2.4 2.3-2.4 2.3" />
    </>
  ),
  download: (
    <>
      <path d="M8 2.6v7.2M5 7l3 3 3-3" />
      <path d="M2.8 11.5v1.1a.8.8 0 0 0 .8.8h8.8a.8.8 0 0 0 .8-.8v-1.1" />
    </>
  ),
  upload: (
    <>
      <path d="M8 9.8V2.6M5 5.4l3-3 3 3" />
      <path d="M2.8 11.5v1.1a.8.8 0 0 0 .8.8h8.8a.8.8 0 0 0 .8-.8v-1.1" />
    </>
  ),
  trash: (
    <>
      <path d="M3 4.7h10M6.4 4.7V3.3h3.2v1.4" />
      <path d="M4.5 4.7l.6 8.1h5.8l.6-8.1" />
    </>
  ),
  duplicate: (
    <>
      <rect x="5.2" y="5.2" width="8" height="8" rx="1.8" />
      <path d="M10.8 5.2V4.5a1.7 1.7 0 0 0-1.7-1.7H4.5a1.7 1.7 0 0 0-1.7 1.7v4.6a1.7 1.7 0 0 0 1.7 1.7h.7" />
    </>
  ),
};

export type BoardIconName = keyof typeof GLYPHS;

/** Screen stroke in px by render size, converted to 16-unit viewBox stroke. */
export function strokeForSize(size: number): number {
  const target = size <= 13 ? 1.0 : size <= 17 ? 1.25 : 1.5;
  return Math.round((target * 16) / size * 100) / 100;
}

export function BoardIcon({ name, size = 16, style, className }: { name: BoardIconName; size?: number; style?: CSSProperties; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeForSize(size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={style}
      className={className}
      aria-hidden="true"
    >
      {GLYPHS[name]}
    </svg>
  );
}
