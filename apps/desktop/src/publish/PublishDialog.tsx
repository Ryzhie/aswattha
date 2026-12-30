import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../lib/icons";
import { parseBlockSpans } from "../lib/markdown";
import { useApp } from "../state/store";
import { toError } from "../sync/client";
import { siteDisplay } from "../sync/defaults";
import { useW12 } from "../sync/SyncProvider";
import type { PublishNoteView, Visibility } from "../sync/types";
import { paraDiff, rowCounts, wordDiff, type DiffRow } from "./diff";
import "../styles/publish.css";

const VIS_LABEL: Record<Visibility, string> = {
  private: "Private",
  unlisted: "Unlisted",
  public: "Garden",
};

function inlineNodes(text: string, keyPrefix = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|\[\[[^\[\]\n]+\]\]|\[[^\]\n]+\]\([^)\n]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyPrefix}-${k++}`;
    if (tok.startsWith("`")) {
      out.push(
        <code className="pv-inline-code" key={key}>
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**")) {
      out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("[[") && tok.endsWith("]]")) {
      const inner = tok.slice(2, -2);
      const [target, label] = inner.split("|");
      out.push(
        <span className="pv-wikilink" key={key} title={target}>
          {label ?? target}
        </span>,
      );
    } else if (tok.startsWith("[")) {
      const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      out.push(
        <span className="pv-link" key={key}>
          {mm ? mm[1] : tok}
        </span>,
      );
    } else if (tok.startsWith("*")) {
      out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function PreviewBody({ markdown }: { markdown: string }) {
  const spans = useMemo(() => parseBlockSpans(markdown ?? ""), [markdown]);
  if (!spans.length) {
    return <p className="pv-empty">Empty note — nothing to render.</p>;
  }
  return (
    <>
      {spans.map((span, idx) => {
        const text = span.text.trim();
        const lines = text.split("\n");
        if (text.startsWith("```")) {
          const body = lines.slice(1, lines[lines.length - 1]?.trim() === "```" ? -1 : undefined).join("\n");
          return (
            <pre className="pv-code" key={idx}>
              <code>{body}</code>
            </pre>
          );
        }
        const heading = /^(#{1,4})\s+(.*)$/.exec(lines[0]);
        if (heading) {
          const level = heading[1].length;
          const content = inlineNodes(heading[2], `h${idx}`);
          if (level <= 1) return <h2 key={idx}>{content}</h2>;
          if (level === 2) return <h3 key={idx}>{content}</h3>;
          return <h4 key={idx}>{content}</h4>;
        }
        if (lines.every((l) => l.trimStart().startsWith(">"))) {
          return (
            <blockquote key={idx}>
              {lines.map((l, j) => (
                <p key={j}>{inlineNodes(l.replace(/^\s*>\s?/, ""), `q${idx}-${j}`)}</p>
              ))}
            </blockquote>
          );
        }
        if (lines.every((l) => /^\s*([-*+]|\d+\.)\s+/.test(l))) {
          const ordered = /^\s*\d+\./.test(lines[0]);
          const items = lines.map((l, j) => (
            <li key={j}>{inlineNodes(l.replace(/^\s*([-*+]|\d+\.)\s+/, ""), `l${idx}-${j}`)}</li>
          ));
          return ordered ? <ol key={idx}>{items}</ol> : <ul key={idx}>{items}</ul>;
        }
        return <p key={idx}>{inlineNodes(text, `p${idx}`)}</p>;
      })}
    </>
  );
}

function HoldButton({
  label,
  holdingLabel,
  onComplete,
  disabled,
}: {
  label: string;
  holdingLabel: string;
  onComplete: () => void | Promise<void>;
  disabled?: boolean;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | null>(null);
  const cancel = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const start = () => {
    if (disabled || holding) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setHolding(false);
      void onComplete();
    }, 600);
  };
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      className={`hold-btn rose ${holding ? "holding" : ""}`}
      disabled={disabled}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      data-testid="hold-unpublish"
    >
      <span className="hold-fill" />
      <span>{holding ? holdingLabel : label}</span>
    </button>
  );
}

function RowView({ row }: { row: DiffRow }) {
  if (row.type === "new") {
    return (
      <div className="pd-row new" data-row="new">
        <span className="pd-tag">NEW</span>
        <p>{inlineNodes(row.cur, "n")}</p>
      </div>
    );
  }
  if (row.type === "removed") {
    return (
      <div className="pd-row removed" data-row="removed">
        <span className="pd-tag">REMOVED</span>
        <p>{row.old}</p>
      </div>
    );
  }
  if (row.type === "unchanged") {
    return (
      <div className="pd-row unchanged" data-row="unchanged">
        <span className="pd-tag">UNCHANGED</span>
        <p>{inlineNodes(row.cur, "u")}</p>
      </div>
    );
  }
  const parts = wordDiff(row.old, row.cur);
  return (
    <div className="pd-row changed" data-row="changed">
      <span className="pd-tag">CHANGED</span>
      <p>
        {parts.map((part, i) => {
          if (part.kind === "del") return <del key={i}>{part.text}</del>;
          if (part.kind === "ins") return <ins key={i}>{part.text}</ins>;
          return <span key={i}>{part.text}</span>;
        })}
      </p>
    </div>
  );
}

function parseConflict(message: string): { currentRev?: number; clean: string } {
  const m = /remote revision is (\d+)/i.exec(message);
  const currentRev = m ? Number(m[1]) : undefined;
  const clean = m ? `The live page is at revision ${currentRev}. Reload before publishing.` : message;
  return { currentRev, clean };
}

export function PublishDialog() {
  const app = useApp();
  const w12 = useW12();
  const { publishNoteId, closePublish, openSettings, settings, bumpPublishRefresh, publishRefreshKey } = w12;
  const backend = w12.backend;

  const [detail, setDetail] = useState<PublishNoteView | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<"diff" | "preview">("diff");
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>("unlisted");
  const [busy, setBusy] = useState<null | "publish" | "preview" | "rollback" | "unpublish">(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [conflictRev, setConflictRev] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rollbackRev, setRollbackRev] = useState("1");
  const [previewLink, setPreviewLink] = useState<string | null>(null);

  const open = publishNoteId !== null;

  const load = useCallback(async () => {
    if (!publishNoteId) return;
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setConflictRev(null);
    setPreviewLink(null);
    setShowUnchanged(false);
    setView("diff");
    try {
      const d = await backend.publishNoteDetail(publishNoteId);
      setDetail(d);
      const remoteVis = d.remote_visibility as Visibility | null;
      const initial: Visibility =
        remoteVis && remoteVis in VIS_LABEL
          ? remoteVis
          : ((settings.default_visibility as Visibility) ?? "unlisted");
      setVisibility(initial);
      setRollbackRev(d.remote_rev && d.remote_rev > 1 ? String(d.remote_rev - 1) : "1");
    } catch (e) {
      setDetail(null);
      setLoadError(toError(e).message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishNoteId, backend, publishRefreshKey]);

  useEffect(() => {
    if (open) void load();
    else {
      setDetail(null);
      setMenuOpen(false);
      setBusy(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, publishNoteId, publishRefreshKey]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.stopPropagation();
        closePublish();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, closePublish]);

  const rows = useMemo(
    () => (detail ? paraDiff(detail.remote_markdown, detail.markdown) : []),
    [detail],
  );
  const counts = useMemo(() => rowCounts(rows), [rows]);
  const hasNoteChanges = detail
    ? detail.change !== "unchanged" && (counts.new > 0 || counts.changed > 0 || counts.removed > 0 || !detail.remote_exists)
    : false;
  const site = siteDisplay(settings.publish_site);
  const slug = detail?.slug ?? "";
  const isPrivate = visibility === "private";
  const nextRev = (detail?.remote_rev ?? 0) + 1;
  const firstPublish = !detail?.remote_exists;
  const unpublished = detail?.remote_status === "unpublished";
  const publishDisabled =
    !detail || loading || busy !== null || isPrivate || !hasNoteChanges;

  const publish = async () => {
    if (!detail || publishDisabled) return;
    setBusy("publish");
    setActionError(null);
    setConflictRev(null);
    try {
      const res = await backend.publishNote(detail.slug, visibility, {
        expectedRev: detail.remote_rev ?? null,
      });
      app.toast(`Published revision ${res.rev} · ${site}/garden/${detail.slug} ↗`, "ok");
      bumpPublishRefresh();
      closePublish();
    } catch (e) {
      const msg = toError(e).message;
      if (/conflict/i.test(msg)) {
        const parsed = parseConflict(msg);
        setConflictRev(parsed.currentRev ?? null);
        setActionError(parsed.clean);
      } else {
        setActionError(msg);
      }
    } finally {
      setBusy(null);
    }
  };

  const savePreview = async () => {
    if (!detail || busy) return;
    setBusy("preview");
    setActionError(null);
    try {
      const res = await backend.publishPreview(detail.slug, visibility);
      const raw = res.previewUrl ?? "";
      const url = raw.startsWith("http") ? raw : `${settings.publish_site.replace(/\/+$/, "")}${raw}`;
      setPreviewLink(url);
      app.toast("Draft preview saved · live index untouched", "ok");
    } catch (e) {
      setActionError(toError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const rollback = async () => {
    if (!detail || busy) return;
    const rev = Number(rollbackRev);
    if (!Number.isFinite(rev) || rev < 1) {
      setActionError("Enter a revision number of 1 or greater");
      return;
    }
    setBusy("rollback");
    setActionError(null);
    try {
      const res = await backend.publishRollback(detail.slug, rev);
      app.toast(`Rolled back to revision ${res.rolledBackTo ?? rev} · now revision ${res.rev}`, "ok");
      setMenuOpen(false);
      bumpPublishRefresh();
      await load();
    } catch (e) {
      setActionError(toError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const unpublish = async () => {
    if (!detail || busy) return;
    setBusy("unpublish");
    setActionError(null);
    try {
      await backend.publishUnpublish(detail.slug);
      app.toast(`Unpublished ${detail.slug} · revisions kept`, "ok");
      setMenuOpen(false);
      bumpPublishRefresh();
      await load();
    } catch (e) {
      setActionError(toError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const copy = (text: string, label: string) => {
    try {
      void navigator.clipboard?.writeText(text).then(
        () => app.toast(`Copied ${label}`),
        () => app.toast(`Copied ${label}`),
      );
    } catch {
      app.toast(`Copied ${label}`);
    }
  };

  if (!open) return null;

  const visibleRows = rows.filter((r) => showUnchanged || r.type !== "unchanged");
  const unchangedCount = counts.unchanged;

  return (
    <div
      className="modal-scrim show"
      data-testid="publish-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) closePublish();
      }}
    >
      <div className="modal publish-modal" role="dialog" aria-modal="true" aria-label="Publish to study.ryzhe.me" data-testid="publish-dialog">
        <div className="modal-head">
          <div>
            <div className="t-micro" style={{ color: "var(--accent-hi)" }}>
              PUBLISH
            </div>
            <h2>Publish to {site}</h2>
            <div className="msub" data-testid="publish-sub">
              {detail ? `${detail.title} → /garden/${detail.slug}` : loading ? "loading…" : "—"}
              {detail?.remote_rev
                ? unpublished
                  ? ` · unpublished · revision ${detail.remote_rev} kept`
                  : ` · live at revision ${detail.remote_rev}`
                : detail
                  ? " · not published yet"
                  : ""}
            </div>
          </div>
          <div className="mright">
            <div className="seg" role="group" aria-label="Visibility">
              {(Object.keys(VIS_LABEL) as Visibility[]).map((v) => (
                <button
                  key={v}
                  className={visibility === v ? "on" : ""}
                  data-vis={v}
                  onClick={() => setVisibility(v)}
                  disabled={busy !== null}
                >
                  {VIS_LABEL[v]}
                </button>
              ))}
            </div>
            <button className="icon-btn" aria-label="Close publish dialog" onClick={() => !busy && closePublish()}>
              <Icon name="close" size={12} />
            </button>
          </div>
        </div>

        {busy === "publish" && <div className="pd-progress" aria-hidden="true"><i /></div>}

        {loadError ? (
          <div className="pd-body">
            <div className="pd-empty" data-testid="publish-load-error">
              <div style={{ marginBottom: 10 }}>{loadError}</div>
              {/token/i.test(loadError) && (
                <button
                  className="pill-ghost"
                  onClick={() => {
                    closePublish();
                    openSettings("publish");
                  }}
                >
                  Open Settings → Publish
                </button>
              )}
            </div>
          </div>
        ) : loading || !detail ? (
          <div className="pd-body">
            <div className="pd-empty">Reading the vault and the live index…</div>
          </div>
        ) : (
          <>
            <div className="pd-summary" data-testid="publish-summary">
              <span title="Vault-wide diff (aswattha-publish compute_diff)">
                <i style={{ ["--c" as string]: "var(--accent)" }} />
                NEW <b data-testid="count-new">{detail.overview.counts.new}</b>
              </span>
              <span title="Vault-wide diff (aswattha-publish compute_diff)">
                <i style={{ ["--c" as string]: "var(--amber)" }} />
                CHANGED <b data-testid="count-changed">{detail.overview.counts.changed}</b>
              </span>
              <span title="Vault-wide diff (aswattha-publish compute_diff)">
                <i style={{ ["--c" as string]: "var(--faint)" }} />
                UNCHANGED <b data-testid="count-unchanged">{detail.overview.counts.unchanged}</b>
              </span>
              <span title="Vault-wide diff (aswattha-publish compute_diff)">
                <i style={{ ["--c" as string]: "var(--rose)" }} />
                REMOVED <b data-testid="count-removed">{detail.overview.counts.removed}</b>
              </span>
              <div className="seg pd-view" role="group" aria-label="View">
                <button className={view === "diff" ? "on" : ""} data-pv="diff" onClick={() => setView("diff")}>
                  Diff
                </button>
                <button className={view === "preview" ? "on" : ""} data-pv="preview" onClick={() => setView("preview")}>
                  Preview
                </button>
              </div>
            </div>

            {isPrivate && (
              <div className="pd-banner warn" data-testid="publish-private-banner">
                Private notes stay local. Choose Unlisted or Garden to publish.
              </div>
            )}
            {actionError && (
              <div className="pd-banner bad" data-testid="publish-error">
                <span>{actionError}</span>
                {conflictRev !== null && (
                  <button
                    className="pill-ghost"
                    onClick={() => {
                      setActionError(null);
                      setConflictRev(null);
                      void load();
                    }}
                  >
                    Reload
                  </button>
                )}
              </div>
            )}
            {previewLink && (
              <div className="pd-banner info" data-testid="publish-preview-link">
                <span>
                  Draft preview · <code>{previewLink}</code>
                </span>
                <span style={{ display: "flex", gap: 6 }}>
                  <button className="pill-ghost" onClick={() => copy(previewLink, "preview link")}>
                    Copy
                  </button>
                  <button className="pill-ghost" onClick={() => setPreviewLink(null)}>
                    Dismiss
                  </button>
                </span>
              </div>
            )}

            {view === "preview" ? (
              <div className="pd-body">
                <div className="pd-preview" data-testid="publish-preview">
                  <div className="pv-crumb">
                    {site}/garden/{detail.slug} · {detail.remote_exists ? `revision ${nextRev} (draft)` : "not published yet"}
                    {" · "}
                    {VIS_LABEL[visibility]}
                  </div>
                  <h1>{detail.title}</h1>
                  <PreviewBody markdown={detail.markdown} />
                </div>
              </div>
            ) : (
              <div className="pd-body" data-testid="publish-diff-body">
                {!hasNoteChanges ? (
                  <div className="pd-empty" data-testid="publish-nothing">
                    {detail.remote_exists
                      ? `Nothing to publish. The live page already matches revision ${detail.remote_rev}.`
                      : "Nothing to publish yet. Write something first."}
                  </div>
                ) : (
                  <>
                    {unchangedCount > 0 && !showUnchanged && (
                      <button className="pd-unchanged" data-testid="publish-fold" onClick={() => setShowUnchanged(true)}>
                        <Icon name="chevronDown" size={11} />
                        <span>
                          {unchangedCount} unchanged {unchangedCount === 1 ? "paragraph" : "paragraphs"}
                        </span>
                      </button>
                    )}
                    {visibleRows.map((row, i) => (
                      <RowView key={i} row={row} />
                    ))}
                  </>
                )}
              </div>
            )}

            <div className="modal-foot">
              <span className="mf-note">
                Publishing updates <code>{site}/garden/{slug}</code>.{" "}
                {detail.remote_rev
                  ? unpublished
                    ? `Revision ${detail.remote_rev} is kept but not live.`
                    : `Revision ${detail.remote_rev} is live.`
                  : "First publish."}
                {isPrivate ? " Private — nothing leaves the vault." : ""}
                {!firstPublish && visibility === "unlisted" && !isPrivate
                  ? " Unlisted — hidden behind the study-site login until you switch to Garden."
                  : ""}
              </span>
              <div className="mf-actions">
                {detail.remote_exists && (
                  <div className="pd-menu-wrap">
                    <button
                      className="icon-btn"
                      aria-label="More publish actions"
                      data-testid="publish-menu-btn"
                      disabled={busy !== null}
                      onClick={() => setMenuOpen((v) => !v)}
                    >
                      <Icon name="more" size={14} />
                    </button>
                    {menuOpen && (
                      <div className="pd-menu" data-testid="publish-menu">
                        <button
                          className="pd-menu-item"
                          disabled={busy !== null}
                          onClick={() => {
                            setMenuOpen(false);
                            void savePreview();
                          }}
                        >
                          Save draft preview link
                        </button>
                        <div className="pd-menu-section">
                          <div className="pd-menu-label">Rollback to revision</div>
                          <div className="pd-menu-row">
                            <input
                              className="s-input"
                              style={{ width: 68 }}
                              type="number"
                              min={1}
                              max={detail.remote_rev ?? 1}
                              value={rollbackRev}
                              data-testid="rollback-rev"
                              onChange={(e) => setRollbackRev(e.target.value)}
                            />
                            <button className="pill-ghost" data-testid="rollback-go" disabled={busy !== null} onClick={() => void rollback()}>
                              {busy === "rollback" ? "Rolling back…" : "Roll back"}
                            </button>
                          </div>
                          <div className="pd-menu-hint">
                            Copies that revision into a new head revision; history is never rewritten.
                          </div>
                        </div>
                        <div className="pd-menu-section">
                          <div className="pd-menu-label">Unpublish</div>
                          <HoldButton
                            label="Hold to unpublish"
                            holdingLabel="Unpublishing…"
                            disabled={busy !== null}
                            onComplete={unpublish}
                          />
                          <div className="pd-menu-hint">Removes the live page from the garden index. Revisions are kept.</div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <button className="pill-ghost" onClick={() => !busy && closePublish()} disabled={busy !== null}>
                  Cancel
                </button>
                <button
                  className="pill-ink"
                  data-testid="publish-go"
                  disabled={publishDisabled}
                  onClick={() => void publish()}
                >
                  {busy === "publish"
                    ? "Publishing…"
                    : firstPublish
                      ? "Publish first revision"
                      : `Publish revision ${nextRev}`}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
