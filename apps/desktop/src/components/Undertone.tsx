// Undertones (W70): the dither tooth, the hairline sketch, the quiet
// instrument rows and the leader captions. Everything here is static — a CSS
// tile behind a surface, an inline hairline SVG, a mono caption on real data.

import type { ReactNode } from "react";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

export type DitherDensity = "tooth" | "soft" | "dense";

export function Dither({
  density = "soft",
  field = false,
  className,
}: {
  density?: DitherDensity;
  field?: boolean;
  className?: string;
}) {
  return <span className={cx("tex", `tex-${density}`, field && "tex-field", className)} aria-hidden="true" />;
}

export function StatLine({ items, className }: { items: [string, ReactNode][]; className?: string }) {
  return (
    <div className={cx("tex-stat", className)}>
      {items.map(([key, value]) => (
        <span className="tex-stat-item" key={key}>
          <span>{key}</span>
          <b>{value}</b>
        </span>
      ))}
    </div>
  );
}

export function StatPlate({ items, className }: { items: [string, ReactNode][]; className?: string }) {
  return (
    <div className={cx("tex-plate", className)}>
      {items.map(([key, value]) => (
        <div className="tex-plate-row" key={key}>
          <span>{key}</span>
          <b>{value}</b>
        </div>
      ))}
    </div>
  );
}

const HUES = ["--accent", "--sky", "--green", "--amber", "--violet", "--rose"];

export function HueBar({ className }: { className?: string }) {
  return (
    <span className={cx("tex-huebar", className)} aria-hidden="true">
      {HUES.map((h) => (
        <i key={h} style={{ ["--c" as string]: `var(${h})` }} />
      ))}
    </span>
  );
}

/** The open book — Library's empty shelf. One bent page edge, one rule that
 *  runs past the book, three speckle dots; 1px hairlines, nothing else. */
export function BookSketch() {
  return (
    <svg className="tex-sketch" width="232" height="80" viewBox="0 0 232 80" aria-hidden="true">
      <path d="M116 22v42" />
      <path d="M116 22c-12-7-34-10-54-6l-2 42c22-4 44-1 56 6" />
      <path d="M116 22c12-7 34-10 54-6l3 23-4 3 2 16c-21-4-43-1-55 6" />
      <path d="M70 31h34" />
      <path d="M68 39h36" />
      <path d="M70 47h34" />
      <path d="M128 31h33" />
      <path d="M128 39h29" />
      <path d="M128 47h33" />
      <path d="M48 68h138" className="tex-sketch-rule" />
      <circle cx="186" cy="22" r="1.3" />
      <circle cx="193" cy="27" r="1" />
      <circle cx="189" cy="33" r="0.9" />
      <path d="M58 34H6" />
      <path d="M174 34h52" />
    </svg>
  );
}
