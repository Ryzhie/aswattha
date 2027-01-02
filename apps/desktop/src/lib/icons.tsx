// Icon set — fine stroke that thins as the size drops (≈1.5px at 20px, 1.25px at 16px, 1px at 12px),
// 16×16 viewBox, currentColor. No emoji, no icon fonts.

import type { CSSProperties, ReactNode } from "react";
import markUrl from "../assets/aswattha-mark.png";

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
      <path d="M3.7 2.3h5.1l3.3 3.3v8.1H3.7z" />
      <path d="M8.8 2.3v3.3h3.3" />
      <path d="M5.7 8.4h4.6M5.7 10.8h3.2" />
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
      <path d="M9.32 14.77A6.9 6.9 0 0 1 6.68 14.77L6.57 12.69A4.9 4.9 0 0 1 5.7 12.33L4.14 13.72A6.9 6.9 0 0 1 2.28 11.86L3.67 10.3A4.9 4.9 0 0 1 3.31 9.43L1.23 9.32A6.9 6.9 0 0 1 1.23 6.68L3.31 6.57A4.9 4.9 0 0 1 3.67 5.7L2.28 4.14A6.9 6.9 0 0 1 4.14 2.28L5.7 3.67A4.9 4.9 0 0 1 6.57 3.31L6.68 1.23A6.9 6.9 0 0 1 9.32 1.23L9.43 3.31A4.9 4.9 0 0 1 10.3 3.67L11.86 2.28A6.9 6.9 0 0 1 13.72 4.14L12.33 5.7A4.9 4.9 0 0 1 12.69 6.57L14.77 6.68A6.9 6.9 0 0 1 14.77 9.32L12.69 9.43A4.9 4.9 0 0 1 12.33 10.3L13.72 11.86A6.9 6.9 0 0 1 11.86 13.72L10.3 12.33A4.9 4.9 0 0 1 9.43 12.69L9.32 14.77Z" />
      <circle cx="8" cy="8" r="2" />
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
  edit: P("M3.1 12.9l.7-2.9 6.5-6.5 2.2 2.2-6.5 6.5zM9.6 4.3l2.2 2.2"),
  arrowLeft: P("M13 8H3M7 4 3 8l4 4"),
  arrowRight: P("M3 8h10M9 4l4 4-4 4"),
  sidebar: (
    <>
      <rect x="2" y="2.5" width="12" height="11" rx="2.2" />
      <path d="M6 2.5v11" />
    </>
  ),
  split: (
    <>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.8" />
      <path d="M8 2.8v10.4" />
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
  play: <path d="M5.4 3.5 12.2 8l-6.8 4.5z" />,
  ring: <circle cx="8" cy="8" r="4.6" />,
  pause: <path d="M5.7 4.2v7.6M10.3 4.2v7.6" strokeWidth="2.1" />,
  frame: (
    <>
      <path d="M2.8 6V4.4a1.6 1.6 0 0 1 1.6-1.6H6M10 2.8h1.6a1.6 1.6 0 0 1 1.6 1.6V6M13.2 10v1.6a1.6 1.6 0 0 1-1.6 1.6H10M6 13.2H4.4a1.6 1.6 0 0 1-1.6-1.6V10" />
      <circle cx="8" cy="8" r="1.6" />
    </>
  ),
  more: (
    <>
      <circle cx="3.5" cy="8" r=".95" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r=".95" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r=".95" fill="currentColor" stroke="none" />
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
  library: (
    <>
      <path d="M2.6 3.2h2.8v9.6H2.6zM6.6 3.2h2.8v9.6H6.6z" />
      <path d="M10.4 4.1l2.6-.7 1.7 8.7-2.6.7z" />
      <path d="M2 12.8h12" />
    </>
  ),
  lexicon: (
    <>
      <rect x="2.4" y="3" width="11.2" height="10" rx="2" />
      <path d="M5.6 10.6 8 5.4l2.4 5.2M6.5 9.1h3" />
    </>
  ),
  capture: (
    <>
      <path d="M2.7 5.9V4.5a1.8 1.8 0 0 1 1.8-1.8h1.4M10.1 2.7h1.4a1.8 1.8 0 0 1 1.8 1.8v1.4M13.3 10.1v1.4a1.8 1.8 0 0 1-1.8 1.8h-1.4M5.9 13.3H4.5a1.8 1.8 0 0 1-1.8-1.8v-1.4" />
      <path d="M5.4 7h5.2M5.4 9.6h3.4" />
    </>
  ),
  voice: (
    <>
      <path d="M3 6.4v3.2M5.8 4v8M8.6 2.8v10.4M11.4 5v6M14 6.8v2.4" />
    </>
  ),
  quote: (
    <>
      <path d="M3.2 9.6c0-2.6 1.3-4.4 3.6-5.2v1.5c-1.2.6-1.8 1.5-1.9 2.7h1.9v3.2H3.2z" />
      <path d="M9.2 9.6c0-2.6 1.3-4.4 3.6-5.2v1.5c-1.2.6-1.8 1.5-1.9 2.7h1.9v3.2H9.2z" />
    </>
  ),
  refresh: (
    <>
      <path d="M13 8a5 5 0 1 1-1.5-3.6" />
      <path d="M13.2 2.6V5h-2.4" />
    </>
  ),
  download: (
    <>
      <path d="M8 2.8v7.4M5.2 7.6 8 10.4l2.8-2.8" />
      <path d="M3 12.8h10" />
    </>
  ),
  upload: (
    <>
      <path d="M8 10.2V2.8M5.2 5.4 8 2.6l2.8 2.8" />
      <path d="M3 12.8h10" />
    </>
  ),
  chevronLeft: P("M10 3.6 5.6 8 10 12.4"),
  chevronUp: P("M3.6 10 8 5.6 12.4 10"),
  layers: (
    <>
      <path d="M8 3.6 13.4 6.6 8 9.6 2.6 6.6z" />
      <path d="M2.6 9.4 8 12.4l5.4-3" />
    </>
  ),
  filter: P("M2.6 3.6h10.8L9.4 8.2v4.2l-2.8 1.2V8.2z"),
  external: (
    <>
      <path d="M8.6 3.2h4.2v4.2M12.8 3.2 7.4 8.6" />
      <path d="M11.2 9.4v2.4a1.2 1.2 0 0 1-1.2 1.2H4a1.2 1.2 0 0 1-1.2-1.2V5.6A1.2 1.2 0 0 1 4 4.4h2.4" />
    </>
  ),
  globe: (
    <>
      <circle cx="8" cy="8" r="5.4" />
      <path d="M2.6 8h10.8" />
      <path d="M8 2.6c1.9 1.6 2.8 3.4 2.8 5.4S9.9 11.8 8 13.4C6.1 11.8 5.2 10 5.2 8S6.1 4.2 8 2.6z" />
    </>
  ),
  marker: (
    <>
      <path d="M9.8 2.8 13.2 6.2 7 12.4H3.6V9z" />
      <path d="M3.2 13.4h9.6" />
    </>
  ),
  book: (
    <>
      <path d="M2.4 3.6c1.8-.8 3.6-.8 5.6.2 2-1 3.8-1 5.6-.2v8.4c-1.8-.8-3.6-.8-5.6.2-2-1-3.8-1-5.6-.2z" />
      <path d="M8 3.8v8.4" />
    </>
  ),
  tag: (
    <>
      <path d="M2.8 8.6V3.4a.6.6 0 0 1 .6-.6h5.2l4.6 4.6-5.8 5.8z" />
      <circle cx="5.6" cy="5.6" r=".9" />
    </>
  ),
  pencil: (
    <>
      <path d="M9.8 3.2 12.8 6.2 5.6 13.4H2.6v-3z" />
      <path d="M8.4 4.6 11.4 7.6" />
    </>
  ),
  relSupports: (
    <>
      <circle cx="8" cy="8" r="5.2" />
      <path d="M5.4 8.2 7.2 10l3.4-3.8" />
    </>
  ),
  relContradicts: P("M8.9 2.3 4.5 8.7h3.2l-.6 5 4.5-6.4H8.3z"),
  relQuestions: (
    <>
      <path d="M5.7 6.1a2.35 2.35 0 1 1 3.5 2c-.8.5-1.2 1.1-1.2 2" />
      <circle cx="8" cy="12.4" r=".6" fill="currentColor" stroke="none" />
    </>
  ),
  relExample: (
    <>
      <path d="M8 2.8 13.2 8 8 13.2 2.8 8z" />
      <circle cx="8" cy="8" r="1.25" />
    </>
  ),
  relImplements: P("M5.8 5.1 2.9 8l2.9 2.9M10.2 5.1 13.1 8l-2.9 2.9M9 4.2 7 11.8"),
  folderPlus: (
    <>
      <path d="M2.2 4.4a1.4 1.4 0 0 1 1.4-1.4h2.7l1.5 1.7h4.6a1.4 1.4 0 0 1 1.4 1.4v5.5a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4z" />
      <path d="M8 7v3.2M6.4 8.6h3.2" />
    </>
  ),
  folderOpen: (
    <>
      <path d="M2.2 12.4V4.4a1.4 1.4 0 0 1 1.4-1.4h2.7l1.5 1.7h4.6a1.4 1.4 0 0 1 1.4 1.4v1.1" />
      <path d="M2.4 12.6 4 7.6h10L12.4 12.6z" />
    </>
  ),
  grid: (
    <>
      <rect x="2.8" y="2.8" width="4" height="4" rx="1" />
      <rect x="9.2" y="2.8" width="4" height="4" rx="1" />
      <rect x="2.8" y="9.2" width="4" height="4" rx="1" />
      <rect x="9.2" y="9.2" width="4" height="4" rx="1" />
    </>
  ),
  bookOpen: (
    <>
      <path d="M2.6 3.6c1.8-.7 3.6-.7 5.4 0v9c-1.8-.7-3.6-.7-5.4 0z" />
      <path d="M13.4 3.6c-1.8-.7-3.6-.7-5.4 0v9c1.8-.7 3.6-.7 5.4 0z" />
    </>
  ),
  target: (
    <>
      <circle cx="8" cy="8" r="5.2" />
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.4v2M8 12.6v2M1.4 8h2M12.6 8h2" />
    </>
  ),
  arrows: (
    <>
      <path d="M2.8 5.2h8.4M8.8 2.8l2.4 2.4-2.4 2.4" />
      <path d="M13.2 10.8H4.8M7.2 8.4 4.8 10.8l2.4 2.4" />
    </>
  ),
  timeline: (
    <>
      <path d="M2.4 8h11.2" />
      <circle cx="4.6" cy="8" r="1.6" />
      <circle cx="8" cy="8" r="1.6" />
      <circle cx="11.4" cy="8" r="1.6" />
    </>
  ),
  star: P("M8 2.4 9.8 6l4 .6-2.9 2.8.7 4-3.6-1.9L4.4 13.4l.7-4L2.2 6.6l4-.6z"),
  map: (
    <>
      <path d="M2.4 4.2 6 3l4 1.4 3.6-1.2v8.6L10 13l-4-1.4-3.6 1.2z" />
      <path d="M6 3v8.6M10 4.4V13" />
    </>
  ),
  pen: (
    <>
      <path d="M3 12.8 4 9.4l6.4-6.4a1.3 1.3 0 0 1 1.9 0l.7.7a1.3 1.3 0 0 1 0 1.9L6.6 12z" />
      <path d="M9.6 3.8 12.2 6.4" />
    </>
  ),
  mic: (
    <>
      <rect x="6" y="2.2" width="4" height="7.2" rx="2" />
      <path d="M3.6 7.6a4.4 4.4 0 0 0 8.8 0M8 12v1.8" />
    </>
  ),
  file: (
    <>
      <path d="M3.6 2.4h5.6l3.2 3.2v8H3.6z" />
      <path d="M9.2 2.4v3.2h3.2" />
    </>
  ),
  wand: (
    <>
      <path d="M3 13 10.4 5.6M9.4 4.6l2 2" />
      <path d="M11.6 2.4v2M10.6 3.4h2M4.2 3.4v1.6M3.4 4.2h1.6M12.4 9.6v1.6M11.6 10.4h1.6" />
    </>
  ),
  shield: (
    <>
      <path d="M8 2.2 12.8 4v3.8c0 2.8-1.9 4.8-4.8 6-2.9-1.2-4.8-3.2-4.8-6V4z" />
      <path d="M5.8 8 7.4 9.6l3-3.2" />
    </>
  ),
  repeat: (
    <>
      <path d="M3.2 6.4A4.8 4.8 0 0 1 8 3.2h3.4M9.8 1.6l1.8 1.6-1.8 1.6" />
      <path d="M12.8 9.6A4.8 4.8 0 0 1 8 12.8H4.6M6.2 14.4 4.4 12.8l1.8-1.6" />
    </>
  ),
  cursor: P("M4 2.6 12 7.8l-3.4.9-1.7 3.4z"),
  highlighter: (
    <>
      <path d="M9.4 2.8 13.2 6.6 7.4 12.4 3.6 8.6z" />
      <path d="M3.6 8.6 2.4 13.6l5-1.2" />
    </>
  ),
  pin: (
    <>
      <path d="M8 13.8V9.2" />
      <path d="M5.4 2.6h5.2l-.8 3.6 1.6 2.8H4.6l1.6-2.8z" />
    </>
  ),
  camera: (
    <>
      <path d="M2.4 5.6a1.6 1.6 0 0 1 1.6-1.6h1.3l.9-1.4h3.6l.9 1.4H12a1.6 1.6 0 0 1 1.6 1.6v5.2A1.6 1.6 0 0 1 12 12.4H4a1.6 1.6 0 0 1-1.6-1.6z" />
      <circle cx="8" cy="8.2" r="2.1" />
    </>
  ),
  crop: (
    <>
      <path d="M4.6 2.4v9h9" />
      <path d="M2.4 4.6h9v9" />
    </>
  ),
  zoomIn: (
    <>
      <circle cx="7.2" cy="7.2" r="4.2" />
      <path d="M10.4 10.4 13.6 13.6M5.4 7.2h3.6M7.2 5.4v3.6" />
    </>
  ),
  zoomOut: (
    <>
      <circle cx="7.2" cy="7.2" r="4.2" />
      <path d="M10.4 10.4 13.6 13.6M5.4 7.2h3.6" />
    </>
  ),
  copy: (
    <>
      <rect x="5.4" y="5.4" width="8.2" height="8.2" rx="1.4" />
      <path d="M10.6 5.4V3.8a1.4 1.4 0 0 0-1.4-1.4H3.8a1.4 1.4 0 0 0-1.4 1.4v5.4a1.4 1.4 0 0 0 1.4 1.4h1.6" />
    </>
  ),
};

export type IconName = keyof typeof GLYPHS;

/** Screen stroke in px by render size, converted to 16-unit viewBox stroke. */
export function strokeForSize(size: number): number {
  const target = size <= 13 ? 1.0 : size <= 17 ? 1.25 : 1.5;
  return Math.round((target * 16) / size * 100) / 100;
}

export function Icon({ name, size = 16, style, className }: { name: IconName; size?: number; style?: CSSProperties; className?: string }) {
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

export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <img
      className="brand-mark"
      src={markUrl}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
