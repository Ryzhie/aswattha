// W117 — Settings → Modules: the Plugins card. Lists the plugin folders in
// `.aswattha/plugins`, switches each on or off, opens the folder and writes a
// working example so the manifest's shape is visible with zero docs.

import { useCallback, useEffect, useState } from "react";
import { useApp } from "../state/store";
import { Icon } from "../lib/icons";
import { setPluginOn, usePluginPrefs } from "../lib/plugins";
import type { PluginList } from "../lib/types";

function PluginSwitch({
  checked,
  onChange,
  label,
  testId,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      className="switch"
      onClick={() => onChange(!checked)}
    />
  );
}

export function PluginsPanel({ vaultKey }: { vaultKey: string | null }) {
  const app = useApp();
  const prefs = usePluginPrefs(vaultKey);
  const [list, setList] = useState<PluginList | null>(null);
  const [busy, setBusy] = useState<"create" | "open" | null>(null);

  const load = useCallback(() => {
    let alive = true;
    app.backend
      .pluginsList()
      .then((next) => {
        if (alive) setList(next);
      })
      .catch(() => {
        if (alive) setList({ dir: "", plugins: [], skipped: [] });
      });
    return () => {
      alive = false;
    };
  }, [app.backend]);

  useEffect(() => load(), [load, vaultKey]);

  const createExample = useCallback(async () => {
    if (busy) return;
    setBusy("create");
    try {
      const next = await app.backend.pluginsCreateExample();
      setList(next);
      app.toast("Example plugin added — switch it on to add its commands to Ctrl+K", "ok");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setBusy(null);
    }
  }, [app, busy]);

  const openFolder = useCallback(async () => {
    if (busy) return;
    setBusy("open");
    try {
      const dir = await app.backend.pluginsOpenFolder();
      app.toast(`Plugins folder: ${dir}`, "info");
    } catch (e) {
      app.toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setBusy(null);
    }
  }, [app, busy]);

  const plugins = list?.plugins ?? [];
  const skipped = list?.skipped ?? [];

  return (
    <section className="plugins-panel" data-testid="plugins-panel" aria-label="Plugins">
      <div className="plugins-head">
        <div className="plugins-head-text">
          <div className="t-eyebrow">Extensions</div>
          <h3 className="plugins-title">Plugins</h3>
          <p className="plugins-sub">
            Each folder in <code className="inline-code">.aswattha/plugins</code> is a plugin — a small manifest of plain
            commands. A plugin that is on puts its commands in the Ctrl+K palette under its name.
          </p>
        </div>
        <div className="plugins-actions">
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            data-testid="plugins-open-folder"
            aria-busy={busy === "open"}
            onClick={() => void openFolder()}
          >
            Open folder
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            data-testid="plugins-create-example"
            aria-busy={busy === "create"}
            onClick={() => void createExample()}
          >
            {busy === "create" ? "Creating…" : "Create example plugin"}
          </button>
        </div>
      </div>

      {list && list.dir && (
        <div className="plugins-path" data-testid="plugins-dir" title={list.dir}>
          <Icon name="folderOpen" size={13} />
          <code>{list.dir}</code>
        </div>
      )}

      {plugins.length === 0 && skipped.length === 0 && (
        <div className="plugins-empty" data-testid="plugins-empty">
          No plugins installed yet. Create the example plugin to see the shape — its commands then join the palette.
        </div>
      )}

      {plugins.length > 0 && (
        <div className="plugins-list">
          {plugins.map((plugin) => {
            const on = prefs[plugin.id] === true;
            return (
              <div
                key={plugin.id}
                className="plugins-row"
                data-testid={`plugin-row-${plugin.id}`}
                data-on={on ? "true" : "false"}
              >
                <div className="plugins-row-main">
                  <div className="plugins-row-top">
                    <span className="plugins-name">{plugin.name}</span>
                    <span className="plugins-version">v{plugin.version}</span>
                  </div>
                  {plugin.description && <p className="plugins-desc">{plugin.description}</p>}
                  {plugin.commands.length > 0 && (
                    <div className="plugins-cmds">
                      <span className="plugins-cmds-label">In Ctrl+K</span>
                      <span>{plugin.commands.map((c) => c.title).join(" · ")}</span>
                    </div>
                  )}
                </div>
                <PluginSwitch
                  checked={on}
                  onChange={(next) => setPluginOn(vaultKey, plugin.id, next)}
                  label={`${plugin.name} plugin`}
                  testId={`plugin-switch-${plugin.id}`}
                />
              </div>
            );
          })}
        </div>
      )}

      {skipped.length > 0 && (
        <div className="plugins-skipped" data-testid="plugins-skipped">
          {skipped.map((s) => (
            <div key={s.folder} className="plugins-skip-line" data-testid={`plugin-skipped-${s.folder}`}>
              <span className="plugins-skip-folder">{s.folder}</span>
              <span className="plugins-skip-reason">— {s.reason}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
