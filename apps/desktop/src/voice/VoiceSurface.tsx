// W76 — "How it reads" as a mode of the note, not an overlay: a full surface
import "../styles/voice.css";
// in the note's own flow with a clear way back to Stream. Every readout still
// links to the exact spot it came from; nothing floats over the text.

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import type { VoiceReport } from "../lib/types";
import { fmtReadingTime } from "../lib/voice";
import { useApp } from "../state/store";
import { Button, IconButton } from "../ui";
import {
  ConnectivesBlock,
  DensityBlock,
  HedgingBlock,
  KindMixWords,
  NextStepCard,
  OpeningsBlock,
  ProfileBlock,
  ReadoutList,
  RepetitionMapBlock,
  RhythmBlock,
  StructureBlock,
  VarietyBlock,
} from "./VoiceBits";

export function VoiceSurface({
  noteId,
  onBack,
  onJumpBlock,
}: {
  noteId: string;
  onBack: () => void;
  onJumpBlock: (blockId: string) => void;
}) {
  const app = useApp();
  const [report, setReport] = useState<VoiceReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const load = useCallback(
    async (quiet = false) => {
      const mine = ++seq.current;
      if (!quiet) setBusy(true);
      try {
        const next = await app.backend.voiceNote(noteId);
        if (mine !== seq.current) return;
        setReport(next);
        setError(null);
      } catch (e) {
        if (mine !== seq.current) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (mine === seq.current) setBusy(false);
      }
    },
    [app.backend, noteId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Refresh quietly a moment after the stream changes (stream-stats fires on
  // every edit commit).
  useEffect(() => {
    let timer: number | null = null;
    const onStats = (e: Event) => {
      const d = (e as CustomEvent<{ noteId?: string }>).detail;
      if (!d || d.noteId !== noteId) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(true), 500);
    };
    window.addEventListener("aswattha:stream-stats", onStats);
    return () => {
      window.removeEventListener("aswattha:stream-stats", onStats);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [noteId, load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const jump = (id: string | null | undefined) => {
    if (!id) return;
    onJumpBlock(id);
  };

  return (
    <section className="vs" aria-label="How it reads" data-testid="voice-surface">
      <header className="vs-bar">
        <Button
          variant="secondary"
          size="sm"
          icon="arrowLeft"
          onClick={onBack}
          data-testid="voice-back"
          title="Back to the stream (Esc)"
        >
          Stream
        </Button>
        <div className="vs-bar-main">
          <span className="vs-eyebrow">
            <Icon name="voice" size={12} />
            How it reads
          </span>
          {report && (
            <span className="vs-lead" data-testid="voice-lead">
              {report.words} words · {report.sentences} sentences · {fmtReadingTime(report.reading_seconds)} to read
            </span>
          )}
        </div>
        <IconButton
          icon="refresh"
          label="Refresh the analysis"
          size="sm"
          disabled={busy}
          onClick={() => void load()}
          data-testid="voice-refresh"
        />
      </header>

      <div className="vs-scroll">
        {error && <div className="vp-error">Could not read this stream: {error}</div>}
        {!report && !error && <div className="vp-empty">Reading the stream…</div>}
        {report && report.words === 0 && (
          <div className="vs-empty">
            <p className="vp-empty">
              Write a sentence and this fills in — the shape of your words, the rhythm, where repeats
              cluster, how much hedges and how it is held together.
            </p>
          </div>
        )}
        {report && report.words > 0 && (
          <div className="vs-grid" data-testid="voice-grid">
            {report.next_step && <NextStepCard step={report.next_step} onJump={jump} />}

            <section className="vs-card vs-span-2" data-testid="vs-card-profile">
              <h3>Your words vs the flat average</h3>
              <ProfileBlock profile={report.profile} />
            </section>

            <section className="vs-card vs-span-2" data-testid="vs-card-readouts">
              <h3>What works and what drags</h3>
              <ReadoutList works={report.works} drags={report.drags} onJump={(_note, block) => jump(block)} />
            </section>

            <section className="vs-card" data-testid="vs-card-rhythm">
              <h3>Rhythm</h3>
              <RhythmBlock report={report} onJump={jump} />
            </section>

            <section className="vs-card" data-testid="vs-card-variety">
              <h3>Variety &amp; density</h3>
              <VarietyBlock report={report} />
              <DensityBlock report={report} />
              <div className="vp-fineprint">
                <span>
                  Nouns &amp; names <b>{Math.round(report.specificity.share * 100)}%</b> of content words
                </span>
              </div>
            </section>

            <section className="vs-card" data-testid="vs-card-openings">
              <h3>Openings</h3>
              <OpeningsBlock report={report} />
            </section>

            <section className="vs-card" data-testid="vs-card-repeats">
              <h3>Where repeats cluster</h3>
              <RepetitionMapBlock report={report} onJump={jump} />
            </section>

            <section className="vs-card" data-testid="vs-card-hedging">
              <h3>Hedging vs assertion</h3>
              <HedgingBlock hedging={report.hedging} />
            </section>

            <section className="vs-card" data-testid="vs-card-structure">
              <h3>How it is held together</h3>
              <StructureBlock structure={report.structure} />
              <div className="vp-subhead">Connectives</div>
              <ConnectivesBlock connectives={report.connectives} />
              <div className="vp-subhead">What this stream is made of</div>
              <KindMixWords thoughts={report.thoughts} />
            </section>

            <section className="vs-card vs-span-2" data-testid="vs-card-voice">
              <h3>Voice &amp; punctuation</h3>
              <div className="vp-fineprint">
                <span>
                  Passive turns <b>{Math.round(report.grammar.passive_share * 100)}%</b>
                </span>
                <span>
                  Direct commands <b>{Math.round(report.grammar.imperative_share * 100)}%</b>
                </span>
                <span>
                  Dashes {report.punctuation.dashes} · semicolons {report.punctuation.semicolons} · questions{" "}
                  {report.punctuation.questions} · {report.punctuation.kinds}{" "}
                  {report.punctuation.kinds === 1 ? "kind" : "kinds"} of mark
                </span>
              </div>
            </section>
          </div>
        )}
      </div>
    </section>
  );
}
