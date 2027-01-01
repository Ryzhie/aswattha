// W65 — "How it reads": the per-stream writing analysis, opened from the
// stream header. Quiet facts, three things that work, three that drag; every
// line links to the exact spot in the stream.

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../lib/icons";
import type { VoiceReport } from "../lib/types";
import { fmtReadingTime } from "../lib/voice";
import { useApp } from "../state/store";
import { ProfileBlock, ReadoutList, RhythmBlock, ThoughtMixBlock, VarietyBlock } from "./VoiceBits";

export function VoicePanel({
  noteId,
  onClose,
  onJumpBlock,
}: {
  noteId: string;
  onClose: () => void;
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
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const jump = (id: string | null | undefined) => {
    if (!id) return;
    onJumpBlock(id);
  };

  return (
    <aside className="voice-panel" aria-label="How it reads" data-testid="voice-panel">
      <header className="vp-head">
        <div className="vp-head-main">
          <span className="vp-eyebrow">
            <Icon name="voice" size={12} />
            How it reads
          </span>
          {report && (
            <span className="vp-lead" data-testid="voice-lead">
              {report.words} words · {report.sentences} sentences · {fmtReadingTime(report.reading_seconds)} to read
            </span>
          )}
        </div>
        <button
          className="icon-btn sm"
          onClick={() => void load()}
          aria-label="Refresh the analysis"
          title="Refresh"
          disabled={busy}
        >
          <Icon name="refresh" size={16} />
        </button>
        <button className="icon-btn sm" onClick={onClose} aria-label="Close how it reads">
          <Icon name="close" size={16} />
        </button>
      </header>

      <div className="vp-scroll">
        {error && <div className="vp-error">Could not read this stream: {error}</div>}
        {!report && !error && <div className="vp-empty">Reading the stream…</div>}
        {report && report.words === 0 && (
          <div className="vp-empty">Write a sentence and this fills in — variety, rhythm, repetition and the shape of your words.</div>
        )}
        {report && report.words > 0 && (
          <>
            <section className="vp-section vp-section-readouts">
              <ReadoutList works={report.works} drags={report.drags} onJump={(_note, block) => jump(block)} />
            </section>

            <section className="vp-section">
              <h4>Your words vs the flat average</h4>
              <ProfileBlock profile={report.profile} />
            </section>

            <section className="vp-section">
              <h4>Variety</h4>
              <VarietyBlock report={report} />
              <div className="vp-fineprint">
                <span>
                  Nouns &amp; names <b>{Math.round(report.specificity.share * 100)}%</b> of content words
                </span>
              </div>
            </section>

            <section className="vp-section">
              <h4>Rhythm</h4>
              <RhythmBlock report={report} />
            </section>

            {report.repeats.length > 0 && (
              <section className="vp-section">
                <h4>Repeats</h4>
                <div className="vp-repeats">
                  {report.repeats.slice(0, 6).map((r, i) => (
                    <button
                      key={`${r.kind}-${r.text}-${i}`}
                      type="button"
                      className={`vp-repeat ${r.block_id ? "is-jump" : ""}`}
                      disabled={!r.block_id}
                      onClick={() => jump(r.block_id)}
                      title={r.block_id ? "Show this spot in the stream" : undefined}
                    >
                      <span className={`vp-repeat-kind vp-repeat-${r.kind}`}>{r.kind}</span>
                      <span className="vp-repeat-text">{r.text}</span>
                      <b>×{r.count}</b>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section className="vp-section">
              <h4>Voice &amp; punctuation</h4>
              <div className="vp-fineprint vp-fineprint-col">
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

            <section className="vp-section">
              <h4>What this stream is made of</h4>
              <ThoughtMixBlock thoughts={report.thoughts} />
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
