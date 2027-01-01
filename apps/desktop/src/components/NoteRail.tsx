import { useState } from "react";
import { clockTime, dayLabel, fmt, noteState, STATE_HUE, STATE_LABEL } from "../lib/format";
import { Icon } from "../lib/icons";
import { HoldButton } from "../history/HoldButton";
import { LocalGraph } from "../note/LocalGraph";
import { ConceptLine } from "./ConceptLine";
import { ConnectionsPanel } from "../zettel/Connections";
import { useApp } from "../state/store";
import type { Backlink, HistoryView, LinkRef, NoteSummary, NoteView } from "../lib/types";

export function resolveInNotes(target: string, notes: NoteSummary[]): NoteSummary | null {
  const t = target.trim().toLowerCase();
  if (!t) return null;
  return (
    notes.find((n) => n.id === target) ??
    notes.find((n) => n.title.toLowerCase() === t) ??
    notes.find((n) => n.aliases.some((a) => a.toLowerCase() === t)) ??
    notes.find((n) => n.path.toLowerCase() === t || n.path.toLowerCase() === `notes/${t}.md`) ??
    notes.find((n) => n.path.replace(/\.md$/, "").split("/").pop()?.toLowerCase() === t) ??
    null
  );
}

export function NoteRail({
  noteId,
  meta,
  backlinks,
  links,
  history,
  words,
  body,
  onClose,
  onRestoreVersion,
  onSaveVersion,
}: {
  noteId: string;
  meta: NoteView;
  backlinks: Backlink[];
  links: LinkRef[];
  history: HistoryView | null;
  words: number;
  body: string;
  onClose: () => void;
  onRestoreVersion: (versionId: string) => Promise<void>;
  onSaveVersion: () => Promise<void>;
}) {
  const app = useApp();
  const tab = app.rail.tab;
  const state = noteState(meta);
  const versions = history?.note_moments ?? [];
  const [saving, setSaving] = useState(false);

  return (
    <aside className="note-rail" aria-label="This stream">
      <div className="rail-tabs">
        <div className="rail-seg ui-seg" role="tablist" aria-label="Note panel">
          <button className={`rail-tab ui-seg-item ${tab === "note" ? "active on" : ""}`} role="tab" aria-selected={tab === "note"} onClick={() => app.setRail({ open: true, tab: "note" })}>
            This stream
          </button>
          <button className={`rail-tab ui-seg-item ${tab === "history" ? "active on" : ""}`} role="tab" aria-selected={tab === "history"} onClick={() => app.setRail({ open: true, tab: "history" })}>
            History
          </button>
          <button
            className={`rail-tab ui-seg-item ${tab === "graph" ? "active on" : ""}`}
            role="tab"
            aria-selected={tab === "graph"}
            data-testid="rail-tab-graph"
            onClick={() => app.setRail({ open: true, tab: "graph" })}
          >
            Graph
          </button>
        </div>
        <button className="ui-icon-btn ui-icon-btn-sm rail-close" onClick={onClose} aria-label="Close side panel" title="Close side panel (Ctrl+.)">
          <Icon name="close" size={12} />
        </button>
      </div>
      <div className={`rail-body ${tab === "graph" ? "rail-body-graph" : ""}`}>
        {tab === "graph" ? (
          <LocalGraph noteId={noteId} meta={meta} links={links} backlinks={backlinks} body={body} />
        ) : tab === "note" ? (
          <>
            <div className="rail-section">
              <ConceptLine noteId={noteId} />
            </div>
            <div className="rail-section">
              <span className="state-chip" data-s={STATE_HUE[state]}>
                <i />
                <span>{STATE_LABEL[state]}</span>
              </span>
              <div className="rail-counts">
                <div className="rail-count">
                  <b>{fmt(backlinks.length)}</b>
                  <span>links in</span>
                </div>
                <div className="rail-count">
                  <b>{fmt(links.length)}</b>
                  <span>links out</span>
                </div>
                <div className="rail-count">
                  <b>{fmt(words)}</b>
                  <span>words</span>
                </div>
                <div className="rail-count">
                  <b>{fmt(versions.length)}</b>
                  <span>versions</span>
                </div>
              </div>
            </div>
            <div className="rail-section zt-rail-actions">
              <button className="ui-btn ui-btn-secondary" onClick={() => app.openSurface("cultivate", meta.id)}>
                <Icon name="sprout" size={12} />
                Develop this stream
              </button>
              <button className="ui-btn ui-btn-secondary" onClick={() => app.openSurface("reader", meta.id)}>
                <Icon name="frame" size={12} />
                Read from here
              </button>
            </div>
            <div className="rail-section">
              <h4>Links in</h4>
              {backlinks.length === 0 ? (
                <div className="rail-empty">Nothing links here yet.</div>
              ) : (
                backlinks.map((b) => (
                  <button key={b.from_id} className="rail-link" onClick={() => app.openNote(b.from_id)}>
                    <i />
                    {b.from_title}
                  </button>
                ))
              )}
            </div>
            <div className="rail-section">
              <h4>Links out</h4>
              {links.length === 0 ? (
                <div className="rail-empty">No links yet.</div>
              ) : (
                links.map((l, i) => {
                  const target = (l.to_id ? app.notes.find((n) => n.id === l.to_id) : null) ?? resolveInNotes(l.target, app.notes);
                  if (target) {
                    return (
                      <button key={`${l.target}-${i}`} className="rail-link" onClick={() => app.openNote(target.id)}>
                        <i style={{ ["--c" as string]: "var(--sky)" }} />
                        {target.title}
                      </button>
                    );
                  }
                  return (
                    <button key={`${l.target}-${i}`} className="rail-link" onClick={() => void app.newNote({ title: l.target })} title={`Create “${l.target}”`}>
                      <i style={{ ["--c" as string]: "var(--faint)" }} />
                      {l.target} <span className="faint" style={{ marginLeft: "auto", fontSize: "var(--fs-label)" }}>create</span>
                    </button>
                  );
                })
              )}
            </div>
            <ConnectionsPanel note={meta} extra={meta.extra} />
          </>
        ) : (
          <div className="rail-section rail-history">
            <div className="rail-section-head">
              <h4>Versions</h4>
              <button
                className="ui-btn ui-btn-secondary rail-save-version"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  await onSaveVersion();
                  setSaving(false);
                }}
              >
                {saving ? "Saving…" : "Save version"}
              </button>
            </div>
            {versions.length === 0 ? (
              <div className="rail-empty">No earlier versions yet. Save one before your next big edit.</div>
            ) : (
              versions.map((v) => (
                <div className="version-row" key={v.id}>
                  <span className={`version-dot ${v.kind}`} />
                  <div className="version-main">
                    <div className="version-label">
                      {v.kind === "manual" ? v.label ?? "Saved version" : v.label === "initial" ? "First version" : v.label ? `Quiet · ${v.label}` : "Quiet save"}
                    </div>
                    <div className="version-meta">
                      {dayLabel(v.created_at)} · {clockTime(v.created_at)} · {v.entries.length} notes
                    </div>
                  </div>
                  <HoldButton className="version-restore tiny" label="Restore" holdingLabel="Restoring…" onComplete={() => onRestoreVersion(v.id)} />
                </div>
              ))
            )}
            <div className="rail-empty rail-history-note">Restoring saves now first. History is append-only — nothing is truncated.</div>
          </div>
        )}
      </div>
    </aside>
  );
}
