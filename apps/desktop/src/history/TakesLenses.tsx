import { useState } from "react";
import { useWikiOpener } from "./wikiNav";
import { Icon } from "../lib/icons";
import { stripMarkdown } from "../lib/markdown";
import type { HistoryView, Lens, NoteRead } from "../lib/types";
import { HoldButton } from "./HoldButton";
import { InlineProse, Button, Chip } from "../ui";
import {
  clockOf,
  isBracketMoment,
  shortDate,
  takeLetter,
  takeName,
} from "./util";

export function TakesLenses({
  read,
  history,
  lenses,
  activeLens,
  selectedMomentId,
  onChooseTake,
  onBranchTake,
  onNewBlankTake,
  onApplyLens,
  onSaveLens,
  onRestoreMoment,
  onSelectMoment,
}: {
  read: NoteRead;
  history: HistoryView;
  lenses: Lens[];
  activeLens: string | null;
  selectedMomentId: string | null;
  onChooseTake: (blockId: string, takeId: string) => void;
  onBranchTake: (blockId: string, fromTakeId: string) => void;
  onNewBlankTake: (blockId: string) => void;
  onApplyLens: (lensId: string) => void;
  onSaveLens: (name: string) => Promise<void> | void;
  onRestoreMoment: (blockId: string, momentId: string) => void;
  onSelectMoment: (blockId: string, takeId: string, momentId: string) => void;
}) {
  const onWiki = useWikiOpener();
  const [naming, setNaming] = useState(false);
  const [lensName, setLensName] = useState("");
  const [saving, setSaving] = useState(false);

  const submitLens = async () => {
    const name = lensName.trim() || `Lens ${lenses.length + 1}`;
    if (saving) return;
    setSaving(true);
    try {
      await onSaveLens(name);
      setLensName("");
      setNaming(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="takes-panel" data-testid="takes-panel" aria-label="Takes and lenses">
      <div className="takes-head">
        <div>
          <div className="micro">Takes &amp; lenses</div>
          <p className="takes-sub">
            A take is one variant of a paragraph. A lens is a saved reading — which take each block shows.
          </p>
        </div>
        <div className="lens-row" data-testid="lens-row">
          <Chip
            active={activeLens === "default"}
            hue="accent"
            glyph={<span className="lens-dot" />}
            data-testid="lens-chip"
            data-lens="default"
            onClick={() => onApplyLens("default")}
            title="Reset every note to its default take"
          >
            Default
          </Chip>
          {lenses.map((l) => (
            <Chip
              key={l.id}
              active={activeLens === l.id}
              hue="accent"
              glyph={<span className="lens-dot" />}
              data-testid="lens-chip"
              data-lens={l.id}
              onClick={() => onApplyLens(l.id)}
              title={`Apply lens “${l.name}”`}
            >
              {l.name}
            </Chip>
          ))}
          {naming ? (
            <form
              className="lens-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitLens();
              }}
            >
              <input
                autoFocus
                value={lensName}
                onChange={(e) => setLensName(e.target.value)}
                placeholder="Lens name"
                aria-label="Lens name"
                data-testid="lens-name-input"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setNaming(false);
                    setLensName("");
                  }
                }}
              />
              <Button type="submit" variant="primary" size="sm" data-testid="lens-save-submit" disabled={saving}>
                {saving ? "Saving…" : "Save"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setNaming(false);
                  setLensName("");
                }}
              >
                Cancel
              </Button>
            </form>
          ) : (
            <Chip
              inferred
              hue="accent"
              glyph={<Icon name="plus" size={12} />}
              data-testid="save-lens"
              onClick={() => {
                setNaming(true);
                setLensName(`Lens ${lenses.length + 1}`);
              }}
            >
              Save lens
            </Chip>
          )}
        </div>
      </div>

      {read.note.blocks.length === 0 && (
        <div className="takes-empty">No blocks yet. Write a paragraph and its takes will appear here.</div>
      )}

      {read.note.blocks.map((block, bi) => {
        const bh = history.blocks.find((b) => b.block_id === block.id);
        if (!bh) return null;
        const snippet = stripMarkdown(block.text).slice(0, 72);
        return (
          <div className="take-block" key={block.id} data-block-id={block.id} data-testid="take-block">
            <div className="take-block-head">
              <span className="tb-index">Block {bi + 1}</span>
              <span className="tb-snippet">{snippet || "Empty paragraph"}</span>
              <Chip
                className="new-blank"
                inferred
                hue="accent"
                glyph={<Icon name="plus" size={12} />}
                data-testid="new-blank-take"
                onClick={() => onNewBlankTake(block.id)}
                title="Start a new blank take for this note"
              >
                New blank take
              </Chip>
            </div>
            <div className="take-grid">
              {bh.takes.map((th, ti) => {
                const tv = block.takes.find((t) => t.id === th.take_id);
                const chosen = block.take_id === th.take_id;
                const name = takeName(ti, th.label);
                const moments = [...th.moments].sort(
                  (a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id),
                );
                return (
                  <div
                    className={`take-card ${chosen ? "chosen" : ""}`}
                    key={th.take_id}
                    data-testid="take-card"
                    data-take-id={th.take_id}
                    data-chosen={chosen ? "true" : "false"}
                  >
                    <div className="take-head">
                      <span className={`take-dot ${chosen ? "on" : ""}`} title={chosen ? "Chosen take" : "Not chosen"} />
                      <span className="take-name">{name}</span>
                      <span className="take-letter">{takeLetter(ti)}</span>
                      {chosen ? (
                        <span className="take-chosen-tag">chosen</span>
                      ) : (
                        <button
                          type="button"
                          className="take-choose"
                          data-testid="take-choose"
                          onClick={() => onChooseTake(block.id, th.take_id)}
                        >
                          Choose
                        </button>
                      )}
                      <button
                        type="button"
                        className="take-branch"
                        data-testid="take-branch"
                        onClick={() => onBranchTake(block.id, th.take_id)}
                        title="Branch a new take that inherits this text"
                      >
                        <Icon name="branch" size={12} />
                        Branch
                      </button>
                    </div>
                    <div className="take-text" data-testid="take-text">
                      {tv?.text ? <InlineProse text={tv.text} onWikiLink={onWiki} /> : <span className="faint">— blank take —</span>}
                    </div>
                    <div className="take-history">
                      <div className="take-history-head">
                        <span>History</span>
                        <span className="mono">{moments.length}</span>
                      </div>
                      {moments.length === 0 ? (
                        <div className="take-empty">No moments yet.</div>
                      ) : (
                        moments.map((m) => (
                          <div
                            key={m.id}
                            className={`take-moment ${selectedMomentId === m.id ? "sel" : ""}`}
                            data-testid="take-moment"
                            data-moment-id={m.id}
                            data-kind={m.kind}
                          >
                            <button
                              type="button"
                              className="tm-main"
                              onClick={() => onSelectMoment(block.id, th.take_id, m.id)}
                              title="View this moment"
                            >
                              <span
                                className={`tm-dot ${m.kind} ${isBracketMoment(m) ? "bracket" : ""}`}
                              />
                              <span className="tm-label">
                                {m.label || (m.kind === "manual" ? "Manual save" : "Quiet save")}
                              </span>
                              <span className="tm-when">
                                {shortDate(m.created_at)} · {clockOf(m.created_at)}
                              </span>
                            </button>
                            <HoldButton
                              className="tiny"
                              label="Restore"
                              holdingLabel="…"
                              onComplete={() => onRestoreMoment(block.id, m.id)}
                            />
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}
