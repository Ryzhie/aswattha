// W65 — the reading pieces shared by the stream's "How it reads" panel and
// the vault Voice page: the frequency profile with its plain verdict, the
// "what works / what drags" readouts, the thought mix and the quoted bar.

import type {
  ConnectivesRead,
  FrequencyProfile,
  HedgingRead,
  NextStep,
  Readout,
  StructureRead,
  ThoughtMix,
  Verdict,
  VoiceReport,
} from "../lib/types";
import { VERDICT_LABEL } from "../lib/voice";
import { fmtNum } from "../library/ui";
import { Button, Chip, type ChipHue } from "../ui";
import {
  HeatStrip,
  HedgingSplit,
  LengthHistogram,
  OpeningBars,
  ProfileChart,
  RhythmSparkline,
  ShapeMeter,
  ShareBar,
} from "./VoiceCharts";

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

export function RhythmBlock({ report, onJump }: { report: VoiceReport; onJump?: (blockId: string) => void }) {
  const longest = report.longest_sentence;
  return (
    <div className="vp-rhythm">
      <LengthHistogram bins={report.length_bins} />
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
      {longest && (
        <figure className="vp-longest" data-testid="voice-longest">
          <figcaption>
            Longest sentence · <b>{longest.words} words</b>
          </figcaption>
          <blockquote>{longest.text}</blockquote>
          {longest.block_id && onJump && (
            <Button variant="ghost" size="sm" icon="target" onClick={() => onJump(longest.block_id!)}>
              Show it in the stream
            </Button>
          )}
        </figure>
      )}
    </div>
  );
}

export function NextStepCard({ step, onJump }: { step: NextStep; onJump?: (blockId: string) => void }) {
  return (
    <section className="vs-next" data-testid="voice-next-step">
      <span className="vs-next-kicker">What to try next</span>
      <p className="vs-next-text">{step.text}</p>
      {step.block_id && onJump && (
        <Button variant="secondary" size="sm" icon="target" data-testid="voice-next-jump" onClick={() => onJump(step.block_id!)}>
          Show me
        </Button>
      )}
    </section>
  );
}

export function OpeningsBlock({ report }: { report: VoiceReport }) {
  const o = report.openings;
  const pct = Math.round(o.repeated_share * 100);
  return (
    <div className="vp-openings-wrap">
      <OpeningBars openings={o} />
      <div className="vp-fineprint">
        <span>
          Shared openings <b>{o.repeated} of {o.total}</b> sentences ({pct}%)
        </span>
      </div>
    </div>
  );
}

export function RepetitionMapBlock({ report, onJump }: { report: VoiceReport; onJump?: (blockId: string) => void }) {
  const m = report.repetition_map;
  const repeatChips = report.repeats.slice(0, 6);
  return (
    <div className="vp-repmap">
      <HeatStrip bars={m.bars} onJump={(id) => onJump?.(id)} />
      <div className="vp-fineprint">
        <span>
          Paragraphs <b>{m.bars.length}</b>
        </span>
        <span>
          Busiest paragraph <b>{m.max_hits} repeats</b>
        </span>
      </div>
      {repeatChips.length > 0 && (
        <div className="vp-repeats">
          {repeatChips.map((r, i) => (
            <button
              key={`${r.kind}-${r.text}-${i}`}
              type="button"
              className={`vp-repeat ${r.block_id ? "is-jump" : ""}`}
              disabled={!r.block_id}
              onClick={() => r.block_id && onJump?.(r.block_id)}
              title={r.block_id ? "Show this spot in the stream" : undefined}
            >
              <span className={`vp-repeat-kind vp-repeat-${r.kind}`}>{r.kind}</span>
              <span className="vp-repeat-text">{r.text}</span>
              <b>×{r.count}</b>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function HedgingBlock({ hedging }: { hedging: HedgingRead }) {
  return (
    <div className="vp-hedging">
      <HedgingSplit
        hedged={hedging.hedge_sentences}
        assertive={hedging.assertive_sentences}
        questions={hedging.question_sentences}
      />
      <div className="vp-legend-row">
        <span className="vp-legend-item"><i className="vp-dot-assert" />Assertive <b>{hedging.assertive_sentences}</b></span>
        <span className="vp-legend-item"><i className="vp-dot-hedge" />Hedged <b>{hedging.hedge_sentences}</b></span>
        <span className="vp-legend-item"><i className="vp-dot-question" />Questions <b>{hedging.question_sentences}</b></span>
      </div>
      <div className="vp-wordfreq">
        <span className="vp-wordfreq-label">Hedges <b>{hedging.hedges}</b></span>
        {hedging.top_hedges.length > 0 ? (
          hedging.top_hedges.map((h) => (
            <Chip key={h.word} as="span" hue="amber" count={h.count} className="vp-freq-chip">
              {h.word}
            </Chip>
          ))
        ) : (
          <span className="vp-wordfreq-none">none — every sentence asserts</span>
        )}
      </div>
      <div className="vp-wordfreq">
        <span className="vp-wordfreq-label">Intensifiers <b>{hedging.intensifiers}</b></span>
        {hedging.top_intensifiers.length > 0 ? (
          hedging.top_intensifiers.map((h) => (
            <Chip key={h.word} as="span" hue="rose" count={h.count} className="vp-freq-chip">
              {h.word}
            </Chip>
          ))
        ) : (
          <span className="vp-wordfreq-none">none</span>
        )}
      </div>
    </div>
  );
}

const RELATION_HUE: Record<string, ChipHue> = {
  cause: "sky",
  result: "accent",
  contrast: "rose",
  concession: "amber",
  condition: "violet",
  example: "green",
  sequence: "teal",
  summary: "dim",
  addition: "dim",
};

export function ConnectivesBlock({ connectives }: { connectives: ConnectivesRead }) {
  if (!connectives.used.length) {
    return <p className="vp-empty">No connectives yet — the sentences stand on their own.</p>;
  }
  return (
    <div className="vp-connectives" data-testid="voice-connectives">
      <div className="vp-wordfreq">
        <span className="vp-wordfreq-label">
          {connectives.total} connective{connectives.total === 1 ? "" : "s"} · {connectives.kinds} kinds
        </span>
      </div>
      <div className="vp-conn-list">
        {connectives.used.slice(0, 10).map((c) => (
          <Chip key={c.text} as="span" hue={RELATION_HUE[c.relation] ?? "dim"} count={c.count} className="vp-freq-chip">
            {c.text}
          </Chip>
        ))}
      </div>
    </div>
  );
}

const SHAPE_LABEL: Record<string, string> = {
  causal_chain: "A causal chain",
  two_sided: "Two sides",
  premise_conclusion: "Premise → conclusion",
  problem_solution: "Problem → solution",
  concession_rebuttal: "Concession → rebuttal",
  definition_example_claim: "Definition → example → claim",
  question_answer: "Question → answer",
  sequence: "A sequence of steps",
  list: "A list",
  plain: "Plain thought — no strong shape",
};

export function shapeLabel(kind: string): string {
  return SHAPE_LABEL[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1).replace(/_/g, " ");
}

export function StructureBlock({ structure }: { structure: StructureRead }) {
  const shapes = structure.shapes.filter((s) => s.kind !== "plain");
  return (
    <div className="vp-structure" data-testid="voice-structure">
      <div className="vp-shape-dominant">
        <span className="vp-shape-name">{shapeLabel(structure.dominant)}</span>
        {structure.dominant !== "plain" && (
          <b className="vp-shape-conf">{Math.round(structure.confidence * 100)}%</b>
        )}
      </div>
      {structure.dominant !== "plain" && <ShapeMeter shapes={structure.shapes} kind={structure.dominant} />}
      {shapes.length > 1 && (
        <div className="vp-fineprint vp-fineprint-col">
          {shapes.slice(1).map((s) => (
            <span key={s.kind}>
              {shapeLabel(s.kind)} <b>{Math.round(s.confidence * 100)}%</b>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function DensityBlock({ report }: { report: VoiceReport }) {
  const d = report.density;
  const quoted = report.thoughts.quoted_share;
  return (
    <div className="vp-density">
      <div className="vp-stat-row">
        <div className="vp-stat">
          <b>{d.sentences_per_100_words.toFixed(1)}</b>
          <span>sentences per 100 words</span>
        </div>
        <div className="vp-stat">
          <b>{d.avg_words_per_note.toFixed(1)}</b>
          <span>words per note</span>
        </div>
        <div className="vp-stat">
          <b>{report.sentences}</b>
          <span>sentences</span>
        </div>
      </div>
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

export function KindMixWords({ thoughts }: { thoughts: ThoughtMix }) {
  const kinds = thoughts.kinds.filter((k) => k.count > 0 && k.kind !== "branch_span");
  if (!kinds.length) return null;
  return (
    <div className="vp-kind-list vp-kind-list-words">
      {kinds.slice(0, 8).map((k) => (
        <span key={k.kind} className="vp-kind" title={`${kindLabel(k.kind)} — ${k.count} notes, ${fmtNum(k.words ?? 0)} words`}>
          <i style={{ background: KIND_HUE[k.kind] ?? "var(--faint)" }} />
          <b>{k.count}</b> {kindLabel(k.kind).toLowerCase()}
          <em>{fmtNum(k.words ?? 0)}w</em>
        </span>
      ))}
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
        <span>words</span>
      </div>
    </div>
  );
}
