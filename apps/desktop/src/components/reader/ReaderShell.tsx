// Shared reading shell (W56) — the same frame the library book reader and the
// source reader use: breadcrumb + title + byline, an optional chapter strip and
// pager, a quiet progress bar, the stage slot in the middle and an optional
// annotation rail on the right.

import type { ReactNode } from "react";
import { Icon } from "../../lib/icons";
import "../../styles/reader.css";

export interface ReaderChapterRef {
  index: number;
  title: string;
}

export interface ReaderShellProps {
  /** Small line above the title, e.g. "Library · EPUB" or "Sources · PDF". */
  eyebrow: string;
  title: string;
  byline?: string;
  /** Optional chapter strip (reflow books); omit for page-by-page reading. */
  chapters?: ReaderChapterRef[];
  current?: number;
  onSelectChapter?: (index: number) => void;
  /** Pager labels; the default is Previous / Next. */
  prevLabel?: string;
  nextLabel?: string;
  onPrev?: () => void;
  onNext?: () => void;
  canPrev?: boolean;
  canNext?: boolean;
  /** 0–100; drawn as the hairline under the header. */
  percent: number;
  onClose: () => void;
  closeLabel?: string;
  /** Extra header controls on the right (e.g. state chips, toggles). */
  actions?: ReactNode;
  /** The reading surface. */
  children: ReactNode;
  /** Extra class on the stage wrapper (PDF pages fill the stage edge to edge). */
  stageClassName?: string;
  /** Optional right column (highlight / annotation rail). */
  rail?: ReactNode;
  testId?: string;
}

export function ReaderShell({
  eyebrow,
  title,
  byline,
  chapters,
  current = 0,
  onSelectChapter,
  prevLabel = "Previous",
  nextLabel = "Next",
  onPrev,
  onNext,
  canPrev = false,
  canNext = false,
  percent,
  onClose,
  closeLabel = "Library",
  actions,
  children,
  rail,
  stageClassName,
  testId = "reader-shell",
}: ReaderShellProps) {
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  const hasPager = !!onPrev || !!onNext;
  return (
    <div className={`rdr ${rail ? "rdr-with-rail" : ""}`} data-testid={testId}>
      <header className="rdr-head">
        <div className="rdr-head-main">
          <button className="rdr-back" onClick={onClose} data-testid="reader-close">
            <Icon name="chevronLeft" size={16} />
            {closeLabel}
          </button>
          <div className="rdr-titles">
            <div className="rdr-eyebrow">{eyebrow}</div>
            <h1 className="rdr-title">{title}</h1>
            {byline && <div className="rdr-byline">{byline}</div>}
          </div>
          {actions && <div className="rdr-actions">{actions}</div>}
        </div>
        <div className="rdr-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Reading progress">
          <i style={{ width: `${pct}%` }} />
        </div>
        {(chapters && chapters.length > 0) || hasPager ? (
          <div className="rdr-nav">
            {chapters && chapters.length > 0 && onSelectChapter && (
              <div className="rdr-chapters" role="tablist" aria-label="Chapters">
                {chapters.map((c) => (
                  <button
                    key={c.index}
                    role="tab"
                    aria-selected={c.index === current}
                    className={`rdr-chapter ${c.index === current ? "on" : ""}`}
                    onClick={() => onSelectChapter(c.index)}
                    title={c.title}
                  >
                    {c.title}
                  </button>
                ))}
              </div>
            )}
            {hasPager && (
              <div className="rdr-pager">
                <button className="rdr-pager-btn" onClick={onPrev} disabled={!canPrev} data-testid="reader-prev" aria-label={prevLabel}>
                  <Icon name="chevronLeft" size={16} />
                </button>
                <span className="rdr-pager-label" data-testid="reader-pager-label">
                  {chapters && chapters[current] ? chapters[current].title : `${current + 1}`}
                </span>
                <button className="rdr-pager-btn" onClick={onNext} disabled={!canNext} data-testid="reader-next" aria-label={nextLabel}>
                  <Icon name="chevronRight" size={16} />
                </button>
              </div>
            )}
          </div>
        ) : null}
      </header>
      <div className="rdr-body">
        <div className={`rdr-stage-wrap ${stageClassName ?? ""}`}>{children}</div>
        {rail && (
          <aside className="rdr-rail" aria-label="Annotations" data-testid="reader-rail">
            {rail}
          </aside>
        )}
      </div>
    </div>
  );
}
