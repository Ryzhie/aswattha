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
