// Shared pieces for the Library, Source reader and Lexicon surfaces.

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "../lib/icons";
import type { GrowthPoint, Mastery, ReadingState } from "../lib/types";

// ----- formatting -----------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function fmtAgo(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 14 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  const d = new Date(ms);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function fmtDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function fmtNum(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function fmtDue(dueAt: number, now = Date.now()): string {
  const diff = dueAt - now;
  if (diff <= 0) return "due now";
  if (diff < 3_600_000) return `in ${Math.max(1, Math.round(diff / 60_000))}m`;
  if (diff < 86_400_000) return `in ${Math.round(diff / 3_600_000)}h`;
  return `in ${Math.round(diff / 86_400_000)}d`;
}

export function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ----- async loader ---------------------------------------------------------

export function useLoader<T>(
  loader: () => Promise<T>,
  deps: unknown[],
): { data: T | null; loading: boolean; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const hasData = useRef(false);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  useEffect(() => {
    const my = ++seq.current;
    // Stale-while-revalidate: a refresh keeps the last content on screen so a
    // tab switch never flashes a loading placeholder.
    if (!hasData.current) setLoading(true);
    loaderRef
      .current()
      .then((res) => {
        if (seq.current === my) {
          hasData.current = true;
          setData(res);
          setError(null);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (seq.current === my) {
          setError(errorText(e));
          setLoading(false);
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, loading, error, reload };
}

// ----- small visual atoms ---------------------------------------------------

export function MasteryRing({
  value,
  size = 52,
  stroke = 4,
  color = "var(--accent)",
  track = "var(--raise-2)",
  children,
}: {
  value: number;
  size?: number;
  stroke?: number;
  color?: string;
  track?: string;
  children?: ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <span className="mring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${clamped * c} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: "stroke-dasharray 520ms var(--ease)" }}
        />
      </svg>
      {children !== undefined && <span className="mring-in">{children}</span>}
    </span>
  );
}

export const KIND_META: Record<string, { label: string; icon: IconName; hue: string }> = {
  book: { label: "Book", icon: "book", hue: "sky" },
  essay: { label: "Essay", icon: "pen", hue: "amber" },
  article: { label: "Article", icon: "note", hue: "sky" },
  lecture: { label: "Lecture", icon: "mic", hue: "violet" },
  paper: { label: "Paper", icon: "file", hue: "green" },
  video: { label: "Video", icon: "play", hue: "rose" },
  talk: { label: "Talk", icon: "play", hue: "rose" },
  podcast: { label: "Podcast", icon: "play", hue: "rose" },
  spec: { label: "Spec", icon: "check", hue: "accent" },
  url: { label: "Web", icon: "external", hue: "sky" },
  pdf: { label: "PDF", icon: "note", hue: "violet" },
  epub: { label: "EPUB", icon: "book", hue: "violet" },
  other: { label: "Text", icon: "note", hue: "dim" },
};

export function kindMeta(kind: string) {
  return KIND_META[kind] ?? KIND_META.other;
}

export const MASTERY_LABEL: Record<Mastery, string> = {
  seen: "Seen",
  looked_up: "Looked up",
  recognised: "Recognised",
  used: "Used",
  owned: "Owned",
};

export function masteryLabel(m: Mastery): string {
  return MASTERY_LABEL[m];
}

export const READING_LABEL: Record<ReadingState, string> = {
  unread: "Unread",
  reading: "Reading",
  finished: "Finished",
  abandoned: "Abandoned",
};

export const READING_HUE: Record<ReadingState, string> = {
  unread: "dim",
  reading: "accent",
  finished: "green",
  abandoned: "dim",
};

export function CoverTile({ kind, title, size = "md" }: { kind: string; title: string; size?: "sm" | "md" | "lg" }) {
  const meta = kindMeta(kind);
  const initial = (title.trim()[0] ?? "?").toUpperCase();
  return (
    <span className={`cover cover-${size} k-${meta.hue}`} aria-hidden="true">
      <span className="cover-spine" />
      <span className="cover-icon">
        <Icon name={meta.icon} size={size === "sm" ? 12 : 15} />
      </span>
      <span className="cover-initial">{initial}</span>
      <span className="cover-kind">{meta.label}</span>
    </span>
  );
}

export function StateChip({ state }: { state: ReadingState }) {
  return (
    <span className="state-chip" data-s={READING_HUE[state]}>
      <i />
      {READING_LABEL[state]}
    </span>
  );
}

export function EmptyState({ icon, title, hint, children }: { icon: IconName; title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="lib-empty">
      <span className="lib-empty-icon">
        <Icon name={icon} size={18} />
      </span>
      <div className="lib-empty-title">{title}</div>
      {hint && <div className="lib-empty-hint">{hint}</div>}
      {children}
    </div>
  );
}

// ----- growth chart ---------------------------------------------------------

export function GrowthChart({ points, height = 112, accent = "var(--accent)", compare = "var(--sky)" }: { points: GrowthPoint[]; height?: number; accent?: string; compare?: string }) {
  const gid = useId().replace(/:/g, "");
  const width = 320;
  const padL = 6;
  const padR = 6;
  const padT = 10;
  const padB = 20;
  const { data, max } = useMemo(() => {
    const pts = points.slice(-14);
    const m = Math.max(1, ...pts.map((p) => Math.max(p.total_words, p.source_words)));
    return { data: pts, max: m };
  }, [points]);
  if (data.length === 0) {
    return <div className="growth-empty">No vocabulary history yet. Add a source or write a note and the curve starts here.</div>;
  }
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const xAt = (i: number) => (data.length === 1 ? padL + innerW / 2 : padL + (i / (data.length - 1)) * innerW);
  const yAt = (v: number) => padT + innerH - (v / max) * innerH;
  const line = (key: "total_words" | "source_words") => data.map((p, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(p[key]).toFixed(1)}`).join(" ");
  const area = `${line("total_words")} L${xAt(data.length - 1).toFixed(1)},${(padT + innerH).toFixed(1)} L${xAt(0).toFixed(1)},${(padT + innerH).toFixed(1)} Z`;
  const last = data[data.length - 1];
  const firstLabel = data[0].week.replace(/^\d{4}-/, "");
  const lastLabel = last.week.replace(/^\d{4}-/, "");
  return (
    <div className="growth">
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" aria-label={`Vocabulary growth: ${last.total_words} own words and ${last.source_words} source words`}>
        <defs>
          <linearGradient id={`g-${gid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity="0.28" />
            <stop offset="100%" stopColor={accent} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={padL} x2={width - padR} y1={padT + innerH * f} y2={padT + innerH * f} stroke="var(--edge)" strokeDasharray="2 4" />
        ))}
        <path d={area} fill={`url(#g-${gid})`} />
        <path d={line("source_words")} fill="none" stroke={compare} strokeWidth="1.4" strokeDasharray="3 3" strokeLinecap="round" opacity="0.85" />
        <path d={line("total_words")} fill="none" stroke={accent} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {data.map((p, i) => (
          <circle key={p.week} cx={xAt(i)} cy={yAt(p.total_words)} r={i === data.length - 1 ? 3 : 2} fill={accent} stroke="var(--panel-solid)" strokeWidth="1" />
        ))}
        <text x={padL} y={height - 5} style={{ fontSize: "var(--fs-mono)" }} fill="var(--faint)" fontFamily="var(--font-mono)">
          {firstLabel}
        </text>
        <text x={width - padR} y={height - 5} style={{ fontSize: "var(--fs-mono)" }} fill="var(--faint)" fontFamily="var(--font-mono)" textAnchor="end">
          {lastLabel}
        </text>
      </svg>
      <div className="growth-legend">
        <span>
          <i style={{ background: accent }} />
          own words <b>{fmtNum(last.total_words)}</b>
        </span>
        <span>
          <i className="dash" style={{ background: compare }} />
          from sources <b>{fmtNum(last.source_words)}</b>
        </span>
      </div>
    </div>
  );
}
