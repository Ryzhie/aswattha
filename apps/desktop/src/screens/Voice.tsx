// Voice — how your writing reads across the whole vault: the shape of your
// words against the flat average curve, variety, rhythm, repeats, and what
// your streams are made of. Nothing here is graded; every line opens the
// exact spot in the stream it came from.

import { useEffect, useRef } from "react";
import { Icon } from "../lib/icons";
import type { VaultVoice } from "../lib/types";
import { fmtReadingTime } from "../lib/voice";
import { Button, EmptyState, PageHead, Skeleton } from "../ui";
import { errorText, fmtNum, useLoader } from "../library/ui";
import { useApp } from "../state/store";
import { peekVoice } from "../lib/prefetch";
import { useAfter } from "../lib/loading";
import {
  ConnectivesBlock,
  HedgingBlock,
  ProfileBlock,
  ReadoutList,
  ThoughtMixBlock,
  VerdictChip,
  shapeLabel,
} from "../voice/VoiceBits";
import { LengthHistogram, RhythmSparkline } from "../voice/VoiceCharts";
import "../styles/voice.css";

const SPARK_MAX = 40;

function OpeningSummary({ openings }: { openings: VaultVoice["openings"] }) {
  const pct = Math.round(openings.repeated_share * 100);
  return (
    <div>
      {openings.top.length > 0 ? (
        <ul className="vp-openings">
          {openings.top.map((o) => (
            <li key={o.text} className="vp-opening">
              <span className="vp-opening-word">{o.text}</span>
              <span className="vp-opening-count">×{o.count}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="vp-empty">No repeated openings across the vault.</p>
      )}
      <div className="vp-fineprint">
        <span>
          Shared openings <b>{openings.repeated} of {openings.total}</b> sentences ({pct}%)
        </span>
      </div>
    </div>
  );
}

function jumpToBlockInNote(noteId: string, blockId: string, open: (id: string) => void) {
  open(noteId);
  const delays = [120, 260, 450, 700, 1000, 1400, 2000];
  let attempt = 0;
  const hasRow = () => !!document.querySelector(`[data-block-id="${blockId.replace(/"/g, '\\"')}"]`);
  const run = () => {
    if (hasRow()) {
      window.dispatchEvent(new CustomEvent("aswattha:jump-block", { detail: { noteId, blockId } }));
      return;
    }
    if (attempt < delays.length) {
      window.setTimeout(run, delays[attempt]);
      attempt += 1;
    }
  };
  window.setTimeout(run, delays[attempt]);
  attempt += 1;
}

// Under 150 ms nothing; past that the page's shape and one quiet line.
function VoiceOpening() {
  const show = useAfter(true, 150);
  if (!show) return <div className="voice-page" />;
  return (
    <div className="voice-page">
      <div className="vp-page-wrap" aria-busy="true" data-testid="voice-opening">
        <Skeleton w={220} h={28} />
        <div className="vp-page-skel">
          <Skeleton h={184} r="lg" />
          <Skeleton h={160} r="lg" />
        </div>
        <div className="wait-note" role="status">
          Reading how the vault sounds…
        </div>
      </div>
    </div>
  );
}

export function Voice({ active }: { active: boolean }) {
  const app = useApp();
  const loader = useLoader<VaultVoice>(() => app.backend.voiceVault(), [app.vault?.path], () => peekVoice<VaultVoice>());
  const wasActive = useRef(false);

  useEffect(() => {
    if (!active) return;
    if (!wasActive.current) {
      wasActive.current = true;
      return;
    }
    loader.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const data = loader.data;

  if (loader.loading && !data) return <VoiceOpening />;
  if (loader.error) {
    return (
      <div className="voice-page">
        <div className="vp-page-wrap">
          <EmptyState
            icon="voice"
            title="Could not read the vault"
            line={errorText(loader.error)}
            action={
              <Button variant="secondary" size="sm" onClick={loader.reload}>
                Try again
              </Button>
            }
          />
        </div>
      </div>
    );
  }
  if (!data || data.streams === 0) {
    return (
      <div className="voice-page">
        <div className="vp-page-wrap">
          <EmptyState
            icon="voice"
            title="Nothing to read yet"
            line="Write a stream of thoughts and this page shows how it reads — its variety, rhythm, repeats and how its words sit against the flat average."
          />
        </div>
      </div>
    );
  }

  const jump = (noteId: string | null | undefined, blockId: string | null | undefined) => {
    if (!noteId) return;
    if (!blockId) {
      app.openNote(noteId);
      return;
    }
    jumpToBlockInNote(noteId, blockId, (id) => app.openNote(id));
  };

  return (
    <div className="voice-page" data-testid="voice-page">
      <div className="vp-page-wrap">
        <PageHead
          className="vp-page-head"
          eyebrow={
            <>
              <Icon name="voice" size={12} />
              Voice
            </>
          }
          title="How your streams read"
          sub={`${data.streams} streams · ${fmtNum(data.words)} words · ${fmtReadingTime(data.reading_seconds)} of reading. All local, nothing graded.`}
        />

        <div className="vp-page-grid">
          <div className="vp-page-main">
            <section className="vp-card vp-card-profile">
              <h3>Your words vs the flat average</h3>
              <ProfileBlock profile={data.profile} />
            </section>

            <section className="vp-card">
              <h3>What works and what drags</h3>
              <div className="vp-page-readout">
                <ReadoutList works={data.works} drags={data.drags} onJump={jump} />
              </div>
            </section>

            <section className="vp-card">
              <h3>Across the vault</h3>
              <div className="vp-fineprint vp-fineprint-col">
                <span>
                  Average sentence <b>{data.mean_sentence.toFixed(1)} words</b> · swings <b>±{data.mean_stdev.toFixed(1)}</b>
                </span>
                <span>
                  Variety <b>{data.mean_mtld.toFixed(0)} MTLD</b> · rare words <b>{Math.round(data.rare_share * 100)}%</b>
                </span>
                <span>
                  Passive turns <b>{Math.round(data.grammar.passive_share * 100)}%</b> · direct commands{" "}
                  <b>{Math.round(data.grammar.imperative_share * 100)}%</b> · {data.punctuation.kinds} kinds of punctuation
                </span>
              </div>
              {data.repeats.length > 0 && (
                <div className="vp-repeats vp-repeats-vault">
                  {data.repeats.slice(0, 8).map((r, i) => (
                    <span key={`${r.kind}-${r.text}-${i}`} className="vp-repeat vp-repeat-static">
                      <span className={`vp-repeat-kind vp-repeat-${r.kind}`}>{r.kind}</span>
                      <span className="vp-repeat-text">{r.text}</span>
                      <b>×{r.count}</b>
                    </span>
                  ))}
                </div>
              )}
            </section>

            <section className="vp-card">
              <h3>Rhythm across the vault</h3>
              <LengthHistogram bins={data.length_bins} />
              <div className="vp-fineprint">
                <span>
                  Average sentence <b>{data.mean_sentence.toFixed(1)} words</b>
                </span>
                <span>
                  Swings <b>±{data.mean_stdev.toFixed(1)}</b>
                </span>
                <span>
                  <b>{data.density.sentences_per_100_words.toFixed(1)}</b> sentences per 100 words
                </span>
                <span>
                  <b>{data.density.avg_words_per_note.toFixed(0)}</b> words per stream
                </span>
              </div>
            </section>

            <section className="vp-card">
              <h3>Hedging, assertion &amp; connectives</h3>
              <HedgingBlock hedging={data.hedging} />
              <div className="vp-subhead">Connectives you reach for</div>
              <ConnectivesBlock connectives={data.connectives} />
            </section>

            <section className="vp-card">
              <h3>Openings &amp; structure</h3>
              <OpeningSummary openings={data.openings} />
              <div className="vp-subhead">How your streams are shaped</div>
              <div className="vp-kind-list">
                {data.structures
                  .filter((s) => s.kind !== "plain")
                  .slice(0, 6)
                  .map((s) => (
                    <span key={s.kind} className="vp-kind">
                      <i style={{ background: "var(--accent)" }} />
                      <b>{s.count}</b> {shapeLabel(s.kind).toLowerCase()}
                    </span>
                  ))}
                {data.structures.every((s) => s.kind === "plain") && (
                  <span className="vp-empty">No strong argument shape yet — plain thinking.</span>
                )}
              </div>
            </section>

            <section className="vp-card">
              <h3>What your streams are made of</h3>
              <ThoughtMixBlock thoughts={data.thoughts} />
            </section>
          </div>

          <aside className="vp-page-side">
            <section className="vp-card vp-card-streams">
              <h3>Streams</h3>
              <ul className="vp-stream-list">
                {data.list.map((s) => {
                  const spark = s.sentence_lengths.slice(0, SPARK_MAX);
                  return (
                    <li key={s.note_id}>
                      <button
                        type="button"
                        className="vp-stream-row"
                        data-testid="voice-stream-row"
                        onClick={() => app.openNote(s.note_id)}
                        title={`${s.title} — ${s.words} words`}
                      >
                        <span className="vp-stream-main">
                          <span className="vp-stream-title">{s.title}</span>
                          <span className="vp-stream-meta">
                            {fmtNum(s.words)} words · {s.sentences} sentences · variety {s.mtld.toFixed(0)} · rare{" "}
                            {Math.round(s.rare_share * 100)}%
                          </span>
                          {spark.length > 1 && (
                            <span className="vp-stream-spark">
                              <RhythmSparkline lengths={spark} height={26} />
                            </span>
                          )}
                        </span>
                        <VerdictChip verdict={s.verdict} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
