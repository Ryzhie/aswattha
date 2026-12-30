// Board-local icon set — 1.5px stroke, 16×16 viewBox, currentColor. Kept in
// the canvas folder so the shared shell icon set stays untouched.

import type { CSSProperties, ReactNode } from "react";

const GLYPHS: Record<string, ReactNode> = {
  select: <path d="M3.6 2.6 12.2 8l-3.7.9-1.6 3.7z" />,
  note: (
    <>
      <path d="M3.6 2.4h5.3l3.5 3.5v7.7H3.6z" />
      <path d="M8.9 2.4V6h3.5M5.8 8.6h4.4M5.8 10.9h3" />
    </>
  ),
  text: (
    <>
      <path d="M3.4 3.6h9.2M8 3.6v8.8M6 12.4h4" />
    </>
  ),
  image: (
    <>
      <rect x="2.2" y="3" width="11.6" height="10" rx="2" />
      <circle cx="5.8" cy="6.4" r="1.1" />
      <path d="M2.8 11.4 6 8.6l2.4 2 2-1.6 2.8 2.4" />
    </>
  ),
  link: (
    <>
      <path d="M6.8 9.2a3 3 0 0 0 4.2 0l1.6-1.6a3 3 0 0 0-4.2-4.2L7.2 4.6" />
      <path d="M9.2 6.8a3 3 0 0 0-4.2 0L3.4 8.4a3 3 0 0 0 4.2 4.2l1.2-1.2" />
    </>
  ),
  frame: (
    <>
      <path d="M2.8 6V4.4a1.6 1.6 0 0 1 1.6-1.6H6M10 2.8h1.6a1.6 1.6 0 0 1 1.6 1.6V6M13.2 10v1.6a1.6 1.6 0 0 1-1.6 1.6H10M6 13.2H4.4a1.6 1.6 0 0 1-1.6-1.6V10" />
      <circle cx="8" cy="8" r="1.4" />
    </>
  ),
  connect: (
    <>
      <circle cx="3.6" cy="11.6" r="1.5" />
      <circle cx="12.4" cy="4.4" r="1.5" />
      <path d="M4.8 10.6c1.5-2.4 3-3.8 5.1-4.6M8.2 5.6l2.2-.9-.4 2.3" />
    </>
  ),
  pen: (
    <>
      <path d="M10.9 2.9 13.1 5.1 5.8 12.4l-3 .8.8-3z" />
      <path d="M9.4 4.4 11.6 6.6" />
    </>
  ),
  minus: <path d="M3.4 8h9.2" />,
  plus: <path d="M8 3.4v9.2M3.4 8h9.2" />,
  fit: <path d="M9.6 2.8H13.2v3.6M6.4 13.2H2.8V9.6M13.2 2.8 8.6 7.4M2.8 13.2l4.6-4.6" />,
  open: <path d="M4.6 11.4 11.4 4.6M6 4.6h5.4V10" />,
  close: <path d="M3.6 3.6l8.8 8.8M12.4 3.6 3.6 12.4" />,
  chevronDown: <path d="M3.6 6 8 10.4 12.4 6" />,
  check: <path d="M3.2 8.4 6.4 11.6 12.8 4.8" />,
  undo: (
    <>
      <path d="M4.6 5.4H10a3.2 3.2 0 0 1 0 6.4H6.2" />
      <path d="M6.6 3.2 4.2 5.4l2.4 2.2" />
    </>
  ),
  redo: (
    <>
      <path d="M11.4 5.4H6a3.2 3.2 0 0 0 0 6.4h3.8" />
      <path d="M9.4 3.2l2.4 2.2-2.4 2.2" />
    </>
  ),
  download: (
    <>
      <path d="M8 2.6v7.2M5 7l3 3 3-3" />
      <path d="M2.8 11.4v1.2a.8.8 0 0 0 .8.8h8.8a.8.8 0 0 0 .8-.8v-1.2" />
    </>
  ),
  upload: (
    <>
      <path d="M8 9.8V2.6M5 5.4l3-3 3 3" />
      <path d="M2.8 11.4v1.2a.8.8 0 0 0 .8.8h8.8a.8.8 0 0 0 .8-.8v-1.2" />
    </>
  ),
  trash: (
    <>
      <path d="M3 4.6h10M6.2 4.6V3.2h3.6v1.4M4.4 4.6l.6 8.2h6l.6-8.2" />
    </>
  ),
  duplicate: (
    <>
      <rect x="5.2" y="5.2" width="8" height="8" rx="1.6" />
      <path d="M10.8 5.2V4.4a1.6 1.6 0 0 0-1.6-1.6H4.4a1.6 1.6 0 0 0-1.6 1.6v4.8a1.6 1.6 0 0 0 1.6 1.6h.8" />
    </>
  ),
};

export type BoardIconName = keyof typeof GLYPHS;

export function BoardIcon({ name, size = 16, style, className }: { name: BoardIconName; size?: number; style?: CSSProperties; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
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
