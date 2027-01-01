import { useState } from "react";
import { BrandMark, Icon } from "../lib/icons";
import { useApp } from "../state/store";

export function Welcome() {
  const app = useApp();
  const [path, setPath] = useState(app.recentVaults[0] ?? "~/Aswattha");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"open" | "create" | null>(null);

  const doOpen = async () => {
    setError(null);
    setBusy("open");
    const err = await app.openVault(path);
    setBusy(null);
    if (err) setError(err);
  };
  const doCreate = async () => {
    setError(null);
    setBusy("create");
    const err = await app.createVault(path, name.trim() || undefined);
    setBusy(null);
    if (err) setError(err);
  };
  const browse = async () => {
    setError(null);
    const picked = await app.pickFolder();
    if (picked) setPath(picked);
  };
  const shownError = error ?? app.bootError;

  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-brand">
          <BrandMark size={26} />
          <span className="brand-name">Aswattha</span>
        </div>
        <h1>Open a vault.</h1>
        <p className="sub">
          Your streams stay as plain Markdown in a folder you own. Open an existing vault, or start a new one in an empty folder.
        </p>
        <div className="welcome-form">
          <label className="welcome-label" htmlFor="vault-path">
            Vault folder
          </label>
          <div className="welcome-row">
            <input
              id="vault-path"
              className="welcome-input"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void doOpen();
              }}
              placeholder="~/Aswattha"
              spellCheck={false}
              autoComplete="off"
            />
            {app.backend.kind === "tauri" && (
              <button className="pill-ghost" onClick={() => void browse()} title="Choose a folder">
                <Icon name="folder" size={13} />
                Browse…
              </button>
            )}
          </div>
          {app.backend.kind === "tauri" && (
            <div style={{ marginTop: 10 }}>
              <label className="welcome-label" htmlFor="vault-name">
                Name for a new vault (optional)
              </label>
              <input
                id="vault-name"
                className="welcome-input"
                style={{ width: "100%", height: 36 }}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Aswattha"
                spellCheck={false}
                autoComplete="off"
              />
            </div>
          )}
          {shownError && <div className="welcome-err">{shownError}</div>}
          <div className="welcome-actions">
            <div className="left">
              <button className="pill-ink" onClick={() => void doOpen()} disabled={busy !== null}>
                {busy === "open" ? "Opening…" : "Open vault"}
              </button>
              <button className="pill-ghost" onClick={() => void doCreate()} disabled={busy !== null}>
                {busy === "create" ? "Creating…" : "New vault here"}
              </button>
            </div>
            <span className="t-mono faint">plain Markdown · local-first</span>
          </div>
        </div>
        {app.recentVaults.length > 0 && (
          <div className="welcome-recent">
            <div className="t-micro">Recent vaults</div>
            {app.recentVaults.map((p) => (
              <button key={p} onClick={() => setPath(p)}>
                <Icon name="vault" size={12} />
                {p}
              </button>
            ))}
          </div>
        )}
        <div className="welcome-foot">Aswattha never uploads anything unless you publish it. Sync and publishing arrive in later milestones.</div>
      </div>
    </div>
  );
}
