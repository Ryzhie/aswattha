import { useState } from "react";
import { Button, ErrorState, Input } from "../ui";
import { Icon } from "../lib/icons";
import { useApp } from "../state/store";

const DEFAULT_PATH = "~/Aswattha";

export function Welcome() {
  const app = useApp();
  const [path, setPath] = useState(app.recentVaults[0] ?? "~/Notes");
  const [createPath] = useState(app.recentVaults[0] ?? DEFAULT_PATH);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"open" | "create" | null>(null);

  const doOpen = async (target?: string) => {
    setError(null);
    setBusy("open");
    const err = await app.openVault(target ?? path);
    setBusy(null);
    if (err) setError(err);
  };
  const doCreate = async () => {
    setError(null);
    setBusy("create");
    const err = await app.createVault(createPath);
    setBusy(null);
    if (err) setError(err);
  };
  const browse = async () => {
    setError(null);
    const picked = await app.pickFolder();
    if (picked) {
      setPath(picked);
      await doOpen(picked);
    }
  };
  const shownError = error ?? app.bootError;
  const isTauri = app.backend.kind === "tauri";

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <h1>Your thinking, kept in a folder you own.</h1>
        <p className="w-sub">
          Aswattha is a notebook for ideas and how they connect. Write in plain Markdown, link notes together, and see the shape of what you
          know.
        </p>

        <div className="w-choices">
          <div className="w-choice primary">
            <div className="wc-top">
              <span className="w-tile">
                <Icon name="folderPlus" size={20} />
              </span>
              <span className="wc-title">Create a new vault</span>
              <span className="wc-badge">Start here</span>
            </div>
            <p>
              Aswattha makes a folder for you at <span className="t-mono">{createPath}</span> and opens your first note.
            </p>
            <div className="wc-row">
              <Button variant="primary" size="lg" icon="plus" onClick={() => void doCreate()} disabled={busy !== null}>
                {busy === "create" ? "Creating…" : "Create my vault"}
              </Button>
              <span className="wc-note">Plain Markdown files</span>
            </div>
          </div>

          <div className="w-choice">
            <div className="wc-top">
              <span className="w-tile">
                <Icon name="folderOpen" size={20} />
              </span>
              <span className="wc-title">Open an existing vault</span>
            </div>
            <p>Point at a folder of Markdown notes you already have. Nothing is moved or changed.</p>
            <div className="wc-row">
              <Input
                className="w-path"
                aria-label="Vault folder"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void doOpen();
                }}
                placeholder="~/Notes"
                title={path}
                spellCheck={false}
                autoComplete="off"
              />
              {isTauri && (
                <Button variant="secondary" size="lg" onClick={() => void browse()} disabled={busy !== null} title="Choose a folder">
                  Browse…
                </Button>
              )}
              <Button variant="secondary" size="lg" onClick={() => void doOpen()} disabled={busy !== null}>
                {busy === "open" ? "Opening…" : "Open"}
              </Button>
            </div>
          </div>
        </div>

        {shownError && (
          <ErrorState
            className="w-error"
            title="That folder can't be opened"
            body={`${shownError} Pick another folder, or create a new vault here instead.`}
            actions={
              <>
                <Button variant="secondary" size="sm" icon="refresh" onClick={() => void doOpen()} disabled={busy !== null}>
                  Try again
                </Button>
                <Button variant="primary" size="sm" icon="plus" onClick={() => void doCreate()} disabled={busy !== null}>
                  Create a new vault here
                </Button>
              </>
            }
          />
        )}

        {app.recentVaults.length > 0 && (
          <div className="w-recent">
            <span className="lbl">Recent</span>
            {app.recentVaults.map((p) => (
              <button key={p} type="button" onClick={() => void doOpen(p)} title={`Open ${p}`}>
                <Icon name="clock" size={12} />
                {p}
              </button>
            ))}
          </div>
        )}

        <div className="w-steps">
          <div className="w-step">
            <div className="ws-visual">
              <svg viewBox="0 0 74 46" aria-hidden="true">
                <rect x="10" y="8" width="54" height="30" rx="5" fill="var(--raise)" stroke="var(--edge)" />
                <rect x="17" y="15" width="26" height="3.5" rx="1.75" fill="var(--accent-hi)" />
                <rect x="17" y="22" width="40" height="2.6" rx="1.3" fill="var(--ink-2)" fillOpacity=".55" />
                <rect x="17" y="27" width="32" height="2.6" rx="1.3" fill="var(--ink-2)" fillOpacity=".35" />
              </svg>
            </div>
            <div>
              <b>Write</b>
              <span>Notes in Markdown you can open anywhere.</span>
            </div>
          </div>
          <div className="w-step">
            <div className="ws-visual">
              <svg viewBox="0 0 74 46" aria-hidden="true">
                <rect x="6" y="10" width="26" height="26" rx="5" fill="var(--sky-soft)" stroke="var(--sky-line)" />
                <rect x="42" y="10" width="26" height="26" rx="5" fill="var(--accent-soft)" stroke="var(--accent-line)" />
                <path d="M32 23h10" stroke="var(--accent-hi)" strokeWidth="1.8" strokeLinecap="round" />
                <path d="m39 19 4 4-4 4" fill="none" stroke="var(--accent-hi)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="13" cy="17" r="2.4" fill="var(--sky)" />
                <circle cx="49" cy="17" r="2.4" fill="var(--accent-hi)" />
              </svg>
            </div>
            <div>
              <b>Link</b>
              <span>
                Connect ideas with <span className="t-mono">[[links]]</span> and embeds.
              </span>
            </div>
          </div>
          <div className="w-step">
            <div className="ws-visual">
              <svg viewBox="0 0 74 46" aria-hidden="true">
                <path
                  d="M37 40V22M37 28c-6-2-10-6-12-11M37 28c6-2 10-6 12-11M37 22c-4-3-7-7-8-11M37 22c4-3 7-7 8-11"
                  stroke="var(--accent-line)"
                  strokeWidth="1.4"
                  fill="none"
                  strokeLinecap="round"
                />
                <g fill="var(--accent-hi)">
                  <circle cx="24" cy="16" r="2.6" />
                  <circle cx="50" cy="16" r="2.6" />
                  <circle cx="29" cy="10" r="2.2" />
                  <circle cx="45" cy="10" r="2.2" />
                  <circle cx="37" cy="20" r="3" />
                </g>
              </svg>
            </div>
            <div>
              <b>See</b>
              <span>Explore the tree of everything you know.</span>
            </div>
          </div>
        </div>

        <div className="w-foot">
          <Icon name="shield" size={16} />
          No account. Nothing leaves this computer unless you choose to sync or publish.
        </div>
      </div>
    </div>
  );
}
