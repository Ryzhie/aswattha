// Voice — how your writing reads across the whole vault: the shape of your
// words against the flat average curve, variety, rhythm, repeats, and what
// your streams are made of. Nothing here is graded; every line opens the
// exact spot in the stream it came from.

import { useEffect, useRef } from "react";
import { Icon } from "../lib/icons";
import type { VaultVoice } from "../lib/types";
import { fmtReadingTime } from "../lib/voice";
import { EmptyState, errorText, fmtNum, useLoader } from "../library/ui";
import { useApp } from "../state/store";
import { ProfileBlock, ReadoutList, ThoughtMixBlock, VerdictChip } from "../voice/VoiceBits";
import { RhythmSparkline } from "../voice/VoiceCharts";

const SPARK_MAX = 40;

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

export function Voice({ active }: { active: boolean }) {
  const app = useApp();
  const loader = useLoader<VaultVoice>(() => app.backend.voiceVault(), [app.vault?.path]);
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

  if (loader.loading && !data) {
    return (
      <div className="voice-page">
        <div className="t-mono faint">reading your streams…</div>
      </div>
    );
  }
  if (loader.error) {
    return (
      <div className="voice-page">
        <EmptyState icon="voice" title="Could not read the vault" hint={errorText(loader.error)}>
          <button className="pill-ghost sm" onClick={loader.reload}>
            Try again
          </button>
        </EmptyState>
      </div>
    );
  }
  if (!data || data.streams === 0) {
    return (
      <div className="voice-page">
        <EmptyState
          icon="voice"
          title="Nothing to read yet"
          hint="Write a stream of thoughts and this page shows how it reads — its variety, rhythm, repeats and how its words sit against the flat average."
        />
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
        <header className="vp-page-head">
          <span className="vp-page-eyebrow">
            <Icon name="voice" size={13} />
            Voice
          </span>
          <h1>How your streams read</h1>
          <p className="vp-page-sub">
            {data.streams} streams · {fmtNum(data.words)} words · {fmtReadingTime(data.reading_seconds)} of reading.
            All local, nothing graded.
          </p>
        </header>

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
