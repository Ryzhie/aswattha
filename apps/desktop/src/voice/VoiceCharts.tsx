// W65 — small quiet charts for the writing analysis: the frequency profile
// (your words vs the flat "average" curve) and the sentence-rhythm sparkline.

import type { FrequencyProfile } from "../lib/types";

const SHORT_RANGE = ["≤300", "1k", "3k", "10k", "rare"];

export function ProfileChart({ profile, height = 128 }: { profile: FrequencyProfile; height?: number }) {
  const W = 320;
  const H = height;
  const padX = 6;
  const padTop = 10;
  const padBottom = 22;
  const buckets = profile.buckets;
  const max = Math.max(0.05, ...buckets.map((b) => Math.max(b.share, b.baseline))) * 1.12;
  const innerW = W - padX * 2;
  const innerH = H - padTop - padBottom;
  const step = innerW / Math.max(1, buckets.length);
  const barW = step * 0.42;
  const yOf = (share: number) => padTop + innerH - (share / max) * innerH;
  const base = padTop + innerH;

  // the flat average curve drawn as one smooth line across the bucket centres
  const curvePts = buckets
    .map((b, i) => `${padX + step * (i + 0.5)},${yOf(b.baseline)}`)
    .join(" ");

  return (
    <svg
      className="vp-chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Your word distribution against the flat average curve — ${profile.verdict}`}
      data-testid="voice-profile-chart"
    >
      <line className="vp-axis" x1={padX} x2={W - padX} y1={base + 0.5} y2={base + 0.5} />
      {buckets.map((b, i) => {
        const cx = padX + step * (i + 0.5);
        const x = cx - barW / 2;
        const y = yOf(b.share);
        return (
          <g key={b.label}>
            <title>{`${b.label} (${b.range}) — you ${Math.round(b.share * 100)}%, average ${Math.round(b.baseline * 100)}%`}</title>
            <rect className="vp-base-bar" x={x} y={yOf(b.baseline)} width={barW} height={base - yOf(b.baseline)} rx={3} />
            <rect className="vp-you-bar" x={x} y={y} width={barW} height={Math.max(0, base - y)} rx={3} />
            <text className="vp-tick" x={cx} y={H - 6} textAnchor="middle">
              {SHORT_RANGE[i] ?? ""}
            </text>
          </g>
        );
      })}
      {buckets.length > 1 && <polyline className="vp-avg-curve" points={curvePts} />}
    </svg>
  );
}

export function RhythmSparkline({ lengths, height = 44 }: { lengths: number[]; height?: number }) {
  const W = 320;
  const H = height;
  if (!lengths.length) return <div className="vp-spark-empty">No sentences yet.</div>;
  const max = Math.max(...lengths, 1);
  const min = Math.min(...lengths, 0);
  const span = Math.max(1, max - min);
  const padY = 5;
  const innerH = H - padY * 2;
  const step = lengths.length > 1 ? (W - 8) / (lengths.length - 1) : 0;
  const pts = lengths
    .map((l, i) => `${4 + i * step},${padY + innerH - ((l - min) / span) * innerH}`)
    .join(" ");
  return (
    <svg
      className="vp-spark"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Sentence lengths across the stream: ${lengths.join(", ")} words`}
      data-testid="voice-rhythm-spark"
    >
      <polyline className="vp-spark-line" points={pts} />
      {lengths.map((l, i) => (
        <circle key={i} className="vp-spark-dot" cx={4 + i * step} cy={padY + innerH - ((l - min) / span) * innerH} r={1.8}>
          <title>{`${l} words`}</title>
        </circle>
      ))}
    </svg>
  );
}

export function ShareBar({ parts }: { parts: { label: string; value: number; hue: string }[] }) {
  const total = parts.reduce((a, b) => a + b.value, 0) || 1;
  return (
    <div className="vp-share" role="img" aria-label={parts.map((p) => `${p.label} ${Math.round((p.value / total) * 100)}%`).join(", ")}>
      {parts
        .filter((p) => p.value > 0)
        .map((p) => (
          <span
            key={p.label}
            className="vp-share-seg"
            style={{ width: `${(p.value / total) * 100}%`, background: p.hue }}
            title={`${p.label} — ${Math.round((p.value / total) * 100)}%`}
          />
        ))}
    </div>
  );
}
