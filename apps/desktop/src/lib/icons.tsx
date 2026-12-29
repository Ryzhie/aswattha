// Icon set — 1.5px stroke, 16×16 viewBox, currentColor. No emoji, no icon fonts.

import type { CSSProperties, ReactNode } from "react";

const P = (d: string) => <path d={d} />;

const GLYPHS: Record<string, ReactNode> = {
  home: (
    <>
      <path d="M2.8 8.1 8 3.4l5.2 4.7V13H2.8z" />
      <path d="M6.6 13V9.6h2.8V13" />
    </>
  ),
  explore: (
    <>
      <circle cx="4" cy="11.2" r="1.5" />
      <circle cx="11.4" cy="4.4" r="1.5" />
      <circle cx="12" cy="11.4" r="1.3" />
      <path d="M5.2 10.1 10.3 5.4M5.5 11.3l5.2.2M11.3 5.9v4.2" />
    </>
  ),
  think: P("M8 2.6v10.8M3.3 5.3l9.4 5.4M12.7 5.3 3.3 10.7"),
  note: (
    <>
      <path d="M3.6 2.4h5.3l3.5 3.5v7.7H3.6z" />
      <path d="M8.9 2.4V6h3.5M5.8 8.6h4.4M5.8 10.9h3" />
    </>
  ),
  history: (
    <>
      <path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4" />
      <path d="M3 3.4v2.9h2.9" />
      <path d="M8 5.4V8l1.8 1.2" />
    </>
  ),
  publish: (
    <>
      <path d="M4.6 12.2h7a2.4 2.4 0 0 0 .3-4.8 3.7 3.7 0 0 0-7.1-1 2.9 2.9 0 0 0-.2 5.8z" />
      <path d="M8 13.4V8.6M6.2 10.2 8 8.4l1.8 1.8" />
    </>
  ),
  settings: (
    <>
      <circle cx="8" cy="8" r="2.1" />
      <path d="M8 2.2v1.5M8 12.3v1.5M2.2 8h1.5M12.3 8h1.5M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9 11 5M5 11l-1.1 1.1" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2 13.6 13.6" />
    </>
  ),
  folder: <path d="M2.2 4.4a1.4 1.4 0 0 1 1.4-1.4h2.7l1.5 1.7h4.6a1.4 1.4 0 0 1 1.4 1.4v5.5a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4z" />,
  backlinks: (
    <>
      <path d="M6.2 9.8 9.8 6.2" />
      <path d="M7.4 4.4 9 2.8a2.4 2.4 0 0 1 3.4 3.4l-1.6 1.6" />
      <path d="M8.6 11.6 7 13.2a2.4 2.4 0 0 1-3.4-3.4l1.6-1.6" />
    </>
  ),
  branch: (
    <>
      <circle cx="4.6" cy="3.6" r="1.3" />
      <circle cx="4.6" cy="12.4" r="1.3" />
      <circle cx="11.4" cy="6.2" r="1.3" />
      <path d="M4.6 4.9v6.2M11.4 7.5c0 2.2-1.8 3.3-6.8 3.6" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="5.2" />
      <path d="M8 5.2V8l1.9 1.2" />
    </>
  ),
  sync: (
    <>
      <path d="M3.2 6.4A5 5 0 0 1 12.6 5" />
      <path d="M12.8 2.6V5h-2.4" />
      <path d="M12.8 9.6A5 5 0 0 1 3.4 11" />
      <path d="M3.2 13.4V11h2.4" />
    </>
  ),
  close: P("M3.4 3.4l9.2 9.2M12.6 3.4 3.4 12.6"),
  plus: P("M8 3.2v9.6M3.2 8h9.6"),
  arrowRight: P("M3 8h10M9 4l4 4-4 4"),
  sidebar: (
    <>
      <rect x="2" y="2.5" width="12" height="11" rx="2.2" />
      <path d="M6 2.5v11" />
    </>
  ),
  rail: (
    <>
      <rect x="2" y="2.5" width="12" height="11" rx="2.2" />
      <path d="M10 2.5v11" />
    </>
  ),
  moon: P("M13.2 9.8A5.4 5.4 0 0 1 6.2 2.8a5.4 5.4 0 1 0 7 7z"),
  sun: (
    <>
      <circle cx="8" cy="8" r="2.6" />
      <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1" />
    </>
  ),
  loop: (
    <>
      <path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4" />
      <path d="M3 3.4v2.9h2.9" />
    </>
  ),
  sprout: (
    <>
      <path d="M8 13.4V7.4" />
      <path d="M8 7.4C8 4.9 6.2 3.4 3.9 3.4c0 2.5 1.6 4 4.1 4z" />
      <path d="M8 8.6c0-2 1.6-3.3 3.7-3.3 0 2-1.4 3.3-3.7 3.3z" />
    </>
  ),
  chevronRight: P("M6 3.6 10.4 8 6 12.4"),
  chevronDown: P("M3.6 6 8 10.4 12.4 6"),
  play: <path d="M5 3.2 12 8l-7 4.8z" fill="currentColor" stroke="none" />,
  pause: (
    <>
      <rect x="4.2" y="3.2" width="2.6" height="9.6" rx=".8" fill="currentColor" stroke="none" />
      <rect x="9.2" y="3.2" width="2.6" height="9.6" rx=".8" fill="currentColor" stroke="none" />
    </>
  ),
  frame: (
    <>
      <path d="M2.8 6V4.4a1.6 1.6 0 0 1 1.6-1.6H6M10 2.8h1.6a1.6 1.6 0 0 1 1.6 1.6V6M13.2 10v1.6a1.6 1.6 0 0 1-1.6 1.6H10M6 13.2H4.4a1.6 1.6 0 0 1-1.6-1.6V10" />
      <circle cx="8" cy="8" r="1.6" />
    </>
  ),
  more: (
    <>
      <circle cx="3.4" cy="8" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="12.6" cy="8" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  minimize: P("M2.5 8h11"),
  maximize: <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1.6" />,
  expand: <path d="M9.6 2.8H13.2v3.6M6.4 13.2H2.8V9.6M13.2 2.8 8.6 7.4M2.8 13.2l4.6-4.6" />,
  link: (
    <>
      <path d="M6.8 9.2a3 3 0 0 0 4.2 0l1.6-1.6a3 3 0 0 0-4.2-4.2L7.2 4.6" />
      <path d="M9.2 6.8a3 3 0 0 0-4.2 0L3.4 8.4a3 3 0 0 0 4.2 4.2l1.2-1.2" />
    </>
  ),
  check: P("M3.2 8.4 6.4 11.6 12.8 4.8"),
  save: (
    <>
      <path d="M3.2 2.8h8l1.6 1.6v8.8H3.2z" />
      <path d="M5.4 2.8v3.4h4.4V2.8M5.4 13.2V9.4h5.2v3.8" />
    </>
  ),
  trash: (
    <>
      <path d="M3 4.6h10M6.2 4.6V3.2h3.6v1.4M4.4 4.6l.6 8.2h6l.6-8.2" />
    </>
  ),
  spark: P("M8 2.4l1.3 3.5 3.5 1.3-3.5 1.3L8 12l-1.3-3.5L3.2 7.2l3.5-1.3z"),
  circle: <circle cx="8" cy="8" r="5" />,
  vault: (
    <>
      <path d="M2.8 5.2 8 2.6l5.2 2.6v5.6L8 13.4l-5.2-2.6z" />
      <path d="M2.8 5.2 8 7.8l5.2-2.6M8 7.8v5.6" />
    </>
  ),
};

export type IconName = keyof typeof GLYPHS;

export function Icon({ name, size = 16, style, className }: { name: IconName; size?: number; style?: CSSProperties; className?: string }) {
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

export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size, borderRadius: Math.round(size * 0.32) }}>
      <svg viewBox="0 0 16 16" width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} fill="none" aria-hidden="true">
        <circle cx="8" cy="2.9" r="1.5" fill="currentColor" />
        <path d="M8 4.4v9.4M8 7.4 4.7 10.2M8 7.4l3.3 2.8M8 11.2l-2.1 2.3M8 11.2l2.1 2.3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      </svg>
    </span>
  );
}
