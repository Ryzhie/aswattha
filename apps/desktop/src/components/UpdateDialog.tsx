// W88 — the update affordance: a quiet notice for the status bar and the
// dialog that names the version, what changed, and starts the install.

import { useEffect, useRef } from "react";
import { Icon } from "../lib/icons";
import { openExternal } from "../lib/openExternal";
import {
  isUpdateNoticeVisible,
  notesBlocks,
  platformLabel,
  progressLabel,
  progressPercent,
  releaseSizeLabel,
} from "../lib/update";
import type { UpdateProgress, UpdateStatus } from "../sync/types";
import { useW12 } from "../sync/SyncProvider";

export const RELEASES_URL = "https://github.com/Ryzhie/aswattha/releases";

export function UpdateNotice({
  status,
  onOpen,
}: {
  status: UpdateStatus | null;
  onOpen: () => void;
}) {
  if (!isUpdateNoticeVisible(status) || !status) return null;
  return (
    <button
      type="button"
      className="sitem upd-notice"
      data-testid="update-notice"
      onClick={onOpen}
      title={`Aswattha v${status.latest} is available — see what changed and update`}
    >
      <Icon name="download" size={12} />
      <span className="upd-notice-label">Update v{status.latest} available</span>
      <span className="upd-notice-act">Update</span>
    </button>
  );
}

export interface UpdateDialogProps {
  open: boolean;
  status: UpdateStatus | null;
  installing: boolean;
  installed: boolean;
  progress: UpdateProgress | null;
  error: string | null;
  /** Demo preview: the install was simulated, not written to disk. */
  simulated?: boolean;
  onInstall(): void;
  onLater(): void;
  onClose(): void;
}

export function UpdateDialog({
  open,
  status,
  installing,
  installed,
  progress,
  error,
  simulated = false,
  onInstall,
  onLater,
  onClose,
}: UpdateDialogProps) {
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const busy = installing || installed;
  // A real install hands over to the relaunched app; the demo preview can be closed.
  const locked = (installing && !installed) || (installed && !simulated);
  const canClose = !locked;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && canClose) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, canClose, onClose]);

  useEffect(() => {
    if (open && !busy) primaryRef.current?.focus();
  }, [open, busy]);

  if (!open || !status || !status.release) return null;
  const release = status.release;
  const size = releaseSizeLabel(status);
  const blocks = notesBlocks(release.notes);
  const percent = progressPercent(progress);
  const canInstall = status.can_install;
  const releaseUrl = `${RELEASES_URL}/tag/${release.tag}`;
  const title = `Aswattha v${release.version} is ready`;

  const progressLine = installed
    ? simulated
      ? "Installed in preview — the real app restarts onto the new version"
      : `Installed — restarting Aswattha…`
    : progressLabel(progress);

  return (
    <div
      className="modal-scrim show"
      data-testid="update-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && canClose) onClose();
      }}
    >
      <div
        className="modal update-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-title"
        data-testid="update-dialog"
      >
        <div className="modal-head">
          <div>
            <div className="t-micro upd-eyebrow">UPDATE</div>
            <h2 id="update-title">{title}</h2>
            <div className="msub" data-testid="update-sub">
              You are on v{status.current}
              {size ? ` · ${size} download` : ""}
              {" · "}
              {platformLabel(status)}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close update dialog"
            data-testid="update-close"
            disabled={locked}
            onClick={onClose}
          >
            <Icon name="close" size={12} />
          </button>
        </div>

        <div className="upd-body">
          {blocks.length ? (
            <div className="upd-notes" data-testid="update-notes">
              {blocks.map((b, i) =>
                b.kind === "heading" ? (
                  <h4 key={i} className="upd-h">
                    {b.text}
                  </h4>
                ) : b.kind === "item" ? (
                  <div key={i} className="upd-item">
                    <i aria-hidden="true" />
                    <span>{b.text}</span>
                  </div>
                ) : (
                  <p key={i} className="upd-p">
                    {b.text}
                  </p>
                ),
              )}
            </div>
          ) : (
            <p className="upd-p upd-empty">This release comes with no notes.</p>
          )}
        </div>

        {!canInstall && !busy && (
          <div className="upd-note" data-testid="update-dev-note">
            <Icon name="shield" size={13} />
            <span>
              {status.note
                ? `${status.note} `
                : status.install_path
                  ? "This release has no AppImage asset, so it cannot install itself."
                  : "This is a development run, not the installed AppImage — nothing here can be replaced. Download the release from GitHub instead."}
              {" "}
              <button
                type="button"
                className="link-ext"
                onClick={() => void openExternal(releaseUrl)}
              >
                Open the release ↗
              </button>
            </span>
          </div>
        )}

        {error && (
          <div className="upd-error" role="alert" data-testid="update-error">
            <Icon name="close" size={13} />
            <span>{error}</span>
          </div>
        )}

        {busy && (
          <div className="upd-progress" data-testid="update-progress">
            <div
              className="upd-bar"
              role="progressbar"
              aria-label="Update progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <i style={{ width: `${percent}%` }} />
            </div>
            <div className="upd-progress-label" data-testid="update-progress-label">
              {progressLine}
            </div>
          </div>
        )}

        <div className="modal-foot upd-foot">
          <div className="mf-note">
            {busy
              ? "Keep Aswattha open until it restarts."
              : "Verified by SHA-256 before it installs. If anything fails, the version you are on is left untouched."}
          </div>
          <div className="mf-actions">
            {busy && canClose ? (
              <button
                type="button"
                className="ui-btn ui-btn-secondary"
                data-testid="update-done-close"
                onClick={onClose}
              >
                Close
              </button>
            ) : null}
            {!busy && (
              <>
                <button
                  type="button"
                  className="ui-btn ui-btn-secondary"
                  data-testid="update-later"
                  onClick={onLater}
                >
                  Later
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  data-testid="update-install"
                  ref={primaryRef}
                  disabled={!canInstall}
                  onClick={onInstall}
                >
                  <Icon name="download" size={14} />
                  Update now
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The mounted surface: reads the update state from the W12 provider. */
export function UpdateHost() {
  const w12 = useW12();
  return (
    <UpdateDialog
      open={w12.updateDialogOpen}
      status={w12.update}
      installing={w12.updateInstalling}
      installed={w12.updateInstalled}
      progress={w12.updateProgress}
      error={w12.updateError}
      simulated={w12.backend.kind === "demo"}
      onInstall={() => void w12.installUpdate()}
      onLater={() => void w12.dismissUpdate(w12.update?.latest ?? "")}
      onClose={w12.closeUpdateDialog}
    />
  );
}
