// W65 — the reading pieces shared by the stream's "How it reads" panel and
// the vault Voice page: the frequency profile with its plain verdict, the
// "what works / what drags" readouts, the thought mix and the quoted bar.

import type { FrequencyProfile, Readout, ThoughtMix, Verdict, VoiceReport } from "../lib/types";
import { VERDICT_LABEL } from "../lib/voice";
import { fmtNum } from "../library/ui";
import { ProfileChart, RhythmSparkline, ShareBar } from "./VoiceCharts";

export const KIND_LABEL: Record<string, string> = {
  plain: "Plain thoughts",
  claim: "Claims",
  question: "Questions",
  evidence: "Evidence",
  definition: "Definitions",
  contrast: "Contrasts",
  fleeting: "Half-formed",
  aside: "Asides",
  branch: "Branches",
  branch_span: "Branches",
  heading: "Headings",
  step: "Steps",
};

export function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1) + "s";
}

const KIND_HUE: Record<string, string> = {
  claim: "var(--accent)",
  question: "var(--violet)",
  evidence: "var(--green)",
  definition: "var(--sky)",
  contrast: "var(--rose)",
  fleeting: "var(--amber)",
  aside: "var(--dim)",
  step: "var(--teal)",
  branch: "var(--sky)",
  branch_span: "var(--sky)",
  heading: "var(--dim)",
  plain: "var(--faint)",
};

export function VerdictChip({ verdict }: { verdict: Verdict }) {
  return (
    <span className={`vp-verdict vp-verdict-${verdict}`} data-testid="voice-verdict">
      <i />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

export function ProfileBlock({ profile }: { profile: FrequencyProfile }) {
  const p = profile;
  return (
    <div className="vp-profile">
      <div className="vp-profile-head">
        <VerdictChip verdict={p.verdict} />
        <span className="vp-profile-legend">
          <span className="vp-legend-you" /> your words
          <span className="vp-legend-avg" /> flat average
        </span>
      </div>
      <ProfileChart profile={p} />
      <p className="vp-note">{p.note}</p>
      <div className="vp-fineprint">
        <span>
          Rare words <b>{Math.round(p.rare_share * 100)}%</b>
        </span>
        <span>
          Outside the common middle <b>{Math.round(p.tail_share * 100)}%</b>
        </span>
        <span title="Shannon entropy over the five word bands — higher is more spread out.">
          Spread <b>{p.entropy_bits.toFixed(2)} bits</b>
        </span>
        <span title="The flat average curve's spread.">
          Flat curve <b>{p.baseline_entropy_bits.toFixed(2)} bits</b>
        </span>
      </div>
    </div>
  );
}

export function ReadoutList({
  works,
  drags,
  onJump,
}: {
  works: Readout[];
  drags: Readout[];
  onJump?: (noteId: string | null | undefined, blockId: string | null | undefined) => void;
}) {
  const item = (r: Readout, tone: "work" | "drag", i: number) => {
    const jumpable = !!(r.block_id || r.note_id) && !!onJump;
    const body = (
      <>
        <span className={`vp-mark vp-mark-${tone}`} aria-hidden="true">
          {tone === "work" ? "✓" : "–"}
        </span>
        <span className="vp-item-main">
          <span className="vp-item-title">{r.title}</span>
          <span className="vp-item-detail">{r.detail}</span>
          {r.excerpt && <span className="vp-item-excerpt">“{r.excerpt}”</span>}
        </span>
      </>
    );
    return jumpable ? (
      <button
        key={`${tone}-${i}`}
        type="button"
        className={`vp-item vp-item-${tone} is-jump`}
        data-testid={`voice-${tone}-${i}`}
        onClick={() => onJump?.(r.note_id, r.block_id)}
        title="Show this spot in the stream"
      >
        {body}
      </button>
    ) : (
      <div key={`${tone}-${i}`} className={`vp-item vp-item-${tone}`} data-testid={`voice-${tone}-${i}`}>
        {body}
      </div>
    );
  };
  return (
    <div className="vp-readouts">
      <div className="vp-readout-col">
        <h5>What works</h5>
        {works.length ? works.map((r, i) => item(r, "work", i)) : <p className="vp-empty">Not enough written yet to see a pattern.</p>}
      </div>
      <div className="vp-readout-col">
        <h5>What drags</h5>
        {drags.length ? drags.map((r, i) => item(r, "drag", i)) : <p className="vp-empty">Nothing drags — the sentences stay tight.</p>}
      </div>
    </div>
  );
}

export function ThoughtMixBlock({ thoughts }: { thoughts: ThoughtMix }) {
  const kinds = thoughts.kinds.filter((k) => k.count > 0 && k.kind !== "branch_span");
  const quoted = Math.max(0, Math.min(1, thoughts.quoted_share));
  return (
    <div className="vp-thoughts">
      {kinds.length > 0 && (
        <div className="vp-kind-list">
          {kinds.slice(0, 8).map((k) => (
            <span key={k.kind} className="vp-kind" title={`${kindLabel(k.kind)} — ${k.count}`}>
              <i style={{ background: KIND_HUE[k.kind] ?? "var(--faint)" }} />
              <b>{k.count}</b> {kindLabel(k.kind).toLowerCase()}
            </span>
          ))}
        </div>
      )}
      <div className="vp-voice-quote">
        <div className="vp-vq-head">
          <span>
            Your voice <b>{Math.round((1 - quoted) * 100)}%</b>
          </span>
          <span>
            Quoted <b>{Math.round(quoted * 100)}%</b>
          </span>
        </div>
        <ShareBar
          parts={[
            { label: "your voice", value: 1 - quoted, hue: "var(--accent)" },
            { label: "quoted", value: quoted, hue: "var(--faint)" },
          ]}
        />
      </div>
    </div>
  );
}

export function RhythmBlock({ report }: { report: VoiceReport }) {
  return (
    <div className="vp-rhythm">
      <RhythmSparkline lengths={report.sentence_lengths} />
      <div className="vp-fineprint">
        <span>
          Mean <b>{report.rhythm.mean.toFixed(1)} words</b>
        </span>
        <span>
          Swings <b>±{report.rhythm.stdev.toFixed(1)}</b>
        </span>
        <span>
          Range <b>{report.rhythm.shortest}–{report.rhythm.longest}</b>
        </span>
        {report.rhythm.same_run >= 4 && (
          <span>
            Same length in a row <b>{report.rhythm.same_run}</b>
          </span>
        )}
      </div>
    </div>
  );
}

export function VarietyBlock({ report }: { report: VoiceReport }) {
  return (
    <div className="vp-variety">
      <div className="vp-stat">
        <b>{report.lexical.mtld.toFixed(0)}</b>
        <span>variety (MTLD)</span>
      </div>
      <div className="vp-stat">
        <b>{Math.round(report.lexical.ttr * 100)}%</b>
        <span>distinct words (TTR)</span>
      </div>
      <div className="vp-stat">
        <b>{fmtNum(report.words)}</b>
        <span>words · {report.sentences} sentences</span>
      </div>
    </div>
  );
}
