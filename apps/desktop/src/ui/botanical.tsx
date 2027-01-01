// Botanical plates (W83) — the artisanal ornament language: one subject per
// plate, lots of air, hairline ink only, a caption in mono underneath. Every
// path is hand-built and static: no fills, no gradients, no external assets,
// no text inside the drawings. One ink per theme, two weights.

import type { ReactNode } from "react";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/** A plate: one drawing and its caption, set in mono small caps beneath. */
export function PlateFigure({
  caption,
  className,
  children,
}: {
  caption?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <figure className={cx("bot-figure", className)}>
      {children}
      {caption && <figcaption className="bot-cap">{caption}</figcaption>}
    </figure>
  );
}

/** The open book with a pressed sprig laid across the gutter — Library's empty shelf. */
export function OpenBookPlate() {
  return (
    <svg className="bot-plate" width="248" height="96" viewBox="0 0 248 96" aria-hidden="true" focusable="false">
      <path className="bot-soft" d="M124 30v46" />
      <path d="M124 30c-12-7-34-10-56-6l-4 40c24-4 46-1 60 7" />
      <path d="M124 30c12-7 34-10 56-6l6 19-5 4 2 18c-25-5-47-2-59 6" />
      <path className="bot-soft" d="M78 37h34M76 45h32M78 53h26M138 55h32M140 62h20" />
      <path d="M112 74c8-6 18-14 28-22" />
      <path d="M140 52c6-11 18-22 38-28-3 13-18 25-38 28z" />
      <path className="bot-acc" d="M142 51c11-9 24-18 34-25" />
      <path d="M150 46l-6-2M157 41l-6-3M164 36l-5-4" />
      <path d="M126 65c-6-5-14-6-21-3 6 5 15 6 21 3z" />
      <path className="bot-soft" d="M50 85h148" />
      <circle cx="206" cy="28" r="1.2" />
      <circle cx="212" cy="34" r=".9" />
      <circle cx="207" cy="40" r=".8" />
      <circle cx="46" cy="34" r=".9" />
    </svg>
  );
}

/** A poised seed pod on its stem — Boards' empty shelf. */
export function SeedPodPlate() {
  return (
    <svg className="bot-plate" width="200" height="96" viewBox="0 0 200 96" aria-hidden="true" focusable="false">
      <path d="M100 90c-1-10-2-20 0-32" />
      <path d="M99 74c-9-8-20-10-31-6 9 7 21 10 31 6z" />
      <path className="bot-soft" d="M96 73c-8-3-16-5-24-5" />
      <path d="M101 81c9-6 20-6 29-2-9 6-21 7-29 2z" />
      <path className="bot-soft" d="M104 81c8-2 16-3 23-2" />
      <path d="M88 26q12-4 24 0" />
      <path d="M88 26c-3 11 0 22 8 29 1 2 3 4 4 4 1 0 3-2 4-4 8-7 11-18 8-29" />
      <path d="M86 25q14-7 28 0" />
      <path d="M91 22l-1-5M100 21v-6M109 22l1-5" />
      <path className="bot-soft" d="M94 31c-1 6 0 12 3 18M96 30c-1 6 0 13 3 19M92 33c0 5 1 10 3 14" />
      <path className="bot-soft" d="M78 90h44" />
      <circle cx="58" cy="38" r="1.1" />
      <circle cx="52" cy="44" r=".9" />
      <circle cx="148" cy="36" r=".9" />
    </svg>
  );
}

/** A skeleton leaf — its veins are the bonds between notes (Home, empty vault). */
export function SkeletonLeafPlate() {
  return (
    <svg className="bot-plate" width="140" height="96" viewBox="0 0 140 96" aria-hidden="true" focusable="false">
      <path d="M70 90C54 74 44 48 62 18c4-5 7-8 8-10 1 2 4 5 8 10 18 30 8 56-8 72z" />
      <path className="bot-acc" d="M70 88c-1-22 0-44 0-78" />
      <path d="M69 72c-4-2-8-5-12-9M69 60c-6-3-14-6-20-10M69 48c-6-2-14-5-20-9M69 36c-4-2-10-5-15-9" />
      <path className="bot-soft" d="M57 63l-5-1M49 50h-5M49 39l-4-3M54 27l-3-4" />
      <path d="M71 72c4-2 8-5 12-9M71 60c6-3 14-6 20-10M71 48c6-2 14-5 20-9M71 36c4-2 10-5 15-9" />
      <path className="bot-soft" d="M83 63l5-1M91 50h5M91 39l4-3M86 27l3-4" />
      <circle cx="69" cy="60" r=".9" />
      <circle cx="71" cy="36" r=".9" />
    </svg>
  );
}

/** The sprig that sits on a divider, and the small etched fig leaf of the About plate. */
export function SprigMark({ className }: { className?: string }) {
  return (
    <svg className={cx("bot-sprig", className)} width="56" height="18" viewBox="0 0 56 18" aria-hidden="true" focusable="false">
      <path d="M4 14c14-3 28-5 48-7" />
      <path d="M14 12.6c-1-4-4-7-8-8 1 5 4 9 8 8z" />
      <path d="M28 10.8c0-4 3-7 9-8-1 5-5 9-9 8z" />
      <path d="M40 9.8c0-3 3-6 8-6-1 4-4 7-8 6z" />
      <path className="bot-acc" d="M22 11.8c2-2 5-3 8-3" />
      <circle cx="49" cy="10.6" r=".9" />
    </svg>
  );
}

export function FigLeafMark({ height = 22, className }: { height?: number; className?: string }) {
  return (
    <svg
      className={cx("bot-fig", className)}
      width={Math.round((height * 32) / 46)}
      height={height}
      viewBox="0 0 32 46"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M16 5v7" />
      <path d="M16 13C10 10 4 14 5 21c1 7 7 12 11 15 4-3 10-8 11-15 1-7-5-11-11-8z" />
      <path className="bot-acc" d="M16 14v26" />
      <path className="bot-soft" d="M16 22c-3-1-6-1-9 0M16 22c3-1 6-1 9 0M16 29c-3 0-5 1-7 2M16 29c3 0 5 1 7 2" />
      <path d="M16 36c-.6 3-.6 6 0 9 .6-3 .6-6 0-9z" />
    </svg>
  );
}

/** An engraving rule: full hairline in the middle, fading to nothing at both
 *  ends, with the sprig at its centre. The one ornament a section break gets. */
export function SprigRule({ className }: { className?: string }) {
  return (
    <div className={cx("bot-rule", className)} aria-hidden="true">
      <i />
      <SprigMark />
      <i />
    </div>
  );
}
