import { useState } from "react";
import { Icon } from "../lib/icons";
import { useApp, ZOOM_STEPS, type AccentName, type AppSettings } from "../state/store";

const ACCENTS: Array<{ id: AccentName; label: string; swatch: string }> = [
  { id: "indigo", label: "Indigo", swatch: "#7c83ff" },
  { id: "violet", label: "Violet", swatch: "#b78cff" },
  { id: "sky", label: "Sky", swatch: "#5cc8ff" },
  { id: "emerald", label: "Emerald", swatch: "#58e08c" },
  { id: "amber", label: "Amber", swatch: "#ffc857" },
  { id: "rose", label: "Rose", swatch: "#ff7ab8" },
];

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ["Ctrl", "K"], label: "Command palette" },
  { keys: ["Ctrl", ","], label: "Settings" },
  { keys: ["Ctrl", "="], label: "Zoom in (content)" },
  { keys: ["Ctrl", "−"], label: "Zoom out (content)" },
  { keys: ["Ctrl", "0"], label: "Reset zoom" },
  { keys: ["Ctrl", "\\"], label: "Toggle sidebar" },
  { keys: ["Ctrl", "Shift", "\\"], label: "Note rail (links · history)" },
  { keys: ["Ctrl", "S"], label: "Save a version" },
  { keys: ["Ctrl", "Tab"], label: "Cycle tabs" },
  { keys: ["Ctrl", "W"], label: "Close tab" },
  { keys: ["N"], label: "New note" },
  { keys: ["T"], label: "Think" },
  { keys: ["/"], label: "Filter files" },
];

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-label">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </div>
      <div className="set-row-ctl">{children}</div>
    </div>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button className={`set-toggle ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}>
      <span className="knob" />
    </button>
  );
}

export function Settings() {
  const app = useApp();
  const { settings, vault, backend, notes, zoom } = app;
  const [repo, setRepo] = useState(settings.githubRepo);
  const [branch, setBranch] = useState(settings.githubBranch);
  const [repoError, setRepoError] = useState<string | null>(null);

  const patch = (p: Partial<AppSettings>) => app.updateSettings(p);
  const repoValid = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.trim());
  const connected = settings.githubRepo.length > 0;

  const connectGithub = () => {
    const r = repo.trim();
    if (!repoValid) {
      setRepoError("Use owner/repo — for example Ryzhie/aswattha-vault");
      return;
    }
    const b = branch.trim() || "main";
    setRepoError(null);
    patch({ githubRepo: r, githubBranch: b });
    app.toast("GitHub repo saved — sync engine lands in W6", "ok");
  };

  const disconnectGithub = () => {
    patch({ githubRepo: "" });
    setRepo("");
    setRepoError(null);
    app.toast("GitHub repo disconnected", "info");
  };

  const zoomPct = Math.round(zoom * 100);

  return (
    <div className="settings">
      <header className="set-head">
        <div className="set-eyebrow">
          <Icon name="settings" size={12} />
          Preferences
        </div>
        <h1>Settings</h1>
        <p>Appearance, GitHub sync, publishing and the vault this window has open.</p>
      </header>

      <section className="set-card">
        <div className="set-card-head">
          <Icon name="sun" size={14} />
          <h2>Appearance</h2>
        </div>

        <Row label="Theme" hint="Night is the default; day is the paper counterpart.">
          <div className="seg" role="group" aria-label="Theme">
            <button className={`seg-btn ${app.theme === "night" ? "on" : ""}`} onClick={() => app.setTheme("night")}>
              <Icon name="moon" size={12} /> Night
            </button>
            <button className={`seg-btn ${app.theme === "day" ? "on" : ""}`} onClick={() => app.setTheme("day")}>
              <Icon name="sun" size={12} /> Day
            </button>
          </div>
        </Row>

        <Row label="Accent" hint="One accent across links, selection and focus rings.">
          <div className="swatches" role="radiogroup" aria-label="Accent">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                role="radio"
                aria-checked={settings.accent === a.id}
                aria-label={a.label}
                title={a.label}
                className={`swatch ${settings.accent === a.id ? "on" : ""}`}
                style={{ ["--sw" as string]: a.swatch }}
                onClick={() => patch({ accent: a.id })}
              >
                {settings.accent === a.id && <Icon name="check" size={10} />}
              </button>
            ))}
          </div>
        </Row>

        <Row label="Glass intensity" hint="Backdrop blur on the chrome, panels and popovers.">
          <div className="set-slider">
            <input
              type="range"
              min={0.4}
              max={1.4}
              step={0.05}
              value={settings.glass}
              aria-label="Glass intensity"
              onChange={(e) => patch({ glass: Number(e.target.value) })}
            />
            <span className="set-val">{Math.round(settings.glass * 100)}%</span>
          </div>
        </Row>

        <Row label="Interface zoom" hint="Scales the note, Home and Settings panes — chrome and the window itself never zoom.">
          <div className="set-zoom">
            <button className="set-step" onClick={app.zoomOut} aria-label="Zoom out" title="Zoom out (Ctrl+-)">
              <Icon name="minimize" size={11} />
            </button>
            <input
              type="range"
              min={ZOOM_STEPS[0]}
              max={ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              step={0.05}
              value={zoom}
              aria-label="Interface zoom"
              onChange={(e) => app.setZoom(Number(e.target.value))}
            />
            <button className="set-step" onClick={app.zoomIn} aria-label="Zoom in" title="Zoom in (Ctrl+=)">
              <Icon name="plus" size={11} />
            </button>
            <button className="set-val set-reset" onClick={app.resetZoom} title="Reset zoom (Ctrl+0)">
              {zoomPct}%
            </button>
          </div>
        </Row>

        <Row label="Serif body text" hint="Sets note prose in the serif face; headings stay in Inter Display.">
          <Toggle on={settings.serif} onChange={(v) => patch({ serif: v })} label="Serif body text" />
        </Row>
      </section>

      <section className="set-card">
        <div className="set-card-head">
          <Icon name="sync" size={14} />
          <h2>GitHub sync</h2>
          {connected ? <span className="set-chip ok">configured</span> : <span className="set-chip">not connected</span>}
        </div>
        <p className="set-card-note">
          Point this vault at a private GitHub repository. The sync engine (W6) is not wired into this build yet — the repo and branch are saved in
          this app's settings and will be picked up when sync lands.
        </p>
        <Row label="Repository" hint="owner/repo">
          <input
            className="set-input"
            type="text"
            placeholder="Ryzhie/aswattha-vault"
            spellCheck={false}
            autoComplete="off"
            value={repo}
            onChange={(e) => {
              setRepo(e.target.value);
              setRepoError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") connectGithub();
            }}
            aria-label="GitHub repository"
          />
        </Row>
        <Row label="Branch" hint="Usually main">
          <input
            className="set-input"
            type="text"
            placeholder="main"
            spellCheck={false}
            autoComplete="off"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") connectGithub();
            }}
            aria-label="GitHub branch"
          />
        </Row>
        {repoError && <div className="set-err">{repoError}</div>}
        <div className="set-actions">
          <button className="btn-ink" onClick={connectGithub} disabled={!repo.trim()}>
            <Icon name="sync" size={12} />
            {connected ? "Update connection" : "Connect repository"}
          </button>
          {connected && (
            <button className="btn-ghost" onClick={disconnectGithub}>
              Disconnect
            </button>
          )}
          {connected && (
            <span className="set-status">
              <i />
              {settings.githubRepo}@{settings.githubBranch} · saved locally · sync pending W6
            </span>
          )}
        </div>
      </section>

      <section className="set-card">
        <div className="set-card-head">
          <Icon name="publish" size={14} />
          <h2>Publishing</h2>
          <span className="set-chip">W7</span>
        </div>
        <Row label="Default visibility" hint="Garden pages show on your site; unlisted are link-only.">
          <div className="seg" role="group" aria-label="Default visibility">
            <button className={`seg-btn ${settings.publishVisibility === "public" ? "on" : ""}`} onClick={() => patch({ publishVisibility: "public" })}>
              Garden
            </button>
            <button className={`seg-btn ${settings.publishVisibility === "unlisted" ? "on" : ""}`} onClick={() => patch({ publishVisibility: "unlisted" })}>
              Unlisted
            </button>
          </div>
        </Row>
        <Row label="Auto-publish" hint="Publish edits automatically once a note is public.">
          <Toggle on={settings.autoPublish} onChange={(v) => patch({ autoPublish: v })} label="Auto-publish" />
        </Row>
      </section>

      <section className="set-card">
        <div className="set-card-head">
          <Icon name="vault" size={14} />
          <h2>Vault &amp; about</h2>
        </div>
        <div className="set-kv">
          <span>Vault</span>
          <b>{vault?.name ?? "—"}</b>
          <span>Path</span>
          <b className="mono">{vault?.path ?? "—"}</b>
          <span>Backend</span>
          <b>{backend.kind === "tauri" ? "Tauri (local files)" : "Browser demo vault"}</b>
          <span>Notes</span>
          <b>{notes.length}</b>
          <span>Version</span>
          <b>Aswattha 0.1.0 · W2 desktop shell · fix round</b>
          <span>Stack</span>
          <b>Tauri 2.11 · React 19 · CodeMirror 6</b>
        </div>
      </section>

      <section className="set-card">
        <div className="set-card-head">
          <Icon name="spark" size={14} />
          <h2>Keyboard</h2>
        </div>
        <div className="set-keys">
          {SHORTCUTS.map((s) => (
            <div className="set-key" key={s.label}>
              <span>{s.label}</span>
              <span className="kbds">
                {s.keys.map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
