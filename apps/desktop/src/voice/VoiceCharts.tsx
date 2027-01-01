// W65 — small quiet charts for the writing analysis: the frequency profile
// (your words vs the flat "average" curve) and the sentence-rhythm sparkline.

import type { FrequencyProfile, HeatBar, LengthBin, Openings, ShapeMatch } from "../lib/types";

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

// W76 — rhythm distribution, the repeat heat strip, the openings bars, the
// hedging/assertion split and the structure confidence meter. All inline SVG
// from computed values.

export function LengthHistogram({ bins, height = 104 }: { bins: LengthBin[]; height?: number }) {
  const W = 340;
  const H = height;
  const padTop = 8;
  const padBottom = 20;
  const padX = 4;
  const innerW = W - padX * 2;
  const innerH = H - padTop - padBottom;
  const max = Math.max(1, ...bins.map((b) => b.count));
  const step = innerW / Math.max(1, bins.length);
  const barW = Math.min(30, step * 0.62);
  const base = padTop + innerH;
  const peak = bins.reduce((m, b) => (b.count > m ? b.count : m), 0);
  return (
    <svg
      className="vp-hist"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Sentence lengths: ${bins.map((b) => `${b.label} words, ${b.count}`).join("; ")}`}
      data-testid="voice-length-histogram"
    >
      <line className="vp-axis" x1={padX} x2={W - padX} y1={base + 0.5} y2={base + 0.5} />
      {bins.map((b, i) => {
        const cx = padX + step * (i + 0.5);
        const h = (b.count / max) * innerH;
        const isPeak = b.count > 0 && b.count === peak;
        return (
          <g key={b.label}>
            <title>{`${b.label} words — ${b.count} ${b.count === 1 ? "sentence" : "sentences"}`}</title>
            <rect
              className={`vp-hist-bar${isPeak ? " is-peak" : ""}`}
              x={cx - barW / 2}
              y={base - h}
              width={barW}
              height={Math.max(0, h)}
              rx={2.5}
            />
            <text className="vp-tick" x={cx} y={H - 5} textAnchor="middle">
              {b.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function HeatStrip({ bars, onJump }: { bars: HeatBar[]; onJump: (blockId: string) => void }) {
  const W = 340;
  const H = 54;
  const padX = 2;
  const padTop = 4;
  const base = H - 4;
  const innerH = base - padTop;
  const max = Math.max(1, ...bars.map((b) => b.hits));
  const step = (W - padX * 2) / Math.max(1, bars.length);
  const barW = Math.max(4, Math.min(18, step * 0.62));
  // The bars are 4–18px wide; a transparent 28px target underneath keeps the
  // 28px floor without widening the drawn bar or letting neighbours overlap.
  const hitW = Math.max(barW, Math.min(28, step));
  if (!bars.length) return <div className="vp-spark-empty">No paragraphs yet.</div>;
  return (
    <svg
      className="vp-heat"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Repeats by paragraph: ${bars.map((b, i) => `${i + 1}: ${b.hits}`).join(", ")}`}
      data-testid="voice-heat-strip"
    >
      {bars.map((b, i) => {
        const cx = padX + step * (i + 0.5);
        const h = b.hits > 0 ? Math.max(4, (b.hits / max) * innerH) : 2;
        const phrases = b.phrases.length
          ? b.phrases.map((p) => `${p.text} ×${p.count}`).join(", ")
          : "no repeats";
        return (
          <g
            key={b.block_id || i}
            className={`vp-heat-bar${b.hits > 0 ? " is-hot" : ""}`}
            role="button"
            tabIndex={0}
            aria-label={`Paragraph ${i + 1}: ${b.hits} repeats — ${phrases}`}
            onClick={() => b.block_id && onJump(b.block_id)}
            onKeyDown={(e) => {
              if ((e.key === "Enter" || e.key === " ") && b.block_id) {
                e.preventDefault();
                onJump(b.block_id);
              }
            }}
          >
            <title>{`${b.excerpt} — ${b.hits} repeats${phrases && b.hits > 0 ? `: ${phrases}` : ""}`}</title>
            <rect className="vp-heat-hit" x={cx - hitW / 2} y={0} width={hitW} height={H} fill="transparent" />
            <rect className="vp-heat-track" x={cx - barW / 2} y={padTop} width={barW} height={innerH} rx={3} />
            <rect
              className="vp-heat-fill"
              x={cx - barW / 2}
              y={base - h}
              width={barW}
              height={h}
              rx={3}
            />
          </g>
        );
      })}
    </svg>
  );
}

export function OpeningBars({ openings }: { openings: Openings }) {
  const top = openings.top;
  if (!top.length) return <p className="vp-empty">No sentence openings repeat yet.</p>;
  const max = Math.max(1, ...top.map((o) => o.count));
  return (
    <ul className="vp-openings" data-testid="voice-openings">
      {top.map((o, i) => (
        <li key={`${o.text}-${i}`} className="vp-opening">
          <span className="vp-opening-word">{o.text}</span>
          <svg
            className="vp-opening-bar"
            viewBox="0 0 120 8"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <rect className="vp-heat-track" x={0} y={1} width={120} height={6} rx={3} />
            <rect className="vp-opening-fill" x={0} y={1} width={(o.count / max) * 120} height={6} rx={3} />
          </svg>
          <b className="vp-opening-count">×{o.count}</b>
        </li>
      ))}
    </ul>
  );
}

export function HedgingSplit({
  hedged,
  assertive,
  questions,
}: {
  hedged: number;
  assertive: number;
  questions: number;
}) {
  const W = 340;
  const H = 10;
  const total = Math.max(1, hedged + assertive + questions);
  const parts = [
    { label: "assertive", value: assertive, cls: "vp-split-assert" },
    { label: "hedged", value: hedged, cls: "vp-split-hedge" },
    { label: "questions", value: questions, cls: "vp-split-question" },
  ];
  let x = 0;
  return (
    <svg
      className="vp-split"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Assertive ${assertive}, hedged ${hedged}, questions ${questions} sentences`}
      data-testid="voice-hedging-split"
    >
      {parts.map((p) => {
        const w = (p.value / total) * W;
        const rect = w > 0 ? (
          <rect key={p.label} className={p.cls} x={x} y={0} width={w} height={H}>
            <title>{`${p.label} — ${p.value} of ${total}`}</title>
          </rect>
        ) : null;
        x += w;
        return rect;
      })}
    </svg>
  );
}

export function ShapeMeter({ shapes, kind }: { shapes: ShapeMatch[]; kind: string }) {
  const conf = shapes.find((s) => s.kind === kind)?.confidence ?? 0;
  return (
    <svg className="vp-meter" viewBox="0 0 120 8" preserveAspectRatio="none" aria-hidden="true">
      <rect className="vp-heat-track" x={0} y={1} width={120} height={6} rx={3} />
      <rect className="vp-meter-fill" x={0} y={1} width={Math.max(0, Math.min(1, conf)) * 120} height={6} rx={3} />
    </svg>
  );
}
